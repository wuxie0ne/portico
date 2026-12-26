import type { Terminal } from "../../static/ghostty-web.js";

// Sample only visible text while awaiting a wheel response. Never read pixels
// back from the GPU, scan scrollback or keep a transcript across gestures.
export function captureRows(term: Terminal): string[] | undefined {
  if (term.rows * term.cols > 32_768) return;
  const buffer = term.buffer.active;
  const first = buffer.viewportY;
  const lines: string[] = [];
  for (let i = 0; i < term.rows; i++) {
    const line = buffer.getLine(first + i);
    if (!line) return;
    lines.push(line.translateToString(false));
  }
  return lines;
}

// A TUI may replace an arbitrary rectangle. Animate only a single full-width
// band with a unique translation in the requested direction. Unchanged bars
// are excluded and the exposed strip must fit within the changed region.
export function scrollRegion(before: string[] | undefined, after: string[] | undefined, direction: number) {
  if (!before || !after || before.length !== after.length || !direction) return;
  // A TUI such as Pi can draw a scrollbar with a moving thumb in the
  // last cell. Keep that column on the live canvas, even during motion.
  const rail = (line: string) => line.endsWith("│") || line.endsWith("┃");
  const hasRail = (rows: string[]) => rows.some(line => line.endsWith("┃")) &&
    rows.filter(rail).length >= 4;
  const fixedRight = hasRail(after) || hasRail(before) ? 1 : 0;
  const textOnly = (line: string) =>
    (fixedRight && rail(line) ? line.slice(0, -1) : line).trimEnd();
  before = before.map(textOnly);
  after = after.map(textOnly);
  let top = 0, end = before.length;
  while (top < end && before[top] === after[top]) top++;
  while (end > top && before[end - 1] === after[end - 1]) end--;
  const height = end - top;
  let band;
  for (let step = 1; step <= Math.min(16, height / 2); step++) {
    const oldStart = direction > 0 ? top + step : top;
    const newStart = direction > 0 ? top : top + step;
    // The first or last line can also be an independently updated status.
    // Clip those boundaries, never skip a mismatch inside a candidate band.
    let start = 0, limit = height - step;
    if (height >= 8) {
      if (before[oldStart] !== after[newStart]) start++;
      if (before[oldStart + limit - 1] !== after[newStart + limit - 1]) limit--;
    }
    const anchors = new Set<string>();
    let i = start;
    for (; i < limit; i++) {
      const text = before[oldStart + i];
      if (text !== after[newStart + i]) break;
      if (text && anchors.size < 3) anchors.add(text);
    }
    if (i !== limit || anchors.size < 3) continue;
    if (band) return;
    band = { top: top + start, end: top + limit + step, delta: Math.sign(direction) * step, fixedRight };
  }
  return band;
}
