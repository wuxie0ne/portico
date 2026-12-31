"""Annotate a file or pasted Markdown with two disposable PTYs and no Inbox."""

import asyncio
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.host_client import HostClient
from tests.terminal_journey_e2e import launch, received
from tests.ui import (
    assert_page_input,
    browser_env,
    draft,
    expect_reachable,
    palette,
    part,
    ready,
    select_session,
    sign_in,
)

MARKDOWN = "# First proposal\n\nKeep drafts.\n\nDo not include this entire document."
COMMENT = "只在手动保存时写入。"


def reader(pg):
    return pg.frame_locator("#readingBody iframe")


async def annotate(pg, words):
    frame = reader(pg)
    await frame.get_by_title("Add global comment").click()
    await frame.locator("[data-comment-popover] textarea").fill(words)
    await frame.locator("[data-comment-card-submit]").click()
    await pg.click("#replyPreview")
    await expect(pg.locator("#replyText")).to_contain_text(words)


async def file_snapshot(pg, paths, second):
    directory = paths[0]
    file = directory / "plan.md"
    file.write_text(MARKDOWN)
    await pg.click("#filesButton")
    target = pg.locator("[data-file=target]")
    await target.fill(str(directory))
    await target.press("Enter")
    await pg.locator("[data-file=fileTree]").get_by_text(file.name, exact=True).click()
    await expect(pg.locator("[data-file=preview].markdown h1")).to_have_text("First proposal")
    await pg.click("[data-file=annotateFile]")
    heading = reader(pg).locator("#readerScroll h1")
    await expect(heading).to_have_text("First proposal")

    # Take a second snapshot from the unsaved editor, without rereading disk.
    await pg.locator("#inspectorClose").click()
    await pg.click("[data-file=edit]")
    text = pg.locator("[data-file=editor] .cm-content")
    await text.click()
    await pg.keyboard.press("Control+a")
    await pg.keyboard.insert_text("# Working copy\n\nNew body.")
    await pg.click("[data-file=annotateFile]")
    await expect(heading).to_have_text("Working copy")
    await annotate(pg, COMMENT)
    await expect(pg.locator("#replyText")).to_contain_text(file.name)
    await pg.click("#replyCopy")
    await expect(pg.locator("#replyCopy")).not_to_have_attribute(
        "aria-disabled", "true"
    )
    clipboard = await pg.evaluate("navigator.clipboard.readText()")
    assert clipboard == await pg.locator("#replyText").text_content()
    assert COMMENT in clipboard and file.name in clipboard
    assert "New body." not in clipboard
    # Files do not have an implicit recipient. Choose a different pane and
    # leave it for manual editing. No Enter or paste should reach its PTY.
    destination = pg.locator("#replyTarget")
    await expect(destination).to_have_value("")
    await expect(pg.locator("#replyAppend")).to_be_disabled()
    key = await destination.locator("option", has_text="Second").get_attribute("value")
    await destination.select_option(key)
    await pg.click("#readingBack")
    await pg.locator("#readingHistory").get_by_text("Working copy").click()
    await expect(heading).to_have_text("Working copy")
    await pg.click("#replyPreview")
    await expect(destination).to_have_value(key)
    await pg.click("#replyAppend")
    await ready(pg, second, False)
    await expect(draft(pg).locator("textarea")).to_have_value(clipboard)
    await expect(draft(pg).locator("textarea")).to_be_focused()
    await pg.keyboard.press("Escape")
    await pg.locator(".filesView").focus()
    await expect(text).to_contain_text("New body.")
    assert file.read_text() == MARKDOWN
    assert not (paths[1] / "keys").exists()


async def paste_markdown(pg):
    await part(pg, "draftOpen").click()
    await draft(pg).locator("textarea").fill("Earlier text")
    await pg.keyboard.press("Escape")
    await palette(pg, ">plannotator")
    await expect(pg.locator("#readingStart")).to_be_visible()
    await pg.click("#inspectorDock")
    await pg.fill("#readingPaste", MARKDOWN)
    await pg.locator("#readingPaste").press("Control+Enter")
    frame = reader(pg)
    heading = frame.locator("#readerScroll h1")
    await expect(heading).to_have_text("First proposal")
    await frame.get_by_role("button", name="Comment", exact=True).click()
    passage = frame.locator("#readerScroll").get_by_text("Keep drafts.")
    box = await passage.bounding_box()
    x, y = box["x"] + 1, box["y"] + box["height"] / 2
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x + 150, y, steps=10)
    await pg.mouse.up()
    pending = frame.locator("[data-comment-popover] textarea")
    await pending.fill(COMMENT)
    # A refresh with only an unfinished annotation must offer to stay.
    async with pg.expect_event("dialog") as prompt:
        await pg.evaluate("setTimeout(() => location.reload(), 0)")
    dialog = await prompt.value
    await dialog.dismiss()
    assert dialog.type == "beforeunload"
    await expect(pending).to_have_value(COMMENT)
    await expect(heading).to_have_text("First proposal")
    await frame.locator("[data-comment-card-submit]").click()
    await pg.click("#replyPreview")
    await expect(pg.locator("#replyText")).to_contain_text(COMMENT)
    await expect(pg.locator("#replyText")).to_contain_text("Keep drafts.")
    await expect(pg.locator("#replyText")).not_to_contain_text("entire document")
    await pg.fill("#replyWords", "One more thing")


