import type { ReaderPlace } from "../transport/reader.ts";
import { conversationTurns, type ReaderMessage } from "../workspace/reader-thread.ts";

// Keep only geometry for a bounded set of conversations in this page. An
// offset within the top visible block survives a change of pane width and
// messages appended in another tab. A trimmed history can reuse row indices.
interface Position {
  revision?: number;
  row: number;
  kind?: string;
  block?: number;
  item?: number;
  offset: number;
  rowOffset: number;
}

interface Transcript {
  revision?: number;
  truncated?: boolean;
  messages: readonly ReaderMessage[];
}

// Count source lines only when switching views. Separate assistant rows
// around a tool call are joined with a blank line in the reader.
function sections(messages: Transcript["messages"]) {
  return conversationTurns(messages, row => ({ row, next: 1, parts: [] as { row: number; line: number }[] }),
    (turn, row, text) => {
      turn.parts.push({ row, line: turn.next });
      for (let i = 0; i < text.length; i++) if (text[i] === "\n") turn.next++;
      turn.next += 2;
    });
}

const saved = new Map<string, Position>();
const mounted = new Set<() => (() => void) | undefined>();

export function forgetAgentPosition(key: string) {
  saved.delete(key);
}

// Read before detaching the layout, even if the last scroll event hasn't
// fired. Panes reused across a split may still need a new scroll offset.
export function saveAgentPositions() {
  const kept = Array.from(mounted, save => save());
  return () => kept.forEach(restore => restore?.());
}

function firstVisible(parent: Element, top: number) {
  const children = parent.children;
  let left = 0, right = children.length - 1;
  while (left < right) {
    const mid = (left + right) >> 1;
    if (children[mid].getBoundingClientRect().bottom <= top) left = mid + 1;
    else right = mid;
  }
  return left;
}

