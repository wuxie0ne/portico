"""Late terminal grants must not reroute a key addressed to a control."""

import asyncio
import json
import re
from contextlib import asynccontextmanager

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.gateway import login_code
from tests.host_client import HostClient
from tests.idle_checks import advance
from tests.terminal_journey_e2e import launch, received
from tests.ui import (
    assert_page_input,
    browser_env,
    delayed,
    ready,
    session_button,
    sign_in,
)


async def delay_grants(pg):
    """Hold a real terminal response and record input and paste decisions."""
    held, writes = [], []
    blocked = None
    granted = asyncio.Event()

    def intercept(ws):
        peer = ws.connect_to_server()

        def downstream(data):
            if not blocked:
                return ws.send(data)
            held.append((ws, data))
            if isinstance(data, str) and json.loads(data)["type"] == blocked:
                granted.set()

        def upstream(data):
            if isinstance(data, str):
                kind = json.loads(data)["type"]
                if kind in ("input", "paste", "cancelPaste"):
                    writes.append(kind)
            peer.send(data)

        peer.on_message(downstream)
        ws.on_message(upstream)

    await pg.route_web_socket(re.compile(r"/api/studio/terminal\?"), intercept)

    @asynccontextmanager
    async def hold(action, *, until="ready"):
        nonlocal blocked
        blocked = until
        granted.clear()
        try:
            await action()
            await asyncio.wait_for(granted.wait(), timeout=10)
            yield writes
        finally:
            blocked = None
            for ws, data in held:
                ws.send(data)
            held.clear()

    return hold


@asynccontextmanager
async def resume_login(pg):
    async with pg.expect_response("**/api/idle"):
        await advance(pg, 65)
    await expect(pg.locator("#idleMessage")).to_be_visible()
    await expect(pg.locator("#startup")).to_be_hidden()
    await pg.fill("#login input", await login_code())
    async with delayed(pg, "**/api/machines") as held:
        await pg.locator("#login input").press("Enter")
        await asyncio.wait_for(held.wait(), timeout=5)
        yield
    await assert_page_input(pg, True, 2)


async def repeats(pg, root):
    host = HostClient(root / "host.sock")
    left, right = root / "left", root / "right"
    first, second = await launch(host, left), await launch(host, right)
    for path in (left, right):
        (path / "go").touch()
    await sign_in(pg, "en")
    await session_button(pg, first).press("Enter")
    await ready(pg, first, False)
    await pg.click("#splitX")
    await session_button(pg, second).focus()
    key = pg.keyboard
    await key.down("Enter")
    await ready(pg, second, False)
    active = pg.locator("article.focused .terminalInput")
    await expect(active).to_be_focused()
    await key.down("Enter")
    await key.up("Enter")
    await key.press("r")
    await received(right, b"r")

    # Repetition is normal input in one PTY, even for Enter. Moving across
    # a split, or leaving the original control and returning, ends it.
    screens = pg.locator('article [data-part="screen"]')
    await screens.first.click(position={"x": 40, "y": 40})
    await key.down("Enter")
    await key.down("Enter")
    await received(left, b"\r\r")
    await screens.last.click(position={"x": 40, "y": 40})
    await key.down("Enter")
    await key.up("Enter")
    await key.down("a")
    search = pg.locator("#search")
    await search.focus()
    await key.down("a")
    await expect(search).to_have_value("")
    await screens.last.click(position={"x": 40, "y": 40})
    await key.down("a")
    await key.up("a")
    await key.press("Enter")
    await received(right, b"ra\r")
    await received(left, b"\r\r")

    toggle = pg.locator("#terminalInputToggle")
    await toggle.focus()
    for _ in range(3):
        await key.down("Enter")
    await key.up("Enter")
    await assert_page_input(pg, False, 2)
    await toggle.press("Space")
    await assert_page_input(pg, True, 2)
    await received(right, b"ra\r")


async def exercise(pg, root, enabled):
    host = HostClient(root / "host.sock")
    left, right = root / "left", root / "right"
    first = await launch(host, left)
    second = await launch(host, right)
    for path in (left, right):
        (path / "go").touch()
    await sign_in(pg, "en")
    await session_button(pg, first).press("Enter")
    await ready(pg, first, False)
    await pg.keyboard.press("l")
    await received(left, b"l")

    toggle = pg.locator("#terminalInputToggle")
    if not enabled:
        await toggle.click()
    await pg.click("#splitX")
    delay = await delay_grants(pg)
    launcher = session_button(pg, second)
    async with delay(lambda: launcher.press("Enter")) as writes:
        # Moving away and back to the same button cancels its handoff.
        await expect(launcher).to_be_focused()
        await pg.keyboard.press("Tab")
        await pg.keyboard.press("Shift+Tab")
        await expect(launcher).to_be_focused()
    await assert_page_input(pg, enabled, 2)
    await expect(launcher).to_be_focused()

    recovery = pg.locator("article.focused .paneRecovery")
    retry = recovery.locator(".recoveryRetry")

    async def reconnect():
        await pg.evaluate("socket.close()")
        await expect(retry).to_be_visible()
        await expect(retry).to_be_enabled()
        await pg.evaluate("window.dispatchEvent(new Event('online'))")

    async with delay(reconnect):
        await expect(retry).to_be_hidden()
        await expect(recovery.get_by_role("status")).to_have_text(
            "Reconnecting · Last known screen"
        )
        await pg.locator("#search").focus()
        await pg.keyboard.press("Tab")
        await expect(pg.locator("#quickOpen")).to_be_focused()
    await assert_page_input(pg, enabled, 2)
    await pg.keyboard.press("Enter")
    await expect(pg.locator("#quickQuery")).to_be_focused()
    await pg.keyboard.press("Escape")

    # The input switch can already have focus when a reconnect starts.
    await pg.locator("#addTab").focus()
    await pg.keyboard.press("Tab")
    async with delay(reconnect):
        await expect(toggle).to_be_focused()
    await assert_page_input(pg, enabled, 2)
    await pg.keyboard.press("Space")
    await assert_page_input(pg, not enabled, 2)
    assert not writes and not (right / "keys").exists()

    if enabled:
        await toggle.click()
    await assert_page_input(pg, True, 2)
    await pg.keyboard.press("r")
    await received(right, b"r")
    await received(left, b"l")
    assert writes == ["input"]

    if not enabled:
        return

    # Signing back in exposes the workspace before the fleet refresh ends.
    # No control focused in this window launched the restored terminals.
    async with resume_login(pg):
        await pg.locator("#search").focus()
        await pg.keyboard.press("Tab")
        await expect(pg.locator("#quickOpen")).to_be_focused()
    await pg.keyboard.press("Enter")
    await expect(pg.locator("#quickQuery")).to_be_focused()
    await pg.keyboard.press("Escape")
    async with resume_login(pg):
        await pg.locator("#search").fill("q")
    await pg.keyboard.press("w")
    await expect(pg.locator("#search")).to_have_value("qw")
    await pg.locator("#search").clear()
    assert writes == ["input"]

    async with resume_login(pg):
        pass
    await pg.keyboard.press("t")
    await received(right, b"rt")
    await received(left, b"l")
    assert writes == ["input", "input"]


async def main():
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        async with (
            web_ade({}) as (root, _),
            await browser.new_page(viewport={"width": 1366, "height": 840}) as pg,
        ):
            await repeats(pg, root)
        for enabled in (True, False):
            async with (
                web_ade({}) as (root, _),
                await browser.new_page(viewport={"width": 1366, "height": 840}) as pg,
            ):
                await exercise(pg, root, enabled)


if __name__ == "__main__":
    asyncio.run(main())
