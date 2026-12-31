import { acknowledge, tabSignals } from "./alerts.ts";
import { mapLayout, tabLeaves, type Leaf, type Tab } from "../workspace/layout.ts";
import { createWorkspaceModel, ensureSelection, reorderTab } from "../workspace/model.ts";
import { isAgent, isHostTerminal, paneKey, samePane, type Target } from "../workspace/target.ts";
import { saveAgentPositions } from "./agent-position.ts";
import { preserveAgentReaders } from "./agent-reader.ts";
import { arrangeView } from "./arrange.ts";
import { setCompactLabel } from "./compact-label.ts";
import { $, element, icon, localKey } from "./dom.ts";
import { allowFilesClose, filesPath, fitFiles, pruneFiles, revealTerminal, saveFilePositions } from "./files.ts";
import { countLabel, tr } from "./i18n.ts";
import { layoutSync } from "./layout-sync.ts";
import { displayHost, machine } from "./machines.ts";
import { workInfo } from "./overview.ts";
import { paneHistory } from "./pane-history.ts";
import { makePane } from "./pane.ts";
import { resources } from "./resources.ts";
import { drawRecent, sessionNumber } from "./session-list.ts";
import { createSession, endTerminal, rememberClosedView } from "./sessions.ts";
import { mac } from "./shortcuts.ts";
import { tabPreview } from "./tab-preview.ts";
import { terminalCache } from "./terminal-cache.ts";
import { paintProgram, programIcon } from "./program-icon.ts";
import { defaultTerminalName, terminalHint } from "./terminal-identity.ts";
import { localizeResources } from "./views.ts";
import {
  active,
  clonePane,
  contextActions,
  currentTarget,
  focusPane,
  inlineRename,
  navigate,
  panels,
  splitGroup,
  toggleSidebar,
  unzoom,
} from "./workspace.ts";
import { groupedRows, renderWorkspaces } from "./workspaces.ts";

let workspaceModel;
let workspaces;
let unassigned;
let workspaceOf;
let assignSession;
let appendWorkspaceTab;
let currentWorkspace;
let selectedTab;
let terminalTabs;
let tabStrip;

// Only the selected tab owns mounted panes. Other tabs retain a split tree
// independently of the short-lived, read-only terminal cache.
let layoutReady = false;
export function setLayoutReady(ready) {
  layoutReady = ready;
}
function tabTitle(tab, target) {
  if (tab.name) return tab.name;
  const info = target && workInfo?.(target);
  return info?.conversation || info?.session || target?.label || tr("终端");
}
function tabCaption(tab, target) {
  if (target?.view?.kind === "files" && !tab.layout.children) {
    const path = filesPath(target);
    return { title: tab.name || target.label || path.split("/").filter(Boolean).at(-1) || "/", automatic: false, glyph: "folder" as const };
  }
  const saved = tabTitle(tab, target);
  const info = isHostTerminal(target) && workInfo?.(target);
  const automatic = !tab.name && isHostTerminal(target) && defaultTerminalName(saved);
  const title = automatic ? info?.work || tr("终端") : saved;
  return { title, automatic, glyph: programIcon(info?.program) };
}
export function openPaneLabels() {
  const opened = new Map();
  for (const group of workspaces) {
    for (const tab of group.tabs) {
      const leaves = tabLeaves(tab.layout);
      const label =
        leaves.length > 1
          ? tabCaption(tab, leaves.find((leaf) => leaf.target)?.target).title
          : tab.name || "";
      for (const { target } of leaves)
        if (target) opened.set(paneKey(target), label);
    }
  }
  return opened;
}
export function useWorkspace(group) {
  if (currentWorkspace === group) return;
  tabStrip.replaceChildren();
  currentWorkspace = group;
  terminalTabs = group.tabs;
}
export function switchWorkspace(group) {
  if (!layoutReady || !workspaces.includes(group)) return;
  useWorkspace(group);
  if (group.selected !== selectedTab) selectTab(group.selected);
  else navigate("panes");
}
export function locatePane(target, group = workspaceOf(target)) {
  for (const tab of group.tabs) {
    const leaf = tabLeaves(tab.layout).find((item) => samePane(item.target, target));
    if (leaf) return { group, tab, leaf };
  }
}
export function tabForTarget(target, group = currentWorkspace) {
  return locatePane(target, group)?.tab;
}

