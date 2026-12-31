import { markdownImages } from "../files/images.ts";
import { agents } from "./agents.ts";
import { hasInboxWork, showInbox } from "./inbox.ts";
import { mac } from "./shortcuts.ts";
import { displayPath, joinPath, parentPath, pathHint, resolveFilePath } from "../files/paths.ts";
import { form, login, porticoSigningOut } from "./auth.ts";
import { inspectFileChanges, refreshChanges, reviewLocation, syncReviewTarget } from "./changes.ts";
import { showQuick, updateQuick } from "./commands.ts";
import { setCompactLabel } from "./compact-label.ts";
import { documentType, mountDocument } from "./document-preview.ts";
import { $, storedJSON, element, icon, renderNotice } from "./dom.ts";
import { acceptsDraft, addToDraft, requireDraft } from "./draft-target.ts";
import { localizeTemplate, countLabel, setMessage, tr } from "./i18n.ts";
import { inspectorLayout } from "./inspector.ts";
import { activeHosts, deniedHosts, displayHost, machine } from "./machines.ts";
import { pasteFocus } from "./paste-focus.ts";
import { draggablePath, fileReference, pathActions } from "./paths.ts";
import { inboxExpanded } from "./plannotator.ts";
import { hasReadingWork, reviewMarkdown, showReading } from "./reading.ts";
import { resources } from "./resources.ts";
import { createSession, terminalDirectory } from "./sessions.ts";
import { renderTabs, bindTabWheel, layoutReady, workspaces } from "./tabs.ts";
import { ade } from "./tasks.ts";
import { syncTerminalDetails } from "./terminal-tools.ts";
import { transfers } from "./transfers.ts";
import { openResource } from "./views.ts";
import {
  active as focusedPane,
  askConfirm,
  confirmAction,
  contextActions,
  panels, visitPane, focusPane, currentTarget,
  goBack,
  navigate,
  page,
  prefs,
  showPopup,
  small,
} from "./workspace.ts";

interface FileTab {
  temporary?: boolean;
  host: string;
  path: string;
  node: HTMLDivElement;
  content: HTMLDivElement;
  loading?: Promise<void>;
}

let editorCommands;
let hasFileWork;
let quoteFileToDraftApi;
let openFilePaths;
let openFileEntries: () => {
  identity: object;
  host: string;
  path: string;
  origin: string;
  title: string;
  unsaved: boolean;
  saving: boolean;
  current: boolean;
  resume: () => void;
}[];
let openFileAt;
let revalidateDrafts;
let checkExternalChanges;
let updateFileHosts;
let inspectorTab;
let openInspector;
let syncInspectorPaneApi;
let fitFiles;
let syncFiles;
let followFiles;
let revealTerminal;

import { paneKey, validResource } from "../workspace/target.ts";
import { tabLeaves } from "../workspace/layout.ts";
import { bindFileCopy } from "./file-copy.ts";

let template: HTMLElement;
const instances = new Map<string, ReturnType<typeof createFiles>>();
const views = () => [...instances.values()];
const instance = (target) => target?.view?.kind === "files" ? instances.get(paneKey(target)) : undefined;
const storageKey = (target) => "porticoFiles:" + paneKey(target);

export function filesPath(target) {
  const current = instance(target)?.path();
  if (current) return current;
  const stored = storedJSON(localStorage.getItem(storageKey(target)))?.path;
  return validResource("files", stored) ? stored : target.view.path;
}

// Read offsets before a split rebuild detaches the old DOM. Browser scroll
// events can arrive a frame later, when the detached elements report zero.
export function saveFilePositions() {
  const mounted = views().filter(v => v.panel.isConnected);
  for (const view of mounted) view.capture();
  return () => {
    for (const view of mounted) if (view.panel.isConnected) view.restore();
  };
}

export function fileReferenceForPane(target) {
  return instance(target)?.reference();
}

// Several clicks can arrive before a remote host answers the cwd request.
let opening: { matches: () => boolean, home: string | undefined, count: number } | undefined;

export async function newFiles(hostId?: string) {
  const pane = focusedPane;
  if (!pane || !layoutReady || !form.hidden) return;
  const { target, generation } = pane;
  const host = hostId || target?.host || activeHosts().find(h => h.files)?.id;
  if (!machine(host)?.files) return;
  const signal = AbortSignal.timeout(6000);
  const current = () => pane === focusedPane && pane.generation === generation &&
    pane.target === target && form.hidden && machine(host)?.available;
  if (opening?.matches() && opening.home === hostId) {
    opening.count++;
    return;
  }
  const request = opening = { matches: current, home: hostId, count: 1 };
  try {
    let path = !hostId && target ? await terminalDirectory(target, signal).catch(() => "") : "";
    if (!current()) return;
    if (!validResource("files", path)) {
      const res = await fetch("/api/" + host + "/files/tree?path=~", { signal });
      if (res.status === 401) login();
      if (!res.ok) throw Error();
      path = (await res.json()).path;
    }
    if (!current()) return;
    for (let i = 0; i < request.count; i++)
      openResource(focusedPane, "files", path, host, undefined, undefined, true);
  } catch {
    if (current()) pane.notice(tr("无法获取当前目录"), "error", 3000);
  } finally {
    if (opening === request) opening = undefined;
  }
}

export function mountFiles(pane, target) {
  const key = paneKey(target);
  let view = instances.get(key);
  if (!view) {
    view = createFiles(target);
    instances.set(key, view);
  }
  view.attach(pane);
  queueMicrotask(() => { if (view.panel.isConnected) syncFiles(); });
  return () => {
    view.detach(pane);
    pane.root.classList.remove("resourcePane");
    queueMicrotask(pruneFiles);
  };
}

export function pruneFiles() {
  const live = new Set(workspaces.flatMap(group => group.tabs.flatMap(tab =>
    tabLeaves(tab.layout).filter(leaf => leaf.target?.view?.kind === "files").map(leaf => paneKey(leaf.target)))));
  for (const [key, view] of instances) {
    if (view.panel.isConnected || view.busy()) continue;
    // Keep a bounded set of clean views for quick tab switches. Hidden
    // editors with drafts stay live until their last view explicitly closes.
    if (!live.has(key) || (!view.edited() && instances.size > 12)) {
      view.dispose();
      instances.delete(key);
    }
  }
}

const dirty = (t) => !!t.cm && !t.cm.view.state.doc.eq(t.initial);
const peers = (t) => views().flatMap(v => v.tabs).filter(other =>
  other !== t && other.host === t.host && other.path === t.path && other.cm && other.initial);

export function hasPendingFiles() {
  return views().some(v => v.edited() || v.busy());
}

export function allowFilesClose(targets: unknown[]) {
  const closing = new Set(targets.map(instance).filter(Boolean));
  if (!closing.size) return true;
  if ([...closing].some(v => v.busy())) {
    focusedPane?.notice(tr("请等待当前文件操作完成"), "error", 3000);
    return false;
  }
  const tabs = [...closing].flatMap(v => v.tabs);
  const lost = tabs.filter(t => dirty(t) && !peers(t).some(peer => !tabs.includes(peer)));
  return !lost.length || window.confirm(lost.map(t =>
    tr("放弃 ") + displayHost(t.host) + " · " + t.path + tr(" 的未保存修改？")).join("\n"));
}

