import { hasNotes, type Reading } from "../workspace/readings.ts";
import { annotationReply } from "../workspace/reply-review.ts";
import { element } from "./dom.ts";
import { tr } from "./i18n.ts";
import { mountReader } from "./reader-frame.ts";

interface Answer {
  text: string;
  turn: number;
}
export interface ConversationReading {
  enabled?: boolean;
  snapshot?: Reading & Answer;
  appended?: string;
}

export function unplacedNotes(state?: ConversationReading) {
  const item = state?.snapshot;
  return !!item && hasNotes(item) && (!!item.draft.pending || annotationReply(item) !== state.appended);
}

// The transcript stays live until the sandbox acknowledges a stable answer.
// Warm one reader while the agent writes, without parsing each token twice.
export function agentReader(
  history: HTMLElement, before: HTMLElement, state: ConversationReading,
  append: (text: string) => boolean,
) {
  const mode = document.createElement("select");
  mode.className = "agentView";
  mode.add(new Option("", "chat"));
  mode.add(new Option("Plannotator", "plannotator"));
  before.before(mode);
  const bar = element("div", "", history);
  bar.className = "agentReadingBar";
  const status = element("span", "", bar);
  const action = element("button", "", bar);
  const paper = element("div", "", history);
  paper.className = "agentReading";
  let controller: AbortController | undefined;
  let finish: (item: Reading) => void;
  let delivered = false;
  let ready = false;
  let failed = false;
  let latest: Answer | undefined;
  let live = false;
  let streaming = false;
  let hasText = false;
  let held = false;
  const scroll = history.querySelector<HTMLElement>(".agentScroll");
  const label = (node: HTMLElement, text: string) => {
    if (node.textContent !== text) node.textContent = text;
  };

  function controls() {
    const item = state.snapshot;
    const pending = item?.draft.pending;
    const notes = unplacedNotes(state);
    const show = state.enabled && ready && !held;
    history.classList.toggle("readingAnswer", !!show);
    paper.hidden = !state.enabled || held;
    bar.hidden = !state.enabled || (!live && !latest && !item && !failed) ||
      (show && !notes && !state.appended);
    let message = live ? "生成中，完成后可批注" : "正在打开审阅器…";
    if (failed) message = "审阅器加载失败，请重新打开文档";
    else if (held) message = "回复已完成";
    else if (show && !notes) message = "已追加到草稿，尚未发送";
    else if (show) message = live || (latest && item.turn !== latest.turn) ? "上一轮的批注" : "Agent 回复";
    label(status, tr(message));
    action.hidden = !held && (!show || !notes);
    label(action, tr(held ? "用 Plannotator 批注" : pending ? "继续编辑草稿" : "追加到草稿"));
  }

  function close() {
    controller?.abort();
    controller = undefined;
    delivered = ready = failed = held = streaming = false;
  }

  function open(resumePending = false) {
    controller = new AbortController();
    const loading = new Promise<Reading>(resolve => { finish = resolve; });
    mountReader(paper, controller.signal, {
      waitForAnswer: true, name: tr("Agent 回复"),
      load: async () => {
        const { text, draft } = await loading;
        return { text, draft, resumePending };
      },
      mounted() {
        // A reader who scrolled up or selected text decides when to leave it.
        const selection = document.getSelection();
        held = state.enabled && streaming && (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight >= 28 ||
          (!selection?.isCollapsed && selection?.containsNode(scroll, true)));
        ready = true;
        controls();
      },
      failed() { failed = true; controls(); },
      scroll(top) { if (state.snapshot) state.snapshot.draft.scrollTop = top; },
      update(draft) {
        if (!state.snapshot) return;
        state.snapshot.draft = draft;
        controls();
      },
    });
  }

  function sync() {
    const value = state.enabled ? "plannotator" : "chat";
    if (mode.value !== value) mode.value = value;
    label(mode.options[0], tr("普通对话"));
    mode.setAttribute("aria-label", tr("对话视图"));
    if (state.enabled) {
      const item = state.snapshot;
      if (item && (live || (latest && (item.turn !== latest.turn || item.text !== latest.text))) &&
          !unplacedNotes(state)) {
        close();
        state.snapshot = undefined;
        state.appended = undefined;
      }
      // Leave the connection free for the first ACP text on a cold cache.
      if (!controller && (hasText || state.snapshot)) open();
      if (live && !delivered) streaming = true;
      if (!state.snapshot && latest) {
        const name = tr("Agent 回复");
        state.snapshot = { ...latest, name, source: name, draft: { annotations: [], feedback: "", scrollTop: 0 } };
      }
      if (state.snapshot && !delivered) {
        delivered = true;
        finish(state.snapshot);
      }
    }
    controls();
  }

  function chat() {
    held = false;
    state.enabled = false;
    if (failed || !delivered) close();
    sync();
  }
  mode.onchange = () => {
    if (mode.value === "chat") return chat();
    state.enabled = true;
    sync();
  };
  action.onclick = () => {
    const item = state.snapshot;
    if (!item || !ready || !state.enabled) return;
    if (held) {
      held = false;
      controls();
      return;
    }
    if (item.draft.pending) {
      close();
      open(true);
      sync();
      return;
    }
    const text = annotationReply(item);
    if (text && append(text)) state.appended = text;
    sync();
  };
  return {
    chat, dispose: close,
    render(messages: { kind: string; text: string; child?: unknown }[], turn: number, busy: boolean) {
      live = busy;
      latest = undefined;
      hasText = false;
      if (messages.length) {
        const blocks: string[] = [];
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          if (m.child) continue;
          if (m.kind === "user") break;
          if (m.kind !== "agent" || !m.text.trim()) continue;
          hasText = true;
          if (busy) break;
          blocks.push(m.text);
        }
        if (blocks.length) latest = { text: blocks.reverse().join("\n\n"), turn };
      }
      sync();
    },
  };
}
