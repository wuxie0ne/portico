import type { Cell, Terminal } from "../../static/ghostty-web.js";

type Edit = { enter: boolean; until: number; alternate: boolean };
type Motion = { animation: Animation; start: Cell; end: Cell };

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
  let motion: Motion | undefined;
  let enabled = true;

  function stop() {
    if (!motion) return;
    motion.animation.cancel();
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
        event.ctrlKey || event.metaKey || event.altKey || !renderer.lastCursorVisible) return;
    const enter = event.key === "Enter";
    if (!enter && event.key.length !== 1 && event.key !== "Backspace" &&
        !event.key.startsWith("Arrow")) return;
    if (!eligible()) return;
    const buffer = term.buffer.active;
    if (buffer.viewportY !== buffer.baseY) return;
    // Restart an existing blink cycle on edit. lastCursorVisible reflects
    // application intent, whereas lastCursorShown is false for half a blink.
    if (renderer.cursorBlink) renderer.startCursorBlink();
    edit = { enter, until: performance.now() + 250, alternate: buffer.type === "alternate" };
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
    if (x === from.x && y === from.y) return !!motion;
    const pending = edit;
    edit = undefined;
    if (!pending || performance.now() > pending.until ||
        pending.alternate !== term.wasmTerm.isAlternateScreen() ||
        x >= term.cols || y >= term.rows) return false;

    // Limit output-driven jumps to a single row or a nearby edit.
    if (Math.abs(y - from.y) > 1) return false;
    if (y === from.y && (pending.enter ? y !== term.rows - 1 : Math.abs(x - from.x) > 2))
      return false;
    const { width, height } = renderer.getMetrics();
    const end = { x: x * width, y: y * height };
    const start = { x: from.x * width, y: from.y * height };
    if (motion) {
      const progress = motion.animation.effect?.getComputedTiming().progress ?? 0;
      start.x = motion.start.x + (motion.end.x - motion.start.x) * progress;
      start.y = motion.start.y + (motion.end.y - motion.start.y) * progress;
    }
    // A wrap across a wide grid should read as a line change. Avoid
    // sweeping over a whole screen or over unrelated TUI controls.
    if (Math.abs(end.x - start.x) > 12 * width) {
      start.x = end.x;
      if (pending.enter && y === from.y) start.y = Math.max(0, end.y - height);
    }
    stop();
    const w = style === "bar" ? Math.max(2, Math.floor(width * 0.15)) : width;
    const h = style === "underline" ? Math.max(2, Math.floor(height * 0.15)) : height;
    layer.style.width = w + "px";
    layer.style.height = h + "px";
    layer.style.backgroundColor = renderer.theme.cursor;
    layer.hidden = false;
    const at = (p: Cell) => `translate(${p.x}px, ${p.y + height - h}px)`;
    const animation = layer.animate([
      { transform: at(start), opacity: style === "block" ? 0.45 : 1 },
      { transform: at(end), opacity: style === "block" ? 0.72 : 1 },
    ], { duration: y !== from.y || pending.enter ? 80 : 60, easing: "ease-out", fill: "both" });
    motion = { animation, start, end };
    animation.onfinish = () => {
      if (motion?.animation === animation) restore();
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