// The session feed can arrive before the create response. A tab opened or
// moved in the meantime already has an owner, even in Unassigned.
export function placeNewSession(group, target) {
  if (!workspaces.includes(group) || workspaceOf(target) !== unassigned ||
      tabForTarget(target, unassigned)) return false;
  assignSession(group, target);
  saveLayout();
  return true;
}

// Session actions can target an unmounted tab even after cache eviction.
export function updateBackgroundTabs(matches, label?) {
  if (label == null) terminalCache.invalidate(matches);
  function update(item) {
    if (!matches(item.target)) return item;
    if (label == null) return null;
    item.target.label = label;
    return item;
  }
  for (const group of workspaces) {
    for (const tab of [...group.tabs]) {
      if (tab === selectedTab) continue;
      const layout = mapLayout(tab.layout, update);
      if (layout) tab.layout = layout;
      else removeTab(tab, group);
    }
    ensureSelection(group);
  }
  saveLayout();
}
export function saveLayout({ fromPeer = false, focusOnly = false } = {}) {
  if (!layoutReady || !active || document.readyState === "loading") return;
  fitFiles?.();
  function read(el) {
    if (el.matches("article")) {
      const p = [...panels].find((p) => p.root === el);
      if (!p.leaf || p.leaf.target !== p.target) {
        if (
          !p.target &&
          p.leaf?.target &&
          !machine(p.leaf.target.host)?.available
        )
          return p.leaf;
        p.leaf = { target: p.target };
      }
      p.leaf.active = p === active;
      return p.leaf;
    }
    return {
      direction: el.classList.contains("vertical") ? "vertical" : "horizontal",
      ratio: el.firstElementChild.style.flexGrow || "1",
      children: [read(el.firstElementChild), read(el.lastElementChild)],
    };
  }
  selectedTab.layout = read($("#terminalPanel").firstElementChild);
  const snapshot = workspaceModel.snapshot(currentWorkspace, selectedTab);
  // Focus is device-local. Preserve the selection immediately without
  // rebuilding every tab, workspace row and shared layout on each Alt+N.
  if (focusOnly) {
    for (const { row, target } of groupedRows.values())
      row.classList.toggle("active", samePane(target, currentTarget()));
  } else renderTabs();
  paneHistory.sync(fromPeer);
  if (focusOnly) layoutSync.remember(snapshot);
  else layoutSync.save(snapshot);
}
export function restoreLayout(saved, live = false) {
  const initial = workspaceModel.restore(saved);
  if (!initial) return false;
  for (const group of workspaces) localizeResources(group.tabs);
  currentWorkspace = initial;
  terminalTabs = initial.tabs;
  const previous = selectedTab;
  selectedTab = initial.selected;
  if (!live) navigate("panes");
  if (live && previous.layout === selectedTab.layout) return true;
  unzoom();
  mountTab(selectedTab);
  return true;
}

