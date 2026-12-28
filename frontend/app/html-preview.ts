import { openSite, siteRoots } from "../transport/site.ts";
import { login } from "./auth.ts";
import { icon, localKey } from "./dom.ts";
import { gatewayMessage, tr } from "./i18n.ts";
import { displayHost } from "./machines.ts";

function add<T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  parent.append(el);
  return el;
}

function button(parent: HTMLElement, action: string, label: string) {
  const el = add(parent, "button", tr(label));
  el.type = "button";
  el.dataset.action = action;
  return el;
}

export function mountHTML(area: HTMLElement, { host, path }: { host: string; path: string; size?: number }, signal: AbortSignal) {
  if (signal.aborted) return;
  const panel = add(area, "section");
  panel.className = "htmlPreview";
  const bar = add(panel, "div");
  bar.className = "siteToolbar";
  const label = add(bar, "label");
  label.title = tr("预览根目录");
  icon(label, "folder");
  const root = add(label, "select");
  root.name = "root";
  root.setAttribute("aria-label", label.title);
  for (const value of siteRoots(path)) root.add(new Option(value, value));
  const scripts = button(bar, "scripts", "脚本");
  const reload = button(bar, "reload", "");
  reload.title = tr("重新打开入口页");
  icon(reload, "refresh");

  const notice = add(panel, "div");
  notice.className = "siteTrust";
  notice.hidden = true;
  const scope = add(notice, "bdi");
  scope.dir = "ltr";
  add(notice, "p", tr("脚本可以读取预览目录内的站点资源。仅在信任此目录及其子目录中的内容时启用。"));
  const cancel = button(notice, "cancel", "取消");
  const trust = button(notice, "trust", "信任并启用");
  trust.className = "primary";
  const status = add(panel, "div");
  status.setAttribute("role", "status");
  let active: AbortController;
  let interactive = false;

  function dismiss() {
    notice.hidden = true;
    scripts.focus();
  }
  function scriptMode(run: boolean) {
    interactive = run;
    scripts.disabled = root.value === "~" || root.value === "/";
    scripts.setAttribute("aria-pressed", String(run));
    scripts.title = scripts.disabled ? tr("请在独立的子目录中启用脚本") : tr(run ? "停用脚本" : "启用脚本");
  }
  async function load(run: boolean) {
    active?.abort();
    if (signal.aborted) return;
    const view = active = new AbortController();
    const directory = root.value;
    scriptMode(run);
    notice.hidden = true;
    root.title = directory;
    status.hidden = false;
    status.textContent = tr("加载中…");
    try {
      const result = await openSite(host, directory, path, run, view.signal);
      if (view.signal.aborted) return;
      if ("error" in result) {
        scriptMode(false);
        if (result.status === 401) return login();
        status.textContent = gatewayMessage(result.error) || tr("读取失败，请重试");
        return;
      }
      // Never change sandbox flags on a live document. A script-enabled
      // preview must have an opaque origin for its entire lifetime.
      const frame = document.createElement("iframe");
      frame.sandbox.add(run ? "allow-scripts" : "allow-same-origin");
      frame.referrerPolicy = "no-referrer";
      frame.title = path;
      frame.src = result.url;
      view.signal.addEventListener("abort", () => frame.remove(), { once: true });
      status.hidden = true;
      panel.append(frame);
    } catch {
      if (view.signal.aborted) return;
      view.abort();
      scriptMode(false);
      status.textContent = tr("读取失败，请重试");
    }
  }

  root.onchange = () => load(false);
  reload.onclick = () => load(interactive);
  scripts.onclick = () => {
    if (interactive) return load(false);
    scope.textContent = displayHost(host) + " · " + root.value;
    notice.hidden = false;
    cancel.focus();
  };
  cancel.onclick = dismiss;
  notice.onkeydown = event => {
    if (event.key === "Escape" && localKey(event)) {
      event.preventDefault();
      dismiss();
    }
  };
  trust.onclick = () => {
    dismiss();
    void load(true);
  };
  window.addEventListener("pagehide", () => active?.abort(), { signal });
  window.addEventListener("pageshow", event => {
    if (event.persisted) void load(false);
  }, { signal });
  signal.addEventListener("abort", () => {
    active?.abort();
    panel.remove();
  }, { once: true });
  void load(false);
}
