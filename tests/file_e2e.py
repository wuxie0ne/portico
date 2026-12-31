"""File access, editor navigation and unsaved drafts through an isolated ADE host."""

import asyncio
import re
import tempfile
from pathlib import Path

from PIL import Image
from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.gateway import login_code
from tests.host_client import HostClient
from tests.isolated import launch_terminal
from tests.terminal_journey_e2e import launch, received
from tests.ui import (
    delayed,
    expect_reachable,
    expect_suffix,
    palette,
    pending_paste,
    select_session,
    session_button,
    sign_in,
    terminal_page,
)


async def open_editors(browser):
    async with web_ade({}) as (root, _):
        work = root / "work"
        folder = work / "src"
        folder.mkdir(parents=True)
        suffixes = ["a.test.ts", "b.test.ts", "c.test.ts", "正式版.ts", "预览版.ts"]
        names = ["#draft.ts", *(f"z-component-collaboration-{s}" for s in suffixes)]
        for name in names:
            (folder / name).write_text("original")
        for i in range(90):
            (folder / f"note-{i}.txt").touch()
        sid = await launch_terminal(root / "host.sock", "project", "cat", cwd=work)
        async with terminal_page(browser, width=1920) as pg:
            await select_session(pg, sid)
            await pg.click("#filesButton")
            target = pg.locator("[data-file=target]")
            tree = pg.locator("[data-file=fileTree]")
            await expect(target).to_have_value(str(work))
            await pg.click("article.focused [data-part=closePane]")
            (work / "created.txt").touch()
            await pg.click("#filesButton")
            await expect(tree.get_by_text("created.txt", exact=True)).to_be_visible()
            await pg.click("#zoom")
            await target.fill(str(folder))
            await target.press("Enter")
            await tree.locator("input:visible").fill(".ts")
            await expect(tree.locator('[data-kind="file"]')).to_have_count(len(names))
            editor = pg.locator("[data-file=editor] .cm-content")
            for name in names:
                await tree.get_by_text(name, exact=True).dblclick()
                await expect(editor).to_have_text("original")
                if name == names[0]:
                    await pg.click("[data-file=edit]")
                    await editor.press("Control+a")
                    await pg.keyboard.insert_text("in memory")
            await pg.click("#zoom")
            await pg.click("#zoom")
            await expect(target).to_have_value(str(folder))
            await expect(tree.locator("input")).to_have_value(".ts")
            await pg.set_viewport_size({"width": 1366, "height": 800})
            await expect(
                pg.locator(".fileTab.selected button").first
            ).to_be_in_viewport(ratio=1)
            strip = pg.locator("[data-file=fileTabs]")
            captions = strip.locator(".fileTab > button:first-child > span")
            for name, suffix in zip(names[1:], suffixes, strict=True):
                row = tree.get_by_role("button", name=name, exact=True)
                await expect_suffix(row, suffix)
                await expect_suffix(captions.filter(has_text=name), suffix)
            start = await strip.evaluate("el => el.scrollLeft")
            await strip.hover()
            await pg.mouse.wheel(0, -100)
            await pg.wait_for_function(
                "x => document.querySelector('[data-file=fileTabs]').scrollLeft < x", arg=start
            )
            assert await strip.evaluate("""el =>
                [{deltaX: 4}, {ctrlKey: true}, {metaKey: true}, {altKey: true}, {shiftKey: true}]
                  .every(opt => el.dispatchEvent(new WheelEvent("wheel", {
                    deltaY: 5, bubbles: true, cancelable: true, ...opt
                  })))""")
            switcher = pg.locator("[data-file=listOpenFiles]")
            await expect(switcher).to_have_accessible_name(
                re.compile("6 files.*Unsaved 1")
            )
            await switcher.press("Enter")
            query = pg.locator("#quickQuery")
            options = pg.locator("#quickResults [role=option]")
            await expect(options).to_have_count(len(names))
            await query.press("ArrowDown")
            await pg.evaluate("updateFileHosts()")
            await expect(options.nth(1)).to_have_attribute("aria-selected", "true")
            await expect(options.nth(1).locator("svg")).to_have_count(1)
            await query.fill("#draft")
            await expect(pg.locator("#quickFolder")).to_be_hidden()
            await query.press("Enter")
            await expect(editor).to_be_focused()
            await expect(editor).to_have_text("in memory")
            await editor.press("Control+z")
            await expect(editor).to_have_text("original")
            await editor.press("Control+Shift+z")
            await pg.click("[data-file=hideReader]")
            await palette(pg, "unsaved")
            await expect(editor).to_be_focused()
            await expect(editor).to_have_text("in memory")
            assert (folder / names[0]).read_text() == "original"

            # A delete can finish while the switcher is open. Do not land
            # on a different file when the selected buffer disappears.
            await tree.get_by_text(names[1], exact=True).click(button="right")
            await pg.locator("#contextActions").get_by_text("Delete…").click()
            async with delayed(pg, "**/files/delete?*") as held:
                await (
                    pg.get_by_role("alertdialog")
                    .get_by_text("Delete permanently")
                    .click()
                )
                await asyncio.wait_for(held.wait(), 5)
                await pg.click("#quickOpen")
                await query.fill("z-component")
                await expect(options).to_have_count(5)
            await expect(pg.locator("#quickLost")).to_be_visible()
            await query.press("Enter")
            await expect(query).to_be_focused()
            await query.press("Escape")

            # Reveal a tab on the second page of an unfiltered directory.
            await palette(pg, names[-1])
            await pg.click("[data-file=rootTarget]")
            await expect(tree.get_by_text("src", exact=True)).to_be_visible()
            await palette(pg, ">reveal in file tree")
            await expect(tree.get_by_text(names[-1], exact=True)).to_be_focused()
            await pg.set_viewport_size({"width": 3000, "height": 790})
            await pg.click("#zoom")
            await tree.get_by_text(names[-1], exact=True).focus()
            await pg.set_viewport_size({"width": 1024, "height": 790})
            await expect(pg.locator("[data-file=fileBack]")).to_be_visible()
            await expect(pg.locator(".fileTab.selected button").first).to_be_focused()
            await expect(
                pg.locator(".fileTab.selected button").first
            ).to_be_in_viewport(ratio=1)
            await pg.set_viewport_size({"width": 390, "height": 844})
            await expect(pg.locator("#undoNotices")).to_be_empty(timeout=10000)
            await expect_reachable(switcher, touch=True)
            await switcher.click()
            await query.fill("unsaved")
            await query.press("Enter")
            await expect(editor).to_have_text("in memory")
            await expect(editor).not_to_be_focused()
    print(
        "Open editors, tab overflow, draft undo, retained directory and paginated reveal OK"
    )


