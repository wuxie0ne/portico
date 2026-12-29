"""Find text and navigate questions locally in either ACP conversation view."""

import asyncio
from urllib.parse import parse_qs, urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agent_reader_e2e import frame, place
from tests.agents_e2e import chat, choose_view, send, start
from tests.ui import browser_env, sign_in

PASSAGE = "A repeated passage."
OPEN = ".agentFind"
BAR = ".conversationFind"


async def lookup(bar, text, count):
    field = bar.get_by_role("searchbox")
    await field.fill(text)
    await expect(bar.locator("output")).to_have_text(count)


async def conversation(pg):
    pane = chat(pg)
    opener = pg.locator("article.focused").locator(OPEN)
    for i in range(3):
        await send(
            pg,
            f"检查第 {i} 轮\n\n## Chapter {i}\n\nA **repeated** passage.\n\n"
            + "".join(f"- Keep this step {j}\n" for j in range(20)),
        )
        await expect(pane.locator("[data-kind=agent] h2")).to_have_count(i + 1)
        await expect(pane.locator(".agentMeta strong")).to_have_text("Idle")

    draft = pane.locator("textarea")
    await draft.fill("Private draft")
    await draft.evaluate("el => el.setSelectionRange(3, 6)")
    first = pane.locator("[data-kind=agent] strong").first
    await first.evaluate("el => getSelection().selectAllChildren(el)")
    requests = []

    def watch(request):
        url = urlsplit(request.url)
        # A normal long poll can renew while the search box is open.
        keys = set(parse_qs(url.query))
        if (
            request.method == "GET"
            and "since" in keys
            and keys
            <= {
                "since",
                "id",
                "detail_since",
                "tail",
            }
        ):
            return
        if url.path.endswith("/agents"):
            requests.append(request.method)

    pg.on("request", watch)
    bar = pane.locator(BAR)
    field = bar.get_by_role("searchbox")
    await opener.click()
    await expect(field).to_be_focused()
    await expect(bar.locator("output")).to_have_text("Question 3 / 3")
    await field.press("ArrowUp")
    await expect(bar.locator("output")).to_have_text("Question 2 / 3")
    await expect(pane.locator("[data-kind=user]").nth(1)).to_be_in_viewport()
    cdp = await pg.context.new_cdp_session(pg)
    await cdp.send(
        "Input.imeSetComposition",
        {"text": "jiancha", "selectionStart": 7, "selectionEnd": 7},
    )
    # Choosing a candidate must not navigate, submit the draft or close Find.
    assert await field.evaluate("""el => ["Enter", "Escape"].every(key =>
        el.dispatchEvent(new KeyboardEvent("keydown", {
          key, isComposing: true, keyCode: 229, bubbles: true, cancelable: true,
        })))""")
    await cdp.send("Input.insertText", {"text": "检查第 2 轮"})
    await expect(bar.locator("output")).to_have_text("1 / 2")
    await cdp.detach()
    # The user messages contain literal **. Match only the formatted answers.
    await lookup(bar, PASSAGE.upper(), "1 / 3")
    await expect(first).to_be_in_viewport()
    await field.press("Enter")
    await expect(bar.locator("output")).to_have_text("2 / 3")
    await field.press("Shift+Enter")
    await expect(first).to_be_in_viewport()
    await lookup(bar, "Private draft", "0 / 0")
    await lookup(bar, "[.*]", "0 / 0")
    await field.press("Escape")
    await expect(opener).to_be_focused()
    assert await pg.evaluate("getSelection().toString()") == "repeated"
    await expect(draft).to_have_value("Private draft")
    assert await draft.evaluate("el => [el.selectionStart, el.selectionEnd]") == [3, 6]
    assert not requests, requests
    await pg.evaluate("getSelection().removeAllRanges()")

    # Enter the other view at this passage, even on the sandbox's first
    # paint. Switching back follows a new passage rather than a stale offset.
    headings = pane.locator("[data-kind=agent] h2")
    align = 'e => e.scrollIntoView({block: "start"})'
    await headings.nth(1).evaluate(align)
    await choose_view(pg, "plannotator")
    reader = frame(pg)
    body = reader.locator("#readerScroll")
    await expect(body.locator("h2")).to_have_count(3, timeout=15000)
    await expect(body.locator("h2").nth(1)).to_be_in_viewport()
    await body.locator("h2").first.evaluate(align)
    await choose_view(pg, "chat")
    await expect(headings.first).to_be_in_viewport()
    await expect(draft).to_have_value("Private draft")
    await choose_view(pg, "plannotator")
    await expect(body.locator("h2").first).to_be_in_viewport()
    folded = body.locator("details[data-prompt]")
    await expect(folded).to_have_count(3)
    await expect(body.locator("details[data-prompt][open]")).to_have_count(0)
    await place(
        pg, body.get_by_text(PASSAGE, exact=True).last, "Private note", submit=False
    )
    # A jump can carry the floating editor out of view. Dismissal must
    # bring the same pending note and its caret back before submission.
    editor = reader.locator("[data-comment-popover] textarea")
    reader_bar = reader.locator(BAR)
    await opener.click()
    # Count the full question and answer once each. Skip both the collapsed
    # preview and the outline. Open only the question containing this hit.
    await lookup(reader_bar, "Chapter 0", "1 / 2")
    await expect(body.locator("details[data-prompt][open]")).to_have_count(1)
    await expect(folded.first.locator("div")).to_be_in_viewport()
    await reader_bar.get_by_role("searchbox").press("Escape")
    await expect(editor).to_be_focused()
    await expect(editor).to_be_in_viewport()
    await expect(editor).to_have_value("Private note")
    await reader.locator("[data-comment-card-submit]").click()
    mark = body.locator("[data-highlight-id]").first
    await expect(mark).to_be_visible()
    original = await mark.element_handle()
    requests.clear()
    # Only the configured find binding is handled within the opaque reader.
    await reader.locator("#readerScroll").focus()
    await pg.keyboard.press("Control+Shift+f")
    await expect(reader_bar.get_by_role("searchbox")).to_be_focused()
    await expect(bar).to_be_hidden()
    await lookup(reader_bar, PASSAGE, "1 / 3")
    await lookup(reader_bar, "Private note", "0 / 0")
    await lookup(reader_bar, "Chapter 2", "1 / 2")
    await reader_bar.get_by_role("searchbox").press("Escape")
    await expect(reader_bar).to_be_hidden()
    assert await original.evaluate("el => el.isConnected")
    await expect(draft).to_have_value("Private draft")
    assert not requests, requests
    pg.remove_listener("request", watch)

    await opener.focus()
    await pg.keyboard.press("Control+Shift+f")
    await lookup(reader_bar, PASSAGE, "1 / 3")
    await choose_view(pg, "chat")
    await expect(reader_bar).to_be_hidden()
    await opener.click()
    await expect(field).to_have_value("")


