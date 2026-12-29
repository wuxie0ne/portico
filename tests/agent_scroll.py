"""Measure browser scrolling through a long ACP answer while new chunks arrive."""

import argparse
import asyncio
import itertools
import statistics
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agent_wheel_e2e import wheel
from tests.agents_e2e import chat, choose_view, send, start
from tests.ui import browser_env, sign_in


async def task_ms(cdp):
    data = await cdp.send("Performance.getMetrics")
    return next(
        m["value"] * 1000 for m in data["metrics"] if m["name"] == "TaskDuration"
    )


async def main(follow, reader, through_end):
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
        if reader:
            # Warm one real conversation. The next turn streams in the
            # existing sandbox while earlier replies remain annotatable.
            await choose_view(pg, "plannotator")
            await send(pg, "Earlier message")
            frame = pane.frame_locator(".agentReading iframe")
            scroll = frame.locator("#readerScroll")
            latest = frame.locator("#readerLatest")
            answer = scroll.locator("[data-doc-text-root]")
            await expect(answer).to_contain_text("Echo:", timeout=15000)
        cdp = await pg.context.new_cdp_session(pg)
        await cdp.send("Performance.enable")
        await send(pg, "scroll probe")
        await expect(scroll.locator("li").last).to_have_text(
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
            """(el, [follow, duration]) => {
            const originTop = el.scrollTop;
            const live = el.querySelector(".readerLive, [data-kind=agent]");
            window.scrollProbe = {originTop, heading: el.querySelector("h2")};
            if (!follow && live.matches(".readerLive")) {
                const target = el.getBoundingClientRect().top - 6000;
                const heading = Array.from(live.querySelectorAll("h2")).find(h =>
                    h.getBoundingClientRect().top > target);
                scrollProbe.anchor = heading.textContent;
                scrollProbe.offset = heading.getBoundingClientRect().top - target;
            }
            window.scrollProbe.measure = () => new Promise(resolve => {
                const times = [];
                let updates = 0, distance = 0;
                const observer = new MutationObserver(() => updates++);
                observer.observe(live,
                    {childList: true, characterData: true, subtree: true});
                function step(t) {
                    times.push(t);
                    // Scroll the same distance even when the old renderer stalls.
                    const elapsed = Math.min(t - times[0], duration);
                    if (!follow && live.isConnected) {
                        distance = Math.round(6000 * elapsed / duration);
                        el.scrollTop = originTop - distance;
                    }
                    // Measure from the nominal stream end even when motion
                    // continues into the conversion to annotatable blocks.
                    if (elapsed >= 4000 && !scrollProbe.ready && live.matches(".readerLive")) {
                        const start = times[0] + 4000;
                        scrollProbe.ready = new Promise(done => {
                            function paint() {
                                if (live.isConnected) requestAnimationFrame(paint);
                                else requestAnimationFrame(t => done(t - start));
                            }
                            paint();
                        });
                    }
                    if (elapsed === duration) {
                        observer.disconnect();
                        return resolve([times, updates, distance]);
                    }
                    requestAnimationFrame(step);
                }
                requestAnimationFrame(step);
            });
        }""",
            [follow, 4800 if through_end else 4000],
        )
        before = await task_ms(cdp)
        (root / "scroll-stream").touch()
        times, updates, distance = await scroll.evaluate("() => scrollProbe.measure()")
        elapsed = await task_ms(cdp) - before
        gaps = [b - a for a, b in itertools.pairwise(times)]
        p95 = statistics.quantiles(gaps, n=20)[-1]
        print(
            f"{updates} DOM batches, {len(gaps)} frames, gap p95={p95:.1f} max={max(gaps):.1f} ms, "
            f"gaps >50 ms={sum(d > 50 for d in gaps)}, renderer task time={elapsed:.0f} ms"
        )
        if reader:
            async with asyncio.timeout(20):
                landing = await scroll.evaluate("() => scrollProbe.ready")
            total = await task_ms(cdp) - before
            print(f"End of 4 s stream to first annotated paint: {landing:.0f} ms")
            if through_end:
                print(
                    f"Scrolled {distance}/6000 px before conversion, "
                    f"including conversion {total:.0f} ms of renderer task time"
                )
                assert distance == 6000, "Reader interrupted the scroll"
        await expect(pane.locator(".agentMeta strong")).to_have_text(
            "Idle", timeout=10000
        )
        if reader:
            await expect(scroll.locator(".readerLive")).to_have_count(0)
        else:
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
            if reader:
                # The annotatable document has its own wrapping and spacing.
                # Check the same heading, not just a similar piece of text.
                assert await scroll.evaluate(
                    """el => {
                        const box = el.getBoundingClientRect();
                        const shown = Array.from(el.querySelectorAll("h2")).find(h =>
                            h.textContent === scrollProbe.anchor);
                        return !!shown && Math.abs(shown.getBoundingClientRect().top
                            - box.top - scrollProbe.offset) < 2;
                    }"""
                )
            else:
                assert await scroll.evaluate(
                    "el => Math.abs(el.scrollTop - (scrollProbe.originTop - 6000)) < 2"
                )
            await expect(latest).to_be_visible()
        # A disconnected reader must still be able to move and select local content.
        await pg.context.set_offline(True)
        await scroll.hover()
        await wheel(pg, scroll, -1)
        await scroll.evaluate("el => el.scrollTop = 0")
        await expect(answer.locator("h2").first).to_be_in_viewport()
        await answer.locator("h2").first.evaluate(
            "el => getSelection().selectAllChildren(el)"
        )
        assert (
            await scroll.evaluate("() => getSelection().toString()")
            == "Section 0 · 分步验证"
        )
        await scroll.evaluate("() => getSelection().removeAllRanges()")
        await latest.click()
        await expect(answer.locator("strong").last).to_have_text("Review complete")
        await expect(answer.locator("strong").last).to_be_in_viewport()
        await expect(answer.locator("h2")).to_have_count(200)
        items = answer.locator("[data-rich-list-kind]" if reader else "li")
        await expect(items).to_have_count(1740)
        await expect(items.last).to_contain_text("Incoming 39")
        assert not posts, posts


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--follow",
        action="store_true",
        help="Follow the live answer instead of scrolling up",
    )
    parser.add_argument(
        "--reader", action="store_true", help="Read a second turn in Plannotator"
    )
    parser.add_argument(
        "--through-end",
        action="store_true",
        help="Keep scrolling in Plannotator for 800 ms past the stream end",
    )
    options = parser.parse_args()
    if options.through_end and (options.follow or not options.reader):
        parser.error("--through-end requires --reader without --follow")
    asyncio.run(main(**vars(options)))
