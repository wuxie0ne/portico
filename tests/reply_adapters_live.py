"""Optional real Codex/Pi, disposable execution host and local scripted responses."""

import argparse
import asyncio
import json
import os
import tempfile
import uuid
from pathlib import Path
from time import perf_counter

from aiohttp import web
from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_workspace
from tests.hc_fixture import isolated_hc
from tests.host_client import HostClient
from tests.reply_reader_e2e import annotate, reader
from tests.ui import browser_env, draft, palette, select_session, sign_in

DEFAULT = Path(__file__).resolve().parents[1] / "dist/ade-server"
SERVER = Path(os.getenv("ADE_TEST_SERVER", DEFAULT)).resolve()
HEAD = "# Sample 🧪\n\n"
REST = "```\nHello 世界\n```"
TEXT = HEAD + REST
INIT = {
    "id": 1,
    "method": "initialize",
    "params": {"clientInfo": {"name": "test", "version": "1"}},
}
READY = {"method": "initialized"}


def record(value):
    return json.dumps(value).encode() + b"\n"


class Stream:
    """Hold back the rest of the answer until Chromium displays a delta."""

    def __init__(self):
        self.following = asyncio.Event()
        self.started = asyncio.Event()
        self.finish = asyncio.Event()

    async def send(self, request, first, rest):
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        async with asyncio.timeout(25):
            await self.following.wait()
            self.sent = perf_counter()
            await response.write(first.encode())
            self.started.set()
            await self.finish.wait()
        await response.write(rest.encode())
        await response.write_eof()
        return response


async def scripted(request, stream):
    raw = await request.read()
    second = b"Review sample from Portico" in raw
    text = "# Next reply" if second else TEXT

    def line(item):
        return "data: " + json.dumps(item) + "\n\n"

    if request.path == "/v1/responses":
        message = {
            "type": "message",
            "id": "m1",
            "role": "assistant",
            "phase": "final_answer",
            "content": [{"type": "output_text", "text": text}],
            "status": "completed",
        }
        events = [
            {
                "type": "response.created",
                "response": {"id": "r1", "status": "in_progress"},
            },
            {"type": "response.output_item.done", "output_index": 0, "item": message},
            {
                "type": "response.completed",
                "response": {"id": "r1", "status": "completed"},
            },
        ]

        def encode(items):
            return "".join("event: " + e["type"] + "\n" + line(e) for e in items)

        if stream and not second:
            added = {
                "type": "response.output_item.added",
                "output_index": 0,
                "item": dict(message, content=[], status="in_progress"),
            }

            def delta(part):
                return {
                    "type": "response.output_text.delta",
                    "item_id": "m1",
                    "output_index": 0,
                    "content_index": 0,
                    "delta": part,
                }

            return await stream.send(
                request,
                encode([events[0], added, delta(HEAD)]),
                encode([delta(REST), *events[1:]]),
            )
        body = encode(events)
    else:

        def chunk(delta, reason=None):
            return line(
                {
                    "id": "c1",
                    "object": "chat.completion.chunk",
                    "model": "demo",
                    "created": 1,
                    "choices": [{"index": 0, "delta": delta, "finish_reason": reason}],
                }
            )

        done = chunk({}, "stop") + "data: [DONE]\n\n"
        if stream and not second:
            return await stream.send(
                request,
                chunk({"role": "assistant", "content": HEAD}),
                chunk({"content": REST}) + done,
            )
        body = chunk({"role": "assistant", "content": text}) + done
    if second:
        body = (
            body.replace('"m1"', '"m2"').replace('"r1"', '"r2"').replace('"c1"', '"c2"')
        )
    return web.Response(text=body, content_type="text/event-stream")


