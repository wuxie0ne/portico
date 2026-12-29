import { useLayoutEffect, useRef } from "react";
import type { ReaderPlace, ReaderPosition, ReaderThread } from "../frontend/transport/reader.ts";
import { livePoint, restorePassage, type Conversation } from "./conversation.tsx";

// The viewer wraps lists and code fences. Positions refer to its stable
// block IDs rather than the wrapper indices or the previous line wrapping.
function firstVisible(elements: NodeListOf<HTMLElement>, top: number) {
  let start = 0, end = elements.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (elements[mid].getBoundingClientRect().bottom <= top) start = mid + 1;
    else end = mid;
  }
  return elements[start];
}

function place(viewport: HTMLElement, position: ReaderPosition, live: HTMLElement | undefined) {
  const { scrollTop, anchor, following } = position;
  const block = anchor ? viewport.querySelector('[data-block-id="' + CSS.escape(anchor.block) + '"]') : live;
  const top = anchor?.top ?? position.place?.top;
  if (following) viewport.scrollTop = viewport.scrollHeight;
  else if (block?.isConnected && top !== undefined) {
    const offset = block.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    if (Math.abs(offset - top) >= 1) viewport.scrollTop += offset - top;
  } else viewport.scrollTop = scrollTop;
}

// Keep scroll updates out of React. Even toggling the Latest button via
// state would re-render a long document on the first wheel event.
export function useReadingPosition(
  viewport: HTMLElement | null, ready: boolean, thread: ReaderThread | undefined,
  book: Conversation | undefined, draft: ReaderPosition, report: (position: ReaderPosition) => void,
) {
  const latest = useRef<HTMLButtonElement>(null);
  const saved = useRef<ReaderPosition>({ scrollTop: 0 });
  const blocks = useRef<NodeListOf<HTMLElement>>(null);
  const lines = useRef<NodeListOf<HTMLElement>>(null);
  const live = useRef<HTMLElement>(undefined);
  const resume = useRef<ReaderPosition["place"]>(undefined);
  const current = useRef(book);
  useLayoutEffect(() => {
    current.current = book;
    lines.current = null;
    if (viewport && book && ready) blocks.current = viewport.querySelectorAll("[data-doc-text-root] [data-block-id]");
  }, [book, viewport, ready]);

  function remember(el: HTMLElement) {
    const scrollTop = el.scrollTop;
    const point: ReaderPosition = { scrollTop };
    live.current = undefined;
    const conversation = current.current;
    if (conversation) {
      point.following = el.scrollHeight - scrollTop - el.clientHeight < 28;
      if (latest.current) latest.current.hidden = point.following;
      if (point.following) point.place = { section: conversation.sections.length, following: true };
      else if (!scrollTop) point.place = { section: 1 };
      else if (blocks.current) {
        const top = el.getBoundingClientRect().top;
        const node = firstVisible(blocks.current, top);
        const block = node?.dataset.blockId;
        if (block) {
          point.anchor = { block, top: node.getBoundingClientRect().top - top };
          const owner = conversation.owners.get(block);
          if (owner) {
            const line = owner.section.header === owner.block ? undefined : owner.block.startLine;
            point.place = { section: owner.section.index, line, top: point.anchor.top };
          }
        } else if (conversation.sections.length < 256) {
          // The live renderer replaces only a suffix. Reuse the line index
          // while scrolling until we reach appended or replaced text.
          let marker = lines.current && firstVisible(lines.current, top);
          if (!marker?.isConnected && lines.current?.length !== 0) {
            lines.current = el.querySelectorAll(".readerLive [data-source-line]");
            marker = firstVisible(lines.current, top);
          }
          if (marker) {
            live.current = marker;
            point.place = livePoint(marker, top);
          }
        }
      }
    }
    saved.current = point;
    report(point);
  }

  useLayoutEffect(() => {
    if (!viewport || !ready) return;
    // A returning tab first mounts the completed replies. Don't follow
    // their end while waiting for the saved line of a streaming reply.
    if (thread?.restore && !thread.truncated && !draft.anchor && draft.place?.line)
      resume.current = draft.place;
    function align(el: HTMLElement, point: ReaderPosition) {
      if (resume.current && current.current) {
        if (restorePassage(el, current.current, resume.current)) resume.current = undefined;
      } else place(el, point, live.current);
    }
    if (thread && !thread.restore && thread.turns.length > 1) {
      viewport.querySelector('[data-question="' + thread.turns.length + '"]')?.scrollIntoView();
    } else align(viewport, draft);
    remember(viewport);
    const page = viewport.querySelector("#readerPage");
    if (!thread || !page) return;
    const observer = new ResizeObserver(() => {
      if (!viewport.clientHeight || !viewport.clientWidth) return;
      // A plain-text stream may have no line markers yet. Check for the
      // first Markdown layout on resize, not on every wheel event.
      if (!lines.current?.length) lines.current = null;
      // A just-issued navigation or a user scroll can precede the scroll
      // event. Neither should be undone by an arriving chunk.
      const point = saved.current;
      if (viewport.scrollTop === point.scrollTop &&
          (!point.following || (document.getSelection()?.isCollapsed && !document.querySelector("[data-comment-popover]"))))
        align(viewport, point);
      remember(viewport);
    });
    observer.observe(page);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewport, thread, ready, draft, report]);

  function scroll(el: HTMLElement) {
    if (ready && el.clientHeight && el.scrollTop !== saved.current.scrollTop) {
      resume.current = undefined;
      remember(el);
    }
  }
  function visit(point: ReaderPlace) {
    if (!viewport || !book) return;
    // Live text is delivered separately from the initial document. Its
    // line markers may not exist until the next Markdown layout.
    resume.current = !restorePassage(viewport, book, point) && point.section === book.sections.length + 1
      ? point : undefined;
    remember(viewport);
  }
  return { latest, saved, scroll, visit };
}
