import { $ } from "./dom.ts";
import { updateActivity } from "./overview.ts";
import { ade } from "./tasks.ts";
import { active, goBack, navigate, page, small } from "./workspace.ts";

function restore(control: HTMLElement, fallback: string) {
  if (control?.isConnected && control !== document.body &&
      !(small.matches && control.matches("input, textarea, [contenteditable]"))) {
    control.focus({ preventScroll: true });
    if (document.activeElement === control) return;
  }
  $(fallback)?.focus({ preventScroll: true });
}

export function rememberWork(destination: string) {
  const focused = document.activeElement as HTMLElement;
  const opener = focused?.closest("select") ?? focused;
  if (page === "taskBoard") {
    const resume = ade.rememberBoard();
    return () => restore(resume() ?? opener, '#taskFilters [aria-pressed="true"]');
  }
  if (page === "overview") {
    return () => {
      navigate("overview");
      updateActivity();
      restore(opener, '#activityFilters [aria-pressed="true"]');
    };
  }
  const source = page, pane = active, target = pane?.target, generation = pane?.generation;
  // Keyboard entry to Settings has always returned to the pane. Other
  // navigation buttons remain keyboard targets in their own right.
  const terminal = opener?.matches(".terminalInput");
  const focusPane = source === "panes" &&
    (terminal || (destination === "machines" && opener?.id === "machineOpen"));
  // The file toolbar and tree reuse their controls across hosts and files.
  const inspector = opener?.closest("#filesDialog");
  const file = inspector?.querySelector(".fileTab.selected");
  const host = inspector && $("#fileHost").value;
  return () => {
    if (small.matches && source === "filesDialog") {
      navigate("filesDialog");
      if (!$("#filesDialog").hidden) return restore(opener, "#filesClose");
    }
    // A process that exited while away can still have a readable last frame.
    const sameFile = !inspector ||
      (file === inspector.querySelector(".fileTab.selected") && host === $("#fileHost").value);
    const same = sameFile && active === pane && active?.target === target && !active?.missing &&
      active?.generation === generation && (!terminal || pane?.root.contains(opener)) &&
      (!active?.socket || active.socket.readyState < WebSocket.CLOSING);
    if (small.matches && (source === "home" || !same || !target)) {
      goBack();
      return restore(opener, "#machineOpen");
    }
    // Only the pane can decide whether input is writable. A replacement
    // target must not inherit the original terminal's keyboard focus.
    navigate("panes", { focusWorkspace: false });
    if (small.matches) return;
    if (same && focusPane) {
      pane?.focus();
      if (pane?.root.contains(document.activeElement)) return;
    }
    restore(same && !focusPane ? opener : null, '#terminalTabs [aria-selected="true"]');
  };
}

// Keep one origin for this visit, even when switching between Settings and Ports.
let resumeWork: () => void;
let portsFromSettings = false;

// A sidebar switch can bypass both Back buttons. Release the saved pane and
// opener as soon as the user leaves these two pages.
export function leaveSettings(next: string) {
  if (next === "machines" || next === "ports") return;
  resumeWork = undefined;
  portsFromSettings = false;
}

export function enterSettings(next: "machines" | "ports") {
  if (page !== "machines" && page !== "ports")
    resumeWork = page === "panes" && !small.matches ? goBack : rememberWork(next);
  portsFromSettings = page === "machines" && next === "ports";
  navigate(next);
}

export function returnFromSettings() {
  if (page === "ports" && portsFromSettings) {
    navigate("machines");
    $("#portsOpen").focus();
    return;
  }
  (resumeWork ?? goBack)();
}
