import { tabLeaves } from "../workspace/layout.ts";
import type { Reading } from "../workspace/readings.ts";
import { annotationReply } from "../workspace/reply-review.ts";
import { isTerminal, paneKey, samePane, type Target } from "../workspace/target.ts";
import { element, icon, localKey, progressDelay } from "./dom.ts";
import { acceptsDraft, addToDraft } from "./draft-target.ts";
import { revealTerminal } from "./files.ts";
import { setMessage, tr } from "./i18n.ts";
import { displayHost } from "./machines.ts";
import { workInfo } from "./overview.ts";
import { terminalInput } from "./page-input.ts";
import { mountReader } from "./reader-frame.ts";
import { streamReply } from "./reply-stream.ts";
import { workspaces } from "./tabs.ts";
import { terminalCache } from "./terminal-cache.ts";
import { terminalHint, terminalHost } from "./terminal-identity.ts";
import { active, focusPane, navigate, page, panels, visitPane } from "./workspace.ts";

function destinations() {
  const entries = new Map<string, Target>();
  for (const group of workspaces)
    for (const tab of group.tabs)
      for (const { target } of tabLeaves(tab.layout))
        if (isTerminal(target)) entries.set(paneKey(target), target);
  return entries;
}

function label(target: Target) {
  const info = workInfo(target);
  return [
    terminalHost(target, displayHost(target.host)), info?.session || target.label || tr("终端"),
    terminalHint(target, true), info?.conversation || info?.program,
  ].filter(Boolean).join(" · ");
}

