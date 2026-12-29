"""Optional real Inbox round trip using only temporary state and no harness."""

import argparse
import asyncio
import json
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_config
from tests.gateway import executable, workspace
from tests.hc_fixture import isolated_hc
from tests.ui import browser_env, palette, phone_back, sign_in


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--explore",
        action="store_true",
        help="Open a disposable manual review exercise",
    )
    explore = parser.parse_args().explore
    binary = Path(os.environ["PLANNOTATOR_TEST_BIN"]).resolve(strict=True)
    with TemporaryDirectory(prefix="inbox-live-") as tmp:
        root = Path(tmp)
        home = root / "home"
        home.mkdir()
        env = {
            "HOME": str(home),
            "PATH": "/usr/bin:/bin",
            "LANG": "C.UTF-8",
            "PLANNOTATOR_INBOX_CONNECT": "0",
            "PLANNOTATOR_INBOX_NOTES": "0",
            "PLANNOTATOR_SHARE": "disabled",
            "PLANNOTATOR_BROWSER": "none",
            "PLANNOTATOR_REMOTE": "0",
        }

        async def start(*args):
            return await asyncio.create_subprocess_exec(
                binary,
                "inbox",
                *args,
                env=env,
                cwd=home,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                stdin=asyncio.subprocess.DEVNULL,
            )

        async def call(action, **kwargs):
            proc = await start("call", action, json.dumps(kwargs))
            result, _ = await proc.communicate()
            assert proc.returncode == 0, result
            return json.loads(result)

        @asynccontextmanager
        async def inbox():
            proc = await start("--no-open")
            try:
                async with asyncio.timeout(12):
                    while line := await proc.stdout.readline():
                        match = re.search(rb"http://localhost:[0-9]+", line)
                        if match:
                            break
                    else:
                        raise RuntimeError("Inbox failed to start")
                yield match[0].decode()
            finally:
                if proc.returncode is None:
                    proc.terminate()
                await proc.wait()

        async with isolated_hc() as hc, host_at(root / "studio", hc, {}) as socket:
            config = studio_config(socket)
            config["ade_plannotator_inbox"] = str(
                home / ".plannotator/inbox/inbox.json"
            )
            broker = root / "login.sock"
            server = (
                executable(root, config, broker) if explore else workspace(root, config)
            )
            async with server as url, inbox() as origin:
                if explore:
                    (home / "workspace.md").write_text(
                        Path("docs/plannotator.md").read_text()
                    )
                    await call(
                        "send_message",
                        subject="Portico workspace review",
                        body="Temporary example. No agent is listening. Open the attachment and select a sentence to comment.",
                        attachments=["workspace.md"],
                    )
                    print(f"Temporary workspace: {url}")
                    print(
                        f"Sign in from another terminal: {Path('dist/portico').resolve()} login --login-socket {broker}"
                    )
                    print("Quick switch → >plannotator")
                    print(
                        "Ctrl+C stops this demo and deletes its temporary data.",
                        flush=True,
                    )
                    await asyncio.Event().wait()
                (home / "design.md").write_text("# Review\n\nKeep the draft.\n")
                first = await call(
                    "send_message",
                    subject="Portico review",
                    body="First draft",
                    attachments=["design.md"],
                )
                (home / "design.md").write_text("Unsaved replacement")
                await annotate(call, first, origin)


async def annotate(call, first, origin):
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1480, "height": 940}) as pg,
    ):
        pg.set_default_timeout(7000)
        direct = []
        pg.on(
            "request",
            lambda req: direct.append(req.url) if req.url.startswith(origin) else None,
        )
        await sign_in(pg, "zh-CN")
        endpoint = "/api/plannotator/threads/" + first["thread_id"]
        data = await pg.evaluate("url => fetch(url).then(r => r.text())", endpoint)
        assert (
            "serverSession" not in data and "path" not in data and "session" not in data
        )
        assert json.loads(data)["target"] == first["message_id"]
        await palette(pg, ">plannotator")
        await pg.click("#plannotatorExpand")
        frame = pg.locator("#inboxContent")
        await frame.get_by_text("Portico review", exact=True).first.click()
        await frame.get_by_text("design.md", exact=True).last.click()
        await expect(
            frame.locator("details p", has_text="Keep the draft.").last
        ).to_be_visible()
        text = frame.locator("details p", has_text="Keep the draft.").last
        box = await text.bounding_box()
        x, y = box["x"] + 1, box["y"] + box["height"] / 2
        await pg.mouse.move(x, y)
        await pg.mouse.down()
        await pg.mouse.move(x + 75, y, steps=12)
        await pg.mouse.up()
        await frame.get_by_text("引用选段").click()
        draft = frame.locator("textarea")
        assert "design.md @" in await draft.input_value()
        assert "> Keep" in await draft.input_value()
        await draft.fill(await draft.input_value() + "保留草稿，不要自动保存。")
        await pg.click("#plannotatorBack")
        await frame.get_by_text("Portico review", exact=True).first.click()
        assert "保留草稿" in await draft.input_value()
        await frame.get_by_text("发送回复").click()
        async with asyncio.timeout(8):
            while True:
                data = await call("read_thread", thread_id=first["thread_id"])
                if "保留草稿，不要自动保存。" in str(data):
                    break
                await asyncio.sleep(0.25)
        assert data["thread"]["message_count"] == 2
        await expect(draft).to_have_value("")
        await draft.fill("待确认")
        await call(
            "send_message",
            reply_to=first["message_id"],
            body="Revision two is ready.",
        )
        await frame.get_by_text("发送回复").click()
        await expect(frame.get_by_text("讨论已更新，请刷新后查看")).to_be_visible()
        await pg.click("#plannotatorReload")
        await expect(frame.get_by_text("Revision two is ready.").last).to_be_visible()
        await expect(draft).to_have_value("待确认")
        await draft.fill("")
        await pg.route("**/plannotator/threads/*/reply", lambda route: route.abort())
        await pg.click("#plannotatorReload")
        await draft.fill("核对后再发送")
        await frame.get_by_text("发送回复").click()
        await expect(
            frame.get_by_text("发送结果未知，请刷新核对后再发送")
        ).to_be_visible()
        await expect(frame.get_by_text("发送回复")).to_be_disabled()
        await pg.click("#plannotatorReload")
        await expect(draft).to_have_value("核对后再发送")
        await draft.fill("")
        data = await call("read_thread", thread_id=first["thread_id"])
        assert data["thread"]["message_count"] == 3
        assert not direct
        phone = await browser.new_page(
            viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
        )
        await sign_in(phone, "zh-CN")
        phone.set_default_timeout(5000)
        if await phone_back(phone).is_visible():
            await phone_back(phone).tap()
        await phone.tap("#machineOpen")
        await phone.tap("#plannotatorOpen")
        await phone.locator(".inboxRow").first.tap()
        await expect(phone.locator(".inboxReply textarea")).to_be_visible()
        for button in await phone.locator("#plannotatorPane button:visible").all():
            box = await button.bounding_box()
            assert box["width"] >= 44 and box["height"] >= 44
            assert 0 <= box["x"] <= 390 - box["width"]
        await phone.close()
        print("Real Inbox round trip OK")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
