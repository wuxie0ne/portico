"""Complete relative file references in a draft, without preview or delivery."""

import asyncio
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import paired_ade
from tests.ade_targets_e2e import reviewer
from tests.ui import browser_env, delayed, sign_in

STUDIO_TREE = "**/api/studio/files/tree?*"


async def directories(pg, studio, build):
    await pg.click(".agentAdd")
    dialog = pg.locator(".agentStart")
    host = dialog.get_by_label("Host")
    cwd = dialog.get_by_label("Working directory")
    menu = dialog.get_by_role("listbox", name="Workspace directories")
    await expect(host).to_have_value("build")
    await expect(cwd).to_have_value(str(build))
    await cwd.fill("")
    await expect(menu).to_have_text(f"{build}/")
    await cwd.press("Escape")
    await expect(dialog).to_be_visible()
    await expect(menu).to_be_hidden()
    await expect(cwd).to_have_value("")
    await host.focus()
    await host.select_option("studio")
    await expect(cwd).to_have_value("")
    await cwd.focus()
    await expect(menu).to_have_text(f"{studio}/")
    await cwd.press("ArrowDown")
    await cwd.press("Enter")
    await expect(cwd).to_have_value(str(studio))
    await expect(cwd).to_be_focused()
    await cwd.fill("proj")
    await cwd.press("Tab")
    await expect(cwd).to_have_value("proj")
    await cwd.focus()
    await menu.get_by_role("option").click()
    await expect(cwd).to_have_value(str(studio))
    await dialog.get_by_role("button", name="Cancel").click()


async def relative(pg, left, studio, reads):
    field = left.locator("textarea")
    menu = left.get_by_role("listbox", name="Path suggestions")
    await expect(field).to_have_attribute("placeholder", "Message or type @ for paths")
    await field.click()
    await field.press("End")
    async with delayed(pg, STUDIO_TREE) as held:
        await field.press_sequentially("@")
        await asyncio.wait_for(held.wait(), 6)
        await field.press_sequentially("not")
        await expect(left.get_by_role("status").filter(has_text="Loading directory")).to_be_visible()
        await field.press("Enter")
        await expect(field).to_have_value("studio draft @not")
    await expect(menu).to_have_text("notes and files/")
    await field.press("e")
    await field.press("Tab")
    await expect(field).to_have_value("studio draft @'notes and files'/")
    await expect(menu).to_have_text("README.md")
    await field.press("ArrowDown")
    await field.press("Enter")
    await expect(field).to_have_value("studio draft @'notes and files/README.md' ")
    await expect(menu).to_be_hidden()
    assert reads == [("studio", studio), ("studio", studio / "notes and files")]

    await field.fill("See  then explain")
    await field.evaluate("el => el.setSelectionRange(4, 4)")
    await pg.keyboard.insert_text("@src/f")
    await expect(menu).to_have_text("file.txt")
    await menu.get_by_role("option").click()
    await expect(field).to_have_value("See @src/file.txt then explain")
    await expect(field).to_be_focused()
    await expect(left.locator("[data-kind=user]")).to_have_count(0)


async def boundaries(pg, left, studio, reads):
    field = left.locator("textarea")
    menu = left.locator(".agentCompletion")
    reads.clear()
    for text in ["x@example.org", "@../secret", "@/outside", "@src/../", "@.git/config"]:
        await field.fill(text)
    await left.locator(".agentMode").select_option("delegate")
    await field.fill("Please check @src/f")
    await expect(menu).to_be_hidden()
    await left.locator(".agentMode").select_option("prompt")
    await field.focus()
    await expect(menu).to_be_hidden()
    assert not reads
    # A typed symlink must not be passed to the tree API, which resolves
    # aliases. Only a directory found in its parent's listing is traversed.
    async with pg.expect_response(STUDIO_TREE) as response:
        await field.fill("@jump/")
    await (await response.value).finished()
    for _ in "jump/":
        await field.press("Backspace")
    await expect(menu.get_by_role("option")).to_have_count(12)
    await expect(menu).not_to_contain_text("jump")
    await field.press("Escape")
    await expect(menu).to_be_hidden()
    assert reads == [("studio", studio)]

    # The browser's composition text must not trigger directory reads.
    cdp = await pg.context.new_cdp_session(pg)
    await field.fill("")
    await cdp.send("Input.imeSetComposition", {
        "text": "@资", "selectionStart": 2, "selectionEnd": 2,
    })
    await expect(field).to_have_value("@资")
    await expect(menu).to_be_hidden()
    assert len(reads) == 1
    await cdp.send("Input.insertText", {"text": "@资料"})
    await cdp.detach()
    await expect(menu).to_have_text("资料.md")
    await field.press("Escape")
    await expect(field).to_have_value("@资料")
    assert len(reads) == 2


async def switch(pg, left, right, studio, build, reads):
    field = left.locator("textarea")
    other = right.locator("textarea")
    reads.clear()
    async with delayed(pg, STUDIO_TREE) as held:
        await field.fill("Draft @stu")
        await asyncio.wait_for(held.wait(), 6)
        await other.click()
        await other.press("End")
        await other.press_sequentially("@bu")
        await expect(right.locator(".agentCompletion")).to_have_text("build.txt")
    await expect(left.locator(".agentCompletion")).to_be_hidden()
    await expect(other).to_be_focused()
    await other.press("Tab")
    await expect(other).to_have_value("build draft @build.txt ")
    await expect(field).to_have_value("Draft @stu")
    assert reads == [("studio", studio), ("build", build)]
    await expect(pg.locator("[data-kind=user]")).to_have_count(0)
    await other.press("Enter")
    await expect(right.locator("[data-kind=agent]")).to_have_text("Echo: build draft @build.txt")
    await field.focus()
    await expect(left.locator(".agentCompletion")).to_be_hidden()
    await expect(field).to_have_value("Draft @stu")
    await expect(left.locator("[data-kind=user]")).to_have_count(0)


async def main():
    async with (
        paired_ade() as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1440, "height": 860}) as pg,
    ):
        pg.set_default_timeout(8000)
        errors, reads, unexpected = [], [], []
        pg.on("pageerror", errors.append)
        await sign_in(pg, "en")
        await pg.wait_for_function("() => layoutReady")
        studio, build = root / "project", root / "release"
        left = await reviewer(pg, "studio", studio)
        await pg.click("#splitX")
        right = await reviewer(pg, "build", build)
        for name in ["notes and files/README.md", "src/file.txt", "资料.md"]:
            path = studio / name
            path.parent.mkdir(exist_ok=True)
            path.write_text("private data\n")
        for n in range(15):
            (studio / f"text-{n}.txt").touch()
        (studio / "jump").symlink_to(build)

        def observe(request):
            url = urlsplit(request.url)
            if "/files/" not in url.path or "/files/git-" in url.path:
                return
            query = parse_qs(url.query, keep_blank_values=True)
            if url.path.endswith("/tree") and query.get("prefix") == [""]:
                reads.append((url.path.split("/")[2], Path(query["path"][0])))
            else:
                unexpected.append(url.path.rsplit("/", 1)[-1])

        pg.on("request", observe)
        await directories(pg, studio, build)
        assert not reads
        await relative(pg, left, studio, reads)
        await boundaries(pg, left, studio, reads)
        await switch(pg, left, right, studio, build, reads)
        assert not unexpected, unexpected
        assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
