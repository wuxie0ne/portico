"""Slow launch acknowledgements must leave later input and placement alone."""

import asyncio
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_workspace
from tests.agents_e2e import AGENTS
from tests.hc_fixture import isolated_hc
from tests.host_client import HostClient
from tests.terminal_journey_e2e import launch, received
from tests.ui import (
    browser_env,
    create_workspace,
    delayed,
    part,
    select_session,
    terminal_page,
)

SESSIONS = "**/api/studio/sessions"


async def keep_focus(pg, root):
    add = pg.locator("#addTab")
    async with delayed(pg, SESSIONS, method="POST") as held:
        await add.click()
        await asyncio.wait_for(held.wait(), 8)
        await part(pg, "screen").click(position={"x": 40, "y": 40})
        await pg.keyboard.press("a")
        await received(root / "original", b"a")
    await expect(add).to_be_enabled()
    await expect(pg.locator("#undoNotices")).to_contain_text("Session created")
    await pg.keyboard.press("b")
    await received(root / "original", b"ab")
    await expect(pg.locator("#terminalTabs [role=tab]")).to_have_count(1)

    search = pg.locator("#search")
    async with delayed(pg, SESSIONS, method="POST") as held:
        await add.click()
        await asyncio.wait_for(held.wait(), 8)
        await search.fill("Original")
    await expect(add).to_be_enabled()
    await expect(search).to_be_focused()
    await expect(search).to_have_value("Original")
    await search.clear()


async def keep_workspace(pg, root):
    await pg.click("#byWorkspace")
    await create_workspace(pg, "Remote")
    picker = pg.locator("#workspacePicker")
    await picker.select_option(index=0)
    await pg.click("#byHost")
    async with delayed(pg, AGENTS, method="POST") as held:
        await pg.locator(".agentAdd").click()
        dialog = pg.locator(".agentStart")
        await dialog.get_by_label("Name (optional)").fill("Reviewer")
        await dialog.get_by_label("Working directory").fill(str(root))
        await dialog.get_by_role("button", name="Start agent").click()
        await asyncio.wait_for(held.wait(), 8)
        await dialog.get_by_role("button", name="Continue in background").click()
        await expect(dialog).to_have_count(0)
        await expect(pg.locator(".agentRow")).to_contain_text("Reviewer")

        # The list can expose the new agent before the POST returns.
        await pg.click("#byWorkspace")
        row = pg.locator(".workspaceSession").filter(has_text="Reviewer")
        await row.locator("button").last.click()
        await pg.get_by_role("menuitem", name="Move to workspace").click()
        await pg.locator("#moveDestination").select_option(index=1)
        await pg.locator("#workspaceSubmit").click()
        await expect(picker).to_have_attribute("title", "Remote")
    await expect(pg.locator("#undoNotices")).to_contain_text("Reviewer")
    remote = pg.locator('#workspaceList section:has(.workspaceOpen[title="Remote"])')
    await expect(remote.locator(".workspaceSession")).to_contain_text("Reviewer")
    await expect(picker).to_have_attribute("title", "Remote")
    await expect(pg.locator("#undoNotices")).not_to_contain_text("out of sync")


async def main():
    with tempfile.TemporaryDirectory(prefix="ade-launch-", dir="/tmp") as temp:
        root = Path(temp)
        env = {
            "HOME": temp,
            "XDG_RUNTIME_DIR": temp,
            "SHELL": "/bin/sh",
            "PATH": "/usr/bin:/bin",
            "LANG": "C.UTF-8",
        }
        async with (
            isolated_hc() as hc,
            host_at(root, hc, env=env) as sock,
            studio_workspace(root, sock, probe=True),
            async_playwright() as p,
            await p.chromium.launch(env=browser_env()) as browser,
        ):
            first = await launch(HostClient(sock), root / "original", "Original")
            (root / "original/go").touch()
            async with terminal_page(browser) as pg:
                await select_session(pg, first)
                await keep_focus(pg, root)
                await keep_workspace(pg, root)


if __name__ == "__main__":
    asyncio.run(main())
