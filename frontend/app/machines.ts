import { isHostTerminal } from "../workspace/target.ts";
import { agents } from "./agents.ts";
import { form, login } from "./auth.ts";
import { $, bindRefresh, element, icon, progressDelay } from "./dom.ts";
import { updateFileHosts } from "./files.ts";
import { countLabel, gatewayMessage, setMessage, tr } from "./i18n.ts";
import { updateActivity } from "./overview.ts";
import { reviewNotes } from "./review-notes.ts";
import { drawRecent, sessionHeader } from "./session-list.ts";
import { createSession, updateNewSession } from "./sessions.ts";
import { enterSettings, returnFromSettings } from "./settings-navigation.ts";
import { updateBackgroundTabs } from "./tabs.ts";
import { terminalCache } from "./terminal-cache.ts";
import { forgetTerminalDrafts } from "./terminal.ts";
import { confirmAction, inlineRename, page, panels } from "./workspace.ts";

let notice;

// IDs come from the server. The server validates every HTTPS origin before connecting.
interface Host {
  id: string;
  label: string;
  address?: string;
  url?: string;
  runtime: string;
  enabled: boolean;
  available: boolean;
  fixed: boolean;
  files: boolean;
  color: string;
  icon: string;
}
interface Fleet {
  hosts: Host[];
  revision?: string;
  nextColor?: string;
  adePairing?: boolean;
}
let fleet: Fleet = { hosts: [] };
const machine = (id) => fleet.hosts.find((h) => h.id === id);

// Operator-defined host names can also be control IDs such as "agents".
const hostSection = (id) => document.querySelector<HTMLElement>(
  '#hosts > section[data-host="' + CSS.escape(id) + '"]',
);
// Keep the operator's name in Settings. Every destination, including a
// permission card, must distinguish machines with the same visible name.
function displayHost(id: string, label = machine(id)?.label) {
  if (!label) return tr("已移除");
  return fleet.hosts.some(other => other.id !== id && other.label === label)
    ? label + " · " + id : label;
}
const activeHosts = () => fleet.hosts.filter((h) => h.available);
export function clearHostPreviews(id) {
  terminalCache.clearFrames(target => target.host === id);
}

