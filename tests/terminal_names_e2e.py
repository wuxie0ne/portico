"""Tell equal terminal names apart before selecting or ending a session."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import paired_ade
from tests.isolated import launch_terminal
from tests.ui import (
    browser_env,
    manual_refresh,
    palette,
    part,
    ready,
    session_button,
    sign_in,
)


async def check(pg, first, second, third):
    await sign_in(pg, "en")
    code = first[-6:]
    row = session_button(pg, first, "B")
    await expect(row.locator("b")).to_have_text("deploy")
    await expect(row.locator("small")).to_contain_text(code)
    await expect(session_button(pg, second, "B")).to_contain_text(second[-6:])
    await pg.click("#byWorkspace")
    await expect(pg.locator(".workspaceSession").filter(has_text=code)).to_have_count(1)
    await pg.click("#byHost")
    await palette(pg, code)
    await ready(pg, first, False)
    await expect(part(pg, "route")).to_contain_text(code)
    await row.click(button="right")
    await pg.get_by_role("menuitem", name="End terminal…").click()
    confirmation = pg.get_by_role("alertdialog")
    await expect(confirmation).to_contain_text(code)
    await confirmation.get_by_text("Cancel").click()

    await pg.click("#overviewOpen")
    await manual_refresh(pg, pg.locator("#overviewRefresh"), "/api/B/overview")
    await pg.locator('#activityGroup [data-group="priority"]').click()
    await pg.locator('#activityFilters [data-state="working"]').click()
    grid = pg.locator("#overviewGrid")
    await expect(grid.locator(".overviewMain")).to_have_count(3)
    left = grid.locator(f'[data-session="{first}"]')
    right = grid.locator(f'[data-session="{third}"]')
    await expect(left).to_contain_text("Studio")
    await expect(left).to_contain_text(code)
    await expect(right).to_contain_text("Build")
    preview = left.locator("..").locator(".overviewPreview")
    await preview.press("Enter")
    close = pg.locator(".overviewDetailHead button")
    await expect(close).to_be_focused()
    await close.press("Escape")
    await expect(preview).to_be_focused()
    await right.press("Enter")
    await ready(pg, third, False)
    await pg.click("#overviewOpen")
    await expect(right).to_be_focused()
    await expect(
        pg.locator('#activityFilters [aria-pressed="true"]')
    ).to_have_attribute("data-state", "working")
    # The same labels must remain visible without desktop hover.
    await pg.set_viewport_size({"width": 390, "height": 800})
    await expect(preview).to_have_count(0)
    await expect(left).to_contain_text("Studio", use_inner_text=True)
    await expect(left).to_contain_text(code, use_inner_text=True)
    await expect(right).to_contain_text("Build", use_inner_text=True)
    assert await grid.evaluate("grid => grid.scrollWidth === grid.clientWidth")


async def main():
    async with (
        paired_ade("B", "C") as (root, _),
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1280, "height": 800}) as pg,
    ):
        errors = []
        pg.set_default_timeout(6000)
        pg.on("pageerror", errors.append)
        ids = []
        for name in ("left", "left", "right"):
            sid = await launch_terminal(
                root / name / "host.sock",
                "deploy",
                "sh",
                "-c",
                r"printf '\033]7501;state=working:app=fixture:progress=37\007'; exec cat",
                cwd=root,
            )
            ids.append(sid)
        await check(pg, *ids)
        assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