// Keep the live terminal and draft together when moving a pane.
// Only views leaving the visible layout go through the cache.
type TabOptions = { target?: Target; focus?: Leaf; closing?: boolean; rebuild?: boolean };
export function mountTab(tab, { target: requested, focus, closing }: TabOptions = {}) {
  const leaves = tabLeaves(tab.layout);
  const mounted = new Map();
  const previous = [...panels];
  const container = $("#terminalPanel");
  // Scroll events can lag a frame. Offsets read as zero once detached.
  const restoreFiles = saveFilePositions();
  const restorePositions = resources?.savePositions();
  const restoreConversations = saveAgentPositions();
  const restoreReaders = preserveAgentReaders();
  container.replaceChildren();
  panels.clear();
  for (const p of previous) {
    const item = leaves.find(
      (leaf) => leaf === p.leaf || samePane(leaf.target, p.target),
    );
    if (item) mounted.set(item, p);
    else if (
      !closing &&
      p.term &&
      p.reusable() &&
      tabForTarget(p.target, workspaceOf(p.target))
    )
      terminalCache.park(p);
    else p.dispose();
  }
  const chosen =
    focus ||
    leaves.find((item) =>
      requested ? samePane(item.target, requested) : item.active,
    ) ||
    leaves[0];
  let next;
  function load(item) {
    if (item.children) {
      const [left, right] = item.children.map(load);
      return splitGroup(item.direction, left, right, Number(item.ratio));
    }
    const target = item.target;
    let p = mounted.get(item);
    if (p?.target && target && p.target.label !== target.label) {
      p.target.label = target.label;
      p.title();
    }
    if (!p) {
      const available = target && machine(target.host)?.available;
      if (available && samePane(requested, target)) target.label = requested.label;
      if (available) p = terminalCache.restore(target);
      if (!p) {
        p = makePane(clonePane());
        if (available) p.open(target);
      }
    }
    panels.add(p);
    if (item === chosen) next = p;
    p.leaf = item;
    p.root.style.flexGrow = "";
    for (const el of p.root.querySelectorAll("[data-part]")) {
      if (item === leaves[0]) el.id = el.dataset.part;
      else el.removeAttribute("id");
    }
    return p.root;
  }
  container.append(load(tab.layout));
  restoreReaders?.();
  restorePositions?.();
  restoreFiles();
  restoreConversations();
  for (const p of panels) if (p.term) p.term.refresh?.(0, p.term.rows - 1);
  focusPane(next);
  terminalCache.trim(previous.length);
}
export function openNewTab(target) {
  const added = { layout: { target, active: true } };
  terminalTabs.push(added);
  selectTab(added, { target });
}
export function selectTab(tab, options: TabOptions = {}) {
  if (!layoutReady || !terminalTabs.includes(tab)) return;
  if (tab === selectedTab && !options.rebuild) return;
  navigate("panes");
  revealTerminal?.();
  layoutReady = false;
  unzoom();
  selectedTab = tab;
  try {
    mountTab(tab, options);
  } finally {
    layoutReady = true;
  }
  saveLayout();
  revealTab();
  active.focus();
}
export function removeTab(tab, group = currentWorkspace) {
  workspaceModel.remove(tab, group);
}
export function closeTab(tab) {
  const index = terminalTabs.indexOf(tab);
  if (index < 0 || !layoutReady) return;
  if (!allowFilesClose(tabLeaves(tab.layout).map(leaf => leaf.target))) return;
  if (tab === selectedTab && panels.size === 1 && active.target)
    rememberClosedView(active);
  const closed = tabLeaves(tab.layout);
  terminalCache.invalidate(target => closed.some(item => samePane(item.target, target)));
  removeTab(tab);
  queueMicrotask(pruneFiles);
  if (tab === selectedTab) {
    if (!terminalTabs.length) terminalTabs.push({ layout: {} });
    selectTab(terminalTabs[Math.min(index, terminalTabs.length - 1)], {
      closing: true,
    });
    if (!active.target) toggleSidebar(true);
  } else {
    saveLayout();
  }
}
export function moveTab(tab, index) {
  if (!reorderTab(terminalTabs, tab, index)) return;
  saveLayout();
  revealTab();
}
export function revealTab(row: HTMLElement = selectedTab.row) {
  if (tabStrip.scrollWidth > tabStrip.clientWidth)
    row?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
// A host refresh can widen earlier tabs without resizing the strip itself.
// Keep the keyboard target or current tab visible unless the user scrolled
// away. Losing a preview's source row would also dismiss the focused menu.
function visibleTabAnchor() {
  if (draggingTab || tabStrip.querySelector("input")) return null;
  const row = tabPreview.focusedRow() || document.activeElement?.closest("#terminalTabs > div") ||
    selectedTab.row;
  if (!row?.isConnected) return null;
  const strip = tabStrip.getBoundingClientRect();
  const bounds = row.getBoundingClientRect();
  return bounds.width > 0 && bounds.left >= strip.left - 1 && bounds.right <= strip.right + 1
    ? row : null;
}
function adjacentTab(tab, step) {
  const count = terminalTabs.length;
  return terminalTabs[(terminalTabs.indexOf(tab) + step + count) % count];
}
export function cycleTab(step) {
  selectTab(adjacentTab(selectedTab, step));
  acknowledge(active?.target);
}
function renameTab(tab) {
  tabPreview.hide();
  // Identity hints are local presentation. Never persist one as a tab name.
  const target = tabLeaves(tab.layout).find((leaf) => leaf.target)?.target;
  inlineRename(
    tab.row,
    tab.button,
    tabTitle(tab, target),
    tr("标签页改名"),
    80,
    (name) => {
      tab.name = name;
      saveLayout();
    },
  );
}
function tabMenu(tab) {
  const index = terminalTabs.indexOf(tab);
  return [
    [tr("标签页改名"), "pencil", () => renameTab(tab)],
    tab.name && [
      tr("恢复自动标题"),
      "refresh",
      () => {
        delete tab.name;
        saveLayout();
      },
    ],
    tab !== selectedTab &&
      tabLeaves(tab.layout).some((item) => item.target) && [
        tr("合并到当前标签页…"),
        "split",
        () => arrangeView({ tab }),
      ],
    terminalTabs.length > 1 && [
      tr("向前移动标签页"),
      "previous",
      index > 0 && (() => moveTab(tab, index - 1)),
    ],
    terminalTabs.length > 1 && [
      tr("向后移动标签页"),
      "next",
      index < terminalTabs.length - 1 && (() => moveTab(tab, index + 1)),
    ],
    null,
    terminalInTab(tab)
      ? [tr("隐藏，保持后台运行"), "minus", () => closeTab(tab)]
      : [tr("关闭标签页，保留会话"), "x", () => closeTab(tab)],
    terminalInTab(tab) && [tr("结束终端…"), "x", () => requestTabClose(tab), true],
  ];
}
let draggingTab,
  nextTabID = 0;
export function endTabDrag() {
  draggingTab = null;
}
function terminalInTab(tab) {
  const target = tab.layout.target;
  if (tab === selectedTab && active?.missing && samePane(target, active.target)) return null;
  return isHostTerminal(target) ? target : null;
}
function requestTabClose(tab) {
  // A split layout can contain several unrelated hosts and agent sessions.
  // Only a tab representing one terminal has a single destructive target.
  const target = terminalInTab(tab);
  if (target) return endTerminal(target, tab.close);
  closeTab(tab);
}
function buildTab(tab) {
  const row = (tab.row = element("div", "", tabStrip));
  const button = (tab.button = element("button", "", row));
  element("i", "", button).className = "programIcon";
  element("bdi", "", button);
  element("small", "", button);
  button.id = "terminalTab" + ++nextTabID;
  button.setAttribute("role", "tab");
  button.setAttribute("aria-controls", "terminalPanel");
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-keyshortcuts", "ArrowDown Shift+F10");
  const showMenu = contextActions(row, () => tabMenu(tab));
  const close = (tab.close = element("button", "", row));
  tabPreview.bind(tab);
  icon(close, "x");
  close.onclick = () => requestTabClose(tab);
  button.onclick = () => {
    button.blur();
    if (tab === selectedTab) active.focus();
    else selectTab(tab);
    acknowledge(active?.target);
  };
  row.onclick = (e) => {
    if (e.target === row) button.click();
  };
  button.ondblclick = () => renameTab(tab);
  button.onkeydown = (e) => {
    const plain = localKey(e);
    if (e.key === "ArrowDown" && plain) {
      e.preventDefault();
      return tabPreview.enter(tab);
    }
    // Some browsers deliver Shift+F10 without a contextmenu event.
    if ((plain && e.key === "ContextMenu") || (e.key === "F10" && localKey(e, "Shift"))) {
      e.preventDefault();
      if (!e.repeat) showMenu();
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) {
      // Focus a background tab's menu without changing the merge destination.
      if (localKey(e, mac ? "Meta" : "Ctrl")) {
        e.preventDefault();
        return adjacentTab(tab, step).button.focus();
      }
      if (localKey(e, "Shift")) {
        e.preventDefault();
        moveTab(tab, terminalTabs.indexOf(tab) + step);
        return button.focus();
      }
      if (!plain) return;
      selectTab(adjacentTab(tab, step));
    } else if (!plain) return;
    else if (e.key === "Home") selectTab(terminalTabs[0]);
    else if (e.key === "End") selectTab(terminalTabs.at(-1));
    else if (e.key === "Delete" || e.key === "F2") {
      e.preventDefault();
      if (e.repeat) return;
      if (e.key === "F2") return renameTab(tab);
      requestTabClose(tab);
    } else return;
    e.preventDefault();
    acknowledge(active?.target);
    selectedTab.button.focus();
  };
  row.draggable = true;
  row.ondragstart = (e) => {
    if (row.querySelector("input")) return e.preventDefault();
    draggingTab = tab;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("application/x-portico-tab", "tab");
  };
  row.ondragend = endTabDrag;
  row.ondragover = (e) => {
    if (draggingTab) e.preventDefault();
  };
  row.ondrop = (e) => {
    if (!draggingTab) return;
    e.preventDefault();
    moveTab(draggingTab, terminalTabs.indexOf(tab));
    endTabDrag();
  };
}
export function renderTabs() {
  if (!layoutReady) return;
  let anchor: HTMLElement | null | undefined;
  const owners = new Map<string, string[]>();
  const captions = terminalTabs.map((tab) => {
    const leaves = tabLeaves(tab.layout);
    const targets = leaves.map((item) => item.target).filter(Boolean);
    const target = targets[0];
    const { title, automatic, glyph } = tabCaption(tab, target);
    if (!owners.has(title)) owners.set(title, []);
    owners.get(title).push(target?.host);
    return { tab, leaves, targets, title, automatic, glyph };
  });
  captions.forEach(({ tab, leaves, targets, title, automatic, glyph }, index) => {
    if (!tab.row) buildTab(tab);
    const { row, button, close } = tab;
    const selected = tab === selectedTab;
    const hint = tab.name ? "" : isHostTerminal(targets[0]) ? terminalHint(targets[0]) :
      isAgent(targets[0]) ? workInfo?.(targets[0])?.hostHint : "";
    const hosts = owners.get(title);
    const number = automatic && hosts.length > 1 ? sessionNumber(targets[0]) : "";
    const host = automatic && hosts.some(id => id !== targets[0].host) ? displayHost(targets[0].host) : "";
    const suffix = [number, host || hint].filter(Boolean).map(text => " · " + text).join("");
    const caption = title + suffix;
    if (selected) {
      $("#terminalPanel").classList.toggle(
        "sessionInTab",
        leaves.length === 1 && title === targets[0]?.label,
      );
    }
    const records = targets.map((t) => workInfo?.(t)).filter(Boolean);
    const state = ["blocked", "error", "working", "done"].find((key) =>
      records.some((record) => record.state === key),
    );
    const status = records.find((record) => record.state === state)?.status;
    tabSignals(button, tab.layout);
    const [mark, name, context] = button.children;
    if (anchor === undefined &&
        (name.textContent !== title || context.textContent !== suffix ||
          (mark.dataset.program || "") !== glyph))
      anchor = visibleTabAnchor();
    row.dataset.state = state || "";
    if (leaves.length > 1) row.dataset.panes = leaves.length;
    else delete row.dataset.panes;
    row.classList.toggle("selected", selected);
    button.setAttribute("aria-selected", selected);
    button.tabIndex = close.tabIndex = selected ? 0 : -1;
    paintProgram(mark, glyph, targets[0]?.host);
    setCompactLabel(name, title);
    setCompactLabel(context, suffix);
    button.setAttribute("aria-description", tabPreview.description(targets));
    button.setAttribute(
      "aria-label",
      [caption, leaves.length > 1 && countLabel(leaves.length, " 个窗格"), status]
        .filter(Boolean)
        .join(" · "),
    );
    const ends = terminalInTab(tab);
    close.title = tr(ends ? "结束终端" : "关闭标签页，保留会话");
    close.setAttribute("aria-label", tr(ends ? "结束终端" : "关闭标签页") + " · " + caption);
    if (tabStrip.children[index] !== row)
      tabStrip.insertBefore(row, tabStrip.children[index] || null);
  });
  $("#terminalPanel").setAttribute("aria-labelledby", selectedTab.button.id);
  if (anchor) revealTab(anchor);
  tabPreview.sync();
  renderWorkspaces();
  drawRecent();
}

// A plain vertical mouse wheel browses either strip. Leave trackpad
// horizontal scrolling and modified gestures to the browser.
export function bindTabWheel(strip: HTMLElement) {
  strip.onwheel = (e) => {
    if (
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.shiftKey ||
      e.deltaX ||
      !e.deltaY ||
      strip.scrollWidth <= strip.clientWidth
    )
      return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? strip.clientWidth : 1;
    strip.scrollLeft += e.deltaY * unit;
  };
}
export function initTabs() {
  workspaceModel = createWorkspaceModel((tab: Tab & { row?: HTMLElement }) => tab.row?.remove());
  ({ workspaces, unassigned, workspaceOf, assignSession, appendWorkspaceTab } = workspaceModel);
  currentWorkspace = unassigned;
  selectedTab = unassigned.selected;
  terminalTabs = unassigned.tabs;
  tabStrip = $("#terminalTabs");

  // Opening the sidebar or the file editor can hide the active tab without
  // resizing the browser window. Keep the tab in view without changing focus.
  new ResizeObserver(() => revealTab()).observe(tabStrip);
  bindTabWheel(tabStrip);
  $("#addTab").onclick = () => createSession(undefined, { newTab: true });
  window.addEventListener("portico-language", () => {
    for (const group of workspaces) localizeResources(group.tabs);
    renderTabs();
  });
}

export {
  layoutReady,
  workspaceModel,
  workspaces,
  unassigned,
  workspaceOf,
  assignSession,
  appendWorkspaceTab,
  currentWorkspace,
  selectedTab,
  terminalTabs,
  tabStrip,
  draggingTab,
};
