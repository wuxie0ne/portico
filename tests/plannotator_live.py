"""Optional real Inbox round trip using only temporary state and no harness."""

import argparse
import asyncio
import json
import os
import re
from contextlib import asynccontextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.async_api import async_playwright, expect

from tests.ade_fixture import host_at, studio_config
from tests.gateway import executable, workspace
from tests.hc_fixture import isolated_hc
from tests.ui import browser_env, palette, phone_back, sign_in

COMMENT = "保留草稿，不要自动保存。"
GENERAL = "先讨论，不执行。"
SELECTION = "Keep the draft."
# Identical paragraphs separated by more than a viewport. Jumping to the
# first matching quotation would take the reviewer to the wrong section.
PLAN = (
    f"# Tab management\n\n## Closing one tab\n\n{SELECTION}\n\n"
    "![External image](https://example.invalid/blocked.png)\n\n"
    + "\n\n".join(f"Compatibility check {i} for existing tabs." for i in range(48))
    + f"\n\n## Closing other tabs\n\n{SELECTION}\n"
)
REVISION = "# Tab management\n\n## Revision two\n\nPreserve all unsaved edits.\n"


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--explore",
        action="store_true",
        help="Open a disposable manual review exercise",
    )
    explore = parser.parse_args().explore
    binary = Path(os.environ["PLANNOTATOR_TEST_BIN"]).resolve(strict=True)
    with TemporaryDirectory(prefix="inbox-live-") as tmp:
        root = Path(tmp)
        home = root / "home"
        home.mkdir()
        env = {
            "HOME": str(home),
            "PATH": "/usr/bin:/bin",
            "LANG": "C.UTF-8",
            "PLANNOTATOR_INBOX_CONNECT": "0",
            "PLANNOTATOR_INBOX_NOTES": "0",
            "PLANNOTATOR_INBOX_TAILSCALE": "0",
            "PLANNOTATOR_INBOX_CF_ACCESS": "0",
            "PLANNOTATOR_SHARE": "disabled",
            "PLANNOTATOR_BROWSER": "none",
            "PLANNOTATOR_REMOTE": "0",
        }

        async def start(*args):
            return await asyncio.create_subprocess_exec(
                binary,
                "inbox",
                *args,
                env=env,
                cwd=home,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                stdin=asyncio.subprocess.DEVNULL,
            )

        async def call(action, **kwargs):
            proc = await start("call", action, json.dumps(kwargs))
            try:
                result, _ = await asyncio.wait_for(proc.communicate(), 12)
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
            assert proc.returncode == 0, result
            return json.loads(result)

        @asynccontextmanager
        async def inbox():
            proc = await start("--no-open")
            try:
                async with asyncio.timeout(12):
                    while line := await proc.stdout.readline():
                        match = re.search(rb"http://localhost:[0-9]+", line)
                        if match:
                            break
                    else:
                        raise RuntimeError("Inbox failed to start")
                yield
            finally:
                if proc.returncode is None:
                    proc.terminate()
                await proc.wait()

        async with isolated_hc() as hc, host_at(root / "studio", hc, {}) as socket:
            config = studio_config(socket)
            config["ade_plannotator_inbox"] = str(
                home / ".plannotator/inbox/inbox.json"
            )
            broker = root / "login.sock"
            server = (
                executable(root, config, broker) if explore else workspace(root, config)
            )
            async with server as url, inbox():
                if explore:
                    (home / "workspace.md").write_text(
                        Path("docs/plannotator.md").read_text()
                    )
                    await call(
                        "send_message",
                        subject="Portico workspace review",
                        body="Temporary example. No agent is listening. Open the attachment and select a sentence to comment.",
                        attachments=["workspace.md"],
                    )
                    print(f"Temporary workspace: {url}")
                    print(
                        f"Sign in from another terminal: {Path('dist/portico').resolve()} login --login-socket {broker}"
                    )
                    print("Quick switch → >plannotator")
                    print(
                        "Ctrl+C stops this demo and deletes its temporary data.",
                        flush=True,
                    )
                    await asyncio.Event().wait()
                (home / "design.md").write_text(PLAN)
                first = await call(
                    "send_message",
                    subject="Portico review",
                    body="First draft",
                    attachments=["design.md"],
                )
                (home / "design.md").write_text(REVISION)
                await annotate(call, first, url)


