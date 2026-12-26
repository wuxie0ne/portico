import type { Terminal } from "../../static/ghostty-web.js";

type Edit = {
  enter: boolean;
  typing: boolean;
  until: number;
  alternate: boolean;
  originRow: number;
  history: number;
  awaitingPrompt?: boolean;
};

// The head faces left in local coordinates. Mirror or rotate the outline
// to follow the direction of travel without rotating the text underneath.
function drop(pulse: number, across: boolean, delta: number) {
  const edge = 49 * (1 - (1 - pulse) ** 3);
  const point = (u: number, v: number) => {
    const axis = delta > 0 ? 100 - u : u;
    return across ? `${axis}% ${v}%` : `${v}% ${axis}%`;
  };
  return "polygon(" + [
    point(0, edge), point(1, edge * 0.56), point(4, edge * 0.2), point(12, 0),
    point(45, edge * 0.25), point(100, edge), point(100, 100 - edge),
    point(45, 100 - edge * 0.25), point(12, 100), point(4, 100 - edge * 0.2),
    point(1, 100 - edge * 0.56), point(0, 100 - edge),
  ].join(",") + ")";
}

// Ghostty paints the text before renderCursor, even for a block cursor.
// During a short move, leave that text intact and move one translucent shape
// above it. Ghostty owns the stationary cursor, including the inverted glyph.
// Retire these hooks when upstream lets the browser animate a cursor layer.
export function cursorMotion(term: Terminal, grid: HTMLElement) {
  const { textarea, renderer } = term;
  const allowed = matchMedia("(pointer: fine) and (prefers-reduced-motion: no-preference)");
  const layer = document.createElement("div");
  layer.className = "cursorMotion";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  grid.append(layer);
  let edit: Edit | undefined;
  let motion: Animation | undefined;
  let enabled = true;

  function stop() {
    if (!motion) return;
    motion.cancel();
    motion = undefined;
    layer.hidden = true;
  }
  function restore() {
    if (!motion) return;
    stop();
    // A clean Ghostty frame still paints its visible cursor. This restores
    // the exact shape and glyph without dirtying text or advancing the VT.
    if (grid.isConnected && !term.isDisposed) term.render();
  }
  function reset() {
    edit = undefined;
    restore();
  }
  function eligible() {
    return enabled && allowed.matches && document.activeElement === textarea &&
      !term.options.disableStdin && !term.hasSelection();
  }
  grid.addEventListener("keydown", (event) => {
    edit = undefined;
    if (event.target !== textarea || event.isComposing || event.keyCode === 229 ||
        (event.ctrlKey && event.key !== "Enter") || event.metaKey || event.altKey || !renderer.lastCursorVisible) return;
    const enter = event.key === "Enter";
    if (!enter && event.key.length !== 1 && event.key !== "Backspace" &&
        !event.key.startsWith("Arrow")) return;
    if (!eligible()) return;
    const buffer = term.buffer.active;
    if (buffer.viewportY !== buffer.baseY) return;
    // Restart an existing blink cycle on edit. lastCursorVisible reflects
    // application intent, whereas lastCursorShown is false for half a blink.
    if (renderer.cursorBlink) renderer.startCursorBlink();
    edit = {
      enter, typing: event.key.length === 1, until: performance.now() + 250,
      alternate: buffer.type === "alternate", originRow: renderer.lastCursorPosition.y,
      history: buffer.baseY,
    };
  }, true);
  textarea.addEventListener("blur", reset);
  textarea.addEventListener("compositionstart", reset);
  grid.addEventListener("pointerdown", reset, true);
  term.onScroll(reset);
  term.onResize(reset);

  function move(x: number, y: number, style: string) {
    const from = renderer.lastCursorPosition;
    if (!eligible() || style !== renderer.lastCursorStyle) {
      edit = undefined;
      return false;
    }
    // At the last row an empty Return can scroll the screen and restore
    // the prompt at exactly the same cell in a single paint.
    const scrolled = edit?.enter && !edit.alternate &&
      y === term.rows - 1 && term.buffer.active.baseY > edit.history;
    if (x === from.x && y === from.y && (!scrolled || edit?.awaitingPrompt)) return !!motion;
    const pending = edit;
    edit = undefined;
    if (!pending || performance.now() > pending.until ||
        pending.alternate !== term.wasmTerm.isAlternateScreen() ||
        x >= term.cols || y >= term.rows) return false;

    // A short command can echo Return, print output and draw its prompt
    // together or in successive paints. Follow the prompt only briefly,
    // never arbitrary background redraws or a full-screen application.
    const shellReturn = pending.enter && !pending.alternate && !term.hasMouseTracking();
    if (shellReturn && (y < pending.originRow ||
        y - pending.originRow + term.buffer.active.baseY - pending.history > 5)) return false;
    if (!shellReturn && Math.abs(y - from.y) > 1) return false;
    const wrap = pending.typing && from.x >= term.cols - 2 && x <= 2;
    const jump = pending.enter || wrap || (pending.typing && y > from.y);
    // Bottom-anchored TUI editors grow upward. A newline there returns
    // to the left while the hardware cursor stays on the same screen row.
    if (y === from.y && !scrolled && !pending.awaitingPrompt &&
        (jump ? x >= from.x : Math.abs(x - from.x) > 2)) return false;
    if (shellReturn && x === 0) {
      pending.awaitingPrompt = true;
      pending.until = Math.min(pending.until, performance.now() + 100);
      edit = pending;
    }
    const { width, height } = renderer.getMetrics();
    const w = style === "bar" ? Math.max(2, Math.floor(width * 0.15)) : width;
    const h = style === "underline" ? Math.max(2, Math.floor(height * 0.15)) : height;
    const left = x * width, top = y * height + height - h;
    // Retarget the whole visible shape, including a partially stretched edge.
    // Do this before cancelling the previous compositor animation.
    const current = motion && new DOMMatrix(getComputedStyle(layer).transform);
    let startX = current?.e ?? from.x * width;
    const startY = current?.f ?? from.y * height + height - h;
    const vertical = y !== from.y;
    // Arrow navigation between uneven rows is not a line break.
    if (!jump && vertical && Math.abs(left - startX) > 12 * width) startX = left;
    stop();
    layer.style.width = w + "px";
    layer.style.height = h + "px";
    layer.style.backgroundColor = renderer.theme.cursor;
    layer.hidden = false;

    // For ordinary edits, the leading edge reaches the new cell early.
    const dx = left - startX, dy = top - startY;
    const extraX = vertical ? 0 : Math.min(width, Math.abs(dx)) * 0.8;
    const extraY = vertical ? Math.min(height, Math.abs(dy)) * 0.7 : 0;
    const at = (px: number, py: number, sx = 1, sy = 1) =>
      `translate(${px}px, ${py}px) scale(${sx}, ${sy})`;
    const reach = at(
      startX + dx * (vertical ? 0.7 : 0.95) - (dx > 0 ? extraX : 0),
      startY + dy * 0.95 - (dy > 0 ? extraY : 0),
      1 + extraX / w, 1 + extraY / h,
    );
    const distance = Math.abs(dx) / width;
    const frames = jump ? flight() : [
      { transform: at(startX, startY, current?.a, current?.d), easing: "ease-out" },
      { transform: reach, offset: 0.4, easing: "ease-out" },
      { transform: at(left, top) },
    ];

    // Sample the arc once, including a Return that scrolls at the bottom.
    // Taper the trailing edge in flight and restore the rectangle on landing.
    function flight(): Keyframe[] {
      const across = distance >= 2;
      const rise = Math.min(height * 1.7, height * 0.65 + Math.abs(dx) * 0.04);
      const lift = Math.min(startY, top) < rise ? rise : -rise;
      const length = Math.min(8 * width, Math.abs(dx) * 0.3);
      return Array.from({ length: 17 }, (_, i) => {
        const t = i / 16;
        const travel = t * t * (3 - 2 * t);
        const pulse = Math.sin(Math.PI * t) ** 2;
        const tail = pulse * length;
        const sx = 1 + ((current?.a ?? 1) - 1) * (1 - t) +
          (across ? tail : pulse * (width - w)) / w;
        const sy = 1 + ((current?.d ?? 1) - 1) * (1 - t) +
          pulse * ((across ? 0.72 : 1.65) * height / h - 1);
        const px = startX + dx * travel - (dx > 0 && across ? tail : 0);
        const py = startY + dy * travel + (across || (scrolled && !dy) ? lift * pulse :
          (dy < 0 ? 1 : -1) * pulse * height * 0.32);
        return {
          transform: at(
            Math.max(0, Math.min(term.cols * width - w * sx, px)),
            Math.max(0, Math.min(term.rows * height - h * sy, py)), sx, sy),
          clipPath: drop(pulse, across, across ? dx : dy),
          borderRadius: pulse * 35 + "%",
          opacity: 0.78 + pulse * 0.2,
        };
      });
    }
    const duration = jump ? 180 + Math.min(90, distance * 2) : vertical ? 150 : 105;
    const animation = layer.animate(frames, { duration, fill: "both" });
    motion = animation;
    animation.onfinish = () => {
      if (motion === animation) restore();
    };
    return true;
  }

  const paint = renderer.renderCursor.bind(renderer);
  renderer.renderCursor = (x, y, style) => {
    if ((edit || motion) && move(x, y, style)) return;
    stop();
    paint(x, y, style);
  };
  // A hidden cursor (including an application-drawn one) never enters
  // renderCursor. Cancel in the same frame, even during synchronized output.
  const render = renderer.render.bind(renderer);
  renderer.render = (...args) => {
    const result = render(...args);
    if (!renderer.lastCursorShown) {
      edit = undefined;
      stop();
    }
    return result;
  };
  return (value: boolean) => {
    enabled = value;
    if (!enabled) reset();
  };
}
