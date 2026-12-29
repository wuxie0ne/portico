import { agentStore } from "./agents-store.ts";
import { login } from "./auth.ts";
import { element, icon } from "./dom.ts";
import { tr } from "./i18n.ts";
import { displayHost, setHostDenied } from "./machines.ts";

type Program = "Codex" | "Pi";
interface Detection {
  codex_acp: boolean;
  pi_acp: boolean;
  codex: boolean;
  pi: boolean;
  node: boolean;
}

// Commands are fixed local instructions. Host labels, PATHs and profile
// names from the network never become clipboard or shell input.
const installs = {
  Codex: "npm install -g @agentclientprotocol/codex-acp@2.18.0",
  Pi: "npm install -g pi-acp@0.0.36",
};

function button(parent: HTMLElement, label: string) {
  const item: HTMLButtonElement = element("button", "", parent);
  item.type = "button";
  item.title = tr(label);
  item.setAttribute("aria-label", item.title);
  return item;
}

function command(parent: HTMLElement, text: string) {
  const row = element("div", "", parent);
  row.className = "agentCommand";
  const code = element("code", text, row);
  code.dir = "ltr";
  const copy = button(row, "复制命令");
  icon(copy, "copy");
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      if (!copy.isConnected) return;
      copy.replaceChildren();
      icon(copy, "check");
      copy.setAttribute("aria-label", tr("已复制"));
      window.setTimeout(() => {
        copy.replaceChildren();
        icon(copy, "copy");
        copy.setAttribute("aria-label", copy.title);
      }, 1600);
    } catch {
      if (!copy.isConnected) return;
      document.getSelection()?.selectAllChildren(code);
      copy.setAttribute("aria-label", tr("浏览器不允许写剪贴板"));
      copy.textContent = tr("请手动复制");
    }
  };
}

