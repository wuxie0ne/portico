import { parentPath } from "../files/paths.ts";
import { tabLeaves } from "../workspace/layout.ts";
import { matchesSearch, searchTerms } from "../workspace/session-search.ts";
import { isResource, isTerminal, paneKey, samePane, validResource } from "../workspace/target.ts";
import { filesPath } from "./files.ts";
import { form } from "./auth.ts";
import { $, element } from "./dom.ts";
import { tr } from "./i18n.ts";
import { displayHost, hostBadge, machine } from "./machines.ts";
import { terminalDirectory, undoNotice } from "./sessions.ts";
import {
  assignSession,
  currentWorkspace,
  layoutReady,
  openNewTab,
  terminalTabs,
  workspaces,
} from "./tabs.ts";
import {
  active,
  currentTarget,
  focusPane,
  navigate,
  openPane,
  page,
  panels,
  resourceOpeners,
  small,
  splitPane,
  visitPane,
} from "./workspace.ts";

const resourceKinds = {
  files: ["文件", "folder"],
  changes: ["Git 变更", "branch"],
  preview: ["文件预览", "eye"],
};

// Terminals, conversations and host resources share layout and focus. Only
// terminal targets may ever open the terminal stream or request an input grant.
export function resourceInfo(t) {
  const { path, kind } = t.view;
  const cwd = kind === "preview" ? parentPath(path) : kind === "files" ? filesPath(t) : path;
  return { ...t, cwd, session: t.label, records: [], state: "unknown" };
}
export function resourceRevision(base, head) {
  return [base, head].filter((id) => typeof id === "string")
    .map((id) => id.slice(0, 10)).join(" → ");
}
export function resourceLabel({ kind, path, base, head }: import("../workspace/target.ts").Target["view"], fullPath = false) {
  const name = fullPath ? path : path.split("/").filter(Boolean).at(-1) || "/";
  return !fullPath && kind === "preview" ? name :
    [tr(head ? "提交比较" : resourceKinds[kind][0]), name, resourceRevision(base, head)]
      .filter(Boolean).join(" · ");
}
export function localizeResources(tabs) {
  for (const tab of tabs)
    for (const { target } of tabLeaves(tab.layout))
      if (isResource(target) && target.view.kind !== "files") target.label = resourceLabel(target.view);
}
export function openResources() {
  const rows = [];
  for (const group of workspaces) {
    for (const tab of group.tabs) {
      for (const { target } of tabLeaves(tab.layout)) {
        if (!isResource(target) || !machine(target.host)?.available) continue;
        const files = target.view.kind === "files";
        const path = files ? filesPath(target) : target.view.path;
        const title = target.label || resourceLabel({ ...target.view, path });
        const detail = [displayHost(target.host), group.name, path]
          .filter(Boolean).join("  /  ");
        rows.push({ target, title, detail, text: [title, detail, target.host, tab.name] });
      }
    }
  }
  return rows;
}

// On a phone the sidebar replaces the desktop tab strip. Include open
// resources even when the host has no active terminals or conversations.
const phoneViews = new Map();
export function resourceRows(grouped) {
  const section = $("#openViews");
  section.hidden = true;

  const terms = searchTerms($("#search").value);
  const rows = openResources();
  const live = new Set();
  for (const row of rows) {
    const { target, detail } = row;
    row.hidden = !matchesSearch(terms, row.text);
    if (grouped || row.hidden || (!small.matches && target.view.kind !== "files")) continue;
    const key = paneKey(target);
    live.add(key);
    let button = phoneViews.get(key);
    if (!button) {
      button = element("button", "", section);
      element("i", "", button);
      element("b", "", button);
      element("small", "", button);
      phoneViews.set(key, button);
      button.onclick = () => openPane(button.target);
    }
    hostBadge(button.querySelector("i"), machine(target.host), resourceKinds[target.view.kind][1]);
    button.target = target;
    button.classList.toggle("active", samePane(target, currentTarget()));
    button.querySelector("b").textContent = row.title;
    button.querySelector("small").textContent = detail;
    if (section.children[live.size - 1] !== button)
      section.insertBefore(button, section.children[live.size - 1] || null);
    section.hidden = false;
  }
  for (const [key, button] of phoneViews) {
    if (!live.has(key)) {
      phoneViews.delete(key);
      button.remove();
    }
  }
  return rows;
}

