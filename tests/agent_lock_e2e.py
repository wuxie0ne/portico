"""Keep ACP drafts on this page through a screen lock, never through logout."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agent_reader_e2e import frame, place
from tests.agents_e2e import AGENTS, chat, choose_view, send, start
from tests.gateway import login_code
from tests.idle_checks import advance
from tests.ui import browser_env, delayed, sign_in


async def lock(pg):
    async with pg.expect_response("**/api/idle"):
        await advance(pg, 61)
    await expect(pg.locator("#login")).to_be_visible()
    await expect(pg.locator(".agentChat")).to_have_count(0)
    await expect(pg.locator(".agentReading iframe")).to_have_count(0)


async def unlock(pg):
    await pg.fill("#login input", await login_code())
    await pg.click("#login button")
    await expect(pg.locator("main")).to_be_visible()
    await expect(chat(pg).locator(".agentMeta strong")).to_have_text("Idle")


async def exercise(pg, root):
    await sign_in(pg, "en")
    await start(pg, "Reader", root)
    pane = chat(pg)
    field = pane.locator("textarea")
    await field.fill("Keep this separate")
    await start(pg, "Author", root)
    await choose_view(pg, "plannotator")
    await send(pg, "First step\n\nCheck the working directory.")
    reader = frame(pg)
    paragraph = reader.get_by_text("Check the working directory.", exact=True)
    await expect(paragraph).to_be_visible(timeout=15000)
    await place(pg, paragraph, "Keep my unfinished comment", submit=False)
    await field.fill("And this introduction")
    mode = pane.locator(".agentMode")
    peer = pane.locator(".agentChoose")
    await mode.select_option("delegate")
    await peer.select_option(index=1)
    actions = []

    def record(request):
        if request.method == "POST" and request.url.endswith("/agents"):
            actions.append(request.post_data_json["action"])

    pg.on("request", record)
    await lock(pg)
    await unlock(pg)
    await expect(field).to_have_value("And this introduction")
    await expect(mode).to_have_value("delegate")
    await expect(peer).to_have_value("")
    await expect(pane.locator(".agentSend")).to_be_disabled()
    await mode.select_option("prompt")
    await reader.get_by_role("button", name="Resume", exact=True).click()
    comment = reader.locator("[data-comment-popover] textarea")
    await expect(comment).to_have_value("Keep my unfinished comment")
    await reader.locator("[data-comment-card-submit]").click()
    await pane.get_by_role("button", name="Append to draft").click()
    draft = await field.input_value()
    assert draft.startswith("And this introduction\n")
    assert draft.count("Keep my unfinished comment") == 1
    assert not actions

    # Echo accepted this message. The old response never reached the pane.
    async with delayed(pg, AGENTS, method="POST") as held:
        await field.press("Enter")
        await asyncio.wait_for(held.wait(), 5)
        await lock(pg)
    await unlock(pg)
    await expect(field).to_have_value(draft)
    notice = pane.locator(".deliveryNotice")
    await expect(notice).to_contain_text("Delivery unconfirmed")
    await expect(pane.locator(".agentReadingBar")).not_to_contain_text("not sent")
    await expect(notice.get_by_role("button", name="Check delivery")).to_be_hidden()
    await expect(pane.locator(".agentSend")).to_be_disabled()
    await expect(reader.locator("[data-question]")).to_have_count(2)
    await expect(reader.locator("[data-highlight-id]")).to_have_count(1)
    await notice.get_by_role("button", name="I’ve checked").click()
    await expect(field).to_have_value(draft)
    assert actions == ["prompt"]

    await pg.locator(".agentRow").filter(has_text="Reader").click()
    await expect(field).to_have_value("Keep this separate")

    # Signing out from another tab while this page is already locked clears
    # both drafts. A manual login must not bring either of them back.
    async with await pg.context.new_page() as sibling:
        await sibling.goto(pg.url)
        await expect(sibling.locator("main")).to_be_visible()
        await lock(pg)
        await expect(sibling.locator("#login")).to_be_visible()
        await unlock(sibling)
        await expect(field).to_have_value("Keep this separate")
        await lock(pg)
        await expect(sibling.locator("#login")).to_be_visible()
        await pg.evaluate("""() => {
            window.sawLogout = new Promise(resolve => addEventListener("storage", e => {
                if (e.key === "porticoLogout") resolve(true);
            }));
        }""")
        await sibling.evaluate("localStorage.porticoLogout = String(Date.now())")
        await pg.wait_for_function("window.sawLogout")
    await unlock(pg)
    await expect(field).to_have_value("")
    await pg.locator(".agentRow").filter(has_text="Author").click()
    await expect(field).to_have_value("")
    await expect(pane.locator(".agentView input[value=chat]")).to_be_checked()
    await choose_view(pg, "plannotator")
    await expect(reader.locator("[data-question]")).to_have_count(2)
    await expect(reader.locator("[data-highlight-id]")).to_have_count(0)
    assert actions == ["prompt"]


async def main():
    async with (
        web_ade(probe=False) as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_context(viewport={"width": 1500, "height": 920}) as context,
        await context.new_page() as pg,
    ):
        errors = []
        pg.on("pageerror", errors.append)
        pg.set_default_timeout(12000)
        await exercise(pg, root)
        assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
