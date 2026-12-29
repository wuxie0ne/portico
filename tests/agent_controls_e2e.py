"""One ACP pane changes its model while another pane keeps a draft."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agents_e2e import AGENTS, chat, send, start
from tests.ui import browser_env, expect_reachable, sign_in


def choice(pane, category):
    return pane.locator(f"select[data-category={category}]:visible")


async def commands(pane):
    field = pane.locator("textarea")
    popup = pane.locator(".agentCompletion")
    await expect(field).to_have_attribute(
        "placeholder", "Message or type / for commands"
    )
    await field.fill("$in")
    await expect(popup).to_contain_text("Inspect a change")
    await field.press("Tab")
    await expect(field).to_have_value("$inspect ")
    await field.fill("/rev")
    await expect(popup).to_contain_text("Review changes")
    await field.press("Escape")
    await expect(popup).to_be_hidden()
    await expect(field).to_have_value("/rev")
    await field.press("i")
    await field.press("ArrowDown")
    await field.press("Enter")
    await expect(field).to_have_value("/review ")
    await field.fill("/sta")
    await expect(popup).to_contain_text("Show token use")
    await field.press("Tab")
    await expect(field).to_have_value("/status")
    await expect(field).to_be_focused()
    await expect(popup).to_be_hidden()
    await expect(pane.locator("[data-kind=user]")).to_have_count(0)
    await field.press("Enter")
    await expect(pane.locator("[data-kind=agent]")).to_have_text("Session status")
    await expect(pane.locator(".agentContext")).to_contain_text("75%")
    await expect(pane.locator(".agentWeekly")).to_contain_text("64%")
    summary = pane.locator(".agentSessionSummary")
    await summary.press("Space")
    details = pane.locator(".agentSessionDetails")
    await expect(details.locator("select[data-category=model]")).to_be_focused()
    await expect(details).to_contain_text("Read-Only")
    await expect(details).not_to_contain_text("Agent-Full-Access")
    await expect(details.locator(".agentMeters b")).to_have_count(3)
    await expect(details).to_contain_text("78%")
    await expect(details).to_contain_text("4,000 / 16,000")
    await details.get_by_role("button", name="Close").click()
    await expect(summary).to_be_focused()


async def configure(root, pane, other):
    model = choice(pane, "model")
    effort = choice(pane, "thought_level")
    field = pane.locator("textarea")
    send_button = pane.locator(".agentSend")
    await expect(model).to_have_value("mini")
    await expect(effort).to_have_value("low")

    # Configuration is not a new turn. Do not unmount the current reading.
    mode = pane.locator(".agentView")
    await mode.select_option("plannotator")
    frame = pane.locator(".agentReading iframe")
    reader = frame.content_frame.locator("#readerScroll")
    await expect(reader).to_contain_text("Session status", timeout=15000)
    await frame.evaluate("el => el.dataset.stable = 'yes'")
    await field.fill("Next")
    hold = root / "hold-config"
    hold.touch()
    try:
        await model.focus()
        await model.select_option("large")
        await expect(pane.locator(".agentSession")).to_have_attribute(
            "aria-busy", "true"
        )
        await expect(pane.locator(".agentMeta")).to_have_attribute(
            "data-state", "configuring"
        )
        await expect(model).to_be_disabled()
        await expect(model).to_have_value("mini")
        await expect(send_button).to_be_disabled()
        await expect(frame).to_be_visible()
        await expect(field).to_be_editable()
        await field.press("End")
        await field.press_sequentially(" question")
        await field.press("Enter")
        await expect(field).to_have_value("Next question")
        await other.locator("textarea").click()
    finally:
        hold.unlink()
    await expect(model).to_have_value("large")
    await expect(effort).to_have_value("medium")
    await expect(effort.locator("option")).to_have_text(["Medium", "High"])
    await expect(send_button).to_be_enabled()
    await expect(pane.locator("[data-kind=user]")).to_have_count(1)
    await expect(pane.locator(".agentContext")).to_be_hidden()
    await expect(pane.locator(".agentWeekly")).to_contain_text("64%")
    await expect(frame).to_have_attribute("data-stable", "yes")
    await expect(frame).to_be_visible()
    await expect(other.locator("textarea")).to_be_focused()
    await expect(other.locator("textarea")).to_have_value("Other draft")
    await expect(choice(other, "model")).to_have_value("mini")

    await field.click()
    await mode.select_option("chat")
    await model.focus()
    await model.select_option("unavailable")
    error = pane.locator(".agentError")
    await expect(error).to_be_visible()
    await expect(error).not_to_contain_text("private error")
    await expect(model).to_have_value("large")
    await expect(model).to_be_focused()
    await field.fill("/sta")
    await expect(pane.locator(".agentCompletion")).to_contain_text("/status")
    await field.fill("Next question")
    await effort.focus()
    await effort.select_option("high")
    await expect(effort).to_have_value("high")
    await expect(send_button).to_be_enabled()
    await expect(effort).to_be_focused()
    await expect(error).to_be_hidden()
    await expect(field).to_have_value("Next question")


async def narrow(pg, pane):
    await pg.set_viewport_size({"width": 1024, "height": 740})
    summary = pane.locator(".agentSessionSummary")
    await expect_reachable(summary)
    await summary.click()
    details = pane.locator(".agentSessionDetails")
    await choice(details, "model").select_option("unavailable")
    await expect(details.locator(".problem")).to_contain_text("rejected")
    await expect(details).not_to_contain_text("private error")
    mode = choice(details, "collaboration_mode")
    await mode.focus()
    await mode.select_option("plan")
    await expect(mode).to_have_value("plan")
    await expect(details.locator(".problem")).to_have_count(0)
    await expect(pane.locator(".agentSend")).to_be_enabled()
    await expect(mode).to_be_focused()
    await pg.keyboard.press("Escape")
    await expect(summary).to_have_attribute("aria-expanded", "false")
    await expect(summary).to_be_focused()
    await send(pg, "wait")
    stop = pane.locator(".agentStop")
    await expect_reachable(stop)
    assert await pane.locator(".agentComposer").evaluate(
        "el => el.scrollWidth <= el.clientWidth"
    )
    await stop.click()
    await expect(pane.locator(".agentMeta strong")).to_have_text("Idle")


async def touch(browser):
    async with (
        web_ade(probe=False) as (root, _),
        await browser.new_page(
            viewport={"width": 1240, "height": 740}, has_touch=True
        ) as pg,
    ):
        (root / "agent-controls").touch()
        hold = root / "hold-commands"
        hold.touch()
        await sign_in(pg, "en")
        await start(pg, "Reviewer", root)
        await pg.set_viewport_size({"width": 360, "height": 740})
        pane = chat(pg)
        summary = pane.locator(".agentSessionSummary")
        await expect_reachable(summary, touch=True)
        await summary.tap()
        details = pane.locator(".agentSessionDetails")
        await expect_reachable(choice(details, "model"), touch=True)
        close = details.get_by_role("button", name="Close")
        await expect_reachable(close, touch=True)
        await close.tap()
        field = pane.locator("textarea")
        await field.fill("/sta")
        command = pane.locator(".agentCompletion [role=option]")
        await expect(command).to_be_hidden()
        hold.unlink()
        await expect(command).to_be_visible()
        await expect_reachable(command, touch=True)
        await command.tap()
        await expect(field).to_have_value("/status")
        await expect_reachable(pane.locator(".agentSend"), touch=True)
        await expect(pane.locator("[data-kind=user]")).to_have_count(0)


async def main():
    async with (
        web_ade(probe=False) as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 2100, "height": 900}) as pg,
    ):
        (root / "agent-controls").touch()
        pg.set_default_timeout(8000)
        await sign_in(pg, "en")
        hold = root / "hold-commands"
        hold.touch()
        await start(pg, "Author", root)
        original = chat(pg).locator("textarea")
        await original.fill("/")
        await original.press("Escape")
        hold.unlink()
        await expect(original).to_have_attribute(
            "placeholder", "Message or type / for commands"
        )
        await expect(chat(pg).locator(".agentCompletion")).to_be_hidden()
        await original.fill("Other draft")
        await pg.click("#splitX")
        await start(pg, "Reviewer", root)
        other, pane = await pg.locator(".agentChat").all()
        sent = []

        async def post(route):
            if route.request.method != "POST":
                return await route.continue_()
            data = route.request.post_data_json
            sent.append(data)
            # Lose only the receipt for a successful change. The client may
            # look up the exact request but must not repeat the configuration.
            if (
                data["action"] == "configure"
                and data["config_id"] == "reasoning_effort"
            ):
                response = await route.fetch()
                assert response.ok
                return await route.abort()
            await route.continue_()

        await pg.route(AGENTS, post)
        await commands(pane)
        await configure(root, pane, other)
        await narrow(pg, pane)
        assert [data["action"] for data in sent] == [
            "prompt",
            "configure",
            "configure",
            "configure",
            "lookup_configure",
            "configure",
            "configure",
            "prompt",
            "cancel",
        ]
        assert sent[4] == dict(sent[3], action="lookup_configure")
        await touch(browser)


if __name__ == "__main__":
    asyncio.run(main())
