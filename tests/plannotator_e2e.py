"""Open an independent Inbox through a disposable gateway, without an agent."""

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_config
from tests.gateway import login_code, workspace
from tests.hc_fixture import isolated_hc
from tests.host_client import HostClient
from tests.idle_checks import advance
from tests.terminal_journey_e2e import launch, received
from tests.ui import browser_env, palette, part, phone_back, select_session, sign_in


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
    await pg.locator('#inspectorTabs [data-tab="changes"]').click()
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


async def reader_session(browser, root):
    """Exercise the embedded reader even on systems without Plannotator."""
    pg = await browser.new_page(viewport={"width": 1420, "height": 880})
    pg.set_default_timeout(8000)
    keys = root / "reader-pty"
    sid = await launch(HostClient(root / "host.sock"), keys)
    (keys / "go").touch()
    row = {
        "subject": "Workspace review",
        "thread_id": "msg_review",
        "project": {"name": "Fixture"},
        "last_at": "2026-12-01T00:00:00Z",
        "message_count": 2,
    }
    source = "# First draft\n\n## Design\n\nKeep the tab open.\n\n## Next steps\n\nCheck `git status`."
    file = {
        "id": "att_one",
        "name": "plan.md",
        "kind": "markdown",
        "sent_sha256": "a" * 64,
    }
    message = {
        "id": row["thread_id"],
        "author": {"kind": "agent"},
        "created_at": row["last_at"],
        "body": "Please review.",
        "attachments": [file],
    }
    note = {
        **message,
        "id": "msg_followup",
        "body": "# Follow-up\n\nDetails in the message.",
        "attachments": [],
    }
    thread = {
        **row,
        "revision": "one",
        "messages": [message, note],
        "target": note["id"],
    }
    await pg.route(
        "**/api/plannotator/threads", lambda route: route.fulfill(json=[row])
    )
    await pg.route("**/threads/msg_review", lambda route: route.fulfill(json=thread))
    await pg.route(
        "**/attachments/att_one",
        lambda route: route.fulfill(json={"text": source, "hash": file["sent_sha256"]}),
    )
    posts = []
    pg.on(
        "request",
        lambda r: posts.append(r.method) if r.url.endswith("/reply") else None,
    )
    await sign_in(pg, "en")
    await select_session(pg, sid)
    await palette(pg, ">plannotator")
    await pg.locator(".inboxRow").click()
    # An Inbox can coexist with local reading. A pasted answer never
    # becomes a thread attachment or part of the draft awaiting submission.
    reply = pg.locator(".inboxReply textarea")
    await reply.fill("Unsent Inbox reply")
    await palette(pg, ">annotate")
    await expect(reply).to_be_hidden()
    await expect(pg.locator("#readingPaste")).to_be_focused()
    await pg.keyboard.insert_text("# Local reading")
    await pg.keyboard.press("Control+Enter")
    local = pg.frame_locator("#readingBody iframe")
    await expect(local.locator("#readerScroll h1")).to_have_text("Local reading")
    await pg.click("#replyPreview")
    await pg.fill("#replyWords", "For the terminal only")
    await pg.click("#readingBack")
    await pg.click("#readingInbox")
    await expect(reply).to_have_value("Unsent Inbox reply")
    await pg.click("#readingLaunch")
    await pg.locator("#readingHistory").get_by_text("Local reading").click()
    await pg.click("#replyPreview")
    await expect(pg.locator("#replyWords")).to_have_value("For the terminal only")
    await pg.click("#readingBack")
    await pg.click("#readingInbox")
    await expect(reply).to_have_value("Unsent Inbox reply")
    reader = pg.frame_locator("#reviewFrame")
    await pg.get_by_role("button", name="Review message").click()
    await expect(reader.locator("#readerScroll")).to_contain_text(
        "Details in the message."
    )
    await expect(pg.locator("#reviewVersion")).to_have_count(0)
    await pg.click("#reviewClose")
    attachment = pg.locator(".inboxAttachment")
    await attachment.click()
    grip = pg.locator("#readerGrip")
    await expect(grip).to_be_visible()
    bounds = await grip.bounding_box()
    x, y = bounds["x"] + 3, bounds["y"] + 40
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x - 110, y, steps=6)
    await pg.mouse.up()
    assert (await grip.bounding_box())["x"] < x - 60
    await pg.click("#reviewExpand")
    await expect(grip).to_be_hidden()
    await expect(reader.locator("#readerOutline")).to_be_visible()
    await expect(reader.locator("#readerList")).to_be_visible()
    frame = await pg.locator("#reviewFrame").bounding_box()
    assert frame["x"] <= 1 and frame["width"] >= pg.viewport_size["width"] - 2, frame
    # A CSS family alone silently falls back if sandboxed font requests fail.
    for element, family in (("h1", "Inter Variable"), ("code", "Geist Mono Variable")):
        assert await reader.locator("#readerScroll " + element).first.evaluate(
            """async (el, family) => {
              await document.fonts.ready;
              return getComputedStyle(el).fontFamily.includes(family) &&
                [...document.fonts].some(f => f.family.includes(family) && f.status === "loaded");
            }""",
            family,
        ), family
    modes = reader.locator("#readerModes, [data-viewer-annotation-controls]")
    for name in ("Select", "Pinpoint", "Markup", "Comment", "Redline", "Label"):
        await expect(modes.get_by_role("button", name=name, exact=True)).to_be_visible()
    await expect(modes.get_by_role("button", name="Markup")).to_have_attribute(
        "aria-pressed", "true"
    )
    await reader.locator("#readerMenu").click()
    options = reader.locator("#readerOptions")
    grid = options.get_by_role("button", name="Grid")
    await grid.click()
    await expect(reader.locator("#readerScroll")).to_have_attribute("data-grid", "true")
    await grid.click()
    await pg.keyboard.press("Escape")
    await expect(options).to_be_hidden()
    focus = modes.get_by_role("button", name="Focus")
    await focus.click()
    await expect(reader.locator("#readerList")).to_be_hidden()
    await expect(reader.locator("#readerOutline")).to_be_hidden()
    article = reader.locator("[data-doc-text-root]")
    normal = await article.bounding_box()
    wide = modes.get_by_role("button", name="Wide")
    await wide.click()
    expanded = await article.bounding_box()
    assert expanded["width"] > normal["width"], (normal, expanded)
    left = expanded["x"] - frame["x"]
    right = frame["width"] - left - expanded["width"]
    assert abs(left - right) <= 1, (left, right)
    await wide.click()
    assert (await article.bounding_box())["width"] == normal["width"]
    await focus.click()
    await expect(reader.locator("#readerOutline")).to_be_visible()
    await pg.click("#reviewExpand")
    await expect(grip).to_be_visible()
    # In Comment mode, selecting a passage skips the floating markup menu.
    await modes.get_by_role("button", name="Comment", exact=True).click()
    passage = reader.locator("#readerScroll").get_by_text("Keep the tab open.")
    box = await passage.bounding_box()
    x, y = box["x"] + 1, box["y"] + box["height"] / 2
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x + 180, y, steps=12)
    await pg.mouse.up()
    comment = reader.locator("[data-comment-popover] textarea")
    await comment.click()
    await pg.keyboard.type("No automatic save")
    await reader.locator("[data-comment-card-submit]").click()
    await expect(pg.locator("#reviewFeedback")).to_be_enabled()
    await part(pg, "screen").click(position={"x": 100, "y": 90})
    await pg.keyboard.type("x")
    await received(keys, b"x")
    await pg.click("#reviewExpand")
    await expect(reader.locator("#readerList")).to_contain_text("No automatic save")
    await advance(pg, 61)
    await expect(pg.locator("#login")).to_be_visible()
    await expect(pg.locator("#reviewFrame")).to_have_count(0)
    await pg.fill("#login input", await login_code())
    await pg.click("#login button")
    await expect(pg.locator("main")).to_be_visible()
    await palette(pg, ">plannotator")
    await attachment.click()
    await expect(reader.locator("#readerList")).to_contain_text("No automatic save")
    await pg.click("#reviewFeedback")
    await expect(pg.locator(".inboxFeedback")).to_contain_text("No automatic save")
    await expect(pg.locator(".inboxFeedback")).to_contain_text("Keep the tab open.")
    assert not posts
    await received(keys, b"x")
    await pg.close()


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
            del config["ade_plannotator"]
            config["ade_plannotator_inbox"] = str(root / "unused.json")
            async with (
                workspace(root, config, probe=True),
                async_playwright() as p,
                await p.chromium.launch(env=browser_env()) as browser,
            ):
                await reader_session(browser, root)


if __name__ == "__main__":
    asyncio.run(main())
