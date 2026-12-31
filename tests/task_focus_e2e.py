"""Desktop task review must leave a sibling TUI's input and grid alone."""

import asyncio
import sys
import uuid

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.git_fixture import repository
from tests.host_client import HostClient
from tests.ui import (
    browser_env,
    palette,
    pane_action,
    ready,
    select_session,
    sign_in,
)

TUI = r"""
import os, signal, tty
tty.setraw(0)

def resized(*_):
    with open("../grids", "a") as grid:
        grid.write("%d,%d\n" % os.get_terminal_size(0))

signal.signal(signal.SIGWINCH, resized)
resized()
os.write(1, b"\x1b[?1049hReview fixture")
while data := os.read(0, 4096):
    with open("../input", "ab") as keys:
        keys.write(b"." * len(data))
"""


async def visits(pg, work, sid):
    await pg.click("#filesButton")
    await pg.locator("[data-file=fileTree]").get_by_text("app.py", exact=True).click()
    await pg.click("[data-file=edit]")
    editor = pg.locator("[data-file=editor] .cm-content")
    await editor.press("Control+End")
    await pg.keyboard.insert_text("draft")
    await pg.keyboard.press("Control+Shift+ArrowLeft")

    # Return from nested pages to the selected word, not to a writable PTY.
    await pg.click("#overviewOpen")
    await expect(pg.locator('#activityFilters [aria-pressed="true"]')).to_be_focused()
    await palette(pg, ">ports")
    await pg.click("#portsClose")
    await pg.click("#overviewClose")
    await expect(editor).to_be_focused()
    await pg.keyboard.press("x")
    await expect(editor).to_contain_text("x")
    await expect(editor).not_to_contain_text("draft")

    await pg.click("#tasksOpen")
    await pg.click("#inboxOpen")
    await pg.click("#machineOpen")
    await pg.click("#machineClose")
    await pg.keyboard.press("Escape")
    await expect(editor).to_be_focused()
    await pg.keyboard.press("y")
    await expect(editor).to_contain_text("xy")

    # The workspace logo returns from a visit. In the workspace itself it
    # still reveals the terminal on purpose.
    await pg.click("#machineOpen")
    await pg.click("#terminalHome")
    await expect(editor).to_be_focused()
    await pg.locator("article:not(.resourcePane) [data-part=screen]").click()
    await expect(pg.locator(".terminalInput")).to_be_focused()

    # Keyboard navigation should instead return to the button that opened Tasks.
    tasks = pg.locator("#tasksOpen")
    await tasks.press("Enter")
    await pg.locator("#taskClose").press("Enter")
    await expect(tasks).to_be_focused()
    await pg.click("#terminalInputToggle")
    await ready(pg, sid, True)
    await editor.focus()
    await palette(pg, ">Activity overview")
    await pg.click("#overviewClose")
    await expect(editor).to_be_focused()
    await pg.keyboard.press("z")
    await expect(editor).to_contain_text("xyz")
    assert not (work / "input").exists()
    assert (work / "project/app.py").read_text() == "value = 2\n"
    await pg.click("#terminalInputToggle")
    await pg.locator("article:not(.resourcePane) [data-part=screen]").click()
    await ready(pg, sid, False)
    pg.once("dialog", lambda dialog: dialog.accept())
    await pg.locator("article.resourcePane [data-part=closePane]").click()


async def inspector(pg, work):
    await pg.locator("#contextReview").press("Enter")
    await expect(pg.locator("#changesList [data-file='app.py']")).to_be_visible()
    # Navigation schedules a later focus() that must not steal the next key.
    await pg.evaluate(
        """() => new Promise(done =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())))"""
    )
    await pg.keyboard.press("ArrowDown")
    await expect(pg.locator("#filesDialog :focus")).to_have_count(1)
    await pg.locator("#inspectorClose").press("Enter")
    await expect(pg.locator(".terminalInput")).to_be_focused()
    await pg.keyboard.press("x")
    async with asyncio.timeout(5):
        while not (work / "input").exists() or not (work / "input").stat().st_size:
            await asyncio.sleep(0.01)
    assert (work / "input").stat().st_size == 1


async def pending_paste(pg):
    # A pending paste makes the terminal non-reusable for other sessions.
    # It must still accept focus changes without a reconnect or a late send.
    assert await pg.evaluate("""() => {
        const clipboardData = new DataTransfer();
        const file = new File(["."], "sample.png", {type: "image/png"});
        file.arrayBuffer = () => new Promise(done => {
            window.finishRead = () => done(new ArrayBuffer(1));
        });
        clipboardData.items.add(file);
        term.textarea.dispatchEvent(new ClipboardEvent("paste", {
            clipboardData, bubbles: true, cancelable: true
        }));
        return active.busy() && !!window.finishRead;
    }""")