async def split(pg, root):
    await pg.click("#splitX")
    await start(pg, "Other", root)
    await choose_view(pg, "plannotator")
    await send(pg, "Reader probe")
    pane = chat(pg)
    await expect(pane.locator("h2")).to_have_text("First block")
    bar = pane.locator(BAR)
    await pg.locator("article.focused").locator(OPEN).click()
    await lookup(bar, "Second block", "0 / 0")
    (root / "more").touch()
    await expect(bar.locator("output")).to_have_text("1 / 1")
    (root / "finish").touch()
    await expect(pane.locator(".agentMeta strong")).to_have_text("Idle")
    # The first reply streams in Chat while its sandbox warms. An active
    # search keeps this view and its focus until the reader chooses to leave.
    await expect(
        pane.get_by_role("button", name="Annotate in Plannotator")
    ).to_be_visible(timeout=15000)
    await expect(bar.get_by_role("searchbox")).to_be_focused()
    await expect(bar.get_by_role("searchbox")).to_have_value("Second block")
    left = pg.locator("article.agentPane").first
    await left.locator(OPEN).click()
    await lookup(left.locator(BAR), PASSAGE, "1 / 3")
    active = 'CSS.highlights.get("portico-active-match")?.size'
    assert await pg.evaluate(active) == 2
    await left.locator(BAR).get_by_role("searchbox").press("Escape")
    assert await pg.evaluate(active) == 1
    await expect(left.locator(".agentInput")).to_have_value("Private draft")


async def main():
    async with (
        web_ade(probe=False) as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1440, "height": 900}) as pg,
    ):
        errors = []
        pg.on("pageerror", errors.append)
        pg.set_default_timeout(8000)
        await sign_in(pg, "en", direct_keys=True)
        await start(pg, "Find", root)
        await conversation(pg)
        await split(pg, root)
        assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
