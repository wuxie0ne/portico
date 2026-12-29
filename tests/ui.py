"""Shared Playwright interactions. Keep feature assertions in their scenarios."""

import asyncio
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path

from playwright.async_api import expect

from tests.gateway import login_code, origin


def browser_env():
    env = os.environ.copy()
    runtime = Path.home() / ".local/share/portico/playwright"
    if (runtime / "lib").is_dir():
        env["LD_LIBRARY_PATH"] = str(runtime / "lib")
        env["FONTCONFIG_FILE"] = str(runtime / "fonts.conf")
    return env


@asynccontextmanager
async def pending_paste(pg, target):
    """Hold a menu paste until the test moves focus or keeps the target."""
    await pg.evaluate("""() => Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {readText: () => new Promise(resolve => window.finishPaste = resolve)}
    })""")
    try:
        await target.click(button="right")
        await pg.get_by_role("menuitem", name="Paste", exact=True).click()
        await pg.wait_for_function("!!window.finishPaste")
        yield
    finally:
        await pg.evaluate("""() => {
            window.finishPaste?.("sample");
            delete window.finishPaste;
            delete navigator.clipboard;
        }""")


@asynccontextmanager
async def delayed(pg, pattern, *, method=None):
    """Hold one real response until the user has switched panes."""
    held, release = asyncio.Event(), asyncio.Event()

    async def delay(route):
        if method and route.request.method != method:
            return await route.continue_()
        response = await route.fetch()
        held.set()
        await release.wait()
        await route.fulfill(response=response)

    await pg.route(pattern, delay)
    try:
        yield held
    finally:
        release.set()
        await pg.unroute_all(behavior="wait")


async def manual_refresh(pg, button, endpoint):
    # Two consecutive presses while waiting must still issue a single read.
    requests = []

    def count(request):
        if request.url.endswith(endpoint):
            requests.append(request.method)

    pg.on("request", count)
    box = await button.bounding_box()
    try:
        async with delayed(pg, "**" + endpoint) as held:
            await button.press("Space")
            await asyncio.wait_for(held.wait(), 5)
            await expect(button).to_have_attribute("data-refresh", "pending")
            await pg.keyboard.press("Space")
            assert await button.bounding_box() == box
        await expect(button).to_have_attribute("data-refresh", "done")
        await expect(button).to_have_accessible_name("Refresh")
        await expect(button).to_be_focused()
        assert await button.bounding_box() == box
        assert requests == ["GET"]
    finally:
        pg.remove_listener("request", count)


def part(pg, name):
    return pg.locator(f'article.focused [data-part="{name}"]')


def tab_buttons(pg):
    return pg.locator("#terminalTabs [role=tab]")


def session_button(pg, sid, host="studio"):
    return pg.locator(f'#hosts > [data-host="{host}"] button[data-session="{sid}"]')


async def expect_reachable(locator, *, touch=False):
    """Check the current view before Playwright can scroll a control into reach."""
    await expect(locator).to_be_visible()
    await expect(locator).to_have_accessible_name(re.compile(r"\S"))
    await expect(locator).to_be_in_viewport(ratio=1)
    bounds = await locator.evaluate("""el => {
        const {x, y, width, height} = el.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        return {width, height, exposed: el.contains(hit), overflow: el.scrollWidth - el.clientWidth};
    }""")
    assert bounds["exposed"] and bounds["overflow"] <= 0, (locator, bounds)
    if touch:
        assert min(bounds["width"], bounds["height"]) >= 44, (locator, bounds)


async def expect_suffix(label, suffix):
    """Ensure the distinguishing suffix is visible inside the label."""
    assert await label.evaluate(
        """(el, text) => {
           const node = el.lastChild?.lastChild || el.lastChild;
           if (!node?.data?.endsWith(text)) return false;
           if (node.parentElement.scrollWidth > node.parentElement.clientWidth) return false;
           const range = document.createRange();
           range.setStart(node, node.length - text.length);
           range.setEnd(node, node.length);
           const r = range.getBoundingClientRect();
           return r.width > 0 && [node.parentElement, el].every(part => {
               const box = part.getBoundingClientRect();
               return r.left >= box.left - 1 && r.right <= box.right + 1;
           });
        }""",
        suffix,
    ), (label, suffix)


async def expect_management_page(pg, title):
    """Exercise the shared page frame and the controls present in this state."""
    page = pg.locator(".managementPage:visible")
    await expect(page).to_have_count(1)
    heading = page.get_by_role("heading", level=1)
    await expect(heading).to_have_accessible_name(title)
    body = page.locator(".managementBody")
    assert await body.evaluate("el => el.scrollWidth <= el.clientWidth")
    controls = page.locator(":is(button, input, select, textarea, summary):visible")
    for control in await controls.all():
        await expect(control).to_have_accessible_name(re.compile(r"\S"))


