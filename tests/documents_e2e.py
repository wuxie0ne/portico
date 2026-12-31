"""Read a local HTML report and a two-page PDF through an isolated gateway."""

import asyncio

from PIL import Image
from playwright.async_api import async_playwright, expect

from tests.resources_e2e import PNG, environment, focused, open_pane
from tests.ui import browser_env


def documents(root):
    reports = root / "reports"
    nested = reports / "pages"
    nested.mkdir(parents=True)
    (reports / "index.html").write_text(
        '<!doctype html><link rel="stylesheet" href="theme.css">'
        '<h1>Report</h1><img id="shared" src="../image.png">'
        '<a href="pages/detail%20view.htm">Details</a>'
        '<script src="chart.js"></script>'
    )
    (reports / "theme.css").write_text("h1 {color: rgb(12, 34, 56)}")
    (reports / "chart.js").write_text(
        "const heading = document.querySelector('h1');"
        "try { void parent.document.title; heading.textContent = 'Not isolated'; }"
        "catch { heading.textContent = 'Interactive report'; }"
    )
    (reports / "plot.png").write_bytes(PNG)
    (nested / "detail view.htm").write_text(
        '<h1>Details</h1><img src="../plot.png"><a href="../index.html">Home</a>'
    )
    second = Image.new("RGB", (160, 210), "blue")
    Image.new("RGB", (160, 210), "red").save(
        reports / "report.pdf", save_all=True, append_images=[second]
    )
    with (reports / "large.pdf").open("wb") as file:
        file.truncate((32 << 20) + 1)
    return reports


async def pdf_page(pg, number):
    # A changed page counter alone cannot establish that the page rendered.
    await expect(pg.locator(".pdfPage")).to_have_value(str(number))
    await pg.wait_for_function(
        """channel => {
            const c = document.querySelector(".pdfPreview canvas");
            if (!c || !c.width || !c.height) return false;
            const pixel = c.getContext("2d").getImageData(c.width/2, c.height/2, 1, 1).data;
            return pixel[channel] > 220 && pixel[2-channel] < 40;
        }""",
        arg=0 if number == 1 else 2,
    )


