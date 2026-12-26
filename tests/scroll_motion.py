"""Sample composited wheel frames in the isolated terminal input fixture."""

import io
import re

from PIL import Image


async def scroll_motion(page):
    await page.emulate_media(reduced_motion="no-preference")
    layer = page.locator(".terminalScrollMotion")
    canvas = page.locator(".ghostty > canvas").first
    await canvas.hover()
    box = await canvas.bounding_box()
    rows = await page.evaluate("term.rows")
    height = round(box["height"] / rows)

    async def strip():
        clip = {**box, "x": box["x"] + 4, "width": 1}
        image = Image.open(io.BytesIO(await page.screenshot(clip=clip, scale="css")))
        return [image.getpixel((0, y)) for y in range(image.height)]

    def line(i):
        color = "0;255;0" if i % 2 else "255;0;255"
        return f"\x1b[48;2;{color}m  \x1b[0m row {i:04d}"

    def tui(start):
        body = [line(start + i) for i in range(rows - 2)]
        return "\x1b[H" + "\r\n".join(["HEADER", *body, "PROMPT"])

    for alternate in (False, True):
        if alternate:
            data = "\x1b[?1049h\x1b[?1000h\x1b[?1006h" + tui(100)
        else:
            data = "\x1b[?25l\x1b[H" + "\r\n".join(line(i) for i in range(rows * 3))
        await page.evaluate("s => writeFrame(s)", data)
        before = await strip()
        # Pause just this grid's newly attached strip. Screenshots include the
        # moving layer, unlike a readback of Ghostty's already updated canvas.
        await page.evaluate("""() => {
          const observer = new MutationObserver(() => {
            const strip = term.grid.querySelector(".terminalScrollMotion canvas");
            const animation = strip?.getAnimations()[0];
            if (!animation) return;
            observer.disconnect();
            animation.pause();
            animation.currentTime = animation.effect.getTiming().duration / 3;
          });
          observer.observe(term.grid, {childList: true});
        }""")
        # DPR 2. Chromium delivers just over one cell of upward motion.
        await page.mouse.wheel(0, -2 * (height + 2))
        if alternate:
            await page.wait_for_function("keys.length > 0")
            await page.evaluate("s => writeFrame(s)", tui(99))
        await layer.wait_for(state="attached", timeout=3000)
        middle = await strip()
        await layer.locator("canvas").evaluate("c => c.getAnimations()[0].finish()")
        await layer.wait_for(state="detached")
        after = await strip()
        # A moving stripe crosses the cell boundary before settling one row down.
        y = height * 10
        assert after[y] == before[y - height] != before[y]
        assert {before[y], after[y]} <= set(middle[y : y + height])
        sent = await page.evaluate("keys.splice(0)")
        if alternate:
            for frame in (middle, after):
                assert frame[:height] == before[:height]
                assert frame[-height:] == before[-height:]
            assert len(sent) == 1 and re.fullmatch(r"\x1b\[<64;\d+;\d+M", sent[0])
        else:
            assert not sent
            await page.evaluate("term.scrollToBottom()")
    await page.evaluate(r'writeFrame("\x1b[?1006l\x1b[?1000l\x1b[?1049l\x1b[?25h")')