async def select_session(pg, sid, *, host="studio", locked=False):
    await session_button(pg, sid, host).click()
    await ready(pg, sid, locked)


async def create_workspace(pg, name):
    await pg.click("#createWorkspace")
    await pg.fill("#workspaceName", name)
    await pg.keyboard.press("Enter")


def phone_back(pg):
    return pg.locator("article.focused .phoneBack")


def draft(pg):
    return pg.locator(".terminalDraft[open]")


async def pane_action(pg, label):
    await part(pg, "paneMenu").click()
    await pg.get_by_role("menuitem", name=label, exact=True).click()


async def until(pg, js, arg=None):
    async with asyncio.timeout(10):
        while not await pg.evaluate(js, arg):
            await asyncio.sleep(0.005)


async def pause_uploads(pg, *, after_first=True):
    """Pause browser reads until resumeFiles(), independent of link speed."""
    await pg.evaluate(
        """afterFirst => {
      const slice=File.prototype.slice;
      window.paused=[];
      File.prototype.slice=function(start,...rest){
        const part=slice.call(this,start,...rest);
        if (afterFirst && start===0) return part;
        return {arrayBuffer:()=>new Promise(resolve=>paused.push(()=>resolve(part.arrayBuffer())))};
      };
      window.resumeFiles=()=>{File.prototype.slice=slice;paused.forEach(f=>f())};
    }""",
        after_first,
    )


# Explicit bindings for scenarios exercising optional workspace actions.
DIRECT_KEYS = {
    "find": "Ctrl+Shift+KeyF",
    "composer": "Ctrl+Shift+KeyM",
    "paths": "Alt+KeyJ",
    "back": "Alt+Backquote",
    "next": "Alt+KeyN",
    "inbox": "Alt+KeyI",
    "zoom": "Alt+KeyZ",
    "prevTab": "Alt+PageUp",
    "nextTab": "Alt+PageDown",
    "left": "Alt+Shift+ArrowLeft",
    **{f"pane{i}": f"Alt+Digit{i}" for i in range(1, 5)},
}


async def sign_in(pg, lang, *, direct_keys=False):
    await pg.goto(origin())
    # The authenticated reload reads the chosen profile before dispatch starts.
    if direct_keys:
        await pg.evaluate(
            "keys => localStorage.setItem('portico.shortcuts.pc', JSON.stringify({keys}))",
            DIRECT_KEYS,
        )
    await pg.select_option("#loginLanguage", lang)
    code = await login_code()
    await pg.fill("#login input", code)
    await pg.click("#login button")
    # Wait for the authenticated UI after the asynchronous sign-in reload.
    await pg.locator("main").wait_for(state="visible")


@asynccontextmanager
async def terminal_page(browser, width=1340, lang="en", *, direct_keys=False):
    errors = []
    async with await browser.new_page(viewport={"width": width, "height": 840}) as pg:
        pg.on("pageerror", errors.append)
        pg.set_default_timeout(7500)
        await sign_in(pg, lang, direct_keys=direct_keys)
        await pg.wait_for_selector(
            "#hosts [data-host=studio] .paneRow", state="attached"
        )
        yield pg
    assert not errors, errors


async def palette(pg, query, shift=False):
    await pg.locator("#quickOpen:visible, #quickBar:visible").click()
    await expect(pg.locator("#quickQuery")).to_be_focused()
    await pg.fill("#quickQuery", query)
    await expect(pg.locator("#quick [aria-selected=true]")).to_have_count(1)
    await pg.keyboard.press("Shift+Enter" if shift else "Enter")
    await expect(pg.locator("#quick")).to_be_hidden()


async def ready(pg, sid, read_only):
    await until(
        pg,
        """([s,locked])=>current?.session_id===s && active.reusable() &&
           term.options.disableStdin===locked""",
        arg=[sid, read_only],
    )


async def assert_page_input(pg, enabled, count=None):
    toggle = pg.locator("#terminalInputToggle")
    await expect(toggle).to_have_count(1)
    await expect(toggle).to_have_attribute("aria-pressed", str(enabled).lower())
    await until(
        pg,
        """([on, count]) => {
        const terminals = [...panels].filter(p => adeModel.isTerminal(p.target));
        return terminals.length > 0 && (count === null || terminals.length === count) &&
            terminals.every(p => p.reusable() && p.term.options.disableStdin === !on);
    }""",
        [enabled, count],
    )


async def enable_restored(pg, sid):
    await ready(pg, sid, True)
    await pg.click("#terminalInputToggle")
    await ready(pg, sid, False)
