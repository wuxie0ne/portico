"""Annotate a file or a reply with two disposable PTYs and no Inbox."""

import asyncio
import json
import os
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.host_client import HostClient
from tests.terminal_journey_e2e import launch, received
from tests.ui import (
    assert_page_input,
    browser_env,
    delayed,
    draft,
    expect_reachable,
    palette,
    pane_action,
    part,
    ready,
    select_session,
    sign_in,
)

MARKDOWN = "# First proposal\n\nKeep drafts.\n\nDo not include this entire document."
COMMENT = "只在手动保存时写入。"


# The foreground process is a disposable stand-in. Run the real short-lived
# Codex hook child, just as an interactive Codex process would do after a turn.
CODEX = r"""
import ctypes, os, pathlib, select, subprocess, sys, tty
ctypes.CDLL(None).prctl(15, b"codex", 0, 0, 0)
tty.setraw(0)
os.write(1, b"\x1b[?2004hWaiting")
env = {"PORTICO_REPLIES_SOCKET": str(pathlib.Path.cwd().parent / "replies.sock")}
event = pathlib.Path("event")
while True:
    if event.exists():
        subprocess.run([sys.argv[1], "codex-reply"], input=event.read_bytes(),
                       env=env, check=True, timeout=4)
        event.unlink()
    if select.select([0], [], [], 0.04)[0]:
        with open("keys", "ab") as out:
            out.write(os.read(0, 65536))
"""


async def publish(path, turn, text, session="one"):
    event = {
        "hook_event_name": "Stop",
        "session_id": session,
        "turn_id": str(turn),
        "last_assistant_message": text,
    }
    pending, packet = path / "pending", path / "event"
    pending.write_text(json.dumps(event))
    pending.rename(packet)
    async with asyncio.timeout(5):
        while packet.exists():
            await asyncio.sleep(0.01)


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
    target = pg.locator("#target")
    await target.fill(str(directory))
    await target.press("Enter")
    await pg.locator("#fileTree").get_by_text(file.name, exact=True).click()
    await expect(pg.locator("#preview.markdown h1")).to_have_text("First proposal")
    await pg.click("#annotateFile")
    heading = reader(pg).locator("#readerScroll h1")
    await expect(heading).to_have_text("First proposal")

    # Take a second snapshot from the unsaved editor, without rereading disk.
    await pg.locator('#inspectorTabs [data-tab="files"]').click()
    await pg.click("#edit")
    text = pg.locator("#editor .cm-content")
    await text.click()
    await pg.keyboard.press("Control+a")
    await pg.keyboard.insert_text("# Working copy\n\nNew body.")
    await pg.click("#annotateFile")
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
    await pg.locator('#inspectorTabs [data-tab="files"]').click()
    await expect(text).to_contain_text("New body.")
    assert file.read_text() == MARKDOWN
    assert not (paths[1] / "keys").exists()


async def follow(pg, first, second, paths, requests):
    await publish(paths[0], 1, MARKDOWN)
    await part(pg, "draftOpen").click()
    await draft(pg).locator("textarea").fill("Earlier text")
    await pg.keyboard.press("Escape")
    await palette(pg, ">plannotator")
    await expect(pg.locator("#readingStart")).to_be_visible()
    await pg.click("#inspectorDock")
    follow_target = pg.locator("#readingTarget")
    await expect(follow_target).to_contain_text("First")
    await pg.keyboard.press("Alt+2")
    await ready(pg, second, False)
    await expect(follow_target).to_contain_text("Second")
    await pg.keyboard.press("Alt+1")
    await ready(pg, first, False)
    await expect(follow_target).to_contain_text("First")
    assert not requests
    async with pg.expect_response("**/terminal/replies?*") as initial:
        await pg.click("#readingFollow")
    response = await initial.value
    first_id = (await response.json())["replies"][0]["id"]
    frame = reader(pg)
    heading = frame.locator("#readerScroll h1")
    await expect(heading).to_have_text("First proposal")
    # Select a passage in the sandbox. Keep this card open when another
    # answer arrives so the reader cannot silently move the anchor.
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
    await publish(paths[0], 2, "# Second proposal")
    await expect(pg.locator("#readingNext")).to_be_enabled(timeout=9000)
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
    return first_id


async def deliver(pg, first, second, paths, first_id):
    # Switch panes during verification. A late response must not append to
    # either draft. The explicit retry still goes to the originating pane.
    async with delayed(pg, "**/terminal/replies?*after=" + first_id) as held:
        await pg.click("#replyAppend")
        await asyncio.wait_for(held.wait(), 5)
        await pg.locator("#replyText").focus()
        await pg.keyboard.press("Alt+2")
        await ready(pg, second, False)
    await expect(pg.locator("#replyAppend")).to_be_enabled()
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

    # A new conversation inside the same process invalidates automatic
    # routing. Keep the old annotation, even across next / previous.
    heading = reader(pg).locator("#readerScroll h1")
    await pg.click("#readingNext")
    await expect(heading).to_have_text("Second proposal")
    await pg.click("#readingPrevious")
    await expect(heading).to_have_text("First proposal")
    await pg.click("#replyPreview")
    await expect(pg.locator("#replyWords")).to_have_value("One more thing")
    await publish(paths[0], 3, "# Different session", session="two")
    await pg.click("#replyAppend")
    await expect(pg.locator("#replyTarget")).to_have_value("")
    await expect(pg.locator("#replyAppend")).to_be_disabled()
    await expect(pg.locator("#replyText")).to_contain_text(COMMENT)
    await expect(draft(pg)).to_have_count(0)


async def terminal_selection(pg):
    # A plain terminal cannot inherit the previous Codex conversation.
    await palette(pg, ">annotate")
    await expect(pg.locator("#readingTarget")).to_contain_text("Second")
    await pg.click("#readingFollow")
    await expect(pg.locator("#readingStatus")).to_contain_text("/copy")
    await expect(pg.locator("#readingFollow")).to_have_attribute(
        "aria-pressed", "false"
    )
    await expect(pg.locator("#readingPaste")).to_be_editable()
    await pg.evaluate("term.select(0, 0, 7)")
    await pane_action(pg, "Annotate in Plannotator")
    await expect(reader(pg).locator("#readerScroll")).to_contain_text("Waiting")
    await pg.click("#replyPreview")
    await expect(pg.locator("#replyTarget option:checked")).to_contain_text("Second")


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
        default = Path(__file__).resolve().parents[1] / "dist/ade-server"
        exe = Path(os.getenv("ADE_TEST_SERVER", default)).resolve(strict=True)
        first = await launch(
            host, paths[0], "First", argv=[sys.executable, "-I", "-c", CODEX, str(exe)]
        )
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
                    requests.append(parse_qs(url.query)["session_id"][0])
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
            reply = await follow(pg, first, second, paths, requests)
            await deliver(pg, first, second, paths, reply)
            assert set(requests) == {first}
            await file_snapshot(pg, paths, second)
            await terminal_selection(pg)
            assert not await pg.evaluate(
                "s => JSON.stringify([localStorage,sessionStorage]).includes(s)",
                COMMENT,
            )
            assert not inbox and not errors, (inbox, errors)


if __name__ == "__main__":
    asyncio.run(main())
