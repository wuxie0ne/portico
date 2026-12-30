import { parentPath } from "../files/paths.ts";

export type SiteScripts = false | { sources: readonly string[] };

// Suggestions only. Untrusted markup can neither add a source to the
// gateway's list nor check a box. Never evaluate code to find its imports.
export function referencedSources(
  scripts: Iterable<Pick<HTMLScriptElement, "type" | "src" | "textContent">>,
  available: readonly string[],
) {
  const found = new Set<string>();
  function include(url: unknown) {
    if (typeof url !== "string") return;
    const source = available.find(prefix => url.startsWith(prefix));
    if (source) found.add(source);
  }
  for (const script of scripts) {
    if (found.size === available.length) break;
    if (script.src) {
      include(script.src);
      continue;
    }
    const type = script.type?.trim().toLowerCase();
    if (type === "importmap") {
      try {
        const map = JSON.parse(script.textContent ?? "");
        for (const entries of [map?.imports, ...Object.values(map?.scopes ?? {})])
          for (const url of Object.values(entries ?? {})) include(url);
      } catch { /* Ignore malformed import maps. */ }
    } else if (type === "module") {
      const text = script.textContent ?? "";
      for (const source of available)
        if (text.includes('"' + source) || text.includes("'" + source)) found.add(source);
    }
  }
  return [...found];
}

export function siteRoots(path: string) {
  const roots = [parentPath(path)];
  for (let root = roots[0]; root !== "~" && root !== "/";) {
    root = parentPath(root);
    if (root !== "~" && root !== "/") roots.push(root);
  }
  return roots;
}

function siteRequest(body: object, keepalive = false) {
  return fetch("/api/site", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    body: JSON.stringify(body),
    keepalive,
    signal: AbortSignal.timeout(15000),
  });
}

function closeSite(id: string) {
  // The gateway also expires idle grants if the page or network disappears.
  void siteRequest({ action: "close", id }, true).catch(() => {});
}

// Keep reading an in-flight open after the user leaves. A late grant still
// needs revocation, even though its iframe will never be mounted.
export async function openSite(host: string, root: string, entry: string, scripts: SiteScripts, signal: AbortSignal) {
  signal.throwIfAborted();
  const path = entry.slice(root === "/" ? 1 : root.length + 1);
  const res = await siteRequest({
    action: "open", host, root, path, scripts: !!scripts,
    scriptSources: scripts ? scripts.sources : undefined,
  });
  if (!res.ok) return { status: res.status, error: (await res.text()).trim() } as const;
  const { id, url, scriptsAllowed, availableScriptSources } = await res.json();
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) throw Error();
  if (signal.aborted) {
    closeSite(id);
    throw signal.reason;
  }
  signal.addEventListener("abort", () => closeSite(id), { once: true });
  const prefix = "/preview/" + id + "/";
  if (typeof url !== "string" || !url.startsWith(prefix) ||
      !new URL(url, location.origin).pathname.startsWith(prefix)) throw Error();
  const sources: string[] = Array.isArray(availableScriptSources) &&
    availableScriptSources.every(src => typeof src === "string" && src.startsWith("https://"))
    ? availableScriptSources : [];
  return { url, sources, scriptsAllowed: scriptsAllowed !== false } as const;
}
