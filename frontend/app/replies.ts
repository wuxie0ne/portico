import { validBatch } from "../transport/replies.ts";
import { hasNotes, rememberReading, type Reading } from "../workspace/readings.ts";
import { isHostTerminal, paneKey, type Target } from "../workspace/target.ts";
import { form, login } from "./auth.ts";
import { $, element, icon, localKey } from "./dom.ts";
import { openInspector, syncFiles } from "./files.ts";
import { setMessage, tr } from "./i18n.ts";
import { displayHost } from "./machines.ts";
import { inboxExpanded, toggleInboxSize } from "./plannotator.ts";
import { mountReplyReview } from "./reply-review.ts";
import { streamReply } from "./reply-stream.ts";
import { routeName } from "./session-list.ts";
import { terminalURL } from "./sessions.ts";
import { active, confirmAction, small } from "./workspace.ts";

interface Follow {
  terminal: Target;
  session: string;
  cursor: string;
  version?: string;
  preview?: Reading;
  owner: AbortController;
  timer?: number;
  waiting: boolean;
}

const items: Reading[] = [];
let current: Reading | undefined;
let frame: AbortController | undefined;
let paintStream: ((text: string) => void) | undefined;
let follow: Follow | undefined;
let status = "";
let error = false;
let shownTarget = "";

export function hasReadingWork() {
  return items.some(hasNotes) || !!$("#readingPaste").value;
}

function say(key = "", failed = false) {
  status = key;
  error = failed;
  updateBar();
}

export function syncReadingTarget() {
  const target = follow?.terminal || active?.target;
  const available = isHostTerminal(target);
  shownTarget = available ? paneKey(target) : "";
  const button = $("#readingFollow");
  button.disabled = !available;
  button.setAttribute("aria-pressed", String(!!follow));
  const label = follow ? "停止跟随" : "跟随终端";
  if (button.dataset.msg !== label) {
    setMessage(button, label);
    icon(button, "terminal");
  }
  $("#readingTarget").textContent = available ? routeName(target) : tr("请先打开一个终端");
}

function updateBar() {
  syncReadingTarget();
  const message = $("#readingStatus");
  if (message.textContent !== tr(status)) message.textContent = tr(status);
  $("#readingStatus").classList.toggle("error", error);
  if (!current) return;
  const group = siblings(current);
  const index = group.indexOf(current);
  $("#readingName").textContent = current === follow?.preview
    ? tr("生成中，完成后可批注") + " · " + current.name : current.name;
  $("#readingName").title = current.source;
  for (const id of ["#readingPrevious", "#readingNext", "#readingPosition"])
    $(id).hidden = !current.origin;
  $("#readingPrevious").disabled = index <= 0;
  $("#readingNext").disabled = index >= group.length - 1;
  const position = $("#readingPosition");
  const counter = (index + 1) + " / " + group.length;
  if (position.textContent !== counter) position.textContent = counter;
  $("#readingNext").classList.toggle("primary", index < group.length - 1);
  $("#readingName").classList.toggle("following", !!follow?.session && current.origin?.session === follow.session);
  const expand = $("#readingExpand");
  if (expand.getAttribute("aria-pressed") !== String(inboxExpanded)) {
    expand.setAttribute("aria-pressed", String(inboxExpanded));
    expand.replaceChildren();
    icon(expand, inboxExpanded ? "restore" : "zoom");
  }
  const alert = $("#readingAlert");
  alert.hidden = !error;
  alert.textContent = error ? tr(status) : "";
}

function siblings(item: Reading) {
  const origin = item.origin;
  const group = follow?.preview ? [...items, follow.preview] : items;
  return origin ? group.filter(v => v.origin?.session === origin.session &&
    paneKey(v.origin.terminal) === paneKey(origin.terminal)) : [];
}

function history() {
  const list = $("#readingHistory");
  list.replaceChildren();
  if (!items.length && !follow?.preview) return;
  setMessage(element("strong", "", list), "本页最近阅读");
  if (follow?.preview) {
    const entry = follow.preview;
    const open = element("button", "", element("div", "", list));
    open.textContent = tr("生成中，完成后可批注") + " · " + entry.name;
    open.onclick = () => { if (entry === follow?.preview) display(entry); };
  }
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
  paintStream = undefined;
  $("#readingBody").replaceChildren();
}

function display(item?: Reading, focus = true) {
  unmount();
  current = item;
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
  const { signal } = frame;
  const origin = item.origin;
  if (item === follow?.preview) {
    paintStream = streamReply($("#readingBody"), item.text, signal);
  } else {
    mountReplyReview($("#readingBody"), item, signal, updateBar, !origin ? undefined : async key => {
      if (key !== paneKey(origin.terminal)) return false;
      const batch = await getBatch(origin.terminal, origin.id, signal);
      return batch.session === origin.session;
    });
  }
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

function stopFollowing() {
  if (!follow) return;
  clearTimeout(follow.timer);
  follow.owner.abort();
  const wasStreaming = current && current === follow.preview;
  follow = undefined;
  if (wasStreaming) display(undefined, false);
  else if (!current) history();
}

export function releaseReading(clear: boolean) {
  stopFollowing();
  unmount();
  say();
  if (clear) {
    items.length = 0;
    $("#readingPaste").value = "";
    $("#readingOpen").disabled = true;
    display(undefined, false);
    $("#reading").hidden = true;
  }
}

function openSnapshot(entry: Omit<Reading, "draft">) {
  if (follow) follow.waiting = false;
  if (error) say();
  const tooLarge = entry.text.length > 1048576;
  const item = tooLarge ? undefined : rememberReading(items, current, entry);
  $("#reading").hidden = false;
  openInspector("plannotator");
  display(item);
  if (!item) say(tooLarge ? "内容太长，请选取一部分再批注。" : "阅读列表已满，请先移除一份批注。", true);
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

export function readSelection(target: Target, text: string) {
  openSnapshot({name: tr("终端选区"), source: tr("终端选区"), text, target: paneKey(target)});
}

async function getBatch(t: Target, after: string, signal: AbortSignal, version?: string) {
  const args = { ...(after ? { after } : {}), ...(version ? { wait: "1", version } : {}) };
  const res = await fetch(terminalURL(t, "terminal/replies", args), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), cache: "no-store", redirect: "error",
  });
  if (res.status === 401 && !signal.aborted) login();
  if (!res.ok) throw Error();
  const batch: unknown = await res.json();
  if (!validBatch(batch)) throw Error();
  return batch;
}

