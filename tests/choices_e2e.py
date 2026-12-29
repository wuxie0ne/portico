"""Use native pickers without dismissing their owner or sending a draft."""

import asyncio

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import echo_profiles, paired_ade, web_ade
from tests.agents_e2e import chat, send, start
from tests.host_client import HostClient
from tests.terminal_focus_e2e import delay_grants
from tests.terminal_journey_e2e import launch, received
from tests.ui import (
    assert_page_input,
    browser_env,
    create_workspace,
    delayed,
    expect_reachable,
    expect_suffix,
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
    # Native customizable selects give each option real keyboard focus.
    # Holding an arrow still navigates inside the opened picker.
    await pg.keyboard.down("ArrowUp")
    await pg.keyboard.down("ArrowUp")
    await pg.keyboard.up("ArrowUp")
    await expect(field.locator("option").nth(-3)).to_be_focused()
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
        async with (
            pg.expect_response("**/api/workspaces") as response,
            delayed(pg, "**/api/workspaces") as held,
        ):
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


async def same_names(pg, peer, root):
    await sign_in(pg, "en")
    await until(pg, '["studio","build"].every(id => agentStore.hosts.get(id)?.online)')
    await start(pg, "Review", root)
    await send(pg, "permission")
    labels = ["Studio · studio", "Studio · build"]
    for key, label in zip(("studio", "build"), labels, strict=True):
        header = pg.locator(f'#hosts section[data-host="{key}"] h3')
        await header.click(button="right")
        async with pg.expect_response(f"**/api/{key}/sessions"):
            await pg.locator("#contextActions").get_by_text("Refresh sessions").click()
        await expect(header.locator(".online")).to_have_count(1)
        await expect(header).to_contain_text(label)
    await pg.click("#quickOpen")
    await pg.fill("#quickQuery", ">New session")
    details = pg.locator("#quickResults [role=option] small")
    await expect(details).to_have_text(labels)
    await pg.fill("#quickQuery", ">New session build")
    await expect(details).to_have_text([labels[1]])
    await pg.keyboard.press("Escape")
    scope = chat(pg).locator(".agentScope")
    await expect(scope).to_have_text(f"{labels[0]} · {root}")
    await pg.locator(".agentAdd").click()
    dialog = pg.locator(".agentStart")
    host = dialog.get_by_label("Host")
    await expect(host.locator("option")).to_have_text(labels)
    await host.select_option("build")
    await dialog.get_by_label("Name (optional)").fill("Review")
    directory = dialog.get_by_label("Working directory")
    await directory.fill(str(root))

    await dialog.get_by_role("button", name="Start agent").click()
    await expect(chat(pg).locator(".agentWelcome")).to_contain_text("Review")
    await send(pg, "permission")
    await expect(scope).to_have_text(f"{labels[1]} · {root}")
    for label in labels:
        await expect(pg.locator(".agentRow").filter(has_text=label)).to_have_count(1)
        tab = pg.locator("#terminalTabs [role=tab]").filter(has_text=label)
        await expect(tab).to_have_count(1)
        notice = pg.locator(".attentionRow small").filter(has_text=label)
        await expect_suffix(notice, label.split()[-1])
    await pg.locator("#quickOpen").click()
    await pg.fill("#quickQuery", "Review")
    for label in labels:
        row = pg.locator("#quickResults [role=option]").filter(has_text=label)
        await expect(row).to_have_count(1)
        await expect_suffix(row.locator("b"), label.split()[-1])
    await pg.keyboard.press("Escape")
    await pg.click("#filesButton")
    await expect(pg.locator("#fileHost option")).to_have_text(labels)
    await pg.locator("#inspectorClose").click()

    async def rename(label):
        await peer.evaluate(
            """async label => {
          const {revision} = await machineRequest();
          await machineRequest({action: "rename", id: "build", label, revision});
        }""",
            label,
        )
        await pg.evaluate("syncFleet(true)")

    # Removing the collision must not replace a focused approval button.
    await sign_in(peer, "en")
    await expect(peer.locator(".agentRow")).to_have_count(2)
    deny = chat(pg).get_by_role("button", name="Deny")
    await deny.focus()
    await rename("Build")
    await expect(scope).to_have_text(f"Build · {root}")
    await expect(deny).to_be_focused()
    await deny.press("Enter")
    await expect(scope).to_have_count(0)
    await pg.locator(".agentRow").filter(has_text="Studio").click()
    await expect(scope).to_have_text(f"Studio · {root}")

    # A rename from another device must keep the in-progress launch target.
    await pg.locator(".agentAdd").click()
    await host.select_option("build")
    await directory.fill(str(root))
    await rename("Laptop")
    await expect(host.locator("option")).to_have_text(["Studio", "Laptop"])
    await expect(host.locator("selectedcontent")).to_have_text("Laptop")
    await expect(host).to_have_value("build")
    await expect(directory).to_have_value(str(root))
    await expect(directory).to_be_focused()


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

        async with (
            paired_ade(build_label="Studio") as (root, _),
            await browser.new_page() as pg,
            await browser.new_page() as peer,
        ):
            await same_names(pg, peer, root)


if __name__ == "__main__":
    asyncio.run(main())