export function agentPosition(
  key: string, scroller: HTMLElement, feed: HTMLElement,
  following: () => boolean, update: () => void,
) {
  let pending = saved.get(key);
  let detail: Transcript | undefined;
  let jump: { row: Element; line?: number; offset: number; at: number; raw?: boolean } | undefined;
  let frame = 0;
  const body = (row: Element) => row.querySelector(".agentAnswer > div:first-child");

  function available(confirmed = false) {
    const selection = document.getSelection();
    return scroller.clientHeight && !scroller.closest(".readingAnswer") && !detail?.truncated &&
      detail?.messages.length === feed.childElementCount &&
      (confirmed || !selection || selection.isCollapsed || !selection.containsNode(scroller, true));
  }

  function passage(row: Element, top: number) {
    const content = body(row);
    if (!content?.childElementCount || content.getBoundingClientRect().bottom <= top) return;
    const block = firstVisible(content, top);
    const node = content.children[block];
    const item = node.matches("ol, ul") && node.childElementCount ? firstVisible(node, top) : undefined;
    return { block, item, anchor: item === undefined ? node : node.children[item] };
  }

  function readTurn(confirmed = false): ReaderPlace | undefined {
    if (!detail || !available(confirmed)) return;
    const turns = sections(detail.messages);
    if (!turns.length) return;
    if (following()) return { section: turns.length, following: true };
    const top = scroller.getBoundingClientRect().top;
    const row = firstVisible(feed, top);
    const index = turns.findLastIndex(turn => turn.row <= row);
    if (index < 0) return { section: 1 };
    const section = index + 1;
    const part = turns[index].parts.find(item => item.row === row);
    if (!part) return { section };
    const node = feed.children[row];
    const anchor = passage(node, top)?.anchor ?? node;
    const marker = anchor.matches("[data-source-line]") ? anchor : anchor.querySelector("[data-source-line]");
    const line = part.line + Number(marker?.getAttribute("data-source-line") || 1) - 1;
    return { section, line, top: anchor.getBoundingClientRect().top - top };
  }

  function align() {
    frame = 0;
    const target = jump;
    jump = undefined;
    if (!target || !available() || !feed.contains(target.row)) return;
    const { row, line, offset } = target;
    const content = line && body(row);
    let anchor = row;
    if (content && line) {
      for (const node of content.querySelectorAll<HTMLElement>("[data-source-line]")) {
        if (Number(node.dataset.sourceLine) > line) break;
        anchor = node;
      }
    }
    const rect = anchor.getBoundingClientRect();
    const y = Math.max(1 - rect.height, Math.min(scroller.clientHeight - 1, offset));
    scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top - y;
    // A just-revealed answer may still be plain text while Markdown loads.
    // Revisit it on its paint callback, unless the reader has moved on.
    if (line && !content) jump = { ...target, at: scroller.scrollTop, raw: true };
    update();
  }

  function goToTurn(point?: ReaderPlace) {
    if (!point || !detail || !available()) return;
    const turn = sections(detail.messages)[point.section - 1];
    if (!turn) return;
    cancel();
    if (point.following) {
      scroller.scrollTop = scroller.scrollHeight;
      update();
      return;
    }
    const line = point.line;
    const part = line && turn.parts.findLast(item => item.line <= line);
    jump = {
      row: feed.children[part ? part.row : turn.row],
      line: part && line ? line - part.line + 1 : undefined,
      offset: point.top ?? 0, at: scroller.scrollTop,
    };
    frame = requestAnimationFrame(align);
  }

  function place(point: Position) {
    if (!scroller.clientHeight) return;
    const row = feed.children[point.row] as HTMLElement;
    if (!row || row.dataset.kind !== point.kind) return;
    const block = point.block === undefined ? undefined : body(row)?.children[point.block];
    const anchor = point.item === undefined ? block : block?.children[point.item];
    const top = (anchor || row).getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += top - (anchor ? point.offset : point.rowOffset);
    update();
  }

  function save() {
    if (pending || !scroller.clientHeight || !feed.childElementCount) return;
    saved.delete(key);
    if (following()) return;
    const top = scroller.getBoundingClientRect().top;
    const index = firstVisible(feed, top);
    const row = feed.children[index] as HTMLElement;
    const rowOffset = row.getBoundingClientRect().top - top;
    const point: Position = { revision: detail?.revision, row: index, kind: row.dataset.kind, rowOffset, offset: rowOffset };
    const location = passage(row, top);
    if (location) {
      point.block = location.block;
      point.item = location.item;
      point.offset = location.anchor.getBoundingClientRect().top - top;
    }
    saved.set(key, point);
    if (saved.size > 64) saved.delete(saved.keys().next().value!);
    return () => { if (mounted.has(save)) place(point); };
  }

  function cancel() {
    jump = undefined;
    pending = undefined;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  mounted.add(save);
  return {
    cancel, readTurn, goToTurn,
    scrolled() {
      if (scroller.scrollTop !== jump?.at) cancel();
    },
    snapshot(next?: Transcript) {
      if (jump && next?.revision !== detail?.revision) cancel();
      detail = next;
      if (!detail) return;
      const revision = detail.revision;
      if (!pending) return;
      const row = feed.children[pending.row] as HTMLElement | undefined;
      if (!row || row.dataset.kind !== pending.kind ||
          (detail.truncated && (revision == null || revision !== pending.revision))) cancel();
    },
    restoring() {
      if (jump) {
        if (jump.raw && !body(jump.row)) return false;
        if (!frame) frame = requestAnimationFrame(align);
        return true;
      }
      if (!pending) return false;
      // The initial Markdown paints were queued while building this feed.
      // Resolve the anchor after those paints, before showing the next frame.
      if (!frame && feed.childElementCount) frame = requestAnimationFrame(() => {
        frame = 0;
        if (!pending || !scroller.clientHeight) return;
        const point = pending;
        pending = undefined;
        place(point);
      });
      return true;
    },
    dispose() {
      save();
      cancel();
      mounted.delete(save);
    },
  };
}
