import type { Terminal } from "../../static/ghostty-web.js";

type Edit = {
  enter: boolean;
  typing: boolean;
  until: number;
  originRow: number;
  history: number;
  awaitingPrompt?: boolean;
};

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
      !term.wasmTerm.isAlternateScreen() && !term.hasMouseTracking() &&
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
      originRow: renderer.lastCursorPosition.y,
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
    const scrolled = edit?.enter &&
      y === term.rows - 1 && term.buffer.active.baseY > edit.history;
    if (x === from.x && y === from.y && (!scrolled || edit?.awaitingPrompt)) return !!motion;
    const pending = edit;
    edit = undefined;
    if (!pending || performance.now() > pending.until ||
        x >= term.cols || y >= term.rows) return false;

    // A short command can echo Return, print output and draw its prompt
    // together or in successive paints. Follow the prompt only briefly,
    // never arbitrary background redraws or a full-screen application.
    if (pending.enter && (y < pending.originRow ||
        y - pending.originRow + term.buffer.active.baseY - pending.history > 5)) return false;
    if (!pending.enter && Math.abs(y - from.y) > 1) return false;
    const wrap = pending.typing && from.x >= term.cols - 2 && x <= 2;
    const jump = pending.enter || wrap || (pending.typing && y > from.y);
    if (y === from.y && !scrolled && !pending.awaitingPrompt &&
        (jump ? x >= from.x : Math.abs(x - from.x) > 2)) return false;
    if (pending.enter && x === 0) {
      pending.awaitingPrompt = true;
      pending.until = Math.min(pending.until, performance.now() + 100);
      edit = pending;
    }
    const { width, height } = renderer.getMetrics();
    const w = style === "bar" ? Math.max(2, Math.floor(width * 0.15)) : width;
    const h = style === "underline" ? Math.max(2, Math.floor(height * 0.15)) : height;
    const left = x * width, top = y * height + height - h;
    const current = motion && new DOMMatrix(getComputedStyle(layer).transform);
    let startX = current?.e ?? from.x * width;
    let startY = current?.f ?? from.y * height + height - h;
    // Keep long returns close to the new prompt, even at the scroll boundary.
    if (Math.abs(left - startX) > 12 * width) startX = left;
    if (jump && !current) startY = Math.max(0, top - height);
    stop();
    layer.style.width = w + "px";
    layer.style.height = h + "px";
    layer.style.backgroundColor = renderer.theme.cursor;
    layer.hidden = false;

    const animation = layer.animate([
      { transform: `translate(${startX}px, ${startY}px)`, opacity: style === "block" ? 0.45 : 1 },
      { transform: `translate(${left}px, ${top}px)`, opacity: style === "block" ? 0.72 : 1 },
    ], { duration: jump || y !== from.y ? 80 : 60, easing: "ease-out", fill: "both" });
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