async function refresh(job: Follow) {
  if (job !== follow) return;
  let delay = 3000;
  try {
    if (document.hidden || !$("#reading").getClientRects().length) return;
    const batch = await getBatch(job.terminal, job.cursor, job.owner.signal, job.version);
    if (job !== follow) return;
    if (job.session && batch.session !== job.session) {
      stopFollowing();
      say("原会话已结束或切换，已停止跟随。", true);
      return;
    }
    if (!batch.session) {
      stopFollowing();
      say("没有找到已接入的会话。可使用 /copy 后粘贴。");
      $("#readingHelp").open = true;
      return;
    }
    // Older execution hosts still serve completed snapshots on a timer.
    if (batch.version) delay = 16;
    if (job.session && job.version === batch.version && !batch.replies.length && !batch.preview && !job.preview)
      return;
    job.version = batch.version;
    job.session = batch.session;
    const agent = batch.agent === "pi" ? "Pi" : "Codex";
    const old = job.preview;
    const advance = current && current.origin?.session === job.session &&
      paneKey(current.origin.terminal) === paneKey(job.terminal) && !hasNotes(current) &&
      siblings(current).at(-1) === current && !current.draft.scrollTop &&
      !$("#readingBody").contains(document.activeElement) && $("#replyDetails")?.hidden;
    let latest: Reading | undefined;
    for (const reply of batch.replies) {
      latest = rememberReading(items, current, {
        name: agent + " · " + routeName(job.terminal),
        source: agent + " · " + reply.id.slice(0, 8),
        text: reply.text, target: paneKey(job.terminal),
        origin: { session: job.session, terminal: job.terminal, id: reply.id },
      });
      if (!latest) {
        stopFollowing();
        say("阅读列表已满，请先移除一份批注。", true);
        return;
      }
      job.cursor = reply.id;
    }
    if (batch.preview && old && old.origin?.id === batch.preview.id) {
      old.text = batch.preview.text;
      if (current === old) paintStream?.(old.text);
      if (!latest) return;
    } else if (batch.preview) {
      job.preview = {
        name: agent + " · " + routeName(job.terminal), source: agent,
        text: batch.preview.text, draft: { annotations: [], feedback: "", scrollTop: 0 },
        origin: { session: job.session, terminal: job.terminal, id: batch.preview.id },
      };
    } else job.preview = undefined;

    say(job.cursor || job.preview ? "正在跟随，新的回复会出现在列表中。" : "等待首条回复…");
    const next = job.preview || latest;
    if (current && current === old && old !== job.preview) {
      if (latest) latest.draft.scrollTop = $("#replyStream")?.scrollTop || 0;
      // A cancelled turn (or Pi switching to a tool) can leave no page.
      // Keep following the next answer unless the user chose to go back.
      if (!next) job.waiting = true;
      display(latest || job.preview, false);
    } else if (advance && job.preview && !old && $("#reading").getClientRects().length) {
      display(job.preview, false);
    } else if (next && !current && job.waiting && !$("#readingPaste").value && $("#reading").getClientRects().length) {
      display(next, document.activeElement === $("#readingFollow"));
    } else if (!current) history();
    if (next) job.waiting = false;
  } catch {
    if (job === follow) {
      stopFollowing();
      say("读取失败。请检查主机版本和连接后重新跟随。", true);
    }
  } finally {
    if (job === follow) job.timer = window.setTimeout(() => refresh(job), delay);
  }
}

export function openReadings() {
  $("#reading").hidden = false;
  openInspector("plannotator");
  goStart();
  if (!small.matches) $("#readingPaste").focus({ preventScroll: true });
}

export function initReplies() {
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
    stopFollowing();
    say();
    $("#reading").hidden = true;
    syncFiles();
    const back = $("#plannotatorPane > iframe") ? $("#plannotatorBack") : $("#readingLaunch");
    ($("#reviewClose") || back).focus();
  };
  $("#readingFollow").onclick = () => {
    if (follow) {
      stopFollowing();
      say();
      return;
    }
    const t = active?.target;
    if (!isHostTerminal(t) || !form.hidden || shownTarget !== paneKey(t)) {
      say("终端已变化，请核对后重试。", true);
      return;
    }
    follow = { terminal: { ...t }, session: "", cursor: "", owner: new AbortController(), waiting: true };
    say("正在读取回复…");
    void refresh(follow);
  };
  const paste = $("#readingPaste");
  paste.oninput = () => {
    if (follow) follow.waiting = false;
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
  for (const [id, delta] of [["#readingPrevious", -1], ["#readingNext", 1]] as const) {
    $(id).onclick = () => {
      const group = siblings(current!);
      const to = group[group.indexOf(current!) + delta];
      if (to) display(to);
    };
  }
}