async def review_document(pg):
    panel = pg.locator("#inboxContent")
    reader = pg.frame_locator("#reviewFrame")
    review = pg.locator("#inboxReview")
    attachment = panel.locator(".inboxAttachment", has_text="design.md")
    await attachment.click()
    await expect(review).to_be_visible()
    await expect(review.locator("code")).to_have_text(
        sha256(PLAN.encode()).hexdigest()[:10]
    )
    await expect(pg.locator("#reviewFrame")).to_have_attribute(
        "sandbox", "allow-scripts"
    )
    paragraphs = reader.locator("#readerScroll").get_by_text(SELECTION, exact=True)
    await expect(paragraphs).to_have_count(2)
    # The reader can receive the chosen document, but cannot inspect the
    # parent or fetch a different discussion with the browser's login.
    assert await reader.locator("#readerScroll").evaluate("""async () => {
      try { void parent.document; return false } catch {}
      try { await fetch('/api/plannotator/threads'); return false } catch {}
      return self.origin === 'null';
    }""")
    await expect(reader.get_by_text("Revision two", exact=True)).to_have_count(0)
    second = paragraphs.last
    await second.scroll_into_view_if_needed()
    box = await second.bounding_box()
    x, y = box["x"] + 1, box["y"] + box["height"] / 2
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x + 180, y, steps=12)
    await pg.mouse.up()
    toolbar = reader.locator("[data-pn-annotation-toolbar-row]")
    for label in ("Copy", "Delete", "Comment", "Quick label", "Looks good", "Cancel"):
        await expect(toolbar.get_by_title(label, exact=True)).to_be_visible()
    await expect(pg.locator("#reviewFeedback")).to_be_disabled()
    await toolbar.get_by_title("Comment", exact=True).click()
    # A half-written comment isn't part of a reply. Keep it with its anchor
    # even if the reviewer returns to the thread to check the context.
    pending = reader.locator("[data-comment-popover] textarea")
    await pending.fill("保留草稿")
    await expect(pg.locator("#reviewFeedback")).to_have_text("待完成")
    await expect(pg.locator("#reviewFeedback")).to_be_disabled()
    await pg.click("#reviewClose")
    await expect(panel.get_by_text("发送回复", exact=True)).to_be_disabled()
    resume = panel.get_by_role(
        "button", name=re.compile("发送前，请完成或取消批注.*design.md")
    )
    await resume.click()
    await expect(pending).to_have_value("保留草稿")
    await pending.fill(COMMENT)
    await reader.locator("[data-comment-card-submit]").click()
    await expect(pg.locator("#reviewFeedback")).to_be_enabled()

    # Leaving the document keeps the notes local until explicitly sent.
    await pg.click("#reviewClose")
    await expect(review).to_be_hidden()
    await expect(attachment).to_be_focused()
    await attachment.click()
    await expect(second).to_be_in_viewport()
    notes = reader.locator("[data-annotation-panel]").get_by_text(COMMENT, exact=True)
    await expect(notes).to_be_visible()
    await reader.locator("#readerOutline").get_by_text("Closing one tab").click()
    await expect(paragraphs.first).to_be_in_viewport()
    await expect(second).not_to_be_in_viewport()
    await notes.click()
    await expect(second).to_be_in_viewport()
    await expect(paragraphs.first).not_to_be_in_viewport()
    await pg.click("#reviewFeedback")
    await expect(review).to_be_hidden()
    summary = panel.locator(".inboxFeedback")
    await expect(summary).to_have_js_property("open", True)
    await expect(summary).to_contain_text(COMMENT)
    await expect(summary).to_contain_text(SELECTION)
    await expect(summary).to_contain_text(f"line {len(PLAN.splitlines())}")


