import type { Terminal } from "../../static/ghostty-web.js";

type Slide = { delta: number; animation: Animation; distance: number };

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
  let pending: { direction: number; pace: number } | undefined;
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
    // A remote redraw already costs a round trip. Never cover its confirmed
    // position with a delayed copy, even when it looks like a local scroll.
    if (term.wasmTerm.isAlternateScreen() ||
        (term.hasMouseTracking() && !event.shiftKey && !term.options.disableStdin))
      return reset();
    const direction = Math.sign(event.deltaY);
    // A trackpad can spend several events accumulating one integer VT row.
    // Spread the next row over that measured interval instead of stopping
    // between steps. Never delay the first paint to collect more events.
    const now = performance.now();
    const fine = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
      Math.abs(event.deltaY) < term.renderer.getMetrics().height;
    if (!fine || !lastWheel || now - lastWheel > 100 || direction !== lastDirection)
      stepStart = now;
    lastDirection = direction;
    lastWheel = fine ? now : 0;
    if (last === offset()) {
      if (slide && direction !== Math.sign(slide.delta)) reset();
      return;
    }
    if (pending?.direction === direction) return;
    pending = { direction, pace: Math.min(100, now - stepStart) };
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
  // only during the gesture.
  function margin() {
    return Math.ceil(source.height / 3);
  }
  function move(delta: number, pace: number) {
    if (!ctx || strip.width !== source.width || strip.height !== source.height + 2 * margin())
      return reset();
    const row = source.height / term.rows;
    const shift = Math.round(delta * row);
    let distance = shift;
    if (slide) {
      const progress = slide.animation.effect?.getComputedTiming().progress ?? 1;
      distance += Math.round(slide.distance * (1 - progress));
      // Follow a fast trackpad without queuing animations or accumulating lag.
      distance = Math.min(margin(), Math.max(-margin(), distance));
    }
    if (!distance || Math.abs(shift) > margin()) return reset();
    const origin = margin();
    const edge = distance > 0 ? origin - distance : origin + source.height;
    const size = Math.abs(distance);
    const w = source.width;
    ctx.drawImage(strip, 0, edge + shift, w, size, 0, edge, w, size);
    ctx.drawImage(source, 0, origin);
    slide?.animation.cancel();
    const scale = parseFloat(source.style.height) / source.height;
    layer.style.top = "0";
    layer.style.height = source.style.height;
    layer.style.width = strip.style.width = source.style.width;
    strip.style.height = strip.height * scale + "px";
    if (!layer.isConnected) grid.append(layer);
    const at = (d: number) => ({ transform: `translateY(${(d - origin) * scale}px)` });
    clearTimeout(timeout);
    const single = Math.abs(delta) === 1;
    const animation = strip.animate([at(distance), at(0)], {
      duration: single ? Math.max(48, pace) : 76,
      easing: single && pace > 48 ? "linear" : "ease-out", fill: "both",
    });
    slide = { delta, animation, distance };
    animation.onfinish = () => {
      if (slide?.animation !== animation) return;
      stop();
      if (!pending) timeout = window.setTimeout(reset, 180);
    };
  }

  term.onRender(() => {
    const delta = offset() - last;
    last += delta;
    if (!pending) {
      if (slide) reset();
      return;
    }
    if (!eligible() || term.wasmTerm.isAlternateScreen()) return reset();
    if (!delta) return;
    const { direction, pace } = pending;
    pending = undefined;
    if (Math.sign(delta) !== direction) return reset();
    move(delta, pace);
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