// A rejected credential pauses this page's automatic connections. Disabling
// a host in the registry would remove its layout in every browser.
const deniedHosts = new Set();
export function setHostDenied(id, denied) {
  const h = machine(id);
  if (!form.hidden || !h?.available || h.runtime !== "ade" || deniedHosts.has(id) === denied) return;
  if (denied) {
    deniedHosts.add(id);
    terminalCache.invalidate(target => target.host === id);
  } else deniedHosts.delete(id);
  for (const p of panels) if (p.target?.host === id) p.hostAccessChanged?.();
  sessionHeader(id);
  const card = machineCard(id);
  if (card) paintCredentials(card, h);
  window.dispatchEvent(new CustomEvent("ade-host-access", { detail: id }));
}
export function hostVersion(data) {
  const version = data.server_version ? "ADE " + data.server_version : "ADE";
  return version + " · herdr-core " + data.version;
}
let editRevision;
class UnconfirmedMachineChange extends Error {}
export async function machineRequest(body?) {
  const changing = body && body.action !== "check" && body.action !== "pair";
  const tested = body?.action === "check" && machine(body.id);
  const rechecking = tested && deniedHosts.has(tested.id);
  const res = await fetch(
    "/api/machines",
    body
      ? {
          method: "POST",
          signal: changing ? AbortSignal.timeout(15000) : undefined,
          redirect: "manual",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { signal: AbortSignal.timeout(15000) },
  );
  const contentType = res.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  // A proxy error can replace the response after the registry has committed.
  if (changing && (res.type === "opaqueredirect" || contentType === "text/html" || res.status >= 500))
    throw new UnconfirmedMachineChange();
  if (res.type === "opaqueredirect" || (contentType === "text/html" &&
      [200, 401, 403].includes(res.status))) {
    throw Error(tr("访问代理要求验证，请重新登录后刷新主机列表。"));
  }
  if (res.status === 401) {
    login();
    throw Error(tr("登录已失效"));
  }
  if (tested && machine(tested.id) === tested) {
    if (res.ok && rechecking) setHostDenied(tested.id, false);
    else if (res.headers.get("X-ADE-Error") === "credentials")
      setHostDenied(tested.id, true);
  }
  if (!res.ok && contentType === "text/plain") {
    const message = gatewayMessage((await res.text()).trim());
    if (message) throw Error(message);
  }
  if (!res.ok || contentType !== "application/json") {
    if (changing) throw new UnconfirmedMachineChange();
    const reason = body?.action === "pair"
      ? "未收到配对确认，请先刷新主机列表，再检查网关与远端的连接。"
      : "未收到网关的有效响应，请检查代理和网关。";
    throw Error(tr(reason) + " (HTTP " + res.status + ")");
  }
  const data = await res.json();
  if (body?.action !== "check" && !Array.isArray(data?.hosts)) {
    if (changing) throw new UnconfirmedMachineChange();
    throw Error(tr("未收到网关的有效响应，请检查代理和网关。"));
  }
  return data;
}
let requestNumber = 0;
export function setFleet(data) {
  requestNumber++;
  const priorHosts = fleet.hosts;
  const labels = new Map(priorHosts.map(h => [h.id, displayHost(h.id)]));
  fleet = data;
  for (const id of deniedHosts) if (!machine(id)?.available) deniedHosts.delete(id);
  $("#pairOpen").hidden = !data.adePairing;
  $("#adeHostHint").hidden = !data.hosts.some((h) => h.runtime === "ade");
  agents?.watch?.(labels);
  const root = $("#hosts");
  const previous = new Map([...root.children].map((el) => [el.dataset.host, el]));
  for (const [index, h] of data.hosts.entries()) {
    const box = previous.get(h.id) || element("section", "", root);
    previous.delete(h.id);
    if (root.children[index] !== box)
      root.insertBefore(box, root.children[index] || null);
    box.dataset.host = h.id;
    if (h.available) {
      sessionHeader(h.id);
      // A color change need not produce another terminal event.
      for (const tile of box.querySelectorAll(".tile"))
        hostBadge(tile, h, tile.dataset.program);
    } else {
      box.replaceChildren();
      const title = element("h3", displayHost(h.id), box);
      hostBadge(element("i", "", title), h);
      const state = element("span", "", title);
      state.className = "off";
      setMessage(state, h.enabled ? "未授权" : "已停用");
    }
  }
  for (const el of previous.values()) el.remove();
  for (const p of panels) {
    if (p.target && !machine(p.target.host)?.available)
      p.reset("机器已停用或移除");
    else p.title();
  }
  updateBackgroundTabs((target) => target && !machine(target.host)?.available);
  for (const prior of priorHosts) {
    const next = machine(prior.id);
    if (prior.runtime === "ade" && (next?.runtime !== prior.runtime)) {
      agents?.forgetHost(prior.id);
      reviewNotes.forgetHost(prior.id);
    }
  }
  // Resetting the pane above detaches its draft. A temporary disable keeps
  // the pairing. A verified credential rotation also keeps the same host.
  forgetTerminalDrafts((target) => {
    const host = machine(target.host);
    if (!isHostTerminal(target)) return !host?.available;
    const prior = priorHosts.find((h) => h.id === target.host);
    if (prior?.runtime !== host?.runtime)
      return true;
    const paused = host?.runtime === "ade" && host.address && host.enabled === false;
    return !host?.available && !paused;
  });
  updateFileHosts?.();
  updateNewSession?.();
  drawRecent();
  updateActivity?.();
}
export async function syncFleet(force = false) {
  const n = ++requestNumber;
  const data = await machineRequest();
  if (n !== requestNumber) return false;
  if (force || data.revision !== fleet.revision) setFleet(data);
  return true;
}
let disconnectedFleet;
export function refreshDisconnectedFleet() {
  disconnectedFleet ??= syncFleet()
    .catch(() => {
      // The periodic overview poll also retries the registry after network loss.
    })
    .finally(() => {
      disconnectedFleet = null;
    });
}
function report(text, bad = false) {
  delete notice.dataset.msg;
  notice.textContent = text;
  notice.classList.toggle("off", bad);
}
// All host edits use one registry revision. Keep the focused control in place
// while a write is pending and leave the rest of Settings usable.
let writing = false;
async function change(body) {
  const pair = $("#pairOpen");
  const refresh = $("#machineReload");
  if (writing) return false;
  const grid = $("#machineGrid");
  const view = machineRows.get(body.id);
  if (!view) return false;
  if (pair.disabled) {
    setMessage(view.issue, "正在验证 ADE 主机…");
    return false;
  }
  // A read started before this write cannot settle a later lost reply.
  requestNumber++;
  writing = pair.disabled = refresh.disabled = true;
  grid.setAttribute("aria-disabled", "true");
  const delay = window.setTimeout(() => {
    const label = body.action === "enable" ? "正在启用…" :
      body.action === "disable" ? "正在停用…" : "保存中…";
    setMessage(view.status, label);
    view.status.dataset.state = "pending";
  }, progressDelay);
  try {
    const data = await machineRequest({ ...body, revision: editRevision });
    if (!form.hidden) return false;
    const removedFocus = body.action === "remove" && view.card.contains(document.activeElement);
    setFleet(data);
    renderManager();
    if (removedFocus && page === "machines") {
      refresh.disabled = false;
      refresh.focus({ preventScroll: true });
    }
    view.clearIssue();
    if (body.action === "remove") {
      if (data.revoked) report(tr("已移除主机并撤销此网关的访问权限，远端进程继续运行"));
      else report(tr("已移除本地连接，无法确认远端撤销结果。请在远端检查授权设备。") + " ~/.local/bin/ade-server devices", true);
    }
    return true;
  } catch (e) {
    if (!form.hidden) return false;
    if (e instanceof TypeError || e instanceof SyntaxError || e instanceof UnconfirmedMachineChange ||
        e.name === "TimeoutError" || e.name === "AbortError") {
      setMessage(view.issue, "更改结果未确认，请刷新主机列表并核对。");
      if (body.action === "enable" || body.action === "disable" || body.action === "remove")
        view.card.setAttribute("aria-disabled", "true");
    } else {
      delete view.issue.dataset.msg;
      view.issue.textContent = e.message;
    }
    if (!view.card.isConnected) report(view.label.textContent + " · " + view.issue.textContent, true);
    return false;
  } finally {
    window.clearTimeout(delay);
    writing = pair.disabled = refresh.disabled = false;
    grid.removeAttribute("aria-disabled");
    view.restoreStatus();
  }
}
function describeHostMetrics({cpu_percent, memory_used_bytes, memory_total_bytes, disk_used_bytes, disk_total_bytes, git_version}) {
  const usage = (used, total) => [used, total].map(bytes => (bytes / 2 ** 30).toFixed(1)).join(" / ") + " GiB";
  return [
    cpu_percent != null && "CPU " + Math.round(cpu_percent) + "%",
    memory_total_bytes && tr("内存") + " " + usage(memory_used_bytes, memory_total_bytes),
    disk_total_bytes && tr("磁盘") + " " + usage(disk_used_bytes, disk_total_bytes),
    git_version && "Git " + git_version,
  ].filter(Boolean).join(" · ");
}
async function check(button, out, params) {
  if (button.hasAttribute("aria-disabled")) return;
  button.setAttribute("aria-disabled", "true");
  const delay = window.setTimeout(() => {
    out.textContent = tr("正在验证 ADE 主机…");
    out.classList.remove("off");
  }, progressDelay);
  try {
    const result = await machineRequest({ action: "check", ...params });
    out.classList.remove("off");
    out.textContent = [
      hostVersion(result),
      countLabel(result.count, " 个会话"),
      tr("网关查询") + " " + result.rpcMs + " ms",
      result.metrics && describeHostMetrics(result.metrics),
    ].filter(Boolean).join(" · ");
  } catch (e) {
    out.textContent = e.message;
    out.classList.add("off");
  } finally {
    window.clearTimeout(delay);
    button.removeAttribute("aria-disabled");
  }
}
const hostColors = {
  slate: ["#53627d", "石板灰"],
  violet: ["#7558dd", "紫罗兰"],
  teal: ["#098780", "青绿"],
  blue: ["#2f68d7", "蓝色"],
  orange: ["#cd5c18", "橙色"],
  rose: ["#c73f65", "玫红"],
  green: ["#48832d", "绿色"],
  cyan: ["#087f9c", "青色"],
  pink: ["#b54099", "粉色"],
  indigo: ["#454fc4", "靛蓝"],
  amber: ["#ae740a", "琥珀"],
  emerald: ["#158253", "翡翠"],
  red: ["#cb383b", "红色"],
  sky: ["#2189cf", "天蓝"],
  purple: ["#9142c5", "紫色"],
  olive: ["#777e22", "橄榄绿"],
  brown: ["#976049", "棕色"],
  graphite: ["#353744", "石墨"],
};
const hostIcons = {
  host: "电脑",
  remote: "服务器",
  terminal: "终端",
  cloud: "云端",
  cube: "立方体",
  code: "代码",
  bolt: "闪电",
  chip: "芯片",
};
export function hostBadge(el, h, program = "") {
  const color = Object.hasOwn(hostColors, h?.color)
    ? h.color
    : h?.fixed
      ? "slate"
      : "violet";
  const glyph = program || (Object.hasOwn(hostIcons, h?.icon)
    ? h.icon
    : !h
      ? "terminal"
      : h.fixed
        ? "host"
        : "remote");
  const key = h ? color + "-" + glyph : "empty";
  if (el.dataset.badge === key) return;
  el.dataset.badge = key;
  if (program) el.dataset.program = program;
  else delete el.dataset.program;
  el.classList.toggle("hostBadge", !!h);
  el.style.setProperty("--host-color", h ? hostColors[color][0] : "");
  el.replaceChildren();
  icon(el, glyph);
}
function appearancePicker(head, container, host: Host) {
  const trigger = element("button", "", head);
  head.prepend(trigger);
  trigger.className = "badgeButton";
  trigger.setAttribute("aria-expanded", "false");
  const badge = element("i", "", trigger);
  const style = { color: host.color, icon: host.icon };
  const editor = element("div", "", container);
  editor.className = "badgePicker";
  editor.hidden = true;
  function preview() {
    hostBadge(badge, style);
    for (const btn of editor.querySelectorAll("button[data-choice]"))
      btn.setAttribute(
        "aria-pressed",
        String(style[btn.dataset.choice] === btn.value),
      );
    save.disabled = style.color === host.color && style.icon === host.icon;
  }
  function choices(key, label, options) {
    const group = element("div", "", editor);
    group.className = key + "Choices";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", tr(label));
    group.setAttribute("data-msg-aria-label", label);
    for (const [id, option] of Object.entries(options)) {
      const btn = element("button", "", group);
      btn.dataset.choice = key;
      btn.value = id;
      btn.dataset.msgTitle = key === "color" ? option[1] : option;
      btn.title = tr(btn.dataset.msgTitle);
      btn.setAttribute("aria-label", btn.title);
      if (key === "color") {
        btn.style.setProperty("--host-color", option[0]);
        icon(btn, "check");
      } else icon(btn, id);
      btn.onclick = () => {
        style[key] = id;
        preview();
      };
    }
  }
  function toggle(open) {
    const restore = editor.contains(document.activeElement);
    editor.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) {
      style.color = host.color;
      style.icon = host.icon;
      preview();
      if (restore) trigger.focus({ preventScroll: true });
    }
  }
  trigger.onclick = () => toggle(editor.hidden);
  editor.onkeydown = (e) => {
    if (e.key === "Escape" && !writing) {
      e.preventDefault();
      toggle(false);
    }
  };
  container.insertBefore(editor, head.nextSibling);
  choices("color", "机器颜色", hostColors);
  choices("icon", "机器图标", hostIcons);
  const controls = element("div", "", editor);
  controls.className = "badgeActions";
  const cancel = element("button", "", controls);
  setMessage(cancel, "取消");
  cancel.onclick = () => toggle(false);
  const save = element("button", "", controls);
  setMessage(save, "保存外观");
  save.className = "primary";
  save.onclick = () => change({ action: "appearance", id: host.id, ...style });
  preview();
  return (next: Host) => {
    const changed = host.color !== next.color || host.icon !== next.icon;
    host = next;
    trigger.title = tr("机器外观");
    trigger.setAttribute("aria-label", trigger.title + " · " + host.label);
    if (changed) toggle(false);
  };
}
function machineCard(id) {
  return machineRows.get(id)?.card;
}
function paintCredentials(card: HTMLElement, host: Host) {
  const denied = deniedHosts.has(host.id);
  const unconfirmed = card.hasAttribute("aria-disabled");
  const start = card.querySelector<HTMLButtonElement>(".hostStart");
  if (start) start.disabled = denied || unconfirmed || !host.available;
  const status = card.querySelector<HTMLElement>(".machineStatus");
  const state = unconfirmed ? "unconfirmed" : !host.enabled ? "disabled" :
    denied || !host.available ? "denied" : "enabled";
  status.dataset.state = state;
  const label = unconfirmed ? "结果未确认" : !host.enabled ? "已停用" :
    denied ? "凭证被拒" : !host.available ? "未授权" : "已启用";
  if (status.dataset.msg !== label) setMessage(status, label);
  const hint = card.querySelector<HTMLElement>(".credentialHint");
  hint.hidden = !denied;
  if (denied) setMessage(hint, host.address
    ? "凭证被拒，已暂停重连。请检测连接。若已撤销授权，请选择重新配对以保留工作区。"
    : "凭证被拒，已暂停重连。请检查网关与主机的凭证配置，再检测连接。");
}