async def desktop(browser):
    async with environment(browser) as (pg, root):
        reports = documents(root)
        await pg.set_viewport_size({"width": 2300, "height": 920})
        await open_pane(pg, "files", reports)
        tree = pg.locator("[data-file=fileTree]")
        index = tree.get_by_role("button", name="index.html")
        await index.click()
        inline = pg.locator(".filesView")
        frame = inline.frame_locator(".htmlPreview iframe")
        await expect(frame.locator("h1")).to_have_css("color", "rgb(12, 34, 56)")
        await expect(frame.locator("h1")).to_have_text("Report")
        await expect(frame.locator("#shared")).to_have_js_property("complete", True)
        await expect(frame.locator("#shared")).to_have_js_property("naturalWidth", 0)
        await frame.get_by_role("link", name="Details").click()
        await expect(frame.locator("h1")).to_have_text("Details")
        await expect(frame.locator("img")).to_have_js_property("naturalWidth", 1)
        await frame.get_by_role("link", name="Home").click()
        await expect(frame.locator("h1")).to_have_text("Report")
        await inline.locator("select[name=root]").select_option(str(root))
        await expect(frame.locator("#shared")).to_have_js_property("naturalWidth", 1)
        await open_pane(pg, "preview", reports / "index.html")
        pane = focused(pg)
        site = pane.locator(".htmlPreview")
        frame = site.frame_locator("iframe")
        await expect(frame.locator("h1")).to_have_text("Report")
        scripts = site.locator("[data-action=scripts]")
        await scripts.press("Enter")
        cancel = site.locator("[data-action=cancel]")
        await expect(cancel).to_be_focused()
        await pg.keyboard.press("Escape")
        await expect(scripts).to_be_focused()
        await scripts.press("Enter")
        await expect(frame.locator("h1")).to_have_text("Report")
        await site.locator("[data-action=trust]").click()
        await expect(frame.locator("h1")).to_have_text("Interactive report")
        await expect(site.locator("iframe")).to_have_attribute(
            "sandbox", "allow-scripts"
        )
        await frame.get_by_role("link", name="Details").click()
        await expect(frame.locator("h1")).to_have_text("Details")
        await expect(frame.locator("img")).to_have_js_property("naturalWidth", 1)
        await scripts.press("Enter")
        await expect(frame.locator("h1")).to_have_text("Report")
        await expect(scripts).to_be_enabled()
        await expect(scripts).to_be_focused()
        await scripts.press("Enter")
        await site.locator("[data-action=trust]").click()
        await expect(frame.locator("h1")).to_have_text("Interactive report")
        # The next mount must require fresh consent, even for the same file.
        source = pane.locator(".resourceSourceToggle")
        await source.press("Enter")
        await expect(site).to_have_count(0)
        await expect(pane.locator(".cm-content")).to_contain_text("<h1>Report</h1>")
        await source.press("Enter")
        await expect(frame.locator("h1")).to_have_text("Report")
        await expect(scripts).to_have_attribute("aria-pressed", "false")
        pdf_loaded = """performance.getEntriesByType("resource")
            .some(r => new URL(r.name).pathname === "/pdf.js")"""
        assert not await pg.evaluate(pdf_loaded)
        if await inline.locator("[data-file=fileBack]").is_visible():
            await inline.locator("[data-file=fileBack]").click()
        await tree.get_by_role("button", name="report.pdf").click()
        await pdf_page(pg, 1)
        assert await pg.evaluate(pdf_loaded)
        await inline.locator(".pdfNext").press("Enter")
        await pdf_page(pg, 2)
        canvas = inline.locator(".pdfPreview canvas")
        before = (await canvas.bounding_box())["width"]
        await inline.locator(".pdfZoomIn").click()
        await pg.wait_for_function(
            "w => document.querySelector('.pdfPreview canvas')?.getBoundingClientRect().width > w",
            arg=before,
        )
        await inline.locator(".pdfFit").click()
        await inline.locator(".pdfPrevious").click()
        await pdf_page(pg, 1)
        if await inline.locator("[data-file=fileBack]").is_visible():
            await inline.locator("[data-file=fileBack]").click()
        await tree.get_by_role("button", name="large.pdf").click()
        await expect(inline.locator(".pdfNotice")).to_contain_text("32 MiB")
        await expect(inline.locator("[data-file=download]")).to_be_enabled()
        await expect(inline.locator("canvas")).to_have_count(0)
        await pg.locator('.resourceBody[data-kind="preview"] .resourceEdit').click()
        editor = pg.locator("article.focused .filesView")
        await expect(editor.locator("[data-file=editor] .cm-content")).to_be_visible()
        await editor.locator("[data-file=edit]").click()
        await pg.keyboard.press("Control+a")
        await pg.keyboard.insert_text("<h1>Updated report</h1>")
        await expect(editor.locator("[data-file=renderMode]")).to_be_disabled()
        await pg.keyboard.press("Control+s")
        await expect(editor.locator("[data-file=renderMode]")).to_be_enabled()
        await editor.locator("[data-file=renderMode]").click()
        await expect(editor.frame_locator("[data-file=preview] iframe").locator("h1")).to_have_text(
            "Updated report"
        )


