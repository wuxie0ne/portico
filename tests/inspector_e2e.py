"""Inspect files and Git from either side of a live terminal split."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.git_fixture import git, repository
from tests.host_client import HostClient
from tests.terminal_journey_e2e import launch, received, split_grid
from tests.ui import browser_env, draft, part, ready, select_session, sign_in, until


def modules(repo, paths):
    # The two working directories deliberately contain different app.py files.
    (repo / ".git/info/exclude").write_text("go\nkeys\nsizes\n")
    for path in paths:
        (path / "app.py").write_text("value = 1\n")
    git(repo, "add", "--", "*.py")
    git(repo, "commit", "-qm", "Add both modules")
    for i, path in enumerate(paths):
        (path / "app.py").write_text(f"value = {i + 2}\n")


def activity(paths):
    return [
        (
            (p / "sizes").read_bytes(),
            (p / "keys").read_bytes() if (p / "keys").exists() else b"",
        )
        for p in paths
    ]


async def inspect(pg, paths, index, label):
    await split_grid(pg, paths)
    await until(pg, "sessionStorage.porticoPendingRevision == null")
    before = activity(paths)
    writes = []

    def observe(request):
        if request.url.endswith("/api/workspaces") and request.method == "POST":
            writes.append(request.method)

    pg.on("request", observe)
    files = pg.locator("#tabBar #filesButton")
    changes = pg.locator("#tabBar #paneChanges")
    await expect(changes).to_be_enabled()
    await expect(changes).to_have_accessible_name(
        "Inspect Git changes for current pane"
    )
    assert label in await changes.get_attribute("title")
    await changes.click()
    panel = pg.locator("#filesDialog.floatingInspector")
    await expect(panel).to_be_visible()
    origin = panel.locator("#inspectorOrigin")
    await expect(origin).to_be_visible()
    await expect(origin).to_contain_text("Studio")
    await expect(origin).to_contain_text(label)
    assert await origin.evaluate("el => el.scrollWidth <= el.clientWidth")
    await expect(panel.locator("#inspectorTabs [data-tab=changes]")).to_be_focused()
    await expect(pg.locator("#readerGrip")).to_be_hidden()
    # Leave the source visible. The opposite terminal's title must not look
    # like the heading of this diff, even when opening from the right.
    assert await panel.evaluate("""el => {
        const box = el.getBoundingClientRect();
        const src = document.querySelector("article.focused").getBoundingClientRect();
        const title = document.querySelector("article:not(.focused) .paneTitle").getBoundingClientRect();
        return (box.right <= src.left + 1 || box.left >= src.right - 1) &&
            el.contains(document.elementFromPoint(title.x + title.width/2, title.y + title.height/2));
    }""")
    expected = f"value = {index + 2}"
    await expect(changes).to_have_attribute("aria-pressed", "true")
    await expect(pg.locator("#inspectorTabs [data-tab=changes]")).to_be_focused()
    file = paths[index].name + "/app.py"
    await pg.locator(f'#changesList button[data-file="{file}"]').click()
    await expect(pg.locator("#diffView")).to_contain_text(expected)
    await pg.wait_for_timeout(180)
    await pg.keyboard.press("Escape")
    await expect(pg.locator("#filesDialog")).to_be_hidden()
    await expect(pg.locator("article.focused .terminalInput")).to_be_focused()
    await pg.wait_for_timeout(350)
    pg.remove_listener("request", observe)
    assert not writes
    assert activity(paths) == before
    await files.click()
    view = pg.locator("article.focused .filesView")
    row = view.get_by_role("button", name="app.py", exact=True)
    await expect(row).to_be_visible()
    await pg.wait_for_timeout(350)
    settled = activity(paths)
    await row.click()
    await expect(view.locator(".cm-content")).to_contain_text(expected)
    await pg.wait_for_timeout(350)
    assert activity(paths) == settled
    await part(pg, "closePane").click()
    await pg.wait_for_timeout(500)
    # A separate tab releases PTY size ownership while the split is parked.
    await pg.evaluate("for (const p of panels) if (p.owner === 'free') p.setSizeControl('take')")
    await split_grid(pg, paths)
    before = activity(paths)
    await pg.keyboard.press("k")
    await received(paths[index], before[index][1] + b"k")
    assert activity(paths)[1 - index] == before[1 - index]


async def toolbar(pg, paths):
    await pg.click("#sidebar")
    await expect(pg.locator("#sessionSidebar")).to_be_hidden()
    await split_grid(pg, paths)
    before = activity(paths)
    await pg.click("#paneChanges")
    await expect(pg.locator("#changesPane")).to_be_visible()
    await pg.click("#paneChanges")
    await expect(pg.locator("#filesDialog")).to_be_hidden()
    await expect(pg.locator("article.focused .terminalInput")).to_be_focused()
    await pg.keyboard.press("Control+Shift+Period")
    await pg.fill("#quickQuery", ">inspect git")
    await pg.keyboard.press("Enter")
    await expect(pg.locator("#inspectorTabs [data-tab=changes]")).to_be_focused()
    await expect(pg.locator("#changesList")).to_contain_text("api/app.py")
    await pg.keyboard.press("Escape")
    await expect(pg.locator("article.focused .terminalInput")).to_be_focused()
    assert activity(paths) == before
    await pg.click("#sidebar")


async def edit_beside_four(pg, host, paths):
    for index, label in enumerate(("logs", "watch")):
        path = paths[0].parent / label
        sid = await launch(host, path, label)
        (path / "go").touch()
        await pg.keyboard.press(f"Alt+{1 + index * 2}")
        await pg.click("#splitY")
        await select_session(pg, sid, host="studio")
        paths += (path,)
    await pg.keyboard.press("Alt+1")
    await part(pg, "draftOpen").click()
    text = draft(pg).locator("textarea")
    await text.fill("draft")
    await text.evaluate("el => el.setSelectionRange(1, 3)")
    await split_grid(pg, paths)
    await pg.click("#filesButton")
    await expect(pg.locator("#terminalTabs [role=tab]")).to_have_count(2)
    await pg.locator("[data-file=fileTree]").get_by_text("app.py", exact=True).click()
    await pg.click("[data-file=edit]")
    editor = pg.locator("[data-file=editor] .cm-content")
    await editor.press("Control+a")
    await pg.keyboard.insert_text("Unsent edit")
    await pg.click("[data-file=expandReader]")
    await pg.click("[data-file=expandReader]")
    await pg.locator("#terminalTabs [role=tab]").first.click()
    await expect(text).to_have_value("draft")
    await pg.locator("#terminalTabs [role=tab]").last.click()
    await expect(editor).to_have_text("Unsent edit")
    await expect(pg.locator("[data-file=save]")).to_be_enabled()
    assert (paths[0] / "app.py").read_text() == "value = 2\n"


async def exercise(pg, root):
    host = HostClient(root / "host.sock")
    repo = root / "project"
    await asyncio.to_thread(repository, repo)
    paths = (repo / "api", repo / "ui")
    labels = ("server", "tests")
    sessions = []
    for path, label in zip(paths, labels, strict=True):
        sessions.append(await launch(host, path, label))
        (path / "go").touch()
    await asyncio.to_thread(modules, repo, paths)
    await sign_in(pg, "en", direct_keys=True)
    await select_session(pg, sessions[0], host="studio")
    await pg.click("#splitX")
    await select_session(pg, sessions[1], host="studio")
    await inspect(pg, paths, 1, labels[1])
    await pg.set_viewport_size({"width": 980, "height": 690})
    await inspect(pg, paths, 1, labels[1])
    await toolbar(pg, paths)
    await pg.set_viewport_size({"width": 1920, "height": 1080})
    await pg.keyboard.press("Alt+1")
    await ready(pg, sessions[0], False)
    await inspect(pg, paths, 0, labels[0])
    await edit_beside_four(pg, host, paths)


async def main():
    errors = []
    async with (
        web_ade({}) as (root, _),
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
