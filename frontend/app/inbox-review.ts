import { snapshot } from "../transport/inbox.ts";
import { isReaderDraft, readerReady, type ReaderDocument } from "../transport/reader.ts";
import type { Review } from "../workspace/inbox-review.ts";
import { element, icon } from "./dom.ts";
import { setMessage, tr } from "./i18n.ts";
import { idleLock } from "./idle.ts";

function load(review: Review, signal: AbortSignal) {
  const { source } = review;
  return "body" in source ? source.body : snapshot(source, signal);
}

export function openReview(
  review: Review, versions: Review[], owner: AbortSignal, changed: () => void, preview: () => void,
  compare = false,
) {
  if (owner.aborted || document.querySelector("#inboxReview")) return;
  const { source } = review;
  const session = new AbortController();
  const { signal } = session;
  const dialog = document.createElement("dialog");
  dialog.id = "inboxReview";
  dialog.setAttribute("aria-labelledby", "reviewName");
  const bar = element("div", "", dialog);
  bar.className = "reviewTop";
  const back = element("button", "", bar);
  back.id = "reviewClose";
  back.title = tr("返回讨论");
  icon(back, "back");
  element("bdi", source.name, bar).id = "reviewName";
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
        openReview(review, versions, owner, changed, preview, !compare);
        document.getElementById("reviewCompare")?.focus();
      };
    }
    picker.onchange = () => {
      const next = versions[picker.selectedIndex];
      if (!next || owner.aborted || signal.aborted) return;
      close();
      openReview(next, versions, owner, changed, preview);
      document.getElementById("reviewVersion")?.focus();
    };
  }
  if (versions.length === 1 && !("body" in source)) {
    element("code", source.sent_sha256.slice(0, 10), bar).title = source.sent_sha256;
  }
  const feedback = element("button", "", bar);
  feedback.id = "reviewFeedback";
  feedback.className = "primary";
  feedback.hidden = compare;
  const note = element("div", "", dialog);
  note.className = "reviewLoading";
  note.setAttribute("role", "status");
  setMessage(note, "正在打开审阅器…");

  function sync() {
    const count = review.draft.annotations.length;
    const editing = review.draft.pending;
    feedback.textContent = editing ? tr("待完成") : tr("查看反馈") + (count ? " · " + count : "");
    feedback.disabled = !!editing || !count || !review.draft.feedback.trim();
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
    dialog.close();
    dialog.remove();
  }
  owner.addEventListener("abort", close, { once: true, signal });
  dialog.onclose = close;
  back.onclick = close;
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
      if (signal.aborted || !dialog.open) return;
      if (data === "activity") {
        if (!document.hidden && dialog.matches(":modal")) idleLock?.readerActivity();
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

  document.body.append(dialog);
  dialog.showModal();
  frame.src = "/api/plannotator/reader";
  dialog.append(frame);
  Promise.all([
    load(review, signal),
    compare && previous ? load(previous, signal) : undefined,
  ]).then(([text, original]) => {
    if (signal.aborted) return;
    documentData = {
      name: source.name, text, dark: document.documentElement.dataset.theme === "dark",
      language: document.documentElement.lang,
      draft: compare ? { annotations: [], feedback: "", scrollTop: 0 } : review.draft,
      original, baseline: compare ? "v" + index + " → v" + (index + 1) : undefined,
    };
    deliver();
  }, failed);
}