async def split(pg, work, sid):
    await pane_action(pg, "Open Git changes in pane")
    await pg.locator(".resourceList button").filter(has_text="app.py").click()
    await expect(pg.locator(".resourcePatch")).to_be_visible()
    peer = pg.locator("#taskContext .taskPeer")
    await expect(peer).to_contain_text("Review fixture")
    await expect(pg.locator("#taskContext button:visible")).to_have_count(1)
    strip = pg.locator("#taskContext")
    height = await strip.evaluate("el => el.offsetHeight")
    # Allow the initial split's 100 ms debounced fit to reach the real TUI.
    await pg.wait_for_timeout(250)
    grids = (work / "grids").read_text()
    await peer.press("Enter")
    await ready(pg, sid, False)
    await expect(pg.locator(".terminalInput")).to_be_focused()
    await expect(pg.locator("#contextGoal")).to_be_visible()
    assert await strip.evaluate("el => el.offsetHeight") == height
    await pg.wait_for_timeout(200)
    await pending_paste(pg)
    await pg.keyboard.press("Alt+Backquote")
    await expect(pg.locator(".resourceArea")).to_be_focused()
    await pg.keyboard.press("ArrowDown")
    await pg.keyboard.press("Alt+Backquote")
    await expect(pg.locator(".terminalInput")).to_be_focused()
    await palette(pg, ">Previous pane")
    await expect(pg.locator(".resourceArea")).to_be_focused()
    await expect(pg.locator(".resourcePatch")).to_be_visible()
    await palette(pg, "Review fixture")
    await expect(pg.locator(".terminalInput")).to_be_focused()
    # Leaving the pane cancels the pending read even if focus returns before
    # the clipboard promise resolves.
    assert await pg.evaluate("!active.busy() && !term.options.disableStdin")
    await pg.keyboard.press("Alt+Backquote")
    await expect(pg.locator(".resourceArea")).to_be_focused()
    await pg.evaluate("finishRead()")
    await pg.keyboard.press("Alt+1")
    await ready(pg, sid, False)
    await pg.wait_for_timeout(200)
    assert (work / "grids").read_text() == grids
    assert (work / "input").stat().st_size == 1

    await pending_paste(pg)
    await pg.click("#terminalInputToggle")
    await ready(pg, sid, True)
    await pg.evaluate("finishRead()")
    await pg.keyboard.press("Alt+2")
    await peer.click()
    await ready(pg, sid, True)
    await pg.keyboard.press("Alt+Backquote")
    await expect(pg.locator(".resourceArea")).to_be_focused()
    await pane_action(pg, "Close view")
    await ready(pg, sid, True)
    await pg.keyboard.press("Alt+Backquote")
    await ready(pg, sid, True)
    assert await pg.evaluate("panels.size === 1 && terminalTabs.length === 1")
    assert (work / "input").stat().st_size == 1


async def reconnected(pg, sid):
    # A freshly granted input connection must not inherit an old focus request.
    await pg.click("#terminalInputToggle")
    await ready(pg, sid, False)
    await pg.locator(".terminalInput").focus()
    await pg.click("#tasksOpen")
    await pg.evaluate("active.socket.close()")
    await ready(pg, sid, False)
    await pg.click("#taskClose")
    await expect(pg.locator('#terminalTabs [aria-selected="true"]')).to_be_focused()


async def main():
    errors = []
    events = []

    def observe(ws):
        if "/terminal?" in ws.url:
            events.append("connect")
            ws.on(
                "framesent",
                lambda frame: (
                    events.append("image") if isinstance(frame, bytes) else None
                ),
            )

    async with (
        web_ade(profiles={}) as (work, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1440, "height": 900}) as pg,
    ):
        root = work / "project"
        await asyncio.to_thread(repository, root)
        endpoint = HostClient(work / "host.sock")
        terminal = await endpoint.request(
            "terminals",
            {
                "action": "create",
                "key": str(uuid.uuid4()),
                "cwd": str(root),
                "argv": [sys.executable, "-I", "-c", TUI],
            },
        )
        sid = "term:" + terminal["id"]
        pg.on("pageerror", errors.append)
        pg.on("websocket", observe)
        pg.set_default_timeout(6500)
        await sign_in(pg, "en", direct_keys=True)
        await select_session(pg, sid, host="studio")
        await expect(pg.locator("#taskContext")).to_be_hidden()
        await pane_action(pg, "Link to a new task")
        await pg.fill("#taskTitle", "Review fixture")
        await pg.fill("#taskGoal", "Keep this goal unsent")
        await pg.click("#taskSave")
        await pg.locator(".taskTerminal .primary").first.click()
        await ready(pg, sid, False)
        await visits(pg, work, sid)
        await inspector(pg, work)
        await split(pg, work, sid)
        assert events == ["connect"]
        await reconnected(pg, sid)
        assert events == ["connect", "connect"]
    assert not errors, errors
    print("Task review focus, terminal input and grid isolation OK")


if __name__ == "__main__":
    asyncio.run(main())