function machineRow(h: Host) {
  const card = document.createElement("div");
  card.className = "machineCard";
  card.dataset.host = h.id;
  const head = element("div", "", card);
  head.className = "machineName";
  const caption = element("div", "", head);
  caption.className = "machineCaption";
  const label = element("strong", "", caption);
  label.id = "machineName-" + h.id;
  card.setAttribute("role", "group");
  card.setAttribute("aria-labelledby", label.id);
  const status = element("small", "", caption);
  status.className = "machineStatus";
  status.setAttribute("role", "status");
  // Configured hosts intentionally do not expose their socket or URL.
  const address = element("code", "", head);
  const controls = element("div", "", card);
  controls.className = "machineControls";
  element("p", "", card).className = "credentialHint off";
  const issue = element("p", "", card);
  issue.className = "machineIssue off";
  issue.setAttribute("role", "status");
  function clearIssue() {
    card.removeAttribute("aria-disabled");
    delete issue.dataset.msg;
    issue.textContent = "";
  }
  let output = element("output", "", card);
  const appearance = fleet.nextColor && appearancePicker(head, card, h);
  if (!appearance) hostBadge(element("i", "", head), h);
  if (h.address) {
    const start = element("button", "", controls);
    setMessage(start, "新建终端");
    start.className = "hostStart";
    start.onclick = () => createSession(h.id, { newTab: true });
  }
  const test = element("button", "", controls);
  setMessage(test, "检测");
  test.className = "hostCheck";
  test.onclick = () => check(test, output, { id: h.id });
  const rename = element("button", "", controls);
  setMessage(rename, "改名");
  rename.onclick = () =>
    inlineRename(head, rename, h.label, "机器名称", 40, async (name) => {
      if (!(await change({ action: "rename", id: h.id, label: name })))
        throw Error(issue.textContent);
    }, { keepDraft: true });
  if (h.address && fleet.adePairing) {
    const renew = element("button", "", controls);
    setMessage(renew, "重新配对");
    renew.onclick = () => openPairing(h);
  }
  let enable: HTMLButtonElement;
  if (!h.fixed) {
    enable = element("button", "", controls);
    enable.className = "hostToggle";
    enable.onclick = () =>
      change({ action: h.enabled ? "disable" : "enable", id: h.id });
    const remove = element("button", "", controls);
    setMessage(remove, "移除");
    remove.className = "hostRemove";
    remove.onclick = () =>
      confirmAction(remove, {
        title: tr("移除连接 · ") + h.label,
        detail: tr(h.address
          ? "移除会撤销此网关的访问权限，远端进程保留。要保留配对，请选择停用。"
          : "所有设备都会断开此连接，远端进程保留。") +
          "\n" + tr("同时清除此主机的终端草稿、Agent 草稿和批注。"),
        accept: tr("确认移除"),
        danger: true,
        run: () => change({ action: "remove", id: h.id }),
      });
  }
  const restoreStatus = () => paintCredentials(card, h);
  function localize() {
    address.textContent = h.address || tr("ADE 主机") + " · " + h.id;
    appearance?.(h);
  }
  function update(next: Host, clearTest: boolean) {
    if (clearTest || h.available !== next.available || h.address !== next.address) {
      // A late check belongs to the previous connection.
      output.remove();
      output = element("output", "", card);
    }
    h = next;
    if (label.textContent !== h.label) label.title = label.textContent = h.label;
    test.disabled = !h.available;
    if (enable) setMessage(enable, h.enabled ? "停用" : "启用");
    localize();
    restoreStatus();
  }
  const unchanged = (next: Host) => JSON.stringify(h) === JSON.stringify(next);
  return { card, label, status, issue, clearIssue, localize, restoreStatus, update, unchanged };
}

