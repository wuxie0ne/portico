"""Tell equal terminal names apart before selecting or ending a session."""

import asyncio
import re
import shutil

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import paired_ade
from tests.host_client import HostClient
from tests.isolated import launch_terminal
from tests.ui import (
    browser_env,
    expect_suffix,
    manual_refresh,
    palette,
    part,
    ready,
    select_session,
    session_button,
    sign_in,
    until,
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


async def long_titles(pg, root):
    await pg.set_viewport_size({"width": 1280, "height": 800})
    socket = root / "left" / "host.sock"
    labels = ["dev", "review", "review", "Collaboration · 标注支持 424"]
    folders = ["local", "candidate-branch-01/src", "candidate-branch-02/src", "chat"]
    ids = []
    for title, folder in zip(labels, folders, strict=True):
        path = root / folder
        path.mkdir(parents=True)
        ids.append(await launch_terminal(socket, title, "cat", cwd=path))
    await pg.reload()
    for sid in ids:
        await select_session(pg, sid, host="B")

    manual = session_button(pg, ids[0], "B")
    await expect(manual.locator("b")).to_have_text("dev")
    await expect(manual.locator("small")).to_have_text("local · cat")
    strip = pg.locator("#terminalTabs")
    current = strip.locator(".selected")
    button = current.get_by_role("tab")
    await expect_suffix(button.locator("bdi"), "424")
    for sid, folder in zip(ids[1:3], folders[1:3], strict=True):
        info = strip.locator("small").filter(has_text=folder)
        await expect_suffix(info, folder[-6:])
        session = session_button(pg, sid, "B")
        await expect_suffix(session.locator("small"), folder[-6:])
        await expect(session).to_have_accessible_name(re.compile(re.escape(folder)))

    async def rename(before, after):
        await HostClient(socket).request(
            "terminals",
            {
                "action": "rename",
                "id": ids[0].removeprefix("term:"),
                "expected": before,
                "label": after,
            },
        )
        await expect(strip.locator("bdi").filter(has_text=after)).to_have_count(1)

    # A wider earlier tab can push the selected tab off the right edge.
    await rename("dev", "production-deployment-01")
    await expect(current).to_be_in_viewport(ratio=0.99)
    await button.press("F2")
    field = current.locator(".rowRename input")
    await expect(field).to_have_value(labels[-1])
    title = "Portico · 设计稿，review — 👩🏽‍💻-21"
    await field.fill(title)
    await field.press("Enter")
    await expect(button).to_have_text(title)
    await expect_suffix(button.locator("bdi"), "👩🏽‍💻-21")
    await button.press("ArrowDown")
    await expect(pg.locator("#tabPreview strong")).to_have_text(title)
    await pg.keyboard.press("Escape")

    # Earlier tabs remain browsable while the host updates labels.
    await strip.hover()
    await pg.mouse.wheel(0, -2000)
    await until(pg, 'document.querySelector("#terminalTabs").scrollLeft === 0')
    await rename("production-deployment-01", "dev")
    assert await strip.evaluate("el => el.scrollLeft") == 0
    await expect(current).not_to_be_in_viewport()

    # A keyboard preview can belong to a tab other than the selected one.
    last = strip.get_by_role("tab").last
    await last.press("End")
    await pg.keyboard.press("ArrowLeft")
    await pg.keyboard.press("Control+ArrowRight")
    await pg.keyboard.press("ArrowDown")
    preview = pg.locator("#tabPreview button").first
    await expect(preview).to_be_focused()
    await rename("dev", "production-deployment-02")
    await expect(last).to_be_in_viewport(ratio=0.99)
    await expect(last).to_have_attribute("aria-selected", "false")
    await expect(preview).to_be_focused()


async def foreground(pg, root):
    project = root / "demo"
    project.mkdir()
    # Stand-ins exercise real foreground process changes without a model account.
    for program in ("codex", "vi", "pi"):
        shutil.copy("/bin/cat", project / program)
    socket = root / "left" / "host.sock"
    sid = await launch_terminal(socket, "Terminal 7", "sh", cwd=project)
    peer = await launch_terminal(socket, "终端 8", "sh", cwd=project)
    await pg.reload()
    await select_session(pg, sid, host="B")
    tab = pg.locator("#terminalTabs .selected [role=tab]")
    row = session_button(pg, sid, "B")
    await expect(tab.locator("bdi")).to_have_text("demo")
    await expect(row.locator("b")).to_have_text("demo")
    await expect(row).not_to_contain_text("Terminal 7")
    await expect(row.locator("small")).to_be_empty()
    await expect(part(pg, "route")).not_to_contain_text("Terminal 7")
    for program, glyph in (("codex", "codex"), ("vi", "vim"), ("pi", "pi")):
        await pg.keyboard.type("./" + program)
        await pg.keyboard.press("Enter")
        await expect(tab).to_contain_text(program, timeout=15000)
        for button in (tab, row):
            await expect(button.locator(f'[data-program="{glyph}"]')).to_be_visible()
        await pg.keyboard.press("Control+d")
        await expect(tab).to_have_text("demo", timeout=15000)
        await expect(row.locator(".tile:not([data-program])")).to_be_visible()
    await tab.press("F2")
    field = pg.locator("#terminalTabs .rowRename input")
    await expect(field).to_have_value("Terminal 7")
    await field.press("Escape")
    await select_session(pg, peer, host="B")
    await expect(tab).to_have_text("demo · #8")
    await expect(pg.locator("#terminalTabs")).to_contain_text("demo · #7")
    other = session_button(pg, peer, "B")
    await other.click(button="right")
    await pg.get_by_role("menuitem", name="Move to top").click()
    await expect(other.locator(".sessionNumber")).to_have_text("#1")
    await expect(tab).to_have_text("demo · #1")
    await expect(row.locator(".sessionNumber")).to_have_text("#8")
    await pg.fill("#search", "Terminal 7")
    await expect(other).to_be_hidden()
    await expect(row.locator(".sessionNumber")).to_have_text("#8")
    await pg.fill("#search", "")
    await other.click()
    await pg.keyboard.type("./codex")
    await pg.keyboard.press("Enter")
    await expect(tab).to_have_text("demo · codex", timeout=15000)
    await pg.keyboard.press("Control+Shift+Period")
    query = pg.locator("#quickQuery")
    option = pg.locator("#quickResults [role=option]").filter(has_text="demo · codex")
    await expect(option.locator(".hostBadge")).to_have_attribute(
        "data-program", "codex"
    )
    await query.fill("@codex")
    await expect(option).to_have_attribute("aria-selected", "true")
    # Restyle a running program without a new foreground event.
    await pg.evaluate("""async () => {
        const {revision} = await machineRequest();
        await machineRequest({action:"appearance", id:"B", color:"rose", icon:"bolt", revision});
        await syncFleet(true);
    }""")
    await expect(row.locator(".tile")).to_have_attribute("data-badge", "rose-bolt")
    for button in (other, tab, option):
        await expect(button.locator("[data-program]")).to_have_attribute(
            "data-badge", "rose-codex"
        )
    await expect(
        pg.locator('#hosts [data-host="C"] .tile').first
    ).not_to_have_attribute("data-badge", re.compile("rose-.*"))
    await expect(query).to_be_focused()
    await expect(option).to_have_attribute("aria-selected", "true")
    await query.press("Escape")
    await pg.click("#byWorkspace")
    entry = pg.locator(".workspaceSession").filter(has_text="demo · codex")
    await expect(entry).not_to_contain_text("终端 8")
    mark = entry.locator('[data-program="codex"]')
    await expect(mark).to_be_visible()
    await expect(mark).to_have_attribute("data-badge", "rose-codex")
    bounds = await mark.bounding_box()
    assert (
        bounds["x"] + bounds["width"] < (await entry.locator("b").bounding_box())["x"]
    )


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
        await long_titles(pg, root)
        await foreground(pg, root)
        assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
