// A session belongs to one conversation. The controls always show the last
// acknowledged options, including while a different choice is in flight.
import {
  choiceLabel, currentLabel, sessionUsage, windowLabel,
  type Category, type SessionDetails, type SessionOption,
} from "../agents/session.ts";
import { inSelectPicker } from "../keyboard/repeats.ts";
import { addSelectedContent, element, icon, localKey } from "./dom.ts";
import { tr } from "./i18n.ts";
import { showPopup } from "./workspace.ts";

const categories = ["model", "thought_level", "collaboration_mode", "mode"] as const;
const names: Record<Category, string> = {
  model: "模型", thought_level: "思考强度", collaboration_mode: "工作模式", mode: "权限模式",
};

function label(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

function remaining(percent: number) {
  return tr("剩余 {n}%").replace("{n}", String(percent));
}

export function agentSession(
  parent: HTMLElement,
  change: (revision: number, option: SessionOption, value: string) => void,
) {
  const bar: HTMLElement = element("div", "", parent);
  bar.className = "agentSession";
  bar.hidden = true;
  const inline = element("div", "", bar);
  inline.className = "agentSessionInline";
  const summary: HTMLButtonElement = element("button", "", bar);
  summary.type = "button";
  summary.className = "agentSessionSummary";
  summary.setAttribute("aria-haspopup", "dialog");
  summary.setAttribute("aria-expanded", "false");
  const compact = element("span", "", summary);
  compact.className = "agentSessionCompact";
  const model = element("bdi", "", compact);
  const effort = element("bdi", "", compact);
  const weekly = element("span", "", summary);
  weekly.className = "agentWeekly";
  const context = element("span", "", summary);
  context.className = "agentContext";
  const ring = element("i", "", context);
  ring.setAttribute("aria-hidden", "true");
  const amount = element("span", "", context);
  const amountLong = element("span", "", context);
  amountLong.className = "agentContextLabel";
  const size = element("span", "", context);
  size.className = "agentWindow";
  icon(summary, "settings");

  const box = element("section", "", bar);
  box.className = "floating agentSessionDetails";
  box.popover = "auto";
  box.role = "dialog";
  summary.popoverTargetElement = box;
  const header = element("header", "", box);
  const heading = element("strong", "", header);
  const close = element("button", "", header);
  close.type = "button";
  icon(close, "x");
  const settings: HTMLElement = element("div", "", box);
  const meters: HTMLElement = element("div", "", box);
  meters.className = "agentMeters";
  const note = element("small", "", box);
  note.setAttribute("aria-live", "polite");
  let revision: number, enabled = false;
  let previous: SessionOption[] | undefined, language = "", stamp = "", readings = "", warning = "";
  let options: SessionOption[] = [];
  let restore: { anchor: HTMLElement; category: string; root: HTMLElement } | undefined;
  bar.addEventListener("focusout", event => {
    if (restore?.anchor === event.target) restore = undefined;
  });

  // Disabling or rebuilding a focused native select sends focus to the
  // document. Park it on a stable control until the adapter replies.
  function rememberFocus() {
    const active = document.activeElement?.closest("select");
    if (!active || !bar.contains(active)) return;
    const expanded = settings.contains(active);
    const anchor = expanded ? close : summary;
    restore = { anchor, category: active.dataset.category, root: expanded ? settings : inline };
    anchor.focus({ preventScroll: true });
  }

  function choices(root: HTMLElement, expanded: boolean) {
    root.replaceChildren();
    for (const option of options) {
      const name = tr(names[option.category]);
      const current = currentLabel(option);
      if (option.permission || option.category === "mode") {
        if (expanded) {
          const line = element("p", "", root);
          element("span", name, line);
          element("bdi", current, line);
        }
        continue;
      }
      const field = element("label", "", root);
      if (expanded) element("span", name, field);
      const select: HTMLSelectElement = element("select", "", field);
      addSelectedContent(select);
      select.dataset.category = option.category;
      select.setAttribute("aria-label", name);
      select.title = name + " · " + current + (current === option.currentValue ? "" : " · " + option.currentValue);
      for (const item of option.options) {
        const choice = new Option(choiceLabel(option.category, item.name, item.value), item.value);
        if (item.description) choice.title = item.description;
        select.add(choice);
      }
      select.value = option.currentValue;
      select.disabled = !enabled;
      // Keep the version from when a native picker was opened. A background
      // update must never turn a stale choice into a different request.
      let opened: number | undefined;
      select.onpointerdown = select.onkeydown = (event: Event) => {
        if (!inSelectPicker(event)) opened = revision;
      };
      select.onchange = () => {
        const value = select.value;
        select.value = option.currentValue;
        if (select.isConnected && !select.disabled && enabled) change(opened ?? revision, option, value);
        opened = undefined;
      };
    }
  }

  function hide() {
    if (box.matches(":popover-open")) box.hidePopover();
  }
  function dismiss() {
    hide();
    summary.focus({ preventScroll: true });
  }
  close.onclick = dismiss;
  box.onkeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    const field = event.target;
    // Firefox can dismiss both the system picker and its popover on one
    // Escape. Remove this branch when Space → Down → Escape leaves the
    // model field focused in the open popover (tests/choices_e2e.py).
    if (field instanceof HTMLSelectElement && inSelectPicker(event)) {
      event.preventDefault();
      event.stopPropagation();
      field.blur();
      field.focus({ preventScroll: true });
      return;
    }
    if (!localKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  };
  summary.onclick = event => {
    event.preventDefault();
    if (box.matches(":popover-open")) return hide();
    choices(settings, true);
    showPopup(box, parent.closest(".agentComposer"), undefined, "end");
    summary.setAttribute("aria-expanded", "true");
    (settings.querySelector<HTMLSelectElement>("select:enabled") || close).focus({ preventScroll: true });
  };
  box.onbeforetoggle = (event: ToggleEvent) => {
    if (event.newState === "closed") {
      restore = undefined;
      summary.setAttribute("aria-expanded", "false");
      settings.replaceChildren();
    }
  };

  function usage(data: SessionDetails) {
    const { context: tokens, weekly: week, hours } = sessionUsage(data);
    const key = [language, tokens?.used, tokens?.size, week, hours].join("/");
    if (key === readings) return false;
    readings = key;
    meters.replaceChildren();
    function meter(name: string, left: number, value?: string) {
      const row = element("div", "", meters);
      const line = element("p", "", row);
      element("span", name, line);
      element("b", remaining(left), line);
      const track = element("div", "", row);
      element("i", "", track).style.width = left + "%";
      row.dataset.low = String(left <= 10);
      if (value) element("small", value, row);
    }
    context.hidden = !tokens;
    if (tokens) {
      const { used, size: total, left } = tokens;
      label(amount, left + "%");
      label(amountLong, tr("上下文剩余 {n}%").replace("{n}", String(left)));
      label(size, windowLabel(total));
      ring.style.setProperty("--left", left + "%");
      context.dataset.low = String(left <= 10);
      const number = (value: number) => value.toLocaleString(language);
      meter(tr("上下文"), left, tr("已用 {used} / {size} tokens")
        .replace("{used}", number(used)).replace("{size}", number(total)));
    }
    weekly.hidden = week == null;
    if (week != null) {
      label(weekly, tr("周额度剩余 {n}%").replace("{n}", String(week)));
      weekly.dataset.low = String(week <= 10);
      meter(tr("周额度"), week);
    }
    if (hours != null) meter(tr("5 小时额度"), hours);
    meters.hidden = !meters.childElementCount;
    return true;
  }

  function update(
    detail: SessionDetails & { revision?: number } | undefined, editable: boolean, busy: boolean, problem: string,
  ) {
    if (!detail || (!detail.config_options?.length && !detail.usage && !detail.quota?.length)) {
      restore = undefined;
      enabled = false;
      hide();
      if (!bar.hidden) bar.hidden = true;
      return;
    }
    const lang = document.documentElement.lang;
    const next = detail.config_options;
    revision = detail.revision;
    const canEdit = editable && revision != null && !busy;
    const pending = String(busy);
    const stateChanged = bar.hidden || enabled !== canEdit || bar.getAttribute("aria-busy") !== pending;
    let changed = false;
    if (previous !== next || language !== lang) {
      previous = next;
      language = lang;
      const key = lang + JSON.stringify(next);
      if (key !== stamp) {
        changed = true;
        rememberFocus();
        stamp = key;
        options = categories.map(category => next?.find(o => o.category === category)).filter(Boolean);
        choices(inline, false);
        if (box.matches(":popover-open")) choices(settings, true);
        const [first, second] = options.filter(o => !o.permission).map(currentLabel);
        label(model, first || tr("对话设置"));
        label(effort, second || "");
        label(heading, tr("对话设置"));
        close.title = tr("关闭");
        close.setAttribute("aria-label", close.title);
        box.setAttribute("aria-label", heading.textContent);
        summary.setAttribute("aria-label", heading.textContent);
      }
    }
    const usageChanged = usage(detail);
    if (!changed && !stateChanged && !usageChanged && warning === problem) return;
    if (bar.hidden) bar.hidden = false;
    if (busy && stateChanged) rememberFocus();
    if (bar.getAttribute("aria-busy") !== pending) bar.setAttribute("aria-busy", pending);
    enabled = canEdit;
    for (const select of bar.querySelectorAll<HTMLSelectElement>("select"))
      if (select.disabled === enabled) select.disabled = !enabled;
    // In a narrow pane this popover covers the message above the composer.
    if (warning !== problem) {
      warning = problem;
      note.classList.toggle("problem", !!warning);
    }
    label(note, warning || (busy ? tr("正在等待 Agent 确认设置…") : enabled ? "" : tr("对话空闲后可以调整设置。")));
    if (restore && !busy) {
      const { root, category, anchor } = restore;
      restore = undefined;
      if (enabled && document.activeElement === anchor && bar.closest("article.focused"))
        root.querySelector<HTMLSelectElement>(`select[data-category="${category}"]`)?.focus({ preventScroll: true });
    }
    const description = [...options.map(o => tr(names[o.category]) + " · " + currentLabel(o)),
      ...Array.from(meters.querySelectorAll("p"), p => Array.from(p.children, e => e.textContent).join(" "))].join("\n");
    const title = tr("对话设置") + "\n" + description;
    if (summary.title !== title) {
      summary.title = title;
      summary.setAttribute("aria-description", description);
    }
  }
  return { update, dispose: hide };
}
