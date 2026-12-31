import { displayPath, parentPath, pathHint } from "../files/paths.ts";
import { actions as actionTitles, ids, type Action } from "../keyboard/bindings.ts";
import { guardRepeatedKeys } from "../keyboard/repeats.ts";
import { messages } from "../i18n/messages.ts";
import { matchesSearch, searchable, searchTerms } from "../workspace/session-search.ts";
import { isAgent, isResource, isTerminal, paneKey, samePane } from "../workspace/target.ts";
import { agents } from "./agents.ts";
import { arrangeView, detachPane, paneSource } from "./arrange.ts";
import { form } from "./auth.ts";
import { inspectPaneChanges } from "./changes.ts";
import { setCompactLabel } from "./compact-label.ts";
import { $, element, icon, localKey } from "./dom.ts";
import { canTypeInTerminal } from "./draft-target.ts";
import { editorCommands, openFileEntries } from "./files.ts";
import { canSearchPrompts, promptSearch } from "./history.ts";
import { isImmersive, toggleImmersive } from "./immersion.ts";
import { fileFinder } from "./file-finder.ts";
import { countLabel, tr } from "./i18n.ts";
import { activeHosts, displayHost, fleet, hostBadge, hostSection, machine } from "./machines.ts";
import { waitingPanes, workInfo } from "./overview.ts";
import { paneHistory } from "./pane-history.ts";
import { pickPaths } from "./paths.ts";
import { programIcon } from "./program-icon.ts";
import { openReadings } from "./reading.ts";
import { paneLabel, previousTarget, recent, refresh, routeName } from "./session-list.ts";
import { createHere, createSession, lastClosedView, terminalPrograms, undoNotice } from "./sessions.ts";
import { cycleTab, locatePane, openPaneLabels, selectedTab, terminalTabs, workspaceOf } from "./tabs.ts";
import { taskForm } from "./task-form.ts";
import { taskReferences } from "./task-references.ts";
import { ade } from "./tasks.ts";
import { terminalHint, terminalHost } from "./terminal-identity.ts";
import { captureTerminal, showTerminalDetails } from "./terminal-tools.ts";
import { hint, initShortcuts, mac as appleClipboard, shortcut } from "./shortcuts.ts";
import { nextWaitingPane } from "./triage.ts";
import { directoryCommands, openResources } from "./views.ts";
import {
  active,
  currentTarget,
  focusPaneDirection,
  focusPaneIndex,
  openPane,
  page,
  panels,
  small,
  visitPane,
} from "./workspace.ts";
import { openPresetDialog } from "./workspaces.ts";

let updateQuick;
let showQuick;

