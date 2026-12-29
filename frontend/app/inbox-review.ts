import { snapshot } from "../transport/inbox.ts";
import { isReaderDraft, readerReady, type ReaderDocument } from "../transport/reader.ts";
import type { Review } from "../workspace/inbox-review.ts";
import { $, element, icon, localKey } from "./dom.ts";
import { setMessage, tr } from "./i18n.ts";
import { idleLock } from "./idle.ts";
import { inboxExpanded, toggleInboxSize } from "./plannotator.ts";

function load(review: Review, signal: AbortSignal) {
  const { source } = review;
  return "body" in source ? source.body : snapshot(source, signal);
}

export function openReview(
  trigger: HTMLButtonElement, review: Review, versions: Review[], owner: AbortSignal,
  changed: () => void, preview: () => void, mode: "read" | "compare" | "resume" = "read",
) {
  if (owner.aborted || document.querySelector("#inboxReview")) return;
  const compare = mode === "compare";
  const { source } = review;
  const session = new AbortController();
  const { signal } = session;
  const panel = document.createElement("div");
  panel.setAttribute("role", "region");
  panel.id = "inboxReview";
  panel.setAttribute("aria-labelledby", "reviewName");
  const bar = element("div", "", panel);
  bar.className = "reviewTop";
  const back = element("button", "", bar);
  back.id = "reviewClose";
  back.title = tr("返回讨论");
  icon(back, "back");
  element("strong", "Plannotator", bar);
  const name = element("bdi", source.name, bar);
  name.id = "reviewName";
  name.title = source.name;
  const index = versions.indexOf(review);
  const previous = versions[index - 1];
  if (versions.length > 1) {
    const picker = element("select", "", bar);
    picker.id = "reviewVersion";
    picker.setAttribute("aria-label", tr("文档版本"));
    versions.forEach((item, index) => {
      const option = element("option", "v" + (index + 1) + " · " + ("body" in item.source ? item.message : item.source.sent_sha256.slice(0, 8)), picker);
      option.value = String(index + 1);
      option.selected = item === review;
    });
    if (previous) {
      const button = element("button", "", bar);
      button.id = "reviewCompare";
      button.setAttribute("aria-pressed", String(compare));
      setMessage(button, compare ? "返回审阅" : "对比上版");
      button.onclick = () => {
        close();
        openReview(trigger, review, versions, owner, changed, preview, compare ? "read" : "compare");
        document.getElementById("reviewCompare")?.focus();
      };
    }
    picker.onchange = () => {
      const next = versions[picker.selectedIndex];
      if (!next || owner.aborted || signal.aborted) return;
      close();
      openReview(trigger, next, versions, owner, changed, preview);
      document.getElementById("reviewVersion")?.focus();
    };
  }
  if (versions.length === 1 && !("body" in source)) {
    element("code", source.sent_sha256.slice(0, 10), bar).title = source.sent_sha256;
  }
  const feedback = element("button", "", bar);
  feedback.id = "reviewFeedback";
  feedback.hidden = compare;
  const expand = element("button", "", bar);
  expand.id = "reviewExpand";
  expand.className = "desktop";
  function syncSize() {
    expand.title = tr(inboxExpanded ? "还原审阅面板" : "展开审阅面板");
    expand.replaceChildren();
    icon(expand, inboxExpanded ? "restore" : "zoom");
  }
  syncSize();
  expand.onclick = () => {
    toggleInboxSize();
    syncSize();
  };
  const note = element("div", "", panel);
  note.className = "reviewLoading";
  note.setAttribute("role", "status");
  setMessage(note, "正在打开审阅器…");

  function sync() {
    const count = review.draft.annotations.length;
    const editing = review.draft.pending;
    feedback.textContent = editing ? tr("待完成") : tr("查看反馈") + (count ? " · " + count : "");
    feedback.disabled = !!editing || !count || !review.draft.feedback.trim();
    feedback.classList.toggle("primary", !feedback.disabled);
  }
  sync();
  const frame = document.createElement("iframe");
  frame.id = "reviewFrame";
  frame.title = source.name;
  frame.referrerPolicy = "no-referrer";
  frame.sandbox.add("allow-scripts");
  frame.style.visibility = "hidden";

  let channel: MessagePort | undefined;
  let documentData: ReaderDocument | undefined;
  function close() {
    if (signal.aborted) return;
    session.abort();
    channel?.close();
    panel.remove();
  }
  owner.addEventListener("abort", close, { once: true, signal });
  back.onclick = () => {
    close();
    trigger.focus({ preventScroll: true });
  };
  panel.onkeydown = event => {
    if (event.key !== "Escape" || !localKey(event) || event.target instanceof HTMLSelectElement) return;
    event.preventDefault();
    event.stopPropagation();
    back.click();
  };
  feedback.onclick = () => {
    close();
    if (!owner.aborted) preview();
  };

  const timeout = window.setTimeout(failed, 35000);
  signal.addEventListener("abort", () => clearTimeout(timeout));
  function failed() {
    if (signal.aborted) return;
    clearTimeout(timeout);
    channel?.close();
    frame.remove();
    note.hidden = false;
    setMessage(note, "审阅器加载失败，返回讨论后可重新打开");
  }

  function deliver() {
    if (documentData && channel && !signal.aborted) {
      channel.postMessage(documentData);
      documentData = undefined;
    }
  }
  window.addEventListener("message", e => {
    if (channel || e.source !== frame.contentWindow || e.origin !== "null" ||
        e.data !== readerReady || e.ports.length !== 1) return;
    channel = e.ports[0];
    channel.onmessage = ({ data }) => {
      if (signal.aborted || !panel.isConnected) return;
      if (data === "activity") {
        if (!document.hidden && frame.getClientRects().length && !document.querySelector(":modal")) idleLock?.readerActivity();
      } else if (data === "mounted") {
        clearTimeout(timeout);
        note.hidden = true;
        frame.style.visibility = "visible";
      } else if (data === "failed") failed();
      else if (compare) return;
      else if (data && typeof data === "object" && !("annotations" in data) && Number.isFinite(data.scrollTop)) {
        review.draft.scrollTop = data.scrollTop;
      } else if (isReaderDraft(data)) {
        review.draft = data;
        sync();
        changed();
      }
    };
    deliver();
  }, { signal });

  // Resize the inspector in place. Reparenting the sandbox would reload
  // the document, and a modal would make the adjacent terminal inert.
  $("#plannotatorPane").append(panel);
  back.focus({ preventScroll: true });
  frame.src = "/api/plannotator/reader";
  panel.append(frame);
  Promise.all([
    load(review, signal),
    compare && previous ? load(previous, signal) : undefined,
  ]).then(([text, original]) => {
    if (signal.aborted) return;
    documentData = {
      name: source.name, text, dark: document.documentElement.dataset.theme === "dark",
      language: document.documentElement.lang,
      draft: compare ? { annotations: [], feedback: "", scrollTop: 0 } : review.draft,
      resumePending: mode === "resume",
      original, baseline: compare ? "v" + index + " → v" + (index + 1) : undefined,
    };
    deliver();
  }, failed);
}
