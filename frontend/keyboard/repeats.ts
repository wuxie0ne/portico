// Customizable select pickers focus their options. Some system pickers
// instead deliver keystrokes to the open select itself.
export function inSelectPicker(event: Event) {
  const target = event.target;
  return target instanceof HTMLOptionElement ||
    (target instanceof HTMLSelectElement && target.matches(":is(:open)"));
}

const physicalKey = (e: KeyboardEvent) => e.code || String(e.keyCode);

function navigation(e: KeyboardEvent, target: Element | null) {
  // These editors can use Tab for indentation or file completion.
  if (!target || target.closest(".cm-content, .agentInput, .terminalDraft textarea")) return false;
  if (e.key === "Tab") return true;
  // An open native picker moves focus between its options. A closed
  // field can commit a setting on a single arrow key.
  return /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(e.key) &&
    (inSelectPicker(e) || !target.closest('select,input:is([type="number"],[type="range"],[type="radio"])'));
}

// Install once per document, including an opaque reader. Key data stays in
// that document. Repeating a key never starts input on another surface.
export function guardRepeatedKeys(writable?: (surface: Element) => boolean) {
  const consumed = new Set<string>();
  const pressedHere = new Set<string>();
  window.addEventListener("keyup", e => {
    const key = physicalKey(e);
    pressedHere.delete(key);
    consumed.delete(key);
  }, true);
  // Even leaving and returning to the same control ends its gesture.
  window.addEventListener("blur", () => pressedHere.clear(), true);
  window.addEventListener("focusin", () => pressedHere.clear(), true);
  window.addEventListener("blur", () => consumed.clear());
  window.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    const key = physicalKey(e);
    const target = e.target instanceof Element ? e.target : null;
    const terminal = target?.closest(".terminalSurface, .terminalInput");
    if (!e.repeat) {
      consumed.delete(key);
      if (!terminal || writable?.(terminal)) pressedHere.add(key);
      else pressedHere.delete(key);
    } else if (consumed.has(key) || (e.key === "Enter" && target?.closest("button")) ||
        (!pressedHere.has(key) && (terminal || !navigation(e, target)))) {
      // A button such as the input lock must only activate once per press.
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  // Shortcuts own all repeats even if focus stays and a modifier is released.
  return (e: KeyboardEvent) => { consumed.add(physicalKey(e)); };
}
