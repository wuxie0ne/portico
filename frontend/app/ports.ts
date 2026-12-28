import { requestPorts, type Change, type Forward, type Snapshot } from "../transport/ports.ts";
import { login } from "./auth.ts";
import { icon, localKey } from "./dom.ts";
import { gatewayMessage, tr } from "./i18n.ts";
import { activeHosts, displayHost } from "./machines.ts";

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

export function initPorts() {
  const panel = document.getElementById("ports");
  const body = document.getElementById("portsBody");
  const add = document.querySelector<HTMLButtonElement>("#portAdd");
  const refresh = document.querySelector<HTMLButtonElement>("#portRefresh");
  const hints = node(body, "div", "", "portHints");
  const list = node(body, "div", "", "portList");
  const notice = node(body, "p");
  notice.id = "portNotice";
  notice.setAttribute("role", "status");
  const addresses = node(body, "datalist");
  addresses.id = "portAddresses";
  const rows = new Map<string, ReturnType<typeof createRow>>();
  let snapshot: Snapshot;
  let pending: AbortController;
  let poll: number;
  let editing = false;
  let writing = false;
  let opened = false;
  let readFailed = false;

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
    readFailed = false;
    notice.textContent = text;
    notice.classList.toggle("error", error);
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
  function edit(row: HTMLElement, current?: Forward) {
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
    const address = input("监听 IP", "address", current?.address ?? "127.0.0.1");
    address.setAttribute("list", addresses.id);
    address.spellcheck = false;
    const port = input("网关端口", "port", String(current?.port ?? ""));
    const host = node(node(form, "label", tr("目标主机")), "select");
    host.name = "host";
    host.required = true;
    host.add(new Option(tr("选择主机"), ""));
    for (const h of activeHosts()) {
      if (h.runtime === "ade") host.add(new Option(hostName(h.id), h.id));
    }
    host.value = current?.host ?? "";
    const targetPort = input("目标端口", "targetPort", String(current?.targetPort ?? ""));
    const actions = node(form, "div", "", "portActions");
    const save = button(actions, "save", "保存");
    save.type = "submit";
    save.className = "primary";
    const dismiss = () => cancel(current?.id ?? "", "edit");
    button(actions, "cancel", "取消").onclick = dismiss;
    const warn = node(form, "p", "", "portWarning");
    address.oninput = () => { warn.textContent = warning(address.value.trim()); };
    warn.textContent = warning(address.value);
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
    if (!ids.size) node(list, "p", tr("暂无端口转发"), "portEmpty");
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

  function createRow(item: Forward) {
    const row = node(list, "div", "", "portRow");
    row.dataset.id = item.id;
    const route = node(row, "div", "", "portRoute");
    const from = node(route, "code");
    node(route, "span", "→");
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
    modify.onclick = () => { if (!writing) edit(row, item); };
    remove.onclick = () => {
      if (writing) return;
      begin();
      actions.replaceChildren();
      const confirm = button(actions, "confirm", "确认删除");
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
      const source = ip + ":" + item.port;
      const target = hostName(item.host) + ":" + item.targetPort;
      from.textContent = source;
      to.textContent = target;
      hint.textContent = warning(item.address);
      showStatus();
      toggle.setAttribute("aria-checked", String(item.enabled));
      toggle.setAttribute("aria-label", source + " → " + target);
      modify.disabled = remove.disabled = item.enabled;
    }
    return { row, showStatus, update };
  }

  async function request(change?: Change, force = false) {
    if (!visible() || writing || (!change && editing)) return;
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
      delay = window.setTimeout(() => view.showStatus("pending"), 200);
    } else if (change) setNotice(tr("保存中…"));
    let reload = false;
    try {
      const res = await requestPorts(signal, previous, change);
      if (signal.aborted) return;
      if (res.kind === "login") return login();
      if (res.kind === "error") {
        const message = gatewayMessage(res.code);
        if (change && res.status === 409) {
          editing = false;
          reload = true;
          setNotice(tr("转发配置已变化，请核对最新记录。"), true);
        } else if (message) setNotice(message, true);
        else throw Error();
        return;
      }
      const data = res.snapshot;
      const focus = document.activeElement as HTMLElement;
      const focusedRow = focus.closest<HTMLElement>(".portRow");
      snapshot = data;
      editing = writing = false;
      if (change || force || !previous || JSON.stringify(data) !== JSON.stringify(previous)) {
        render();
        if (change && !switching && (focus === document.body || focus === source)) {
          const id = change.id ?? data.forwards.find(f => !previous.forwards.some(p => p.id === f.id))?.id;
          focusRow(id ?? "");
        } else if (focusedRow && !focus.isConnected) focusRow(focusedRow.dataset.id, focus.dataset.action);
      }
      if (change || force || !previous || readFailed) setNotice("");
    } catch {
      if (signal.aborted) return;
      setNotice(tr(change ? "转发结果未确认，请刷新并核对记录。" : "未能读取转发列表，请刷新。"), true);
      if (change) {
        editing = false;
        reload = true;
      } else readFailed = true;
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
  refresh.onclick = () => request(undefined, true);
  function activate() {
    if (opened === visible()) return;
    opened = visible();
    pending?.abort();
    window.clearTimeout(poll);
    rows.clear();
    snapshot = undefined;
    editing = writing = false;
    list.replaceChildren();
    hints.replaceChildren();
    addresses.replaceChildren();
    controls();
    if (!visible()) return;
    node(hints, "p", tr("网关通过 TCP 转发到目标主机的 127.0.0.1。新记录默认关闭，启用后网关重启会恢复监听。"));
    node(hints, "p", tr("只转发可信服务。转发端口无需登录 Portico，同一主机名的不同端口可能共享浏览器 Cookie。"));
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
