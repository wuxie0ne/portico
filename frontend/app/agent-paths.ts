import {
  directoryEntries, pathMatches, pathQuery, pathText,
  type Directory, type PathEntry, type PathQuery,
} from "../agents/path-completion.ts";
import { displayPath, joinPath } from "../files/paths.ts";
import { validResource } from "../workspace/target.ts";
import { agentSuggestions } from "./agent-suggestions.ts";
import { login } from "./auth.ts";
import { element, icon, localKey } from "./dom.ts";
import { tr } from "./i18n.ts";
import { setHostDenied } from "./machines.ts";
import { workspaceDirectories } from "./workspaces.ts";

function renderPath(option: HTMLButtonElement, item: PathEntry) {
  const directory = item.kind === "dir";
  const title = item.name + (directory && !item.name.endsWith("/") ? "/" : "");
  option.className = "agentPath";
  option.title = title;
  icon(option, directory ? "folder" : "document");
  element("bdi", title, element("span", "", option)).dir = "ltr";
}

// Only offer directories already in this workspace and on this host. No
// discovery call, preselection or change to the launcher's initial value.
export function agentDirectories(
  parent: HTMLElement, input: HTMLInputElement, group, host: () => string | undefined,
) {
  const list = agentSuggestions<PathEntry>(parent, input, () => tr("工作区目录"), renderPath, accept);
  let owner: string | undefined;
  let composing = false;

  function directories() {
    if (!owner || host() !== owner || document.activeElement !== input || input.matches(":disabled"))
      return [];
    const paths: string[] = [];
    for (const { host, cwd } of workspaceDirectories().get(group) || []) {
      const path = cwd === "~" ? "/" : cwd.startsWith("~/") ? cwd.slice(1) : cwd;
      if (host === owner && validResource("files", path) && displayPath(path) === path)
        paths.push(cwd);
    }
    return paths;
  }

  function accept(item: PathEntry) {
    const allowed = directories().includes(item.name);
    list.close();
    if (!allowed) return;
    input.value = item.name;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function show(filter: string) {
    owner = host();
    const rows = directories().filter(path =>
      path !== input.value && path.toLowerCase().includes(filter.toLowerCase()));
    list.show(rows.slice(0, 8).map(name => ({ kind: "dir", name })));
  }

  input.onfocus = () => show("");
  input.onblur = list.close;
  input.addEventListener("input", event => {
    if (event.isTrusted && !composing && !(event as InputEvent).isComposing) show(input.value);
    else list.close();
  });
  input.addEventListener("compositionstart", () => { composing = true; list.close(); });
  input.addEventListener("compositionend", () => { composing = false; show(input.value); });
  input.onkeydown = e => {
    if (composing || !localKey(e)) return;
    if (e.key === "Enter" && e.repeat) return e.preventDefault();
    if (e.key === "ArrowDown" && !list.items.length) show(input.value);
    if (!list.items.length || (e.key === "Tab" && !list.active)) return;
    if (e.key === "Escape" || (e.key === "Enter" && !list.active)) list.close();
    else if (!list.keydown(e)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return list.close;
}

interface Origin { host: string; cwd: string; generation: number; connection: symbol }
interface Lookup {
  origin: Origin;
  query: PathQuery;
  text: string;
  cache: Map<string, Directory>;
  pending?: { path: string; controller: AbortController };
}

export function agentPaths(
  composer: HTMLFormElement, input: HTMLTextAreaElement,
  origin: () => Origin | undefined, signal: AbortSignal,
) {
  const list = agentSuggestions<PathEntry>(composer, input, () => tr("路径建议"), renderPath, accept);
  const loading = document.createElement("span");
  loading.role = "status";
  loading.className = "agentPathLoading";
  let job: Lookup | undefined;
  let enabled = false;
  let lost = "";

  function cancel() {
    job?.pending?.controller.abort();
    if (job) job.pending = undefined;
    loading.remove();
  }

  function close() {
    cancel();
    job = undefined;
    lost = "";
    list.close();
  }

  function current(item: Lookup) {
    const here = origin();
    return enabled && !composer.hidden && !input.readOnly && !input.disabled &&
      document.activeElement === input && here && here.host === item.origin.host &&
      here.cwd === item.origin.cwd && here.generation === item.origin.generation &&
      here.connection === item.origin.connection;
  }

  function valid(item: Lookup) {
    return job === item && current(item) && input.value === item.text &&
      input.selectionStart === item.query.end && input.selectionEnd === item.query.end;
  }

  function update(available: boolean) {
    enabled = available;
    if (!job || valid(job)) return;
    // A revoked capability or reconnect must not turn confirmation into send.
    const protect = job.pending || list.items.length;
    close();
    if (protect && document.activeElement === input) lost = input.value;
  }

  async function read(item: Lookup, path: string) {
    if (item.pending?.path === path) return;
    cancel();
    if (!validResource("files", path)) return;
    const controller = new AbortController();
    item.pending = { path, controller };
    const host = item.origin.host;
    const url = "/api/" + encodeURIComponent(host) + "/files/tree?" +
      new URLSearchParams({ path, prefix: "" });
    const timer = setTimeout(() => {
      if (valid(item) && !controller.signal.aborted) {
        loading.textContent = tr("正在读取目录…");
        composer.append(loading);
      }
    }, 150);
    let rows: Directory | undefined;
    try {
      const res = await fetch(url, { cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]) });
      if (valid(item) && !controller.signal.aborted) {
        if (res.status === 401) login();
        if (res.headers.get("X-ADE-Error") === "credentials") setHostDenied(host, true);
        if (res.ok) rows = directoryEntries(await res.json(), path);
      }
    } catch {
      // A missing directory or old host never blocks ordinary typing.
    } finally {
      clearTimeout(timer);
    }
    if (controller.signal.aborted || job !== item) return;
    if (!valid(item)) return update(enabled);
    item.pending = undefined;
    loading.remove();
    // Keep a bounded cache for this token only, including empty results.
    if (item.cache.size >= 13) {
      for (const key of item.cache.keys()) {
        if (key !== "/" && !path.startsWith(key + "/")) {
          item.cache.delete(key);
          break;
        }
      }
    }
    item.cache.set(path, rows || new Map());
    search(item);
  }

  // Never follow user-typed slashes directly. Check every parent against
  // its listing first; files, blocked entries and aliases are not folders.
  function search(item: Lookup) {
    let path = item.origin.cwd;
    for (const name of item.query.parts) {
      const entries = item.cache.get(path);
      if (!entries) return void read(item, path);
      if (entries.get(name) !== "dir") return cancel();
      path = joinPath(path, name);
    }
    const entries = item.cache.get(path);
    if (!entries) return void read(item, path);
    cancel();
    list.show(pathMatches(entries, item.query.prefix));
  }

  function detect() {
    lost = "";
    const query = enabled && pathQuery(input.value, input.selectionStart);
    if (!query || input.selectionStart !== input.selectionEnd) return close();
    const here = origin();
    if (!here) return close();
    if (job && (!current(job) || job.query.start !== query.start)) close();
    if (!job) job = { origin: here, text: input.value, query, cache: new Map() };
    job.query = query;
    job.text = input.value;
    if (!valid(job)) return close();
    list.close();
    search(job);
  }

  function accept(entry: PathEntry) {
    if (!job || !valid(job)) return close();
    const { query, origin } = job;
    const text = pathText(origin.cwd, query, entry);
    if (!text) return close();
    const folder = entry.kind === "dir";
    const replacement = text + (folder ? "/" : query.end === input.value.length ? " " : "");
    input.setRangeText(replacement, query.start, query.end, "end");
    if (folder) detect();
    else close();
    input.dispatchEvent(new InputEvent("input", {
      bubbles: true, inputType: "insertReplacementText", data: replacement,
    }));
  }

  function keydown(e: KeyboardEvent) {
    const confirm = e.key === "Enter" && (localKey(e, "Ctrl") || localKey(e, "Meta"));
    if (!localKey(e) && !confirm) return false;
    if (lost && e.key === "Enter" && input.value === lost) close();
    else if (!job || (!job.pending && !list.items.length)) return false;
    else if (!valid(job)) {
      close();
      if (e.key !== "Enter") return false;
    } else if (e.key === "Escape") close();
    else if (e.key === "Enter" && !list.active) {
      if (!job.pending) close();
    } else if (!list.keydown(e)) return false;
    e.stopPropagation();
    e.preventDefault();
    return true;
  }

  input.addEventListener("blur", close, { signal });
  input.addEventListener("selectionchange", () => {
    if (job && !valid(job)) close();
  }, { signal });
  signal.addEventListener("abort", close);
  return { detect, update, keydown, close };
}