const machineRows = new Map<string, ReturnType<typeof machineRow>>();
function renderManager(refresh = false, replaced?: string) {
  editRevision = fleet.revision;
  const grid = $("#machineGrid");
  for (const [id, view] of machineRows) {
    const next = machine(id);
    if (next && id !== replaced && (!refresh || view.unchanged(next))) continue;
    view.card.remove();
    machineRows.delete(id);
  }
  for (const [index, host] of fleet.hosts.entries()) {
    let view = machineRows.get(host.id);
    if (!view) {
      view = machineRow(host);
      machineRows.set(host.id, view);
    }
    if (grid.children[index] !== view.card) grid.insertBefore(view.card, grid.children[index] ?? null);
    view.update(host, refresh);
  }
}
let reloading: Promise<boolean>;
function reloadManager() {
  if (!writing) reloading ??= refreshManager();
  return reloading;
}
async function refreshManager() {
  const grid = $("#machineGrid");
  grid.setAttribute("aria-busy", "true");
  try {
    const confirmed = await syncFleet();
    if (writing) return;
    if (editRevision !== fleet.revision) renderManager(true);
    if (!confirmed) return;
    for (const view of machineRows.values()) {
      view.clearIssue();
      view.restoreStatus();
    }
    report("");
    return true;
  } catch (e) {
    if (writing || !form.hidden) return;
    notice.classList.add("off");
    const proxy = "访问代理要求验证，请重新登录后刷新主机列表。";
    if (e.message === tr(proxy)) setMessage(notice, proxy);
    else setMessage(notice, machineRows.size ?
      "主机列表刷新失败。仍显示上次的记录，请检查连接后刷新。" :
      "无法读取主机列表，请检查连接后刷新。");
  } finally {
    grid.removeAttribute("aria-busy");
    reloading = undefined;
  }
}

