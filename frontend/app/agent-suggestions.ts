import { element } from "./dom.ts";

// The command, path and directory lists all keep focus and the caret in
// their field. Scroll only this list, never the transcript or the dialog.
export function agentSuggestions<T>(
  parent: HTMLElement, input: HTMLTextAreaElement | HTMLInputElement,
  label: () => string, render: (option: HTMLButtonElement, item: T) => void,
  accept: (item: T) => void,
) {
  const menu = document.createElement("div");
  menu.id = "agent-suggestions-" + crypto.randomUUID();
  menu.className = "agentCompletion";
  menu.role = "listbox";
  let items: T[] = [];
  let selected = -1;

  function close() {
    if (!items.length) return;
    items = [];
    selected = -1;
    menu.remove();
    menu.replaceChildren();
    input.removeAttribute("aria-controls");
    input.removeAttribute("aria-autocomplete");
    input.removeAttribute("aria-activedescendant");
  }

  function highlight(index: number) {
    if (!menu.children[index]) extend(index);
    menu.children[selected]?.setAttribute("aria-selected", "false");
    selected = index;
    const option = menu.children[index] as HTMLElement;
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight;
  }

  // A skill-heavy session can advertise hundreds of items. Only build the
  // first screen on each keystroke. All names still participate in filtering.
  function extend(index: number) {
    const fragment = document.createDocumentFragment();
    const end = Math.min(index + 12, items.length);
    for (let i = menu.childElementCount; i < end; i++) {
      const item = items[i];
      const option: HTMLButtonElement = element("button", "", fragment);
      option.type = "button";
      option.tabIndex = -1;
      option.id = menu.id + "-" + i;
      option.role = "option";
      option.setAttribute("aria-posinset", String(i + 1));
      option.setAttribute("aria-setsize", String(items.length));
      option.setAttribute("aria-selected", "false");
      render(option, item);
      option.onmousedown = e => e.preventDefault();
      option.onclick = () => {
        if (option.isConnected) accept(item);
      };
    }
    menu.append(fragment);
  }
  menu.onscroll = () => {
    if (menu.childElementCount < items.length && menu.scrollTop + menu.clientHeight + 75 >= menu.scrollHeight)
      extend(menu.childElementCount);
  };

  function show(rows: T[], index = -1) {
    close();
    if (!rows.length) return;
    items = rows;
    menu.setAttribute("aria-label", label());
    extend(0);
    parent.append(menu);
    menu.scrollTop = 0;
    input.setAttribute("aria-controls", menu.id);
    input.setAttribute("aria-autocomplete", "list");
    if (index >= 0) highlight(index);
  }

  function keydown(e: KeyboardEvent) {
    if (!items.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = e.key === "ArrowDown" ? selected + 1 : (selected < 0 ? 0 : selected) - 1;
      highlight((next + items.length) % items.length);
    } else if (e.key === "Tab" || (e.key === "Enter" && selected >= 0)) {
      if (!e.repeat) accept(items[Math.max(0, selected)]);
    } else return false;
    return true;
  }
  return { close, show, keydown, resetScroll() { menu.scrollTop = 0; }, get items() { return items; }, get active() { return items[selected]; } };
}
