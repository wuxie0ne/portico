type KeyAction =
  | "engine" | "copy" | "browser" | "cancel" | "encode"
  | { input: string };

interface KeyboardState {
  hasSelection(): boolean;
  hasBracketedPaste(): boolean;
  wasmTerm: { getKittyKeyboardFlags(): number };
}

const controls = new Map([
  ["[", "\x1b"], ["i", "\t"], ["m", "\r"], ["v", "\x16"],
]);

// Prefer the layout's shortcut letter, including remapped Latin layouts.
// A non-Latin input source may only identify C/V by physical position.
function shortcutLetter(event: KeyboardEvent) {
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase();
  if (event.key.length === 1 && event.key.charCodeAt(0) > 127 && /^Key[CV]$/.test(event.code))
    return event.code[3].toLowerCase();
  return event.key;
}

export function terminalKey(event: KeyboardEvent, term: KeyboardState, apple: boolean): KeyAction {
  const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
  if (!metaKey && !ctrlKey && !(shiftKey && (key === "Enter" || key === "Insert"))) return "engine";

  // Preserve the native paste gesture, including clipboard images. Command
  // editing defaults can also generate a second beforeinput on the textarea.
  const letter = shortcutLetter(event);
  if (metaKey) {
    if (!altKey && !ctrlKey && letter === "c") return "copy";
    if (!altKey && !ctrlKey && letter === "v") return "browser";
    if (!apple) return "engine";
    return ["Backspace", "Delete", "Enter"].includes(key) ? "cancel" : "browser";
  }
  if (event.getModifierState("AltGraph")) return "engine";
  if (!altKey) {
    if (key === "Insert" && shiftKey) return "browser";
    if (ctrlKey && (key === "Insert" || (letter === "c" && (shiftKey || term.hasSelection()))))
      return "copy";
    if (ctrlKey && shiftKey && letter === "v") return "browser";
  }

  if (!term.wasmTerm.getKittyKeyboardFlags()) {
    if (!altKey && key === "Enter")
      return { input: term.hasBracketedPaste() ? "\x1b[200~\n\x1b[201~" : "\x1b[13;2u" };
    if (ctrlKey && !shiftKey) {
      // libghostty emits CSI-u for some traditional control aliases.
      const control = controls.get(letter);
      if (control) return { input: (altKey ? "\x1b" : "") + control };
    }
  }
  // ghostty-web reserves physical Ctrl+V even with Alt or another layout.
  if (ctrlKey && event.code === "KeyV") return "encode";
  return "engine";
}
