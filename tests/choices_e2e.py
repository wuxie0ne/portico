"""Use native pickers without dismissing their owner or sending a draft."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import echo_profiles, web_ade
from tests.agents_e2e import chat, start
from tests.host_client import HostClient
from tests.terminal_focus_e2e import delay_grants
from tests.terminal_journey_e2e import launch, received
from tests.ui import (
    assert_page_input,
    browser_env,
    create_workspace,
    delayed,
    expect_reachable,
    part,
    select_session,
    session_button,
    sign_in,
    until,
)


async def launcher(pg, root, alternate):
    await pg.locator(".agentAdd").click()
    dialog = pg.locator(".agentStart")
    await dialog.get_by_label("Working directory").fill(str(root))
    host = dialog.get_by_label("Host")
    await host.press("Space")
    await pg.keyboard.press("Escape")
    await expect(host).to_be_focused()
    program = dialog.get_by_label("Agent program")
    await program.press("Space")
    await pg.keyboard.press("End")
    await pg.keyboard.press("Enter")
    await expect(program).to_have_value(alternate)
    await expect(program).to_be_focused()
    await expect_reachable(program)
    await dialog.get_by_role("button", name="Cancel").click()


async def session(pg):
    pane = chat(pg)
    draft = pane.locator("textarea")
    await draft.fill("Unsent note")
    summary = pane.locator(".agentSessionSummary")
    await summary.press("Space")
    details = pane.locator(".agentSessionDetails")
    model = details.get_by_role("combobox", name="Model")
    await expect(model).to_be_focused()
    await expect_reachable(model)

    # Use real keyboard input. select_option() bypasses focus on the option
    # and cannot catch Escape closing the surrounding popover as well.
    await model.press("Space")
    await pg.keyboard.press("ArrowDown")
    await pg.keyboard.press("Escape")
    await expect(model).to_be_focused()
    await expect(model).to_have_value("mini")
    await model.press("Space")
    await pg.keyboard.press("ArrowDown")
    await pg.keyboard.press("Enter")
    await expect(model).to_have_value("large")
    await expect(model).to_be_focused()
    await pg.keyboard.press("Escape")
    await expect(summary).to_be_focused()
    await expect(draft).to_have_value("Unsent note")

    await pg.set_viewport_size({"width": 810, "height": 760})
    effort = summary.locator(".agentSessionCompact bdi").last
    await expect(effort).to_be_visible()
    assert await effort.evaluate("el => el.scrollWidth <= el.clientWidth")
    await pg.set_viewport_size({"width": 1360, "height": 800})


async def workspace(pg):
    await pg.locator("#byWorkspace").click()
    name = "Frontend and documentation · 工作区一号"
    await create_workspace(pg, name)
    picker = pg.locator("#workspacePicker")
    await expect(picker).to_have_attribute("title", name)
    await expect_reachable(picker)
    await picker.press("Space")
    selected = picker.locator(":scope > option:checked")
    await expect(selected).to_have_text(name)
    await expect(selected).to_be_in_viewport()
    await pg.keyboard.press("ArrowUp")
    await pg.keyboard.press("Enter")
    await expect(chat(pg).locator("textarea")).to_have_value("Unsent note")

    # Selecting a destination inside the dialog must not submit its form.
    await pg.locator(".workspaceSession").locator("button").last.click()
    await pg.get_by_role("menuitem", name="Move to workspace").click()
    destination = pg.locator("#moveDestination")
    await expect(destination).to_be_focused()
    await destination.press("Space")
    await pg.keyboard.press("End")
    await pg.keyboard.press("Enter")
    await expect(destination).to_be_focused()
    await expect(pg.locator("#workspaceSubmit")).to_be_visible()
    await pg.locator("#workspaceCancel").click()


async def settings(pg):
    await pg.locator("#machineOpen").click()
    await pg.locator("#shortcutHelp summary").click()
    await pg.locator("[data-shortcut=zoom]").click()
    field = pg.locator("#shortcutKey")
    original = await field.input_value()
    await field.press("Space")
    await pg.keyboard.press("End")
    await expect(field.locator("option").last).to_be_focused()
    await pg.keyboard.press("Escape")
    await expect(field).to_be_focused()
    await expect(field).to_have_value(original)
    await pg.keyboard.press("Escape")
    await expect(pg.locator("#shortcutEditor")).to_be_hidden()


async def peer_update(browser, pg):
    picker = pg.locator("#workspacePicker")
    await until(pg, "sessionStorage.porticoPendingRevision == null")
    async with await browser.new_page() as peer:
        await sign_in(peer, "en")
        await peer.locator("#byWorkspace").click()
        await expect(peer.locator("#workspacePicker > option")).to_have_count(2)
        # Start the read before opening the picker so the second check
        # after the network returns must protect the current selection.
        async with pg.expect_response("**/api/workspaces") as response:
            async with delayed(pg, "**/api/workspaces") as held:
                await create_workspace(peer, "Added from a second browser")
                await asyncio.wait_for(held.wait(), timeout=8)
                await picker.press("Space")
                await pg.keyboard.press("ArrowDown")
        await (await response.value).finished()
        await pg.keyboard.press("ArrowUp")
        await expect(picker.locator(":scope > option").first).to_be_focused()
        await pg.keyboard.press("Escape")
        await expect(picker.locator(":scope > option")).to_have_count(3)
        await expect(picker).to_be_focused()


async def file_hosts(pg):
    await pg.locator("#filesButton").click()
    picker = pg.locator("#fileHost")
    await picker.press("Space")
    selected = picker.locator(":scope > option:checked")
    await expect(selected).to_be_focused()
    await pg.evaluate("updateFileHosts()")
    await expect(selected).to_be_focused()
    await pg.evaluate("""() => {
      machine("studio").label = "Renamed";
      updateFileHosts();
    }""")
    await expect(selected).to_have_text("Renamed")
    await expect(selected).to_be_focused()
    await pg.keyboard.press("Escape")
    await expect(picker).to_be_focused()
    await pg.locator("#inspectorClose").click()


async def input_grant(pg, root, enabled):
    host = HostClient(root / "host.sock")
    left, right = root / "left", root / "right"
    sibling = await launch(host, left)
    target = await launch(host, right)
    for path in (left, right):
        (path / "go").touch()
    await sign_in(pg, "en")
    await pg.locator("#byWorkspace").click()
    await create_workspace(pg, "Second")
    picker = pg.locator("#workspacePicker")
    await picker.select_option(index=0)
    await pg.locator("#byHost").click()
    await select_session(pg, sibling)
    toggle = pg.locator("#terminalInputToggle")
    if not enabled:
        await toggle.click()
    await pg.click("#splitX")

    # Delay the second terminal's grant until the user is navigating the
    # picker. The menu can remain visibly open even if the PTY stole focus.
    delay = await delay_grants(pg)
    async with delay(lambda: session_button(pg, target).click()) as writes:
        await picker.press("Space")
        await pg.keyboard.press("ArrowDown")
        await expect(picker.locator(":scope > option").last).to_be_focused()
    await assert_page_input(pg, enabled, 2)
    await pg.keyboard.press("ArrowUp")
    await expect(picker.locator(":scope > option").first).to_be_focused()
    await pg.keyboard.press("Escape")
    await expect(picker).to_be_focused()
    assert not writes

    # Only a later, deliberate key may arrive at the selected PTY.
    if not enabled:
        await toggle.click()
        await assert_page_input(pg, True, 2)
    await part(pg, "screen").click(position={"x": 50, "y": 50})
    await pg.keyboard.press("x")
    await received(right, b"x")
    assert writes == ["input"] and not (left / "keys").exists()


async def main():
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        profiles = echo_profiles()
        alternate = "Reviewer Extended Test Profile"
        profiles[alternate] = profiles["Echo"]
        async with (
            web_ade(profiles) as (root, _),
            await browser.new_page(viewport={"width": 1360, "height": 800}) as pg,
        ):
            (root / "agent-controls").touch()
            await sign_in(pg, "en")
            actions = []

            def record(request):
                if request.method == "POST" and request.url.endswith("/agents"):
                    actions.append(request.post_data_json["action"])

            pg.on("request", record)
            await launcher(pg, root, alternate)
            await start(pg, "Writer", root)
            await session(pg)
            await workspace(pg)
            await peer_update(browser, pg)
            await file_hosts(pg)
            await settings(pg)
            assert actions == ["create", "configure"], actions

        for enabled in (True, False):
            async with web_ade() as (root, _), await browser.new_page() as pg:
                await input_grant(pg, root, enabled)


if __name__ == "__main__":
    asyncio.run(main())
