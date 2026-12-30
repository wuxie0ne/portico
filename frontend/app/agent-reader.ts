import type { ReaderPlace, ReaderTurn } from "../transport/reader.ts";
import { hasNotes, type Reading } from "../workspace/readings.ts";
import {
  extendsThread, outdatedNotes, pendingReceipt, readerPage, sameReply, trackCopy, unplacedNotes,
  type ConversationPage, type ConversationReading, type ConversationThread,
} from "../workspace/reader-thread.ts";
import { annotationReply } from "../workspace/reply-review.ts";
import { element } from "./dom.ts";
import { tr } from "./i18n.ts";
import { mountReader } from "./reader-frame.ts";
import { findKey } from "./shortcuts.ts";

type Snapshot = Reading & { thread: ConversationThread };

const openPanes = new Map<HTMLElement, () => void>();
let sequence = 0;

// Rebuilding the split tree normally unloads every nested iframe. Move a
// live reader aside inside the same document for that synchronous operation.
// An older browser gets a fresh sandbox with the last acknowledged draft.
export function preserveAgentReaders() {
  if (!openPanes.size) return;
  const moves = new Map<HTMLElement, HTMLIFrameElement>();
  const shelf = document.createElement("div");
  const move = (Element.prototype as Element & {
    moveBefore?: (node: Node, child: Node | null) => void;
  }).moveBefore;
  shelf.hidden = true;
  for (const panel of openPanes.keys()) {
    const frame = panel.querySelector("iframe");
    if (!frame?.isConnected) continue;
    moves.set(panel, frame);
    if (move) {
      if (!shelf.isConnected) document.body.append(shelf);
      move.call(shelf, frame, null);
    }
  }
  return () => {
    for (const [panel, frame] of moves) {
      if (!panel.isConnected || !openPanes.has(panel)) continue;
      if (move && frame.parentNode === shelf) move.call(panel, frame, null);
      else openPanes.get(panel)?.();
    }
    shelf.remove();
  };
}

interface ReaderActions {
  append(text: string, previous?: string): boolean;
  ended(): boolean;
  copy(text: string): void;
  focus(): void;
  revealChat(): void;
  hideChat(): void;
  readTurn(confirmed?: boolean): ReaderPlace | undefined;
  goToTurn(point: ReaderPlace): void;
}

