import { $, element } from "./dom.ts";
import { setMessage, tr } from "./i18n.ts";
import { reply, snapshot, thread, threads, type Row, type Thread } from "../transport/inbox.ts";

let enabled = false;
let active: AbortController | undefined;
let selected = "";
const drafts = new Map<string, { words: string; revision: string; uncertain: boolean }>();
export const hasInboxWork = () => drafts.size > 0;

export function stopInbox(clear: boolean) {
  active?.abort();
  active = undefined;
  $("#inboxContent")?.remove();
  if (clear) {
    drafts.clear();
    selected = "";
    enabled = false;
  }
}

export function configureNativeInbox(value: boolean) {
  enabled = value;
  $("#plannotatorExternal").hidden = value;
  $("#plannotatorList").hidden = value;
}

export function showInbox() {
  if (enabled && !active) open(selected);
}

function title(row: Row) {
  return row.thread_name || row.subject || row.thread_id;
}

async function markdown(parent: HTMLElement, source: string, signal: AbortSignal) {
  const box = element("div", source, parent);
  box.className = "markdown";
  try {
    const { load } = await import("/editor.bundle.js");
    const lib = await load("review.md");
    if (signal.aborted) return;
    box.replaceChildren();
    lib.render(element("div", "", box), source, "", () => {});
    for (const link of box.querySelectorAll("a[data-project]")) link.removeAttribute("href");
  } catch {
    box.textContent = source;
  }
}

function open(id: string) {
  stopInbox(false);
  selected = id;
  $("#plannotatorList").hidden = true;
  active = new AbortController();
  const { signal } = active;
  const root = element("div", "", $("#plannotatorPane"));
  root.id = "inboxContent";
  const body = element("div", "", root);
  body.className = "inboxScroll";
  const status = element("small", "", root);
  status.setAttribute("role", "status");
  setMessage(status, "正在读取讨论…");
  $("#plannotatorBar").hidden = false;
  const back = $("#plannotatorBack");
  const reload = $("#plannotatorReload");
  back.hidden = !id;
  reload.disabled = back.disabled = false;
  back.onclick = () => { open(""); reload.focus(); };
  reload.onclick = () => open(id);
  $("#plannotatorIdentity").textContent = "Plannotator";
  $("#plannotatorOrigin").textContent = "";

  function list(rows: Row[]) {
    body.replaceChildren();
    if (!rows.length) setMessage(element("p", "", body), "暂无讨论");
    for (const row of rows) {
      const item = element("button", "", body);
      item.className = "inboxRow";
      element("small", [row.project.name, new Date(row.last_at).toLocaleString()].join(" · "), item);
      element("bdi", title(row), item);
      if (drafts.has(row.thread_id)) setMessage(element("small", "", item), "有未发送的回复");
      item.onclick = () => { open(row.thread_id); back.focus(); };
    }
  }

  async function discussion(t: Thread) {
    $("#plannotatorIdentity").textContent = title(t);
    $("#plannotatorOrigin").textContent = t.project.name;
    const renders: Promise<void>[] = [];
    for (const m of t.messages) {
      const card = element("div", "", body);
      card.className = "inboxCard";
      const author = m.author.name || m.author.host || m.author.kind;
      element("small", author + " · " + new Date(m.created_at).toLocaleString(), card);
      const source = element("div", "", card);
      source.dataset.quote = author;
      renders.push(markdown(source, m.own_words || m.body, signal));
      for (const file of m.attachments || []) {
        const details = element("details", "", card);
        element("summary", file.name, details);
        const content = element("div", "", details);
        content.dataset.quote = file.name + " @ " + file.sent_sha256.slice(0, 10);
        details.ontoggle = async () => {
          if (!details.open || content.hasChildNodes()) return;
          const note = element("small", "", content);
          setMessage(note, "正在读取讨论…");
          try {
            const text = await snapshot(file, signal);
            note.remove();
            if (file.kind === "markdown") await markdown(content, text, signal);
            else element("pre", text, content);
          } catch {
            setMessage(note, "无法读取发送时的附件");
          }
        };
      }
    }
    if (t.target) compose(t, root, body, status, signal);
    await Promise.all(renders);
    if (!signal.aborted && t.messages.length > 1) body.lastElementChild?.scrollIntoView({ block: "start" });
  }

  async function refresh() {
    try {
      const data = id ? await thread(id, signal) : await threads(signal);
      if (signal.aborted) return;
      status.hidden = true;
      if (Array.isArray(data)) list(data);
      else await discussion(data);
      let previous = Array.isArray(data) ? JSON.stringify(data) : "";
      async function check() {
        if (signal.aborted) return;
        if (!document.hidden && root.getClientRects().length && status.hidden) {
          try {
            const rows = await threads(signal);
            if (signal.aborted) return;
            if (!Array.isArray(data)) {
              const current = rows.find(row => row.thread_id === id);
              if (current && current.message_count !== data.messages.length) {
                setMessage(status, "讨论已更新，请刷新后查看");
                status.hidden = false;
              }
            } else if (previous !== JSON.stringify(rows)) {
              previous = JSON.stringify(rows);
              list(rows);
            }
          } catch {
            setMessage(status, "无法读取讨论，请刷新重试");
            status.hidden = false;
          }
        }
        if (!signal.aborted) window.setTimeout(check, 12000);
      }
      if (!signal.aborted) window.setTimeout(check, 12000);
    } catch {
      status.hidden = false;
      setMessage(status, "无法读取讨论，请刷新重试");
    }
  }
  void refresh();
}

