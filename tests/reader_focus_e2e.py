"""Keep terminal grants and delayed clipboard reads out of a focused reader."""

import asyncio
import sys

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agents_e2e import chat, choose_view, send, start
from tests.host_client import HostClient
from tests.reply_reader_e2e import MARKDOWN, reader
from tests.terminal_focus_e2e import delay_grants
from tests.terminal_journey_e2e import TUI, launch, received
from tests.ui import browser_env, palette, pending_paste, session_button, sign_in


async def image_paste(pg, root, hold, screen, document, expected):
    # Use the gateway's own PNG without touching the system clipboard.
    await pg.evaluate("""async () => {
        const png = await (await fetch("/portico-192.png")).blob();
        Object.defineProperty(navigator, "clipboard", {
            value: {read: async () => [{types: ["image/png"], getType: async () => png}]}
        });
    }""")

    async def paste():
        await screen.click(button="right")
        await pg.get_by_role("menuitem", name="Paste", exact=True).click()

    folder = root / "attachments"
    async with hold(paste, until="staged") as writes:
        (cancelled,) = folder.glob("clip-*.png")
        await document.click()
        await screen.click()
    async with asyncio.timeout(5):
        while cancelled.exists() and "paste" not in writes:
            await asyncio.sleep(0.02)
    assert not cancelled.exists() and writes[-1] == "cancelPaste"
    async with hold(paste, until="staged"):
        (accepted,) = folder.glob("clip-*.png")
    await received(
        root / "terminal", expected + b"\x1b[200~" + bytes(accepted) + b"\x1b[201~"
    )
    assert writes[-1] == "paste"


async def compose(pg, note):
    # Replace the middle of an existing comment. Committing a candidate
    # must neither submit the comment nor send any text to the split PTY.
    await note.focus()
    await note.evaluate("el => el.setSelectionRange(2, 4)")
    session = await pg.context.new_cdp_session(pg)

    async def preedit(text):
        await session.send(
            "Input.imeSetComposition",
            {"text": text, "selectionStart": len(text), "selectionEnd": len(text)},
        )

    try:
        for text in ("pin", "pizhu"):
            await preedit(text)
            await expect(note).to_have_value(f"ab{text}xx")
        assert await note.evaluate("""el => [[true, 13], [false, 229]].every(
            ([isComposing, keyCode]) => el.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Enter", isComposing, keyCode, ctrlKey: true, bubbles: true,
                cancelable: true
            })))""")
        await session.send("Input.insertText", {"text": "批注"})
        await expect(note).to_have_value("ab批注xx")
        await preedit("quxiao")
        await expect(note).to_have_value("ab批注quxiaoxx")
        await preedit("")
        await expect(note).to_have_value("ab批注xx")
        await expect(note).to_be_focused()
    finally:
        await session.detach()


async def exercise(pg, root, enabled):
    directory = root / "terminal"
    images = enabled and sys.platform.startswith("linux")
    # As in test_hc_stream, a disposable foreground program identifies
    # itself as an image recipient. No model process is started.
    program = TUI
    if images:
        program = 'import ctypes\nctypes.CDLL(None).prctl(15,b"codex",0,0,0)\n' + TUI
    sid = await launch(HostClient(root / "host.sock"), directory, program=program)
    (directory / "go").touch()
    await sign_in(pg, "en")
    await start(pg, "Reader", root)
    await choose_view(pg, "plannotator")
    await send(pg, "First draft\n\n## Verification")
    frame = pg.frame_locator(".agentReading iframe")
    heading = frame.locator("#readerScroll h2")
    await expect(heading).to_have_text("Verification", timeout=15000)
    toggle = pg.locator("#terminalInputToggle")
    if not enabled:
        await toggle.click()
    await pg.click("#splitX")
    right = pg.locator("#terminalPanel article").last
    screen = right.locator("[data-part=screen]")
    hold = await delay_grants(pg)
    async with hold(lambda: session_button(pg, sid).click()) as writes:
        await frame.locator("#readerGlobal").click()
        note = frame.locator("[data-comment-popover] textarea")
        await expect(note).to_be_focused()
        await pg.keyboard.type("ab")
        await expect(chat(pg)).to_be_visible()
    await expect(right.locator("[data-part=keys]")).to_have_js_property("hidden", False)
    await pg.keyboard.type("cd")
    await expect(note).to_have_value("abcd")
    # A held key can cross an iframe boundary. Both documents enforce
    # their own focus lifetime without forwarding typed text or key codes.
    search = pg.locator("#search")
    await search.focus()
    await pg.keyboard.down("a")
    await note.focus()
    await pg.keyboard.down("a")
    await pg.keyboard.up("a")
    await expect(note).to_have_value("abcd")
    await note.press("End")
    await pg.keyboard.down("x")
    await pg.keyboard.down("x")
    await search.focus()
    await pg.keyboard.down("x")
    await pg.keyboard.up("x")
    await expect(search).to_have_value("a")
    await search.clear()
    await expect(note).to_have_value("abcdxx")
    await compose(pg, note)
    await frame.locator("[data-comment-card-submit]").click()
    await chat(pg).get_by_role("button", name="Append to draft").click()
    await expect(chat(pg).locator("textarea")).to_be_focused()
    assert (await chat(pg).locator("textarea").input_value()).count("ab批注xx") == 1
    if not enabled:
        await screen.click()
        await pg.keyboard.press("x")
        await toggle.click()
    assert not writes and not (directory / "keys").exists()
    await screen.click()
    await pg.keyboard.press("k")
    await received(directory, b"k")
    assert writes == ["input"]
    if not enabled:
        return

    async with pending_paste(pg, screen):
        await heading.click()
        await expect(chat(pg)).to_be_visible()
    await palette(pg, ">plannotator")
    await pg.click("#inspectorDock")
    await pg.fill("#readingPaste", MARKDOWN)
    await pg.locator("#readingPaste").press("Control+Enter")
    document = reader(pg).locator("#readerScroll h1")
    await expect(document).to_have_text("First proposal")
    # The standalone reader and sidebar leave the terminal pane selected.
    # Even returning to its input cannot renew an earlier paste request.
    async with pending_paste(pg, screen):
        await document.click()
        await screen.click()
    async with pending_paste(pg, screen):
        await pg.locator("#search").click()
    async with pending_paste(pg, screen):
        pass
    # Check the complete sequence through the next typed key.
    await pg.keyboard.press("q")
    expected = b"k\x1b[200~sample\x1b[201~q"
    await received(directory, expected)
    assert writes == ["input"] * 3
    if images:
        await image_paste(pg, root, hold, screen, document, expected)


async def main():
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        for enabled in (True, False):
            async with (
                web_ade(probe=False) as (root, _),
                await browser.new_page(viewport={"width": 1620, "height": 900}) as pg,
            ):
                pg.set_default_timeout(8000)
                await exercise(pg, root, enabled)


if __name__ == "__main__":
    asyncio.run(main())
