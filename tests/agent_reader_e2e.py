"""Read, annotate and reply across ACP turns in one isolated Plannotator pane."""

import argparse
import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agents_e2e import AGENTS, chat, choose_view, end_agent, send, start
from tests.ui import browser_env, delayed, expect_reachable, pane_action, sign_in

PASSAGE = "A repeated passage."


def frame(pg):
    return chat(pg).frame_locator(".agentReading iframe")


async def place(pg, paragraph, note, *, submit=True, end=None):
    reader = frame(pg)
    mode = reader.locator("#readerActions").get_by_role(
        "button", name="Comment", exact=True
    )
    if await mode.get_attribute("aria-pressed") != "true":
        await mode.click()
    await paragraph.evaluate('p => p.scrollIntoView({block:"center"})')
    start_box = await paragraph.bounding_box()
    finish = await end.bounding_box() if end else start_box
    x = start_box["x"] + 1
    y = start_box["y"] + start_box["height"] / 2
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(finish["x"] + 122, finish["y"] + finish["height"] / 2, steps=12)
    await pg.mouse.up()
    await reader.locator("[data-comment-popover] textarea").fill(note)
    if submit:
        await reader.locator("[data-comment-card-submit]").click()


async def conversation(pg, root):
    loads = []
    pg.on(
        "request",
        lambda req: (
            loads.append(1) if req.url.endswith("/api/plannotator/reader") else None
        ),
    )
    await sign_in(pg, "en")
    await start(pg, "Writer", root)
    pane = chat(pg)
    await choose_view(pg, "plannotator")
    await expect(pane.locator(".agentWelcome")).to_contain_text(
        "Add comments to your draft"
    )
    reader = frame(pg)
    scroll = reader.locator("#readerScroll")
    body = scroll.locator("[data-doc-text-root]")
    for i in range(1, 4):
        text = f"Step {i}\n\n## Chapter {i}\n\n{PASSAGE}\n\nEnd of answer {i}"
        if i == 1:
            text += "\n\n~~~ts\nconst marker = 1"
        await send(pg, text)
        await expect(body.locator("h2")).to_have_count(i, timeout=15000)
    await expect(body.locator("pre")).to_contain_text("const marker = 1")
    await expect(body.locator("h2")).to_have_text(
        ["Chapter 1", "Chapter 2", "Chapter 3"]
    )
    await expect(reader.locator("#readerOutline")).to_contain_text("Step 1")
    await reader.locator("#readerOutline").get_by_text("Step 1", exact=True).click()
    await expect(body.locator("h2").first).to_be_in_viewport()
    assert loads == [1]
    assert await scroll.evaluate("el => el.scrollWidth === el.clientWidth")

    # The same sentence occurs three times. The prompt labels and reply
    # numbers must describe the actual selected occurrence.
    field = pane.locator("textarea")
    await field.fill("My introduction")
    repeated = body.get_by_text(PASSAGE, exact=True)
    await place(pg, repeated.first, "First note")
    await pane.get_by_role("button", name="Append to draft").click()
    await field.press("Control+End")
    await field.press("Shift+Enter")
    await field.press_sequentially("My ending")
    await place(pg, repeated.last, "Third note")
    await pane.get_by_role("button", name="Update annotations in draft").click()
    value = await field.input_value()
    assert value.startswith("My introduction\n") and value.endswith("\nMy ending")
    assert value.count("First note") == value.count("Third note") == 1
    assert "Comment · First note\n> Reply 1 · Step 1 · line 5" in value
    assert "Comment · Third note\n> Reply 3 · Step 3 · line 5" in value
    assert "Feedback on:" not in value and "Agent reply" not in value
    assert "Reply 1 · Step 1" in value and "Reply 3 · Step 3" in value
    assert "Reply 2" not in value
    await expect(body.locator("[data-question]")).to_have_count(3)
    await field.press("Enter")
    await expect(field).to_have_value("")
    await expect(body.locator("[data-question]")).to_have_count(4)
    await expect(pane.locator(".agentReadingBar")).to_be_hidden()
    await expect(body.locator("[data-highlight-id]")).to_have_count(0)

    # The next request gets only its own feedback. Clearing the local
    # composer does not clear the notes or assume they were delivered.
    await place(pg, repeated.nth(1), "Second note", submit=False)
    await field.fill("Keep my words")
    tabs = pg.locator("#terminalTabs [role=tab]")
    await pg.click("#addTab")
    await expect(tabs).to_have_count(2)
    await expect(tabs.last).to_have_attribute("aria-selected", "true")
    await tabs.first.click()
    await expect(pane.locator('.agentView input[value="plannotator"]')).to_be_checked()
    await expect(field).to_have_value("Keep my words")
    await reader.get_by_role("button", name="Resume", exact=True).click()
    await expect(reader.locator("[data-comment-popover] textarea")).to_have_value(
        "Second note"
    )
    await reader.locator("[data-comment-card-submit]").click()
    add = pane.get_by_role("button", name="Append to draft")
    await add.click()
    value = await field.input_value()
    assert value.startswith("Keep my words\n") and "Reply 2 · Step 2" in value
    assert (
        "Second note" in value
        and "First note" not in value
        and "Third note" not in value
    )
    await field.fill("")
    await expect(add).to_be_visible()
    await choose_view(pg, "chat")
    await expect(pane.locator("[data-kind=user]")).to_have_count(4)
    await choose_view(pg, "plannotator")
    await expect(add).to_be_visible()
    await add.click()
    await field.press("Enter")
    await expect(body.locator("[data-question]")).to_have_count(5)

    # A busy turn keeps the old replies scrollable. Finishing a stream may
    # not destroy a selection. It becomes annotatable after selection clears.
    await send(pg, "Reader probe")
    live = scroll.locator(".readerLive")
    line = live.locator("h2")
    await expect(line).to_have_text("First block")
    outline = reader.locator("#readerOutline")
    await expect(outline.get_by_text("Reader probe", exact=True)).to_be_visible()
    await outline.get_by_text("Step 1", exact=True).click()
    await expect(body.locator("h2").first).to_be_in_viewport()
    await outline.get_by_text("Reader probe", exact=True).click()
    await expect(line).to_be_in_viewport()
    await expect(outline.locator('[aria-current="step"]')).to_contain_text(
        "Reader probe"
    )
    await line.evaluate("el => getSelection().selectAllChildren(el)")
    (root / "more").touch()
    await expect(live.locator("strong")).to_have_text("Second block")
    (root / "finish").touch()
    await expect(live).to_contain_text("Done")
    await expect(pane.locator(".agentMeta strong")).to_have_text("Idle")
    assert await live.evaluate("el => getSelection().toString()") == "First block"
    await live.evaluate("el => getSelection().removeAllRanges()")
    await expect(live).to_have_count(0)
    await expect(body.locator("h2").last).to_have_text("First block")
    await outline.get_by_text("Reader probe", exact=True).click()
    await expect(outline.locator('[aria-current="location"]')).to_have_text(
        "First block"
    )
    await expect(body.locator("h2").first).to_have_text("Chapter 1")

    # Reparenting a pane must keep the sandbox, including its channel.
    await scroll.evaluate("el => el.scrollTop = 43")
    count = len(loads)
    await pg.click("#splitX")
    left = pg.locator(".agentChat").first
    left_frame = left.frame_locator(".agentReading iframe")
    left_scroll = left_frame.locator("#readerScroll")
    await expect(left_scroll).to_contain_text("Chapter 1", timeout=15000)
    if await pg.evaluate("!!Element.prototype.moveBefore"):
        assert count == len(loads)
    await expect(left_frame.get_by_title("Add global comment")).to_be_visible()
    await left_frame.get_by_title("Add global comment").click()
    await left_frame.locator("[data-comment-popover] textarea").fill("Still connected")
    await left_frame.locator("[data-comment-card-submit]").click()
    await expect(left.get_by_role("button", name="Append to draft")).to_be_visible()


