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
from tests.ui import browser_env, palette, sign_in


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

        async with inbox() as origin:
            pass
        async with isolated_hc() as hc, host_at(root / "studio", hc, {}) as socket:
            config = studio_config(socket)
            config["ade_plannotator"] = [
                {"name": "Studio", "origin": origin, "embed": True}
            ]
            broker = root / "login.sock"
            server = (
                executable(root, config, broker) if explore else workspace(root, config)
            )
            async with server as url:
                (home / ".plannotator/config.json").write_text(
                    json.dumps({"inboxFrameAncestors": [url]})
                )
                async with inbox() as restarted:
                    assert restarted == origin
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
                        print("Quick switch → >plannotator → Open in panel")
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
                    await annotate(call, first)


async def annotate(call, first):
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1480, "height": 940}) as pg,
    ):
        pg.set_default_timeout(7000)
        await sign_in(pg, "zh-CN")
        await palette(pg, ">plannotator")
        await pg.get_by_text("在面板中打开", exact=True).click()
        await pg.click("#plannotatorExpand")
        frame = pg.frame_locator("#plannotatorPane iframe")
        await frame.get_by_text("Portico review", exact=True).first.click()
        await frame.get_by_text("design.md", exact=True).last.click()
        await expect(frame.get_by_text("Keep the draft.").last).to_be_visible()
        text = frame.get_by_text("Keep the draft.").last
        box = await text.bounding_box()
        x, y = box["x"] + 1, box["y"] + box["height"] / 2
        await pg.mouse.move(x, y)
        await pg.mouse.down()
        await pg.mouse.move(x + 140, y, steps=12)
        await pg.mouse.up()
        comment = frame.get_by_role("button", name="Comment", exact=True)
        await expect(comment).to_have_count(2)
        await comment.last.click()
        await frame.locator("textarea:visible").last.fill("保留草稿，不要自动保存。")
        await comment.last.click()
        await frame.get_by_role("button", name="Send", exact=True).last.click()
        async with asyncio.timeout(8):
            while True:
                data = await call("read_thread", thread_id=first["thread_id"])
                if "保留草稿，不要自动保存。" in str(data):
                    break
                await asyncio.sleep(0.25)
        assert data["thread"]["message_count"] == 2
        await call(
            "send_message",
            reply_to=first["message_id"],
            body="Revision two is ready.",
        )
        await expect(frame.get_by_text("Revision two is ready.").last).to_be_visible()
        print("Real Inbox round trip OK")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
