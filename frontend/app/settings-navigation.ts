import { $ } from "./dom.ts";
import { updateActivity } from "./overview.ts";
import { ade } from "./tasks.ts";
import { active, goBack, navigate, page, small } from "./workspace.ts";

function restore(control: HTMLElement, fallback: string) {
  if (control && control !== document.body &&
      !(small.matches && control.matches("input, textarea, [contenteditable]"))) {
    control.focus({ preventScroll: true });
    if (document.activeElement === control) return;
  }
  $(fallback)?.focus({ preventScroll: true });
}

function rememberWork() {
  const opener = document.activeElement as HTMLElement;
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
  const source = page, pane = active, target = pane?.target;
  return () => {
    if (small.matches && source === "filesDialog") {
      navigate("filesDialog");
      if (!$("#filesDialog").hidden) return restore(opener, "#filesClose");
    }
    // A process that exited while away can still have a readable last frame.
    const same = active === pane && active?.target === target && !active?.missing &&
      (!active?.socket || active.socket.readyState < WebSocket.CLOSING);
    if (small.matches && (source === "home" || !same || !target)) {
      goBack();
      return restore(opener, "#machineOpen");
    }
    // Only the pane can decide whether input is writable. A replacement
    // target must not inherit the original terminal's keyboard focus.
    const focusWorkspace = source === "panes" && same &&
      (opener === document.body || opener?.matches("#machineOpen, .terminalInput"));
    navigate("panes", { focusWorkspace });
    if (!small.matches && !focusWorkspace)
      restore(same ? opener : null, '#terminalTabs [aria-selected="true"]');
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
  if (page !== "machines" && page !== "ports") resumeWork = rememberWork();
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
