import { hasNotes, rememberReading, type Reading } from "../workspace/readings.ts";
import { $, element, icon, localKey } from "./dom.ts";
import { openInspector, syncFiles } from "./files.ts";
import { setMessage, tr } from "./i18n.ts";
import { displayHost } from "./machines.ts";
import { inboxExpanded, toggleInboxSize } from "./plannotator.ts";
import { mountReplyReview } from "./reply-review.ts";
import { confirmAction, small } from "./workspace.ts";

const items: Reading[] = [];
let current: Reading | undefined;
let frame: AbortController | undefined;

export function hasReadingWork() {
  return items.some(hasNotes) || !!$("#readingPaste").value;
}

function updateBar() {
  if (!current) return;
  $("#readingName").textContent = current.name;
  $("#readingName").title = current.source;
  const expand = $("#readingExpand");
  if (expand.getAttribute("aria-pressed") !== String(inboxExpanded)) {
    expand.setAttribute("aria-pressed", String(inboxExpanded));
    expand.replaceChildren();
    icon(expand, inboxExpanded ? "restore" : "zoom");
  }
}

function history() {
  const list = $("#readingHistory");
  list.replaceChildren();
  if (!items.length) return;
  setMessage(element("strong", "", list), "本页最近阅读");
  for (const item of [...items].reverse()) {
    const row = element("div", "", list);
    const open = element("button", "", row);
    open.title = item.source;
    element("bdi", item.file ? item.source : item.name, open);
    const preview = item.text.trimStart().slice(0, 120).replace(/^#+\s*/, "").split("\n")[0];
    element("small", (hasNotes(item) ? tr("有批注") + " · " : "") + preview, open);
    open.onclick = () => display(item);
    const remove = element("button", "", row);
    icon(remove, "x");
    remove.title = tr("从本页移除");
    remove.setAttribute("aria-label", remove.title + " · " + item.name);
    remove.onclick = () => {
      const run = () => {
        if (!items.includes(item) || current === item) return;
        items.splice(items.indexOf(item), 1);
        history();
        $("#readingPaste").focus();
      };
      if (!hasNotes(item)) return run();
      confirmAction(remove, {
        title: tr("从本页移除"), detail: tr("此快照中的批注和附言将丢失。"),
        accept: tr("移除"), danger: true, run,
      });
    };
  }
}

function unmount() {
  frame?.abort();
  frame = undefined;
  $("#readingBody").replaceChildren();
}

function display(item?: Reading, focus = true) {
  unmount();
  current = item;
  $("#readingStatus").textContent = "";
  $("#reading").hidden = false;
  $("#readingView").hidden = !item;
  $("#readingStart").hidden = !!item;
  updateBar();
  if (!item) {
    history();
    if (focus) {
      $("#readingStart").scrollTop = 0;
      $("#readingStart").focus({ preventScroll: true });
    }
    return;
  }
  frame = new AbortController();
  mountReplyReview($("#readingBody"), item, frame.signal);
  if (focus) $("#readingBack").focus({ preventScroll: true });
}

function goStart() {
  if (inboxExpanded) toggleInboxSize();
  display();
}

export function configureReading(hasInbox: boolean) {
  $("#readingLaunch").hidden = !hasInbox;
  $("#readingInbox").hidden = !hasInbox;
  $("#reading").hidden = hasInbox;
}

export function showReading() {
  if ($("#reading").hidden) return false;
  if (current && !frame) display(current, false);
  updateBar();
  return true;
}

export function releaseReading(clear: boolean) {
  unmount();
  if (clear) {
    items.length = 0;
    $("#readingPaste").value = "";
    $("#readingOpen").disabled = true;
    display(undefined, false);
    $("#reading").hidden = true;
  }
}

function openSnapshot(entry: Omit<Reading, "draft">) {
  const tooLarge = entry.text.length > 1048576;
  const item = tooLarge ? undefined : rememberReading(items, current, entry);
  $("#reading").hidden = false;
  openInspector("plannotator");
  display(item);
  if (!item) $("#readingStatus").textContent = tr(tooLarge ? "内容太长，请选取一部分再批注。" : "阅读列表已满，请先移除一份批注。");
  return !!item;
}

export function reviewMarkdown(source: {host: string; path: string; text: string; dirty: boolean; truncated: boolean}) {
  const name = source.path.split("/").at(-1);
  const state = source.truncated ? tr("仅预览部分") : source.dirty ? tr("未保存") : "";
  openSnapshot({
    name: [name, state].filter(Boolean).join(" · "),
    source: [displayHost(source.host), source.path, state].filter(Boolean).join(" · "),
    file: { host: source.host, path: source.path }, text: source.text,
  });
}

export function openReadings() {
  $("#reading").hidden = false;
  openInspector("plannotator");
  goStart();
  if (!small.matches) $("#readingPaste").focus({ preventScroll: true });
}

export function initReading() {
  $("#readingLaunch").onclick = openReadings;
  $("#readingBack").onclick = goStart;
  $("#readingPaste").onkeydown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !localKey(event, "Ctrl") && !localKey(event, "Meta")) return;
    event.preventDefault();
    event.stopPropagation();
    $("#readingOpen").click();
  };
  $("#readingExpand").onclick = () => { toggleInboxSize(); updateBar(); };
  $("#readingInbox").onclick = () => {
    $("#reading").hidden = true;
    syncFiles();
    const back = $("#plannotatorPane > iframe") ? $("#plannotatorBack") : $("#readingLaunch");
    ($("#reviewClose") || back).focus();
  };
  const paste = $("#readingPaste");
  paste.oninput = () => {
    $("#readingOpen").disabled = !paste.value.trim();
  };
  $("#readingOpen").onclick = () => {
    if (!paste.value.trim()) return;
    const name = tr("粘贴的 Markdown");
    if (openSnapshot({name, source: name, text: paste.value})) {
      paste.value = "";
      $("#readingOpen").disabled = true;
    }
  };
}