async def reading_position(pg, base):
    tree = pg.locator("[data-file=fileTree]")
    for name in ("one", "two"):
        folder = base / name
        folder.mkdir()
        Image.new("RGB", (632, 80), "red").save(folder / "screen.png")
        (folder / "logo.svg").write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
            '<rect width="32" height="32"/></svg>'
        )
        (folder / "readme.md").write_text(
            '<h1 align="center"><img src="logo.svg" width="36" alt=""> Project</h1>\n\n'
            '<p align="center"><a href="#quick-start">Start</a></p>\n\n'
            "![Workspace](screen.png)\n\n"
            '<p align="center"><img src="screen.png" width="30%" onload="window.untrusted=true"></p>\n\n'
            + "Paragraph\n\n" * 70
            + "## Quick start\n\n"
            + "Paragraph\n\n" * 80
        )
    await pg.click("[data-file=treeReload]")
    await tree.get_by_text("one", exact=True).click()
    rows = tree.get_by_text("readme.md", exact=True)
    await rows.first.dblclick()
    preview = pg.locator("[data-file=preview].markdown")
    await preview.locator("p").first.wait_for()
    await expect(preview.locator("h1")).to_have_css("text-align", "center")
    await expect(preview.locator("h1 img")).to_have_js_property("width", 36)
    await expect(preview.locator('img[alt="Workspace"]')).to_have_js_property("naturalWidth", 632)
    await expect(preview.locator("img")).to_have_count(3)
    assert await preview.locator("img").last.evaluate("el => el.style.width") == "30%"
    await expect(preview.locator("[onload]")).to_have_count(0)
    await preview.get_by_role("link", name="Start").press("Enter")
    await expect(preview.locator("h2")).to_be_in_viewport()
    await preview.evaluate("el => el.scrollTop = 550")
    await pg.evaluate("updateFileHosts()")
    await expect(preview).to_have_js_property("scrollTop", 550)
    await pg.click("[data-file=sourceMode]")
    await pg.click("[data-file=renderMode]")
    await expect(preview).to_have_js_property("scrollTop", 550)
    await tree.get_by_text("two", exact=True).click()
    await expect(rows).to_have_count(2)
    await rows.last.dblclick()
    await preview.locator("p").first.wait_for()
    await expect(preview).to_have_js_property("scrollTop", 0)
    tabs = pg.locator(".fileTab").filter(has_text="readme.md")
    await expect(tabs).to_have_count(2)
    await expect(tabs.first).to_contain_text("one/readme.md")
    await expect(tabs.last).to_contain_text("two/readme.md")
    await expect(tabs.first.locator("button").first).to_have_accessible_name(
        "Studio · one/readme.md"
    )
    await expect(pg.locator("[data-file=fileOrigin]")).to_have_text("Studio")
    # Earlier drafts remain in this scrollable strip. The active file must
    # fit without scrolling away from it to reveal the distinguishing text.
    await expect(tabs.last.locator("button").first).to_be_in_viewport(ratio=1)
    await tabs.first.locator("button").first.click()
    await expect(preview).to_have_js_property("scrollTop", 550)
    await pg.click("[data-file=hideReader]:visible, [data-file=fileBack]:visible")
    await expect(rows.first).to_be_focused()
    await pg.keyboard.press("Enter")
    await expect(preview).to_have_js_property("scrollTop", 550)
    # A hidden reader has no measurable scroll offset when Quick switch
    # activates another tab. Preserve the last visible position instead.
    await preview.evaluate("el => el.scrollTop = 777")
    await pg.click("[data-file=hideReader]:visible, [data-file=fileBack]:visible")
    await palette(pg, "two/readme.md")
    await expect(preview).to_have_js_property("scrollTop", 0)
    await palette(pg, "one/readme.md")
    await expect(preview).to_have_js_property("scrollTop", 777)
    # A collapsed source must never return focus to a different namesake.
    await tree.get_by_text("one", exact=True).click()
    await pg.click("[data-file=hideReader]:visible, [data-file=fileBack]:visible")
    await expect(pg.locator('.filesView')).to_be_focused()
    await pg.click("[data-file=openTabs]")
    await expect(tabs.first.locator("button").first).to_be_focused()
    await expect(preview).to_have_js_property("scrollTop", 777)
    await tree.get_by_text("two", exact=True).click()
    await expect(pg.locator("[data-file=target]")).to_have_value(str(base))
    print("Distinct file tabs, Markdown reading position and tree focus OK")