function compose(t: Thread, root: HTMLElement, body: HTMLElement, status: HTMLElement, signal: AbortSignal) {
  const id = t.thread_id;
  const target = t.messages.find(m => m.id === t.target)!.author;
  const form = element("div", "", root);
  form.className = "inboxReply";
  const input = element("textarea", "", form);
  input.rows = 3;
  input.dataset.msgPlaceholder = input.dataset.msgAriaLabel = "回复或选中原文后引用";
  input.placeholder = tr(input.dataset.msgPlaceholder);
  input.setAttribute("aria-label", input.placeholder);
  const recipient = element("small", (target.name || target.host || target.kind) + " · ", form);
  setMessage(element("span", "", recipient), "发送可能唤醒 Agent");
  const quote = element("button", "", form);
  setMessage(quote, "引用选段");
  quote.hidden = true;
  const send = element("button", "", form);
  send.className = "primary";
  setMessage(send, "发送回复");
  let blocked = false;
  const draft = drafts.get(id) || { words: "", revision: t.revision, uncertain: false };
  input.value = draft.words;
  send.disabled = !draft.words.trim();
  if (draft.uncertain || draft.revision !== t.revision) {
    setMessage(status, "请核对最新讨论和收件人，避免重复发送");
    status.hidden = false;
  }
  input.oninput = () => {
    draft.words = input.value;
    if (draft.words) drafts.set(id, draft);
    else drafts.delete(id);
    send.disabled = blocked || !draft.words.trim();
  };
  let excerpt = "";
  document.addEventListener("selectionchange", () => {
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const source = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-quote]");
    if (document.activeElement === quote || signal.aborted) return;
    const text = selection?.toString().trim();
    excerpt = source && body.contains(source) && source.contains(selection?.focusNode ?? null) && text
      ? source.dataset.quote + "\n> " + text.replaceAll("\n", "\n> ") + "\n\n" : "";
    quote.hidden = !excerpt;
  }, { signal });
  quote.onmousedown = e => e.preventDefault();
  quote.onclick = () => {
    if (!excerpt) return;
    input.value += (input.value ? "\n\n" : "") + excerpt;
    input.dispatchEvent(new Event("input"));
    window.getSelection()?.removeAllRanges();
    input.focus();
    quote.hidden = true;
  };
  send.onclick = async () => {
    if ((draft.uncertain || draft.revision !== t.revision) &&
        !window.confirm(tr("已核对最新讨论，仍要发送这份草稿吗？"))) return;
    blocked = draft.uncertain = true;
    input.disabled = quote.disabled = send.disabled = true;
    $("#plannotatorBack").disabled = $("#plannotatorReload").disabled = true;
    try {
      const result = await reply(t, draft.words, signal);
      if (signal.aborted) return;
      if (result === "sent") {
        drafts.delete(id);
        open(id);
        return;
      }
      setMessage(status, "讨论已更新，请刷新后查看");
    } catch {
      if (signal.aborted) return;
      setMessage(status, "发送结果未知，请刷新核对后再发送");
    }
    status.hidden = false;
    input.disabled = quote.disabled = false;
    $("#plannotatorBack").disabled = $("#plannotatorReload").disabled = false;
  };
}
