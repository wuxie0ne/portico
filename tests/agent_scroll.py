"""Measure browser scrolling through a long ACP answer while new chunks arrive."""

import argparse
import asyncio
import itertools
import statistics
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agents_e2e import chat, send, start
from tests.ui import browser_env, sign_in


async def task_ms(cdp):
    data = await cdp.send("Performance.getMetrics")
    return next(
        m["value"] * 1000 for m in data["metrics"] if m["name"] == "TaskDuration"
    )


async def main(follow):
    async with (
        web_ade(probe=False) as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1366, "height": 840}) as pg,
    ):
        await sign_in(pg, "en")
        await start(pg, "Review", root)
        pane = chat(pg)
        scroll = pane.locator(".agentScroll")
        latest = pane.locator(".agentLatest")
        answer = pane.locator("[data-kind=agent]")
        cdp = await pg.context.new_cdp_session(pg)
        await cdp.send("Performance.enable")
        await send(pg, "scroll probe")
        await expect(answer.locator("li").last).to_have_text(
            "Checklist item 499", timeout=15000
        )
        posts = []

        def watch(req):
            if req.method == "POST" and urlsplit(req.url).path.endswith("/agents"):
                posts.append(req.method)

        pg.on("request", watch)
        if not follow:
            await scroll.evaluate("el => el.scrollTop = el.scrollHeight / 2")
            await expect(latest).to_be_visible()
        await scroll.evaluate(
            """(el, follow) => {
            const originTop = el.scrollTop;
            window.scrollProbe = {originTop, heading: el.querySelector("h2")};
            window.scrollProbe.measure = () => new Promise(resolve => {
                const times = [];
                let updates = 0;
                const observer = new MutationObserver(() => updates++);
                observer.observe(el.querySelector("[data-kind=agent]"),
                    {childList: true, characterData: true, subtree: true});
                function step(t) {
                    times.push(t);
                    // Scroll the same distance even when the old renderer stalls.
                    const elapsed = Math.min(t - times[0], 4000);
                    if (!follow) el.scrollTop = originTop - Math.round(1.5 * elapsed);
                    if (elapsed === 4000) {
                        observer.disconnect();
                        return resolve([times, updates]);
                    }
                    requestAnimationFrame(step);
                }
                requestAnimationFrame(step);
            });
        }""",
            follow,
        )
        before = await task_ms(cdp)
        (root / "scroll-stream").touch()
        times, updates = await pg.evaluate("scrollProbe.measure()")
        elapsed = await task_ms(cdp) - before
        gaps = [b - a for a, b in itertools.pairwise(times)]
        p95 = statistics.quantiles(gaps, n=20)[-1]
        print(
            f"{updates} DOM batches, {len(gaps)} frames, gap p95={p95:.1f} max={max(gaps):.1f} ms, "
            f"gaps >50 ms={sum(d > 50 for d in gaps)}, renderer task time={elapsed:.0f} ms"
        )
        await expect(pane.locator(".agentMeta strong")).to_have_text(
            "Idle", timeout=10000
        )
        assert await scroll.evaluate(
            'el => el.querySelector("h2") === scrollProbe.heading'
        )
        if follow:
            # Waiting for the final answer would give a misleadingly smooth trace.
            assert updates > 1, updates
            await expect(answer.locator("strong").last).to_have_text("Review complete")
            await expect(answer.locator("strong").last).to_be_in_viewport()
            await expect(latest).to_be_hidden()
        else:
            assert await scroll.evaluate(
                "el => Math.abs(el.scrollTop - (scrollProbe.originTop - 6000)) < 2"
            )
            await expect(latest).to_be_visible()
        # A disconnected reader must still be able to move and select local content.
        await pg.context.set_offline(True)
        await scroll.hover()
        current = await scroll.evaluate("el => el.scrollTop")
        await pg.mouse.wheel(0, -440)
        await pg.wait_for_function(
            "top => document.querySelector('.agentScroll').scrollTop < top - 200",
            arg=current,
            timeout=2500,
        )
        await scroll.evaluate("el => el.scrollTop = 0")
        await expect(answer.locator("h2").first).to_be_in_viewport()
        await pg.evaluate("getSelection().selectAllChildren(scrollProbe.heading)")
        assert await pg.evaluate("getSelection().toString()") == "Section 0 · 分步验证"
        await pg.evaluate("getSelection().removeAllRanges()")
        await latest.click()
        await expect(answer.locator("strong").last).to_have_text("Review complete")
        await expect(answer.locator("strong").last).to_be_in_viewport()
        await expect(answer.locator("h2")).to_have_count(200)
        await expect(answer.locator("li")).to_have_count(1740)
        await expect(answer.locator("li").last).to_contain_text("Incoming 39")
        assert not posts, posts


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--follow",
        action="store_true",
        help="Follow the live answer instead of scrolling up",
    )
    asyncio.run(main(parser.parse_args().follow))
