"""Find files while two different hosts run full-screen terminals."""

import asyncio
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import paired_ade
from tests.git_fixture import git, repository
from tests.host_client import HostClient
from tests.inspector_e2e import activity
from tests.terminal_journey_e2e import launch, received, split_grid
from tests.ui import (
    browser_env,
    delayed,
    palette,
    ready,
    select_session,
    sign_in,
    until,
)


def populate(repo):
    repository(repo)
    (repo / ".git/info/exclude").write_text("go\nsizes\nkeys\n*.skip\n")
    path = repo / "src/security/auth/handlers/local/token.py"
    path.parent.mkdir(parents=True)
    path.write_text("".join(f"remote = {i}\n" for i in range(1, 110)))
    git(repo, "add", "src")
    git(repo, "commit", "-qm", "Add authentication")
    (repo / "token-test.py").write_text("new")
    (repo / "token.skip").write_text("ignored")
    (repo / "src/token.txt").write_text("another file")
    (repo / "消息:12").write_text("literal")
    (repo / "odd\nname").write_text("hidden newline")
    return path


async def exercise(pg, root):
    repo = root / "sample"
    target = await asyncio.to_thread(populate, repo)
    paths = (repo / "ui", repo / "api")
    sessions = []
    for folder, path in zip(("left", "right"), paths, strict=True):
        host = HostClient(root / folder / "host.sock")
        sessions.append(await launch(host, path, folder))
        (path / "go").touch()
    await sign_in(pg, "en", direct_keys=True)
    await select_session(pg, sessions[0], host="studio")
    await pg.click("#splitX")
    await select_session(pg, sessions[1], host="build")
    await split_grid(pg, paths)
    await until(pg, "sessionStorage.porticoPendingRevision == null")
    before = activity(paths)
    calls = []

    def observe(request):
        path = urlsplit(request.url).path
        if "/files/" in path or path == "/api/workspaces" and request.method != "GET":
            calls.append(path)

    pg.on("request", observe)
    query = pg.locator("#quickQuery")
    items = pg.locator("#quickResults [role=option]")
    folder = pg.locator("#quickFolder")
    await pg.keyboard.press("Control+Shift+Period")
    await pg.locator('#quickModes [data-mode="#"]').click()
    await expect(folder).to_contain_text("Build")
    await expect(folder).to_contain_text(str(repo))
    await expect(items.filter(has_text=r"odd\u000aname")).to_have_count(1)
    await query.fill("#token")
    await expect(items).to_have_count(3)
    await query.press("ArrowDown")
    await expect(items.nth(1)).to_have_attribute("aria-selected", "true")
    await query.fill("#auth/token:42")
    await expect(items).to_have_count(1)
    await expect(items).to_contain_text("src/security/auth/handlers/local/")
    await expect(items).to_contain_text("L42")
    assert calls == ["/api/build/files/git-files"]
    await query.press("Enter")
    editor = pg.locator("article.focused [data-file=editor] .cm-content")
    line = editor.locator(".cm-activeLine")
    await expect(line).to_have_text("remote = 42")
    await expect(editor).to_be_focused()
    await expect(pg.locator("article.focused .filesView")).to_be_visible()
    assert calls.count("/api/build/files/preview") == 1
    assert all(path.startswith("/api/build/files/") for path in calls if path != "/api/workspaces")
    await pg.locator("article:not(.resourcePane) [data-part=screen]").nth(1).click()
    await ready(pg, sessions[1], False)
    await expect(pg.locator("#filesDialog")).to_be_hidden()
    await pg.keyboard.press("b")
    await received(paths[1], b"b")
    assert not (paths[0] / "keys").exists()

    # The test hosts share a filesystem. Change the file to prove the second
    # host doesn't activate the first host's tab with the same absolute path.
    target.write_text(target.read_text().replace("remote", "studio"))
    await pg.keyboard.press("Alt+1")
    await ready(pg, sessions[0], False)
    calls.clear()
    await pg.keyboard.press("Control+Shift+Period")
    await query.fill(">find file by name")
    await query.press("Enter")
    await expect(query).to_have_value("#")
    await query.fill("#" + str(target) + ":46")
    await expect(items).to_have_count(1)
    await query.press("Enter")
    await expect(line).to_have_text("studio = 46")
    await expect(pg.locator("article.focused .paneHost")).to_contain_text("Studio")
    await until(pg, "sessionStorage.porticoPendingRevision == null")
    assert calls.count("/api/studio/files/preview") == 1
    assert all(path.startswith("/api/studio/files/") for path in calls if path != "/api/workspaces")
    assert [k for _, k in activity(paths)] == [before[0][1], b"b"]

    # Switching to an open editor uses the original host's buffer and line.
    # Only an explicit reveal may change the file tree's write destination.
    calls.clear()
    await pg.click("#quickOpen:visible, #quickBar:visible")
    await query.fill("token.py")
    await expect(items).to_have_count(2)
    await expect(pg.locator("#quickOpenInPane")).to_be_hidden()
    await items.filter(has_text="Build").click()
    await expect(line).to_have_text("remote = 42")
    await expect(editor).to_be_focused()
    await expect(pg.locator("article.focused [data-file=fileOrigin]")).to_have_text("Build")
    assert not calls
    await pg.locator("article.focused .fileTab.selected").click(button="right")
    await pg.locator("#contextActions").get_by_text("Reveal in file tree").click()
    await expect(pg.locator("article.focused [data-file=fileTree]").get_by_text("token.py", exact=True)).to_be_focused()
    for _ in range(2):
        await pg.locator("article.resourcePane [data-part=closePane]").first.evaluate("el => el.click()")
    await pg.keyboard.press("Alt+1")
    await ready(pg, sessions[0], False)
    await until(pg, "sessionStorage.porticoPendingRevision == null")

    # A delayed reply cannot replace another mode after dismissal.
    calls.clear()
    async with delayed(pg, "**/files/git-files?*") as held:
        await pg.keyboard.press("Control+Shift+Period")
        await query.fill("#auth token")
        await asyncio.wait_for(held.wait(), 5)
        await query.fill(">Find file by name")
    await expect(items).to_have_count(1)
    await expect(items).to_contain_text("Find file by name")
    await pg.keyboard.press("Escape")
    assert calls == ["/api/studio/files/git-files"]
    await pg.keyboard.press("a")
    await received(paths[0], b"a")
    await received(paths[1], b"b")

    # A pane change during a listing must never retarget the search to a
    # second machine, even if the repository has exactly the same name.
    calls.clear()
    async with delayed(pg, "**/files/git-files?*") as held:
        await pg.keyboard.press("Control+Shift+Period")
        await query.fill("#token")
        await asyncio.wait_for(held.wait(), 5)
        await pg.evaluate("focusPane([...panels].find(p => p.target.host === 'build'))")
    await expect(pg.locator("#quickFileNote")).to_contain_text("directory changed")
    await expect(items).to_have_count(0)
    await query.press("Enter")
    await expect(query).to_be_focused()
    await query.press("Escape")
    assert calls == ["/api/studio/files/git-files"]
    await pg.keyboard.press("Alt+1")
    await ready(pg, sessions[0], False)

    # A read-only terminal remains read-only. Only the explicit request to
    # keep the file as a pane may resize the grid or update the shared layout.
    await pg.click("#terminalInputToggle")
    await ready(pg, sessions[0], True)
    locked = activity(paths)
    await palette(pg, "#消息:12")
    await expect(editor).to_have_text("literal")
    await pg.locator("article.focused [data-part=closePane]").click()
    await ready(pg, sessions[0], True)
    assert [k for _, k in activity(paths)] == [k for _, k in locked]
    await palette(pg, "#auth/token:92", shift=True)
    await expect(pg.locator("article.focused .cm-activeLine")).to_have_text(
        "studio = 92"
    )
    await expect(pg.locator("article.resourcePane")).to_have_count(1)
    await expect(pg.locator("#filesDialog")).to_be_hidden()
    await until(pg, "sessionStorage.porticoPendingRevision == null")
    assert "/api/workspaces" in calls
    await received(paths[0], b"a")
    await received(paths[1], b"b")


async def main():
    errors = []
    async with (
        paired_ade() as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1280, "height": 800}) as pg,
    ):
        pg.on("pageerror", errors.append)
        pg.set_default_timeout(7500)
        await exercise(pg, root)
    assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
