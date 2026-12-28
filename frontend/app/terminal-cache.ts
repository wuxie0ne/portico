import { terminalNetwork } from "../terminal/network.ts";
import { samePane, type Target } from "../workspace/target.ts";
import { resumeDraft } from "./page-input.ts";
import { small } from "./workspace.ts";

let terminalCache;

export function initTerminalCache() {
  // A warm terminal keeps its socket, renderer and draft together. Timers,
  // output budgets and optional pixel previews all expire in this one place.
  const lifetime = 90_000;
  const live = new Map();
  const frames = new Map();
  const pixelLimit = 4_000_000;
  let cachedPixels = 0;

  // A cache eviction can make even a quick return wait for a new paint.
  // Cache only pixels against the exact in-memory target, never VT state.
  function takeFrame(target) {
    const frame = frames.get(target);
    if (!frame) return;
    clearTimeout(frame.timer);
    frames.delete(target);
    cachedPixels -= frame.pixels;
    if (Date.now() < frame.expires && frame.dpr === devicePixelRatio) return frame.preview;
  }
  function rememberFrame(p) {
    const source = p.term.grid?.querySelector("canvas");
    if (!source?.width || !source.height) return;
    // Share the pixel budget across previews. Scaling a bitmap twice makes
    // text hard to read while waiting for a fresh snapshot on a slow link.
    const target = p.target;
    takeFrame(target);
    const pixels = source.width * source.height;
    if (pixels > pixelLimit) return;
    while (frames.size >= (small.matches ? 1 : 4) || cachedPixels + pixels > pixelLimit)
      takeFrame(frames.keys().next().value);
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    canvas.style.width = source.style.width;
    canvas.style.height = source.style.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    try {
      ctx.drawImage(source, 0, 0);
    } catch {
      // A discarded canvas must not interrupt WebSocket processing.
      return;
    }
    const preview = document.createElement("div");
    preview.className = "parkedFrame";
    preview.setAttribute("aria-hidden", "true");
    preview.append(canvas);
    cachedPixels += pixels;
    frames.set(target, {
      preview, pixels, dpr: devicePixelRatio,
      expires: Date.now() + lifetime,
      timer: setTimeout(() => takeFrame(target), lifetime),
    });
  }

  function remove(panel) {
    const entry = live.get(panel);
    if (!entry) return false;
    clearTimeout(entry.timer);
    live.delete(panel);
    return true;
  }

  function drop(panel) {
    if (!remove(panel)) return false;
    panel.dispose();
    return true;
  }

  function evict(panel) {
    rememberFrame(panel);
    drop(panel);
  }

  function clearFrames(matches) {
    for (const target of frames.keys()) if (matches(target)) takeFrame(target);
  }

  function invalidate(matches: (target: Target) => boolean = () => true) {
    clearFrames(matches);
    for (const panel of live.keys()) if (matches(panel.target)) drop(panel);
  }

  function park(panel) {
    if (panel.draft.editingDraft()) resumeDraft.add(panel.target);
    else resumeDraft.delete(panel.target);
    // The next attach only restores 1,000 rows. Protect selections, searches
    // and scroll position from early eviction under heavy output.
    const preserveHistory = panel.term.hasSelection() ||
      panel.root.querySelector('[data-part="historyBottom"]:not([hidden]), .terminalFind:not([hidden])');
    panel.term.blur();
    panel.root.remove();
    panel.root.classList.remove("focused");
    live.set(panel, {
      timer: setTimeout(() => drop(panel), lifetime),
      exhausted: preserveHistory ? null : terminalNetwork.parkedBudget(panel.target.host),
    });
    panel.setParked(true);
  }

  function restore(target) {
    for (const panel of live.keys()) {
      if (!samePane(panel.target, target)) continue;
      if (!panel.reusable()) {
        drop(panel);
        return;
      }
      remove(panel);
      panel.target.label = target.label;
      panel.title();
      panel.setParked(false);
      return panel;
    }
  }

  function trim(previousCount) {
    // A quick return to a four-way split should restore every viewer.
    const limit = small.matches ? 1 : Math.max(3, previousCount);
    while (live.size > limit) evict(live.keys().next().value);
  }

  function retireOnOutput(panel, length) {
    const exhausted = live.get(panel)?.exhausted;
    if (!exhausted || !exhausted(panel.term.buffer.active.type, length) || !panel.reusable())
      return false;
    // Never skip bytes in a live VT parser. Retire the whole hidden viewer.
    evict(panel);
    return true;
  }

  terminalCache = {
    park, restore, drop, invalidate, trim, retireOnOutput, takeFrame, clearFrames,
    has: panel => live.has(panel),
    hasFrame: target => frames.has(target),
    [Symbol.iterator]: () => live.keys(),
  };
}

export { terminalCache };