async def update_copy(pg, root):
    await sign_in(pg, "en")
    await start(pg, "Editing", root)
    pane = chat(pg)
    await choose_view(pg, "plannotator")
    await send(pg, "Proposal\n\nKeep both terminals open.")
    reader = frame(pg)
    scroll = reader.locator("#readerScroll")
    listing = reader.locator("#readerList")
    note = scroll.get_by_text("Keep both terminals open.", exact=True)
    await expect(note).to_be_visible(timeout=15000)
    field = pane.locator("textarea")
    before = await scroll.bounding_box()
    await place(pg, note, "Old feedback", submit=False)
    assert before == await scroll.bounding_box()
    # The next reply changes the first 120 characters of the document.
    # Keep the open editor and retire that same draft when submitted.
    await send(pg, "What happens next?")
    await expect(scroll.locator("[data-question]")).to_have_count(2)
    await expect(reader.locator("[data-comment-popover] textarea")).to_have_value(
        "Old feedback"
    )
    await field.fill("Opening")
    mark = note.locator("mark").first
    await expect(mark).to_be_visible()
    assert await mark.evaluate(
        'el => getComputedStyle(el).backgroundColor !== "rgb(255, 255, 0)"'
    )
    await reader.locator("[data-comment-card-submit]").click()
    await pane.get_by_role("button", name="Append to draft").click()
    value = (await field.input_value()) + "\nClosing"
    assert value.count("Old feedback") == 1 and "Reply 1 · Proposal" in value
    await field.fill(value)
    await listing.get_by_role("button", name="Edit annotation").click()
    await listing.locator("textarea").fill("Revised feedback")
    bar = pane.locator(".agentReadingBar")
    await expect(bar).to_contain_text("outdated")
    await listing.get_by_role("button", name="Save", exact=True).click()

    # Switching back to Chat must not obscure a superseded quote. Neither
    # editing a comment nor dismissing the warning edits or sends a message.
    await choose_view(pg, "chat")
    await expect(bar).to_contain_text("outdated")
    await field.press("Enter")
    warning = pg.get_by_role("alertdialog", name="Draft contains outdated comments")
    await expect(warning).to_be_visible()
    await warning.get_by_role("button", name="Cancel").click()
    await expect(field).to_have_value(value)
    await expect(pane.locator("[data-kind=user]")).to_have_count(2)
    await bar.get_by_role("button", name="Annotate in Plannotator").click()
    await bar.get_by_role("button", name="Update annotations in draft").click()
    revised = value.replace("Old feedback", "Revised feedback")
    await expect(field).to_have_value(revised)
    await listing.get_by_role("button", name="Delete annotation").click()
    await expect(field).to_have_value(revised)
    await bar.get_by_role("button", name="Remove outdated comments").click()
    assert (await field.input_value()).split() == ["Opening", "Closing"]
    await expect(bar).to_be_hidden()

    # A hand edit breaks the link. A later revision must not overwrite it.
    await place(pg, note, "Copied note")
    await bar.get_by_role("button", name="Append to draft").click()
    manual = (await field.input_value()).replace("Copied note", "My own text")
    await field.fill(manual)
    await listing.get_by_role("button", name="Delete annotation").click()
    await expect(bar).to_be_hidden()
    await field.press("Enter")
    await expect(field).to_have_value("")
    await expect(scroll.locator("[data-question]")).to_have_count(3)