async def edit_comments(pg):
    """An edit owns its card until saved or cancelled, including after Resume."""
    attachment = pg.locator(".inboxAttachment")
    reader = pg.frame_locator("#reviewFrame")
    cards = reader.locator("#readerList [data-annotation-id]")
    editors = cards.get_by_role("button", name="Edit annotation")
    field = cards.locator("textarea")
    await attachment.click()
    for words in ("Draft one", "Draft two"):
        await reader.get_by_title("添加总体批注").click()
        await reader.locator("[data-comment-popover] textarea").fill(words)
        await reader.locator("[data-comment-card-submit]").click()
    await expect(cards).to_have_count(2)

    # Closing a partially written comment keeps it separate from completed
    # annotations. The reply form can reopen just that draft for disposal.
    await reader.get_by_title("添加总体批注").click()
    pending = reader.locator("[data-comment-popover] textarea")
    await pending.fill("未完成的测试批注")
    await pg.click("#reviewClose")
    send = pg.get_by_role("button", name="发送回复", exact=True)
    await expect(send).to_be_disabled()
    await pg.locator(".inboxPending").click()
    await expect(pending).to_have_value("未完成的测试批注")
    await reader.locator("[data-comment-card-discard]").click()
    await expect(cards).to_have_count(2)
    await pg.click("#reviewClose")
    await expect(send).to_be_enabled()
    await expect(pg.locator(".inboxReply textarea")).to_have_value("待确认")
    await attachment.click()

    async def edit(words):
        card = cards.filter(has_text=words)
        await card.hover()
        await card.get_by_role("button", name="Edit annotation").click()
        await expect(field).to_have_value(words)
        await field.press("Control+a")

    # Individual keystrokes must reach the controlled input before its draft
    # is recorded. A capture-phase state update used to revert every change.
    await edit("Draft one")
    await pg.keyboard.type("First comment")
    await expect(field).to_have_value("First comment")
    await expect(editors).to_have_count(0)
    await expect(pg.locator("#reviewFeedback")).to_be_disabled()
    await pg.click("#reviewClose")
    await attachment.click()
    await expect(reader.locator("#readerPending button")).to_be_visible()
    await expect(editors).to_have_count(0)
    await reader.locator("#readerPending button").click()
    await expect(field).to_have_value("First comment")
    await field.press("Control+End")
    await pg.keyboard.type(" continued")
    await expect(field).to_have_value("First comment continued")
    await cards.get_by_text("Save", exact=True).click()
    await edit("Draft two")
    await pg.keyboard.insert_text("仅适用于第一版")
    await expect(field).to_have_value("仅适用于第一版")
    await cards.get_by_text("Save", exact=True).click()
    await expect(pg.locator("#reviewFeedback")).to_be_enabled()
    await pg.click("#reviewClose")
    await attachment.click()
    for words in ("First comment continued", "仅适用于第一版"):
        await expect(cards.get_by_text(words, exact=True)).to_be_visible()
    await pg.click("#reviewFeedback")
    await expect(pg.locator(".inboxFeedback")).to_contain_text(
        "First comment continued"
    )


async def stale_and_interrupted(pg, call, first):
    panel = pg.locator("#inboxContent")
    draft = panel.locator(".inboxReply textarea")
    send = panel.get_by_text("发送回复", exact=True)
    await draft.fill("待确认")
    await edit_comments(pg)
    reader = pg.frame_locator("#reviewFrame")
    await call(
        "send_message",
        reply_to=first["message_id"],
        body="Revision two is ready.",
        attachments=["design.md"],
    )
    await send.click()
    await expect(panel.get_by_text("讨论已更新，请刷新后查看")).to_be_visible()
    await pg.click("#plannotatorReload")
    await expect(panel.get_by_text("Revision two is ready.").last).to_be_visible()
    await expect(draft).to_have_value("待确认")
    await expect(panel.locator(".inboxFeedback")).to_contain_text("仅适用于第一版")
    await expect(
        panel.get_by_text("请核对最新讨论和收件人，避免重复发送")
    ).to_be_visible()
    await panel.locator(".inboxAttachment").last.click()
    latest = reader.get_by_text("Preserve all unsaved edits.")
    await expect(latest).to_be_visible()
    versions = pg.locator("#reviewVersion")
    await expect(versions).to_have_value("2")
    await expect(pg.locator("#reviewFeedback")).to_be_disabled()
    compare = pg.locator("#reviewCompare")
    await compare.click()
    diff = reader.locator("#readerDiff")
    await expect(diff).to_contain_text("Preserve all unsaved edits.")
    await expect(diff).to_contain_text(SELECTION)
    await compare.click()
    await expect(reader.locator("#readerScroll")).to_contain_text(
        "Preserve all unsaved edits."
    )
    await expect(versions).to_have_value("2")
    await versions.select_option("1")
    await expect(
        reader.locator("#readerScroll").get_by_text(SELECTION, exact=True)
    ).to_have_count(2)
    await expect(pg.locator("#reviewFeedback")).to_be_enabled()
    await versions.select_option("2")
    await expect(latest).to_be_visible()
    await expect(pg.locator("#reviewFeedback")).to_be_disabled()
    await pg.click("#reviewClose")

    # The reply reaches Inbox but the browser never sees its receipt.
    # A refresh must not implicitly replay the original request.
    requests = []

    async def lose_receipt(route):
        requests.append(await route.fetch(max_retries=0))
        await route.abort()

    await pg.route("**/plannotator/threads/*/reply", lose_receipt)
    await draft.fill("核对后再发送")
    pg.once("dialog", lambda dialog: dialog.dismiss())
    await send.click()
    assert not requests
    pg.once("dialog", lambda dialog: dialog.accept())
    await send.click()
    await expect(panel.get_by_text("发送结果未知，请刷新核对后再发送")).to_be_visible()
    await expect(send).to_be_disabled()
    await pg.click("#plannotatorReload")
    await expect(draft).to_have_value("核对后再发送")
    await expect(panel.locator(".inboxCard", has_text="核对后再发送")).to_have_count(1)
    discard = panel.get_by_role("button", name="清除本地草稿")
    pg.once("dialog", lambda dialog: dialog.dismiss())
    await discard.click()
    await expect(draft).to_have_value("核对后再发送")
    pg.once("dialog", lambda dialog: dialog.accept())
    await discard.click()
    await expect(draft).to_have_value("")
    await expect(discard).to_be_hidden()
    await expect(send).to_be_disabled()
    await expect(panel.locator(".inboxCard", has_text="核对后再发送")).to_have_count(1)
    data = await call("read_thread", thread_id=first["thread_id"])
    assert data["thread"]["message_count"] == 4
    assert "First comment continued" in str(data)
    assert "仅适用于第一版" in str(data)
    assert "Draft one" not in str(data) and "Draft two" not in str(data)
    assert len(requests) == 1 and requests[0].ok