// The first answer stays readable in chat while a single sandbox warms.
// Later answers travel on that same channel. Earlier blocks are immutable.
export function agentReader(
  history: HTMLElement, top: HTMLElement, state: ConversationReading, actions: ReaderActions,
) {
  const mode = element("div", "", top);
  mode.className = "agentView";
  mode.role = "radiogroup";
  const group = "agent-view-" + ++sequence;
  function option(value: string, name: string) {
    const row = element("label", "", mode);
    const input: HTMLInputElement = element("input", "", row);
    input.type = "radio";
    input.name = group;
    input.value = value;
    const caption = element("span", name, row);
    return { input, caption };
  }
  const plain = option("chat", tr("普通对话"));
  const annotated = option("plannotator", "Plannotator");
  const bar = element("div", "", history);
  bar.className = "agentReadingBar";
  const status = element("span", "", bar);
  const buttons = element("div", "", bar);
  const newer = element("button", "", buttons);
  newer.onclick = () => {
    if (canRefresh()) replace(true);
    else chat();
  };
  const action = element("button", "", buttons);
  const paper = element("div", "", history);
  paper.className = "agentReading";
  let controller: AbortController | undefined;
  let finish: (item: Snapshot) => void;
  let update: ReturnType<typeof mountReader>;
  let delivered = false;
  let ready = false;
  let failed = false;
  let streaming = false;
  let held = false;
  let stale = false;
  let retained = false;
  let preview = false;
  let proposed: ConversationThread | undefined;
  let page: ConversationPage | undefined;
  let tail: ReaderTurn | undefined;
  let posted: unknown[] | undefined;
  let jump: ReaderPlace | undefined;
  let messages: Parameters<typeof readerPage>[0] = [];
  let busy = false;
  let truncated = false;
  let summary: number | undefined;
  let hostTurn: number | undefined;
  const scroll = history.querySelector<HTMLElement>(".agentScroll")!;
  const label = (node: HTMLElement, text: string) => {
    if (node.textContent !== text) node.textContent = text;
  };

  function controls() {
    const item = state.snapshot;
    const pending = item?.draft.pending;
    const count = item?.draft.annotations.length;
    const notes = unplacedNotes(state);
    const changed = outdatedNotes(state);
    const show = state.enabled && ready && !held;
    const wasReading = history.classList.contains("readingAnswer");
    history.classList.toggle("readingAnswer", !!show);
    if (wasReading && !show) {
      update?.({ find: false });
      actions.revealChat();
    }
    if (!wasReading && show) actions.hideChat();
    paper.hidden = !state.enabled || held || failed;
    if (show && jump) {
      if (!stale && !truncated && !proposed && !pending) update?.({ place: jump });
      jump = undefined;
    }
    // The unfinished first comment has its own Resume action in the
    // document. Resizing the frame on its first keystroke reflows all code.
    bar.hidden = !changed && (!state.enabled || (!busy && !item && !failed) ||
      (show && !stale && !state.appended && (!notes || !count)));
    bar.classList.toggle("outdated", changed);
    let message = busy ? "生成中，完成后可批注" : "正在打开审阅器…";
    const retry = failed && state.enabled;
    if (retry) message = "Plannotator 加载失败，可继续使用普通对话";
    else if (changed) message = "草稿仍含旧批注";
    else if (held && !busy) message = "回复已完成";
    else if (stale) message = item && hasNotes(item) ? "历史记录已变化，保留了批注原文" : "早期内容已变化，暂时保留本页";
    else if (show && !notes) message = "消息草稿中已包含批注";
    else if (show) message = state.appended ? "还有批注未加入草稿" : "批注反馈";
    newer.hidden = !show || !stale || !!proposed;
    label(newer, tr(canRefresh() ? "载入最新内容" : "查看最新对话"));
    label(status, tr(message) + (show && !state.appended && notes && count && !stale ? " · " + count : ""));
    const ended = actions.ended();
    action.hidden = !retry && ((!changed && !held && (!show || !notes)) || (ended && !count && !pending && !held));
    label(action, tr(retry ? "重试" : changed && !pending && !count ? "移除旧批注" : !show ? "用 Plannotator 批注" :
      pending ? "继续编辑草稿" : ended ? "复制反馈" : state.appended ? "更新草稿中的批注" : "追加到草稿"));
  }

  function close() {
    openPanes.delete(paper);
    controller?.abort();
    controller = update = tail = proposed = jump = posted = undefined;
    delivered = ready = failed = held = streaming = stale = retained = preview = false;
  }

  function rememberPosition() {
    if (!state.snapshot) return;
    const { scrollTop, anchor, following, place } = state.snapshot.draft;
    // Do not reuse block indices when an unpinned prefix may have moved.
    state.position = state.snapshot.thread.truncated && !hasNotes(state.snapshot)
      ? undefined : { scrollTop, anchor, following, place };
  }

  function open() {
    controller = new AbortController();
    openPanes.set(paper, () => {
      rememberPosition();
      close();
      sync();
    });
    const loading = new Promise<Snapshot>(resolve => { finish = resolve; });
    update = mountReader(paper, controller.signal, {
      waitForAnswer: true, name: tr("Agent 回复"),
      load: async () => {
        const { text, draft, thread } = await loading;
        return { text, draft, thread };
      },
      mounted() {
        update?.({ findKey: findKey() });
        // A reader who scrolled up or selected text decides when to leave it.
        const selection = document.getSelection();
        const inspecting = !!history.parentElement?.querySelector(".conversationFind:not([hidden])") ||
          (!!selection && !selection.isCollapsed && selection.containsNode(scroll, true));
        const above = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight >= 28;
        held = !!state.enabled && ((streaming && above) || ((streaming || busy) && inspecting));
        // A deliberate switch while reading a previous answer needs no
        // second click. Recheck the passage after the frame has loaded.
        if (!held && (jump || (streaming && !state.position))) takePassage();
        ready = true;
        sync();
      },
      failed() {
        rememberPosition();
        ready = held = false;
        failed = true;
        controls();
      },
      focused() {
        // The binding can change on the settings page between visits.
        update?.({ findKey: findKey() });
        actions.focus();
      },
      layout(left, right) {
        const pane = history.parentElement;
        pane?.style.setProperty("--reader-left", left + "px");
        pane?.style.setProperty("--reader-right", right + "px");
      },
      replaced(accepted) {
        if (!proposed || !state.snapshot) return;
        if (accepted) {
          state.snapshot.thread = proposed;
          state.position = undefined;
          tail = undefined;
          stale = preview = false;
        }
        retained = !accepted;
        proposed = undefined;
        sync();
      },
      scroll(scrollTop, { anchor, following, place }) {
        if (state.snapshot) Object.assign(state.snapshot.draft, { scrollTop, anchor, following, place });
      },
      update(draft) {
        if (!state.snapshot) return;
        state.snapshot.draft = draft;
        retireSentNotes();
        if (stale && !hasNotes(state.snapshot)) sync();
        else controls();
      },
    });
  }

  function canRefresh() {
    return ready && !busy && !!state.snapshot && !hasNotes(state.snapshot) && !!page?.turns.length;
  }

  function replace(explicit: boolean) {
    if (!page || proposed) return;
    proposed = { turns: page.turns, truncated, turnOffset: page.turnOffset };
    update?.({ replace: proposed, explicit });
  }

  function retireSentNotes() {
    const receipt = ready ? pendingReceipt(state) : undefined;
    if (receipt && receipt !== posted) update?.({ received: receipt });
    posted = receipt;
  }

  function sync() {
    const chosen = state.enabled ? annotated : plain;
    if (!chosen.input.checked) chosen.input.checked = true;
    label(plain.caption, tr("普通对话"));
    mode.setAttribute("aria-label", tr("对话视图"));
    retireSentNotes();
    if (!state.enabled) return controls();
    if (!page) page = readerPage(messages, busy, truncated, summary, hostTurn);
    let item = state.snapshot;
    if (item && messages.length) stale = !extendsThread(item.thread, page);
    const hasAnswer = !item && page.turns.some(t => t.answer);
    if (!controller && (page.live?.answer || item || hasAnswer)) open();
    // A returning pane can learn that the agent is busy before its first
    // history snapshot arrives. Nothing has streamed into that pane yet.
    if (busy && messages.length && !delivered && !item && !hasAnswer) streaming = true;
    if (hasAnswer) {
      // The first trim can happen while this tab is closed. The same
      // block number may now belong to a completely different reply.
      if (truncated) state.position = undefined;
      const name = tr("Agent 回复");
      const thread = { turns: page.turns, truncated, turnOffset: page.turnOffset };
      item = state.snapshot = {
        text: "", name, source: name, thread,
        draft: { annotations: [], feedback: "", scrollTop: 0, ...state.position },
      };
    }
    if (item && !delivered) {
      item.thread.restore = state.position !== undefined || item.draft.scrollTop > 0;
      delivered = true;
      finish(item);
    } else if (item && ready && messages.length && !proposed) {
      // The host can trim the prefix on every incoming chunk. Keep one
      // channel, and reconcile the retained window once the turn settles.
      if (stale) {
        if (canRefresh() && !retained && item.draft.following !== false) replace(false);
        else {
          const next = page.live ?? (tail ? page.turns.at(-1) : undefined);
          if (!sameReply(next, tail) || preview !== !busy) {
            preview = !busy;
            tail = next;
            update?.({ live: tail, preview });
          }
        }
        return controls();
      }
      const append = page.turns.slice(item.thread.turns.length);
      if (append.length || preview || !sameReply(page.live, tail)) {
        preview = false;
        update?.({ append, live: page.live });
        item.thread.turns = page.turns;
        tail = page.live;
      }
    }
    controls();
  }

  function chat() {
    jump = undefined;
    held = false;
    state.enabled = false;
    if (failed || !delivered) close();
    sync();
  }
  plain.input.onchange = () => {
    const point = ready && !stale && !held && !truncated && !proposed
      ? state.snapshot?.draft.place : undefined;
    chat();
    if (point) actions.goToTurn(point);
  };
  function takePassage(confirmed = false) {
    if (!truncated && messages.length) jump = actions.readTurn(confirmed);
  }
  annotated.input.onchange = () => {
    if (failed) close();
    takePassage();
    state.enabled = true;
    sync();
    if (stale && canRefresh()) replace(true);
  };
  action.onclick = () => {
    if (failed && state.enabled) {
      close();
      sync();
      return;
    }
    const item = state.snapshot;
    if (outdatedNotes(state)) {
      if (!item?.draft.annotations.length && !item?.draft.pending) {
        if (actions.append("", state.appended)) state.appended = state.detached = state.staged = undefined;
        sync();
        return;
      }
      if (!state.enabled) {
        state.enabled = true;
        sync();
        return;
      }
    }
    if (!item || !ready || !state.enabled) return;
    if (held) {
      // A pointer click can arrive before the browser clears the selection.
      takePassage(true);
      held = false;
      controls();
      return;
    }
    if (item.draft.pending) {
      update?.({ resume: true });
      return;
    }
    const text = annotationReply(item, "");
    if (text && actions.ended()) return actions.copy(text);
    if (text && actions.append(text, state.appended)) {
      state.detached = undefined;
      state.appended = text;
      state.staged = item.draft.annotations;
    }
    sync();
  };
  return {
    chat,
    find: () => update?.({ find: true }),
    showing: () => history.classList.contains("readingAnswer"),
    edited(text: string) {
      if (trackCopy(state, text)) controls();
    },
    dispose() {
      close();
      if (state.snapshot) {
        rememberPosition();
        if (!hasNotes(state.snapshot)) state.snapshot = undefined;
      }
    },
    render(rows: typeof messages, running: boolean, clipped: boolean, summarizing?: number, turn?: number) {
      messages = rows;
      busy = running;
      truncated = clipped;
      summary = summarizing;
      hostTurn = turn;
      page = undefined;
      sync();
    },
  };
}