async def undo_and_receipt(pg, root):
    await sign_in(pg, "en")
    await start(pg, "Drafts", root)
    await choose_view(pg, "plannotator")
    await send(pg, "Proposal\n\nKeep both terminals open.")
    pane = chat(pg)
    field = pane.locator("textarea")
    reader = frame(pg)
    passage = reader.locator("#readerScroll").get_by_text(
        "Keep both terminals open.", exact=True
    )
    listing = reader.locator("#readerList")
    bar = pane.locator(".agentReadingBar")
    add = bar.get_by_role("button", name="Append to draft")
    await expect(passage).to_be_visible(timeout=15000)
    await place(pg, passage, "Keep one copy")
    await add.click()
    copy = await field.input_value()
    assert copy.startswith("Comment · Keep one copy\n> Reply 1 · Proposal")

    # Undo restores the exact single copy. Appending again would duplicate it.
    await field.press("Control+Home")
    await field.press("ArrowRight")
    await field.press("x")
    await expect(add).to_be_visible()
    await field.press("Control+z")
    await expect(field).to_have_value(copy)
    await expect(add).to_be_hidden()

    # While the receipt is in flight, start editing the submitted annotation.
    # Cancel must retire the acknowledged copy, preserving any newer work.
    async with delayed(pg, AGENTS) as held:
        await field.press("Enter")
        await asyncio.wait_for(held.wait(), 5)
        await listing.get_by_role("button", name="Edit annotation").click()
        await listing.locator("textarea").fill("New words")
        await expect(bar).to_contain_text("outdated")
    await expect(field).to_have_value("")
    await expect(reader.locator("[data-question]")).to_have_count(2)
    await expect(reader.locator("#readerOutline")).to_contain_text(
        "Comment · Keep one copy"
    )
    await expect(listing.locator("textarea")).to_have_value("New words")
    await listing.get_by_role("button", name="Cancel", exact=True).click()
    await expect(bar).to_be_hidden()
    await expect(passage.locator("[data-highlight-id]")).to_have_count(0)

    # A receipt can arrive while the tab is away. On return, keep the
    # iframe unmeasured until it has received the acknowledgement.
    await place(pg, passage, "Sent while switching tabs")
    await add.click()
    async with delayed(pg, AGENTS, method="POST") as held:
        await field.press("Enter")
        await asyncio.wait_for(held.wait(), 5)
        await pg.click("#addTab")
        await expect(pg.locator(".agentReading iframe")).to_have_count(0)
    hidden = await pg.add_style_tag(
        content=".agentReading iframe{display:none!important}"
    )
    await pg.locator("#terminalTabs [role=tab]").first.click()
    await expect(reader.locator("[data-question]")).to_have_count(3, timeout=15000)
    await expect(listing.locator("[data-annotation-id]")).to_have_count(0)
    await hidden.evaluate("el => el.remove()")
    await expect(passage).to_be_visible()
    await expect(bar).to_be_hidden()
    await expect(passage.locator("[data-highlight-id]")).to_have_count(0)


