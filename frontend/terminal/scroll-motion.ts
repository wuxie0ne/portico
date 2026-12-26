import type { Terminal } from "../../static/ghostty-web.js";
import { captureRows, scrollRegion } from "./scroll-region.ts";

type Region = { top: number; end: number; delta: number; fixedRight?: number };
type Slide = Region & { animation: Animation; distance: number };

// Ghostty owns wheel routing, the integer viewport and the only interactive
// canvas. Join the outgoing edge to the new pixels and slide this strip over
// the changed rows. No intermediate VT scrolls, readbacks or text paints.
export function scrollMotion(term: Terminal, grid: HTMLElement) {
  const source = grid.querySelector("canvas")!;
  const allowed = matchMedia("(pointer: fine) and (prefers-reduced-motion: no-preference)");
  const layer = document.createElement("div");
  const strip = document.createElement("canvas");
  const ctx = strip.getContext("2d");
  layer.className = "terminalScrollMotion";
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, { position: "absolute", left: "0", overflow: "hidden", pointerEvents: "none" });
  layer.append(strip);

  const offset = () => term.buffer.active.viewportY;
  let last = offset();
  let enabled = true;
  let slide: Slide | undefined;
  let pending: { direction: number; before?: string[]; alternate: boolean; pace: number } | undefined;
  let timeout: number;
  let lastWheel = 0, lastDirection = 0, stepStart = 0;

  function stop() {
    slide?.animation.cancel();
    slide = undefined;
    layer.remove();
  }
  function reset() {
    lastWheel = 0;
    if (!pending && !slide && !strip.width) return;
    pending = undefined;
    clearTimeout(timeout);
    stop();
    strip.width = 0;
  }
  function eligible() {
    return enabled && allowed.matches && grid.isConnected && !document.hidden &&
      !term.hasSelection() && !term.scrollbar.isDragging &&
      !grid.querySelector(".terminalImages > *, .ime-preedit:not(:empty)");
  }

  // The engine handles wheel in capture phase on this same element first.
  // The VT may already have moved, but the canvas still holds the last paint.
  grid.addEventListener("wheel", (event) => {
    if (!event.deltaY || event.ctrlKey || event.metaKey || event.buttons || !ctx ||
        !eligible() || !source.height || source.width * source.height > 8_000_000)
      return reset();
    const alternate = term.wasmTerm.isAlternateScreen();
    const tracking = term.hasMouseTracking();
    if (alternate && (term.options.disableStdin || (event.shiftKey && tracking))) return reset();
    const remote = alternate || (tracking && !event.shiftKey && !term.options.disableStdin);
    const direction = Math.sign(event.deltaY);
    // A trackpad can spend several events accumulating one integer VT row.
    // Spread the next row over that measured interval instead of stopping
    // between steps. Never delay the first paint to collect more events.
    const now = performance.now();
    const fine = !remote && event.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
      Math.abs(event.deltaY) < term.renderer.getMetrics().height;
    if (!fine || !lastWheel || now - lastWheel > 100 || direction !== lastDirection)
      stepStart = now;
    lastDirection = direction;
    lastWheel = fine ? now : 0;
    if (!remote && last === offset()) {
      if (slide && direction !== Math.sign(slide.delta)) reset();
      return;
    }
    if (pending && pending.direction === direction && pending.alternate === alternate) return;
    const before = remote ? captureRows(term) : undefined;
    if (remote && !before) return reset();
    pending = { direction, before, alternate, pace: Math.min(100, now - stepStart) };
    stepStart = now;
    clearTimeout(timeout);
    timeout = window.setTimeout(reset, 320);
    if (!slide) {
      if (strip.width !== source.width) strip.width = source.width;
      if (strip.height !== source.height + 2 * margin()) strip.height = source.height + 2 * margin();
      ctx.drawImage(source, 0, margin());
    }
  }, { capture: true, passive: true });

  // Leave room on either side for a quick reversal. The backing store lives
  // only during the gesture, even if a TUI never responds to the wheel.
  function margin() {
    return Math.ceil(source.height / 3);
  }
  function move({ top, end, delta, fixedRight = 0 }: Region, pace: number) {
    if (!ctx || strip.width !== source.width || strip.height !== source.height + 2 * margin())
      return reset();
    const row = source.height / term.rows;
    const y = Math.round(top * row);
    const bottom = Math.round(end * row);
    const shift = Math.round(delta * row);
    let distance = shift;
    if (slide) {
      if (top !== slide.top || end !== slide.end || fixedRight !== slide.fixedRight) return reset();
      const progress = slide.animation.effect?.getComputedTiming().progress ?? 1;
      distance += Math.round(slide.distance * (1 - progress));
      // Follow a fast trackpad without queuing animations or accumulating lag.
      distance = Math.min(margin(), Math.max(-margin(), distance));
    }
    if (!distance || Math.abs(shift) > margin() ||
        Math.abs(distance) >= bottom - y) return reset();
    const origin = margin() + y;
    const edge = distance > 0 ? origin - distance : margin() + bottom;
    const size = Math.abs(distance);
    const w = source.width;
    ctx.drawImage(strip, 0, edge + shift, w, size, 0, edge, w, size);
    ctx.drawImage(source, 0, y, w, bottom - y, 0, origin, w, bottom - y);
    slide?.animation.cancel();
    const scale = parseFloat(source.style.height) / source.height;
    layer.style.top = y * scale + "px";
    layer.style.height = (bottom - y) * scale + "px";
    // Keep an application's right-hand rail on the authoritative canvas.
    strip.style.width = source.style.width;
    layer.style.width = (parseFloat(source.style.width) - fixedRight * term.renderer.getMetrics().width) + "px";
    strip.style.height = strip.height * scale + "px";
    if (!layer.isConnected) grid.append(layer);
    const at = (d: number) => ({ transform: `translateY(${(d - origin) * scale}px)` });
    clearTimeout(timeout);
    const single = Math.abs(delta) === 1;
    const animation = strip.animate([at(distance), at(0)], {
      duration: single ? Math.max(48, pace) : 76,
      easing: single && pace > 48 ? "linear" : "ease-out", fill: "both",
    });
    slide = { top, end, delta, fixedRight, animation, distance };
    animation.onfinish = () => {
      if (slide?.animation !== animation) return;
      stop();
      if (!pending) timeout = window.setTimeout(reset, 180);
    };
  }

  term.onRender(({ start, end }) => {
    const previous = last;
    last = offset();
    if (!pending) {
      if (slide && (last !== previous || !eligible() ||
          (start < slide.end && end >= slide.top))) reset();
      return;
    }
    const { alternate, direction, before, pace } = pending;
    if (!eligible() || alternate !== term.wasmTerm.isAlternateScreen()) return reset();
    const region = before ? scrollRegion(before, captureRows(term), direction)
      : { top: 0, end: term.rows, delta: last - previous };
    if (!region || !region.delta) return;
    pending = undefined;
    if (Math.sign(region.delta) !== direction) return reset();
    move(region, pace);
  });
  term.onResize(reset);
  grid.addEventListener("pointerdown", reset, true);
  grid.addEventListener("pointermove", () => {
    if (slide || pending) reset();
  }, true);
  grid.addEventListener("keydown", reset, true);
  term.textarea.addEventListener("blur", reset);
  term.textarea.addEventListener("compositionstart", reset);
  return (value: boolean) => {
    enabled = value;
    if (!enabled) reset();
  };
}
