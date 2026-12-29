import { commandMatches, commandText, isCommandQuery, type AgentCommand } from "../agents/completion.ts";
import { agentPaths } from "./agent-paths.ts";
import { agentSuggestions } from "./agent-suggestions.ts";
import { element, localKey } from "./dom.ts";
import { tr } from "./i18n.ts";

// Only an edit in this textarea opens the list. A background refresh must
// not claim Tab or redirect Enter as a person resumes a saved draft.
export function agentCompletion(
  composer: HTMLFormElement, input: HTMLTextAreaElement, origin: Parameters<typeof agentPaths>[2],
) {
  const list = agentSuggestions<AgentCommand>(composer, input, () => tr("可用命令"), (option, item) => {
    const hint = item.input?.hint;
    const label = [item.name, hint, item.description].filter(Boolean).join(" ");
    option.title = label;
    option.setAttribute("aria-label", tr("补全命令") + " " + label);
    const token = element("span", "", option);
    element("code", item.name, token).dir = "ltr";
    if (hint) element("small", hint, token);
    if (item.description) element("span", item.description, option);
  }, complete);
  const events = new AbortController();
  const { signal } = events;
  const paths = agentPaths(composer, input, origin, signal);
  let commands: readonly AgentCommand[] | undefined | null = null;
  let original = "";
  let composing = false;
  let composed = false;
  let inserting = false;
  let selectionLost = "";

  function close() {
    selectionLost = "";
    original = "";
    list.close();
  }

  function current(text = original) {
    return !composing && !composer.hidden && !input.readOnly && !input.disabled &&
      document.activeElement === input && input.value === text &&
      input.selectionStart === text.length && input.selectionEnd === text.length;
  }

  function complete(entry: AgentCommand) {
    if (!current()) return close();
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

  function same(items: AgentCommand[]) {
    return items.length === list.items.length && items.every((item, i) =>
      item.name === list.items[i].name && item.description === list.items[i].description &&
      item.input?.hint === list.items[i].input?.hint);
  }

  function show(items: AgentCommand[], index = -1) {
    close();
    if (!items.length) return;
    original = input.value;
    list.show(items, index);
  }

  function update(next: readonly AgentCommand[] | undefined | null, files: boolean) {
    paths.update(files);
    const previous = commands;
    commands = next;
    // Pi can announce commands after it becomes idle. Only honor a prefix
    // explicitly typed here while waiting. Blur and Escape clear it.
    if (!list.items.length) {
      if (original && (next === null || !current())) close();
      else if (original && next?.length) show(commandMatches(next, original));
      return;
    }
    if (!current()) return close();
    if (next === previous) return;
    const items = commandMatches(next || [], original);
    if (same(items)) return;
    const index = items.findIndex(item => item.name === list.active?.name);
    if (list.active && index < 0) {
      // A selection removed by an asynchronous notification must not turn
      // the next confirm keystroke into sending the unfinished command.
      close();
      selectionLost = input.value;
    } else show(items, index);
  }

  function keydown(e: KeyboardEvent) {
    if (composing) return e.key === "Enter";
    if (paths.keydown(e)) return true;
    if (!localKey(e)) return false;
    if (selectionLost && e.key === "Enter" && current(selectionLost)) {
      close();
    } else if (!list.items.length) {
      if (original && e.key === "Escape") close();
      return false;
    } else if (!current()) {
      close();
      return false;
    } else if (e.key === "Escape") close();
    else if (!list.keydown(e)) return false;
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
    if (items.length && !list.active && same(items)) {
      original = text;
      list.resetScroll();
    } else show(items);
  }
  input.addEventListener("input", e => {
    if ((e as InputEvent).isComposing || composing) {
      composed = e.isTrusted;
      paths.close();
      return close();
    }
    detect();
    // A quoted selection, restored draft or server refresh is not a request
    // to enumerate the working directory.
    if (e.isTrusted) paths.detect();
  }, { signal });
  input.addEventListener("compositionstart", () => {
    composing = true;
    composed = false;
    close();
    paths.close();
  }, { signal });
  input.addEventListener("compositionend", () => {
    composing = false;
    detect();
    // Use the actual edit, since compositionend can follow a cancellation.
    if (composed) paths.detect();
    composed = false;
  }, { signal });
  input.addEventListener("blur", close, { signal });
  input.addEventListener("selectionchange", () => {
    if ((original || selectionLost) && !current(selectionLost || original)) close();
  }, { signal });
  return { update, keydown, dispose() { events.abort(); close(); } };
}