// The outer workspace selects the immutable document, including the original
// destination when known. The sandbox gets neither targets nor draft access.
export function mountReplyReview(
  container: HTMLElement, review: Reading, signal: AbortSignal,
  changed: () => void, validate?: (target: string) => Promise<boolean>,
) {
  if (signal.aborted) return;
  const paper = element("div", "", container);
  paper.className = "replyPaper";
  const footer = element("div", "", container);
  footer.className = "replyFooter";
  const preview = element("button", "", footer);
  preview.id = "replyPreview";
  preview.setAttribute("aria-controls", "replyDetails");

  const details = element("div", "", footer);
  details.id = "replyDetails";
  details.hidden = true;
  const text = element("pre", "", details);
  text.id = "replyText";
  text.tabIndex = 0;
  text.setAttribute("aria-label", tr("草稿预览"));
  const words = element("textarea", "", details);
  words.id = "replyWords";
  words.placeholder = tr("补充说明（可选）");
  words.setAttribute("aria-label", words.placeholder);
  words.value = review.words ?? "";
  words.rows = 2;
  const recipient = element("bdi", "", details);
  recipient.id = "replyRecipient";
  const controls = element("div", "", details);
  controls.className = "replyControls";
  const picker = element("select", "", controls);
  picker.id = "replyTarget";
  picker.setAttribute("aria-label", tr("草稿目标"));
  const copy = element("button", "", controls);
  copy.id = "replyCopy";
  copy.title = tr("复制");
  icon(copy, "copy");
  const copied = element("span", "", controls);
  copied.setAttribute("role", "status");
  copied.className = "visuallyHidden";
  const append = element("button", "", controls);
  append.id = "replyAppend";
  append.className = "primary";
  setMessage(append, "追加到草稿");
  const status = element("div", "", details);
  status.className = "replyStatus";
  status.setAttribute("role", "status");

  let manual = review.chosenTarget !== undefined || !review.target || !validate;
  let chosen = review.chosenTarget ?? review.target ?? "";
  let busy = false;
  let receipt = false;
  let accessEpoch = 0;
  let copyTimer: number;
  function identify() {
    picker.title = picker.selectedOptions[0].text;
    recipient.hidden = !picker.value;
    recipient.textContent = picker.title;
  }
  function refreshTargets() {
    picker.replaceChildren();
    element("option", tr("选择终端"), picker).value = "";
    for (const [key, target] of destinations())
      element("option", label(target), picker).value = key;
    picker.value = chosen;
    if (!picker.value) picker.value = "";
    identify();
  }
  function sync() {
    const { draft } = review;
    if (draft.pending) details.hidden = true;
    const count = draft.annotations.length;
    const message = annotationReply(review);
    preview.classList.toggle("pending", !!draft.pending);
    preview.setAttribute("aria-expanded", String(!details.hidden));
    preview.textContent = draft.pending ? tr("继续编辑草稿") :
      tr(details.hidden ? "查看反馈" : "返回审阅") + (count ? " · " + count : "");
    icon(preview, details.hidden ? "up" : "down");
    preview.disabled = picker.disabled = words.readOnly = busy;
    copy.disabled = busy || !message;
    append.disabled = busy || !message || !picker.value || !terminalInput.enabled || receipt;
    if (text.textContent !== message) text.textContent = message;
  }
  function hint() {
    receipt = false;
    status.classList.remove("warning");
    if (!terminalInput.enabled && picker.value) return warn("请先开启本页终端输入后再引用");
    setMessage(status, manual ? "请核对终端内的对话。反馈只会追加到本页草稿。" : "仅更新当前浏览器的草稿。手动发送后，目标主机和程序才能收到这些文字。");
  }
  function warn(key: string) {
    status.classList.add("warning");
    setMessage(status, key);
  }
  function toggle() {
    details.hidden = !details.hidden;
    if (!details.hidden) {
      refreshTargets();
      hint();
      if (chosen && !picker.value) warn("原终端不可用");
    }
    sync();
    preview.focus({ preventScroll: true });
  }
  terminalInput.onChange(() => {
    accessEpoch++;
    if (details.hidden || busy) return;
    hint();
    sync();
  }, signal);
  picker.onfocus = () => {
    refreshTargets();
    if (chosen && !picker.value) warn("原终端不可用");
    sync();
  };
  picker.onchange = () => {
    review.chosenTarget = chosen = picker.value;
    manual = true;
    identify();
    hint();
    sync();
  };
  words.oninput = () => {
    review.words = words.value;
    hint();
    sync();
    changed();
  };
  footer.onkeydown = e => {
    if (e.key !== "Escape" || !localKey(e) || e.target === picker || details.hidden || busy) return;
    e.preventDefault();
    e.stopPropagation();
    toggle();
  };
  copy.onclick = async () => {
    if (busy || !text.textContent || copy.hasAttribute("aria-disabled")) return;
    const message = text.textContent;
    copy.setAttribute("aria-disabled", "true");
    try {
      await navigator.clipboard.writeText(message);
      if (signal.aborted || text.textContent !== message) return;
      clearTimeout(copyTimer);
      copy.replaceChildren();
      icon(copy, "check");
      setMessage(copied, "已复制");
      copyTimer = window.setTimeout(() => {
        copy.replaceChildren();
        icon(copy, "copy");
        copied.textContent = "";
      }, 1400);
    } catch {
      if (!signal.aborted && !busy) warn("无法写入剪贴板，请检查浏览器权限");
    } finally {
      copy.removeAttribute("aria-disabled");
    }
  };

  append.onclick = async () => {
    if (signal.aborted || busy || append.disabled || !picker.value) return;
    const key = picker.value;
    const target = destinations().get(key);
    // A tab switch parks the original terminal with its live socket and
    // draft. Never open a replacement or queue a write for a reconnect.
    const pane = [...panels, ...terminalCache].find(panel => samePane(panel.target, target));
    const parked = terminalCache.has(pane);
    if (!terminalInput.enabled) return warn("请先开启本页终端输入后再引用");
    if (!target || !pane || !(parked ? pane.reusable() : acceptsDraft(pane)))
      return warn("请先切回目标终端，连接后再追加。");
    const { generation } = pane;
    const original = active;
    const previous = pane.draft.read().value;
    const epoch = accessEpoch;
    const message = annotationReply(review);
    if (!message || message !== text.textContent) return;
    busy = true;
    sync();
    const pending = window.setTimeout(() => setMessage(status, "正在核对原对话…"), progressDelay);
    try {
      if (!manual && validate) {
        const verified = await validate(key).catch(() => false);
        if (signal.aborted) return;
        if (document.hidden || !container.getClientRects().length ||
            (document.activeElement !== document.body && !container.contains(document.activeElement)))
          return warn("草稿或目标已变化，请返回重新核对。");
        if (!verified) {
          manual = true;
          review.chosenTarget = chosen = "";
          refreshTargets();
          return warn("无法确认原对话。请核对并重新选择终端，或复制反馈。");
        }
      }
      if (active !== original || epoch !== accessEpoch || generation !== pane.generation ||
          !samePane(pane.target, destinations().get(key)) || picker.value !== key ||
          previous !== pane.draft.read().value || message !== annotationReply(review) ||
          (parked ? !terminalCache.has(pane) || !pane.reusable() : !panels.has(pane) || !acceptsDraft(pane)))
        return warn("草稿或目标已变化，请返回重新核对。");
      if (parked) visitPane(target);
      else focusPane(pane);
      if (active !== pane || !acceptsDraft(pane)) return warn("终端暂不可用");
      if (page !== "panes") navigate("panes", { focusWorkspace: false });
      revealTerminal();
      if (!addToDraft(pane, message)) return warn("终端暂不可用");
      receipt = true;
      status.classList.remove("warning");
      setMessage(status, "已追加到草稿，尚未发送");
    } finally {
      clearTimeout(pending);
      busy = false;
      if (!signal.aborted) {
        sync();
        if (!receipt && document.activeElement === document.body && container.getClientRects().length)
          picker.focus({ preventScroll: true });
      }
    }
  };

  let frame: AbortController;
  function open(resumePending = false) {
    frame?.abort();
    frame = new AbortController();
    const lifetime = AbortSignal.any([signal, frame.signal]);
    mountReader(paper, lifetime, {
      id: "replyFrame", name: review.name,
      placeholder: review.origin && !resumePending
        ? box => streamReply(box, review.text, lifetime, review.draft.scrollTop) : undefined,
      load: async () => ({ text: review.text, draft: review.draft, resumePending }),
      scroll: top => { review.draft.scrollTop = top; },
      update: draft => {
        review.draft = draft;
        if (!details.hidden && text.textContent !== annotationReply(review)) hint();
        sync();
        changed();
      },
    });
  }
  preview.onclick = () => review.draft.pending ? open(true) : toggle();
  signal.addEventListener("abort", () => {
    clearTimeout(copyTimer);
    paper.remove();
    footer.remove();
  }, { once: true });
  sync();
  open();
}