// Keep a useful terminal width. Stack views in a tall side pane and open a
// tab when another split would leave neither view enough room to work.
function placeResource(panel, kind, wholeTab) {
  const empty = !active?.target && panels.has(active)
    ? active : [...panels].find((p) => !p.target);
  if (empty || small.matches || panels.size >= 4) return empty;
  if (wholeTab) {
    const width = $("#terminalPanel").clientWidth;
    function minimum(node) {
      if (!node?.classList.contains("split")) return 300;
      const left = node.firstElementChild, right = node.lastElementChild;
      const a = minimum(left), b = minimum(right);
      if (node.classList.contains("vertical")) return Math.max(a, b);
      const share = (Number(left.style.flexGrow) || 1) / 2;
      return Math.max(a / share, b / (1 - share)) + 10;
    }
    const size = Math.max(300, width * 0.3);
    if (width - size < minimum($("#terminalPanel").firstElementChild)) return;
    return splitPane(panel, "horizontal", false, false, 2 * (1 - size / width), true);
  }
  const { width, height } = panel.root.getBoundingClientRect();
  const files = kind === "files";
  const tree = panel.target?.view?.kind === "files";
  const oldMin = tree ? 240 : isTerminal(panel.target) ? 420 : 316;
  const newMin = files ? 244 : 332;
  if (height >= 600 && (width < oldMin + newMin || width < height * 0.9))
    return splitPane(panel, "vertical", false);
  if (width >= oldMin + newMin) {
    const preferred = tree ? 0.65 : files ? 1.35 : 1.12;
    const ratio = Math.max(2 * oldMin / width, Math.min(preferred, 2 - 2 * newMin / width));
    return splitPane(panel, "horizontal", false, false, ratio);
  }
}
export function resourceTarget(host, kind, path, base, head) {
  const id = crypto.randomUUID();
  const view = { kind, path, base, head };
  return {
    host, session_id: "view:" + id, block_id: id,
    label: kind === "files" ? "" : resourceLabel(view), view,
  };
}
export function openResource(panel, kind, path, host = panel?.target?.host, base?, head?, wholeTab = false) {
  if (!layoutReady || !form.hidden || !panels.has(panel) || !machine(host)?.files)
    return;
  if (!validResource(kind, path, base, head))
    return undoNotice(tr("无法打开此路径"), null, 3500);
  // Focus the same file in this workspace without replacing any other
  // user's view, in-progress editor, terminal, or pending permission request.
  if (kind !== "files") for (const tab of terminalTabs) {
    for (const { target } of tabLeaves(tab.layout)) {
      if (isResource(target) && target.host === host &&
          target.view.kind === kind && target.view.path === path &&
          target.view.base === base && target.view.head === head)
        return visitPane(target);
    }
  }
  const target = resourceTarget(host, kind, path, base, head);
  navigate("panes");
  const destination = placeResource(panel, kind, wholeTab);
  if (destination) focusPane(destination);
  assignSession(currentWorkspace, target);
  if (destination) {
    if (panel.target) resourceOpeners.set(target, panel.target);
    destination.open(target);
    destination.focus();
  } else openNewTab(target);
  return target;
}

// The menu and the palette must agree about the comparison they will open.
export function directoryCommands(panel) {
  const { target, generation } = panel;
  if (!target || !machine(target.host)?.files) return [];
  const commands = [];
  const open = (kind) => () => {
    if (active === panel && panel.generation === generation && panel.target === target)
      openDirectoryView(panel, kind);
  };
  commands.push(["在窗格中打开文件树", "folder", open("files")]);
  if (target.view?.kind !== "changes" || target.view.base)
    commands.push([target.view?.base ? "在窗格中打开当前工作树变更" : "在窗格中打开 Git 变更",
      "branch", open("changes")]);
  return commands;
}

// Resolve a directory only after the gesture and discard late replies if the
// user switched views. A pane is pinned to this host and this absolute path.
export async function openDirectoryView(panel, kind) {
  const { target, generation } = panel;
  const valid = () => active === panel && panels.has(panel) && panel.target === target &&
    panel.generation === generation && form.hidden && page === "panes";
  if (!target || !machine(target.host)?.files) return;
  try {
    const directory = await terminalDirectory(target, AbortSignal.timeout(6000));
    if (valid() && directory.startsWith("/")) openResource(panel, kind, directory);
  } catch {
    if (valid()) undoNotice(tr("无法获取当前目录"), null, 3500);
  }
}

export { resourceKinds };