async def browse(browser):
    async with web_ade() as (root, _):
        base = root / "work"
        base.mkdir()
        tmp = str(base)
        pg = await browser.new_page()
        pg.set_default_timeout(10000)
        await sign_in(pg, "en")
        await pg.click("#filesButton")
        tree = pg.locator("[data-file=fileTree]")
        target = pg.locator("[data-file=target]")
        await expect(target).to_have_value(str(Path.home()))
        await target.fill(tmp)
        await target.press("Enter")
        await expect(pg.locator("[data-file=upload]")).to_be_enabled()
        await pg.set_input_files(
            "[data-file=pick]",
            {"name": "draft.txt", "mimeType": "text/plain", "buffer": b"hello"},
        )
        await tree.get_by_text("draft.txt", exact=True).click()
        await pg.click("[data-file=edit]")
        # A first text edit should leave syntax modes and Markdown unloaded.
        assert await pg.evaluate("""async () => {
            const {load} = await loadEditorProbe();
            const chunks = () => performance.getEntriesByType("resource")
                .filter(r => r.name.includes("/editor-chunk-")).length;
            const before = chunks();
            const python = await load("example.py");
            const cm = python.create(document.createElement("div"), "pass", () => {}, () => {});
            const ok = cm.language === "Python" && !python.render && chunks() > before;
            cm.destroy();
            return ok;
        }""")
        editor = pg.locator("[data-file=editor] .cm-content")
        await editor.click()
        await pg.keyboard.press("Control+a")
        await pg.keyboard.insert_text("new content")
        # Neither the retired switcher (CodeMirror deleteLine) nor the new
        # workspace binding should steal focus or discard unsaved edits.
        await editor.press("Control+Shift+k")
        await editor.press("Control+Shift+Period")
        await expect(editor).to_be_focused()
        await expect(editor).to_have_text("new content")
        await pg.click("#quickOpen")
        await pg.keyboard.press("Escape")
        await expect(editor).to_be_focused()
        await pg.click("[data-file=hideReader]:visible, [data-file=fileBack]:visible")
        await expect(tree.get_by_text("draft.txt", exact=True)).to_be_focused()
        await pg.click("[data-file=openTabs]")
        await expect(editor).to_be_focused()
        await expect(editor).to_have_text("new content")
        # Revoking file access must lock any already open draft.
        await pg.evaluate("machine('studio').files=false; updateFileHosts()")
        await expect(pg.locator("[data-file=save]")).to_be_disabled()
        await expect(editor).to_have_attribute("contenteditable", "false")
        await expect(editor).to_have_text("new content")
        assert (base / "draft.txt").read_text() == "hello"
        await pg.evaluate("machine('studio').files=true; updateFileHosts()")
        await expect(pg.locator("[data-file=save]")).to_be_enabled()
        await expect(editor).to_have_attribute("contenteditable", "true")
        print("File access changes lock and restore a dirty draft OK")

        async def action(name, label):
            await tree.get_by_text(name, exact=True).click(button="right")
            await pg.locator("#contextActions").get_by_text(label, exact=True).click()

        async def rename(old, new):
            await action(old, "Rename")
            await expect(pg.locator("[data-file=newFolder] input")).to_have_accessible_description(
                f"Studio · {base / old}"
            )
            await pg.fill("[data-file=newFolder] input", new)
            await pg.press("[data-file=newFolder] input", "Enter")

        await rename("draft.txt", "draft2.txt")
        await expect(pg.locator("[data-file=result]")).to_contain_text("related drafts")
        await expect(editor).to_have_text("new content")
        (base / "second.txt").write_text("base")
        await pg.click("[data-file=treeReload]")
        await tree.get_by_text("second.txt", exact=True).click()
        await pg.click("[data-file=edit]")
        await editor.click()
        await pg.keyboard.press("Control+a")
        await pg.keyboard.insert_text("draft two")
        await pg.context.clear_cookies()
        await pg.evaluate("syncFleet().catch(()=>{})")
        await expect(pg.locator("#login")).to_be_visible()
        (base / "second.txt").write_text("external")
        await pg.fill("#login input", await login_code())
        await pg.click("#login button")
        await expect(pg.locator("[data-file=diskText]")).to_have_text("external")
        await expect(editor).to_have_text("draft two")
        await expect(pg.locator(".fileTab.dirty")).to_have_count(2)
        # A host update must not swallow a click on a dirty file tab.
        tab = pg.locator(".fileTab").filter(has_text="draft.txt")
        await tab.locator("button").first.hover()
        await pg.mouse.down()
        await pg.evaluate("updateFileHosts()")
        await pg.mouse.up()
        await expect(editor).to_have_text("new content")
        print("Two in-memory drafts and external conflict restored after expiry")
        await pg.click("[data-file=save]")
        await expect(pg.locator("[data-file=fileInfo]")).to_contain_text("Saved")
        assert (base / "draft.txt").read_text() == "new content"
        print(
            "Local home fallback, absolute path, upload and edit without a terminal OK"
        )
        for name in ("third.txt", "fourth.txt"):
            (base / name).write_text(name)
        await pg.click("[data-file=treeReload]")
        for name in ("third.txt", "fourth.txt"):
            await tree.get_by_text(name, exact=True).dblclick()
        keep = tab.locator("button").first
        await keep.click(button="right")
        others = pg.get_by_role("menuitem", name="Close other tabs", exact=True)
        await others.click()
        await expect(pg.locator(".fileTab")).to_have_count(2)
        await expect(keep).to_be_focused()
        await keep.click(button="right")
        await expect(
            pg.get_by_role("menuitem", name="Close tab", exact=True)
        ).to_be_visible()
        await expect(others).to_have_count(0)
        await pg.keyboard.press("Escape")
        await expect(editor).to_have_text("new content")
        await pg.locator(".fileTab.dirty button").first.click()
        await expect(editor).to_have_text("draft two")
        await expect(pg.locator("[data-file=diskText]")).to_have_text("external")
        await keep.click()
        await pg.click("[data-file=filterFiles]")
        await tree.locator("input").first.fill("draft")
        await expect(tree.get_by_text("second.txt", exact=True)).to_have_count(0)
        await rename("draft.txt", "renamed.txt")
        await expect(pg.locator("[data-file=fileName]")).to_have_text(str(base / "renamed.txt"))
        await expect(editor).to_have_text("new content")
        (base / "parent").mkdir()
        await pg.click("[data-file=treeReload]")
        await action("parent", "New folder")
        await expect(pg.locator("[data-file=folderSource]")).to_have_text(
            f"Studio · {base / 'parent'}"
        )
        await pg.fill("[data-file=newFolder] input", "child")
        await pg.click("[data-file=folderAccept]")
        await tree.get_by_text("child", exact=True).wait_for()
        assert (base / "parent/child").is_dir()
        await rename("parent", "renamed")
        await tree.get_by_text("renamed", exact=True).wait_for()
        await action("renamed", "Delete…")
        dialog = pg.get_by_role("alertdialog")
        await expect(dialog).to_contain_text(str(base / "renamed"))
        await dialog.get_by_text("Cancel").click()
        assert (base / "renamed/child").is_dir()

        async def interrupted(route):
            (base / "refreshed").touch()
            await route.fulfill(status=412, headers={"X-Delete-State": "partial"})

        async def network_loss(route):
            await route.abort()

        for failure in (interrupted, network_loss):
            await pg.route("**/files/delete?*", failure, times=1)
            await action("renamed", "Delete…")
            await dialog.get_by_text("Delete permanently").click()
            await expect(pg.locator("[data-file=result]")).to_contain_text("may have been deleted")
            await tree.get_by_text("refreshed", exact=True).wait_for()
        assert (base / "renamed/child").is_dir()
        await action("renamed", "Delete…")
        await expect(dialog).to_contain_text("all its contents")
        await expect(dialog.get_by_text("Cancel")).to_be_focused()
        await dialog.get_by_text("Delete permanently").click()
        await expect(tree.get_by_text("renamed", exact=True)).to_have_count(0)
        assert not (base / "renamed").exists()
        print(
            "Tree create, rename, draft guard, cancel and permanent nonempty folder removal OK"
        )
        await reading_position(pg, base)
        await pg.set_viewport_size({"width": 390, "height": 844})
        assert await pg.locator(".filesView").evaluate(
            "el=>el.scrollWidth<=el.clientWidth"
        )
        with tempfile.TemporaryDirectory(prefix="rw-view-", dir=tmp) as subdir:
            folder = Path(subdir)
            path = folder / "example.png"
            Image.new("RGB", (632, 80), "red").save(path)
            (folder / "untrusted.md").write_text(
                "# Example\n<script>window.untrusted=true</script>\n"
                "[outside](javascript:alert(1))\n"
                "![external](https://example.invalid/test.png)\n"
                "[local](example.png)\n\n"
                "| 检查项目 | File | 状态 | 延迟 | Identifier |\n"
                "| --- | --- | --- | ---: | --- |\n"
                f"| 预览 | plan.md | Ready | 64 ms | {'x' * 160} |\n"
            )
            await pg.click("[data-file=fileBack]")
            await target.fill(folder.name)
            await target.press("Enter")
            await tree.get_by_text("untrusted.md", exact=True).click()
            await pg.wait_for_selector("[data-file=preview].markdown h1")
            annotate = pg.get_by_role("button", name="Annotate in Plannotator")
            await expect_reachable(annotate, touch=True)
            assert not await pg.locator(
                '[data-file=preview] script,[data-file=preview] img,[data-file=preview] [href^="javascript:"]'
            ).count()
            assert not await pg.evaluate("!!window.untrusted")
            # A narrow reader scrolls the table, not the page. Short Chinese
            # headings stay horizontal and a long identifier wraps in its cell.
            assert await pg.locator("[data-file=preview] table").evaluate("""table => {
                const preview = table.closest("[data-file=preview]");
                const title = table.querySelector("th");
                const value = table.querySelector("td:last-child");
                const line = parseFloat(getComputedStyle(title).lineHeight);
                return preview.scrollWidth <= preview.clientWidth &&
                    table.scrollWidth > table.clientWidth &&
                    title.clientHeight < 2 * line && value.clientHeight > 2 * line &&
                    value.scrollWidth <= value.clientWidth;
            }""")
            assert await pg.evaluate("""async()=>{
                const {load}=await loadEditorProbe();
                const lib=await load('readme.md');
                const el=document.createElement("div"), paths=[];
                lib.render(el,"[ok](../file) [bad](../../notes.txt) [bad2](%2e%2e/%2e%2e/note)", "/a/readme.md",p=>paths.push(p));
                el.querySelectorAll("a").forEach(a=>a.click());
                return paths.length===1 && paths[0]==="/file";
            }""")
            await pg.locator('[data-file=preview] a[data-project="example.png"]').click()
            await pg.wait_for_selector("[data-file=preview] img")
            await expect(pg.locator("[data-file=annotateFile]")).to_be_hidden()
            assert (
                await pg.eval_on_selector("[data-file=preview] img", "el=>el.naturalWidth") == 632
            )
            assert not await pg.locator("[data-file=edit]").is_visible()
            async with pg.expect_download() as event:
                await pg.click("[data-file=download]")
            assert (await (await event.value).path()).read_bytes() == path.read_bytes()
            # A known oversized file goes directly to the browser. Serve a
            # tiny attachment and check that the real download uses its URL.
            await pg.route(
                "**/files/download?path=%2Flarge",
                lambda route: route.fulfill(
                    headers={"Content-Disposition": "attachment"}, body=b"large"
                ),
                times=1,
            )
            async with pg.expect_download() as event:
                await pg.evaluate('transfers.download("studio", "/large", 17 << 20)')
            assert (await event.value).url.endswith("/files/download?path=%2Flarge")
            await pg.click("[data-file=fileBack]")
            await pg.click("[data-file=rootTarget]")
            await expect(target).to_have_value(tmp)
            print(
                "Mobile local Markdown, PNG preview, download and parent navigation OK"
            )
        await pg.set_viewport_size({"width": 1250, "height": 810})

        async def large_tree(route):
            await route.fulfill(
                json={
                    "path": tmp,
                    "home": tmp,
                    "items": [
                        {"name": f"sample-{i:05d}", "kind": "file"}
                        for i in range(20000)
                    ],
                }
            )

        await pg.route("**/api/studio/files/tree?*", large_tree)
        # Returning to a manually chosen directory preserves its existing
        # listing. Explicitly request the synthetic replacement.
        await pg.click("[data-file=treeReload]")
        await pg.wait_for_selector("[data-file=fileTree] .pager")
        assert await tree.locator("[data-kind]").count() == 80
        await tree.get_by_text("›", exact=True).click()
        await tree.get_by_text("sample-00080", exact=True).wait_for()
        await tree.locator("input").fill("19999")
        await tree.get_by_text("sample-19999", exact=True).wait_for()
        assert await tree.locator("[data-kind]").count() == 1
        print("20k synthetic directory, bounded rendering, pagination and filter OK")
        await pg.close()