async def cross_turn(pg, root):
    # A browser without moveBefore rebuilds the frame during a split.
    await pg.add_init_script("delete Element.prototype.moveBefore")
    await sign_in(pg, "en")
    await start(pg, "Notes", root)
    await choose_view(pg, "plannotator")
    pane = chat(pg)
    reader = frame(pg)
    body = reader.locator("[data-doc-text-root]")
    for i in range(1, 3):
        await send(pg, f"Question {i}\n\nAnswer paragraph {i}.")
        await expect(body.locator("[data-question]")).to_have_count(i, timeout=15000)
    await place(
        pg,
        body.get_by_text("Answer paragraph 1.", exact=True),
        "Compare both",
        end=body.get_by_text("Echo: Question 2", exact=True),
    )
    await pane.get_by_role("button", name="Append to draft").click()
    draft = await pane.locator("textarea").input_value()
    assert "Replies 1–2" in draft and "Compare both" in draft
    assert "Answer paragraph 2" not in draft and "(line" not in draft
    await place(
        pg,
        body.get_by_text("Answer paragraph 2.", exact=True),
        "Keep editing",
        submit=False,
    )
    await expect(
        pane.get_by_role("button", name="Continue editing draft")
    ).to_be_visible()
    await pg.click("#splitX")
    left = pg.locator(".agentChat").first
    await left.get_by_role("button", name="Continue editing draft").click(timeout=15000)
    comment = left.frame_locator(".agentReading iframe").locator(
        "[data-comment-popover] textarea"
    )
    await expect(comment).to_have_value("Keep editing")
    await expect(left.locator("textarea")).to_have_value(draft)


