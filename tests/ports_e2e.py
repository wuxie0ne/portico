"""Create a TCP forward on desktop and stop a live stream from a phone."""

import asyncio
import re
import socket

from playwright.async_api import expect

from tests.ade_fixture import tcp_echo
from tests.isolated import display_workspace, launch_terminal
from tests.ui import expect_management_page, expect_reachable, sign_in


async def stable_toggle(pg, switch, status, touch=False):
    release = asyncio.Event()
    posts = []

    async def hold(route):
        if route.request.method == "POST":
            posts.append(route.request)
            await release.wait()
        await route.continue_()

    await pg.route("**/api/ports", hold)
    original = await switch.element_handle()
    box = await switch.bounding_box()
    try:
        if touch:
            await switch.tap()
        else:
            await pg.keyboard.press("Space")
        await expect(pg.locator(".portStatus")).to_have_text(status)
        assert await switch.bounding_box() == box
        if not touch:
            await expect(switch).to_be_focused()
            await pg.keyboard.press("Space")
    finally:
        release.set()
    await expect(pg.locator(".portStatus")).not_to_have_text(status)
    assert await original.evaluate("el => el.isConnected")
    assert await switch.bounding_box() == box
    if not touch:
        await expect(switch).to_be_focused()
    assert len(posts) == 1
    await pg.unroute("**/api/ports", hold)


async def create(pg, target):
    await sign_in(pg, "en")
    await pg.locator("#quickOpen:visible, #quickBar:visible").click()
    for query in (">po", ">port", ">端", ">映射", ">tcp", ">ports"):
        await pg.fill("#quickQuery", query)
        await expect(pg.locator("#quick [aria-selected=true] b")).to_have_text(
            "Port forwarding"
        )
    await pg.keyboard.press("Enter")
    add = pg.locator("#portAdd")
    await expect_reachable(add)
    await expect(add).to_have_accessible_name("Add forward")
    await expect(add.locator("span")).to_be_visible()
    await expect(add).to_be_focused()
    await expect(add).to_have_attribute("aria-disabled", "false")
    form = pg.locator("#portsBody form.portEditor")
    await add.press("Enter")
    source = form.locator("[name=port]")
    await expect(source).to_be_focused()
    await expect_management_page(pg, "Port forwarding")
    address = form.locator("[name=address]")
    await expect(address).to_have_value("127.0.0.1")
    # Inspect the exposure warning without ever opening a public listener.
    await address.fill("0.0.0.0")
    await expect(pg.locator("#portsBody .portWarning")).to_be_visible()
    await expect(address).to_have_accessible_description(
        re.compile("All IPv4 interfaces")
    )
    await address.press("Escape")
    await expect(form).to_have_count(0)
    await expect(add).to_be_focused()
    await add.press("Enter")
    await expect(address).to_have_value("127.0.0.1")
    with socket.socket() as reserved:
        reserved.bind(("127.0.0.1", 0))
        port = reserved.getsockname()[1]
        await source.fill(str(port))
        await source.press("Tab")
        host = form.locator("[name=host]")
        await expect(host).to_be_focused()
        await host.select_option("studio")
        await host.press("Tab")
        destination = form.locator("[name=targetPort]")
        await expect(destination).to_be_focused()
        await destination.fill(str(target))
        await destination.press("Enter")
        switch = pg.locator("#portsBody [role=switch]")
        await expect(switch).to_have_attribute("aria-checked", "false")
        await expect(switch).to_have_accessible_name(
            re.compile(
                rf"Gateway listener 127\.0\.0\.1:{port} → Target host & port .*:{target}"
            )
        )
        await expect(switch).to_be_focused()
    await stable_toggle(pg, switch, "Enabling…")
    await expect(switch).to_have_attribute("aria-checked", "true")
    await expect(pg.locator("#portsBody [data-action=edit]")).not_to_be_enabled()
    await pg.locator("#portsClose").click()
    await expect(pg.locator("#panes")).to_be_visible()
    return port


async def stop(pg, port, reader):
    await sign_in(pg, "zh-CN")
    await pg.locator("#machineOpen").tap()
    await pg.locator("#portsOpen").tap()
    await expect_reachable(pg.locator("#portAdd"), touch=True)
    await expect(pg.locator("#portAdd")).to_have_accessible_name("添加转发")
    row = pg.locator("#portsBody .portRow")
    await expect(row).to_contain_text(str(port))
    switch = row.get_by_role("switch")
    await expect(switch).to_have_attribute("aria-checked", "true")
    assert await row.evaluate("el => el.scrollWidth <= el.clientWidth")
    await expect_reachable(switch, touch=True)
    await expect_management_page(pg, "端口转发")
    await stable_toggle(pg, switch, "正在停用…", touch=True)
    await expect(switch).to_have_attribute("aria-checked", "false")
    async with asyncio.timeout(5):
        assert await reader.read(1) == b""
    await row.locator("[data-action=edit]").tap()
    form = pg.locator("form.portEditor")
    await expect(form).to_be_visible()
    assert await form.evaluate("el => el.scrollWidth <= el.clientWidth")
    ipv6 = "2001:db8:abcd:9012:fdea:1234:5678:90ab"
    await form.locator("[name=address]").fill(ipv6)
    await pg.locator("#portsClose").tap()
    await pg.locator("#portsOpen").tap()
    await expect(form.locator("[name=address]")).to_have_value(ipv6)
    await expect(form.locator("[name=address]")).not_to_be_focused()
    await form.locator("[type=submit]").tap()
    await expect(row).to_contain_text(f"[{ipv6}]:{port}")
    await expect(row.locator(".portWarning")).to_be_visible()
    await expect(switch).to_have_accessible_description(
        re.compile("已停用.*无需登录 Portico")
    )
    await expect(switch).to_have_attribute("aria-checked", "false")
    # A long IPv6 address must leave room for a readable host and port.
    assert await row.locator(".portRoute bdi").evaluate("el => el.clientWidth >= 100")
    await row.locator("[data-action=delete]").tap()
    await expect(pg.locator("dialog[open]")).to_have_count(0)
    await row.locator("[data-action=confirm]").tap()
    await expect(row).to_have_count(0)
    await pg.locator("#portsClose").tap()
    await expect(pg.locator("#portsOpen")).to_be_focused()


