"""Independent Files panes over an isolated execution host."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import web_ade
from tests.isolated import launch_terminal
from tests.resources_e2e import copy_between_hosts
from tests.ui import select_session, terminal_page


async def independent(browser):
    async with web_ade({}) as (root, _):
        work = root / "work"
        work.mkdir()
        (work / "a.txt").write_text("original")
        (work / "b.txt").write_text("second")
        sid = await launch_terminal(root / "host.sock", "project", "cat", cwd=work)
        async with terminal_page(browser, width=2700) as pg:
            await select_session(pg, sid)
            panes = pg.locator("article .filesView")
            await pg.click("#filesButton")
            await expect(panes).to_have_count(1)
            first = panes.first
            await expect(first.locator("[data-file=target]")).to_have_value(str(work))
            await pg.click("#filesButton")
            await expect(panes).to_have_count(2)
            second = panes.last
            for pane in (first, second):
                await pane.get_by_role("button", name="a.txt", exact=True).click()
                await expect(pane.locator(".cm-content")).to_have_text("original")
            await first.locator("[data-file=edit]").click()
            editor = first.locator(".cm-content")
            await editor.press("Control+a")
            await pg.keyboard.insert_text("modified")
            await expect(second.locator(".cm-content")).to_have_text("modified")
            assert (work / "a.txt").read_text() == "original"
            await first.locator("[data-file=save]").click()
            await expect(second.locator(".fileTab.dirty")).to_have_count(0)
            assert (work / "a.txt").read_text() == "modified"
            await second.locator(
                "[data-file=fileBack]:visible, [data-file=hideReader]:visible"
            ).first.click()
            await second.get_by_role("button", name="b.txt", exact=True).click()
            await expect(second.locator(".cm-content")).to_have_text("second")
            await expect(first.locator(".cm-content")).to_have_text("modified")

            await expect(second.locator(".fileTab.temporary")).to_have_count(1)
            await pg.reload()
            await expect(panes).to_have_count(2)
            await expect(first.locator(".cm-content")).to_have_text("modified")
            await expect(second.locator(".cm-content")).to_have_text("second")
            await second.locator("[data-file=edit]").click()
            await pg.keyboard.insert_text("draft")
            await expect(second.locator(".fileTab.dirty")).to_have_count(1)
            close = pg.locator("article.focused [data-part=closePane]")
            pg.once("dialog", lambda dialog: dialog.dismiss())
            await close.click()
            await expect(panes).to_have_count(2)
            pg.once("dialog", lambda dialog: dialog.accept())
            await close.click()
            await expect(panes).to_have_count(1)
            assert (work / "b.txt").read_text() == "second"

            await select_session(pg, sid)
            await pg.evaluate(
                "() => { const b = document.querySelector('#filesButton'); b.click(); b.click() }"
            )
            await expect(panes).to_have_count(3)


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        await independent(browser)
        await copy_between_hosts(browser)
        await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