async def delivery(pg, root):
    await sign_in(pg, "en")
    await start(pg, "Reviewer", root)
    await send(pg, "Earlier assignment")
    await expect(chat(pg).locator("[data-kind=agent]")).to_contain_text(
        "Earlier assignment"
    )
    await start(pg, "Writer", root)
    await choose_view(pg, "plannotator")
    await send(pg, "Initial question\n\nA point under review.")
    pane = chat(pg)
    scroll = frame(pg).locator("#readerScroll")
    note = scroll.get_by_text("A point under review.", exact=True)
    await expect(note).to_be_visible(timeout=15000)
    await place(pg, note, "Please focus on B.")
    bar = pane.locator(".agentReadingBar")
    append = bar.get_by_role("button", name="Append to draft")
    field = pane.locator("textarea")
    mode = pane.locator(".agentMode")

    # Sending an excerpt to a reviewer does not retire the original note.
    # A one-use grant sends to the author and does retire that exact note.
    for method in ("delegate", "grant"):
        await append.click()
        assert (await field.input_value()).count("Please focus on B.") == 1
        await mode.select_option(method)
        await pane.locator(".agentChoose").select_option(index=1)
        await field.press("Enter")
        await expect(field).to_have_value("")
        await expect(mode).to_have_value("prompt")
        await expect(pane.locator(".agentMeta strong")).to_have_text("Idle")
        if method == "delegate":
            await expect(scroll.locator("[data-question]").last).to_contain_text(
                "Report summary"
            )
            await expect(scroll.locator("[data-highlight-id]")).to_have_count(1)
        else:
            await expect(bar).to_be_hidden()
            await expect(scroll.locator("[data-highlight-id]")).to_have_count(0)

    await pg.locator(".agentRow").filter(has_text="Reviewer").click()
    await expect(chat(pg).locator("[data-kind=delegate]")).to_have_count(1)
    await choose_view(pg, "plannotator")
    await expect(scroll.locator("[data-question]")).to_have_text(
        ["You · 1 Earlier assignment", "Assigned work · 2"],
        use_inner_text=True,
        timeout=15000,
    )


