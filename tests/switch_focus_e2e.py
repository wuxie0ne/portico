"""A terminal chosen in Quick switch receives keys only after a valid handoff."""

import asyncio
import re
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.git_fixture import repository
from tests.host_client import HostClient
from tests.terminal_focus_e2e import delay_grants
from tests.terminal_journey_e2e import launch, received
from tests.ui import browser_env, palette, ready, select_session, terminal_page


async def sidebar(pg):
    reads = []

    def observe(request):
        path = urlsplit(request.url).path
        if path.endswith(("/cwd", "/git-files", "/git-status")):
            reads.append(path.rsplit("/", 1)[-1])

    pg.on("request", observe)
    search = pg.locator("#search")
    query = pg.locator("#quickQuery")
    items = pg.locator("#quickResults [role=option]")
    await search.focus()
    cdp = await pg.context.new_cdp_session(pg)
    await cdp.send(
        "Input.imeSetComposition",
        {"text": "qianduan", "selectionStart": 8, "selectionEnd": 8},
    )
    await search.dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    await expect(query).to_be_hidden()
    await cdp.send("Input.insertText", {"text": "前端"})
    await pg.keyboard.type(" Studio web")
    await expect(pg.locator("#hosts .paneRow:visible")).to_have_count(1)

    # Even after badge data expires, filtering the same local rows should
    # not refresh Git status for every directory in the workspace.
    async with pg.expect_response("**/files/git-status?*"):
        await pg.click("#byWorkspace")
    await expect(
        pg.locator("#workspaceList .workspaceGit:visible").first
    ).to_be_visible()
    reads.clear()
    await search.evaluate("""field => {
        const now = Date.now;
        Date.now = () => now() + 31000;
        try {
            field.value = "Studio 前端";
            field.dispatchEvent(new InputEvent("input", {bubbles: true}));
        } finally {
            Date.now = now;
        }
    }""")
    await expect(pg.locator("#workspaceList .workspaceSession:visible")).to_have_count(
        1
    )
    await pg.click("#byHost")
    assert not reads

    # Only an explicit switcher prefix or mode button may change the search
    # scope. Enter on a named session must not read a repository or run a command.
    for text in (
        "ＳＴＵＤＩＯ Web 前端",
        ">Activity overview",
        "@handoff",
        "!urgent",
        "＃ticket",
        "#ticket",
    ):
        await search.fill(text)
        await expect(pg.locator("#hosts .paneRow:visible")).to_have_count(1)
        await search.press("Enter")
        await expect(query).to_have_value(text)
        await expect(pg.locator('#quickModes [data-mode=""]')).to_have_attribute(
            "aria-pressed", "true"
        )
        await expect(items).to_have_count(1)
        if text != "#ticket":
            await pg.keyboard.press("Escape")
    # Backspace at the start is a cancelled edit. Appending a suffix and
    # removing it must still match the session, even after a live refresh.
    for key in ("Home", "Backspace", "End", "x", "Backspace"):
        await query.press(key)
    await expect(items).to_contain_text("#ticket third")
    assert not reads
    await pg.locator('#quickModes [data-mode="#"]').click()
    await expect(query).to_have_value("#ticket")
    await expect(items).to_contain_text("ticket.txt")
    assert reads == ["cwd", "git-files"]
    await query.fill("")
    await cdp.send(
        "Input.imeSetComposition",
        {"text": "#ticket", "selectionStart": 7, "selectionEnd": 7},
    )
    await query.dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    await cdp.send("Input.insertText", {"text": "前端"})
    await cdp.detach()
    await expect(query).to_have_value("前端")
    await expect(items).to_contain_text("前端 Web second")
    assert reads == ["cwd", "git-files"]
    await pg.keyboard.press("Escape")
    await search.clear()
    pg.remove_listener("request", observe)


