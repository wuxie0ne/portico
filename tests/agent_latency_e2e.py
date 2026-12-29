"""Independently delay ACP delivery, acknowledgements and conversation reads."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agents_e2e import AGENTS, chat, send, start
from tests.ui import browser_env, sign_in


async def typing(field, button):
    # An ordinary nonempty draft can grow without changing its controls.
    # Measure synchronous event handling only, excluding browser paint.
    await field.fill("keep")
    await expect(button).to_be_enabled()
    await field.evaluate("""field => {
        const form = field.form;
        const lifetime = new AbortController();
        let start, elapsed = 0, changes = 0;
        form.addEventListener("input", () => { start = performance.now(); },
            {signal: lifetime.signal, capture: true});
        form.addEventListener("input", () => { elapsed += performance.now() - start; },
            {signal: lifetime.signal});
        const observer = new MutationObserver(records => { changes += records.length; });
        observer.observe(form, {subtree: true, attributes: true, childList: true});
        field.endMeasurement = () => {
            lifetime.abort();
            observer.disconnect();
            delete field.endMeasurement;
            return [elapsed, changes];
        };
    }""")
    text = "draft " * 25
    await field.press_sequentially(text)
    elapsed, changes = await field.evaluate("field => field.endMeasurement()")
    print(
        f"{len(text)} inputs, {elapsed:.1f} ms event handling, {changes} form mutations"
    )
    await expect(field).to_have_value("keep" + text)
    await field.fill("   ")
    await expect(button).to_be_disabled()


async def main():
    async with (
        web_ade() as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1366, "height": 820}) as pg,
    ):
        pg.set_default_timeout(8000)
        await sign_in(pg, "en")
        reads, deliver, receipt = asyncio.Event(), asyncio.Event(), asyncio.Event()
        reads.set()
        deliver.set()
        receipt.set()
        polling = asyncio.Event()
        actions = []
        interrupted = []

        def failed(request):
            if request.method == "GET" and "/agents?" in request.url:
                interrupted.append(request.failure)

        async def read(route):
            polling.set()
            try:
                response = await route.fetch()
                await reads.wait()
                await route.fulfill(response=response)
            finally:
                polling.clear()

        async def post(route):
            actions.append(route.request.post_data_json["action"])
            await deliver.wait()
            response = await route.fetch()
            await receipt.wait()
            await route.fulfill(response=response)

        await pg.route(AGENTS + "?*", read)
        await pg.route(AGENTS, post)
        try:
            await start(pg, "Writer", root)
            pane = chat(pg)
            field = pane.locator("textarea")
            button = pane.locator(".agentSend")
            state = pane.locator(".agentMeta strong")
            stop = pane.locator(".agentStop")
            messages = pane.locator("[data-kind=user]")
            await typing(field, button)

            # Hold the long poll that will carry the first text. A POST
            # receipt must not cancel that read and start another round trip.
            await asyncio.wait_for(polling.wait(), 8)
            pg.on("requestfailed", failed)
            reads.clear()
            deliver.clear()
            await field.fill("w")
            await field.press_sequentially("ait")
            await field.press("Enter")
            await expect(state).to_have_text("Sending")
            await expect(field).not_to_be_editable()
            await expect(field).to_have_value("wait")
            await expect(messages).to_have_count(0)

            # A prompt receipt is enough to start editing again, but the
            # old idle turn cannot be used to send or delegate another one.
            deliver.set()
            await expect(state).to_have_text("Received by host")
            await expect(pane.locator(".agentWelcome")).to_be_hidden()
            await expect(field).to_be_focused()
            await expect(field).to_have_value("")
            await field.fill("permission")
            await expect(button).to_be_disabled()
            await field.press("Enter")
            reads.set()
            await expect(pane.locator("[data-kind=agent]")).to_have_text("Waiting")
            assert not interrupted, interrupted
            await expect(field).to_have_value("permission")
            await expect(field).to_be_focused()

            reads.clear()
            deliver.clear()
            await stop.click()
            await expect(state).to_have_text("Requesting stop")
            deliver.set()
            await expect(state).to_have_text("Stopping")
            await expect(stop).to_be_disabled()
            reads.set()
            await expect(state).to_have_text("Idle")
            await field.press("Enter")
            deny = pane.locator(".agentRequest").get_by_role("button", name="Deny")
            await expect(deny).to_be_enabled()

            reads.clear()
            deliver.clear()
            await deny.click()
            await expect(state).to_have_text("Sending decision")
            deliver.set()
            await expect(state).to_have_text("Decision sent")
            await expect(deny).to_be_disabled()
            reads.set()
            await expect(deny).to_have_count(0)
            await expect(state).to_have_text("Idle")

            # A faster read can show the complete answer before the POST
            # returns. The late receipt must not put us back into waiting.
            receipt.clear()
            await send(pg, "last")
            await expect(pane.locator("[data-kind=agent]").last).to_have_text(
                "Echo: last"
            )
            await expect(field).to_have_value("last")
            receipt.set()
            await expect(field).to_have_value("")
            await expect(state).to_have_text("Idle")
            await expect(messages).to_have_count(3)
            assert actions == [
                "create",
                "prompt",
                "cancel",
                "prompt",
                "reply",
                "prompt",
            ]
        finally:
            reads.set()
            deliver.set()
            receipt.set()
            await pg.unroute_all(behavior="ignoreErrors")


if __name__ == "__main__":
    asyncio.run(main())