async def trimmed(pg, root):
    # Fill the host's bounded history. Each incoming chunk now removes a
    # different prefix. Never reload the frame or move existing annotations.
    await sign_in(pg, "en")
    await start(pg, "Long conversation", root)
    pane = chat(pg)
    await choose_view(pg, "plannotator")
    await send(pg, "large")
    reader = frame(pg)
    scroll = reader.locator("#readerScroll")
    body = scroll.locator("[data-doc-text-root]")
    await expect(scroll.locator(".readerHistoryLimit")).to_be_visible(timeout=15000)
    await expect(body.locator("p").last).to_be_visible()
    original = await scroll.element_handle()
    await scroll.evaluate("el => el.scrollTop = 520")
    await expect(reader.locator("#readerLatest")).to_be_visible()
    await send(pg, "Reader probe")
    live = scroll.locator(".readerLive")
    await expect(live.locator("h2")).to_have_text("First block")
    (root / "more").touch()
    await expect(live.locator("strong")).to_have_text("Second block")
    (root / "finish").touch()
    await expect(live).to_contain_text("Done")
    refresh = pane.get_by_role("button", name="Load latest")
    await expect(refresh).to_be_visible()
    assert abs(await original.evaluate("el => el.scrollTop") - 520) <= 1
    await refresh.click()
    await expect(body.locator("h2")).to_have_text("First block")
    await expect(reader.locator("#readerLatest")).to_be_hidden()
    await expect(live).to_have_count(0)

    # Following the tail with no pending work accepts the new window once.
    await send(pg, "Markdown probe")
    await expect(live.locator("li").last).to_have_text("item 39")
    await expect(live.locator("li").last).to_be_in_viewport()
    (root / "finish-answer").touch()
    await expect(live).to_have_count(0)
    await expect(body).to_contain_text("item 40")
    await expect(refresh).to_be_hidden()
    await expect(reader.locator("#readerLatest")).to_be_hidden()
    assert await original.evaluate("el => el.isConnected")
    await place(pg, body.locator("h2").first, "Keep this anchor")
    mark = await body.locator("[data-highlight-id]").first.element_handle()
    await send(pg, "Check my comment")
    await pane.get_by_role("button", name="Show latest chat").click()
    await expect(pane.locator("[data-kind=agent]").last).to_have_text(
        "Echo: Check my comment"
    )
    await choose_view(pg, "plannotator")
    assert await mark.evaluate("el => el.isConnected")
    await pg.set_viewport_size({"width": 360, "height": 820})
    await expect_reachable(pane.get_by_role("button", name="Show latest chat"))
    await expect_reachable(pane.get_by_role("button", name="Append to draft"))
    await pg.set_viewport_size({"width": 1550, "height": 950})
    await pane.get_by_role("button", name="Append to draft").click()
    assert (await pane.locator("textarea").input_value()).count("Keep this anchor") == 1


async def trimmed_while_away(pg, root):
    await sign_in(pg, "en")
    await start(pg, "History", root)
    await choose_view(pg, "plannotator")
    await send(pg, "\n\n".join(f"Paragraph {i}" for i in range(52)))
    scroll = frame(pg).locator("#readerScroll")
    await expect(scroll.locator("[data-question]")).to_have_count(1, timeout=15000)
    await scroll.evaluate("el => el.scrollTop = 520")
    await expect(frame(pg).locator("#readerLatest")).to_be_visible()
    await pg.click("#addTab")
    await expect(pg.locator("#terminalTabs [role=tab]")).to_have_count(2)

    # The old block numbers no longer mean the same thing after a trim.
    async with await pg.context.browser.new_page() as peer:
        await sign_in(peer, "en")
        await peer.locator(".agentRow").filter(has_text="History").click()
        await send(peer, "large")
        await expect(chat(peer).locator(".agentTranscript")).to_have_attribute(
            "data-earlier", "Earlier messages omitted"
        )
        await expect(chat(peer).locator(".agentMeta strong")).to_have_text("Idle")
    await pg.locator("#terminalTabs [role=tab]").first.click()
    await expect(scroll.locator(".readerHistoryLimit")).to_be_in_viewport(timeout=15000)
    await expect(scroll).to_have_js_property("scrollTop", 0)


