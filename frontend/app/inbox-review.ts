import { snapshot } from "../transport/inbox.ts";
import type { Review } from "../workspace/inbox-review.ts";
import { $, element, icon, localKey } from "./dom.ts";
import { setMessage, tr } from "./i18n.ts";
import { mountReader } from "./reader-frame.ts";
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
  function sync() {
    const count = review.draft.annotations.length;
    const editing = review.draft.pending;
    feedback.textContent = editing ? tr("待完成") : tr("查看反馈") + (count ? " · " + count : "");
    feedback.disabled = !!editing || !count || !review.draft.feedback.trim();
    feedback.classList.toggle("primary", !feedback.disabled);
  }
  sync();
  function close() {
    if (signal.aborted) return;
    session.abort();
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

  // Resize the inspector in place. Reparenting the sandbox would reload
  // the document, and a modal would make the adjacent terminal inert.
  $("#plannotatorPane").append(panel);
  back.focus({ preventScroll: true });
  mountReader(panel, signal, {
    id: "reviewFrame", name: source.name,
    load: async () => {
      const [text, original] = await Promise.all([
        load(review, signal),
        compare && previous ? load(previous, signal) : undefined,
      ]);
      return {
        text, original, baseline: compare ? "v" + index + " → v" + (index + 1) : undefined,
        draft: compare ? { annotations: [], feedback: "", scrollTop: 0 } : review.draft,
        resumePending: mode === "resume",
      };
    },
    scroll: compare ? undefined : top => { review.draft.scrollTop = top; },
    update: compare ? undefined : draft => {
      review.draft = draft;
      sync();
      changed();
    },
  });
}
