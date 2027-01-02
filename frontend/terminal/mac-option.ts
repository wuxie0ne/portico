// macOS can supply an Option glyph or a dead key and also set AltGraph.
// Recover the US physical key for Ghostty's legacy and extended encoders.
// Remove when ghostty-web supports Option as Alt on both press and release.
const symbols: Record<string, string> = {
  Backquote: "`~", Minus: "-_", Equal: "=+", BracketLeft: "[{", BracketRight: "]}",
  Backslash: "\\|", Semicolon: ";:", Quote: "'\"", Comma: ",<", Period: ".>", Slash: "/?",
};

export function normalizeMacOption(event: KeyboardEvent) {
  if (!event.altKey || event.metaKey || event.isComposing || event.keyCode === 229 ||
      event.key === "Process" || event.defaultPrevented) return;

  const { code, shiftKey } = event;
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(code)) {
    key = shiftKey !== event.getModifierState("CapsLock") ? code[3] : code[3].toLowerCase();
  } else if (/^Digit[0-9]$/.test(code)) {
    key = shiftKey ? ")!@#$%^&*("[Number(code[5])] : code[5];
  } else if (code === "Space") {
    key = " ";
  } else {
    key = symbols[code]?.[Number(shiftKey)];
  }
  // Keep the original event so Ghostty can cancel the browser's text insertion.
  if (key && key !== event.key) Object.defineProperty(event, "key", { value: key });
  if (event.getModifierState("AltGraph")) {
    const state = event.getModifierState.bind(event);
    Object.defineProperty(event, "getModifierState", {
      value: (name: string) => name !== "AltGraph" && state(name),
    });
  }
}