async def delayed_editor_paste(browser):
    async with web_ade({}, probe=False) as (root, _):
        work = root / "project"
        sid = await launch(HostClient(root / "host.sock"), work)
        (work / "go").touch()
        path = work / "notes.txt"
        path.write_text("Original")
        async with terminal_page(browser, width=1366) as pg:
            await session_button(pg, sid).click()
            terminal = pg.locator("article.focused .terminalInput")
            await expect(terminal).to_be_focused()
            await pg.click("#filesButton")
            await pg.locator("[data-file=fileTree]").get_by_text(path.name, exact=True).click()
            await pg.click("[data-file=edit]")
            editor = pg.locator("[data-file=editor] .cm-content")
            # A delayed permission must not move the next key to the editor.
            async with pending_paste(pg, editor):
                await pg.locator("article:not(.resourcePane) [data-part=screen]").click()
            await expect(terminal).to_be_focused()
            await pg.keyboard.press("k")
            await received(work, b"k")
            await expect(editor).to_have_text("Original")

            # Returning to exactly the same selection does not revive a paste.
            async with pending_paste(pg, editor):
                await pg.locator("#search").focus()
                await editor.focus()
            await expect(editor).to_have_text("Original")
            async with pending_paste(pg, editor):
                await expect(editor).to_be_focused()
            await expect(editor).to_contain_text("sample")
            assert path.read_text() == "Original"


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        await open_editors(browser)
        await delayed_editor_paste(browser)
        await browse(browser)
        await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
