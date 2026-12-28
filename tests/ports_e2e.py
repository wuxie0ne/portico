"""Create a TCP forward on desktop and stop a live stream from a phone."""

import asyncio
import socket

from playwright.async_api import expect

from tests.ade_fixture import tcp_echo
from tests.isolated import display_workspace
from tests.ui import palette, sign_in


async def create(pg, target):
    await sign_in(pg, "en")
    await palette(pg, ">ports")
    add = pg.locator("#portAdd")
    await expect(add).to_be_focused()
    await expect(add).to_have_attribute("aria-disabled", "false")
    form = pg.locator("#portsBody form.portEditor")
    await add.press("Enter")
    source = form.locator("[name=port]")
    await expect(source).to_be_focused()
    address = form.locator("[name=address]")
    await expect(address).to_have_value("127.0.0.1")
    # Inspect the exposure warning without ever opening a public listener.
    await address.fill("0.0.0.0")
    await expect(pg.locator("#portsBody .portWarning")).to_be_visible()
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
        await expect(switch).to_be_focused()
    await pg.keyboard.press("Space")
    await expect(switch).to_have_attribute("aria-checked", "true")
    await expect(pg.locator("#portsBody [data-action=edit]")).not_to_be_enabled()
    await pg.locator("#portsClose").click()
    await expect(pg.locator("#panes")).to_be_visible()
    return port


async def stop(pg, port, reader):
    await sign_in(pg, "zh-CN")
    await pg.locator("#machineOpen").tap()
    await pg.locator("#portsOpen").tap()
    row = pg.locator("#portsBody .portRow")
    await expect(row).to_contain_text(str(port))
    switch = row.get_by_role("switch")
    await expect(switch).to_have_attribute("aria-checked", "true")
    assert await row.evaluate("el => el.scrollWidth <= el.clientWidth")
    box = await switch.bounding_box()
    assert box["width"] >= 40 and box["height"] >= 40
    await switch.tap()
    await expect(switch).to_have_attribute("aria-checked", "false")
    async with asyncio.timeout(5):
        assert await reader.read(1) == b""
    await row.locator("[data-action=edit]").tap()
    form = pg.locator("form.portEditor")
    await expect(form).to_be_visible()
    assert await form.evaluate("el => el.scrollWidth <= el.clientWidth")
    ipv6 = "2001:db8:abcd:9012:fdea:1234:5678:90ab"
    await form.locator("[name=address]").fill(ipv6)
    await form.locator("[type=submit]").tap()
    await expect(row).to_contain_text(f"[{ipv6}]:{port}")
    # A long IPv6 address must leave room for a readable host and port.
    assert await row.locator(".portRoute bdi").evaluate("el => el.clientWidth >= 100")
    await row.locator("[data-action=delete]").tap()
    await expect(pg.locator("dialog[open]")).to_have_count(0)
    await row.locator("[data-action=confirm]").tap()
    await expect(row).to_have_count(0)
    await pg.locator("#portsClose").tap()
    await expect(pg.locator("#portsOpen")).to_be_focused()


async def main():
    errors = []
    async with (
        display_workspace() as (browser, _, _),
        await asyncio.start_server(tcp_echo, "127.0.0.1", 0) as service,
        await browser.new_page() as desktop,
        await browser.new_page(
            has_touch=True, is_mobile=True, viewport={"width": 360, "height": 740}
        ) as phone,
    ):
        for page in (desktop, phone):
            page.on("pageerror", errors.append)
            page.set_default_timeout(7500)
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
        assert not errors, errors


if __name__ == "__main__":
    asyncio.run(main())
