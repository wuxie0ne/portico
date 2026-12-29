import { tabLeaves } from "../workspace/layout.ts";
import type { Reading } from "../workspace/readings.ts";
import { annotationReply } from "../workspace/reply-review.ts";
import { isTerminal, paneKey, samePane, type Target } from "../workspace/target.ts";
import { element, icon, localKey } from "./dom.ts";
import { acceptsDraft, addToDraft } from "./draft-target.ts";
import { revealTerminal } from "./files.ts";
import { setMessage, tr } from "./i18n.ts";
import { displayHost } from "./machines.ts";
import { workInfo } from "./overview.ts";
import { terminalInput } from "./page-input.ts";
import { mountReader } from "./reader-frame.ts";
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

// The workspace owns the immutable document and explicit draft recipient.
// The sandbox gets neither targets nor draft access.
export function mountReplyReview(
  container: HTMLElement, review: Reading, signal: AbortSignal,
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

  let chosen = review.chosenTarget ?? "";
  let receipt = false;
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
    copy.disabled = !message;
    append.disabled = !message || !picker.value || !terminalInput.enabled || receipt;
    if (text.textContent !== message) text.textContent = message;
  }
  function hint() {
    receipt = false;
    status.classList.remove("warning");
    if (!terminalInput.enabled && picker.value) return warn("请先开启本页终端输入后再引用");
    setMessage(status, "请核对终端内的对话。反馈只会追加到本页草稿。");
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
    if (details.hidden) return;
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
    identify();
    hint();
    sync();
  };
  words.oninput = () => {
    review.words = words.value;
    hint();
    sync();
  };
  footer.onkeydown = e => {
    if (e.key !== "Escape" || !localKey(e) || e.target === picker || details.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    toggle();
  };
  copy.onclick = async () => {
    if (!text.textContent || copy.hasAttribute("aria-disabled")) return;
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
      if (!signal.aborted) warn("无法写入剪贴板，请检查浏览器权限");
    } finally {
      copy.removeAttribute("aria-disabled");
    }
  };

  append.onclick = () => {
    if (signal.aborted || append.disabled || !picker.value) return;
    const key = picker.value;
    const target = destinations().get(key);
    // A tab switch parks the original terminal with its live socket and
    // draft. Never open a replacement or queue a write for a reconnect.
    const pane = [...panels, ...terminalCache].find(panel => samePane(panel.target, target));
    const parked = terminalCache.has(pane);
    if (!terminalInput.enabled) return warn("请先开启本页终端输入后再引用");
    if (!target || !pane || !(parked ? pane.reusable() : acceptsDraft(pane)))
      return warn("请先切回目标终端，连接后再追加。");
    const message = annotationReply(review);
    if (!message || message !== text.textContent) return;
    if (parked) visitPane(target);
    else focusPane(pane);
    if (active !== pane || !acceptsDraft(pane)) return warn("终端暂不可用");
    if (page !== "panes") navigate("panes", { focusWorkspace: false });
    revealTerminal();
    if (!addToDraft(pane, message)) return warn("终端暂不可用");
    receipt = true;
    status.classList.remove("warning");
    setMessage(status, "已追加到草稿，尚未发送");
    sync();
  };

  let frame: AbortController;
  function open(resumePending = false) {
    frame?.abort();
    frame = new AbortController();
    mountReader(paper, AbortSignal.any([signal, frame.signal]), {
      id: "replyFrame", name: review.name,
      load: async () => ({ text: review.text, draft: review.draft, resumePending }),
      scroll: top => { review.draft.scrollTop = top; },
      update: draft => {
        review.draft = draft;
        if (!details.hidden && text.textContent !== annotationReply(review)) hint();
        sync();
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
