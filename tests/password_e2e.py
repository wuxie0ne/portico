"""Exercise sign-in and password settings with a disposable loopback gateway."""

import asyncio
import secrets
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path

from playwright.async_api import async_playwright, expect

from tests.gateway import login_code, workspace
from tests.ui import browser_env, delayed


@asynccontextmanager
async def instance(root):
    config = {
        "ade_hosts": {"studio": {"socket": str(root / "absent.sock")}},
    }
    async with workspace(root, config) as origin:
        yield origin


async def sign_in(pg, credential):
    await pg.fill("#login input", credential)
    await pg.click("#login button")
    await expect(pg.locator("#machineOpen")).to_be_visible(timeout=15000)


async def exercise(browser, root):
    first, second = secrets.token_urlsafe(20), secrets.token_urlsafe(20)
    errors = []
    async with instance(root) as url:
        pg = await browser.new_page()
        pg.on("pageerror", lambda e: errors.append(str(e)))
        # A transient outage must not misrepresent the user as signed out.
        await pg.route(
            "**/api/bootstrap", lambda route: route.fulfill(status=503), times=1
        )
        await pg.goto(url)
        status = pg.locator("body > [role=status]")
        await expect(status).to_contain_text("Retrying")
        await expect(status).to_be_visible()
        await expect(pg.locator("#login")).to_be_hidden()
        await expect(pg.locator("main")).to_be_hidden()
        await pg.evaluate("window.dispatchEvent(new Event('online'))")
        await expect(pg.locator("#login")).to_be_visible()
        await expect(status).to_be_hidden()
        await sign_in(pg, await login_code())
        await expect(status).to_be_hidden()
        # This scenario uses the embedded release entry, without the test probe.
        assert await pg.evaluate(
            "['activePane', 'adeModel', 'loadEditorProbe'].every(name => !(name in window))"
        )
        pending = await login_code()
        await pg.click("#machineOpen")
        await pg.click("#passwordSettings summary")
        await expect(pg.locator("#passwordForm button")).to_have_text("Set password")
        await expect(pg.locator("#currentPassword")).to_be_hidden()
        await pg.fill("#newPassword", first)
        await pg.fill("#confirmPassword", second)
        await pg.click("#passwordForm button")
        await expect(pg.locator("#passwordForm output")).to_have_text(
            "Passwords do not match"
        )
        await pg.fill("#confirmPassword", first)
        await pg.click("#passwordForm button")
        await expect(pg.locator("#passwordForm output")).to_have_text(
            "Password saved", timeout=15000
        )
        # A successful password change invalidates even unused login codes.
        res = await pg.request.post(
            url + "/api/login", data=pending, headers={"Origin": url}
        )
        assert res.status == 403
        await pg.close()
    async with instance(root) as url:
        pg = await browser.new_page(
            viewport={"width": 360, "height": 800}, has_touch=True, is_mobile=True
        )
        pg.on("pageerror", lambda e: errors.append(str(e)))
        await pg.goto(url)
        await pg.select_option("#loginLanguage", "zh-CN")
        await sign_in(pg, first)
        status = pg.locator("body > [role=status]")
        async with delayed(pg, "**/api/bootstrap") as held:
            await pg.reload()
            await asyncio.wait_for(held.wait(), timeout=10)
            await expect(status).to_have_text("正在连接 Portico…")
            await expect(status).to_be_visible()
            await expect(pg.locator("#login")).to_be_hidden()
            await expect(pg.locator("main")).to_be_hidden()
        await expect(pg.locator("main")).to_be_visible()
        await expect(status).to_be_hidden()
        await pg.click("#machineOpen")
        await pg.click("#securitySettings summary")
        await expect(pg.locator("#securitySettings summary")).to_have_text("安全")
        await pg.fill("#idleScreen", "481")
        assert not await pg.locator("#idleForm").evaluate(
            "form => form.checkValidity()"
        )
        await pg.fill("#idleScreen", "0")
        await pg.fill("#idleInput", "3")
        await pg.click("#idleForm button")
        await expect(pg.locator("#idleForm output")).to_have_text("配置已保存")
        assert await pg.locator(".settingsBody").evaluate(
            "el=>el.scrollWidth<=el.clientWidth+1"
        )
        await pg.click("#securitySettings summary")
        await pg.click("#passwordSettings summary")
        await expect(pg.locator("#passwordForm button")).to_have_text("修改密码")
        assert await pg.locator("#machines").evaluate(
            "el=>el.scrollWidth<=el.clientWidth+1"
        )
        # Returning to the phone sidebar must discard credentials before re-entry.
        fields = ("currentPassword", "newPassword", "confirmPassword")
        for field in fields:
            await pg.fill("#" + field, "discard on return")
        await pg.tap("#machineClose")
        await expect(pg.locator("#passwordSettings")).to_have_js_property("open", False)
        for field in fields:
            await expect(pg.locator("#" + field)).to_have_value("")
        await pg.tap("#machineOpen")
        await expect(pg.locator("#passwordForm")).to_be_hidden()
        await pg.tap("#passwordSettings summary")
        await expect(pg.locator("#passwordForm button")).to_be_enabled()
        await pg.fill("#currentPassword", first)
        await pg.fill("#newPassword", second)
        await pg.fill("#confirmPassword", second)
        await pg.click("#passwordForm button")
        await expect(pg.locator("#passwordForm output")).to_have_text(
            "密码已保存", timeout=15000
        )
        for field in fields:
            await expect(pg.locator("#" + field)).to_have_value("")
        await pg.evaluate("""addEventListener("beforeunload", () => {
            const input = document.querySelector("#login input");
            sessionStorage.earlySignIn = String(!input.disabled && !!input.offsetWidth);
        }, {once: true})""")
        async with pg.expect_navigation(wait_until="domcontentloaded"):
            await pg.click("#logout")
        assert await pg.evaluate("sessionStorage.earlySignIn") == "false"
        await pg.fill("#login input", first)
        await pg.click("#login button")
        await expect(pg.locator("#login p")).to_have_text(
            "密码或登录码无效", timeout=15000
        )
        await sign_in(pg, second)
        await expect(pg.locator("#idleScreen")).to_have_value("0")
        await expect(pg.locator("#idleInput")).to_have_value("3")
        assert await pg.evaluate(
            """async()=> (await fetch('/api/auth')).headers.get('X-Portico-Lock-Minutes')==="0" """
        )
        await pg.close()
    assert not errors, errors
    print(
        "One-time sign-in, password setup, persistence across restart, mobile change, old password rejection and login OK"
    )


async def main():
    with tempfile.TemporaryDirectory() as directory:
        async with async_playwright() as p:
            browser = await p.chromium.launch(env=browser_env())
            await exercise(browser, Path(directory))
            await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