export function initCommands() {
  // The switcher and palette share one keyboard surface and never send keys to a PTY.
  (() => {
    const dialog = $("#quick"),
      input = $("#quickQuery"),
      results = $("#quickResults"),
      modes = $("#quickModes"),
      trigger = $("#quickOpen"),
      openInPane = $("#quickOpenInPane");
    const modKey = appleClipboard ? "⌘" : "Ctrl+";
    const shortcutGroups = [
      [
        "终端",
        [
          ["插入换行", "Shift+Enter", "Ctrl+Enter"],
          [
            "复制选区",
            ...(appleClipboard ? ["⌘C"] : ["Ctrl+Insert", "Ctrl+Shift+C"]),
          ],
          ["粘贴文字", appleClipboard ? "⌘V" : "Ctrl+Shift+V"],
          ["粘贴图片", appleClipboard ? "⌘V" : "Shift+Insert"],
        ],
      ],
      [
        "标签栏获得焦点时",
        [
          ["切换标签页", "←", "→"],
          ["跳到首个或末个标签页", "Home", "End"],
          ["移动标签页", "Shift+←", "Shift+→"],
          ["只移动焦点", modKey + "←", modKey + "→"],
          ["选择标签页中的窗格", "↓"],
          ["打开标签页菜单", "Shift+F10"],
          ["标签页改名", "F2"],
          ["关闭标签页", "Delete"],
          ["激活标签页", "Enter"],
        ],
      ],
      [
        "快速切换与命令面板",
        [
          ["选择结果", "↑", "↓"],
          ["查看会话或执行命令", "Enter"],
          ["在窗格中打开文件", "Shift+Enter"],
          ["命令面板", ">"],
          ["待处理", "!"],
          ["程序", "@"],
          ["查找仓库文件", "#"],
          ["命令历史", "%"],
        ],
      ],
      [
        "搜索终端",
        [
          ["下一个匹配", "Enter", "F3"],
          ["上一个匹配", "Shift+Enter", "Shift+F3"],
          ["关闭搜索", "Esc"],
        ],
      ],
      [
        "消息草稿",
        [
          ["草稿换行", "Enter"],
          ["发送并回车", modKey + "Enter"],
          ["关闭并保留草稿", "Esc"],
        ],
      ],
      [
        "文件与路径",
        [
          ["保存文件", modKey + "S"],
          ["在路径列表中移动", "↑", "↓"],
          ["插入所选路径", modKey + "Enter"],
          ["预览", appleClipboard ? "⌃⌘P" : "Alt+P"],
        ],
      ],
    ];

    function renderShortcuts() {
      const groups = $("#shortcutGroups");
      groups.replaceChildren();
      for (const [title, entries] of shortcutGroups) {
        const group = element("div", "", groups);
        element("h3", tr(title), group);
        if (title === "标签栏获得焦点时")
          element("p", tr("在命令面板中选择「聚焦标签栏」。"), group);
        const list = element("dl", "", group);
        for (const [action, ...keys] of entries) {
          element("dt", tr(action), list);
          const value = element("dd", "", list);
          for (const key of keys) if (key) element("kbd", key, value);
        }
      }
    }
    let opener: Element | null = null;
    let composing: string | null = null;
    let editStartsAtPrefix = false;
    const paneNavigation = new Set<Action>([
      "back", "prevTab", "nextTab", "left", "right", "up", "down",
      "pane1", "pane2", "pane3", "pane4",
    ]);
    let rows = [],
      selection = 0,
      literalPrefix = "",
      editorsOnly = false;

    function editorRows(files: ReturnType<typeof openFileEntries>) {
      const folders = files.map(file => parentPath(file.path));
      return files.map((file) => {
        const folder = parentPath(file.path);
        const hint = tr(file.saving ? "保存中…" : file.unsaved ? "未保存" : editorsOnly ? "" : "已打开");
        return {
          editor: file.identity, currentEditor: editorsOnly && file.current,
          title: file.title, glyph: "document", hint,
          state: file.unsaved ? "unsaved" : "",
          detail: file.origin + " · " + displayPath(editorsOnly ? pathHint(folder, folders) : folder),
          pathDetail: displayPath(file.path),
          text: [file.host, file.origin, file.title, file.path, hint, "已打开的文件 open files",
            file.unsaved ? "未保存 unsaved" : ""],
          run: file.resume,
        };
      });
    }

    function sessions() {
      const all = [];
      const opened = openPaneLabels();
      for (const host of activeHosts()) {
        const section = hostSection(host.id);
        for (const el of section?.querySelectorAll<HTMLElement>(".paneRow") || []) {
          const btn = el.querySelector<HTMLButtonElement>("[data-session]");
          const t = {
            host: host.id,
            session_id: btn.dataset.session,
            block_id: el.dataset.block,
            label: btn.dataset.label,
          };
          const info = workInfo(t);
          const programs = terminalPrograms(info);
          const local = terminalHint(t, true);
          const title = [paneLabel(t, info), local].filter(Boolean).join(" · ");
          const tab = opened.get(paneKey(t));
          const context = [
            terminalHost(t, displayHost(host.id)),
            ade.find(t)?.title,
            workspaceOf(t).name,
            tab !== title && tab !== t.label && tab,
            !local && info?.cwd,
          ].filter(Boolean);
          const detail = [...context, !title.split(" · ").includes(info?.program) && info?.program]
            .filter(Boolean)
            .join("  /  ");
          const programDetail = [
            programs
              .filter((name) => !title.split(" · ").includes(name))
              .join(" · "),
            ...context,
          ]
            .filter(Boolean)
            .join("  /  ");
          const index = recent.findIndex((other) => samePane(other, t));
          const isCurrent = samePane(t, currentTarget());
          const rank = isCurrent
            ? 100
            : info?.state === "blocked"
              ? -2
              : info?.state === "error"
                ? -1
                : index === -1
                  ? 9
                  : index;
          all.push({
            target: t,
            title,
            detail,
            programDetail,
            programGlyph: programIcon(info?.program),
            programs,
            state: info?.state,
            hint: info?.status,
            pathDetail: local && info?.cwd,
            text: [title, t.label, detail, host.id, info?.cwd, info?.work, ...programs, btn.dataset.detail],
            recentIndex: isCurrent ? -1 : index,
            rank,
            run: () => openPane(t),
          });
        }
      }
      for (const t of agents.targets()) {
        const info = workInfo(t);
        if (!info || info.state === "done") continue;
        const title = [paneLabel(t, info), info.hostHint].filter(Boolean).join(" · ");
        const detail = [!info.hostHint && displayHost(t.host), info.program, info.cwd].filter(Boolean).join("  /  ");
        const index = recent.findIndex((other) => samePane(other, t));
        const here = samePane(t, currentTarget());
        all.push({
          target: t, title, detail, programDetail: detail,
          programs: [info.program], state: info.state, hint: info.status,
          text: [title, detail, t.host, "ACP", ade.find(t)?.title, workspaceOf(t).name, opened.get(paneKey(t))],
          recentIndex: here ? -1 : index,
          rank: here ? 100 : info.state === "blocked" ? -2 : index === -1 ? 9 : index,
          run: () => openPane(t),
        });
      }
      for (const { target, detail, text } of openResources()) {
        const title = target.label;
        all.push({
          target, title, detail, programs: [], text,
          recentIndex: -1, rank: samePane(target, currentTarget()) ? 100 : 10,
          run: () => {
            if (locatePane(target)) openPane(target);
          },
        });
      }
      return all.sort((a, b) => a.rank - b.rank);
    }
    function previous(rows = sessions()) {
      if (previousTarget && !samePane(previousTarget, currentTarget())) {
        const row = rows.find((r) => samePane(r.target, previousTarget));
        if (row) return row;
      }
      return rows
        .filter((r) => r.recentIndex >= 0)
        .sort((a, b) => a.recentIndex - b.recentIndex)[0];
    }
    function visitPrevious(row) {
      // A peer may have closed a resource while the palette was open.
      if (!row || (isResource(row.target) && !locatePane(row.target))) return;
      visitPane(row.target);
    }
    // Bindings and palette rows use the same actions and availability rules.
    // A direct shortcut must not enumerate every session on every key press.
    function workspaceCommands(request?: Action) {
      const pane = active, target = pane?.target;
      const inside = page === "panes" && !!$("#panes").offsetWidth;
      const desktop = inside && !small.matches;
      const split = desktop && panels.size > 1;
      const tabs = desktop && terminalTabs.length > 1;
      const writable = inside && canTypeInTerminal(pane);
      const last = !request || request === "back" ? previous() : null;
      const waiting = (!request || request === "next" || request === "previous") && waitingPanes().length;
      const click = (selector: string) => () => $(selector).click();
      const focus = (direction: string) => () => focusPaneDirection(direction);
      const zoomed = $("#panes").classList.contains("zoomed");
      const agentFind = (!request || request === "find") && inside &&
        pane?.root.querySelector(".agentFind:not([hidden])");
      const entry = (glyph: string, run: false | (() => void), title?: string, detail = "", aliases = "") =>
        ({ glyph, run, title, detail, aliases });
      return {
        switcher: entry("search", () => showQuick()),
        palette: entry("command", () => showQuick(">")),
        back: entry("previous", !!last && (() => visitPrevious(last)), undefined, last?.title, "上一个会话 Previous session"),
        next: entry("next", !!waiting && (() => nextWaitingPane(1))),
        previous: entry("previous", !!waiting && (() => nextWaitingPane(-1))),
        inbox: entry("inbox", () => ade.open("inbox")),
        prevTab: entry("back", tabs && (() => cycleTab(-1))),
        nextTab: entry("right", tabs && (() => cycleTab(1))),
        left: entry("back", split && focus("left")),
        right: entry("right", split && focus("right")),
        up: entry("up", split && focus("up")),
        down: entry("down", split && focus("down")),
        pane1: entry("split", split && (() => focusPaneIndex(0))),
        pane2: entry("split", split && (() => focusPaneIndex(1))),
        pane3: entry("split", split && panels.size >= 3 && (() => focusPaneIndex(2))),
        pane4: entry("split", split && panels.size >= 4 && (() => focusPaneIndex(3))),
        newTab: entry("plus", desktop && click("#addTab")),
        splitX: entry("split", desktop && panels.size < 4 && click("#splitX")),
        splitY: entry("rows", desktop && panels.size < 4 && click("#splitY")),
        zoom: entry("zoom", split && click("#zoom"), zoomed ? "还原窗格" : "最大化窗格"),
        composer: entry("pencil", writable && (() => pane.draft.toggle()), "打开输入框"),
        paths: entry("folder", writable && (() => pickPaths(pane)), undefined, writable ? workInfo(target)?.cwd : ""),
        find: agentFind ? entry("search", () => agentFind.click(), "在对话中查找") :
          entry("search", inside && !!pane?.term && (() => pane.root.querySelector('[data-part="historyOpen"]').click())),
        files: entry("folder", click("#filesButton")),
        fileFinder: entry("search", fileFinder.available() && (() => showQuick("#")), undefined,
          target && routeName(target), "quick open 快速打开文件"),
        git: entry("branch", desktop && !!target && !pane.missing && !!machine(target.host)?.files && (() => {
          if (active === pane && pane.target === target) inspectPaneChanges(target);
        }), "查看当前窗格的 Git 变更", target && routeName(target), "diff inspector"),
        sidebar: entry("sidebar", desktop && !isImmersive() && click("#sidebar")),
        immersion: entry("focusMode", desktop && toggleImmersive, isImmersive() ? "退出沉浸模式" : "进入沉浸模式"),
        settings: entry("settings", click("#machineOpen")),
      } satisfies Record<Action, ReturnType<typeof entry>>;
    }
    function commands(terms: string[], editorCount: number) {
      // A session name or path in the detail should not bury a command title.
      function rank(key: string, aliases: string) {
        if (!terms[0]) return 0;
        const names = [searchable(key), searchable(messages[key]), ...searchable(aliases).split(/\s+/)];
        if (names.includes(terms.join(" "))) return 0;
        const words = names.flatMap(name => name.split(/\s+/));
        return terms.reduce((score, term) => {
          if (names.some(name => name.startsWith(term))) return score + 1;
          if (words.some(word => word.startsWith(term))) return score + 2;
          if (names.some(name => name.includes(term))) return score + 3;
          return score + 4;
        }, 0);
      }

      const keyHint = hint("switcher");
      const pane = active, target = pane.target;
      const connected = target && pane.socket?.readyState === 1 && pane.term;
      const writable = connected && !pane.term.options.disableStdin;
      const inside = page === "panes" && !!$("#panes").offsetWidth;
      const canSplit = !small.matches && panels.size < 4;
      const cwd = target && workInfo(target)?.cwd;
      const items = [];
      function add(key, glyph, run, detail = "", hint = "", aliases = "", owner = target, action?: Action) {
        if (!run) return;
        items.push({
          command: key,
          action,
          owner,
          generation: pane.generation,
          title: tr(key),
          glyph,
          run,
          detail,
          hint,
          text: [key, messages[key], detail, aliases],
          rank: rank(key, aliases),
        });
      }
      const bindings = workspaceCommands();
      for (const id of ids) {
        if (id === "palette") continue;
        const { title, glyph, run, detail, aliases } = bindings[id];
        const shortcutHint = hint(id) || (id === "fileFinder" && keyHint ? keyHint + " #" : "");
        add(title || actionTitles[id], glyph, run, detail, shortcutHint, aliases, target, id);
      }
      if (!small.matches && page === "panes") {
        if (editorCount) add("切换已打开的文件", "document", () => showQuick("", "editors"),
          countLabel(editorCount, " 个文件"), "", "editor tabs 未保存 unsaved");
        for (const [label, glyph, run, detail] of editorCommands()) add(label, glyph, run, detail);
        if (canSearchPrompts())
          add("搜索命令历史", "search", () => showQuick("%"), routeName(target), keyHint && keyHint + " %");
      }
      if (!small.matches)
        for (const { label, glyph, run, detail } of paneHistory.actions())
          add(label, glyph, run, detail);
      add("任务", "tasks", () => ade.open());
      add("新建任务", "plus", () => taskForm.open());
      if (activeHosts().length)
        add("新建 Agent", "chip", () => agents.create(), "", "", "ACP");
      if (ade.find(target))
        add("任务详情", "tasks", () => ade.forPane(target), ade.find(target).title);
      const reference = inside && taskReferences.command(pane);
      if (reference)
        add(reference.label, "paperclip", reference.run, reference.detail, "", "资料 reference");
      const reopen = lastClosedView();
      add(
        "重新打开关闭的视图",
        "previous",
        reopen && (() => reopen.restore()),
        reopen && paneLabel(reopen.target, workInfo(reopen.target)),
      );
      // Tab belongs to the foreground program while the terminal has focus.
      if (inside && !small.matches)
        add("聚焦标签栏", "keyboard", () => selectedTab.button.focus());
      if (target) {
        const here = [displayHost(target.host), cwd]
          .filter(Boolean)
          .join("  /  ");
        add("在当前目录新建终端", "folderTerm", () => createHere(target), here);
        if (inside)
          for (const [label, glyph, run] of directoryCommands(pane))
            add(label, glyph, run, here);
        if (canSplit) {
          add(
            "在当前目录左右分屏",
            "split",
            () => createHere(target, "horizontal"),
            here,
          );
          add(
            "在当前目录上下分屏",
            "rows",
            () => createHere(target, "vertical"),
            here,
          );
        }
        if (inside) {
          add(
            "终端详情",
            "info",
            connected && (() => showTerminalDetails(pane)),
            tr("终端尺寸") + " · " + tr("终端输出"),
            "",
            "历史 导出 尺寸 size history export",
          );
          add(
            "复制当前屏幕",
            "copy",
            connected && (() => captureTerminal(pane, "screen")),
          );
          add(
            "复制历史输出",
            "copy",
            connected && (() => captureTerminal(pane, "copy")),
          );
          add(
            "导出终端历史",
            "download",
            connected && (() => showTerminalDetails(pane, true)),
            "TXT",
          );
          if (connected?.canJumpToPrompt) {
            for (const [title, glyph, step] of [
              ["上一个提示符", "up", -1],
              ["下一个提示符", "down", 1],
            ])
              add(
                title,
                glyph,
                () => {
                  if (
                    pane === active &&
                    pane.term === connected &&
                    connected.canJumpToPrompt
                  )
                    connected.scrollPrompts(step);
                },
                tr("搜索框为空时，按 ↑ 或 ↓ 跳转"),
              );
          }
          add("适应窗口", "fit", writable && (() => pane.setSizeControl("fit")));
          if (!small.matches && (panels.size > 1 || terminalTabs.length > 1)) {
            add("移动窗格…", "split", () => arrangeView(paneSource(pane)));
            if (panels.size > 1) {
              add("移至新标签页", "external", () => detachPane(pane));
            }
          }
          add(
            "重新连接",
            "refresh",
            isTerminal(target) && (() => pane.target === target && pane.open(target)),
            paneLabel(target, workInfo(target)),
          );
        }
      }
      for (const h of activeHosts())
        add("新建会话", "plus", () => createSession(h.id), displayHost(h.id), "", "", h);
      if (!small.matches)
        add("工作区布局预设", "split", () => openPresetDialog?.());
      add("活动总览", "activity", () => $("#overviewOpen").click());
      if (!$("#plannotatorOpen").hidden)
        add("打开 Plannotator", "inbox", () => $("#plannotatorOpen").click(), "", "", "批注 inbox review");
      add("批注 Markdown", "document", openReadings, "", "", "annotate markdown paste");
      add("端口转发", "network", () => $("#portsOpen").click(), tr("设置"), "", "ports TCP forward 映射");
      add("刷新会话", "refresh", () => refresh());
      add("切换明暗主题", "theme", () => {
        const select = $("#theme");
        select.value =
          document.documentElement.dataset.theme === "dark" ? "light" : "dark";
        select.dispatchEvent(new Event("change"));
      });
      if (!small.matches)
        add(
          "键盘快捷键",
          "keyboard",
          () => {
            $("#machineOpen").click();
            const help = $("#shortcutHelp");
            help.open = true;
            help.querySelector("summary").focus();
            help.scrollIntoView({ block: "start" });
          },
          tr("设置"),
          "",
          "帮助 help hotkeys",
        );
      if (fleet.adePairing)
        add("添加 ADE 主机", "remote", () => {
          $("#machineOpen").click();
          $("#pairOpen").click();
        }, tr("设置"), "", "pair tailscale 配对");
      return items.sort((a, b) => a.rank - b.rank);
    }
    let prompts;
    function mode() {
      // A sidebar search is a name. Only a prefix explicitly typed or chosen
      // here may turn it into a command or fetch files from the active host.
      if (editorsOnly || literalPrefix) return "";
      if (input.value.startsWith("%") && (prompts || canSearchPrompts())) return "%";
      if (input.value.startsWith("#") && (fileFinder.active || fileFinder.available())) return "#";
      return /^[>@!]/.test(input.value) ? input.value[0] : "";
    }
    function focusQuery() {
      input.focus();
      // Dialog autofocus can put the caret before the command prefix in WebKit.
      input.setSelectionRange(input.value.length, input.value.length);
      render();
    }
    function choose(value) {
      const prefix = mode();
      const text = input.value.slice(prefix.length).trimStart();
      input.value = !prefix && text.startsWith(value) ? text : value + text;
      literalPrefix = value ? "" : text[0] ?? "";
      focusQuery();
    }
    let lostSelection = false;
    function select(index, scroll = true) {
      const prior = results.children[selection];
      lostSelection = index === null;
      $("#quickLost").hidden = !lostSelection;
      if (!rows.length || lostSelection) {
        prior?.setAttribute("aria-selected", "false");
        selection = -1;
        openInPane.hidden = true;
        input.removeAttribute("aria-activedescendant");
        return;
      }
      selection = (index + rows.length) % rows.length;
      openInPane.hidden = !rows[selection].path;
      const option = results.children[selection];
      if (prior !== option) prior?.setAttribute("aria-selected", "false");
      if (option.getAttribute("aria-selected") !== "true")
        option.setAttribute("aria-selected", "true");
      if (input.getAttribute("aria-activedescendant") !== option.id)
        input.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView({ block: "nearest" });
    }
    function accept(inPane = false) {
      const row = rows[selection];
      if (!row || composing !== null) return;
      dialog.close();
      // Native dialog close restores the previous editor or search field.
      // A locked pane has no writable surface. Keep a safe button focused
      // until the chosen pane accepts input or the user moves elsewhere.
      if (!small.matches && (isTerminal(row.target) || paneNavigation.has(row.action)) &&
          opener instanceof HTMLElement && document.activeElement === opener) {
        const button = trigger.offsetWidth ? trigger : $("#quickBar");
        if (button.offsetWidth) button.focus({ preventScroll: true });
        else opener.blur();
      }
      row.run(inPane);
    }
    function sameCommand(a, b) {
      return a.command === b.command && a.owner === b.owner && a.generation === b.generation &&
        a.title === b.title && a.detail === b.detail;
    }
    // Rank on entry and query changes. A background frame may update or remove
    // a match, but must not move a different session under the pointer. Keep
    // the surviving nodes in order and bind them to the freshly computed rows.
    function retainSessions(before) {
      const identity = (row) => row.editor ?? paneKey(row.target);
      const live = new Map(rows.map(row => [identity(row), row]));
      const kept = new Map();
      const options = [...results.children];
      before.forEach((prior, i) => {
        const key = identity(prior);
        const row = live.get(key);
        // A pinned resource can change revision without changing its pane key.
        if (!row || (!prior.editor && !samePane(prior.target, row.target))) {
          options[i].remove();
          return;
        }
        kept.set(row, options[i]);
        live.delete(key);
      });
      rows = [...kept.keys(), ...live.values()];
      return kept;
    }
    function render(retain = false) {
      if (!dialog.open || composing !== null) return;
      const prefix = mode();
      const actions = prefix === ">";
      const apps = prefix === "@";
      const attention = prefix === "!";
      const files = prefix === "#";
      const history = prefix === "%";
      if (!history) prompts = null;
      else prompts ??= promptSearch();
      modes.querySelector('[data-mode="%"]').hidden = !history && !canSearchPrompts();
      if (!files) fileFinder.close();
      modes.querySelector('[data-mode="#"]').hidden = !files && !fileFinder.available();
      const before = rows;
      const selected = retain && before[selection];
      const query = input.value.slice(prefix.length);
      const opened = openFileEntries();
      const editors = prefix ? [] : editorRows(opened);
      // A pane already in this tab cannot fill another split. Keep explicit
      // navigation commands available even when the destination is empty.
      const occupied = !small.matches && page === "panes" && panels.size > 1 && !currentTarget()
        ? new Set([...panels].filter(p => p.target).map(p => paneKey(p.target))) : null;
      modes.hidden = editorsOnly;
      dialog.classList.toggle("editorList", editorsOnly);
      modes.querySelector('[data-mode=""]').textContent = tr(opened.length ? "全部" : "会话");
      dialog.ariaLabel = input.ariaLabel = tr(editorsOnly ? "切换已打开的文件" : "快速切换");
      $("#quickEmpty span").hidden = editorsOnly;
      input.placeholder = tr({
        "%": "搜索提示符行，回车定位",
        "#": "输入文件名或路径，可加 :行号",
        ">": "搜索命令…",
        "@": "搜索前台程序或应用…",
        "!": "筛选待处理或错误会话…",
        "": editorsOnly ? "筛选已打开的文件…" : editors.length
          ? "搜索会话、主机或已打开的文件…" : "搜索会话、机器、标题或路径…",
      }[prefix]);
      $("#quickPrompt").textContent =
        prefix && input.value === prefix ? input.placeholder : "";
      for (const el of modes.querySelectorAll("button"))
        el.setAttribute("aria-pressed", String(el.dataset.mode === prefix));
      const matches = files ? fileFinder.search(query) : null;
      const terms = files ? [] : searchTerms(query);
      rows = matches?.rows ?? (history ? prompts() : actions ? commands(terms, opened.length)
        : editorsOnly ? editors : sessions().concat(editors)).filter((row) => {
        if (occupied && row.target && occupied.has(paneKey(row.target))) return false;
        if (apps && !row.programs.length) return false;
        if (attention && !["blocked", "error"].includes(row.state)) return false;
        return matchesSearch(terms, apps ? row.programs : row.text);
      });
      if (!editorsOnly && !input.value) {
        const last = previous(rows);
        if (last) {
          rows.splice(rows.indexOf(last), 1);
          // Promote the result without replacing its normal open action.
          // Only the Previous pane command should force navigation.
          rows.unshift({ ...last, hint: tr("上一个窗格") });
        }
      }
      $("#quickEmpty").hidden = !!rows.length || !!matches?.waiting;
      modes.querySelector("small").textContent = matches?.count > rows.length
        ? rows.length + " / " + matches.count : countLabel(rows.length, " 条结果");
      $("#quickVerb").textContent = tr(files ? "预览" : actions ? "执行" : "查看");
      // File and prompt rows are snapshots. Commands refresh their callbacks
      // in rows even when the presentation and recipient have not changed.
      const sessionsMode = !files && !history && !actions;
      if (retain && !sessionsMode && rows.length && rows.length === before.length &&
          rows.every((row, i) => row === before[i] || (actions && sameCommand(row, before[i]) &&
            row.glyph === before[i].glyph && row.hint === before[i].hint))) return;
      const kept = retain && sessionsMode && before.every(r => r.target || r.editor)
        ? retainSessions(before) : null;
      const fragment = document.createDocumentFragment();
      rows.forEach((row, i) => {
        const existing = kept?.get(row);
        const option = existing || element("div", "", fragment);
        if (!existing) {
          option.setAttribute("role", "option");
          option.setAttribute("aria-selected", "false");
        }
        if (option.id !== "quickResult" + i) option.id = "quickResult" + i;
        const glyph = option.firstElementChild || element("i", "", option);
        if (row.target) hostBadge(glyph, machine(row.target.host), row.programGlyph);
        else if (!existing) icon(glyph, row.glyph);
        const label = glyph.nextElementSibling || element("div", "", option);
        const title = row.title;
        const name = label.firstElementChild || element("b", "", label);
        if (isAgent(row.target)) setCompactLabel(name, title);
        else if (name.textContent !== title) name.textContent = title;
        const detail = apps ? row.programDetail : row.detail;
        if (detail) {
          const sub = name.nextElementSibling || element("small", "", label);
          if (row.command === "新建会话") setCompactLabel(sub, detail);
          else if (sub.textContent !== detail) sub.textContent = detail;
        } else name.nextElementSibling?.remove();
        option.title = [title, detail, row.pathDetail].filter(Boolean).join("\n");
        const check = option.lastElementChild.tagName === "I" ? option.lastElementChild : null;
        const status = label.nextElementSibling !== check && label.nextElementSibling;
        if (row.hint) {
          const note = status || element(actions ? "kbd" : "span", "", option);
          if (!status) check?.before(note);
          if (note.textContent !== row.hint) note.textContent = row.hint;
          note.className = row.state || "";
        } else if (status) status.remove();
        if (row.currentEditor || samePane(row.target, currentTarget())) {
          const mark = check || element("i", "", option);
          if (!check) icon(mark, "check");
          mark.title = tr(row.currentEditor ? "当前文件" : "当前窗格");
        } else check?.remove();
        option.onpointermove = (e) => {
          if (e.pointerType === "mouse" && (e.movementX || e.movementY))
            select(i, false);
        };
        option.onmousedown = (e) => e.preventDefault();
        option.onclick = (e) => {
          if (!dialog.open || results.children[i] !== option) return;
          select(i, false);
          accept(e.shiftKey);
        };
      });
      const index = selected
        ? rows.findIndex(
            (r) =>
              (history && r === selected) ||
              (files && r.path === selected.path) ||
              (r.editor && r.editor === selected.editor) ||
              samePane(r.target, selected.target) ||
              (actions && sameCommand(r, selected)),
          )
        : -1;
      // Reset the old list before inserting new options. Scrolling the first
      // option into view used to force layout of every result on each input.
      if (!retain) results.scrollTop = 0;
      if (kept) results.append(fragment);
      else results.replaceChildren(fragment);
      // An asynchronous refresh must never redirect Enter to a different row.
      const missing = retain && (lostSelection || (selected && index < 0));
      select(missing ? null : Math.max(0, index), false);
    }
    updateQuick = () => {
      if (dialog.open) render(true);
    };
    showQuick = (prefix = "", source?: "editors" | "sidebar") => {
      if (!form.hidden || $("main").hidden) return;
      fileFinder.close();
      editorsOnly = source === "editors";
      literalPrefix = source === "sidebar" ? prefix[0] ?? "" : "";
      input.value = prefix;
      if (!dialog.open) {
        opener = document.activeElement;
        dialog.showModal();
      }
      focusQuery();
    };
    function localize() {
      renderShortcuts();
      const keyHint = hint("switcher");
      trigger.title = [tr("快速切换"), keyHint].filter(Boolean).join(" · ");
      for (const panel of panels) {
        const badge = panel.root.querySelector('[data-part="choose"] kbd');
        if (badge) badge.textContent = keyHint;
      }
      trigger.setAttribute("aria-label", trigger.title);
      modes.querySelector('[data-mode="#"]').title = tr("查找仓库文件");
      $("#quickBar").title = trigger.title;
      $("#quickBar").setAttribute("aria-label", trigger.title);
      trigger.querySelector("kbd").textContent = keyHint;
      updateQuick();
    }
    initShortcuts(localize);
    localize();
    window.addEventListener("portico-language", localize);
    // Keep the previous editor or terminal as the dialog's return focus.
    for (const button of [trigger, $("#quickBar"), $("#listOpenFiles")])
      button.onmousedown = e => { if (e.button === 0) e.preventDefault(); };
    $("#listOpenFiles").onclick = () => showQuick("", "editors");
    $("#quickBar").onclick = () => showQuick();
    trigger.onclick = () => showQuick($("#search").value, "sidebar");
    $("#search").onkeydown = (e) => {
      if (e.key === "Enter" && localKey(e)) {
        e.preventDefault();
        if (!e.repeat) trigger.click();
      }
    };
    openInPane.onclick = () => accept(true);
    dialog.querySelector(".closeTool").onclick = () => dialog.close();
    dialog.onclick = (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        dialog.close();
    };
    dialog.onclose = () => {
      if (dialog.open) return;
      opener = null;
      composing = null;
      fileFinder.close();
      prompts = null;
      rows = [];
      results.replaceChildren();
      input.value = "";
    };
    for (const el of modes.querySelectorAll("button"))
      el.onclick = () => choose(el.dataset.mode);
    function edited() {
      if (editStartsAtPrefix || input.value[0] !== literalPrefix) literalPrefix = "";
      render();
    }
    // A cancelled edit (e.g. Backspace at column zero) and IME preedit text
    // must not reinterpret a literal name or start a repository request.
    input.onbeforeinput = () => {
      if (composing === null) editStartsAtPrefix = input.selectionStart === 0;
    };
    input.oninput = event => {
      if (composing === null && !event.isComposing) edited();
    };
    input.addEventListener("compositionstart", () => {
      composing = input.value;
      editStartsAtPrefix = input.selectionStart === 0;
    });
    input.addEventListener("compositionend", () => {
      const changed = composing !== input.value;
      composing = null;
      if (changed) edited();
      else render(true);
    });
    input.onkeydown = (e) => {
      if (!localKey(e) && !localKey(e, "Shift")) return;
      if (e.key === "ArrowDown" && !e.shiftKey) select(selection + 1);
      else if (e.key === "ArrowUp" && !e.shiftKey) select(selection < 0 ? -1 : selection - 1);
      else if (e.key === "Enter" && (!e.shiftKey || rows[selection]?.path)) {
        if (!e.repeat) {
          // Auto-repeat still belongs to this dialog after focus has moved.
          consumeRepeats(e);
          accept(e.shiftKey);
        }
      } else return;
      e.preventDefault();
    };

    const consumeRepeats = guardRepeatedKeys(surface =>
      !!active?.term && !active.term.options.disableStdin && active.root.contains(surface));
    window.addEventListener("keydown", e => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const target = e.target instanceof Element ? e.target : null;
      const action = shortcut(e);
      if (!action || !form.hidden || $("main").hidden ||
          document.querySelector("dialog[open]:not(.terminalDraft),:popover-open") ||
          !$("#contextActions").hidden) return;
      const local = target?.closest(".cm-editor, input, select, textarea:not(.terminalInput), [contenteditable]:not(.terminalSurface)");
      if (local && !(action === "composer" && target.closest(".terminalDraft")) &&
          !(action === "find" && target.closest(".terminalFind, .conversationFind"))) return;
      // A binding belongs to the workspace even when its target is temporarily
      // unavailable. Never leak it to a running program as a fallback.
      consumeRepeats(e);
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const command = workspaceCommands(action)[action];
      if (command.run) command.run();
      else undoNotice(tr("当前无法执行此操作"), null, 2200);
    }, true);
  })();
}

export { updateQuick, showQuick };