async def external_modules(browser):
    """A saved report imports two CDN modules in the opaque preview frame."""
    async with environment(browser) as (pg, root):
        reports = documents(root)
        demo = reports / "demo.html"
        demo.write_text(
            """<!doctype html><h1>Loading</h1><a href="index.html">Home</a>
            <script>document.querySelector("h1").textContent = "Local only"</script>
            <script type="importmap">{"imports":{
              "plot": "https://cdn.jsdelivr.net/npm/plot@1/main.js",
              "extras/": "https://cdn.jsdelivr.net/npm/plot@1/extras/"
            }}</script>
            <script type="module">
              import { name } from "plot";
              import { draw } from "extras/controls.js";
              let isolated = false;
              try { void parent.document.title } catch { isolated = true }
              const denied = await Promise.allSettled([
                fetch("https://cdn.jsdelivr.net/npm/plot@1/data"),
                import("https://unpkg.com/other.js"),
                import("https://unknown.invalid/app.js"),
                import("https://cdn.jsdelivr.net/other.js")
              ]);
              if (isolated && denied.every(r => r.status === "rejected"))
                document.querySelector("h1").textContent = draw(name);
            </script>"""
        )
        modules = {
            "https://cdn.jsdelivr.net/npm/plot@1/main.js": 'export const name = "Chart"',
            "https://cdn.jsdelivr.net/npm/plot@1/extras/controls.js": (
                'import { name } from "plot"; export const draw = s => s === name ? "Chart ready" : "Error";'
            ),
        }
        requests = []

        async def serve(route):
            request = route.request
            requests.append(request.url)
            if request.url not in modules:
                return await route.abort()
            headers = await request.all_headers()
            assert headers.get("origin") == "null"
            assert "cookie" not in headers and "referer" not in headers
            await route.fulfill(
                body=modules[request.url],
                content_type="text/javascript",
                headers={"Access-Control-Allow-Origin": "*"},
            )

        site = focused(pg).locator(".htmlPreview")
        frame = site.frame_locator("iframe")
        heading = frame.locator("h1")
        hint = site.locator(".siteHint")
        scripts = site.locator("[data-action=scripts]")
        trust = site.locator("[data-action=trust]")
        source = site.get_by_role("checkbox", name="cdn.jsdelivr.net/npm/")
        pending = []

        async def before_document(route):
            # Keep the browser's original navigation and fetch destination.
            pending.append(await scripts.is_disabled())
            await route.continue_()

        await pg.context.route("https://**/*", serve)
        await pg.route("**/preview/*/demo.html", before_document, times=1)
        await open_pane(pg, "preview", demo)
        await expect(heading).to_have_text("Loading")
        assert pending == [True]
        await expect(hint).to_contain_text("cdn.jsdelivr.net")
        await scripts.press("Enter")
        await expect(source).to_be_focused()
        await expect(source).not_to_be_checked()
        await source.press("Space")
        await pg.keyboard.press("Escape")
        await expect(scripts).to_be_focused()
        await scripts.click()
        await expect(source).not_to_be_checked()
        await trust.click()
        await expect(heading).to_have_text("Local only")
        await expect(hint).to_be_visible()
        assert not requests
        await hint.get_by_role("button").click()
        await source.check()
        await trust.click()
        await expect(heading).to_have_text("Chart ready")
        await expect(scripts).to_be_focused()
        await expect(hint).to_contain_text("unpkg.com")
        await expect(hint).not_to_contain_text("cdn.jsdelivr.net")
        assert sorted(requests) == sorted(modules)
        await site.locator("select[name=root]").select_option(str(root))
        await expect(heading).to_have_text("Loading")
        await expect(hint).to_be_visible()
        await scripts.click()
        await expect(source).not_to_be_checked()
        await source.check()
        await frame.get_by_role("link", name="Home").click()
        await expect(heading).to_have_text("Report")
        await expect(trust).to_be_hidden()
        await expect(hint).to_be_hidden()
        await scripts.click()
        await expect(site.locator('input[type="checkbox"]')).to_have_count(0)
        assert sorted(requests) == sorted(modules)


async def phone(browser):
    async with environment(browser, touch=True) as (pg, root):
        reports = documents(root)
        await pg.evaluate(
            "path => openFileAt('studio', path)", str(reports / "index.html")
        )
        preview = pg.locator("[data-file=preview]")
        frame = preview.frame_locator(".htmlPreview iframe")
        await expect(frame.locator("h1")).to_have_text("Report")
        await pg.locator("[data-file=sourceMode]").tap()
        await expect(pg.locator("[data-file=editor] .cm-content")).to_contain_text(
            "<h1>Report</h1>"
        )
        await pg.locator("[data-file=renderMode]").tap()
        await expect(frame.locator("h1")).to_have_text("Report")
        await pg.locator("[data-file=fileBack]").tap()
        await pg.locator("[data-file=fileTree]").get_by_text("report.pdf", exact=True).tap()
        await pdf_page(pg, 1)
        next_page = preview.locator(".pdfNext")
        assert await next_page.evaluate(
            "el => el.clientWidth >= 40 && el.clientHeight >= 40"
        )
        await next_page.tap()
        await pdf_page(pg, 2)
        assert await preview.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        async with pg.expect_download() as event:
            await pg.locator("[data-file=download]").tap()
        assert (await (await event.value).path()).read_bytes() == (
            reports / "report.pdf"
        ).read_bytes()


async def main():
    async with (
        async_playwright() as p,
        await p.chromium.launch(env=browser_env()) as browser,
    ):
        await desktop(browser)
        await external_modules(browser)
        await phone(browser)


if __name__ == "__main__":
    asyncio.run(main())
