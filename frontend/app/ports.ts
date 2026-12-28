import { requestPorts, type Change, type Forward, type Snapshot } from "../transport/ports.ts";
import { login } from "./auth.ts";
import { bindRefresh, icon, localKey, progressDelay } from "./dom.ts";
import { gatewayMessage, tr } from "./i18n.ts";
import { activeHosts, displayHost } from "./machines.ts";

// Unsubmitted fields can be incomplete. Keep them in this page only and
// never apply them to a newer machine or forwarding configuration.
type Draft = {
  revision: string;
  id?: string;
  address: string;
  port: string;
  host: string;
  targetPort: string;
};

const states: Record<Forward["status"], string> = {
  off: "已停用",
  listening: "监听中",
  unavailable: "主机不可用",
  conflict: "端口已占用，解决后请重新启用",
  waiting: "等待监听地址可用",
  unsupported: "请升级目标主机的 ADE Server",
  failed: "监听失败，请检查地址和权限",
};

function node<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = "", className = "") {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  parent.append(el);
  return el;
}

function button(parent: HTMLElement, action: string, label: string, symbol?: string) {
  const el = node(parent, "button", symbol ? "" : tr(label));
  el.type = "button";
  el.dataset.action = action;
  if (symbol) {
    el.title = tr(label);
    icon(el, symbol);
  }
  return el;
}

function warning(address: string) {
  if (!address || address === "::1" || /^127(\.\d{1,3}){3}$/.test(address)) return "";
  if (address === "0.0.0.0") return tr("所有 IPv4 接口都将接受连接，无需登录 Portico。");
  if (address === "::") return tr("所有 IPv6 接口都将接受连接，无需登录 Portico。");
  return tr("其他设备可能通过此地址访问服务，无需登录 Portico。");
}

function hostName(id: string) {
  const name = displayHost(id);
  return name === id ? name : name + " (" + id + ")";
}

function endpoint(el: HTMLElement, address: string, port: number) {
  const text = address + ":" + port;
  if (el.textContent !== text) {
    el.textContent = address;
    node(el, "strong", ":" + port);
  }
  return text;
}

