import { paneKey, type Target } from "../workspace/target.ts";
import { terminalHints, type Hint } from "../workspace/terminal-identity.ts";

let hints = new Map<string, Hint>();

export function refreshTerminalHints(...args: Parameters<typeof terminalHints>) {
  hints = terminalHints(...args);
}

export function terminalHint(target?: Target | null, withinHost = false) {
  if (!target || !hints.size) return "";
  const hint = hints.get(paneKey(target));
  if (!hint) return "";
  return withinHost ? hint.local : [hint.host, hint.local].filter(Boolean).join(" · ");
}

// Lists spanning multiple machines must identify the host even when there
// is no collision. Two hosts can also have the same display name.
export function terminalHost(target: Target, fallback: string) {
  return hints.size && hints.get(paneKey(target))?.host || fallback;
}
