import { isAgent, isHostTerminal, samePane, validTarget, type Target } from "../workspace/target.ts";
import { agents } from "./agents.ts";
import { bindSignal } from "./alerts.ts";
import { login } from "./auth.ts";
import { setCompactLabel } from "./compact-label.ts";
import { $, element, icon, storedJSON } from "./dom.ts";
import { setMessage, tr } from "./i18n.ts";
import { syncInspectorActions } from "./inspector.ts";
import {
  deniedHosts,
  displayHost,
  hostBadge,
  hostSection,
  machine,
  openMachines,
  syncFleet,
} from "./machines.ts";
import { paintActivity, restartActivity, workInfo } from "./overview.ts";
import { newFiles } from "./files.ts";
import { paneStart } from "./pane-start.ts";
import { createSession, sessionMenu, updateNewSession } from "./sessions.ts";
import { tabForTarget, workspaceOf } from "./tabs.ts";
import { ade } from "./tasks.ts";
import { defaultTerminalName, terminalHint } from "./terminal-identity.ts";
import { active, contextActions, currentTarget, openPane, panels, small, visitPane } from "./workspace.ts";

export function sessionHeading(button: HTMLElement) {
  const heading = element("span", "", button);
  heading.className = "sessionHeading";
  const number = element("span", "", heading);
  number.className = "sessionNumber";
  element("b", "", heading);
  element("small", "", button);
  return number;
}

// Keep both sidebar groupings on the same per-pane signal as a tab leaf.
// The activity label is still useful after a completion has been read.
export function paintSessionRow(button: HTMLElement, target: Target | undefined, name: string, detail: string) {
  bindSignal(button, target);
  setCompactLabel(button.querySelector("b"), name);
  setCompactLabel(button.querySelector("small"), detail);
}

function createSessionRow(box, host, session, block) {
  const row = element("div", "", box);
  const btn = element("button", "", row);
  const target = {
    host,
    session_id: session.session_id,
    block_id: block.block_id,
    label: session.label || session.session_id,
  };
  row.className = "paneRow";
  row.dataset.block = block.block_id;
  row.dataset.id = host + block.block_id;
  row.classList.toggle("active", samePane(target, currentTarget()));
  btn.dataset.session = session.session_id;
  element("i", "", btn).className = "tile";
  sessionHeading(btn);
  element("span", "", btn).className = "activity";
  const menu = element("button", "", row);
  menu.dataset.msgTitle = "管理会话";
  menu.title = tr("管理会话");
  menu.className = "more";
  icon(menu, "more");
  btn.onclick = () => {
    if (!ade?.openResult(target)) openPane(target);
  };
  sessionMenu(row, menu, host, session, target);
  return row;
}

// Derive positions from the full host list, including filtered rows. Keep the
// snapshot tied to its section so removing a host discards its numbers too.
const positions = new WeakMap<HTMLElement, Map<string, string>>();

export function sessionNumber(target: Target) {
  const section = hostSection(target.host);
  return section ? positions.get(section)?.get(target.session_id) || "" : "";
}

// A background title can change between pointerdown and pointerup. Keep
// the original button attached so the browser still delivers the click.
function syncSessionRows(box, host, sessions) {
  const existing = new Map();
  for (const row of box.querySelectorAll(".paneRow")) {
    existing.set(JSON.stringify([row.dataset.sessionId, row.dataset.block]), row);
  }
  box.querySelector(":scope > p")?.remove();
  if (!sessions.length) setMessage(element("p", "", box), "暂无会话");
  const ordered = [];
  const numbers = new Map<string, string>();
  positions.set(box, numbers);
  for (const session of sessions) {
    const [terminal] = session.items;
    const key = JSON.stringify([session.session_id, terminal.block_id]);
    const row = existing.get(key) || createSessionRow(box, host, session, terminal);
    existing.delete(key);
    ordered.push(row);
    row.applyLabel(session.label);
    const btn = row.querySelector("button");
    const number = "#" + ordered.length;
    numbers.set(session.session_id, number);
    const rank = btn.querySelector(".sessionNumber");
    if (rank.textContent !== number) rank.textContent = number;
    btn.draggable = !small.matches;
    btn.dataset.detail = terminal.label || "Shell";
  }
  for (const row of existing.values()) row.remove();
  // Remove stale rows first so their surviving siblings stay in place.
  ordered.forEach((row, index) => {
    const next = box.children[index + 1];
    if (next !== row) box.insertBefore(row, next);
  });
}
export function sessionHeader(host, reuse = false) {
  const box = hostSection(host);
  if (!box || !machine(host)?.available) return;
  // Keep keyboard focus and a pending pointer gesture on the host controls
  // when a program only changed its title. A manual refresh replaces the
  // header, so outstanding HTTP responses can still detect obsolescence.
  const online = reuse && box.querySelector("h3 .online");
  if (online && !deniedHosts.has(host))
    return { box, h: online.parentElement, tag: online };
  const h = document.createElement("h3");
  h.textContent = displayHost(host);
  // Keep the old rows in place until the refreshed list is ready.
  if (box.firstElementChild) box.firstElementChild.replaceWith(h);
  else box.append(h);
  const tag = element("span", "", h);
  setMessage(tag, "连接中");
  const more = element("button", "", h);
  const symbol = element("i", "", h);
  hostBadge(symbol, machine(host));
  if (deniedHosts.has(host)) {
    box.replaceChildren(h);
    setMessage(tag, "凭证被拒");
    tag.className = "off";
    more.dataset.msgTitle = "机器管理";
    more.title = tr("机器管理");
    icon(more, "settings");
    more.onclick = () => openMachines(host);
    return;
  }
  more.dataset.msgTitle = "新建会话";
  more.title = tr("新建会话");
  icon(more, "plus");
  more.onclick = () => createSession(host);
  contextActions(h, () => [
    [tr("新建会话"), "plus", () => createSession(host)],
    machine(host)?.files && [tr("文件"), "folder", () => newFiles(host)],
    [tr("刷新会话"), "refresh", () => list(host)],
  ]);
  return { box, h, tag };
}