let quoteRequest;
async function quoteFileToDraft(fileHost: string, filePath: string, startLine?: number, endLine?: number) {
  const sourcePane = focusedPane;
  const candidates = [...panels].filter(p => p.target?.host === fileHost && acceptsDraft(p));
  const pane = acceptsDraft(sourcePane) ? sourcePane : candidates.length === 1 ? candidates[0] : sourcePane;
  if (!pane?.target || pane.target.host !== fileHost) {
    sourcePane?.notice(tr("请先在目标机器上打开终端"), "error", 3000);
    return;
  }
  if (!requireDraft(pane)) return;
  quoteRequest?.abort();
  quoteRequest = new AbortController();
  const { signal } = quoteRequest;
  const { target, generation } = pane;
  const task = ade.find(target)?.id;
  const source = page;
  const live = () =>
    !signal.aborted && sourcePane === focusedPane && page === source &&
    target === pane.target && generation === pane.generation &&
    task === ade.find(target)?.id && acceptsDraft(pane);
  try {
    // The overview abbreviates HOME and can be stale after a foreground
    // process change. Never use it to compute a relative file reference.
    const cwd = await terminalDirectory(target, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    if (!live()) return;
    const reference = fileReference(cwd, filePath, startLine, endLine);
    if (page !== "panes") navigate("panes");
    revealTerminal?.();
    if (pane !== focusedPane) focusPane(pane);
    addToDraft(pane, reference + " ", true);
  } catch (e) {
    if (live()) pane.notice(e.message || tr("无法获取当前目录"), "error", 3000);
  }
}

export function initFiles() {
  const panel = $("#filesDialog");
  let activeInspector = "changes", shown = false;
  const queue = $("#transferCenter");
  template = $("#filesTemplate .filesView");
  template.remove();
  $("#filesButton").onclick = () => newFiles();
  quoteFileToDraftApi = quoteFileToDraft;
  editorCommands = (...args) => instance(currentTarget())?.commands(...args) || [];
  openFilePaths = host => views().flatMap(v => v.tabs.filter(t => t.host === host).map(t => t.path));
  openFileEntries = () => views().flatMap(v => v.entries());
  openFileAt = (host, path, line, source = false) => {
    if (!machine(host)?.available || !focusedPane) return;
    const existing = instance(currentTarget());
    if (existing && existing.host === host) return existing.open(host, path, line, source);
    const target = openResource(focusedPane, "files", parentPath(path), host);
    return instance(target)?.open(host, path, line, source);
  };
  updateFileHosts = () => views().forEach(v => v.refreshHost());
  revalidateDrafts = () => Promise.all(views().map(v => v.revalidate()));
  checkExternalChanges = () => Promise.all(views().map(v => v.check()));
  window.addEventListener("focus", () => checkExternalChanges());
  window.addEventListener("portico-language", () => views().forEach(v => v.localize()));
  window.addEventListener("pagehide", () => views().forEach(v => v.persist()));
  new MutationObserver(() => views().forEach(v => v.sync())).observe($("main"), { attributes: true, attributeFilter: ["hidden"] });
  hasFileWork = () => agents?.hasReaderWork() || hasReadingWork() || hasInboxWork() || hasPendingFiles() || transfers.busy;
  window.addEventListener("beforeunload", (e) => {
    if (hasFileWork() && !porticoSigningOut) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  const inspector = inspectorLayout(panel, returnToPane);
  const inspectorTabs = [...document.querySelectorAll<HTMLButtonElement>("#inspectorTabs [role=tab]")];
  const changesPane = $("#changesPane"), detailsPane = $("#detailsPane");
  let wideInspector = false;
  inspectorTab = () => activeInspector;
  function focusInspectorTab() {
    inspectorTabs.find((button) => button.dataset.tab === activeInspector)?.focus({ preventScroll: true });
  }
  openInspector = (tabName = "changes") => {
    const opening = panel.hidden;
    if (opening) wideInspector = tabName === "plannotator";
    // Explicit opens must give the inspector focus before navigate's frame
    // can route the next keystroke to a terminal or an unsent ACP draft.
    inspector.start();
    activeInspector = tabName;
    shown = true;
    if (small.matches) {
      navigate("filesDialog");
    } else {
      navigate("panes");
    }
    if (!small.matches) focusInspectorTab();
  };
  for (const btn of inspectorTabs) {
    btn.onclick = () => openInspector(btn.dataset.tab);
    btn.onkeydown = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const visible = inspectorTabs.filter((tab) => tab.getClientRects().length);
      const count = visible.length, index = visible.indexOf(btn);
      const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count,
        Home: 0, End: count - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      visible[next].click();
    };
  }
  syncInspectorPaneApi = () => {
    const location = activeInspector === "changes" && reviewLocation?.();
    $("#inspectorPane").hidden = !location?.path?.startsWith("/") || !machine(location.host)?.files;
  };
  $("#inspectorPane").onclick = () => {
    const location = reviewLocation?.();
    if (location && focusedPane) {
      closeFiles();
      openResource(focusedPane, location.kind, location.path, location.host, location.base);
    }
  };
  function returnToPane() {
    closeFiles();
    focusedPane?.focus();
  }
  $("#inspectorClose").onclick = returnToPane;
  fitFiles = inspector.fit;
  syncFiles = () => {
    const phone = small.matches;
    const focused = panel.contains(document.activeElement);
    const visible =
      shown && (phone ? page === "filesDialog" : page === "panes");
    const tabKey = activeInspector;
    for (const v of views()) if (v.panel.isConnected) v.sync();
    const owner = instance(currentTarget()) || views().find(v => v.panel.isConnected);
    const destination = owner?.dock || $("#filesTemplate");
    if (queue.parentNode !== destination) destination.append(queue);
    const enteringReview = panel.hidden || changesPane.hidden;
    for (const btn of inspectorTabs)
      btn.setAttribute("aria-selected", String(btn.dataset.tab === tabKey));
    changesPane.hidden = tabKey !== "changes";
    detailsPane.hidden = tabKey !== "details";
    const inbox = tabKey === "plannotator";
    $("#plannotatorPane").hidden = !inbox;
    panel.classList.toggle("paired", !phone && wideInspector);
    panel.hidden = !visible;
    panel.dataset.inspector = tabKey;
    if (visible && inbox && !showReading()) showInbox();
    if (visible && tabKey === "changes") syncReviewTarget?.(enteringReview);
    syncTerminalDetails?.();
    syncInspectorPaneApi();
    document.body.classList.toggle("filesOpen", visible);
    inspector.sync(inbox && inboxExpanded);
    if (focused && visible && !phone &&
        (!panel.contains(document.activeElement) || !document.activeElement.getClientRects().length))
      focusInspectorTab();
  };
  followFiles = () => {
    if (shown && activeInspector === "plannotator") return syncFiles();
    if (inspector.moved()) return closeFiles();
    syncFiles();
    if (shown && !small.matches && page === "panes" && activeInspector === "changes")
      refreshChanges?.(true);
  };
  revealTerminal = () => {
    if (!small.matches && shown && (inspector.floating || !$("#panes").offsetWidth)) closeFiles();
  };
  function closeFiles() {
    shown = false;
    wideInspector = false;
    if (small.matches) {
      if (activeInspector === "changes" && currentTarget()) navigate("panes");
      else goBack();
    }
    syncFiles();
  }
  function drag(el, key, calc, low, high) {
    const apply = (v) => document.body.style.setProperty("--" + key, v);
    if (localStorage[key]) apply(localStorage[key]);
    el.onpointerdown = (e) => {
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    el.onpointermove = (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      apply(Math.max(low, Math.min(high, calc(e))) + "%");
    };
    el.onlostpointercapture = () =>
      (localStorage[key] = document.body.style.getPropertyValue("--" + key));
    el.ondblclick = () => {
      apply("");
      localStorage.removeItem(key);
    };
  }
  drag(
    $("#readerGrip"),
    "readerWidth",
    (e) => {
      const r = $("#work").getBoundingClientRect();
      const width =
        prefs.placement === "right" ? e.clientX - r.left : r.right - e.clientX;
      return (100 * width) / r.width;
    },
    24,
    75,
  );
  small.addEventListener("change", () => {
    if (small.matches && shown && page === "panes") navigate("filesDialog");
    if (!small.matches && page === "filesDialog") navigate("panes");
    syncFiles();
  });
  syncFiles();
}


function createFiles(target) {
  const host = target.host;
  const key = storageKey(target);
  const saved = storedJSON(localStorage.getItem(key));
  // This device remembers addresses and view positions only. Drafts stay in memory.
  const panel = template.cloneNode(true) as HTMLElement;
  localizeTemplate(panel);
  const $ = (selector) => panel.querySelector(selector);
  const pairGrip = $("[data-file=pairGrip]");
  const folderId = "folder-" + target.block_id;
  $("[data-file=folderSource]").id = folderId;
  $("[data-file=newFolder] input").setAttribute("aria-describedby", folderId);
  let owner, started = false, disposed = false;
  const focusView = () => panel.focus({ preventScroll: true });
  const openInPane = (kind, path, id) => openResource(owner, kind, path, id);
  const tree = $("[data-file=fileTree]"),
    dock = $("[data-file=fileDock]"),
    editor = $("[data-file=editor]"),
    preview = $("[data-file=preview]"),
    strip = $("[data-file=fileTabs]"),
    listOpenFiles = $("[data-file=listOpenFiles]"),
    link = $("[data-file=download]"),
    info = $("[data-file=fileInfo]");
  const tabs = [];
  const listings = new WeakMap();
  let reading = false, full = false, tab, lastSyncAt = 0;
  function canEdit(t) {
    return !!(t?.version && machine(t.host)?.files);
  }
  async function canDrop(t) {
    if (t.saving) return false;
    if (!dirty(t) || peers(t).length) return true;
    return askConfirm(t.label || panel, {
      title: tr("关闭标签"),
      detail:
        tr("放弃 ") +
        displayHost(t.host) +
        " · " +
        t.path +
        tr(" 的未保存修改？"),
      accept: tr("放弃修改"),
      danger: true,
    });
  }
  const edited = () => tabs.some((t) => dirty(t) || t.saving);
  function url(action, path, machine = host) {
    return (
      "/api/" +
      machine +
      "/files/" +
      action +
      "?" +
      new URLSearchParams({ path })
    );
  }
  async function read(action, path, signal, machine = host) {
    const res = await fetch(url(action, path, machine), { signal });
    if (res.status === 401) login();
    if (!res.ok)
      throw Error(
        {
          403: tr("不允许访问此路径"),
          404: tr("文件已移动或删除"),
          413: tr("此目录条目过多"),
          429: tr("请求较多，请稍后重试"),
        }[res.status] || tr("读取失败，请重试"),
      );
    return res.json();
  }
  function highlightFile() {
    for (const el of tree.querySelectorAll("[data-path]"))
      el.classList.toggle(
        "active",
        reading && tab?.host === host && el.dataset.path === tab.path,
      );
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      if (!active) notifyFile(tr("已复制"), "check", 1400);
    } catch {
      notifyFile(tr("无法写入剪贴板，请检查浏览器权限"));
    }
  }
  function fileOrigin(id: string) {
    return displayHost(id);
  }
  function fileLabel(t) {
    const peers = tabs.filter(other => other.host === t.host).map(other => other.path);
    return { origin: fileOrigin(t.host), title: displayPath(pathHint(t.path, peers)) };
  }
  const openFileEntries = () => tabs.map(t => ({
    identity: t, host: t.host, path: t.path, ...fileLabel(t),
    unsaved: !!dirty(t), saving: !!t.saving,
    current: owner === focusedPane && reading && t === tab,
    resume: () => {
      if (!tabs.includes(t) || !form.hidden || panel.inert) return;
      fileRequest++;
      visitPane(target);
      activate(t);
      if (small.matches) return;
      if (t.cm && !t.rendered) t.cm.view.focus();
      else t.controls.open.focus({ preventScroll: true });
    },
  }));
  function currentSelectionRange(t, includeCursor = false): [number?, number?] {
    if (!t?.cm || t.rendered) return [];
    const { from, to } = t.cm.view.state.selection.main;
    if (from === to && !includeCursor) return [];
    const doc = t.cm.view.state.doc;
    return [doc.lineAt(from).number, doc.lineAt(Math.max(from, to - 1)).number];
  }
  const editorCommands = (includeQuote = true) => {
    const t = tab;
    const target = currentTarget();
    if (small.matches || !panel.isConnected || !reading || !t) return [];
    const actions = [];
    if (canRevealFile(t))
      actions.push(["在文件树中定位", "folder", () => revealFile(t), displayPath(t.path)]);
    if (!t.cm || t.rendered || t.host !== target?.host || target.view?.head) return actions;
    const { doc } = t.cm.view.state;
    const [start, end] = currentSelectionRange(t, true);
    const detail = t.path + ":" + start + (end === start ? "" : "-" + end);
    const run = (action) => () => {
      if (t !== tab || t.cm?.view.state.doc !== doc || target !== currentTarget()) return;
      if (dirty(t) || t.saving || t.conflict || t.truncated)
        return notifyFile(tr("请先保存或重新加载完整文件"));
      action();
    };
    actions.push(["查看所选行的工作树差异", "branch", run(() => inspectFileChanges(target, {
      host: t.host, path: t.path, start, end, text: doc.toString(),
    })), detail]);
    if (includeQuote && acceptsDraft(focusedPane))
      actions.push(["引用所选行到草稿", "pencil",
        run(() => quoteFileToDraft(t.host, t.path, start, end)), detail]);
    return actions;
  };
  function fileActions(t) {
    return [
      [tr("复制路径"), "copy", () => copyText(t.path)],
      [
        tr("引用到草稿"),
        "pencil",
        () => quoteFileToDraft(t.host, t.path, ...currentSelectionRange(t)),
      ],
      ...pathActions(t.host, t.path),
      [tr("下载文件"), "download", () => downloadFile(t)],
    ];
  }
  function downloadFile(t) {
    return transfers.download(t.host, t.path, t.size);
  }
  contextActions($(".reader"), () => {
    const t = tab;
    if (!t) return;
    const view = !t.rendered && t.cm?.view;
    const state = view?.state;
    const selected = view
      ? state.sliceDoc(state.selection.main.from, state.selection.main.to)
      : getSelection().toString();
    const editable = t.editing && canEdit(t) && !t.saving && view;
    return [
      [tr("复制"), "copy", selected && (() => copyText(selected))],
      editable && [
        tr("粘贴"),
        "document",
        async () => {
          // Claim the intended editor on the menu click. Never pull focus
          // back when a delayed clipboard permission is finally granted.
          view.focus();
          const held = pasteFocus();
          const current = () => held.current() && view.hasFocus && tab === t &&
            t.cm?.view === view && t.editing && canEdit(t) && !t.saving;
          try {
            const text = await navigator.clipboard.readText();
            if (
              !text ||
              !current() ||
              view.state.doc !== state.doc ||
              !view.state.selection.eq(state.selection)
            )
              return;
            view.dispatch(state.replaceSelection(text));
          } catch {
            if (current()) info.textContent = tr("无法读取剪贴板，请使用系统粘贴");
          } finally {
            held.dispose();
          }
        },
      ],
      view && [
        tr("全选"),
        "rows",
        () => {
          view.focus();
          view.dispatch({
            selection: { anchor: 0, head: view.state.doc.length },
          });
        },
      ],
      view && [tr("查找"), "search", () => t.cm.search()],
      null,
      canEdit(t) &&
        !t.editing && [
          tr("编辑文件"),
          "pencil",
          () => tab === t && $("[data-file=edit]").click(),
        ],
      editable && [tr("保存文件"), "document", () => tab === t && saveFile(t)],
      ...editorCommands(false).map(([key, glyph, run]) => [tr(key), glyph, run]),
      ...fileActions(t),
      null,
      [tr("关闭标签"), "x", () => remove(t)],
    ];
  });
  function closeOthersAction(keep) {
    const eligible = (t) => t !== keep && !dirty(t) && !t.saving && !t.conflict;
    const others = tabs.filter(eligible);
    if (!others.length) return false;
    return [tr("关闭其他标签"), "x", () => {
      if (!tabs.includes(keep)) return;
      for (const t of others) {
        const index = tabs.indexOf(t);
        if (index < 0 || !eligible(t)) continue;
        tabs.splice(index, 1);
        release(t);
      }
      activate(keep);
      keep.controls.open.focus({ preventScroll: true });
    }];
  }
  function fileTab(t) {
    const wrap = element("div", "", strip);
    wrap.className = "fileTab";
    const open = element("button", "", wrap);
    icon(open, "document");
    const caption = element("span", "", open);
    open.onclick = () => activate(t);
    wrap.ondblclick = () => pin(t);
    wrap.onauxclick = e => {
      if (e.button === 1) { e.preventDefault(); remove(t); }
    };
    const close = element("button", "", wrap);
    icon(close, "x");
    close.onclick = () => remove(t);
    contextActions(wrap, () => [
      t.loaded && !dirty(t) && !t.saving && [tr("在窗格中预览"), "eye", () => {
        if (owner && !dirty(t) && !t.saving)
          resources.openFile(owner, host, t.path, !t.rendered && t.cm ? t.cm.readingLine() : undefined);
      }],
      canRevealFile(t) && [tr("在文件树中定位"), "folder", () => revealFile(t)],
      ...fileActions(t),
      null,
      [tr("关闭标签"), "x", close.onclick],
      closeOthersAction(t),
    ]);
    t.label = wrap;
    return { wrap, open, caption, close };
  }
  let fitFrame = 0, lastWidth = 0;
  function fitFileTabs() {
    if (fitFrame) return;
    fitFrame = requestAnimationFrame(() => {
      fitFrame = 0;
      const width = strip.clientWidth;
      if (width) {
        // Measure the room the tabs would have without the overflow button.
        const room = listOpenFiles.hidden ? width
          : listOpenFiles.offsetLeft + listOpenFiles.offsetWidth - strip.offsetLeft;
        listOpenFiles.hidden = tabs.length < 2 || strip.scrollWidth <= room + 1;
        if (width !== lastWidth)
          tab?.label.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      lastWidth = width;
    });
  }
  const observer = new ResizeObserver(() => { fitFileTabs(); syncFiles(); });
  observer.observe(panel);
  observer.observe(strip);
  bindTabWheel(strip);
  // A resize can turn the side-by-side tree into a Back button while a
  // tree row has focus. Keep keyboard navigation inside this document.
  dock.addEventListener("focusout", (event) => {
    if (event.relatedTarget || dock.offsetWidth || !reading || small.matches) return;
    if (panel.isConnected && document.activeElement === document.body)
      tab?.controls?.open.focus({ preventScroll: true });
  });
  function tabCount() {
    const edits = tabs.filter(dirty).length;
    const detail = countLabel(tabs.length, " 个文件") +
      (edits ? " · " + tr("未保存") + " " + edits : "");
    listOpenFiles.classList.toggle("dirty", !!edits);
    listOpenFiles.textContent = String(tabs.length);
    listOpenFiles.title = tr("切换已打开的文件") + " · " + detail;
    listOpenFiles.setAttribute("aria-label", listOpenFiles.title);
    $("[data-file=openTabs]").textContent = tr("已打开 · ") + detail;
    fitFileTabs();
    updateQuick?.();
  }
  function drawTabs() {
    const sharedHost = tabs.length > 1;
    strip.classList.toggle("sharedHost", sharedHost);
    for (const [index, t] of tabs.entries()) {
      const { wrap, open, caption, close } = t.controls ??= fileTab(t);
      if (strip.children[index] !== wrap) strip.insertBefore(wrap, strip.children[index]);
      wrap.classList.toggle("temporary", !!t.temporary);
      wrap.classList.toggle("selected", t === tab);
      wrap.classList.toggle("dirty", !!dirty(t));
      const { origin, title: suffix } = fileLabel(t);
      const title = sharedHost ? suffix : origin + " · " + suffix;
      setCompactLabel(caption, title, "file");
      open.title = origin + " · " + displayPath(t.path);
      open.setAttribute("aria-label", origin + " · " + suffix);
      open.setAttribute("aria-current", String(t === tab));
      close.title = tr("关闭 ") + open.title;
    }
    tabCount();
    schedule();
  }
  function release(t) {
    t.label?.remove();
    t.controller?.abort();
    if (t.imageURL) URL.revokeObjectURL(t.imageURL);
    t.cm?.destroy();
  }
  async function remove(t) {
    if (!(await canDrop(t))) return;
    const idx = tabs.indexOf(t);
    if (idx < 0) return;
    const returnFocus = t.label?.contains(document.activeElement);
    tabs.splice(idx, 1);
    release(t);
    if (tab === t) activate(tabs[Math.min(idx, tabs.length - 1)]);
    else drawTabs();
    if (returnFocus) {
      if (tab) tab.controls.open.focus({ preventScroll: true });
      else focusFileRow(t);
    }
  }
  function status(t) {
    if (t.label && t.label.classList.contains("dirty") !== !!dirty(t)) {
      t.label.classList.toggle("dirty");
      tabCount();
    }
    if (t !== tab) return;

    info.textContent = t.note
      ? tr(t.note) + (t.note === "已保存 · " ? t.path : "")
      : t.meta?.() || tr("读取中…");
    $("[data-file=cursorInfo]").textContent = "";
    const blocked = t.documentType === "html" && (dirty(t) || !!t.saving || !!t.conflict);
    $("[data-file=renderMode]").disabled = blocked;
    $("[data-file=renderMode]").title = blocked ? tr("预览前请先保存 HTML 文件") : "";
    if (t.cm) {
      const state = t.cm.view.state,
        pos = state.selection.main.head,
        line = state.doc.lineAt(pos);
      if (!t.rendered)
        $("[data-file=cursorInfo]").textContent =
          tr("行 ") + line.number + tr("  列 ") + (pos - line.from + 1);
      if (!t.note && !(t.documentType && t.rendered))
        info.textContent =
          t.cm.language +
          " · " +
          countLabel(state.doc.lines, " 行") +
          " · " +
          (t.truncated ? tr("仅前 128 KiB") : "UTF-8") +
          " · " +
          (dirty(t)
              ? tr(t.documentType === "html" ? "预览前请先保存 HTML 文件" : "未保存")
            : t.editing
              ? tr("编辑中")
              : canEdit(t)
                ? tr("可编辑")
                : tr("只读"));
    }
    if (t.lineError) info.textContent = tr("行号不在预览范围内") + " · " + info.textContent;
  }
  let displayed, mounting: AbortController;
  function syncDocument() {
    const current = tab?.documentType && tab.rendered && preview.firstChild === tab.content &&
      panel.isConnected && reading && !preview.closest("[hidden]") && machine(tab.host)?.available ? tab : undefined;
    if (displayed === current) return;
    mounting?.abort();
    displayed = current;
    if (!current) return;
    mounting = new AbortController();
    mountDocument(current.content, current, AbortSignal.any([current.controller.signal, mounting.signal]));
  }
  // Signing out or locking the page also retires a mounted document.
  function rememberPreview() {
    if (!tab || preview.firstChild !== tab.content || !preview.getClientRects().length) return;
    tab.scroll = preview.scrollTop;
    tab.scrollLeft = preview.scrollLeft;
  }
  function show(t) {
    if (!t) return;
    if (t !== tab) return status(t);
    const md = t.md && t.cm;
    const source = t.cm && !t.rendered;
    $("[data-file=fileName] bdi").textContent = $("[data-file=fileName]").title = displayPath(t.path);
    $("[data-file=fileOrigin]").textContent = $("[data-file=fileOrigin]").title = fileLabel(t).origin;
    $("[data-file=reloadFile]").disabled = !!t.saving;
    $("[data-file=findFile]").hidden = $("[data-file=lineWrap]").hidden = !source;
    $("[data-file=lineWrap]").classList.toggle("selected", !!t.wrap);
    $("[data-file=lineWrap]").ariaPressed = String(!!t.wrap);
    const writable = canEdit(t);
    $("[data-file=edit]").hidden = !writable || !!t.editing;
    $("[data-file=save]").hidden = $("[data-file=discard]").hidden = !t.editing;
    $("[data-file=save]").disabled = !writable || !!t.saving;
    $("[data-file=discard]").disabled = !!t.saving;
    $("[data-file=mdToggle]").hidden = !md && !(t.documentType === "html" && t.cm);
    $("[data-file=annotateFile]").hidden = !md;
    $("[data-file=quoteToDraft]").hidden = !t.loaded;
    $("[data-file=sourceMode]").classList.toggle("selected", !t.rendered);
    $("[data-file=renderMode]").classList.toggle("selected", !!t.rendered);
    $("[data-file=sourceMode]").ariaPressed = String(!t.rendered);
    $("[data-file=renderMode]").ariaPressed = String(!!t.rendered);
    $("[data-file=conflict]").hidden = !t.conflict;
    $("[data-file=diskText]").textContent = t.conflict?.text ?? "";
    $("[data-file=adopt]").hidden = !t.conflict?.version;
    link.href = url("download", t.path, t.host);
    link.hidden = !t.loaded || !machine(t.host)?.available;
    link.onclick = (e) => {
      e.preventDefault();
      downloadFile(t);
    };
    // Host metadata and permissions refresh in place. Only restore offsets
    // when switching documents or coming back from the source editor.
    const enteringPreview = !source && (preview.hidden || preview.firstChild !== t.content);
    if (source && !preview.hidden) rememberPreview();
    editor.hidden = !source;
    preview.hidden = !!source;
    if (editor.firstChild !== t.node) editor.replaceChildren(t.node);
    if (t.cm) {
      t.cm.access(!t.editing || !writable || !!t.saving);
      t.cm.view.requestMeasure();
    }
    preview.classList.toggle("markdown", !!md && !!t.rendered);
    if (preview.firstChild !== t.content) preview.replaceChildren(t.content);
    syncDocument();
    if (md && t.rendered && t.renderDoc !== t.cm.view.state.doc) {
      t.images?.abort();
      t.images = new AbortController();
      const signal = AbortSignal.any([t.images.signal, t.controller.signal]);
      const host = t.host;
      t.lib.render(t.content, t.cm.text(), t.path, (path) => select(path, host),
        markdownImages(host, signal, (file) => read("preview", file, signal, host)));
      t.renderDoc = t.cm.view.state.doc;
    }
    if (enteringPreview) {
      preview.scrollTop = t.scroll || 0;
      preview.scrollLeft = t.scrollLeft || 0;
    }
    status(t);
    if (t.editing && !writable)
      info.textContent = tr("已失去写入权限，草稿仍可复制");
  }
  function activate(t) {
    capture();
    tab = t;
    reading = !!t;
    if (!reading) full = false;
    // Select before navigating so a hidden document is never mounted on
    // the way to a different file.
    syncFiles();
    drawTabs();
    // Host refreshes must respect a user scrolling to a different file tab.
    t?.label.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!t) {
      editor.replaceChildren();
      preview.replaceChildren();
      return;
    }
    show(t);
    restore();
  }
  async function load(t) {
    const controller = (t.controller = new AbortController()),
      signal = controller.signal;
    try {
      const data = await read("preview", t.path, signal, t.host);
      if (signal.aborted) return;
      t.loaded = true;
      t.size = data.size;
      const type = documentType(t.path);
      const size = () => countLabel(t.size, " 字节");
      t.meta = size;
      if (data.image) {
        if (data.size > 12 << 20) throw Error(tr("超过 12 MiB，请下载查看"));
        t.note = "正在加载图片…";
        show(t);
        const response = await fetch(
          url("download", t.path, t.host),
          {
            signal,
          },
        );
        if (
          !response.ok ||
          Number(response.headers.get("Content-Length")) !== data.size
        )
          throw Error(tr("图片已变化或无法读取，请刷新"));
        const blob = await response.blob();
        if (blob.size !== data.size)
          throw Error(tr("图片已变化或无法读取，请刷新"));
        if (signal.aborted) return;
        const img = new Image();
        img.alt = t.path;
        img.src = t.imageURL = URL.createObjectURL(
          blob.slice(0, blob.size, data.image),
        );
        await img.decode();
        if (signal.aborted) return;
        t.note = "";
        t.meta = () =>
          size() +
          " · " +
          img.naturalWidth +
          " × " +
          img.naturalHeight +
          tr(" · 点击切换原图");
        img.onclick = () => img.classList.toggle("actual");
        t.content.append(img);
      } else if (type === "pdf" || (type && data.text == null)) {
        t.documentType = type;
        t.rendered = true;
      } else if (data.text === null)
        t.meta = () => size() + tr(" · 二进制或非 UTF-8，请下载查看");
      else {
        const { load } = await import("/editor.bundle.js");
        const lib = await load(t.path);
        if (signal.aborted) return;
        t.lib = lib;
        t.cm = lib.create(
          t.node,
          data.text,
          (change, changes) => {
            if (change && !t.receiving && t.initial && t.editing) {
              pin(t);
              share(t, changes);
            }
            schedule();
            t.lineError = false;
            if (change && !t.conflict) t.note = "";
            status(t);
          },
          () => saveFile(t),
        );
        t.initial = t.cm.view.state.doc;
        t.md = t.cm.language === "Markdown";
        t.documentType = type;
        t.rendered = t.md || !!t.documentType;
        t.truncated = data.truncated;
        t.eol =
          data.text.includes("\r\n") &&
          !data.text.replaceAll("\r\n", "").includes("\n")
            ? "\r\n"
            : "\n";
        t.version = data.version;
        t.cm.dark(document.documentElement.dataset.theme === "dark");
        const peer = peers(t).find(other => dirty(other) || other.saving);
        if (peer) receive(t, peer);
        const position = restored.get(t.path);
        restored.delete(t.path);
        if (position) {
          t.rendered = !!position.rendered && (t.md || !!t.documentType);
          const view = t.cm.view;
          if (Number.isInteger(position.cursor))
            view.dispatch({ selection: { anchor: Math.max(0, Math.min(position.cursor, view.state.doc.length)) } });
          requestAnimationFrame(() => {
            t.top = view.scrollDOM.scrollTop = position.top || 0;
            t.scroll = position.scroll || 0;
            if (tab === t) preview.scrollTop = t.scroll;
          });
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      t.note = e.message || tr("无法预览文件");
    }
    show(t);
  }
  function pin(t) {
    t.temporary = false;
    t.label?.classList.remove("temporary");
  }
  async function select(path, hostId = host, temporary = false) {
    if (disposed || hostId !== host) return;
    const existing = tabs.find((t) => t.host === hostId && t.path === path);
    if (existing) {
      if (!temporary) pin(existing);
      existing.lineError = false;
      activate(existing);
      return existing.loading;
    }
    const previous = temporary && tabs.find(t => t.temporary && !dirty(t) && !t.editing && !t.saving);
    if (previous) {
      tabs.splice(tabs.indexOf(previous), 1);
      release(previous);
    }
    if (tabs.length >= 10) {
      const spare = tabs.find((t) => t !== tab && !dirty(t) && !t.editing && !t.saving);
      if (!spare) {
        notifyFile(tr("请先关闭一个文件标签"));
        return;
      }
      await remove(spare);
    }
    const t: FileTab = {
      host: hostId,
      temporary,
      path,
      node: document.createElement("div"),
      content: document.createElement("div"),
    };
    tabs.push(t);
    activate(t);
    t.loading = load(t);
    return t.loading;
  }
  let fileRequest = 0;
  const openFileAt = async (hostId, filePath, lineNumber, source = false) => {
    if (hostId !== host) return;
    const request = ++fileRequest;
    panel.focus({ preventScroll: true });
    await select(filePath, hostId);
    if ((!source && lineNumber == null) || request !== fileRequest || currentTarget() !== target ||
        !panel.isConnected || !reading || !tab?.loaded ||
        tab.path !== filePath || tab.host !== hostId) return;
    if (tab.rendered && tab.cm) {
      tab.rendered = false;
      show(tab);
    }
    if (lineNumber == null) return;
    tab.lineError = !tab.cm?.revealLine(lineNumber, tab.truncated);
    status(tab);
    if (!tab.lineError && document.activeElement === panel)
      tab.cm.view.focus();
  };
  async function reloadFile() {
    if (dirty(tab) && peers(tab).length) {
      tab.editing = false;
      show(tab);
      return;
    }
    const original = tab;
    if (!(await canDrop(original)) || original !== tab || disposed) return;
    const { host, path } = tab;
    release(tab);
    const t: FileTab = {
      host,
      path,
      node: document.createElement("div"),
      content: document.createElement("div"),
    };
    tabs[tabs.indexOf(tab)] = t;
    activate(t);
    t.loading = load(t);
    return t.loading;
  }
  const revalidateDrafts = async () => {
    for (const t of tabs.filter(dirty)) {
      const base = t.version;
      if (!machine(t.host)?.files) continue;
      try {
        const disk = await read("preview", t.path, undefined, t.host);
        if (
          !tabs.includes(t) ||
          t.version !== base ||
          !dirty(t) ||
          disk.version === base
        )
          continue;
        t.note = "保存冲突 · 文件已变化，未覆盖，草稿已保留";
        t.conflict = {
          text: disk.text ?? tr("无法读取文本版本"),
          version: disk.version,
        };
      } catch {
        if (t.version !== base || !dirty(t)) continue;
        t.conflict = { text: tr("磁盘文件已移动、删除或不可读") };
      }
      show(t);
    }
  };
  const checkExternalChanges = async () => {
    if (document.hidden || !form.hidden || !tabs.length) return;
    const now = Date.now();
    if (now - lastSyncAt < 2000) return;
    lastSyncAt = now;
    for (const t of [...tabs]) {
      if (
        !t.loaded ||
        t.saving ||
        !canEdit(t) ||
        dirty(t) ||
        t.editing ||
        !t.cm
      )
        continue;
      try {
        const disk = await read("preview", t.path, undefined, t.host);
        if (
          !tabs.includes(t) ||
          t.saving ||
          t.editing ||
          dirty(t) ||
          !disk.version ||
          disk.version === t.version ||
          disk.text == null
        )
          continue;
        const top = t.cm.view.scrollDOM.scrollTop;
        t.receiving = true;
        t.cm.view.dispatch({
          changes: {
            from: 0,
            to: t.cm.view.state.doc.length,
            insert: disk.text,
          },
        });
        t.receiving = false;
        t.initial = t.cm.view.state.doc;
        t.version = disk.version;
        t.top = t.cm.view.scrollDOM.scrollTop = top;
        t.note = "已同步磁盘更新";
        if (t.md && t.rendered) t.renderDoc = null;
        t.size = disk.size;
        if (displayed === t) displayed = undefined;
        show(t);
      } catch {
        // Ignore transient read errors during passive background sync.
      }
    }
    await revalidateDrafts();
  };
  async function saveFile(t) {
    if (!t?.editing || !canEdit(t) || t.saving) return;
    const text = t.cm.text().replaceAll("\n", t.eol);
    const size = new TextEncoder().encode(text).length;
    if (size > 131072) {
      t.note = "超过 128 KiB，草稿已保留";
      status(t);
      return;
    }
    t.saving = true;
    share(t);
    t.note = "保存中…";
    show(t);
    try {
      const res = await fetch(url("save", t.path, t.host), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base: t.version, text }),
      });
      if (res.status === 401) login();
      if (res.status === 409) {
        t.note = "保存冲突 · 文件已变化，未覆盖，草稿已保留";
        t.conflict = { text: tr("正在读取磁盘版本…") };
        show(t);
        try {
          const disk = await read("preview", t.path, undefined, t.host);
          t.conflict = {
            text: disk.text ?? tr("无法读取文本版本"),
            version: disk.version,
          };
        } catch {
          t.conflict = { text: tr("磁盘文件已移动、删除或不可读") };
        }
      } else {
        if (!res.ok) throw Error();
        const saved = await res.json();
        t.version = saved.version;
        t.size = size;
        if (t.host === host) {
          for (const body of tree.querySelectorAll("[data-listing]")) {
            const listing = listings.get(body);
            if (listing?.path === parentPath(t.path)) {
              const entry = listing.items.find(
                (e) => joinPath(listing.path, e.name) === t.path,
              );
              if (entry) entry.identity = saved.identity;
            }
          }
          for (const el of tree.querySelectorAll("[data-path]"))
            if (el.dataset.path === t.path)
              el.dataset.identity = saved.identity;
        }
        t.initial = t.cm.view.state.doc;
        t.conflict = null;
        t.note = "已保存 · ";
      }
    } catch {
      t.note = "保存未确认，草稿已保留，请核对磁盘版本";
    } finally {
      t.saving = false;
      share(t);
      show(t);
    }
  }
  $("[data-file=adopt]").onclick = () => {
    if (!tab.conflict?.version) return;
    tab.version = tab.conflict.version;
    tab.conflict = null;
    share(tab);
    tab.note = "已更新比较基准，核对后再保存";
    show(tab);
  };
  $("[data-file=save]").onclick = () => saveFile(tab);
  $("[data-file=edit]").onclick = () => {
    if (!canEdit(tab)) return;
    pin(tab);
    tab.editing = true;
    tab.rendered = false;
    show(tab);
    tab.cm.view.focus();
  };
  $("[data-file=discard]").onclick = $("[data-file=reloadFile]").onclick = reloadFile;
  $("[data-file=sourceMode]").onclick = () => {
    tab.rendered = false;
    show(tab);
  };
  $("[data-file=renderMode]").onclick = () => {
    tab.rendered = true;
    show(tab);
  };
  $("[data-file=lineWrap]").onclick = () => {
    tab.wrap = !tab.wrap;
    tab.cm.wrap(tab.wrap);
    show(tab);
  };
  $("[data-file=findFile]").onclick = () => tab.cm.search();
  panel.addEventListener("keydown", (e) => {
    if (
      reading && tab?.editing &&
      !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && !e.altKey && !e.shiftKey &&
      e.metaKey === mac && e.ctrlKey !== mac &&
      e.key.toLowerCase() === "s"
    ) {
      e.preventDefault();
      saveFile(tab);
    }
  });
  function entryActions(button, container, entry, path, child, id) {
    const directory = entry.kind === "dir";
    const editable = machine(id)?.files;
    const valid = () =>
      button.isConnected &&
      id === host &&
      !active &&
      !tree.inert &&
      machine(id)?.available;
    function targetDirectory() {
      if (!valid()) return false;
      const branch = button.nextElementSibling;
      if (branch.hidden) button.click();
      else destination(child, branch);
      return true;
    }
    async function mutate(name?) {
      if (!valid() || !editable) return;
      const deleting = name === undefined;
      const belongs = (t) =>
        t.host === id && (t.path === child || t.path.startsWith(child + "/"));
      const affected = tabs.filter(belongs);
      if (views().some(v => v.tabs.some(t => belongs(t) && (t.saving || dirty(t)))))
        throw Error(tr("请先保存或关闭相关草稿"));
      const payload = {
        identity: button.dataset.identity,
        ...(deleting ? { confirm: child, permanent: true } : { name }),
      };
      active = true;
      busy(true);

      tree.inert = panel.inert = true;
      let uncertain = deleting && directory;
      try {
        const response = await fetch(
          url(deleting ? "delete" : "rename", child, id),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        if (response.status === 401) return login();
        if (response.headers.get("X-Delete-State") === "unstarted")
          uncertain = false;
        if (!response.ok)
          throw Error(
            tr(
              {
                400: "名称不能包含路径",
                403: "路径或权限不允许",
                404: "文件已移动或删除",
                409: "同名文件或目录已存在，未覆盖",
                412: "目标已变化，请刷新后重试",
                422: "遇到挂载点，已停止删除，请刷新核对",
              }[response.status] || "操作失败，请重试",
            ),
          );
        const changed = await response.json();
        uncertain = false;
        for (const t of affected) {
          if (deleting) remove(t);
          else {
            release(t);
            const replacement: FileTab = {
              host: id,
              path: changed.path + t.path.slice(child.length),
              node: document.createElement("div"),
              content: document.createElement("div"),
            };
            tabs[tabs.indexOf(t)] = replacement;
            if (tab === t) activate(replacement);
            replacement.loading = load(replacement);
          }
        }
        drawTabs();
        if (id === host && container.isConnected) {
          if (container.contains(box)) destination(path, container);
          expand(container, path);
        }
        notifyFile(
          tr(deleting ? "已永久删除 " : "已重命名为 ") + changed.path,
          "check",
          3200,
        );
      } catch (err) {
        if (!uncertain) throw err;
        if (id === host && container.isConnected) {
          if (container.contains(box)) destination(path, container);
          expand(container, path);
        }
        throw Error(tr("无法确认删除结果，部分内容可能已删除，请核对目录"));
      } finally {
        tree.inert = panel.inert = false;
        busy(false);
        active = null;
      }
    }
    return [
      editable && [
        tr(directory ? "在窗格中打开文件树" : "在窗格中预览"),
        directory ? "folder" : "eye",
        valid() && (() => {
          if (valid()) openInPane(directory ? "files" : "preview", child, id);
        }),
      ],
      null,
      directory && [
        tr("新建目录"),
        "newDir",
        valid() &&
          (() => {
            if (targetDirectory())
              namePopup(button, child, "", (value) => transfer(value));
          }),
      ],
      directory && [
        tr("上传文件"),
        "upload",
        valid() && (() => targetDirectory() && $("[data-file=upload]").click()),
      ],
      editable && [
        tr("重命名"),
        "pencil",
        valid() &&
          (() =>
            namePopup(button, child, entry.name, (name) => {
              if (name !== entry.name)
                mutate(name).catch((e) => notifyFile(e.message));
            })),
      ],
      editable && [
        tr("删除…"),
        "trash",
        valid() &&
          (() =>
            confirmAction(button, {
              title:
                tr(directory ? "删除目录 · " : "删除文件 · ") + displayHost(id),
              detail:
                child +
                " · " +
                tr(
                  directory
                    ? "此目录及其全部内容将被永久删除，无法撤销。"
                    : "此文件将被永久删除，无法撤销。",
                ),
              accept: tr("永久删除"),
              danger: true,
              run: () => mutate().catch((e) => notifyFile(e.message)),
            })),
        true,
      ],
    ];
  }
  async function expand(container, path, loaded?, revealPath?: string) {
    const id = host;
    const body = document.createElement("div");
    container.replaceChildren(body);
    body.textContent = tr("加载中…");
    try {
      const { items } =
        loaded ?? (await read("tree", path, request?.signal, id));
      if (!tree.contains(body)) return;
      body.dataset.listing = "";
      listings.set(body, { items, path });
      if (items.length) body.textContent = "";
      else setMessage(body, "空目录");
      const pageSize = 80;
      const rows = element("div", "", body);
      const index = revealPath ? items.findIndex(item => joinPath(path, item.name) === revealPath) : 0;
      let offset = Math.floor(Math.max(0, index) / pageSize) * pageSize,
        filtered = items;
      function render() {
        if (!active && !tree.inert && rows.contains(box))
          destination(path, body.parentElement);
        delete rows.dataset.msg;
        rows.replaceChildren();
        for (const entry of filtered.slice(offset, offset + pageSize)) {
          const child = joinPath(path, entry.name);
          const directory = entry.kind === "dir";
          const button = element("button", "", rows);
          const label = displayPath(entry.name);
          setCompactLabel(button, label, "file");
          button.dataset.kind = entry.kind;
          button.dataset.path = child;
          button.dataset.identity = entry.identity || "";
          button.classList.toggle(
            "active",
            reading && tab?.host === host && tab.path === child,
          );
          if (directory) icon(button, "folder");
          else if (entry.kind === "file") icon(button, "document");
          button.ariaLabel = button.title = label;
          if (directory || entry.kind === "file")
            draggablePath(button, id, child, directory ? undefined : entry.size);
          if (directory || entry.kind === "file")
            contextActions(button, () => [
              [
                directory
                  ? button.getAttribute("aria-expanded") === "true"
                    ? tr("折叠目录")
                    : tr("展开目录")
                  : tr("打开文件"),
                directory ? "folder" : "document",
                button.onclick,
              ],
              ...(directory
                ? [
                    [
                      tr("在此目录打开终端"),
                      "folderTerm",
                      () => createSession(id, { cwd: child }),
                    ],
                    [tr("复制路径"), "copy", () => copyText(child)],
                    ...pathActions(id, child),
                  ]
                : fileActions({
                    path: child,
                    host: id,
                    size: entry.size,
                  })),
              ...entryActions(button, container, entry, path, child, id),
            ]);
          if (directory) {
            const branch = element("div", "", rows);
            branch.className = "branch";
            branch.hidden = true;
            button.setAttribute("aria-expanded", "false");
            button.onclick = () => {
              if (!active)
                destination(
                  branch.hidden ? child : path,
                  branch.hidden ? branch : container,
                );
              branch.hidden = !branch.hidden;
              button.setAttribute("aria-expanded", String(!branch.hidden));
              if (!branch.hidden && !branch.childElementCount)
                expand(branch, child);
              schedule();
            };
            if (expanded.delete(child)) {
              branch.hidden = false;
              button.setAttribute("aria-expanded", "true");
              if (saved?.path === child && rootPath === saved.root) destination(child, branch);
              expand(branch, child);
            }
          } else if (entry.kind === "file") {
            button.onclick = e => select(child, id, e?.detail === 1);
            button.ondblclick = () => select(child, id);
          } else {
            button.disabled = true;
            button.dataset.msgTitle = "链接或特殊文件不可打开";
            button.title = tr("链接或特殊文件不可打开");
          }
        }
        if (filtered.length > pageSize) {
          const pager = element("div", "", rows);
          pager.className = "pager";
          const back = element("button", "‹", pager);
          back.disabled = !offset;
          element(
            "span",
            offset +
              1 +
              "–" +
              Math.min(offset + pageSize, filtered.length) +
              " / " +
              filtered.length,
            pager,
          );
          const next = element("button", "›", pager);
          next.disabled = offset + pageSize >= filtered.length;
          for (const [btn, delta] of [
            [back, -pageSize],
            [next, pageSize],
          ])
            btn.onclick = () => {
              offset += delta;
              render();
              body.scrollIntoView({ block: "start" });
            };
        }
        if (!filtered.length && items.length) setMessage(rows, "没有匹配文件");
      }
      if (items.length) {
        const search = document.createElement("input");
        search.dataset.count = items.length;
        search.placeholder =
          tr("筛选当前目录 · ") + countLabel(items.length, " 项");
        search.type = "search";
        search.hidden = items.length <= pageSize;
        body.prepend(search);
        let timeout;
        search.oninput = () => {
          clearTimeout(timeout);
          timeout = setTimeout(async () => {
            const query = search.value.toLowerCase();
            filtered = items.filter((item) =>
              item.name.toLowerCase().includes(query),
            );
            offset = 0;
            render();
          }, 120);
        };
      }
      render();
    } catch (e) {
      body.textContent = e.message;
      element("button", tr("重试"), body).onclick = () =>
        expand(container, path);
    }
  }
  const result = $("[data-file=result]"),
    pick = $("[data-file=pick]");
  let folder = "",
    box = tree,
    active;
  let resultTimer;
  function notifyFile(message, tone = "error", duration = 5000) {
    clearTimeout(resultTimer);
    renderNotice(result, message, tone);
    resultTimer = setTimeout(() => {
      if (!active) result.textContent = "";
    }, duration);
  }
  contextActions(dock, () =>
    !machine(host)?.available || tree.hidden
      ? []
      : [
          [tr("刷新目录"), "refresh", !active && reload],
          folder && [
            tr("在此目录打开终端"),
            "folderTerm",
            !active && (() => createSession(host, { cwd: folder })),
          ],
          [tr("复制路径"), "copy", () => copyText(folder)],
          ...(folder ? pathActions(host, folder) : []),
          folder && [
            tr("新建目录"),
            "newDir",
            !active && (() => $("[data-file=mkdir]").click()),
          ],
          folder && [
            tr("上传文件"),
            "upload",
            !active && (() => $("[data-file=upload]").click()),
          ],
        ],
  );
  function destination(path, branch) {
    folder = path;
    selectedPath = undefined;
    owner?.title();
    schedule();
    renderTabs();

    box = branch;
    if (document.activeElement !== address) address.value = path;
    addressHint();
    $("[data-file=rootTarget]").disabled = path === "/";
  }
  function busy(value) {
    for (const id of [
      "upload",
      "mkdir",
      "rootTarget",
      "target",
      "treeReload",
    ])
      $("[data-file=" + id + "]").disabled = value;
  }
  function transfer(filename, file?) {
    if (active || !filename || !machine(host)?.available ||
        tree.hidden || tree.inert || !folder || address.value !== folder)
      return;
    if ([".", ".."].includes(filename) || /[\/]/.test(filename)) {
      notifyFile(tr("名称不能包含路径"));
      return;
    }
    const path = joinPath(folder, filename);
    const id = host,
      branch = box,
      dest = folder;
    function refresh() {
      if (host !== id || tree.hidden || dest !== folder || tree.inert) return;
      if (branch.isConnected) expand(branch, dest);
      else reload();
    }
    if (file) {
      transfers.enqueue(id, path, file, (key) => {
        if (key === "上传完成") refresh();
      });
      return;
    }
    const endpoint = new URL("/api/" + id + "/files/write", location.href);
    endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = (active = new WebSocket(endpoint));
    busy(true);
    ws.onopen = () =>
      ws.send(JSON.stringify({ action: "mkdir", path, size: 0 }));
    ws.onclose = () => {
      if (active !== ws) return;
      active = null;
      busy(false);
      notifyFile(tr("连接中断，请刷新核对结果"));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      active = null;
      busy(false);
      ws.close();
      if (m.done) {
        notifyFile(tr("已创建 ") + filename, "check");
        refresh();
      } else
        notifyFile(
          tr(
            {
              409: "同名文件或目录已存在，未覆盖",
              403: "路径或权限不允许",
              507: "磁盘空间不足",
            }[m.error] || "操作失败，请重试",
          ),
        );
    };
  }
  const address = $("[data-file=target]");
  let home, request;
  function addressHint() {
    address.title = folder && address.value === folder && document.activeElement !== address
      ? displayPath(folder) : tr("输入目录或文件路径，按回车打开");
  }
  address.onfocus = () => {
    addressHint();
    address.select();
  };
  address.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      openPath(resolveFilePath(address.value, folder, home));
      address.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      address.value = folder;
      address.blur();
    }
  };
  address.oninput = () => {
    $("[data-file=upload]").disabled = $("[data-file=mkdir]").disabled =
      tree.inert || !folder || address.value !== folder;
  };
  address.onblur = () => {
    if (folder && !tree.inert) {
      address.value = folder;
      address.oninput();
    }
    addressHint();
  };
  $("[data-file=rootTarget]").onclick = () => openPath(parentPath(folder));
  $("[data-file=filterFiles]").onclick = () => {
    const search = box.querySelector(":scope > div > input");
    if (!search) return;
    search.hidden = !search.hidden && !search.value;
    if (!search.hidden) {
      search.scrollIntoView({ block: "nearest" });
      search.focus();
      search.select();
    }
  };
  let picked;
  $("[data-file=upload]").onclick = () => {
    picked = { host, dir: folder };
    pick.click();
  };
  pick.oncancel = () => (picked = null);
  pick.onchange = () => {
    const files = [...pick.files];
    pick.value = "";
    const target = picked;
    picked = null;
    if (target && (host !== target.host || target.dir !== folder))
      return notifyFile(tr("目录已变化，请重新选择或使用绝对路径"));
    for (const f of files) transfer(f.name, f);
  };
  const dir = $("[data-file=newFolder] input");
  function namePopup(anchor, path: string, original, apply) {
    const popup = $("[data-file=newFolder]"),
      id = host,
      originalFolder = folder;
    const label = original ? "重命名" : "新建目录";
    popup.setAttribute("aria-label", tr(label));
    // A nested row can be unrelated to both the current folder and the
    // open editor. Identify the same object the action will operate on.
    $("[data-file=folderSource] bdi").textContent = displayPath(fileOrigin(id));
    $("[data-file=folderSource] code").textContent = displayPath(path);
    dir.placeholder = tr(original ? "新名称" : "新目录名称");
    dir.setAttribute("aria-label", dir.placeholder);
    setMessage($("[data-file=folderAccept]"), original ? "重命名" : "创建");
    dir.value = original;
    showPopup(popup, anchor);
    dir.focus();
    dir.select();
    $("[data-file=folderAccept]").onclick = () => {
      if (
        !dir.value ||
        id !== host ||
        !anchor.isConnected ||
        folder !== originalFolder
      )
        return;
      const value = dir.value;
      popup.hidePopover();
      if ([".", ".."].includes(value) || /[\/]/.test(value))
        return notifyFile(tr("名称不能包含路径"));
      apply(value);
    };
  }
  $("[data-file=mkdir]").onclick = () =>
    namePopup($("[data-file=mkdir]"), folder, "", (value) => transfer(value));
  $("[data-file=folderCancel]").onclick = () => $("[data-file=newFolder]").hidePopover();
  dir.onkeydown = (e) => {
    if (!e.isComposing && e.key === "Enter") $("[data-file=folderAccept]").click();
  };
  async function openPath(path, id = host, reveal?: FileTab) {
    if (disposed || active || id !== host || !machine(id)?.available) return;
    const opener = reveal && document.activeElement;
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    $("[data-file=newFolder]").hidePopover();
    delete tree.dataset.msg;
    const follow = path === null;
    tree.inert = true;

    tree.setAttribute("aria-busy", "true");
    $("[data-file=upload]").disabled = $("[data-file=mkdir]").disabled = true;
    result.textContent = "";
    clearTimeout(resultTimer);
    try {
      if (follow) path = target.view.path;
      if (signal.aborted) return;
      if (document.activeElement !== address) address.value = path;
      addressHint();
      let data, file;
      try {
        data = await read("tree", path, signal, id);
      } catch (e) {
        if (signal.aborted || !follow || path === "~") throw e;
        data = await read("tree", "~", signal, id);
        if (!signal.aborted) notifyFile(tr("无法打开会话目录，已回到主目录"));
      }
      if (data.kind === "file") {
        if (reveal) throw Error(tr("文件已移动或删除"));
        file = data.path;
        data = await read("tree", parentPath(file), signal, id);
      }
      if (signal.aborted) return;
      home = data.home;
      rootPath = data.path;
      destination(data.path, tree);
      bindFileCopy({ area: tree, host, path: rootPath, signal, refresh: reload });
      expand(tree, data.path, data, reveal?.path);
      tree.parentElement.scrollTop = 0;
      if (file) select(file, id);
    } catch (e) {
      if (signal.aborted) return;
      notifyFile(e.message);
      if (document.activeElement !== address)
        address.value = folder || path || "~";
      addressHint();
      return;
    } finally {
      if (!signal.aborted) {
        tree.inert = false;
        tree.removeAttribute("aria-busy");
        $("[data-file=upload]").disabled = $("[data-file=mkdir]").disabled = !folder;
      }
    }
    if (reveal && document.activeElement === opener && tabs.includes(reveal) &&
        panel.isConnected && !focusFileRow(reveal))
      notifyFile(tr("文件已移动或删除"));
  }
  function reload() {
    openPath(rootPath || null);
  }
  $("[data-file=annotateFile]").onclick = () => {
    if (!tab?.md || !tab.cm) return;
    // Freeze the visible revision, including unsaved changes. Do not reread disk.
    reviewMarkdown({
      host: tab.host, path: tab.path, text: tab.cm.text(),
      dirty: dirty(tab), truncated: !!tab.truncated,
    });
  };
  $("[data-file=quoteToDraft]").onclick = () => {
    if (tab) quoteFileToDraft(tab.host, tab.path, ...currentSelectionRange(tab));
  };
  const localize = () => {
    addressHint();
    pairGrip.title = tr("拖动调整目录和编辑区宽度，双击均分");
    for (const t of tabs) t.cm?.localize();
    for (const search of tree.querySelectorAll("input[data-count]"))
      search.placeholder =
        tr("筛选当前目录 · ") + countLabel(search.dataset.count, " 项");
    drawTabs();
    if (tab) status(tab);
    syncFiles();
  };
  function focusFileRow(file) {
    if (small.matches || !panel.isConnected) return;
    if (file && !tree.inert && host === file.host) {
      for (const row of tree.querySelectorAll('button[data-kind="file"]')) {
        if (row.dataset.path !== file.path || !row.getClientRects().length) continue;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "nearest", inline: "nearest" });
        return true;
      }
    }
    // A filter, another directory or a host switch may have hidden the
    // original row. Leave the current tree and its filter alone.
    focusView();
  }
  function canRevealFile(file) {
    const owner = machine(file.host);
    return !active && owner?.available && owner.files && !deniedHosts.has(file.host);
  }
  function revealFile(file) {
    if (!tabs.includes(file) || !canRevealFile(file) || !panel.isConnected) return;
    if (!dock.offsetWidth) {
      reading = full = false;
      syncFiles();
    }
    // Switching editor tabs alone never changes a write destination.
    if (!focusFileRow(file)) openPath(parentPath(file.path), file.host, file);
  }
  $("[data-file=openTabs]").onclick = () => {
    activate(tab);
    if (!tab || small.matches) return;
    if (tab.editing && !tab.rendered) tab.cm.view.focus();
    else tab.controls.open.focus({ preventScroll: true });
  };
  $("[data-file=hideReader]").onclick = $("[data-file=fileBack]").onclick = () => {
    rememberPreview();
    reading = false;
    full = false;
    syncFiles();
    focusFileRow(tab);
  };
  $("[data-file=expandReader]").onclick = () => {
    full = !full;
    syncFiles();
  };
  $("[data-file=treeReload]").onclick = reload;
  drag(
    pairGrip,
    "treeShare",
    (e) => {
      const d = dock.getBoundingClientRect(),
        r = $(".reader").getBoundingClientRect();
      return (100 * (e.clientX - d.left)) / (r.right - d.left);
    },
    20,
    75,
  );
  function drag(el, key, calc, low, high) {
    const apply = (v) => panel.style.setProperty("--" + key, v);
    if (saved?.width) apply(saved.width);
    el.onpointerdown = (e) => {
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    el.onpointermove = (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      apply(Math.max(low, Math.min(high, calc(e))) + "%");
    };
    el.onlostpointercapture = schedule;
    el.ondblclick = () => {
      apply("");
      schedule();
    };
  }

  function receive(t, from, changes?) {
    const view = t.cm.view;
    const doc = from.cm.view.state.doc;
    t.receiving = true;
    try {
      if (!view.state.doc.eq(doc)) {
        const cursor = Math.min(view.state.selection.main.head, doc.length);
        view.dispatch(changes && changes.length === view.state.doc.length ?
          { changes } : { changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: cursor } });
      }
      for (const prop of ["initial", "version", "conflict", "saving", "eol", "size"]) t[prop] = from[prop];
      if (dirty(t)) pin(t);
    } finally {
      t.receiving = false;
    }
    show(t);
  }

  function share(t, changes?) {
    for (const v of views()) {
      if (v.panel === panel) continue;
      const peer = v.tabs.find(other => other.host === host && other.path === t.path && other.initial);
      if (peer) v.receive(peer, t, changes);
    }
  }

  let rootPath = target.view.path, timer, darkMode;
  const expanded = new Set(Array.isArray(saved?.expanded) ? saved.expanded : []);
  const restored = new Map<string, any>();
  function capture() {
    if (!panel.isConnected) return;
    rememberPreview();
    if (tab?.cm && !tab.rendered && editor.offsetWidth)
      tab.top = tab.cm.view.scrollDOM.scrollTop;
  }
  function restore() {
    if (!tab || !panel.isConnected) return;
    if (tab.cm && !tab.rendered && tab.top != null) tab.cm.view.scrollDOM.scrollTop = tab.top;
    if (tab.rendered && tab.scroll != null) preview.scrollTop = tab.scroll;
  }
  function persist() {
    if (disposed || !started) return;
    capture();
    const state = {
      root: rootPath, path: folder, reading, selected: tab?.path,
      width: panel.style.getPropertyValue("--treeShare"),
      expanded: Array.from((tree as HTMLElement).querySelectorAll<HTMLElement>('[aria-expanded="true"][data-path]'), row => row.dataset.path),
      tabs: tabs.map(t => ({
        path: t.path, temporary: t.temporary, rendered: t.rendered, scroll: t.scroll,
        top: t.top, cursor: t.cm?.view.state.selection.main.head,
      })),
    };
    try { localStorage.setItem(key, JSON.stringify(state)); } catch { /* Storage is optional. */ }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(persist, 350);
  }
  panel.addEventListener("scroll", schedule, true);
  listOpenFiles.onmousedown = e => e.preventDefault();
  listOpenFiles.onclick = () => showQuick("", "editors");
  let selectedPath;
  tree.addEventListener("focusin", e => {
    const row = e.target.closest("button[data-kind=file]");
    selectedPath = row?.dataset.path;
  });
  tree.addEventListener("keydown", e => {
    const row = e.target.closest("button[data-path]");
    if (!row || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const rows = [...tree.querySelectorAll("button[data-path]:not(:disabled)")].filter(el => el.offsetWidth);
    if (e.key === " " && row.dataset.kind === "file") {
      e.preventDefault();
      if (!e.repeat) resources.quickFiles(owner, host, rows.filter(el => el.dataset.kind === "file"), row, request.signal);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      rows[rows.indexOf(row) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if (e.key === "ArrowRight" && row.dataset.kind === "dir") {
      e.preventDefault();
      if (row.ariaExpanded !== "true") row.click();
      else row.nextElementSibling?.querySelector("button[data-path]:not(:disabled)")?.focus();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (row.ariaExpanded === "true") row.click();
      else row.closest(".branch")?.previousElementSibling?.focus();
    }
  });
  function syncFiles() {
    if (disposed) return;
    const narrow = small.matches || panel.clientWidth < 650;
    if (reading && (narrow || full) && dock.contains(document.activeElement) && !small.matches)
      tab?.controls?.open.focus({ preventScroll: true });
    dock.hidden = reading && (narrow || full);
    $(".reader").hidden = !reading;
    pairGrip.hidden = !reading || dock.hidden;
    $("[data-file=fileBack]").hidden = !narrow && !full;
    $("[data-file=expandReader]").hidden = narrow;
    $("[data-file=hideReader]").hidden = narrow;
    $("[data-file=openTabs]").hidden = !tab || reading;
    panel.classList.toggle("paired", reading && !dock.hidden);
    const dark = document.documentElement.dataset.theme === "dark";
    if (dark !== darkMode) {
      darkMode = dark;
      for (const t of tabs) t.cm?.dark(dark);
    }
    highlightFile();
    syncDocument();
  }
  function refreshHost() {
    if (!started && machine(host)?.available && panel.isConnected) {
      started = true;
      rootPath = validResource("files", saved?.root) ? saved.root : target.view.path;
      openPath(rootPath).then(() => {
        if (disposed) return;
        schedule();
      });
      if (Array.isArray(saved?.tabs)) {
        for (const item of saved.tabs.slice(0, 10)) {
          if (!validResource("preview", item?.path)) continue;
          restored.set(item.path, item);
          select(item.path, host, !!item.temporary);
        }
        if (tabs.length) {
          activate(tabs.find(t => t.path === saved.selected) || tabs[0]);
          if (!saved.reading) reading = false;
        }
      }
    }
    drawTabs();
    if (tab) show(tab);
    syncFiles();
  }
  return {
    host, panel, dock, tabs, capture, restore, edited, receive, refreshHost, localize, persist,
    busy: () => !!active || tabs.some(t => t.saving),
    path: () => folder || rootPath,
    reference: () => {
      const path = reading && tab ? tab.path : selectedPath;
      return path ? { kind: "file", host, path } : null;
    },
    entries: openFileEntries, commands: editorCommands, open: openFileAt,
    check: checkExternalChanges, revalidate: revalidateDrafts, sync: syncFiles,
    attach(pane) {
      owner = pane;
      const returning = started;
      pane.root.append(panel);
      if (returning) {
        queueMicrotask(restore);
        localizeTemplate(panel);
        lastSyncAt = 0;
        checkExternalChanges();
      }
      refreshHost();
      if (!started) queueMicrotask(() => { if (!disposed && owner === pane) refreshHost(); });
    },
    detach(pane) {
      if (owner !== pane) return;
      persist();
      panel.remove();
      owner = null;
      syncDocument();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      observer.disconnect();
      request?.abort();
      mounting?.abort();
      for (const t of tabs) release(t);
    },
  };
}

export {
  editorCommands, hasFileWork, quoteFileToDraftApi as quoteFileToDraft,
  openFilePaths, openFileEntries, openFileAt, revalidateDrafts, checkExternalChanges,
  updateFileHosts, inspectorTab, openInspector, syncInspectorPaneApi as syncInspectorPane,
  fitFiles, syncFiles, followFiles, revealTerminal,
};