let settingsVisit = 0;
export async function openMachines(id?) {
  const visit = ++settingsVisit;
  enterSettings("machines");
  $(".settingsBody").scrollTop = 0;
  const heading = $("#settingsHeading");
  heading.focus({ preventScroll: true });
  // Startup already loaded this revision for the sidebar. Show it while the
  // refresh is in flight. Edits still carry the revision of the displayed list.
  if (!machineRows.size && fleet.hosts.length) renderManager();
  await reloadManager();
  if (id && page === "machines" && visit === settingsVisit && document.activeElement === heading)
    machineCard(id)?.querySelector<HTMLButtonElement>(".hostCheck")?.focus();
}
let openPairing;

export function initMachines() {
  notice = $("#machineNotice");
  $("#machineGrid").addEventListener("click", event => {
    if (event.target.closest('[aria-disabled="true"]')) event.stopPropagation();
  }, true);
  $("#machineOpen").onclick = () => openMachines();
  bindRefresh($("#machineReload"), reloadManager);
  $("#machineClose").onclick = returnFromSettings;
  $("#portsOpen").onclick = () => {
    if (page === "ports") return;
    enterSettings("ports");
    $("#portAdd").focus();
  };
  $("#portsClose").onclick = () => {
    returnFromSettings();
    if (page === "machines") void reloadManager();
  };
  window.addEventListener("portico-language", () => {
    // Template localization handles static labels. Update compound labels
    // without replacing focused controls, unsaved edits or uncertain results.
    for (const view of machineRows.values()) view.localize();
  });

  // A pairing invitation is short-lived. Keep it out of URLs, drafts and storage.
  (() => {
    const dialog = $("#pairDialog"), start = $("#pairOpen"), form = $("#pairForm");
    const url = $("#pairUrl"), code = $("#pairCode"), label = $("#pairLabel");
    const submit = $("#pairSubmit"), cancel = $("#pairCancel"), result = $("#pairResult");
    function status(text, bad = false) {
      result.textContent = text;
      result.classList.toggle("off", bad);
    }
    function update() {
      const address = url.value.trim().replace(/\/$/, "");
      label.placeholder = address.replace(/^https:\/\//i, "").split(/[.:/]/)[0].slice(0, 40) || tr("机器名称");
      submit.disabled = !address || !code.value.trim() || start.disabled;
      status("");
    }
    function fill(line) {
      const match = /^(\S+)\s+([A-Z2-9]{4}(?:-?[A-Z2-9]{4}){3})$/i.exec(line.trim());
      if (!match) return false;
      url.value = match[1];
      code.value = match[2];
      update();
      label.focus();
      return true;
    }
    for (const input of [url, code]) {
      input.onpaste = (event) => {
        if (fill(event.clipboardData?.getData("text/plain") || "")) event.preventDefault();
      };
      input.oninput = () => {
        if (!fill(input.value)) update();
      };
    }
    let replacing;
    start.onclick = () => openPairing();
    openPairing = (host) => {
      if (!fleet.adePairing || start.disabled) return;
      form.reset();
      replacing = host;
      setMessage(form.querySelector("p"), host ? "在原主机上生成新配对码，5 分钟内粘贴最后一行。若地址变更，请使用新地址。" : "在远端运行对应架构的安装包（下例为 x86-64）。5 分钟内粘贴最后一行。");
      form.querySelector("code").textContent = host
        ? "~/.local/bin/ade-server pair --url " + host.address
        : "./ade-server-linux-amd64 install --tailscale";
      setMessage($("#pairTitle"), host ? "重新配对" : "添加 ADE 主机");
      if (host) {
        url.value = host.address;
        label.value = host.label;
      }
      update();
      // The command palette can open this dialog without a click in Settings.
      // Give Escape a visible control to return to when the dialog closes.
      if (!host) start.focus();
      dialog.showModal();
    };
    cancel.onclick = dialog.querySelector(".closeTool").onclick = () => dialog.close();
    dialog.onclose = () => {
      form.reset();
      status("");
    };
    $("#pairCopy").onclick = async () => {
      const command = dialog.querySelector("code");
      try {
        await navigator.clipboard.writeText(command.textContent);
        status(tr("已复制"));
      } catch {
        window.getSelection().selectAllChildren(command);
      }
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (start.disabled || submit.disabled) return;
      const body = {
        action: "pair", id: replacing?.id, revision: fleet.revision,
        url: url.value.trim().replace(/\/$/, ""), code: code.value.trim(),
        label: label.value.trim() || label.placeholder,
      };
      code.value = "";
      for (const el of [start, submit, url, label, code]) el.disabled = true;
      setMessage(cancel, "后台继续");
      status(tr("正在验证 ADE 主机…"));
      try {
        const data = await machineRequest(body);
        if (!$("#login").hidden) return;
        const host = data.hosts.find((h) => h.label === body.label);
        setFleet(data);
        renderManager(true, body.id);
        if (body.id) {
          setHostDenied(body.id, false);
          report(tr(data.revoked ? "已更新配对" : "配对已更新，旧凭据撤销结果未确认"), !data.revoked);
        } else report(tr("已添加主机 · ") + body.label);
        if (dialog.open) {
          dialog.close();
          if (host && page === "machines") {
            const card = machineCard(host.id);
            card?.scrollIntoView({ block: "nearest" });
            card?.querySelector<HTMLButtonElement>(".machineControls button:not(:disabled)")?.focus();
          }
        }
      } catch (error) {
        const message = error instanceof TypeError
          ? tr("配对结果未确认，请先刷新主机列表再重试")
          : error.message;
        if (dialog.open) status(message, true);
        else if ($("#login").hidden) report(message, true);
      } finally {
        for (const el of [start, url, label, code]) el.disabled = false;
        setMessage(cancel, "取消");
        if (dialog.open) code.focus();
      }
    };
  })();
}

export { fleet, machine, hostSection, displayHost, activeHosts, deniedHosts, hostColors, hostIcons };
