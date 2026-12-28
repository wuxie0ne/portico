import { parentPath } from "../files/paths.ts";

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
export async function openSite(host: string, root: string, entry: string, scripts: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  const path = entry.slice(root === "/" ? 1 : root.length + 1);
  const res = await siteRequest({ action: "open", host, root, path, scripts });
  if (!res.ok) return { status: res.status, error: (await res.text()).trim() } as const;
  const { id, url } = await res.json();
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) throw Error();
  if (signal.aborted) {
    closeSite(id);
    throw signal.reason;
  }
  signal.addEventListener("abort", () => closeSite(id), { once: true });
  const prefix = "/preview/" + id + "/";
  if (typeof url !== "string" || !url.startsWith(prefix) ||
      !new URL(url, location.origin).pathname.startsWith(prefix)) throw Error();
  return { url } as const;
}