async def deliver(pg, first, second, paths):
    target = pg.locator("#replyTarget")
    await expect(target).to_have_value("")
    await expect(pg.locator("#replyAppend")).to_be_disabled()
    key = await target.locator("option", has_text="First").get_attribute("value")
    await target.select_option(key)
    await pg.locator("#replyText").focus()
    await pg.keyboard.press("Alt+2")
    await ready(pg, second, False)
    await expect(target).to_have_value(key)
    await expect(draft(pg)).to_have_count(0)
    await pg.click("#terminalInputToggle")
    await assert_page_input(pg, False, 2)
    await expect(pg.locator("#replyAppend")).to_be_disabled()
    await pg.click("#terminalInputToggle")
    await assert_page_input(pg, True, 2)
    await expect(pg.locator("#replyWords")).to_have_value("One more thing")
    await pg.click("#replyAppend")
    await ready(pg, first, False)
    field = draft(pg).locator("textarea")
    await expect(field).to_be_focused()
    content = await field.input_value()
    assert content.startswith("Earlier text\n")
    assert content.count(COMMENT) == 1 and "One more thing" in content
    assert all(not (path / "keys").exists() for path in paths)
    await draft(pg).locator(".draftInsert").click()
    await received(
        paths[0], b"\x1b[200~" + content.replace("\n", "\r").encode() + b"\x1b[201~"
    )
    assert not (paths[1] / "keys").exists()


async def phone_paste(browser):
    async with await browser.new_page(
        viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
    ) as pg:
        pg.set_default_timeout(8000)
        await sign_in(pg, "en")
        await pg.tap("#machineOpen")
        await pg.tap("#plannotatorOpen")
        await pg.fill("#readingPaste", MARKDOWN)
        await expect_reachable(pg.locator("#readingOpen"), touch=True)
        await pg.tap("#readingOpen")
        await expect(reader(pg).locator("#readerScroll h1")).to_have_text(
            "First proposal"
        )
        await annotate(pg, COMMENT)
        for selector in ("#replyPreview", "#replyCopy", "#replyAppend"):
            await expect_reachable(pg.locator(selector), touch=True)
        await expect(pg.locator("#replyAppend")).to_be_disabled()


async def main():
    async with (
        web_ade({}) as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        await phone_paste(browser)
        host = HostClient(root / "host.sock")
        paths = root / "first", root / "second"
        first = await launch(host, paths[0], "First")
        (paths[0] / "go").touch()
        second = await launch(host, paths[1], "Second")
        (paths[1] / "go").touch()
        async with await browser.new_page(
            viewport={"width": 1560, "height": 900}
        ) as pg:
            pg.set_default_timeout(8000)
            requests, inbox, errors = [], [], []

            def observe(request):
                url = urlsplit(request.url)
                if url.path.endswith("/terminal/replies"):
                    requests.append(request.method)
                if url.path.startswith("/api/plannotator/threads"):
                    inbox.append(request.method)

            pg.on("pageerror", errors.append)
            pg.on("request", observe)
            await pg.context.grant_permissions(["clipboard-read", "clipboard-write"])
            await sign_in(pg, "en", direct_keys=True)
            await select_session(pg, first)
            await pg.click("#splitX")
            await select_session(pg, second)
            await pg.keyboard.press("Alt+1")
            await ready(pg, first, False)
            await paste_markdown(pg)
            await deliver(pg, first, second, paths)
            await file_snapshot(pg, paths, second)
            assert not requests
            assert not await pg.evaluate(
                "s => JSON.stringify([localStorage,sessionStorage]).includes(s)",
                COMMENT,
            )
            assert not inbox and not errors, (inbox, errors)


if __name__ == "__main__":
    asyncio.run(main())
