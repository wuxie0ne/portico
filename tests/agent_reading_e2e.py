"""Read earlier ACP answers across tabs and keep selecting while text arrives."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agents_e2e import chat, choose_view, send, start
from tests.ui import browser_env, sign_in


async def streaming(pg, root):
    pane = chat(pg)
    await send(pg, "Markdown probe")
    answer = pane.locator("[data-kind=agent]").last
    await expect(answer.locator("li").last).to_have_text("item 39")
    selected = answer.locator("strong").first
    await selected.evaluate("""el => {
        el.scrollIntoView({block: "start"});
        getSelection().selectAllChildren(el);
    }""")
    await expect(pane.locator(".agentLatest")).to_be_visible()
    (root / "finish-answer").touch()
    # Keeping an earlier passage selected must not delay the completed list.
    await expect(answer.locator("li").last).to_have_text("item 40")
    await expect(answer.locator("strong").last).to_have_text("Done")
    await expect(selected).to_be_in_viewport()
    assert await pg.evaluate("getSelection().toString()") == "Keep"
    await pg.evaluate("getSelection().removeAllRanges()")
    await pane.locator(".agentLatest").click()

    # If Markdown would replace the selected code itself, display the new
    # suffix as plain text instead. It too must stay selectable as it grows.
    await send(pg, "Fence probe")
    code = answer.locator("pre code")
    await expect(code).to_contain_text("fmt.Println")
    await code.evaluate(
        "el => getSelection().setBaseAndExtent(el.firstChild, 0, el.firstChild, 3)"
    )
    (root / "more").touch()
    suffix = answer.locator(".agentUnformatted")
    await expect(suffix).to_contain_text("incoming")
    assert await pg.evaluate("getSelection().toString()") == "fmt"
    await suffix.evaluate(
        "el => getSelection().setBaseAndExtent(el.firstChild, 3, el.firstChild, 11)"
    )
    (root / "finish").touch()
    await expect(suffix).to_contain_text("Done")
    assert await pg.evaluate("getSelection().toString()") == "incoming"
    await pg.evaluate("getSelection().removeAllRanges()")
    await expect(answer.locator("strong")).to_have_text("Done")
    await expect(suffix).to_have_count(0)
    assert (await code.text_content()).count("incoming") == 1


async def return_to_passage(pg, root):
    pane = chat(pg)
    answers = pane.locator("[data-kind=agent]")
    field = pane.locator("textarea")
    await send(
        pg,
        "Read these steps.\n\n"
        + "\n".join(
            f"- Step {i} · 请确认工作目录，保留原有输入。"
            "Check the selected project and return to the same passage."
            for i in range(80)
        ),
    )
    lines = answers.last.locator("li")
    await expect(lines).to_have_count(80)
    await expect(pane.locator(".agentMeta strong")).to_have_text("Idle")
    passage = lines.nth(36)
    tabs = pg.locator("#terminalTabs [role=tab]")
    latest = pane.locator(".agentLatest")
    # Switch immediately, before the scroll event. Reflow both the preceding
    # messages and the list itself while the conversation is in the background.
    await passage.evaluate("""el => {
        el.scrollIntoView({block: "start"});
        document.querySelector("#addTab").click();
    }""")
    await expect(tabs).to_have_count(2)
    await pg.set_viewport_size({"width": 1000, "height": 830})
    await tabs.first.click()
    await expect(latest).to_be_visible()
    await expect(passage).to_be_in_viewport()
    offset = """el => el.getBoundingClientRect().top -
        el.closest(".agentScroll").getBoundingClientRect().top"""
    assert abs(await passage.evaluate(offset)) <= 2

    await field.fill("保留这段草稿")
    await field.evaluate("el => el.setSelectionRange(1, 4)")
    await tabs.last.click()
    await tabs.first.click()
    await expect(field).to_have_value("保留这段草稿")
    assert await field.evaluate("el => [el.selectionStart, el.selectionEnd]") == [1, 4]
    await expect(latest).to_be_visible()
    assert abs(await passage.evaluate(offset)) <= 2

    # The old pane survives a split, but the width of its list changes.
    # Opening an unrelated conversation there must not reuse this position.
    await pg.click("#splitX")
    left = pg.locator(".agentChat").first
    original = left.locator("[data-kind=agent]").last.locator("li").nth(36)
    await expect(original).to_be_in_viewport()
    assert abs(await original.evaluate(offset)) <= 2
    await start(pg, "Other reader", root)
    await send(pg, "Separate conversation")
    await expect(pane.locator("[data-kind=agent]")).to_have_text(
        "Echo: Separate conversation"
    )
    await tabs.last.click()
    await tabs.first.click()
    await expect(original).to_be_in_viewport()
    assert abs(await original.evaluate(offset)) <= 2
    await expect(field).to_have_value("")
    await expect(left.locator("textarea")).to_have_value("保留这段草稿")

    # Returning from the end should follow new text as usual.
    await left.locator(".agentLatest").click()
    await tabs.last.click()
    await tabs.first.click()
    await expect(lines.last).to_be_in_viewport()
    await expect(latest).to_be_hidden()
    await expect(answers).to_have_count(3)


async def live_passage(pg, root):
    pane = chat(pg)
    await send(pg, "Earlier plan\n\n" + "\n".join(f"- Step {i}" for i in range(65)))
    earlier = pane.locator("[data-kind=agent] li").nth(36)
    await expect(earlier).to_have_text("Step 36")
    await send(pg, "Markdown probe")
    chat_items = pane.locator("[data-kind=agent]").last.locator("li")
    await expect(chat_items.last).to_have_text("item 39")
    align = 'el => el.scrollIntoView({block: "start"})'
    await earlier.evaluate(align)
    await choose_view(pg, "plannotator")
    frame = pane.frame_locator(".agentReading iframe")
    body = frame.locator("#readerScroll")
    # One deliberate switch goes straight to the earlier reply, even
    # while the new answer is still streaming in the same conversation.
    await expect(body.get_by_text("Step 36", exact=True)).to_be_in_viewport(
        timeout=15000
    )
    await expect(pane.locator(".agentReadingBar")).to_be_hidden()
    items = body.locator(".readerLive li")
    await expect(items.last).to_have_text("item 39")
    passage = items.nth(5)
    offset = """el => el.getBoundingClientRect().top -
        el.closest("#readerScroll").getBoundingClientRect().top"""
    await passage.evaluate(align)
    await expect(frame.locator("#readerLatest")).to_be_visible()
    before = await passage.evaluate(offset)
    # The new sandbox mounts the shorter, finished reply first. The
    # original passage should come back when the live Markdown is ready.
    await pg.click("#addTab")
    tabs = pg.locator("#terminalTabs [role=tab]")
    await expect(tabs).to_have_count(2)
    await expect(tabs.last).to_have_attribute("aria-selected", "true")
    await pg.set_viewport_size({"width": 1024, "height": 800})
    await tabs.first.click()
    await expect(passage).to_be_in_viewport(timeout=10000)
    assert abs(await passage.evaluate(offset) - before) <= 2
    # The same line should hold when the outline docks again during a turn.
    await pg.set_viewport_size({"width": 1440, "height": 900})
    await expect(frame.locator("#readerOutline")).to_be_visible()
    assert abs(await passage.evaluate(offset) - before) <= 2
    await choose_view(pg, "chat")
    await expect(chat_items.nth(5)).to_be_in_viewport()
    await chat_items.nth(11).evaluate(align)
    await choose_view(pg, "plannotator")
    await expect(items.nth(11)).to_be_in_viewport()
    await expect(items.nth(5)).not_to_be_in_viewport()
    (root / "finish-answer").touch()
    await expect(body.locator(".readerLive")).to_have_count(0)
    annotated = body.get_by_text("item 11", exact=True)
    await expect(annotated).to_be_in_viewport()


async def outline(pg, root):
    pane = chat(pg)
    await choose_view(pg, "plannotator")
    await send(
        pg,
        "Read all sections.\n\n"
        + "\n".join(
            f"## Section {i}\n\nFollow the current passage.\n" for i in range(80)
        ),
    )
    frame = pane.frame_locator(".agentReading iframe")
    headings = frame.locator("#readerScroll h2")
    await expect(headings.last).to_be_in_viewport(timeout=15000)
    await headings.nth(42).evaluate('el => el.scrollIntoView({block:"start"})')
    current = frame.locator('#readerOutline [aria-current="location"]')
    await expect(current).to_have_text("Section 42")
    await expect(current).to_be_in_viewport()
    await expect(frame.locator('[aria-current="step"]')).to_be_in_viewport()
    await frame.get_by_title("Section 7", exact=True).click()
    await expect(headings.nth(7)).to_be_in_viewport()
    await expect(current).to_have_text("Section 7")
    # These last headings share the same scroll limit. Clicking either
    # should keep that specific chapter selected, including the penultimate.
    for n in (79, 78):
        await frame.get_by_title(f"Section {n}", exact=True).click()
        await expect(current).to_have_text(f"Section {n}")
    await headings.nth(40).evaluate('el => el.scrollIntoView({block:"start"})')
    await expect(current).to_have_text("Section 40")


async def short_tail(pg, root):
    await choose_view(pg, "plannotator")
    frame = chat(pg).frame_locator(".agentReading iframe")
    for n in range(1, 4):
        await send(pg, f"Short {n}\n\n## Chapter {n}\n\nDetails.")
        await expect(frame.locator("#readerScroll h2")).to_have_count(n, timeout=15000)
    rail = frame.locator("#readerOutline")
    for n in (2, 1, 2):
        await rail.get_by_title(f"Short {n}", exact=True).click()
        await expect(rail.locator('[aria-current="step"]')).to_contain_text(
            f"Short {n}"
        )
        await expect(rail.get_by_title(f"Chapter {n}", exact=True)).to_be_visible()


async def exercise(browser, *scenarios):
    async with (
        web_ade(probe=False) as (root, _),
        await browser.new_page(viewport={"width": 1440, "height": 900}) as pg,
    ):
        errors = []
        pg.on("pageerror", errors.append)
        pg.set_default_timeout(8000)
        await sign_in(pg, "en")
        await start(pg, "Reader", root)
        for scenario in scenarios:
            await scenario(pg, root)
        assert not errors, errors


async def main():
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        await exercise(browser, streaming, return_to_passage)
        await exercise(browser, live_passage)
        await exercise(browser, outline)
        await exercise(browser, short_tail)


if __name__ == "__main__":
    asyncio.run(main())
