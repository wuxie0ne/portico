"""Scroll cached ACP content online while one ordinary host poll is paused."""

import asyncio
import re
from collections import Counter
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.agents_e2e import chat, choose_view, send, start
from tests.ui import browser_env, delayed, sign_in


async def wheel(pg, viewport, direction):
    top = await viewport.evaluate("el => el.scrollTop")
    for _ in range(5):
        await pg.mouse.wheel(0, 160 * direction)
    distance = await viewport.evaluate(
        """(el, [top, direction]) => new Promise(resolve => {
            const start = performance.now();
            function measure() {
                const delta = (el.scrollTop - top) * direction;
                if (delta >= 750 || performance.now() - start > 2000) resolve(delta);
                else requestAnimationFrame(measure);
            }
            requestAnimationFrame(measure);
        })""",
        [top, direction],
    )
    assert distance >= 750, (top, distance)


async def main():
    async with (
        web_ade(probe=False) as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1366, "height": 840}) as pg,
    ):
        events = Counter()

        def socket(ws):
            events["socket"] += 1
            ws.on("framesent", lambda _: events.update(["frame"]))

        def request(req):
            path = urlsplit(req.url).path
            if path == "/api/idle":
                events["idle"] += 1
            elif path.endswith("/agents") or path.startswith("/api/plannotator/"):
                events[req.method] += 1
            else:
                events["other"] += 1

        def check(label):
            # Idle-lock activity can post independently after a pause. A wheel
            # must neither fetch another page of text nor send an input frame.
            print(
                f"{label}: agent GET={events['GET']} POST={events['POST']} "
                f"websockets={events['socket']} frames={events['frame']} "
                f"idle={events['idle']} other={events['other']}"
            )
            assert not (events.keys() - {"idle", "other"}), events
            assert events["idle"] <= 2, events
            events.clear()

        pg.on("websocket", socket)
        pg.on("request", request)
        await sign_in(pg, "en")
        await start(pg, "Reader", root)
        await send(
            pg,
            "Read locally.\n\n"
            + "\n".join(f"- Section {i} 本地阅读" for i in range(160)),
        )
        pane = chat(pg)
        end = pane.locator("[data-kind=agent] li").last
        await expect(end).to_be_in_viewport()
        await expect(pane.locator(".agentMeta strong")).to_have_text("Idle")
        await choose_view(pg, "plannotator")
        reader = pane.frame_locator(".agentReading iframe").locator("#readerScroll")
        await expect(reader).to_contain_text("Section 159", timeout=15000)
        await choose_view(pg, "chat")
        scroll = pane.locator(".agentScroll")
        await scroll.hover()
        # Keep the browser online. Hold the reply to the regular agent poll so
        # any additional request during the gesture is independently visible.
        async with delayed(
            pg, re.compile(r"/api/ade/studio/agents\?(?:[^&]*&)*since=")
        ) as held:
            await asyncio.wait_for(held.wait(), 15)
            events.clear()
            await wheel(pg, scroll, -1)
            await wheel(pg, scroll, -1)
            await wheel(pg, scroll, 1)
            await expect(end).not_to_be_in_viewport()
            check("Chat")
            await pane.locator(".agentLatest").click()
            await expect(end).to_be_in_viewport()
            check("Latest")
            await choose_view(pg, "plannotator")
            await reader.hover()
            # We switched while following the end in Chat.
            await expect(
                reader.get_by_text("Section 159", exact=False).last
            ).to_be_in_viewport()
            await wheel(pg, reader, -1)
            await wheel(pg, reader, -1)
            await wheel(pg, reader, 1)
            check("Reader")


if __name__ == "__main__":
    asyncio.run(main())
