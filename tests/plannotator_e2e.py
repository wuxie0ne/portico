"""Open an independent Inbox through a disposable gateway, without an agent."""

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_config
from tests.gateway import workspace
from tests.hc_fixture import isolated_hc
from tests.host_client import HostClient
from tests.terminal_journey_e2e import launch, received
from tests.ui import browser_env, palette, phone_back, select_session, sign_in


async def exercise(browser, url, root):
    pg = await browser.new_page(viewport={"width": 1360, "height": 850})
    pg.set_default_timeout(5000)
    errors, requests = [], []
    pg.on("pageerror", errors.append)

    async def inbox(route):
        requests.append(await route.request.all_headers())
        await route.fulfill(
            content_type="text/html",
            headers={"Content-Security-Policy": f"frame-ancestors {url}"},
            body='<textarea aria-label="Draft"></textarea>',
        )

    await pg.context.route("https://inbox.test/**", inbox)
    keys = root / "pty"
    sid = await launch(HostClient(root / "host.sock"), keys)
    (keys / "go").touch()
    await sign_in(pg, "en")
    await select_session(pg, sid)
    file_requests = []
    pg.on("request", lambda r: file_requests.append(r) if "/files/" in r.url else None)
    await palette(pg, ">plannotator")
    await expect(pg.locator("#plannotatorTab")).to_be_focused()
    await expect(pg.locator("#plannotatorList")).to_contain_text("Studio")
    await pg.evaluate("syncFleet(true)")
    assert not file_requests
    assert not requests
    await pg.get_by_role("button", name="Open in panel").click()
    frame = pg.frame_locator("#plannotatorPane iframe")
    draft = frame.get_by_label("Draft")
    await draft.click()
    await pg.keyboard.type("pending feedback")
    assert len(requests) == 1
    assert not {"cookie", "referer"}.intersection(requests[0])
    assert await pg.evaluate("document.activeElement.tagName === 'IFRAME'")
    await pg.click("#plannotatorExpand")
    await expect(pg.locator("#panes")).to_be_hidden()
    await pg.click("#plannotatorExpand")
    await expect(pg.locator("#panes")).to_be_visible()
    panes = pg.locator("#panes")
    width = (await panes.bounding_box())["width"]
    await pg.locator('#inspectorTabs [data-tab="files"]').click()
    assert (await panes.bounding_box())["width"] == width
    await pg.click("#plannotatorTab")
    await pg.click("#inspectorClose")
    await expect(pg.locator("#plannotatorPane")).to_be_hidden()
    await pg.keyboard.type("x")
    await received(keys, b"x")
    await pg.click("#machineOpen")
    await pg.click("#plannotatorOpen")
    await expect(draft).to_have_value("pending feedback")
    assert len(requests) == 1
    async with pg.context.expect_page() as opened:
        await pg.click("#plannotatorExternal")
    standalone = await opened.value
    await standalone.wait_for_load_state()
    assert standalone.url == "https://inbox.test/"
    assert await standalone.evaluate("window.opener === null")
    await standalone.close()
    await pg.click("#plannotatorBack")
    await expect(pg.locator("#plannotatorPane iframe")).to_have_count(0)
    await expect(pg.get_by_role("button", name="Open in panel")).to_be_focused()
    await pg.get_by_role("button", name="Open in panel").click()
    await expect(draft).to_have_value("")
    await pg.click("#machineOpen")
    await pg.click("#logout")
    await expect(pg.locator("#login")).to_be_visible()
    await expect(pg.locator("#plannotatorPane iframe")).to_have_count(0)
    assert not errors, errors
    await pg.close()

    phone = await browser.new_page(
        viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
    )
    phone.set_default_timeout(5000)
    await sign_in(phone, "zh-CN")
    await phone_back(phone).tap()
    await phone.tap("#machineOpen")
    await phone.tap("#plannotatorOpen")
    await expect(phone.get_by_text("仅外部")).to_be_visible()
    await expect(phone.get_by_text("在面板中打开")).to_have_count(1)
    await expect(phone.get_by_text("在新标签页打开")).to_have_count(2)
    for button in await phone.locator(
        "#plannotatorPane button:visible, #inspectorHead button:visible"
    ).all():
        box = await button.bounding_box()
        assert box["width"] >= 44 and box["height"] >= 44
        assert 0 <= box["x"] <= 390 - box["width"]
    await phone.tap("#inspectorClose")
    await expect(phone.locator("#filesDialog")).to_be_hidden()
    await phone.close()


async def main():
    with TemporaryDirectory(prefix="inbox-") as tmp:
        root = Path(tmp)
        async with isolated_hc() as hc, host_at(root, hc, {}) as socket:
            config = studio_config(socket)
            config["ade_plannotator"] = [
                {"name": "Studio", "origin": "https://inbox.test", "embed": True},
                {"name": "仅外部", "origin": "https://link.test"},
            ]
            async with (
                workspace(root, config, probe=True) as url,
                async_playwright() as p,
                await p.chromium.launch(env=browser_env()) as browser,
            ):
                await exercise(browser, url, root)


if __name__ == "__main__":
    asyncio.run(main())
