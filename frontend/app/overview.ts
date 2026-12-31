import { bindSignal, resetSignals, soundEnabled, updateSignal } from "./alerts.ts";
import { isAgent, isResource, paneKey, samePane } from "../workspace/target.ts";
import { agents as agentsApi } from "./agents.ts";
import { form, login } from "./auth.ts";
import { notifyWorkChanged } from "./changes.ts";
import { updateQuick } from "./commands.ts";
import { setCompactLabel } from "./compact-label.ts";
import { $, bindRefresh, element, icon, localKey, storedJSON } from "./dom.ts";
import { setMessage, tr } from "./i18n.ts";
import {
  activeHosts,
  clearHostPreviews,
  deniedHosts,
  displayHost,
  hostBadge,
  hostSection,
  hostVersion,
  machine,
  setHostDenied,
  syncFleet,
} from "./machines.ts";
import { list, paneLabel, renderSessionTree } from "./session-list.ts";
import { terminalSnapshot } from "./sessions.ts";
import { renderTabs, workspaceOf } from "./tabs.ts";
import { ade } from "./tasks.ts";
import { programIcon } from "./program-icon.ts";
import { defaultTerminalName, refreshTerminalHints, terminalFolder, terminalHint, terminalHost } from "./terminal-identity.ts";
import { refreshTerminalSize } from "./terminal-tools.ts";
import { nextWaitingPane, triage } from "./triage.ts";
import { resourceInfo } from "./views.ts";
import { active, goBack, navigate, page, panels, small, visitPane } from "./workspace.ts";
import { workspaceLabel } from "./workspaces.ts";

let acknowledgeAgentFailure;
let workInfo;
let paintActivity;
let terminalActivity;
let allActivityApi;
let activityLabel;
let activityDetail;
let waitingPanes;
let openActivityApi;
let refreshSessionOrder;
let scheduleWorkUpdate;
let restartActivity;
let stopActivity;
let updateActivity;

export function activityTarget({ host, session_id, block_id, session }) {
  return { host, session_id, block_id, label: session };
}

