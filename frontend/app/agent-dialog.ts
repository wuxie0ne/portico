import { agentDisplayName } from "../agents/conversations.ts";
import { agentTarget } from "../workspace/target.ts";
import { agentDirectories } from "./agent-paths.ts";
import { agentSetup } from "./agent-setup.ts";
import { agentStore } from "./agents-store.ts";
import { $, addSelectedContent, element, icon } from "./dom.ts";
import { tr } from "./i18n.ts";
import { displayHost } from "./machines.ts";
import { workInfo } from "./overview.ts";
import { undoNotice } from "./sessions.ts";
import { currentWorkspace, placeNewSession } from "./tabs.ts";
import { active, currentTarget, small, visitPane } from "./workspace.ts";

let agentUI;

export function initAgentDialog() {
  // Starting a program is an explicit host action, independent of mounting
  // an existing conversation. Reuse the dialog for a named collaborator.
  const { hosts } = agentStore;

  const errors = {
    launch_failed: "启动失败，请检查这项配置", auth_required: "请先在目标主机上登录该程序",
    unsupported: "此程序不支持所需的 ACP 版本", disconnected: "Agent 连接已中断",
    protocol_error: "无法读取 ACP 消息", startup_timeout: "Agent 启动超时",
    cancel_timeout: "停止超时，Agent 已结束", unknown_agent: "Agent 已不可用",
    unavailable: "Agent 已不可用", busy: "此 Agent 正忙，请稍后重试",
    stale: "对话已更新，请核对后再操作", invalid_cwd: "请检查主机上的目录",
    cwd_changed: "工作目录已移走、被替换或不可用。请恢复原目录，或核对路径后另开对话。",
    unknown_profile: "未找到所选配置", bad_request: "请检查输入内容和长度",
    limit: "已达上限，请清理已结束的对话",
    history_unsupported: "此程序不支持查找和恢复对话。",
    history_unavailable: "无法读取程序保存的对话。",
    already_active: "该对话已在此主机打开，请从会话列表进入。",
  };
  const failure = (error) =>
    tr(errors[error] || "结果未确认，请先核对对话，避免重复操作");
  const destination = (host, agent) =>
    agentTarget(host.id, agent.id, agent.name);

  const displayName = agentDisplayName;

  function node(parent, tag, cls?, text = "") {
    const child = element(tag, text, parent);
    if (cls) child.className = cls;
    return child;
  }
  function action(parent, cls, label, glyph, click) {
    const button = node(parent, "button", cls, label ? tr(label) : "");
    button.type = "button";
    if (glyph) icon(button, glyph);
    button.onclick = click;
    return button;
  }
  function title(button, label) {
    button.title = tr(label);
    button.setAttribute("aria-label", button.title);
  }

  function create(hostId, directory, selectPeer) {
    if (!hosts.size || (hostId && !hosts.has(hostId)) ||
        document.querySelector(".agentDialog[open]"))
      return;
    const group = currentWorkspace;
    const origin = active;
    const generation = origin?.generation;
    const dialog = node($("main"), "dialog", "agentDialog agentStart");
    const heading = selectPeer ? "新建协作对象" : "新建 Agent";
    title(dialog, heading);
    const form = node(dialog, "form");
    const header = node(form, "header");
    const label = node(header, "h2", "", tr(heading));
    const close = action(header, "", "", "x", () => dialog.close());
    const fields = node(form, "fieldset");
    const field = (name, tag = "input") =>
      node(node(fields, "label", "", tr(name)), tag);
    const server = field("主机", "select");
    addSelectedContent(server);
    for (const id of hosts.keys()) server.add(new Option(displayHost(id), id));
    const preferred = hostId || currentTarget()?.host;
    if (hostId || hosts.get(preferred)?.online) server.value = preferred;
    else server.value = [...hosts.values()].find((h) => h.online)?.id || server.value;
    server.disabled = !!selectPeer;
    const profile = field("Agent 程序", "select");
    const setup = agentSetup(fields);
    const name = field("名称（可选）");
    name.maxLength = 80;
    name.autocomplete = "off";
    const folder = node(fields, "div", "agentDirectory");
    const cwd = node(node(folder, "label", "", tr("工作目录")), "input");
    cwd.spellcheck = false;
    cwd.autocomplete = "off";
    const effect = node(fields, "small");
    const results = node(fields, "section", "agentResults");
    const toolbar = node(results, "div", "agentResultBar");
    const summary = node(toolbar, "span", "", tr("程序保存的对话"));
    const refresh = action(toolbar, "", "", "refresh", () => discover());
    const previous = action(toolbar, "", "", "back", () => discover(page.trail.slice(0, -1)));
    const next = action(toolbar, "", "", "right", () => discover([...page.trail, page.cursor]));
    title(refresh, "刷新");
    title(previous, "上一页");
    title(next, "下一页");
    const list = node(results, "div", "agentResultsList");
    list.role = "radiogroup";
    list.setAttribute("aria-label", tr("程序保存的对话"));
    const warning = node(results, "small", "",
      tr("请确认此对话未在其他客户端使用。找回可能中断那里的工作。"));
    const message = node(form, "output", "error");
    const footer = node(form, "footer");
    const changeMode = action(footer, "agentSwitch", "", "", () => {
      if (!query) recovering = !recovering;
      reset();
      if (!small.matches) (recovering ? cwd : name).focus();
    });
    const configure = action(footer, "agentConfigure", "设置程序", "", () => {
      configuring = !configuring;
      reset();
      if (configuring) setup.focus();
      else profile.focus();
    });
    const submit = node(footer, "button", "primary", tr("启动 Agent"));
    let configuring = false;
    let recovering = false, query, page, token;
    const hideDirectories = agentDirectories(folder, cwd, group, () =>
      !selectPeer && !recovering && !configuring && dialog.open && !folder.hidden
        ? server.value : undefined);

    function controls() {
      const host = hosts.get(server.value);
      const available = host?.online && !!host.profiles.length;
      const setupOpen = host?.online && (configuring || !available);
      const enabled = available && !setupOpen && !!profile.value;
      if (setupOpen) setup.show(host);
      else setup.hide();
      dialog.classList.toggle("settingUp", !!setupOpen);
      configure.hidden = !available || recovering;
      configure.disabled = fields.disabled;
      configure.textContent = tr(configuring ? "返回新建对话" : "设置程序");
      profile.parentElement.hidden = !available || setupOpen;
      folder.hidden = name.parentElement.hidden = !available || setupOpen;
      effect.hidden = !!setupOpen;
      footer.hidden = !available;
      submit.hidden = !!setupOpen;
      const caption = recovering ? "找回对话" : heading;
      label.textContent = tr(caption);
      title(dialog, caption);
      title(close, fields.disabled ? "后台继续" : "取消");
      dialog.classList.toggle("recovering", recovering);
      cwd.placeholder = tr(recovering ? "输入绝对路径或 ~" : "留空使用主目录");
      changeMode.hidden = !!setupOpen || (!recovering && (selectPeer || !enabled || !host.capabilities.recovery));
      changeMode.disabled = fields.disabled;
      changeMode.textContent = tr(query ? "取消查找" : recovering ? "新建对话" : "从程序找回");
      submit.textContent = tr(!recovering ? "启动 Agent" : query ? "正在查找…" :
        page ? "找回对话" : "查找对话");
      submit.disabled = fields.disabled || !enabled || !!query ||
        (recovering && (page ? !token : !cwd.value.trim() || !host.capabilities.recovery));
      effect.textContent = tr(
        fields.disabled ? "正在启动，关闭窗口后可在智能体列表查看进度"
          : !host || host.online === false ? "主机暂时不可用，请检查连接或切换主机。"
          : !host.online ? "加载中…"
          : !profile.value ? "请选择 Agent 程序"
            : recovering && !host.capabilities.recovery ? "此主机不支持找回对话。"
            : recovering ? "查找会启动所选程序。它可访问文件和付费服务，可能列出其他客户端在此目录保存的对话。"
            : "程序可使用主机账户的权限修改文件，也可能调用付费服务。",
      );
      results.hidden = !page;
    }

    function reset(error?) {
      query?.abort();
      query = page = token = null;
      list.replaceChildren();
      message.textContent = error === "stale" ? tr("选择已失效，请重新查找。")
        : error ? failure(error) : "";
      controls();
    }

    function showPage(source) {
      previous.disabled = !page.trail.length;
      next.disabled = !page.cursor;
      previous.hidden = next.hidden = previous.disabled && next.disabled;
      summary.textContent = tr(page.sessions.length ? "程序保存的对话" : "未找到此目录的对话");
      list.hidden = !page.sessions.length;
      warning.hidden = !page.sessions.some((item) => !item.active && item.token);
      const dates = new Intl.DateTimeFormat(document.documentElement.lang,
        { dateStyle: "medium", timeStyle: "short" });
      for (const item of page.sessions) {
        const row = node(list, "label");
        const radio = node(row, "input");
        radio.type = "radio";
        radio.name = "savedConversation";
        radio.disabled = item.active || !item.token;
        radio.onchange = () => {
          token = item.token;
          controls();
        };
        const detail = node(row, "div");
        node(detail, "bdi", "", item.title || tr("未命名对话"));
        const date = Date.parse(item.updated_at);
        const when = Number.isFinite(date) && dates.format(date);
        const note = [when, item.active && tr("已在此主机打开")].filter(Boolean);
        if (note.length) node(detail, "small", "", note.join(" · "));
      }
      controls();
      // A slow lookup can finish while the user is editing the name.
      if (document.activeElement === source || !dialog.contains(document.activeElement))
        (list.querySelector("input:enabled") || refresh).focus();
    }

    async function discover(trail = []) {
      const source = document.activeElement;
      const host = hosts.get(server.value);
      if (!host?.online || !host.capabilities.recovery) return reset("unavailable");
      reset();
      const controller = query = new AbortController();
      const settings = { profile: profile.value, cwd: cwd.value };
      controls();
      try {
        const data = await agentStore.post(host, {
          action: "discover", ...settings, cursor: trail.at(-1),
        }, controller.signal);
        if (!dialog.open || controller !== query) return;
        if (host !== hosts.get(server.value) || settings.profile !== profile.value ||
            settings.cwd !== cwd.value) return reset("stale");
        // The host canonicalizes aliases. Keep the resolved path in view and
        // the handle in memory only, never in a target or workspace label.
        cwd.value = data.cwd;
        query = null;
        page = { ...data, host, profile: profile.value, trail };
        showPage(source);
      } catch (error) {
        if (controller === query && dialog.open) reset(error.message);
      }
    }

    let lastHost, connection, lastPrograms, selected = "";
    function changed(switchHost: boolean) {
      const host = hosts.get(server.value);
      const programs = JSON.stringify([host?.online, host?.profiles, host?.capabilities.recovery]);
      if (!switchHost && lastHost === host && connection === host?.connection && programs === lastPrograms)
        return;
      hideDirectories();
      const hadFocus = fields.contains(document.activeElement);
      if (switchHost) {
        selected = "";
        configuring = false;
        cwd.value = server.value === currentTarget()?.host
          ? host?.rows.get(currentTarget().block_id)?.cwd || workInfo?.(currentTarget())?.cwd || ""
          : "";
      }
      // Keep local fields on reconnect, but invalidate history handles. Losing
      // an explicit program must never silently select a different executable.
      lastHost = host;
      connection = host?.connection;
      lastPrograms = programs;
      profile.replaceChildren();
      addSelectedContent(profile);
      if (host?.online) {
        for (const entry of host.profiles) profile.add(new Option(entry, entry));
        if (!host.profiles.length) recovering = false;
        if (selected && !host.profiles.includes(selected)) {
          profile.add(new Option(tr("请选择 Agent 程序"), ""), 0);
          profile.value = "";
        } else if (selected) profile.value = selected;
        else selected = profile.value;
      }
      reset();
      if (hadFocus && !dialog.contains(document.activeElement)) server.focus();
    }
    const update = () => {
      if (!dialog.open || fields.disabled) return;
      // Keep a keyboard selection and any typed directory on a rename.
      for (const option of server.options) {
        const name = displayHost(option.value);
        if (option.text === name) continue;
        option.text = name;
        // Chromium clones selectedcontent only on selection. Drop this
        // refresh once choices_e2e.same_names passes with a label edit alone.
        if (option.selected) server.value = option.value;
      }
      changed(false);
    };
    window.addEventListener("ade-agents-changed", update);
    server.onchange = () => changed(true);
    profile.onchange = () => { hideDirectories(); selected = profile.value; reset(); };
    cwd.oninput = () => reset();
    changed(true);
    if (directory && hostId === server.value) cwd.value = directory;
    dialog.onclose = () => {
      window.removeEventListener("ade-agents-changed", update);
      setup.hide();
      query?.abort();
      dialog.remove();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      const host = hosts.get(server.value);
      if (!host?.online || host !== lastHost || host.connection !== connection ||
          !host.profiles.includes(profile.value)) return changed(false);
      if (recovering && !page) return discover();
      if (recovering && (!token || page.host !== host || page.profile !== profile.value ||
          page.cwd !== cwd.value)) return reset("stale");
      fields.disabled = true;
      controls();
      message.textContent = "";
      const nickname = name.value.trim();
      let started;
      try {
        started = await agentStore.post(host, {
          action: recovering ? "restore" : "create", profile: profile.value, cwd: cwd.value,
          ...(recovering && { token }), ...(nickname && { name: nickname }),
        });
      } catch (error) {
        if (host.lifetime.signal.aborted) return;
        if (!dialog.open) {
          undoNotice(displayHost(host.id) + " · " + (nickname || profile.value) + " · " + failure(error.message), null, 8000);
          return;
        }
        fields.disabled = false;
        changed(false);
        reset(error.message);
        return;
      }
      if (host.lifetime.signal.aborted) return;
      const target = destination(host, started);
      const placed = placeNewSession(group, target);
      const waiting = dialog.open;
      if (waiting) dialog.close();
      if (!waiting || !placed || document.hidden || currentWorkspace !== group || active !== origin ||
          origin?.generation !== generation) {
        undoNotice(tr("已新建会话 · ") + displayHost(host.id) + " / " +
          displayName(host, started.id, started.name), null, 5000);
        return;
      }
      if (selectPeer) selectPeer(started);
      else visitPane(target);
    };
    dialog.showModal();
    if (!small.matches) (name.parentElement.hidden ? server : name).focus();
  }

  agentUI = { node, action, title, destination, displayName, failure, create };
}

export { agentUI };