export function initPorts() {
  const panel = document.getElementById("ports");
  const body = document.getElementById("portsBody");
  const add = document.querySelector<HTMLButtonElement>("#portAdd");
  const refresh = document.querySelector<HTMLButtonElement>("#portRefresh");
  const list = node(body, "div", "", "portList");
  const notice = node(body, "p");
  notice.id = "portNotice";
  notice.setAttribute("role", "status");
  const readIssue = document.createElement("span");
  readIssue.className = "error";
  const addresses = node(body, "datalist");
  addresses.id = "portAddresses";
  const rows = new Map<string, ReturnType<typeof createRow>>();
  let snapshot: Snapshot;
  let pending: AbortController;
  let poll: number;
  let editing = false;
  let writing = false;
  let opened = false;
  let draft: Draft;
  let interrupted = false;

  function visible() {
    return !panel.closest("[hidden]");
  }
  function controls() {
    add.setAttribute("aria-disabled", String(!snapshot || editing || writing));
    refresh.disabled = editing || writing;
    list.inert = editing && writing;
    if (list.getAttribute("aria-busy") === String(writing)) return;
    for (const b of list.querySelectorAll("button[data-action]")) {
      if (writing) b.setAttribute("aria-disabled", "true");
      else b.removeAttribute("aria-disabled");
    }
    list.setAttribute("aria-busy", String(writing));
  }
  function setNotice(text: string, error = false) {
    notice.textContent = text;
    notice.classList.toggle("error", error);
  }
  function reportReadFailure(message: string) {
    // A failed follow-up read cannot settle or replace an uncertain write.
    if (!snapshot) setNotice("");
    if (readIssue.textContent !== message) readIssue.textContent = message;
    if (!readIssue.isConnected) notice.append(readIssue);
  }
  function schedule() {
    window.clearTimeout(poll);
    if (visible() && !editing && !document.hidden)
      poll = window.setTimeout(() => request(), 5000);
  }
  function focusRow(id: string, action = "toggle") {
    const el = list.querySelector<HTMLButtonElement>(
      '[data-id="' + CSS.escape(id) + '"] [data-action="' + action + '"]',
    );
    (el && !el.disabled ? el : add).focus();
  }
  function cancel(id: string, action: string) {
    draft = undefined;
    editing = false;
    setNotice("");
    render();
    focusRow(id, action);
    void request();
  }
  function begin() {
    // The controls and revision stay together for the entire edit.
    pending?.abort();
    window.clearTimeout(poll);
    editing = true;
    rows.clear();
    controls();
    for (const b of list.querySelectorAll("button")) b.disabled = true;
    setNotice("");
  }
  function edit(row: HTMLElement, current?: Forward, resume?: Draft) {
    begin();
    row.replaceChildren();
    const form = node(row, "form", "", "portEditor");
    const input = (label: string, name: string, value: string) => {
      const field = node(node(form, "label", tr(label)), "input");
      field.name = name;
      field.autocomplete = "off";
      field.required = true;
      field.value = value;
      if (name !== "address") {
        field.inputMode = "numeric";
        field.pattern = "[0-9]{1,5}";
        field.maxLength = 5;
      }
      return field;
    };
    const values = resume ?? current;
    const address = input("监听 IP", "address", values?.address ?? "127.0.0.1");
    address.setAttribute("list", addresses.id);
    address.spellcheck = false;
    const port = input("网关端口", "port", String(values?.port ?? ""));
    const host = node(node(form, "label", tr("目标主机")), "select");
    host.name = "host";
    host.required = true;
    host.add(new Option(tr("选择主机"), ""));
    for (const h of activeHosts()) {
      if (h.runtime === "ade") host.add(new Option(hostName(h.id), h.id));
    }
    host.value = values?.host ?? "";
    const targetPort = input("目标端口", "targetPort", String(values?.targetPort ?? ""));
    form.oninput = () => {
      draft = {
        revision: snapshot.revision, id: current?.id, address: address.value,
        port: port.value, host: host.value, targetPort: targetPort.value,
      };
    };
    const warn = node(form, "p", "", "portWarning");
    warn.id = "portEditWarning";
    warn.setAttribute("role", "status");
    address.setAttribute("aria-describedby", warn.id);
    function updateWarning() {
      const text = warning(address.value.trim());
      if (warn.textContent !== text) warn.textContent = text;
    }
    address.oninput = updateWarning;
    updateWarning();
    const actions = node(form, "div", "", "portActions");
    const save = button(actions, "save", "保存");
    save.type = "submit";
    save.className = "primary";
    const dismiss = () => cancel(current?.id ?? "", "edit");
    button(actions, "cancel", "取消").onclick = dismiss;
    form.onkeydown = event => {
      if (event.key === "Escape" && localKey(event)) {
        event.preventDefault();
        dismiss();
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (!form.isConnected || writing || save.disabled) return;
      void request({
        action: "save", id: current?.id, address: address.value.trim(),
        port: Number(port.value), host: host.value, targetPort: Number(targetPort.value),
      });
    };
    if (resume) {
      if (document.activeElement === add) form.scrollIntoView({ block: "nearest" });
      return;
    }
    const field = current ? address : port;
    field.focus();
    field.select();
  }
  function render() {
    controls();
    addresses.replaceChildren();
    for (const entry of snapshot.addresses ?? [])
      addresses.append(new Option(entry.name, entry.address));
    // Keep the native switch, focus and scroll anchor across writes and polls.
    if (!rows.size) list.replaceChildren();
    const ids = new Set(snapshot.forwards.map(item => item.id));
    for (const [id, view] of rows) {
      if (ids.has(id)) continue;
      view.row.remove();
      rows.delete(id);
    }
    if (!ids.size) {
      const empty = node(list, "div", "", "portEmpty");
      node(empty, "span", "🔌").setAttribute("aria-hidden", "true");
      node(empty, "h2", tr("暂无端口转发"));
      node(empty, "p", tr("选择“+”添加转发，保存后打开开关即可监听。"));
    }
    snapshot.forwards.forEach((item, index) => {
      let view = rows.get(item.id);
      if (!view) {
        view = createRow(item);
        rows.set(item.id, view);
      }
      if (list.children[index] !== view.row) list.insertBefore(view.row, list.children[index] ?? null);
      view.update(item);
    });
  }

  function showUnconfirmed(message: string) {
    setNotice(message, true);
    if (!draft) return;
    const { address, port, host, targetPort } = draft;
    const source = address.includes(":") ? "[" + address + "]" : address;
    node(notice, "bdi", tr("原输入") + " · " + source + ":" + port + " → " + host + ":" + targetPort);
    draft = undefined;
  }
  function resumeEdit() {
    if (interrupted) {
      interrupted = false;
      return showUnconfirmed(tr("转发结果未确认，请刷新并核对记录。"));
    }
    if (!draft) return;
    const current = snapshot.forwards.find(item => item.id === draft.id);
    if (snapshot.revision !== draft.revision || (draft.id && (!current || current.enabled)))
      return showUnconfirmed(tr("转发配置已变化，请核对最新记录。"));
    list.querySelector(".portEmpty")?.remove();
    edit(current ? rows.get(current.id).row : node(list, "div", "", "portRow"), current, draft);
  }

  function createRow(item: Forward) {
    const row = node(list, "div", "", "portRow");
    row.dataset.id = item.id;
    const route = node(row, "div", "", "portRoute");
    route.id = "portRoute-" + item.id;
    const from = node(route, "code");
    node(route, "span", "→", "portArrow");
    const to = node(route, "bdi");
    const state = node(row, "span", "", "portStatus");
    state.setAttribute("role", "status");
    state.id = "portState-" + item.id;
    const actions = node(row, "div", "", "portActions");
    const toggle = button(actions, "toggle", "");
    toggle.setAttribute("role", "switch");
    toggle.onclick = () => request({ action: item.enabled ? "disable" : "enable", id: item.id });
    const modify = button(actions, "edit", "编辑", "pencil");
    const remove = button(actions, "delete", "删除", "trash");
    modify.setAttribute("aria-describedby", route.id);
    remove.setAttribute("aria-describedby", route.id);
    modify.onclick = () => { if (!writing) edit(row, item); };
    remove.onclick = () => {
      if (writing) return;
      begin();
      actions.replaceChildren();
      const confirm = button(actions, "confirm", "确认删除");
      confirm.setAttribute("aria-describedby", route.id);
      confirm.className = "danger";
      confirm.onclick = () => request({ action: "delete", id: item.id });
      const dismiss = () => cancel(item.id, "delete");
      const back = button(actions, "cancel", "取消");
      back.onclick = dismiss;
      actions.onkeydown = event => {
        if (event.key === "Escape" && localKey(event)) {
          event.preventDefault();
          dismiss();
        }
      };
      back.focus();
    };
    const hint = node(row, "p", "", "portWarning");
    hint.id = "portWarning-" + item.id;
    toggle.setAttribute("aria-describedby", state.id + " " + hint.id);

    function showStatus(status: Forward["status"] | "pending" = item.status) {
      state.dataset.status = status;
      const label = tr(status === "pending" ? (item.enabled ? "正在停用…" : "正在启用…") : states[status]);
      if (state.textContent !== label) state.textContent = label;
    }

    function update(next: Forward) {
      item = next;
      const ip = item.address.includes(":") ? "[" + item.address + "]" : item.address;
      const source = endpoint(from, ip, item.port);
      const target = endpoint(to, hostName(item.host), item.targetPort);
      hint.textContent = warning(item.address);
      showStatus();
      toggle.setAttribute("aria-checked", String(item.enabled));
      toggle.setAttribute("aria-label",
        tr("网关监听地址") + " " + source + " → " + tr("目标主机与端口") + " " + target);
      modify.disabled = remove.disabled = item.enabled;
      modify.title = tr(item.enabled ? "请先关闭转发" : "编辑");
      remove.title = tr(item.enabled ? "请先关闭转发" : "删除");
    }
    return { row, showStatus, update };
  }

  async function request(change?: Change, force = false) {
    if (!visible() || writing || (!change && editing)) return;
    window.clearTimeout(poll);
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    const previous = snapshot;
    const source = document.activeElement as HTMLElement;
    writing = !!change;
    controls();
    const switching = change?.action === "enable" || change?.action === "disable";
    const view = switching ? rows.get(change.id) : undefined;
    let delay: number;
    if (view) {
      setNotice("");
      delay = window.setTimeout(() => view.showStatus("pending"), progressDelay);
    } else if (change) setNotice(tr("保存中…"));
    let reload = false;
    try {
      const res = await requestPorts(signal, previous, change);
      if (signal.aborted) return;
      if (res.kind === "login") {
        login();
        return false;
      }
      if (res.kind === "error") {
        const message = gatewayMessage(res.code);
        if (change && res.status === 409) {
          editing = false;
          reload = true;
          showUnconfirmed(tr("转发配置已变化，请核对最新记录。"));
        } else if (message && !change) reportReadFailure(message);
        else if (message) setNotice(message, true);
        else throw Error();
        return;
      }
      const data = res.snapshot;
      const focus = document.activeElement as HTMLElement;
      const focusedRow = focus.closest<HTMLElement>(".portRow");
      snapshot = data;
      if (change) draft = undefined;
      editing = writing = false;
      if (change || force || !previous || JSON.stringify(data) !== JSON.stringify(previous)) {
        render();
        if (change && !switching && (focus === document.body || focus === source)) {
          const id = change.id ?? data.forwards.find(f => !previous.forwards.some(p => p.id === f.id))?.id;
          focusRow(id ?? "");
        } else if (focusedRow && !focus.isConnected) focusRow(focusedRow.dataset.id, focus.dataset.action);
      }
      readIssue.remove();
      if (change || force || !previous) setNotice("");
      if (!previous) {
        pending = undefined;
        resumeEdit();
      }
      return true;
    } catch {
      if (signal.aborted) return;
      if (change) {
        showUnconfirmed(tr("转发结果未确认，请刷新并核对记录。"));
        editing = false;
        reload = true;
      } else reportReadFailure(tr("未能读取转发列表，请刷新。"));
    } finally {
      window.clearTimeout(delay);
      if (!signal.aborted) {
        writing = false;
        controls();
        view?.showStatus();
        if (change && !switching && source.isConnected && document.activeElement === document.body) source.focus();
        if (reload) {
          render();
          void request();
        } else schedule();
      }
    }
  }
  add.onclick = () => {
    if (!snapshot || editing || writing) return;
    list.querySelector(".portEmpty")?.remove();
    edit(node(list, "div", "", "portRow"));
  };
  bindRefresh(refresh, () => request(undefined, true));
  function activate() {
    if (document.querySelector("main").hidden) {
      draft = undefined;
      interrupted = false;
      setNotice("");
    } else if (writing && !visible()) interrupted = true;
    if (opened === visible()) return;
    opened = visible();
    pending?.abort();
    window.clearTimeout(poll);
    rows.clear();
    snapshot = undefined;
    editing = writing = false;
    list.replaceChildren();
    addresses.replaceChildren();
    controls();
    if (!visible()) return;
    setNotice(tr("加载中…"));
    void request();
  }
  const observer = new MutationObserver(activate);
  for (const root of [panel, document.querySelector("main"), document.getElementById("work")])
    observer.observe(root, { attributes: true, attributeFilter: ["hidden"] });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && visible()) void request();
  });
}
