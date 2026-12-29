"""Repeated Plannotator questions belong to their own ACP replies."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agent_reader_e2e import frame
from tests.agents_e2e import chat, choose_view, send, start
from tests.ui import browser_env, sign_in

QUESTION = ":::question\nChoose a color?\n\n- [ ] Red\n- [ ] Blue\n:::"


async def main():
    async with (
        web_ade(probe=False) as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1440, "height": 900}) as pg,
    ):
        await sign_in(pg, "en")
        await start(pg, "Choices", root)
        await choose_view(pg, "plannotator")
        cards = frame(pg).locator("#readerScroll fieldset[data-question-key]")
        await send(pg, f"First plan\n\n{QUESTION}")
        await expect(cards).to_have_count(1, timeout=15000)
        await cards.first.get_by_label("Blue", exact=True).check()

        # The second reply repeats the question twice. Its local numbering
        # starts again at one even though the viewer shows questions 2 and 3.
        await send(pg, f"Second plan\n\n{QUESTION}\n\n{QUESTION}")
        await expect(cards).to_have_count(3)
        await cards.nth(1).get_by_label("Red", exact=True).check()
        await cards.nth(2).get_by_label("Blue", exact=True).check()
        pane = chat(pg)
        await expect(pane.locator(".agentReadingBar")).to_contain_text(
            "Annotations · 3"
        )
        await pane.get_by_role("button", name="Append to draft").click()
        field = pane.locator("textarea")
        value = await field.input_value()
        first, second = value.split("Reply 2 · Second plan")
        assert "Reply 1 · First plan" in first and "Answer: Blue" in first
        assert "2 of 2 questions answered" in second, second
        assert second.index("Answer: Red") < second.index("Answer: Blue")
        assert "Unanswered" not in value and "no longer in the document" not in value
        for i, color in enumerate(("Blue", "Red", "Blue")):
            await expect(cards.nth(i).get_by_label(color, exact=True)).to_be_checked()

        # The original keys still identify the exact staged answers when
        # the host confirms the message.
        await field.press("Enter")
        await expect(field).to_have_value("")
        await expect(pane.locator(".agentReadingBar")).to_be_hidden()
        await expect(cards).to_have_count(3)
        await expect(cards.locator("input:checked")).to_have_count(0)


if __name__ == "__main__":
    asyncio.run(main())
