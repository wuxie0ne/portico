import { commandMatches, commandText, isCommandQuery, type AgentCommand } from "../agents/completion.ts";
import { element, localKey } from "./dom.ts";
import { tr } from "./i18n.ts";

// Only an edit in this textarea opens the list. A background refresh must
// not claim Tab or redirect Enter as a person resumes a saved draft.
export function agentCompletion(composer: HTMLFormElement, input: HTMLTextAreaElement) {
  const menu = document.createElement("div");
  menu.id = "agent-commands-" + crypto.randomUUID();
  menu.className = "agentCompletion";
  menu.role = "listbox";
  const events = new AbortController();
  const { signal } = events;
  let commands: readonly AgentCommand[] | undefined | null = null;
  let matches: AgentCommand[] = [];
  let original = "";
  let selected = -1;
  let composing = false;
  let inserting = false;
  let selectionLost = "";

  function close() {
    selectionLost = "";
    original = "";
    if (!matches.length) return;
    matches = [];
    selected = -1;
    menu.remove();
    menu.replaceChildren();
    input.removeAttribute("aria-controls");
    input.removeAttribute("aria-autocomplete");
    input.removeAttribute("aria-activedescendant");
  }

  function current(text = original) {
    return !composing && !composer.hidden && !input.readOnly && !input.disabled &&
      document.activeElement === input && input.value === text &&
      input.selectionStart === text.length && input.selectionEnd === text.length;
  }

  function complete(index: number) {
    const entry = matches[index];
    if (!entry || !current()) return close();
    const text = commandText(entry);
    input.setRangeText(text, 0, original.length, "end");
    close();
    inserting = true;
    try {
      input.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "insertReplacementText", data: text,
      }));
    } finally {
      inserting = false;
    }
  }

  function highlight(index: number) {
    if (!menu.children[index]) extend(index);
    menu.children[selected]?.setAttribute("aria-selected", "false");
    selected = index;
    const option = menu.children[index] as HTMLElement;
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    // Only scroll this list. The reader can be looking at an earlier reply.
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight;
  }

  // A skill-heavy session can advertise hundreds of items. Only build the
  // first screen on each keystroke. All names still participate in filtering.
  function extend(index: number) {
    const fragment = document.createDocumentFragment();
    const end = Math.min(index + 12, matches.length);
    for (let i = menu.childElementCount; i < end; i++) {
      const item = matches[i];
      const option: HTMLButtonElement = element("button", "", fragment);
      option.type = "button";
      option.tabIndex = -1;
      option.id = menu.id + "-" + i;
      option.role = "option";
      option.setAttribute("aria-posinset", String(i + 1));
      option.setAttribute("aria-setsize", String(matches.length));
      option.setAttribute("aria-selected", "false");
      const hint = item.input?.hint;
      const label = [item.name, hint, item.description].filter(Boolean).join(" ");
      option.title = label;
      option.setAttribute("aria-label", tr("补全命令") + " " + label);
      const token = element("span", "", option);
      element("code", item.name, token).dir = "ltr";
      if (hint) element("small", hint, token);
      if (item.description) element("span", item.description, option);
      option.onmousedown = e => e.preventDefault();
      option.onclick = () => {
        if (option.isConnected) complete(i);
      };
    }
    menu.append(fragment);
  }
  menu.onscroll = () => {
    if (menu.childElementCount < matches.length && menu.scrollTop + menu.clientHeight + 75 >= menu.scrollHeight)
      extend(menu.childElementCount);
  };

  function same(items: AgentCommand[]) {
    return items.length === matches.length && items.every((item, i) =>
      item.name === matches[i].name && item.description === matches[i].description &&
      item.input?.hint === matches[i].input?.hint);
  }

  function show(items: AgentCommand[], index = -1) {
    close();
    if (!items.length) return;
    original = input.value;
    matches = items;
    menu.setAttribute("aria-label", tr("可用命令"));
    extend(0);
    composer.append(menu);
    menu.scrollTop = 0;
    input.setAttribute("aria-controls", menu.id);
    input.setAttribute("aria-autocomplete", "list");
    if (index >= 0) highlight(index);
  }

  function update(next: readonly AgentCommand[] | undefined | null) {
    const previous = commands;
    commands = next;
    // Pi can announce commands after it becomes idle. Only honor a prefix
    // explicitly typed here while waiting. Blur and Escape clear it.
    if (!matches.length) {
      if (original && (next === null || !current())) close();
      else if (original && next?.length) show(commandMatches(next, original));
      return;
    }
    if (!current()) return close();
    if (next === previous) return;
    const items = commandMatches(next || [], original);
    if (same(items)) return;
    const index = items.findIndex(item => item.name === matches[selected]?.name);
    if (selected >= 0 && index < 0) {
      // A selection removed by an asynchronous notification must not turn
      // the next confirm keystroke into sending the unfinished command.
      close();
      selectionLost = input.value;
    } else show(items, index);
  }

  function keydown(e: KeyboardEvent) {
    if (composing) return e.key === "Enter";
    if (!localKey(e)) return false;
    if (selectionLost && e.key === "Enter" && current(selectionLost)) {
      close();
    } else if (!matches.length) {
      if (original && e.key === "Escape") close();
      return false;
    } else if (!current()) {
      close();
      return false;
    } else if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = e.key === "ArrowDown" ? selected + 1 : (selected < 0 ? 0 : selected) - 1;
      highlight((next + matches.length) % matches.length);
    } else if (e.key === "Tab" || (e.key === "Enter" && selected >= 0)) {
      if (!e.repeat) complete(Math.max(0, selected));
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  function detect() {
    if (commands === null || composing || inserting) return close();
    const text = input.value;
    if ((text[0] !== "/" && text[0] !== "$") || !current(text)) return close();
    if (!commands?.length) {
      close();
      if (isCommandQuery(text)) original = text;
      return;
    }
    const items = commandMatches(commands, text);
    if (items.length && selected < 0 && same(items)) {
      original = text;
      menu.scrollTop = 0;
    } else show(items);
  }
  input.addEventListener("input", e => (e as InputEvent).isComposing ? close() : detect(), { signal });
  input.addEventListener("compositionstart", () => { composing = true; close(); }, { signal });
  input.addEventListener("compositionend", () => { composing = false; detect(); }, { signal });
  input.addEventListener("blur", close, { signal });
  input.addEventListener("selectionchange", () => {
    if ((original || selectionLost) && !current(selectionLost || original)) close();
  }, { signal });
  return { update, keydown, dispose() { events.abort(); close(); } };
}