async def exercise(pg, root, sessions):
    await select_session(pg, sessions["original"])
    await sidebar(pg)
    await pg.click("#filesButton")
    await pg.locator("[data-file=fileTree]").get_by_text("draft.txt", exact=True).click()
    await pg.click("[data-file=edit]")
    editor = pg.locator("[data-file=editor] .cm-content")
    await editor.press("Control+End")
    await pg.keyboard.insert_text(" draft")
    launch_button = pg.locator("#quickOpen")
    await launch_button.click()
    await pg.fill("#quickQuery", "second")
    await pg.keyboard.press("Escape")
    await expect(editor).to_be_focused()

    # Initial attach and a cached view must agree on the next key's owner.
    terminal = pg.locator("article.focused .terminalInput")
    for name in ("second", "original"):
        if not await editor.is_visible():
            await palette(pg, "unsaved")
        await editor.focus()
        await launch_button.click()
        await pg.fill("#quickQuery", name)
        await pg.locator('#quick [aria-selected="true"]').click()
        await ready(pg, sessions[name], False)
        await expect(terminal).to_be_focused()
        await pg.keyboard.press("a")
        await received(root / name, b"a")

    search = pg.locator("#search")
    await search.fill("third")
    await search.press("Enter")
    await expect(pg.locator("#quickQuery")).to_be_focused()
    await pg.keyboard.down("Enter")
    await ready(pg, sessions["third"], False)
    await expect(terminal).to_be_focused()
    # Holding the confirmation key cannot submit a line to the new PTY.
    await pg.keyboard.down("Enter")
    await pg.keyboard.up("Enter")
    await pg.keyboard.press("Enter")
    await pg.keyboard.press("b")
    await received(root / "third", b"\rb")
    await expect(search).to_have_value("third")
    await search.clear()

    await palette(pg, ">Split left and right")
    await expect(pg.locator("article.focused .startHere")).to_be_focused()
    delay = await delay_grants(pg)
    async with delay(lambda: palette(pg, "pending")) as writes:
        await expect(launch_button).to_be_focused()
        await pg.keyboard.press("x")
        await pg.locator("#search").focus()
    await ready(pg, sessions["pending"], False)
    await expect(pg.locator("#search")).to_be_focused()
    await palette(pg, "unsaved")
    await editor.press("Control+End")
    await pg.keyboard.press("y")
    await expect(editor).to_have_text("base drafty")

    await pg.click("#terminalInputToggle")
    await pg.click("#sidebar")
    await palette(pg, "pending")
    await palette(pg, "locked")
    await ready(pg, sessions["locked"], True)
    await expect(pg.locator("#quickBar")).to_be_focused()
    await pg.keyboard.press("z")

    # A locked pane cannot focus its PTY. Explicit navigation must not drop
    # the next key back into the editor that opened the command palette.
    for command, name in (
        ("Previous tab", "pending"),
        ("Focus pane 1", "third"),
        ("Focus pane 2", "pending"),
        ("Next tab", "locked"),
    ):
        await pg.click("#quickBar")
        await pg.fill("#quickQuery", ">" + command)
        await pg.keyboard.down("Enter")
        await ready(pg, sessions[name], True)
        await pg.keyboard.down("Enter")
        await pg.keyboard.up("Enter")
        await expect(pg.locator("#quickBar")).to_be_focused()
        await pg.keyboard.press("x")
    await received(root / "third", b"\rb")
    await palette(pg, "unsaved")
    await expect(editor).to_have_text("base drafty")

    # A missing terminal cannot redirect the next key to the previous draft.
    await pg.click("#terminalInputToggle")
    await pg.route_web_socket(
        re.compile(r"/api/studio/terminal\?"),
        lambda ws: ws.send('{"type":"exit","missing":true}'),
    )
    await editor.focus()
    await palette(pg, "unavailable")
    recovery = pg.locator("article.focused .paneRecovery")
    await expect(recovery).to_have_attribute("data-state", "missing")
    await expect(pg.locator("#quickBar")).to_be_focused()
    await pg.keyboard.press("q")
    await palette(pg, "unsaved")
    await expect(editor).to_have_text("base drafty")
    assert not writes
    for name in ("pending", "locked", "unavailable"):
        assert not (root / name / "keys").exists()


async def main():
    async with (
        web_ade(profiles={}) as (work, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        host = HostClient(work / "host.sock")
        root = work / "project"
        await asyncio.to_thread(repository, root)
        (root / "ticket.txt").write_text("test")
        sessions = {}
        for name, label in (
            ("original", "original"),
            ("second", "前端 Web second"),
            ("third", "#ticket third"),
            ("pending", "@handoff pending"),
            ("locked", "!urgent locked"),
            ("unavailable", ">Activity overview unavailable"),
        ):
            sessions[name] = await launch(host, root / name, label)
            (root / name / "go").touch()
        (root / "original/draft.txt").write_text("base")
        async with terminal_page(browser, width=1440) as pg:
            await exercise(pg, root, sessions)
    print("Quick switch focus, late and failed attachments, and PTY isolation OK")


if __name__ == "__main__":
    asyncio.run(main())
