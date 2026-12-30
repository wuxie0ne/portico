import { displayPath } from "../files/paths.ts";
import { openSite, referencedSources, siteRoots, type SiteScripts } from "../transport/site.ts";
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
  const hint = add(bar, "div");
  hint.className = "siteHint";
  hint.hidden = true;
  icon(hint, "lock");
  const blocked = add(hint, "span");
  const choose = button(hint, "sources", "选择来源…");
  const scripts = button(bar, "scripts", "启用脚本…");
  const reload = button(bar, "reload", "");
  reload.title = tr("重新打开入口页");
  icon(reload, "refresh");

  const notice = add(panel, "div");
  notice.className = "siteTrust";
  notice.hidden = true;
  const scope = add(notice, "bdi");
  scope.dir = "ltr";
  add(notice, "p", tr("脚本可以读取预览目录内的站点资源。仅在信任此目录及其子目录中的内容时启用。"));
  const external = add(notice, "fieldset");
  add(external, "legend", tr("仅本次预览，允许浏览器从勾选的来源加载脚本。外部脚本具有相同的读取权限。"));
  const choices = add(external, "div");
  const cancel = button(notice, "cancel", "取消");
  const trust = button(notice, "trust", "信任并启用");
  trust.className = "primary";
  const status = add(panel, "div");
  status.setAttribute("role", "status");
  let active: AbortController;
  let interactive: SiteScripts = false;
  let sources: string[] = [];
  let opener: HTMLButtonElement;

  function dismiss() {
    notice.hidden = true;
    updateHint();
    opener.focus();
  }
  function updateHint() {
    const missing = sources.filter(src => !interactive || !interactive.sources.includes(src));
    hint.hidden = !missing.length || !notice.hidden;
    if (hint.hidden) return;
    choose.hidden = !interactive;
    blocked.textContent = tr("已阻止外部脚本") + " · " + missing.map(src => new URL(src).host).join(", ");
    blocked.title = blocked.textContent;
  }
  function scriptMode(run: SiteScripts) {
    interactive = run;
    if (!run) sources = [];
    // Wait for the static document and its source choices. Keep keyboard
    // focus on the button while returning from an interactive preview.
    scripts.ariaDisabled = String(!run);
    scripts.textContent = tr(run ? "停用脚本" : "启用脚本…");
    scripts.setAttribute("aria-pressed", String(!!run));
    scripts.title = run ? [tr("停用脚本"), ...run.sources].join("\n") : tr("加载中…");
    updateHint();
  }
  async function load(run: SiteScripts) {
    active?.abort();
    if (signal.aborted) return;
    const view = active = new AbortController();
    const directory = root.value;
    notice.hidden = true;
    scriptMode(run);
    root.title = directory;
    status.hidden = false;
    status.textContent = tr("加载中…");
    try {
      const result = await openSite(host, directory, path, run, view.signal);
      if (view.signal.aborted) return;
      if ("error" in result) {
        scriptMode(false);
        scripts.title = tr("重新打开入口页");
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
      if (!run) {
        // Only the inert, same-origin frame is readable. Recheck each
        // relative navigation without making another file request.
        frame.addEventListener("load", () => {
          if (view.signal.aborted) return;
          notice.hidden = true;
          choices.replaceChildren();
          const doc = frame.contentDocument;
          const allowed = result.scriptsAllowed && directory !== "~" && directory !== "/";
          scripts.ariaDisabled = String(!doc || !allowed);
          scripts.title = !doc ? tr("重新打开入口页") :
            tr(allowed ? "启用脚本" : "请在独立的子目录中启用脚本");
          sources = [];
          if (doc && allowed) {
            const tags = Document.prototype.querySelectorAll.call(doc, "script") as NodeListOf<HTMLScriptElement>;
            sources = referencedSources(tags, result.sources);
          }
          updateHint();
        }, { signal: view.signal });
      }
      frame.src = result.url;
      view.signal.addEventListener("abort", () => frame.remove(), { once: true });
      status.hidden = true;
      panel.append(frame);
    } catch {
      if (view.signal.aborted) return;
      view.abort();
      scriptMode(false);
      scripts.title = tr("重新打开入口页");
      status.textContent = tr("读取失败，请重试");
    }
  }

  root.onchange = () => load(false);
  reload.onclick = () => load(interactive);
  function offer(button: HTMLButtonElement) {
    opener = button;
    scope.textContent = displayHost(host) + " · " + displayPath(root.value);
    choices.replaceChildren();
    for (const src of sources) {
      const label = add(choices, "label");
      const box = add(label, "input");
      box.type = "checkbox";
      box.value = src;
      box.checked = !!interactive && interactive.sources.includes(src);
      add(label, "bdi", src.slice("https://".length));
    }
    external.hidden = !sources.length;
    notice.hidden = false;
    updateHint();
    updateTrust();
    (choices.querySelector<HTMLInputElement>("input:not(:checked)") || cancel).focus();
  }
  function updateTrust() {
    trust.textContent = tr(!external.hidden && !choices.querySelector(":checked") ? "仅启用本地脚本" : "信任并启用");
  }
  choices.onchange = updateTrust;
  scripts.onclick = () => {
    if (scripts.ariaDisabled === "true") return;
    if (interactive) return load(false);
    offer(scripts);
  };
  choose.onclick = () => offer(choose);
  cancel.onclick = dismiss;
  notice.onkeydown = event => {
    if (event.key === "Escape" && localKey(event)) {
      event.preventDefault();
      dismiss();
    }
  };
  trust.onclick = () => {
    if (notice.hidden || scripts.ariaDisabled === "true") return;
    const selected = Array.from(choices.querySelectorAll<HTMLInputElement>("input:checked"), box => box.value);
    scripts.focus();
    void load({ sources: selected });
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
