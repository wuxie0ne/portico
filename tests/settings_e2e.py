"""Find the gateway controls and return to the original work from each entry."""

import asyncio

from playwright.async_api import expect

from tests.host_client import HostClient
from tests.isolated import display_workspace, launch_terminal
from tests.ui import (
    delayed,
    expect_management_page,
    expect_reachable,
    palette,
    part,
    phone_back,
    ready,
    select_session,
    session_button,
    sign_in,
)


async def manual_refresh(pg, button, endpoint):
    # Two consecutive presses while waiting must still issue a single read.
    requests = []

    def count(request):
        if request.url.endswith(endpoint):
            requests.append(request.method)

    pg.on("request", count)
    box = await button.bounding_box()
    try:
        async with delayed(pg, "**" + endpoint) as held:
            await button.press("Space")
            await asyncio.wait_for(held.wait(), 5)
            await expect(button).to_have_attribute("data-refresh", "pending")
            await pg.keyboard.press("Space")
            assert await button.bounding_box() == box
        await expect(button).to_have_attribute("data-refresh", "done")
        await expect(button).to_have_accessible_name("Refresh")
        await expect(button).to_be_focused()
        assert await button.bounding_box() == box
        assert requests == ["GET"]
    finally:
        pg.remove_listener("request", count)


async def settings(pg, lang, *, touch):
    async def activate(control):
        if touch:
            await control.tap()
        else:
            await control.press("Enter")

    await activate(pg.locator("#machineOpen"))
    await expect(pg.locator("#settingsHeading")).to_be_focused()
    gateway = pg.get_by_role(
        "region",
        name="机器与网关" if lang == "zh-CN" else "Hosts and gateway",
        exact=True,
    )
    host = gateway.locator('#machineGrid [data-host="studio"]')
    await expect(host).to_be_in_viewport(ratio=1)
    await expect_management_page(pg, "设置" if lang == "zh-CN" else "Settings")
    title = "端口转发" if lang == "zh-CN" else "Port forwarding"
    ports = gateway.get_by_role("button", name=title, exact=True)
    await expect(ports).to_have_text(title, use_inner_text=True)
    refresh = gateway.get_by_role(
        "button", name="刷新" if lang == "zh-CN" else "Refresh"
    )
    close = pg.locator("#machineClose")
    for control in (refresh, ports, close):
        await expect_reachable(control, touch=touch)

    if touch:
        await ports.tap()
    else:
        # A locator press would give even an unreachable button keyboard focus.
        for control in (close, refresh, ports):
            await pg.keyboard.press("Tab")
            await expect(control).to_be_focused()
        await pg.keyboard.press("Enter")
    await expect(pg.locator("#portAdd")).to_be_focused()
    await expect_management_page(pg, title)
    for control in ("#portRefresh", "#portAdd", "#portsClose"):
        await expect_reachable(pg.locator(control), touch=touch)
    if not touch:
        await pg.keyboard.press("Tab")
        await expect(pg.locator("#portsClose")).to_be_focused()
        await expect(pg.locator("#portAdd")).to_be_enabled()
        await manual_refresh(pg, pg.locator("#portRefresh"), "/api/ports")
    await activate(pg.locator("#portsClose"))
    await expect(ports).to_be_focused()
    await expect_reachable(ports, touch=touch)

    if touch:
        # Motion and desktop fitting are hidden on a phone.
        await expect(pg.locator("#smoothScroll")).to_be_hidden()
        field = pg.get_by_role(
            "combobox", name="主机往返" if lang == "zh-CN" else "Host round trip"
        )
        await field.scroll_into_view_if_needed()
        await expect_reachable(field, touch=True)
    else:
        await expect(pg.locator("#machineGrid")).not_to_have_attribute(
            "aria-busy", "true"
        )
        await manual_refresh(pg, refresh, "/api/machines")
        smooth = pg.get_by_role("switch", name="Smooth scrolling")
        await smooth.scroll_into_view_if_needed()
        await expect_reachable(smooth)
        box = await smooth.bounding_box()
        for checked in (False, True):
            await smooth.press("Space")
            await expect(smooth).to_be_focused()
            await expect(smooth).to_be_checked(checked=checked)
            assert await smooth.bounding_box() == box
    await activate(close)