async def codex_profile(home, env, command, url):
    config = home / ".codex/config.toml"
    config.parent.mkdir()
    config.write_text(
        'check_for_update_on_startup = false\nmodel = "gpt-5.4"\nmodel_provider = "mock"\n[model_providers.mock]\n'
        f'name = "Mock"\nbase_url = "{url}"\nwire_api = "responses"\n'
    )
    with config.open("a") as f:
        f.write(f'[projects."{home}"]\ntrust_level="trusted"\n')
    if not command:
        return
    # Simulate reviewing ONLY our two known commands inside this disposable
    # profile. Never disable Codex's hook trust check or inherit a login.
    child = await asyncio.create_subprocess_exec(
        *command,
        env=env,
        cwd=home,
        stdin=-1,
        stdout=-1,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        for req in (INIT, READY, {"id": 2, "method": "hooks/list", "params": {}}):
            child.stdin.write(record(req))
            if "id" in req:
                while (reply := json.loads(await child.stdout.readline())).get(
                    "id"
                ) != req["id"]:
                    pass
        hooks = reply["result"]["data"][0]["hooks"]
        assert sorted(h["eventName"] for h in hooks) == ["sessionStart", "stop"]
        with config.open("a") as f:
            for hook in hooks:
                exe = str(SERVER).replace("'", "'\"'\"'")
                if (
                    hook["command"] != f"'{exe}' codex-reply"
                    or hook["source"] != "sessionFlags"
                ):
                    raise RuntimeError("unexpected hook in isolated profile")
                f.write(
                    f"[hooks.state.{json.dumps(hook['key'])}]\ntrusted_hash={json.dumps(hook['currentHash'])}\n"
                )
    finally:
        child.stdin.close()
        if child.returncode is None:
            child.terminate()
        await child.wait()


async def exercise(url, root, endpoint, name, stream):
    home = root / (name + ("-stream" if stream else ""))
    home.mkdir()
    env = {
        "HOME": str(home),
        "CODEX_HOME": str(home / ".codex"),
        "PI_CODING_AGENT_DIR": str(home / ".pi_agent"),
        "PI_OFFLINE": "1",
        "PATH": os.environ["PATH"],
        "LANG": "C.UTF-8",
        "TERM": "xterm-256color",
    }
    config = root / "config.json"
    config.write_text(json.dumps({"state_dir": str(root)}))
    command = [str(SERVER), "read-with", "--config", str(config), name]
    if name == "codex":
        await codex_profile(
            home, env, None if stream else [*command, "app-server"], url
        )
        if stream:
            command.append("--stream")
        command += ["--no-alt-screen"]
    else:
        models = home / ".pi_agent/models.json"
        models.parent.mkdir()
        model = {
            "baseUrl": url,
            "api": "openai-completions",
            "apiKey": "demo",
            "models": [{"id": "demo"}],
        }
        models.write_text(json.dumps({"providers": {"mock": model}}))
        command += [
            "--provider",
            "mock",
            "--model",
            "demo",
            "--no-approve",
            "--no-session",
        ]

    argv = ["env", "-i", *[f"{k}={v}" for k, v in env.items()], *command, "hi"]
    created = await endpoint.request(
        "terminals",
        {
            "action": "create",
            "key": str(uuid.uuid4()),
            "cwd": str(home),
            "argv": argv,
        },
    )
    while True:
        batch = await endpoint.request(f"terminals/{created['id']}/replies")
        if stream and batch["session"]:
            assert batch["agent"] == name and not batch["replies"]
            return created["id"]
        if batch["replies"]:
            assert batch["agent"] == name and len(batch["replies"]) == 1
            assert batch["replies"][0]["text"] == TEXT
            print(f"{name} delivered the original Markdown")
            return created["id"]
        await asyncio.sleep(0.05)


async def round_trip(browser, terminal, name, endpoint, stream):
    async with await browser.new_page(viewport={"width": 1440, "height": 900}) as pg:
        pg.set_default_timeout(7000)
        await sign_in(pg, "en")
        await select_session(pg, "term:" + terminal)
        await palette(pg, ">annotate")
        async with pg.expect_response(lambda r: "/terminal/replies?" in r.url) as load:
            await pg.click("#readingFollow")
        assert (await load.value).ok
        if stream:
            stream.following.set()
            await stream.started.wait()
            partial = pg.locator("#replyStream")
            await pg.wait_for_function(
                """() => {
                    const preview = document.querySelector("#replyStream");
                    return preview?.getClientRects().length && preview.innerText.includes("Sample 🧪");
                }"""
            )
            elapsed = perf_counter() - stream.sent
            await expect(partial.locator("h1")).to_have_text("Sample 🧪")
            assert "世界" not in await partial.inner_text()
            batch = await endpoint.request(f"terminals/{terminal}/replies")
            assert (
                not batch["replies"]
                and batch["preview"]["text"].strip() == HEAD.strip()
            )
            print(f"{name} first delta visible within {elapsed * 1000:.0f} ms")
            finish = perf_counter()
            stream.finish.set()
        title = reader(pg).locator("#readerScroll h1")
        await expect(title).to_have_text("Sample 🧪")
        if stream:
            await expect(title).to_be_visible()
            await expect(pg.locator("#replyStream")).to_be_hidden()
            print(
                f"{name} final reader visible within {(perf_counter() - finish) * 1000:.0f} ms"
            )
            batch = await endpoint.request(f"terminals/{terminal}/replies")
            assert not batch.get("preview") and len(batch["replies"]) == 1
            assert batch["replies"][0]["text"] == TEXT
        note = "Review sample from Portico"
        await annotate(pg, note)
        await pg.click("#replyAppend")
        field = draft(pg).locator("textarea")
        await expect(field).to_be_focused()
        assert note in await field.input_value()
        assert (
            len((await endpoint.request(f"terminals/{terminal}/replies"))["replies"])
            == 1
        )
        await draft(pg).locator("button.primary").click()
        await expect(pg.locator("#readingNext")).to_be_enabled(timeout=12000)
        await expect(title).to_have_text("Sample 🧪")
        await pg.click("#readingNext")
        await expect(title).to_have_text("Next reply")
        print(f"{name} accepted the reviewed draft and returned a second reply")


CASES = ("codex", "codex-stream", "pi")


async def main(cases=CASES):
    stream = None

    async def respond(request):
        return await scripted(request, stream)

    app = web.Application()
    app.router.add_post("/v1/responses", respond)
    app.router.add_post("/v1/chat/completions", respond)
    runner = web.AppRunner(app)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        url = f"http://127.0.0.1:{runner.addresses[0][1]}/v1"
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            root = Path(tmp)
            async with (
                isolated_hc() as hc,
                host_at(root, hc) as sock,
                studio_workspace(root, sock, probe=True),
                async_playwright() as p,
                await p.chromium.launch(env=browser_env()) as browser,
            ):
                endpoint = HostClient(sock)
                await endpoint.request("info")
                for case in cases:
                    name = case.removesuffix("-stream")
                    stream = None if case == "codex" else Stream()
                    try:
                        async with asyncio.timeout(45):
                            terminal = await exercise(url, root, endpoint, name, stream)
                            await round_trip(browser, terminal, name, endpoint, stream)
                    finally:
                        if stream:
                            stream.following.set()
                            stream.finish.set()
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", choices=CASES)
    case = parser.parse_args().case
    asyncio.run(main((case,) if case else CASES))
