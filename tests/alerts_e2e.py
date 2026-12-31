"""Session alerts in a live split on a disposable execution host."""

import asyncio

from playwright.async_api import expect

from tests.isolated import launch_terminal, run_scenarios
from tests.ui import select_session, sign_in, until


async def run(case, browser, root, path):
    sessions = []
    for n in range(4):
        name = f"worker-{n}"
        folder = root / name
        folder.mkdir()
        sessions.append(
            await launch_terminal(
                path,
                name,
                "sh",
                "-c",
                r"""
          for state in working "$1" working done; do
            printf '\033]7501;state=%s:app=fixture:id=task\007' "$state"
            while [ ! -e next ]; do sleep .05; done
            rm next
          done
          cat
        """,
                "worker",
                ["done", "blocked", "error", "done"][n],
                cwd=folder,
            )
        )

    def advance(n):
        (root / f"worker-{n}" / "next").touch()

    async def check_sidebar(pg, selector):
        # Each sidebar entry is one leaf, even when it belongs to a split tab.
        style = """el => {
            const dot = getComputedStyle(el, "::before");
            return [dot.backgroundColor, dot.animationName];
        }"""
        for n in range(4):
            row = pg.locator(selector).filter(
                has=pg.locator(".sessionHeading b", has_text=f"worker-{n}")
            )
            row = row.locator("button").first
            await expect(row).to_be_visible()
            leaf = pg.locator("#terminalTabs .signalSlot").nth(n)
            state = await leaf.get_attribute("data-signal")
            await expect(row).to_have_attribute("data-signal", state)
            if state:
                assert await row.evaluate(style) == await leaf.evaluate(style)

    errors = []
    async with await browser.new_context(
        viewport={"width": 1640, "height": 840}
    ) as context:
        pg = await context.new_page()
        pg.on("pageerror", errors.append)
        await sign_in(pg, "en")
        probe = """() => {
            window.tones = [];
            const start = OscillatorNode.prototype.start;
            OscillatorNode.prototype.start = function(t) {
                tones.push(Math.round(this.frequency.value));
                return start.call(this,t);
            };
        }"""
        await pg.evaluate(probe)
        await select_session(pg, sessions[0])
        await pg.click("#splitX")
        await select_session(pg, sessions[1])
        await pg.click("#splitY")
        await select_session(pg, sessions[2])
        await select_session(pg, sessions[3])
        await pg.click("#machineOpen")
        await expect(pg.locator("#alert-sound")).not_to_be_checked()
        await pg.check("#alert-sound")
        await pg.click("#listen-done")
        await until(pg, "tones.length>0")
        await pg.evaluate("tones.length=0")
        await pg.click("#machineClose")
        strip = pg.locator("#terminalTabs")
        dots = strip.locator(".signalSlot")
        await expect(dots).to_have_count(4)
        before = await strip.locator("[role=tab]").evaluate_all(
            "els=>els.map(e=>e.offsetWidth)"
        )
        # One profile can have two live pages, each with audio unlocked.
        other = await context.new_page()
        other.on("pageerror", errors.append)
        await other.goto(pg.url)
        await other.evaluate(probe)
        await other.click("#machineOpen", timeout=7000)
        await other.click("#listen-error")
        await until(other, "tones.length>0")
        await other.evaluate("tones.length=0")
        await other.click("#machineClose")
        await expect(other.locator("#terminalTabs .signalSlot")).to_have_count(4)
        await pg.bring_to_front()
        for n in range(4):
            advance(n)
        await expect(strip.locator(".pulsing")).to_have_count(4)
        await expect(pg.locator(".focused .paneGlyph")).to_have_attribute(
            "data-signal", "done"
        )
        await expect(other.locator("#terminalTabs .pulsing")).to_have_count(4)
        # Observe both complete merge windows, including the hidden page.
        await asyncio.sleep(1.6)
        assert await pg.evaluate("tones") + await other.evaluate("tones") == [
            528,
            1056,
            704,
            1408,
        ]
        await other.close()
        await check_sidebar(pg, "#hosts .paneRow")
        for n in (1, 2):
            entry = pg.locator(".attentionRow").filter(has_text=f"worker-{n}")
            await expect(entry).to_have_attribute(
                "data-signal", await dots.nth(n).get_attribute("data-signal")
            )
        await pg.click("#byWorkspace")
        await check_sidebar(pg, ".workspaceSession")
        assert (
            await strip.locator("[role=tab]").evaluate_all(
                "els=>els.map(e=>e.offsetWidth)"
            )
            == before
        )
        await (
            pg.locator(".workspaceSession")
            .filter(has_text="worker-3")
            .locator("button")
            .first.click()
        )
        await expect(dots.last).to_have_attribute("data-signal", "")
        await strip.locator("[role=tab]").first.click()
        await expect(strip.locator(".pulsing")).to_have_count(2)
        await expect(strip.locator('[data-signal="error"]')).to_have_count(1)
        await check_sidebar(pg, ".workspaceSession")
        await pg.click("#byHost")
        await check_sidebar(pg, "#hosts .paneRow")
        await pg.click("#machineOpen")
        await pg.locator("#alertSettings").scroll_into_view_if_needed()
        await pg.uncheck("#alert-visual")
        await pg.click("#machineClose")
        await expect(strip.locator(".pulsing")).to_have_count(0)
        await check_sidebar(pg, "#hosts .paneRow")
        await pg.reload()
        await expect(strip.locator(".signalSlot")).to_have_count(4)
        await expect(strip.locator(".pulsing")).to_have_count(0)

        await pg.click("#machineOpen")
        await expect(pg.locator("#alert-sound")).to_be_checked()
        await pg.check("#alert-visual")
        await pg.click("#machineClose")
        await expect(strip.locator(".pulsing")).to_have_count(0)
        await expect(strip.locator('[data-signal="blocked"]')).to_have_count(1)
        await expect(strip.locator('[data-signal="error"]')).to_have_count(1)
        await expect(strip.locator('[data-signal="done"]')).to_have_count(0)
        await pg.emulate_media(reduced_motion="reduce")
        advance(2)
        await expect(dots.nth(2)).to_have_attribute("data-signal", "working")
        await check_sidebar(pg, "#hosts .paneRow")
        advance(2)
        await expect(dots.nth(2)).to_have_attribute("data-signal", "done")
        assert (
            await dots.nth(2).evaluate(
                'e=>getComputedStyle(e,"::before").animationName'
            )
            == "none"
        )
        await pg.locator("article.focused .paneHost").click()
        await expect(dots.nth(2)).to_have_attribute("data-signal", "")
        await expect(strip.locator('[data-signal="blocked"]')).to_have_count(1)

    assert not errors, errors


if __name__ == "__main__":
    asyncio.run(run_scenarios(["alerts"], run))