async def retry(pg, root):
    await sign_in(pg, "en")
    await start(pg, "Recovery", root)
    await choose_view(pg, "plannotator")
    await send(pg, "Opening\n\nOne passage to review.")
    pane = chat(pg)
    reader = frame(pg)
    body = reader.locator("#readerScroll")
    passage = body.get_by_text("One passage to review.", exact=True)
    await expect(passage).to_be_visible(timeout=15000)
    await place(pg, passage, "Retain this note.")
    bar = pane.locator(".agentReadingBar")
    await expect(bar).to_contain_text("Annotations · 1")
    # At laptop width the two rails must take turns. Opening a note by
    # clicking its highlight has the same layout as the toolbar button.
    await pg.set_viewport_size({"width": 1190, "height": 850})
    await expect(reader.locator("#readerOutline")).to_have_count(0)
    await reader.locator("#readerContents").click()
    await expect(reader.locator("#readerOutline")).to_be_visible()
    await passage.locator("[data-highlight-id]").click()
    await expect(reader.locator("#readerList")).to_be_visible()
    await expect(reader.locator("#readerOutline")).to_have_count(0)
    # Simulate a renderer exception on the next turn, after a successful
    # handshake. The main page still has the last draft and the transcript.
    await body.evaluate("""el => {
        const doc = el.ownerDocument, create = doc.createElement;
        doc.createElement = function(tag, ...args) {
            if (tag === "h3") throw new Error("renderer failed");
            return create.call(this, tag, ...args);
        }
    }""")
    await send(pg, "Follow-up\n\n### A new section")
    await expect(bar).to_contain_text("Chat is still available")
    await expect(pane.locator("[data-kind=agent]").last).to_be_visible()
    await expect(pane.locator(".agentReading iframe")).to_have_count(0)
    await bar.get_by_role("button", name="Retry").click()
    await expect(body.locator("h3")).to_have_text("A new section", timeout=15000)
    await expect(passage.locator("[data-highlight-id]")).to_have_count(1)
    field = pane.locator("textarea")
    await field.fill("Additional context\n" * 24)
    await bar.get_by_role("button", name="Append to draft").click()
    assert "Retain this note." in await field.input_value()
    assert await field.evaluate(
        "el => el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop < 2"
    )
    await expect(body.locator("[data-question]")).to_have_count(2)


async def closed(pg, root):
    await sign_in(pg, "en")
    await start(pg, "Past work", root)
    await send(pg, "Review\n\nOne archived passage.")
    pane = chat(pg)
    await expect(pane.locator("[data-kind=agent]")).to_contain_text("archived")
    await end_agent(pg)
    await choose_view(pg, "plannotator")
    body = frame(pg).locator("#readerScroll")
    passage = body.get_by_text("One archived passage.", exact=True)
    await expect(passage).to_be_visible(timeout=15000)
    await place(pg, passage, "Review this in the next session.")
    await expect(pane.locator("textarea")).to_be_hidden()
    await pg.evaluate("""() => Object.defineProperty(navigator, "clipboard", {
        value: {writeText: async text => { window.copied = text }}
    })""")
    await pane.get_by_role("button", name="Copy feedback").click()
    assert "Review this in the next session." in await pg.evaluate("window.copied")
    await expect(passage.locator("[data-highlight-id]")).to_have_count(1)
    await pane_action(pg, "Delete conversation")
    confirm = pg.get_by_role("alertdialog")
    await expect(confirm).to_contain_text("unsent drafts and comments")
    await confirm.get_by_role("button", name="Cancel").click()
    await expect(passage.locator("[data-highlight-id]")).to_have_count(1)


async def main(engine="chromium"):
    # Playwright disables Firefox's pre-compositionend input event. Use
    # Firefox's shipping order when exercising React's controlled textarea.
    # Remove the override when Playwright no longer changes this preference.
    options = {}
    if engine == "firefox":
        options["firefox_user_prefs"] = {
            "dom.input_events.dispatch_before_compositionend": True
        }
    async with (
        async_playwright() as p,
        await getattr(p, engine).launch(env=browser_env(), **options) as browser,
    ):
        for check in (
            conversation,
            update_copy,
            undo_and_receipt,
            cross_turn,
            delivery,
            trimmed,
            trimmed_while_away,
            retry,
            closed,
        ):
            async with (
                web_ade(probe=False) as (root, _),
                await browser.new_page(viewport={"width": 1550, "height": 950}) as pg,
            ):
                pg.set_default_timeout(10000)
                errors = []
                pg.on("pageerror", errors.append)
                await check(pg, root)
                assert not errors, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--browser", choices=("chromium", "firefox", "webkit"), default="chromium"
    )
    asyncio.run(main(parser.parse_args().browser))
