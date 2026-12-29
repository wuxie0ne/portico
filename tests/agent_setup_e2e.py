"""Enable a disposable adapter in an open launch dialog, without a restart."""

import asyncio
import os
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_config
from tests.agents_e2e import chat, send
from tests.gateway import workspace
from tests.hc_fixture import isolated_hc
from tests.ui import browser_env, sign_in


async def first_run(browser, root, env):
    async with (
        isolated_hc() as hc,
        host_at(root, hc, {}, env=env) as socket,
        workspace(root, studio_config(socket)) as _,
        await browser.new_page(viewport={"width": 1240, "height": 800}) as pg,
    ):
        pg.set_default_timeout(8000)
        await sign_in(pg, "en")
        await pg.locator(".agentAdd").click()
        dialog = pg.locator(".agentStart")
        await expect(dialog.get_by_label("Host")).to_be_focused()
        await expect(dialog.locator(".agentSetup")).to_be_visible()
        await expect(dialog.get_by_label("Working directory")).to_be_hidden()
        codex, pi = (dialog.locator(".agentProviders button").nth(i) for i in range(2))
        await expect(codex).to_contain_text("Not detected")
        await expect(dialog.locator(".agentSteps")).to_contain_text(
            "@agentclientprotocol/codex-acp"
        )
        await pi.press("Space")
        await expect(dialog.locator(".agentSteps")).to_contain_text("pi-acp@")
        await expect(dialog.locator(".agentCommand").last).to_contain_text(
            "enable-agent pi"
        )
        await codex.click()
        # A PATH change can be detected on request without running the program.
        adapter = root / "bin" / "codex-acp"
        marker = root / "started"
        adapter.write_text(
            f"#!{sys.executable}\nfrom pathlib import Path\n"
            f"Path({str(marker)!r}).touch()\n"
            + Path(__file__).with_name("fake_acp.py").read_text()
        )
        adapter.chmod(0o700)
        await dialog.get_by_role("button", name="Check again").click()
        await expect(codex).to_contain_text("Detected")
        await expect(dialog.locator(".agentSteps")).not_to_contain_text("codex-acp@")
        await pg.evaluate("""() => {
          Object.defineProperty(navigator, 'clipboard', {value:{writeText:async s => {window.copied = s}}});
        }""")
        await dialog.locator(".agentCommand button").last.click()
        assert (
            await pg.evaluate("window.copied")
            == "~/.local/bin/ade-server enable-agent codex"
        )
        binary = Path(__file__).resolve().parents[1] / "dist/ade-server"
        config = next(root.glob("*/host.json"))
        proc = await asyncio.create_subprocess_exec(
            os.getenv("ADE_TEST_SERVER", str(binary)),
            "enable-agent",
            "--config",
            config,
            "codex",
            env=env,
        )
        assert await proc.wait() == 0
        await expect(dialog.get_by_label("Agent program")).to_have_value("Codex")
        await expect(dialog.locator(".agentSetup")).to_be_hidden()
        assert not marker.exists()
        await dialog.get_by_label("Working directory").fill(str(root))
        await dialog.get_by_label("Name (optional)").fill("Local test")
        await dialog.locator(".agentConfigure").click()
        await expect(pi).to_have_attribute("aria-pressed", "true")
        await dialog.locator(".agentConfigure").click()
        await expect(dialog.get_by_label("Working directory")).to_have_value(str(root))
        await expect(dialog.get_by_label("Name (optional)")).to_have_value("Local test")
        await dialog.get_by_role("button", name="Start agent").click()
        await expect(chat(pg).locator(".agentMeta strong")).to_have_text("Idle")
        assert marker.exists()
        await send(pg, "hello")
        await expect(chat(pg).locator("[data-kind=agent]")).to_contain_text(
            "Echo: hello"
        )


async def switch_host(browser, root, env):
    async with (
        isolated_hc() as hc,
        host_at(root / "left", hc, {}, env=env) as left,
        host_at(root / "right", hc, {}, env=env) as right,
    ):
        config = studio_config(left)
        config["ade_hosts"]["other"] = {"socket": str(right), "label": "Other"}
        async with (
            workspace(root, config),
            await browser.new_page(
                viewport={"width": 1240, "height": 740}, has_touch=True
            ) as pg,
        ):
            pg.set_default_timeout(8000)
            held, release = asyncio.Event(), asyncio.Event()

            async def delayed(route):
                response = await route.fetch()
                held.set()
                await release.wait()
                await route.fulfill(response=response)

            async def old(route):
                response = await route.fetch()
                body = await response.json()
                body["capabilities"].pop("agent_setup", None)
                await route.fulfill(response=response, json=body)

            # Simulate a legacy execution host while the other host is still reading.
            await pg.route("**/api/ade/studio/agents?setup=1", delayed)
            await pg.route("**/api/ade/other/agents*", old)
            await sign_in(pg, "zh-CN")
            await pg.locator(".agentAdd").click()
            await pg.set_viewport_size({"width": 390, "height": 740})
            dialog = pg.locator(".agentStart")
            host = dialog.locator("select").first
            try:
                await host.select_option("studio")
                await asyncio.wait_for(held.wait(), 7)
                await host.select_option("other")
                await expect(dialog.locator(".agentSetupHost bdi")).to_have_text(
                    "Other"
                )
                await expect(dialog.locator(".agentSteps")).to_contain_text(
                    "agent_profiles", timeout=12000
                )
                await dialog.locator(".agentProviders button").last.tap()
                await expect(dialog.locator(".agentSteps")).to_contain_text('"Pi"')
            finally:
                release.set()
                await pg.unroute_all(behavior="wait")
            await expect(dialog.locator(".agentSetupHost bdi")).to_have_text("Other")
            await expect(dialog.locator(".agentSteps")).not_to_contain_text(
                "enable-agent"
            )
            assert await dialog.evaluate("el => el.scrollWidth <= el.clientWidth")


async def main():
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        with tempfile.TemporaryDirectory(prefix="agent-setup-") as directory:
            root = Path(directory)
            (root / "bin").mkdir()
            env = {"HOME": directory, "PATH": str(root / "bin")}
            await first_run(browser, root, env)
            await switch_host(browser, root / "switch", env)


if __name__ == "__main__":
    asyncio.run(main())