async def draft_return(pg):
    # A new registration can have the same human label. Never rebind a
    # partially filled edit to a different revision, even when IDs look alike.
    posts = []
    revision = "first"

    async def snapshot(route):
        if route.request.method == "POST":
            posts.append(route.request.post_data_json)
        await route.fulfill(
            json={"revision": revision, "forwards": [], "addresses": []}
        )

    await pg.route("**/api/ports", snapshot)
    await pg.locator("#machineOpen").click()
    await pg.locator("#portsOpen").click()
    await pg.locator("#portAdd").click()
    form = pg.locator("form.portEditor")
    await form.locator("[name=port]").fill("09001")
    await form.locator("[name=host]").select_option("studio")
    await form.locator("[name=targetPort]").fill("3001")
    await pg.locator("#machineOpen").click()
    await pg.locator("#language").select_option("zh-CN")
    await pg.locator("#portsOpen").click()
    await expect(form.get_by_label("网关端口")).to_have_value("09001")
    await expect(form.get_by_label("目标主机")).to_have_value("studio")
    await expect(form.get_by_label("目标端口")).to_have_value("3001")
    await pg.locator("#portsClose").click()
    revision = "second"
    await pg.locator("#portsOpen").click()
    await expect(pg.locator("#portNotice")).to_contain_text("转发配置已变化")
    await expect(pg.locator("#portNotice")).to_contain_text(
        "127.0.0.1:09001 → studio:3001"
    )
    await expect(form).to_have_count(0)
    await pg.locator("#portAdd").click()
    await expect(form.get_by_label("网关端口")).to_have_value("")
    await expect(form.get_by_label("目标主机")).to_have_value("")
    await form.get_by_label("网关端口").fill("9002")
    await form.get_by_label("网关端口").press("Escape")
    await pg.locator("#portsClose").click()
    await pg.locator("#portsOpen").click()
    await expect(pg.locator(".portEmpty")).to_be_visible()
    assert not posts


async def lost_response(pg):
    # Simulate a committed write whose response never arrives. No real listeners.
    rows = [
        {
            "id": str(i),
            "address": "127.0.0.1",
            "port": 9000 + i,
            "host": "studio",
            "targetPort": 3001,
            "enabled": False,
            "status": "off",
        }
        for i in range(20)
    ]
    posts = []
    release = asyncio.Event()
    fail_next_read = True

    async def respond(route):
        nonlocal fail_next_read
        if route.request.method == "POST":
            posts.append(route.request.post_data_json)
            await release.wait()
            rows[10].update(enabled=True, status="listening")
            await route.abort()
        elif posts and fail_next_read:
            fail_next_read = False
            await route.abort()
        else:
            await route.fulfill(
                json={"revision": str(len(posts)), "forwards": rows, "addresses": []}
            )

    await pg.route("**/api/ports", respond)
    await pg.locator("#portsOpen").tap()
    body = pg.locator("#portsBody")
    switches = body.get_by_role("switch")
    await expect(switches).to_have_count(20)
    switch = switches.nth(10)
    await switch.evaluate("el => el.scrollIntoView({block:'center'})")
    before = await body.evaluate("el => el.scrollTop")
    assert before > 0
    box = await switch.bounding_box()
    try:
        await switch.tap()
        await expect(body.locator(".portStatus").nth(10)).to_have_text("正在启用…")
        assert await switch.bounding_box() == box
        await switches.nth(11).focus()
    finally:
        release.set()
    notice = pg.locator("#portNotice")
    await expect(notice).to_contain_text("未能读取")
    await expect(notice).to_contain_text("未确认")
    # The next poll can recover the latest list. Only a deliberate refresh
    # should dismiss the receipt for the interrupted write.
    await expect(switch).to_have_attribute("aria-checked", "true", timeout=10000)
    await expect(notice).not_to_contain_text("未能读取")
    await expect(notice).to_contain_text("未确认")
    await expect(switches.nth(11)).to_be_focused()
    assert await body.evaluate("el => el.scrollTop") == before
    assert await switch.bounding_box() == box
    assert [post["action"] for post in posts] == ["enable"]
    await pg.locator("#portRefresh").tap()
    await expect(notice).to_be_empty()


async def main():
    errors = []
    async with (
        display_workspace() as (browser, _, path),
        await asyncio.start_server(tcp_echo, "127.0.0.1", 0) as service,
        await browser.new_page() as desktop,
        await browser.new_page(
            has_touch=True, is_mobile=True, viewport={"width": 360, "height": 740}
        ) as phone,
    ):
        for page in (desktop, phone):
            page.on("pageerror", errors.append)
            page.set_default_timeout(7500)
        await launch_terminal(path, "portico-dev", "cat", cwd=path.parent)
        port = await create(desktop, service.sockets[0].getsockname()[1])
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        try:
            payload = b"\x00tcp\xff"
            writer.write(payload)
            async with asyncio.timeout(5):
                assert await reader.readexactly(len(payload)) == payload
            await stop(phone, port, reader)
        finally:
            writer.close()
            await writer.wait_closed()
        await lost_response(phone)
        await draft_return(desktop)
        assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
