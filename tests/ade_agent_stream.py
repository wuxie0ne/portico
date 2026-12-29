"""Count visible updates and GET bytes for a long, offline ACP response."""

import argparse
import asyncio
import itertools
import statistics
import tempfile
import time
from contextlib import asynccontextmanager
from pathlib import Path

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_config, web_ade
from tests.agents_e2e import chat, send, start
from tests.gateway import workspace
from tests.hc_fixture import isolated_hc
from tests.ui import browser_env, sign_in


@asynccontextmanager
async def three_hosts():
    # Visible panes run on Studio. Two idle execution hosts used to disable
    # long-polling globally even though they had no visible conversations.
    with tempfile.TemporaryDirectory(prefix="ade-stream-", dir="/tmp") as tmp:
        root = Path(tmp)
        async with (
            isolated_hc() as a,
            isolated_hc() as b,
            isolated_hc() as c,
            host_at(root / "a", a) as studio,
            host_at(root / "b", b) as west,
            host_at(root / "c", c) as zenith,
        ):
            config = studio_config(studio)
            config["ade_hosts"].update(
                west={"socket": str(west), "label": "West"},
                zenith={"socket": str(zenith), "label": "Zenith"},
            )
            async with workspace(root, config, probe=True) as url:
                yield root, url


async def main(split, reader, many_hosts):
    async with (
        three_hosts() if many_hosts else web_ade() as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1366, "height": 840}) as pg,
    ):
        await sign_in(pg, "en")
        await start(pg, "Probe", root)
        if split:
            await pg.click("#splitX")
            await start(pg, "Reviewer", root)
        if reader:
            for mode in await pg.locator(".agentView").all():
                await mode.locator('input[value="plannotator"]').check()
        cdp = await pg.context.new_cdp_session(pg)
        await cdp.send("Network.enable")
        await cdp.send(
            "Network.emulateNetworkConditions",
            {
                "offline": False,
                "latency": 120,
                "downloadThroughput": 250000,
                "uploadThroughput": 250000,
            },
        )
        await chat(pg).evaluate("""el => {
            performance.clearResourceTimings();
            window.ticks = [];
            window.started = performance.now();
            let length = 0;
            new MutationObserver(() => {
                const n = el.querySelector('[data-kind=agent]')?.textContent.length;
                if (n > length) {
                    length = n;
                    ticks.push(performance.now());
                }
            }).observe(el, {childList:true, characterData:true, subtree:true});
        }""")
        before = time.process_time()
        await send(pg, "stream probe")
        if split:
            await pg.locator("article:not(.focused) .agentInput").click()
            await send(pg, "stream probe")
        count = 2 if split else 1
        replies = pg.locator(".agentChat [data-kind=agent]")
        suffix = "中文🧭" * 24
        await expect(replies).to_contain_text([suffix] * count, timeout=10000)
        await expect(pg.locator(".agentChat .agentMeta strong")).to_have_text(
            ["Idle"] * count
        )
        cpu = time.process_time() - before
        assert [text[24000:] for text in await replies.all_text_contents()] == [
            suffix
        ] * count
        ticks, size, tails = await pg.evaluate("""() => {
            const reads = performance.getEntriesByType('resource')
              .filter(e => e.name.includes('/agents?'));
            const ids = reads.flatMap(e => {
              const query = new URL(e.name).searchParams;
              return ['', 'second_'].filter(prefix => query.has(prefix+'tail'))
                .map(prefix => query.get(prefix+'id'));
            });
            return [ticks, reads.reduce((sum, e) => sum + e.transferSize, 0), new Set(ids).size];
        }""")
        assert tails == count, (tails, count)
        first = ticks[0] - await pg.evaluate("started")
        intervals = [b - a for a, b in itertools.pairwise(ticks)]
        print(
            f"tail readers={tails} updates={len(ticks)} first={first:.0f} ms median gap={statistics.median(intervals):.0f} ms GET={size} bytes CPU={cpu:.3f}s"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--split", action="store_true")
    parser.add_argument("--reader", action="store_true")
    parser.add_argument("--many-hosts", action="store_true")
    args = parser.parse_args()
    asyncio.run(main(args.split, args.reader, args.many_hosts))