export function initOverview() {
  (() => {
    const labels = {
      unknown: "未知",
      idle: "空闲",
      working: "进行中",
      blocked: "待处理",
      done: "完成",
      error: "错误",
    };
    const cache = new Map();
    function describe(item) {
      const clean = (value) =>
        String(value || "")
          .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
          .trim();
      const cwd = clean(item.cwd);
      const folder = cwd.split("/").filter(Boolean).at(-1) || cwd;
      const name = clean(item.program);
      const app = /^(ba|da|z|fi|k)?sh$/.test(name) && folder ? "" : name;
      const records = (item.records || [])
        .map((r) => ({
          ...r,
          state: Object.hasOwn(labels, r.state) ? r.state : "unknown",
        }))
        .sort(
          (a, b) => priorities.indexOf(a.state) - priorities.indexOf(b.state),
        );
      return {
        ...item,
        program: name,
        block: clean(item.block),
        records,
        state: records[0]?.state || "unknown",
        get status() {
          return records.length ? recordLabel(records[0]) : "";
        },
        get progressLabel() {
          const progress = records[0]?.progress;
          return [this.status, Number.isInteger(progress) && progress + "%"]
            .filter(Boolean)
            .join(" ");
        },
        cwd,
        get work() {
          return [terminalFolder(this) || folder, app].filter(Boolean).join(" · ");
        },
      };
    }
    // Conversation identities are never passed to the terminal capture, input
    // or reconnect transports. Only the presentation of activity is shared.
    const agentWait = new Map();
    // A failed ACP process cannot restart under the same conversation ID.
    // Keep its error in the transcript and Overview after the alert is read.
    const savedFailures = storedJSON(sessionStorage.porticoReadAgentFailures);
    const readFailures = new Set(Array.isArray(savedFailures) ? savedFailures : []);
    acknowledgeAgentFailure = (target) => {
      if (agentsApi.info(target)?.state !== "failed") return;
      readFailures.add(paneKey(target));
      try {
        sessionStorage.porticoReadAgentFailures = JSON.stringify([...readFailures].slice(-512));
      } catch {
        // A full storage area still allows acknowledgement until reload.
      }
      renderView();
    };
    function agentActivity(target) {
      const a = agentsApi?.info?.(target);
      if (!a) return null;
      const state = a.permissions ? "blocked"
        : a.state === "failed" ? "error"
        : a.state === "ended" ? "done"
        : a.state === "idle" && !a.delegated_to ? "idle" : "working";
      const record: { state: string; app: string; kind: string; progress?: number } = { state, app: a.profile, kind: a.permissions ? "permission" : "" };
      if (a.plan_total)
        record.progress = Math.floor(100 * a.plan_done / a.plan_total);
      if (a.state === "ended") record.kind = "ended";
      const key = paneKey(target);
      const urgent = state === "blocked" || (state === "error" && !readFailures.has(key));
      // A manual report survives the lead's turn and even its process. Keep
      // lifecycle details visible while permissions and failures take priority.
      const records = [record];
      const reviews = [];
      if (a.unconfirmed)
        reviews.push({ state: "review", kind: "delivery", count: a.unconfirmed });
      if (a.review_issues > 0)
        reviews.push({ state: "review", kind: "report_issue", count: a.review_issues });
      if (a.reports > 0)
        reviews.push({ state: "review", kind: "report", count: a.reports });
      if (urgent) records.push(...reviews);
      else records.unshift(...reviews);
      const first = records[0];
      if (urgent || reviews.length) {
        const incident = [urgent && state, urgent && a.turn, a.permissions, a.reports,
          a.review_issues, a.unconfirmed].join("/");
        if (agentWait.get(key)?.incident !== incident)
          agentWait.set(key, { incident, since: Date.now() });
      } else agentWait.delete(key);
      return {
        ...target, session: a.name, block: a.profile, program: a.profile, cwd: a.cwd,
        conversation: a.name, hostHint: a.hostHint, work: a.cwd.split("/").filter(Boolean).at(-1) || "/",
        state: first.state, records, waitSince: agentWait.get(key)?.since,
        status: recordLabel(first), progressLabel: recordLabel(first),
      };
    }
    workInfo = (target) => {
      if (isAgent(target)) return agentActivity(target);
      if (isResource(target)) return resourceInfo(target);
      const item = cache.get(target.host)?.get(target.block_id);
      return item?.session_id === target.session_id ? item : null;
    };
    function updateText(el, value) {
      if (el.textContent !== value) el.textContent = value;
    }
    paintActivity = (host) => {
      const rows = cache.get(host);
      for (const el of hostSection(host)?.querySelectorAll<HTMLElement>(".paneRow") || []) {
        const item = rows?.get(el.dataset.block);
        const records = item?.records || [];
        const btn = el.querySelector<HTMLButtonElement>("button[data-session]");
        hostBadge(btn.querySelector(".tile"), machine(host), programIcon(item?.program));
        bindSignal(btn.querySelector(".tile"), item);
        const { label, detail } = btn.dataset;
        const check = ade?.checkFor(item);
        const hint = terminalHint(item, true);
        const automatic = defaultTerminalName(label);
        const work = item?.work;
        const heading = check?.name || (automatic ? work || tr("终端") : label);
        const description = check ? check.cwd || (automatic ? "" : label) :
          hint || (!automatic && work && work !== heading ? work : "");
        setCompactLabel(btn.querySelector("b"), heading);
        setCompactLabel(btn.querySelector("small"), description);
        btn.dataset.cwd = item?.cwd || "";
        const tooltip = [
          hint,
          item?.cwd,
          item?.program,
          !automatic && label,
          detail,
          tr("打开终端"),
        ]
          .filter(Boolean)
          .join(" · ");
        const activity = el.querySelector<HTMLElement>(".activity");
        const state = item?.state || "unknown";
        const progress = records[0]?.progress;
        if (check) {
          const status = ade.checkStatus(check);
          const states = { passed: "done", failed: "error", running: "working" };
          activity.className = "activity " + (states[check.state] || "unknown");
          activity.hidden = false;
          updateText(activity, status);
          btn.title = [check.name, check.cwd, !automatic && label, status].filter(Boolean).join(" · ");
        } else {
          activity.className = "activity " + state;
          activity.hidden = state === "unknown";
          updateText(activity, activity.hidden
            ? ""
            : state === "working" && Number.isInteger(progress)
              ? progress + "%"
              : tr(labels[state]));
          btn.title = tooltip;
        }
        // Flex items otherwise introduce a space in the middle of a path.
        const name = [
          btn.querySelector(".sessionNumber").textContent, heading, description,
          !activity.hidden && activity.textContent,
        ].filter(Boolean).join(" ");
        if (btn.ariaLabel !== name) btn.ariaLabel = name;
        activity.title = [
          item?.status,
          ...records.map((r) => r.title || r.msg || r.app),
        ]
          .filter(Boolean)
          .join(" · ");
        const value =
          state === "working" && Number.isInteger(progress) ? progress : null;
        el.classList.toggle("progress", value != null);
        if (value == null) el.style.removeProperty("--progress");
        else el.style.setProperty("--progress", value + "%");
      }
      for (const p of panels)
        if (p.target?.host === host) {
          p.title();
          refreshTerminalSize?.(p);
        }
      renderTabs();
    };
    let cycle = 0,
      refreshTimer;
    const meta = new Map();
    let filter = "all";
    let groupBy = "host";
    let previewTarget = null;
    let previewController = null;
    const filters = new Map();
    const groupButtons = new Map();
    const priorities = ["blocked", "error", "review", "working", "done", "idle", "unknown"];
    const kinds = {
      permission: "等待授权",
      question: "等待回答",
      auth: "等待认证",
    };
    function recordLabel(record) {
      const kind = record?.kind;
      if (record?.state === "review" && kind === "delivery")
        return tr("发送结果未确认") + (record.count > 1 ? " · " + record.count : "");
      if (record?.state === "review" && kind === "report_issue")
        return tr("评审未完成") + (record.count > 1 ? " · " + record.count : "");
      if (record?.state === "review" && kind === "report")
        return tr("报告待审") + (record.count > 1 ? " · " + record.count : "");
      if (record?.state === "done" && kind === "ended") return tr("已结束");
      if (record?.state === "blocked" && Object.hasOwn(kinds, kind))
        return tr(kinds[kind]);
      return tr(labels[record?.state] || "未知");
    }
    terminalActivity = () => activeHosts().flatMap(({ id }) => [
      ...(cache.get(id)?.values() || []),
    ]);
    function allActivity() {
      const agents = (agentsApi?.targets?.() || [])
        .map(agentActivity).filter((a) => a && a.state !== "done");
      return terminalActivity().concat(agents);
    }
    window.addEventListener("ade-agents-changed", () => {
      if (!form.hidden) return;
      const ids = new Set(agentsApi.targets().map(paneKey));
      for (const key of agentWait.keys()) if (!ids.has(key)) agentWait.delete(key);
      for (const pane of panels) if (isAgent(pane.target)) pane.title();
      renderTabs();
      renderView();
    });
    allActivityApi = allActivity;
    activityLabel = recordLabel;
    activityDetail = (record) => [
      record.effective_app || record.app, record.id, record.title, record.msg,
    ].filter(Boolean).join(" · ");
    waitingPanes = () =>
      allActivity()
        .filter((item) => item.state === "blocked")
        .sort((a, b) => a.waitSince - b.waitSince)
        .map(activityTarget);
    const notify = $("#notifyToggle"),
      note = $("#notificationStatus");
    function enabled() {
      return (
        localStorage.porticoNotifications === "true" &&
        window.Notification?.permission === "granted"
      );
    }
    function setToggle() {
      notify.setAttribute("aria-pressed", String(enabled()));
    }
    let noticeTimer;
    function feedback(key) {
      clearTimeout(noticeTimer);
      setMessage(note, key);
      note.hidden = false;
      noticeTimer = setTimeout(() => (note.hidden = true), 5000);
    }
    notify.onclick = async () => {
      if (enabled()) {
        localStorage.removeItem("porticoNotifications");
        feedback("已关闭后台通知");
      } else {
        if (!window.Notification?.requestPermission || !isSecureContext)
          return feedback("当前浏览器不支持桌面通知。");
        try {
          if ((await Notification.requestPermission()) !== "granted")
            return feedback("请在浏览器的网站设置中允许通知。");
          localStorage.porticoNotifications = "true";
          feedback("已开启后台通知。仅在此页面处于后台时提醒。");
        } catch {
          feedback("当前浏览器不支持桌面通知。");
        }
      }
      setToggle();
    };
    function alertPane(item, text, silent) {
      if (!document.hidden || !enabled() || !form.hidden) return;
      try {
        // Keep program messages, conversation titles and paths off the lock screen.
        const notification = new Notification("Portico · " + text, {
          ...(silent ? { silent: true } : {}),
          tag: "portico-" + item.host + "-" + item.block_id,
        });
        const target = activityTarget(item);
        notification.onclick = () => {
          notification.close();
          window.focus();
          if (form.hidden && workInfo(target)) visitPane(target);
        };
      } catch {
        localStorage.removeItem("porticoNotifications");
        setToggle();
        feedback("当前浏览器不支持桌面通知。");
      }
    }
    // An OSC program may have several questions outstanding in one pane. Keep
    // only an in-memory revision in snoozes, never the program's message.
    let waitRevision = 0;
    function sameRequest(a, b) {
      return !!a && a.id === b.id && a.source === b.source && a.state === b.state &&
        a.kind === b.kind && a.title === b.title && a.msg === b.msg;
    }
    function changeInActivity(before, item) {
      const earlier = new Map<string, { state: string }>(before?.records.map((r) => [r.id, r]));
      const waiting = (r) => r.state === "blocked" || r.state === "error";
      if (waiting(item)) {
        const incoming = item.records.find((r) =>
          waiting(r) && !sameRequest(earlier.get(r.id), r));
        item.waitRevision = incoming ? ++waitRevision : before.waitRevision;
        const stamp = Date.parse(item.records[0].updated_at);
        item.waitSince = sameRequest(before?.records[0], item.records[0])
          ? before.waitSince
          : Number.isFinite(stamp) ? Math.min(Date.now(), stamp) : Date.now();
        if (incoming) return incoming;
      }
      return item.records.find((r) =>
        r.state === "done" && earlier.get(r.id)?.state !== "done");
    }
    function transitions(previous, items, live) {
      for (const [id, old] of previous || []) {
        if (items.get(id)?.session_id !== old.session_id) updateSignal(old, "");
      }
      for (const [id, item] of items) {
        const old = previous?.get(id);
        const before = old?.session_id === item.session_id ? old : null;
        const changed = changeInActivity(before, item);
        const fresh = !!before && live && !!changed && changed.state === item.state;
        const audible = updateSignal(item, item.state, fresh);
        if (!before) continue;
        if (changed) {
          notifyWorkChanged?.(item.host, item.cwd);
          if (live && document.hidden && enabled()) alertPane(item, recordLabel(changed), audible);
        }
      }
    }
    function renderRecord(record, parent, line = element("div", "", parent)) {
      line.className = "record";
      const state = record.state || "unknown";
      const info = activityDetail(record);
      const key = recordLabel(record);
      const text =
        state === "blocked" && key !== tr("待处理")
          ? tr("待处理") + " · " + key
          : key;
      const label = line.firstElementChild || element("span", "", line);
      label.className = "state " + state;
      updateText(label, text);
      let detail = line.querySelector(".recordDetail");
      if (info) {
        if (!detail) {
          detail = document.createElement("span");
          detail.className = "recordDetail";
          label.after(detail);
        }
        updateText(detail, info);
        detail.title = info;
      } else detail?.remove();
      let meter = line.querySelector(".meter");
      if (Number.isInteger(record.progress)) {
        if (!meter) {
          meter = document.createElement("span");
          meter.className = "meter";
          element("progress", "", meter).max = 100;
          meter.append(document.createTextNode(""));
          (info ? detail : label).after(meter);
        }
        const progress = meter.firstElementChild;
        progress.value = record.progress;
        progress.setAttribute("aria-label", text);
        meter.lastChild.data = record.progress + "%";
      } else meter?.remove();
      const time = record.updated_at && new Date(record.updated_at);
      let el = line.querySelector("time");
      if (time && Number.isFinite(time.getTime())) {
        el ??= element("time", "", line);
        updateText(el, time.toLocaleTimeString(document.documentElement.lang, {
          hour: "2-digit",
          minute: "2-digit",
        }));
        el.dateTime = time.toISOString();
        el.title = time.toLocaleString(document.documentElement.lang);
      } else el?.remove();
    }
    let previewOpener: HTMLButtonElement;
    function closePreview() {
      previewController?.abort();
      previewController = null;
      previewTarget = null;
      const detail = $("#overviewDetail");
      if (detail) {
        detail.hidden = true;
        detail.replaceChildren();
      }
      previewOpener = null;
    }
    function dismissPreview() {
      const opener = previewOpener;
      closePreview();
      (opener?.isConnected ? opener : filters.get(filter)).focus({ preventScroll: true });
    }
    $("#overviewDetail").onkeydown = (event) => {
      if (event.key !== "Escape" || !localKey(event)) return;
      event.preventDefault();
      dismissPreview();
    };
    async function openPreview(item, opener) {
      const detail = $("#overviewDetail");
      if (!detail || small.matches) return;
      const target = activityTarget(item);
      previewController?.abort();
      previewController = new AbortController();
      const { signal } = previewController;
      previewTarget = target;
      previewOpener = opener;
      detail.hidden = false;
      const frag = document.createDocumentFragment();
      const head = element("div", "", frag);
      head.className = "overviewDetailHead";
      const titleWrap = element("div", "", head);
      const title = paneLabel(activityTarget(item), item);
      element("b", title, titleWrap);
      element(
        "small",
        [terminalHost(item, displayHost(item.host)), terminalHint(item, true), item.program, item.cwd]
          .filter(Boolean)
          .join(" · "),
        titleWrap,
      );
      const closeBtn = element("button", "", head);
      closeBtn.title = tr("关闭");
      icon(closeBtn, "x");
      closeBtn.onclick = dismissPreview;
      const metaRow = element("div", "", frag);
      metaRow.className = "overviewDetailRecords";
      for (const record of item.records.length ? item.records : [{}])
        renderRecord(record, metaRow);
      const actions = element("div", "", frag);
      actions.className = "overviewDetailActions";
      const open = element("button", tr("打开终端"), actions);
      open.className = "primary";
      icon(open, "terminal");
      open.onclick = () => {
        const current = workInfo(target);
        if (!current || !samePane(target, previewTarget)) return dismissPreview();
        openActivity(current);
      };
      const pre = element("pre", tr("加载中…"), frag);
      pre.className = "overviewSnapshot";
      detail.replaceChildren(frag);
      closeBtn.focus({ preventScroll: true });
      try {
        const res = await terminalSnapshot(target, signal);
        const text = await res.text();
        if (signal.aborted || !samePane(previewTarget, target)) return;
        const lines = text.split("\n");
        pre.textContent =
          lines.length > 80
            ? "…\n" + lines.slice(-80).join("\n")
            : text || tr("无输出");
        pre.scrollTop = pre.scrollHeight;
      } catch {
        if (!signal.aborted) pre.textContent = tr("读取失败，请重试");
      }
    }
    function createItemRow(box) {
      const wrap = element("div", "", box);
      wrap.className = "overviewItem";
      const button = element("button", "", wrap);
      button.className = "overviewMain";
      button.onclick = () => openActivity(wrap.item);
      const caption = element("div", "", button);
      caption.className = "overviewName";
      if (groupBy !== "host") element("i", "", caption);
      element("b", "", caption);
      element("small", "", button);
      return wrap;
    }
    function renderItemRow(item, wrap) {
      wrap.item = item;
      const button = wrap.firstElementChild;
      button.dataset.session = item.session_id;
      button.dataset.block = item.block_id;
      const title = paneLabel(activityTarget(item), item);
      const caption = button.firstElementChild;
      if (groupBy !== "host") hostBadge(caption.firstElementChild, machine(item.host));
      updateText(caption.lastElementChild, title);
      const hostName = displayHost(item.host);
      const qualifiedHost = terminalHost(item, hostName);
      const host = (groupBy !== "host" || qualifiedHost !== hostName) && qualifiedHost;
      const hint = terminalHint(item, true);
      const disambiguate = hint && !item.cwd?.endsWith("/" + hint) && hint !== item.cwd;
      const details = [
        host,
        disambiguate && hint,
        item.conversation && title !== item.session && item.session,
        !item.conversation && item.program,
        item.cwd,
      ].filter(Boolean);
      const compact = item.conversation ? title !== item.session && item.session
        : [host, hint].filter(Boolean).join(" · ");
      const subtitle = small.matches ? compact : details.join(" · ");
      button.classList.toggle("quiet", !item.records.length);
      caption.nextElementSibling.hidden = !subtitle;
      updateText(caption.nextElementSibling, subtitle || "");
      button.title = [title, ...details, item.block, item.block_id.slice(-6)]
        .filter(Boolean)
        .join(" · ");
      const lines = button.querySelectorAll(".record");
      const records = item.records.length ? item.records : [{}];
      records.forEach((record, index) => renderRecord(record, button, lines[index]));
      for (let i = records.length; i < lines.length; i++) lines[i].remove();
      let side = wrap.querySelector(".overviewActions");
      if (small.matches || isAgent(item)) {
        side?.remove();
        return;
      }
      if (!side) {
        side = element("div", "", wrap);
        side.className = "overviewActions";
        const preview = element("button", "", side);
        preview.className = "overviewPreview";
        icon(preview, "eye");
        preview.onclick = () => openPreview(wrap.item, preview);
      }
      const preview = side.firstElementChild;
      preview.title = tr("预览");
      preview.setAttribute("aria-label", [preview.title, title, qualifiedHost, hint].filter(Boolean).join(" · "));
    }

    // Keep both the row and its action buttons attached across status frames.
    // A press can begin before an update and finish after it.
    function renderRows(box, heading, items) {
      const focused = box.contains(document.activeElement) && document.activeElement;
      const old = new Map();
      for (const child of [...box.children]) {
        if (child.item) old.set(paneKey(child.item), child);
        else child.remove();
      }
      const offset = heading.childElementCount;
      box.prepend(heading);
      const rows = items.map((item) => {
        const key = paneKey(item);
        const row = old.get(key) || createItemRow(box);
        old.delete(key);
        renderItemRow(item, row);
        return row;
      });
      for (const stale of old.values()) stale.remove();
      rows.forEach((row, index) => {
        const next = box.children[offset + index];
        if (next !== row) box.insertBefore(row, next);
      });
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
    }
    function renderHost(box, host, items) {
      const data = meta.get(host);
      const content = document.createDocumentFragment();
      const heading = element("h3", "", content);
      hostBadge(element("i", "", heading), machine(host));
      element("b", displayHost(host), heading);
      if (!data) element("span", tr(" · 正在读取…"), heading);
      else if (data.error)
        element(
          "p",
          data.error === "revision"
            ? tr("版本不兼容，需要 API 31")
            : data.error === "credentials"
            ? tr("ADE 主机拒绝了连接凭证")
            : tr("暂时不可用"),
          content,
        ).className = "off";
      else {
        element("small", hostVersion(data), heading);
        if (!items.length) element("p", tr("暂无会话"), content);
      }
      renderRows(box, content, items);
    }
    function renderGroupedCards(items) {
      const grid = $("#overviewGrid");
      const filtered = items
        .filter((t) => filter === "all" || t.state === filter)
        .sort(
          (a, b) => priorities.indexOf(a.state) - priorities.indexOf(b.state),
        );
      // The first member of each group determines its priority.
      const buckets = new Map();
      for (const item of filtered) {
        const group = groupBy === "priority" ? null : workspaceOf(activityTarget(item));
        if (!buckets.has(group)) buckets.set(group, []);
        buckets.get(group).push(item);
      }
      const old = new Map([...grid.children].map((box) => [box.group, box]));
      const cards = [];
      for (const [group, rows] of buckets) {
        const key = group?.id ?? group;
        const box = old.get(key) || element("div", "", grid);
        box.group = key;
        old.delete(key);
        cards.push(box);
        const content = document.createDocumentFragment();
        const heading = element("h3", "", content);
        if (group) icon(heading, "folder");
        element("b", group ? workspaceLabel(group) : tr("按优先级"), heading);
        element("small", String(rows.length), heading);
        renderRows(box, content, rows);
      }
      for (const stale of old.values()) stale.remove();
      cards.forEach((box, index) => {
        const next = grid.children[index];
        if (next !== box) grid.insertBefore(box, next);
      });
      const empty = !filtered.length;
      grid.hidden = empty;
      $("#activityEmpty").hidden = !empty;
    }
    let lastVisit: { target: ReturnType<typeof activityTarget>; top: number } | undefined;
    function openActivity(item) {
      const target = activityTarget(item);
      if (item.state === "review" && isAgent(item)) {
        if (item.records[0]?.kind === "delivery") return agentsApi.showDelivery(target);
        return agentsApi.showReport(target);
      }
      if (page === "overview" && !isAgent(item)) {
        lastVisit = { target, top: $("#overviewGrid").scrollTop };
        closePreview();
      }
      visitPane(target);
    }
    openActivityApi = openActivity;

    function renderView(changed?) {
      const items = allActivity();
      const totals: Record<string, number> = { all: items.length };
      for (const { state } of items) totals[state] = (totals[state] || 0) + 1;
      const count = totals.blocked || 0;
      triage?.waiting(count);
      ade?.refresh();
      updateQuick?.();
      if (page !== "overview") return;
      if (previewTarget && !workInfo(previewTarget)) {
        if ($("#overviewDetail").contains(document.activeElement)) dismissPreview();
        else closePreview();
      }
      setToggle();
      $("#nextWaiting").hidden = !count;
      for (const [key, button] of filters) {
        button.setAttribute("aria-pressed", String(key === filter));
        button.querySelector("b").textContent = totals[key] || 0;
        button.querySelector("span").textContent = tr(
          key === "all" ? "全部" : labels[key],
        );
      }
      const groupLabels = {
        host: "按主机",
        workspace: "按工作区",
        priority: "优先级",
      };
      for (const [key, button] of groupButtons) {
        button.setAttribute("aria-pressed", String(key === groupBy));
        button.textContent = tr(groupLabels[key]);
      }
      if (groupBy !== "host") {
        renderGroupedCards(items);
        return;
      }
      const grid = $("#overviewGrid");
      const cards = activeHosts()
        .map(({ id }) => {
          const rows = items.filter(
            (t) => t.host === id && (filter === "all" || t.state === filter),
          );
          rows.sort(
            (a, b) => priorities.indexOf(a.state) - priorities.indexOf(b.state),
          );
          let box = [...grid.children].find((item) => item.dataset.host === id);
          if (!box) {
            box = element("div", "", grid);
            box.dataset.host = id;
          }
          if (!changed || changed === id || !box.childElementCount)
            renderHost(box, id, rows);
          box.hidden = !rows.length && filter !== "all";
          return {
            box,
            rank: rows.length
              ? priorities.indexOf(rows[0].state)
              : priorities.length,
          };
        })
        .sort((a, b) => a.rank - b.rank);
      cards.forEach(({ box }, i) => {
        if (grid.children[i] !== box)
          grid.insertBefore(box, grid.children[i] || null);
      });
      while (grid.children.length > cards.length) grid.lastChild.remove();
      const empty = !cards.some(({ box }) => !box.hidden);
      grid.hidden = empty;
      $("#activityEmpty").hidden = !empty;
    }
    for (const key of ["all", "blocked", "working", "error", "done"]) {
      const btn = element("button", "", $("#activityFilters"));
      filters.set(key, btn);
      btn.dataset.state = key;
      element("span", "", btn);
      element("b", "", btn);
      btn.onclick = () => {
        filter = key;
        renderView();
      };
    }
    for (const key of ["host", "workspace", "priority"]) {
      const btn = element("button", "", $("#activityGroup"));
      groupButtons.set(key, btn);
      btn.dataset.group = key;
      btn.onclick = () => {
        groupBy = key;
        $("#overviewGrid").replaceChildren();
        renderView();
      };
    }
    $("#nextWaiting").onclick = () => nextWaitingPane?.(1);
    window.addEventListener("portico-language", () => renderView());
    small.addEventListener("change", () => renderView());
    function background() { return enabled() || soundEnabled(); }
    window.addEventListener("storage", (e) => {
      if (e.key !== "porticoNotifications" && e.key !== "porticoAlerts") return;
      setToggle();
      if (!document.hidden || !form.hidden) return;
      if (background()) refreshOverview();
      else pause();
    });
    // A fresh transport establishes a baseline, even when old rows remain visible.
    const baselines = new Set<string>();
    async function update(host, serial, pushed?) {
      const request = Symbol();
      const disconnected = feeds.get(host)?.ws.readyState === WebSocket.CLOSED;
      latest.set(host, request);
      let data = pushed;
      if (!data) {
        try {
          const response = await fetch("/api/" + host + "/overview");
          if (response.status === 401) return login();
          data = await response.json();
        } catch {
          data = { error: "unavailable" };
        }
      }
      if (
        serial !== cycle ||
        latest.get(host) !== request ||
        !machine(host)?.available
      )
        return;
      if (data.error === "credentials" && !deniedHosts.has(host)) {
        setHostDenied(host, true);
        return;
      }
      // A feed restart or a failed refresh alone is not an outage. Require
      // the HTTP fallback after a lost feed to fail on the same ADE host.
      if (disconnected && !feeds.get(host)?.data && data.error === "unavailable")
        clearHostPreviews(host);
      const previous = cache.get(host);
      const items = new Map<string, ReturnType<typeof describe>>(
        (data.blocks || []).map((b) => [
          b.block_id,
          describe({ ...b, host }),
        ]),
      );
      transitions(previous, items, baselines.has(host) && !disconnected);
      if (!data.error && !disconnected) baselines.add(host);
      meta.set(host, { version: data.version, error: data.error });
      cache.set(host, items);
      // A progress frame with unchanged names and paths does not require
      // comparing directories again across the entire fleet.
      if (previous?.size !== items.size || [...items.values()].some(item => {
        const prior = previous.get(item.block_id);
        return !prior || prior.session_id !== item.session_id ||
          prior.session !== item.session || prior.cwd !== item.cwd;
      })) refreshTerminalHints(terminalActivity(), displayHost);
      if (pushed?.tree) paintTree(host, feeds.get(host));
      paintActivity(host);
      renderView(host);
    }
    const pending = new Map(),
      latest = new Map();
    interface Feed {
      ws: WebSocket;
      data?: Record<string, unknown>;
      retry?: ReturnType<typeof setTimeout>;
      defer?: ReturnType<typeof setTimeout>;
      tree?: string;
    }
    const feeds = new Map<string, Feed>();
    function stop(host) {
      const feed = feeds.get(host);
      if (!feed) return;
      baselines.delete(host);
      feeds.delete(host);
      clearTimeout(feed.retry);
      clearTimeout(feed.defer);
      feed.ws?.close();
    }

    refreshSessionOrder = (host) => {
      if (!feeds.get(host)?.data) list(host);
    };

    function paintTree(host, feed) {
      if (!feed?.data || feeds.get(host) !== feed || !machine(host)?.available) return;
      const box = hostSection(host);
      if (!box) return;
      const signature = JSON.stringify([displayHost(host), feed.data.tree]);
      if (signature === feed.tree && box.querySelector("h3 .online")) return;
      clearTimeout(feed.defer);
      if (
        box.querySelector(".rowRename, .confirmation, .dragging") ||
        !$("#contextActions").hidden
      ) {
        feed.defer = setTimeout(() => {
          if (paintTree(host, feed)) paintActivity(host);
        }, 300);
        return;
      }
      feed.tree = signature;
      renderSessionTree(host, feed.data.tree);
      return true;
    }

    function watch(host, delay = 1000) {
      const url = new URL("/api/" + host + "/events", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      baselines.delete(host);
      const ws = new WebSocket(url);
      const feed: Feed = { ws };
      feeds.set(host, feed);
      ws.onmessage = ({ data }) => {
        if (feeds.get(host) !== feed || !machine(host)?.available) return;
        delay = 1000;
        feed.data = JSON.parse(data);
        update(host, cycle, { ...feed.data, label: displayHost(host) });
      };
      ws.onclose = (event) => {
        if (feeds.get(host) !== feed) return;
        if (event.code === 4403) return setHostDenied(host, true);
        feed.data = null;
        if (delay === 1000) {
          list(host);
          update(host, cycle);
        }
        feed.retry = setTimeout(() => {
          if (feeds.get(host) === feed && machine(host)?.available)
            watch(host, Math.min(30000, delay * 2));
        }, delay);
      };
    }

    window.addEventListener("ade-host-access", ({ detail: host }) => {
      stop(host);
      clearTimeout(pending.get(host));
      pending.delete(host);
      if (deniedHosts.has(host)) update(host, cycle, { error: "credentials" });
      else if (!document.hidden || background()) watch(host);
    });

    scheduleWorkUpdate = (host) => {
      if (deniedHosts.has(host) || feeds.get(host)?.data) return;
      clearTimeout(pending.get(host));
      pending.set(
        host,
        setTimeout(async () => {
          pending.delete(host);
          if (!document.hidden && form.hidden && machine(host)?.available)
            await update(host, cycle);
        }, 850),
      );
    };
    restartActivity = () => {
      for (const host of feeds.keys()) stop(host);
      refreshOverview();
    };
    stopActivity = () => {
      for (const host of feeds.keys()) stop(host);
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      cycle++;
      clearTimeout(refreshTimer);
      closePreview();
      triage?.clear();
      cache.clear();
      baselines.clear();
      resetSignals();
      lastVisit = undefined;
      refreshTerminalHints([], displayHost);
      meta.clear();
      filter = "all";
      renderView();
    };
    async function poll() {
      if (document.hidden || !form.hidden) return;
      const previous = cycle;
      if (page !== "machines")
        try {
          await syncFleet();
        } catch {}
      if (previous === cycle) refreshOverview(false, true);
    }
    async function refreshOverview(force = false, polling = false) {
      const serial = ++cycle;
      clearTimeout(refreshTimer);
      for (const h of cache.keys())
        if (!machine(h)?.available) {
          for (const item of cache.get(h).values()) updateSignal(item, "");
          cache.delete(h);
          meta.delete(h);
        }
      refreshTerminalHints(terminalActivity(), displayHost);
      for (const host of feeds.keys()) if (!machine(host)?.available) stop(host);
      if (document.hidden && !background()) return;
      await Promise.all(
        activeHosts().map(({ id }) => {
          if (deniedHosts.has(id)) return;
          const feed = feeds.get(id);
          if (!feed) watch(id);
          if (force || feed?.retry) {
            if (feed?.retry) list(id);
            return update(id, serial);
          }
          if (feed?.data && !polling) {
            return update(id, serial, { ...feed.data, label: displayHost(id) });
          }
        }),
      );
      if (serial !== cycle) return false;
      refreshTimer = setTimeout(poll, 20000);
      return activeHosts().every(({ id }) => meta.has(id) && !meta.get(id).error && !deniedHosts.has(id));
    }
    updateActivity = () => {
      renderView();
      refreshOverview();
    };
    let returnToTerminal = false;
    $("#overviewOpen").onclick = () => {
      returnToTerminal = small.matches && page === "panes";
      const resume = page === "panes" && lastVisit && samePane(active?.target, lastVisit.target)
        ? lastVisit : undefined;
      lastVisit = undefined;
      if (!resume) filter = "all";
      closePreview();
      navigate("overview");
      updateActivity();
      const grid = $("#overviewGrid");
      grid.scrollTop = resume?.top ?? 0;
      if (resume) {
        const row = [...grid.querySelectorAll(".overviewItem")]
          .find(row => samePane(row.item, resume.target));
        const button = row?.querySelector(".overviewMain");
        (button || filters.get(filter)).focus({ preventScroll: true });
        button?.scrollIntoView({ block: "nearest" });
      } else if (!small.matches) filters.get(filter).focus({ preventScroll: true });
    };
    $("#overviewClose").onclick = () => {
      closePreview();
      if (returnToTerminal && active?.target) navigate("panes");
      else goBack();
    };
    bindRefresh($("#overviewRefresh"), () => refreshOverview(true));
    function pause() {
      for (const host of feeds.keys()) stop(host);
      cycle++;
      clearTimeout(refreshTimer);
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (!background()) pause();
      } else poll();
    });
  })();
}

export {
  acknowledgeAgentFailure,
  workInfo,
  paintActivity,
  terminalActivity,
  allActivityApi as allActivity,
  activityLabel,
  activityDetail,
  waitingPanes,
  openActivityApi as openActivity,
  refreshSessionOrder,
  scheduleWorkUpdate,
  restartActivity,
  stopActivity,
  updateActivity,
};