export function agentSetup(parent: HTMLElement) {
  const panel = element("section", "", parent);
  panel.className = "agentSetup";
  panel.hidden = true;
  const introduction = element("p", tr("在 Portico 里直接对话、查看工具调用和授权。终端里的程序仍可照常使用。"), panel);
  const choices = element("div", "", panel);
  choices.className = "agentProviders";
  const providers = new Map<Program, HTMLButtonElement>();
  let selected: Program = "Codex";
  for (const program of ["Codex", "Pi"] as const) {
    const choice = button(choices, program);
    element("strong", program, choice);
    element("span", "", choice);
    providers.set(program, choice);
    choice.onclick = () => {
      selected = program;
      render();
    };
  }
  const where = element("div", "", panel);
  where.className = "agentSetupHost";
  icon(where, "terminal");
  const hostName = element("bdi", "", where);
  element("span", tr("在此主机的终端执行"), where);
  const recheck = button(where, "重新检测");
  icon(recheck, "refresh");
  element("span", tr("重新检测"), recheck);
  const body = element("div", "", panel);
  body.className = "agentSteps";
  const status = element("small", "", panel);
  status.role = "status";
  let host, connection, request: AbortController | undefined;
  let found: Detection | undefined;
  let checking = false;
  let programs = "";
  let failed = false;

  function render() {
    const supported = host.capabilities.agent_setup;
    const enabled = (program: Program) => host.profiles.includes(program);
    const detected = (program: Program) => program === "Pi" ? found?.pi_acp && found.pi : found?.codex_acp;
    for (const [program, choice] of providers) {
      choice.setAttribute("aria-pressed", String(selected === program));
      choice.lastElementChild.textContent = tr(enabled(program) ? "已启用" : checking ? "检测中…"
        : detected(program) ? "检测到程序" : found ? "未检测到" : "设置指南");
    }
    hostName.textContent = displayHost(host.id);
    recheck.disabled = checking;
    body.setAttribute("aria-busy", String(checking && !enabled(selected)));
    body.replaceChildren();
    status.textContent = "";
    if (enabled(selected)) {
      status.textContent = tr("此主机已有同名程序。返回后选择它即可启动。");
      return;
    }
    if (checking) {
      status.textContent = tr("正在检查主机上的程序，不会启动或登录。");
      return;
    }
    const list = element("ol", "", body);
    const step = (title: string) => {
      const item = element("li", "", list);
      element("strong", tr(title), item);
      return item;
    };
    const pi = selected === "Pi";
    const adapter = pi ? found?.pi_acp : found?.codex_acp;
    if (!adapter || (pi && !found?.pi)) {
      const install = step("在主机终端安装缺少的程序");
      if (!found?.node) element("p", tr("需要 Node.js 和 npm。如果终端里已安装，可跳过对应命令。"), install);
      if (pi && !found?.pi) command(install, "npm install -g --ignore-scripts @earendil-works/pi-coding-agent");
      if (!adapter) command(install, installs[selected]);
    }
    const auth = step("确认已登录");
    if (pi) {
      element("p", tr("用运行主机服务的账户打开 pi，按需输入 /login。"), auth);
    } else {
      element("p", tr(found?.codex ? "如未登录，请运行 codex login。"
        : "已登录 Codex 可跳过。首次使用请先安装 Codex CLI，再运行 codex login。"), auth);
      if (!found?.codex) command(auth, "npm install -g @openai/codex");
    }
    if (supported) {
      const enable = step("在主机终端启用");
      command(enable, "~/.local/bin/ade-server enable-agent " + (pi ? "pi" : "codex"));
      status.textContent = tr(failed ? "未能检测程序。可按需执行以上步骤，再重新检测。"
        : "请用运行主机服务的账户执行。启用后列表自动更新，无需重启。");
    } else {
      const manual = step("更新主机配置");
      element("p", tr("此版本需手动设置。将下方条目合并到主机配置，保留原有设置。"), manual);
      element("code", "~/.config/ade-server/host.json", manual);
      command(manual, JSON.stringify({ agent_profiles: { [selected]: [pi ? "pi-acp" : "codex-acp"] } }, null, 2));
      status.textContent = tr("主机服务重启后生效。重启会结束托管对话，请先保存工作。");
    }
  }

  async function detect() {
    request?.abort();
    found = undefined;
    failed = false;
    checking = !!host.capabilities.agent_setup;
    render();
    if (!checking) return;
    const current = host;
    const controller = request = new AbortController();
    const signal = AbortSignal.any([controller.signal, current.lifetime.signal, AbortSignal.timeout(7000)]);
    try {
      const res = await fetch("/api/ade/" + encodeURIComponent(current.id) + "/agents?setup=1", { signal });
      if (controller.signal.aborted || current.lifetime.signal.aborted) return;
      if (res.status === 401) login();
      if (res.headers.get("X-ADE-Error") === "credentials") setHostDenied(current.id, true);
      if (!res.ok) throw Error();
      const { setup } = await res.json();
      if (controller.signal.aborted || current.lifetime.signal.aborted) return;
      if (!setup || !["codex_acp", "pi_acp", "pi", "codex", "node"].every(k => typeof setup[k] === "boolean"))
        throw Error();
      found = setup;
    } catch {
      if (controller.signal.aborted || current.lifetime.signal.aborted) return;
      failed = true;
    } finally {
      if (!controller.signal.aborted && !current.lifetime.signal.aborted && host === current && connection === host.connection) {
        checking = false;
        render();
      }
    }
  }
  recheck.onclick = () => {
    if (host !== agentStore.hosts.get(host.id) || host.connection !== connection) return;
    agentStore.refresh(host);
    void detect();
  };

  function hide() {
    request?.abort();
    host = undefined;
    panel.hidden = true;
  }

  return {
    show(current) {
      const next = JSON.stringify([current.profiles, current.capabilities.agent_setup]);
      if (host === current && connection === current.connection && !panel.hidden && programs === next) return;
      programs = next;
      host = current;
      connection = current.connection;
      selected = current.profiles.includes("Codex") ? "Pi" : "Codex";
      panel.hidden = false;
      introduction.hidden = !!current.profiles.length;
      void detect();
    },
    hide,
    focus() { providers.get(selected).focus({ preventScroll: true }); },
  };
}
