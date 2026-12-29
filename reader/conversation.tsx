import { memo, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { indexQuestionBlocks } from "@plannotator/core/question-block";
import { agentAnswer } from "../frontend/app/agent-answer.ts";
import type { Annotation, Block } from "@plannotator/ui/types";
import { exportAnnotations, parseMarkdownToBlocks, selectionSourceLines } from "@plannotator/ui/utils/parser";
import type { ReaderChange, ReaderPlace, ReaderTurn } from "../frontend/transport/reader.ts";
import { readerMarkdown } from "../frontend/workspace/reader-markdown.ts";
import { annotationBody } from "../frontend/workspace/reply-review.ts";

interface Section extends ReaderTurn {
  index: number;
  header: Block;
  blocks: Block[];
}

export interface Conversation {
  sections: Section[];
  blocks: Block[];
  owners: Map<string, { section: Section; block: Block }>;
  markdown: string;
}

// Parse replies separately. An unterminated fence or a link definition in
// one answer cannot affect its neighbours. Keep previous block identities
// (and their marks) while assigning unique IDs across the whole viewer.
export function extend(previous: Conversation | undefined, turns: ReaderTurn[]): Conversation {
  const sections = previous?.sections.slice() ?? [];
  const blocks = previous?.blocks.slice() ?? [];
  const owners = new Map(previous?.owners);
  let markdown = previous?.markdown ?? "";
  for (const turn of turns) {
    const header: Block = {
      type: "directive", content: "", id: "block-" + blocks.length,
      startLine: 1, order: blocks.length + 1,
    };
    const section = { ...turn, index: sections.length + 1, header, blocks: [] as Block[] };
    sections.push(section);
    blocks.push(header);
    owners.set(header.id, { section, block: header });
    for (const part of parseMarkdownToBlocks(readerMarkdown(turn.answer))) {
      const block = { ...part, id: "block-" + blocks.length, order: blocks.length + 1 };
      blocks.push(block);
      section.blocks.push(block);
      owners.set(block.id, { section, block });
    }
    markdown += (markdown ? "\n\n" : "") + turn.answer;
  }
  return { sections, blocks, owners, markdown };
}

function source(origin: ReaderTurn["origin"], zh: boolean) {
  if (origin === "assignment") return zh ? "收到的委派" : "Assigned work";
  if (origin === "summary") return zh ? "报告汇总" : "Report summary";
}

export function turnTitle(section: ReaderTurn, zh: boolean) {
  const label = source(section.origin, zh);
  if (label) return label;
  const prompt = section.prompt.trim().split("\n", 1)[0];
  const snippet = Array.from(prompt.slice(0, 130));
  return snippet.length > 64 ? snippet.slice(0, 64).join("") + "…" :
    prompt || (zh ? "较早的回复" : "Earlier reply");
}

interface ConversationNote extends Annotation {
  throughBlock?: string;
}

// A selection may legitimately cross a question. The viewer omits the
// question itself from the quote and stores only the first block's id.
export function spanOf(viewport: HTMLElement, note: Annotation): ConversationNote {
  const marks = viewport.querySelectorAll('[data-highlight-id="' + CSS.escape(note.id) + '"]');
  const end = marks[marks.length - 1]?.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
  return end && end !== note.blockId ? { ...note, throughBlock: end } : note;
}

// The viewer disambiguates repeated questions across all turns, while the
// exporter numbers them within one reply. Match by block, preserving the
// original key in the viewer and in the draft used for delivery receipts.
function replyAnswers(blocks: Block[], annotations: Annotation[]) {
  if (!annotations.some(note => note.questionAnswer)) return annotations;
  const keys = new Map(indexQuestionBlocks(blocks).map(q => [q.blockId, q.question.key]));
  return annotations.map(note => {
    const key = keys.get(note.blockId);
    const answer = note.questionAnswer;
    return answer && key && answer.key !== key ? { ...note, questionAnswer: { ...answer, key } } : note;
  });
}

// The opening line doubles as the next turn's title. Keep the reviewer's
// words first, with a separate quoted source. Structured feedback such as
// questions, labels, diagrams and threads needs Plannotator's full exporter.
function plainComment(note: ConversationNote) {
  return (note.type === "COMMENT" || note.type === "GLOBAL_COMMENT") && !!note.text &&
    !note.isQuickLabel && !note.questionAnswer && !note.inReplyTo && !note.diagramAnchor &&
    !note.images?.length && !note.diffContext && !note.elementContext && !note.imageRegion;
}

function commentText(note: ConversationNote, section: Section | undefined, label: string, zh: boolean) {
  if (note.type === "GLOBAL_COMMENT") return (zh ? "总体批注 · " : "Global comment · ") + note.text;
  const ids = note.throughBlock ? [note.blockId, note.throughBlock] : [note.blockId];
  const lines = section && selectionSourceLines(section.blocks, ids, note.originalText, note.startOffset);
  if (lines) {
    const single = lines.lineStart === lines.lineEnd;
    const range = single ? lines.lineStart : lines.lineStart + "–" + lines.lineEnd;
    label += " · " + (zh ? "第 " + range + " 行" : (single ? "line " : "lines ") + range);
  }
  const quote = note.originalText.replace(/\r?\n/g, "\n> ");
  return (zh ? "批注 · " : "Comment · ") + note.text + "\n> " + label +
    (zh ? "「" + quote + "」" : " “" + quote + "”");
}

export function conversationFeedback(book: Conversation, notes: ConversationNote[], name: string, zh: boolean) {
  const groups = new Map<string, { first?: Section; last?: Section; annotations: ConversationNote[] }>();
  for (const annotation of notes) {
    const first = book.owners.get(annotation.blockId)?.section;
    const last = book.owners.get(annotation.throughBlock || annotation.blockId)?.section;
    const key = first?.index + "-" + last?.index;
    const group = groups.get(key) ?? { first, last, annotations: [] };
    group.annotations.push(annotation);
    groups.set(key, group);
  }
  const entries: string[] = [];
  const sorted = [...groups.values()].sort((a, b) => (a.first?.index ?? Infinity) - (b.first?.index ?? Infinity));
  for (const { first, last, annotations } of sorted) {
    const spans = first && last && first !== last;
    const blocks = spans ? [] : first?.blocks ?? book.blocks;
    const label = spans ? (zh ? "回复 " : "Replies ") + first.index + "–" + last.index
      : first && (zh ? "回复 " : "Reply ") + first.index + " · " + turnTitle(first, zh);
    if (annotations.every(plainComment) && (label || annotations.every(a => a.type === "GLOBAL_COMMENT"))) {
      annotations.sort((a, b) => (book.owners.get(a.blockId)?.block.order ?? 0) -
        (book.owners.get(b.blockId)?.block.order ?? 0) || a.startOffset - b.startOffset);
      annotations.forEach((note, i) => {
        const reference = i && first && !spans ? (zh ? "回复 " : "Reply ") + first.index : label || "";
        entries.push(commentText(note, spans ? undefined : first, reference, zh));
      });
      continue;
    }
    const feedback = exportAnnotations(blocks, replyAnswers(blocks, annotations), [], name, "document");
    const body = annotationBody(name, feedback);
    entries.push(label ? label + "\n\n" + body : body);
  }
  return entries.join("\n\n");
}

// Render only the header objects we created. A model-authored directive
// cannot impersonate a user message or create a navigation control.
export function promptCard(book: Conversation, block: Block, zh: boolean) {
  const item = book.owners.get(block.id)?.section;
  if (!item || item.header !== block) return;
  return <Question prompt={item.prompt} origin={item.origin} index={item.index} zh={zh}/>;
}

const Question = memo(function Question({ prompt, origin, index, zh }:
  Pick<ReaderTurn, "prompt" | "origin"> & { index: number; zh: boolean }) {
  // A submitted batch of annotations can itself be several screens long.
  // Keep both the opening words and a possible follow-up after the quotes.
  const long = prompt.length > 600 || prompt.split("\n", 9).length > 8;
  const summary = long ? Array.from(prompt.trim().replace(/\s+/g, " ")) : [];
  const preview = summary.length > 185
    ? summary.slice(0, 115).join("") + " … " + summary.slice(-65).join("")
    : summary.join("");
  return <div className="readerQuestion annotation-exclude" data-question={index}
      data-pinpoint-ignore="" data-annotation-exclude="">
    <span>{source(origin, zh) ?? (prompt ? (zh ? "我" : "You") : (zh ? "回复" : "Reply"))} · {index}</span>
    {prompt && <div dir="auto">{long ? <details data-prompt="">
      <summary>
        <bdi>{preview}</bdi>
        <span>{zh ? "展开完整提问" : "Show full message"}</span>
        <span>{zh ? "收起提问" : "Collapse message"}</span>
      </summary>
      <div>{prompt}</div>
    </details> : prompt}</div>}
  </div>;
});

export interface LiveHandle {
  receive: (change: ReaderChange) => void;
}

// Source lines are local to one answer, independent of live or final layout.
export function livePoint(el: HTMLElement, top: number): ReaderPlace {
  return {
    section: Number(el.closest<HTMLElement>(".readerLive")!.dataset.section),
    line: Number(el.dataset.sourceLine), top: el.getBoundingClientRect().top - top,
  };
}

export function livePassage(viewport: HTMLElement) {
  const { top, bottom } = viewport.getBoundingClientRect();
  const area = viewport.querySelector(".readerLive");
  if (!area || area.getBoundingClientRect().top > top) return;
  // When possible use a complete visible heading. It survives a change
  // in list wrapping and maps to an exact source line in both parsers.
  let first: ReaderPlace | undefined;
  for (const el of viewport.querySelectorAll<HTMLElement>(".readerLive [data-source-line]")) {
    const rect = el.getBoundingClientRect();
    if (rect.top > bottom) break;
    if (rect.bottom <= top || !rect.height) continue;
    if (rect.top > top && el.matches("h1,h2,h3,h4,h5,h6")) return livePoint(el, top);
    first ??= livePoint(el, top);
  }
  return first;
}

export function restorePassage(viewport: HTMLElement, book: Conversation, point: ReaderPlace) {
  const section = book.sections[point.section - 1];
  if (point.following) {
    viewport.scrollTop = viewport.scrollHeight;
    return true;
  }
  const { line } = point;
  const block = section && ((line && section.blocks.findLast(b => b.startLine <= line)) || section.header);
  const el = block ? viewport.querySelector('[data-block-id="' + block.id + '"]')
    : line ? viewport.querySelector(`.readerLive[data-section="${point.section}"] [data-source-line="${line}"]`)
    : viewport.querySelector(`.readerLive[data-section="${point.section}"] .readerQuestion`);
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  const offset = point.top !== undefined && point.top > -rect.height ? point.top : 12;
  viewport.scrollTop += rect.top - viewport.getBoundingClientRect().top - offset;
  return true;
}

const StreamingText = memo(function StreamingText({ answer, viewport }: { answer: string; viewport: HTMLElement }) {
  const row = useRef<HTMLDivElement>(null);
  const controller = useRef<ReturnType<typeof agentAnswer>>(null);
  useLayoutEffect(() => {
    // The sandbox owns its lazy module. Do not grant it access to the
    // application's script graph or relay rendered HTML between frames.
    controller.current = agentAnswer(row.current!, "", viewport, () => {}, () => import("../markdown.ts"), true);
    return () => controller.current?.dispose();
  }, [viewport]);
  useLayoutEffect(() => controller.current?.update(answer), [answer, viewport]);
  return <div className="readerStreamingText" ref={row}/>;
});

// No token re-renders the annotated document. If a passage is selected
// at the end of a turn, keep the original DOM and append later text below
// it until the user releases the selection.
export function LiveReply({ ref, index, zh, viewport, commit, outline }: {
  ref: Ref<LiveHandle>; index: number; zh: boolean; viewport: HTMLElement | null;
  commit: (turns: ReaderTurn[]) => void;
  outline: (labels: string[]) => void;
}) {
  const [visible, setVisible] = useState<ReaderTurn[]>([]);
  const [selected, setSelected] = useState(false);
  const queued = useRef<ReaderTurn[]>([]);
  const tail = useRef<ReaderTurn | undefined>(undefined);
  const preview = useRef(false);
  const area = useRef<HTMLDivElement>(null);
  const moved = useRef(-Infinity);
  const timer = useRef(0);
  useLayoutEffect(() => {
    if (!viewport) return;
    const note = () => { moved.current = performance.now(); };
    const track = () => {
      // Ignore the programmatic scroll to the bottom on every chunk.
      if (viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1) note();
    };
    viewport.addEventListener("scroll", track);
    viewport.addEventListener("wheel", note, { passive: true });
    viewport.addEventListener("touchmove", note, { passive: true });
    return () => {
      clearTimeout(timer.current);
      viewport.removeEventListener("scroll", track);
      viewport.removeEventListener("wheel", note);
      viewport.removeEventListener("touchmove", note);
    };
  }, [viewport]);

  function display() {
    if (queued.current.length) {
      clearTimeout(timer.current);
      const selection = document.getSelection();
      const held = !!(area.current && selection && !selection.isCollapsed && selection.containsNode(area.current, true));
      setSelected(held);
      // A long list can cost as much to lay out as several pages of prose.
      // Keep the final text readable while scrolling. Recheck the selection
      // at handoff in case it began during the pause.
      const wait = moved.current + 160 - performance.now();
      if (!held && wait > 0 && queued.current.some(({ answer }) =>
        answer.length >= 16384 || answer.split("\n", 257).length > 256)) {
        timer.current = window.setTimeout(display, Math.ceil(wait));
      } else if (!held) {
        commit(queued.current);
        queued.current = [];
      }
    }
    setVisible(tail.current ? [...queued.current, tail.current] : queued.current);
  }
  useImperativeHandle(ref, () => ({
    receive(change) {
      if (change.append?.length) queued.current = [...queued.current, ...change.append];
      preview.current = !!change.preview;
      tail.current = change.live;
      display();
    },
  }));
  useLayoutEffect(() => {
    if (!queued.current.length) return;
    document.addEventListener("selectionchange", display);
    return () => document.removeEventListener("selectionchange", display);
  });
  // Publish only changes to the question list. Sending the answer here
  // would force the surrounding reader through a render on every chunk.
  const last = visible.at(-1);
  useLayoutEffect(() => {
    outline(visible.map(turn => turnTitle(turn, zh)));
  }, [outline, zh, index, visible.length, last?.prompt, last?.origin]);
  const completed = selected
    ? zh ? "取消选区后可批注" : "Clear the selection to annotate"
    : zh ? "正在准备批注…" : "Preparing annotations…";
  return <div ref={area}>{viewport && visible.map((turn, i) =>
    <section className="readerLive" key={index + i} data-section={index + i}>
      <Question prompt={turn.prompt} origin={turn.origin} index={index + i} zh={zh}/>
      <StreamingText viewport={viewport} answer={turn.answer}/>
      <div className="readerProgress">{i < queued.current.length ? completed
        : preview.current ? zh ? "新回复预览" : "Preview of the latest reply"
        : zh ? "生成中，完成后可批注" : "Streaming · Annotate when complete"}</div>
    </section>)}</div>;
}