async def touch_targets(controls):
    buttons = await controls.all()
    assert buttons
    for button in buttons:
        box = await button.bounding_box()
        assert box["width"] >= 44 and box["height"] >= 44, box
        assert 0 <= box["x"] <= 390 - box["width"], box


async def phone_review(phone):
    phone.set_default_timeout(7000)
    await sign_in(phone, "zh-CN")
    if await phone_back(phone).is_visible():
        await phone_back(phone).tap()
    await phone.tap("#machineOpen")
    await phone.tap("#plannotatorOpen")
    await phone.locator(".inboxRow").first.tap()
    draft = phone.locator(".inboxReply textarea")
    await draft.fill("手机草稿")
    await phone.locator(".inboxAttachment").last.tap()
    reader = phone.frame_locator("#reviewFrame")
    await expect(reader.get_by_text("Preserve all unsaved edits.")).to_be_visible()
    await touch_targets(phone.locator("#inboxReview :is(button, select):visible"))
    for group in (
        "#readerTools",
        "[data-viewer-annotation-controls]",
        "[data-sticky-actions]",
    ):
        await touch_targets(reader.locator(group + " button:visible"))
    await reader.get_by_title("添加总体批注").tap()
    await reader.locator("[data-comment-popover] textarea").fill("手机批注")
    await reader.locator("[data-comment-card-submit]").tap()
    await phone.tap("#reviewFeedback")
    await expect(phone.locator(".inboxFeedback")).to_contain_text("手机批注")
    await expect(draft).to_have_value("手机草稿")
    await touch_targets(phone.locator("#plannotatorPane button:visible"))


async def annotate(call, first, url):
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
        await browser.new_page(viewport={"width": 1480, "height": 940}) as pg,
    ):
        pg.set_default_timeout(7000)
        unexpected, errors, reader_assets = [], [], []
        pg.on("pageerror", errors.append)

        async def only_gateway(route):
            target = route.request.url
            if target.startswith((url + "/reader", url + "/api/plannotator/reader")):
                reader_assets.append(target)
            if target.startswith(("http:", "https:")) and not target.startswith(
                url + "/"
            ):
                unexpected.append(target)
                await route.abort()
            else:
                await route.continue_()

        await pg.context.route("**/*", only_gateway)
        await sign_in(pg, "zh-CN")
        endpoint = "/api/plannotator/threads/" + first["thread_id"]
        data = await pg.evaluate("url => fetch(url).then(r => r.text())", endpoint)
        assert (
            "serverSession" not in data and "path" not in data and "session" not in data
        )
        assert json.loads(data)["target"] == first["message_id"]
        await palette(pg, ">plannotator")
        await pg.click("#plannotatorExpand")
        panel = pg.locator("#inboxContent")
        row = panel.get_by_text("Portico review", exact=True).first
        await row.click()
        draft = panel.locator(".inboxReply textarea")
        await draft.fill(GENERAL)
        assert not reader_assets
        await review_document(pg)
        assert any("/reader.bundle.js" in target for target in reader_assets)
        await expect(draft).to_have_value(GENERAL)
        await pg.click("#plannotatorBack")
        await row.click()
        await expect(draft).to_have_value(GENERAL)
        await expect(panel.locator(".inboxFeedback")).to_contain_text(COMMENT)
        data = await call("read_thread", thread_id=first["thread_id"])
        assert data["thread"]["message_count"] == 1
        await panel.get_by_text("发送回复", exact=True).click()
        await expect(draft).to_have_value("")
        data = await call("read_thread", thread_id=first["thread_id"])
        assert data["thread"]["message_count"] == 2
        for expected in (
            COMMENT,
            GENERAL,
            SELECTION,
            sha256(PLAN.encode()).hexdigest()[:10],
        ):
            assert expected in str(data), expected
        await stale_and_interrupted(pg, call, first)

        async with await browser.new_page(
            viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
        ) as phone:
            phone.on("pageerror", errors.append)
            await phone.context.route("**/*", only_gateway)
            await phone_review(phone)
        assert not unexpected, unexpected
        assert not errors, errors
        print(
            "Real Inbox review, delivery, version, interruption and mobile checks passed"
        )


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