// Session metadata can change without a focus change. A feed update paints
// activity after the tree and status both represent the same snapshot.
export function renderSessionTree(host, rows, header = sessionHeader(host, true)) {
  if (!header) return;
  const { box, tag } = header;
  if (tag.className !== "online") {
    tag.dataset.msgTitle = "在线";
    tag.title = tr("在线");
    setMessage(tag, "在线");
    tag.className = "online";
  }
  syncSessionRows(box, host, rows);
  paneStart.refresh();
}
export async function list(host) {
  const header = sessionHeader(host);
  if (!header) return;
  const { box, h, tag } = header;
  try {
    const res = await fetch("/api/" + host + "/sessions");
    if (res.status === 401) return login();
    if (!res.ok) throw Error();
    const rows = await res.json();
    if (!h.isConnected) return;
    h.firstChild.textContent = displayHost(host, JSON.parse(res.headers.get("X-Host-Label")) || undefined);
    renderSessionTree(host, rows, header);
    paintActivity?.(host);
  } catch {
    if (h.isConnected) box.replaceChildren(h);
    updateNewSession?.();
    delete tag.dataset.msgTitle;
    tag.removeAttribute("title");
    setMessage(tag, "● 离线");
    tag.className = "off";
  }
}

// Keep resource visits out of persisted session history. Backtracking can
// use them while the view is still open but should never reopen a file.
let focusedTarget, previousTarget;
export function clearHistoryFocus() {
  focusedTarget = previousTarget = null;
}
export function highlight() {
  if (currentTarget() && panels.has(active) && !samePane(currentTarget(), focusedTarget)) {
    previousTarget = focusedTarget;
    focusedTarget = currentTarget();
  }
  agents?.highlight?.();
  syncInspectorActions?.();
  updateNewSession?.();
  ade?.context();
  for (const el of document.querySelectorAll<HTMLElement>(".paneRow"))
    el.classList.toggle(
      "active",
      !!currentTarget() && el.dataset.id === currentTarget().host + currentTarget().block_id,
    );
}
export async function refresh(manual = true) {
  try {
    await syncFleet(true);
    if (manual) restartActivity?.();
  } catch {
    $("#hosts").textContent = tr("未能读取机器，请刷新");
  }
}
function workName(t) {
  const item = workInfo?.(t);
  return item?.work || "";
}
export function paneLabel(t, info) {
  if (t?.view?.kind === "files") return t.label || info?.cwd?.split("/").filter(Boolean).at(-1) || "/";
  if (isAgent(t)) return info?.conversation || t.label;
  if (isHostTerminal(t) && defaultTerminalName(t.label ?? info?.session))
    return [sessionNumber(t), info?.work || tr("终端")].filter(Boolean).join(" ");
  return t.label ?? info?.session;
}
export function routeName(t) {
  const info = workInfo?.(t);
  const heading = info?.conversation || workName(t);
  const label = paneLabel(t, info);
  return [
    label,
    terminalHint(t, true) || (heading !== label && !defaultTerminalName(t.label) && heading),
    displayHost(t.host),
  ]
    .filter(Boolean)
    .join("  ·  ");
}
export function updateRecent(matches, label) {
  if (label == null) recent = recent.filter((t) => !matches(t));
  else for (const t of recent) if (matches(t)) t.label = label;
}
export function rememberPane(target) {
  recent = [target, ...recent.filter((t) => !samePane(target, t))].slice(0, 6);
  drawRecent();
}
export function drawRecent() {
  const bar = $("#recent");
  recent = recent.filter((t) => machine(t.host)?.available);
  const saved = JSON.stringify(recent);
  if (sessionStorage.recent !== saved) sessionStorage.recent = saved;
  const closed = recent
    .filter((t) => workInfo?.(t) && !tabForTarget(t, workspaceOf(t)))
    .slice(0, 3);
  bar.hidden = !closed.length;
  // Activity refreshes can arrive mid-click, even for closed views.
  const buttons = [...bar.children];
  for (const button of buttons)
    if (!closed.some((t) => samePane(t, button.target))) button.remove();
  closed.forEach((target, index) => {
    let button = buttons.find((btn) => samePane(target, btn.target));
    if (!button) {
      button = element("button", "", bar);
      button.onclick = () => visitPane(button.target);
    }
    button.target = target;
    bindSignal(button, target);
    const name = routeName(target);
    if (button.textContent !== name) button.textContent = name;
    button.title = tr("重新打开关闭的视图") + " · " + name;
    if (bar.children[index] !== button)
      bar.insertBefore(button, bar.children[index]);
  });
}

export let recent;
export { previousTarget };
export function initRecent() {
  const savedRecent = storedJSON(sessionStorage.recent);
  recent = Array.isArray(savedRecent)
    ? savedRecent.filter(validTarget).slice(0, 6)
    : [];
}