async def desktop(pg, sid, socket):
    await select_session(pg, sid)
    terminal = pg.locator("article.focused .terminalInput")
    # The initial registry can be shown immediately. A late refresh must
    # neither leave the host list blank nor take focus back from the user.
    async with delayed(pg, "**/api/machines") as held:
        await pg.locator("#machineOpen").press("Enter")
        await asyncio.wait_for(held.wait(), 5)
        await expect(pg.locator('#machineGrid [data-host="studio"]')).to_be_visible(
            timeout=1500
        )
        await pg.locator("#portsOpen").focus()
    await expect(pg.locator("#machineGrid")).not_to_have_attribute("aria-busy", "true")
    await expect(pg.locator("#portsOpen")).to_be_focused()
    await pg.locator("#machineClose").press("Enter")
    await expect(terminal).to_be_focused()
    await settings(pg, "en", touch=False)
    await ready(pg, sid, False)
    await expect(terminal).to_be_focused()
    await palette(pg, ">ports")
    await pg.locator("#portsClose").press("Enter")
    await expect(terminal).to_be_focused()
    await ready(pg, sid, False)

    await pg.locator("#overviewOpen").press("Enter")
    grouping = pg.locator('#activityGroup [data-group="priority"]')
    blocked = pg.locator('#activityFilters [data-state="blocked"]')
    await grouping.press("Enter")
    await blocked.press("Enter")
    await pg.keyboard.press("Control+Shift+Period")
    await pg.locator("#quickQuery").fill(">ports")
    await pg.keyboard.press("Enter")
    await pg.locator("#portsClose").press("Enter")
    await expect(blocked).to_be_focused()
    await settings(pg, "en", touch=False)
    await expect(pg.locator("#overview")).to_be_visible()
    for control in (blocked, grouping):
        await expect(control).to_have_attribute("aria-pressed", "true")
        await expect_reachable(control)

    # Another client ends the item that opened Ports. Return to the surviving filter.
    all_items = pg.locator('#activityFilters [data-state="all"]')
    await all_items.click()
    temp = await launch_terminal(socket, "temporary", "cat", cwd=socket.parent)
    row = pg.locator(f'#overviewGrid button[data-session="{temp}"]')
    await row.focus()
    await palette(pg, ">ports")
    await expect(session_button(pg, temp)).to_have_count(1)
    await HostClient(socket).request(
        "terminals",
        {
            "action": "destroy",
            "id": temp.removeprefix("term:"),
            "expected": "temporary",
            "confirm": "temporary",
        },
    )
    await expect(session_button(pg, temp)).to_have_count(0)
    await pg.locator("#portsClose").click()
    await expect(row).to_have_count(0)
    await expect(all_items).to_be_focused()

    # The keyboard shortcut belongs to text fields, so use Quick switch directly.
    await pg.locator("#tasksOpen").click()
    search = pg.locator("#taskSearch")
    await search.fill("release notes")
    await search.evaluate("el => el.setSelectionRange(0, 7)")
    await palette(pg, ">ports")
    await pg.locator("#portsClose").click()
    await expect(search).to_be_focused()
    await expect(search).to_have_value("release notes")
    assert await search.evaluate("el => [el.selectionStart, el.selectionEnd]") == [0, 7]


async def phone(pg, sid, lang):
    await settings(pg, lang, touch=True)
    await expect(pg.locator("#sessionSidebar")).to_be_visible()
    await session_button(pg, sid).tap()
    await ready(pg, sid, True)
    await part(pg, "paneMenu").tap()
    label = "命令面板" if lang == "zh-CN" else "Command palette"
    await pg.get_by_role("menuitem", name=label, exact=True).tap()
    await pg.locator("#quickQuery").fill(">ports")
    await pg.locator("#quick [aria-selected=true]").tap()
    await pg.locator("#portsClose").tap()
    await expect(phone_back(pg)).to_be_visible()
    await ready(pg, sid, True)
    await expect(pg.locator("article.focused .terminalInput")).not_to_be_focused()

    # Large touch devices expose desktop shortcuts but still need touch targets.
    await pg.set_viewport_size({"width": 1024, "height": 800})
    await pg.locator("#machineOpen").tap()
    await pg.locator("#shortcutHelp summary").tap()
    for control in (
        pg.locator("#shortcutReset"),
        pg.locator("#shortcutBindings [data-shortcut]").first,
    ):
        await control.evaluate("el => el.scrollIntoView({block: 'center'})")
        await expect_reachable(control, touch=True)


async def main():
    for width, lang in ((1260, "en"), (320, "en"), (360, "zh-CN")):
        touch = width < 400
        errors = []
        async with (
            display_workspace() as (browser, _, socket),
            await browser.new_page(
                viewport={"width": width, "height": 700},
                has_touch=touch,
                is_mobile=touch,
            ) as pg,
        ):
            pg.on("pageerror", errors.append)
            pg.set_default_timeout(7500)
            sid = await launch_terminal(socket, "release", "cat", cwd=socket.parent)
            await sign_in(pg, lang)
            if touch:
                await phone(pg, sid, lang)
            else:
                await desktop(pg, sid, socket)
            assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
