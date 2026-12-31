import { pathHint } from "../files/paths.ts";
import { paneKey, type Target } from "./target.ts";

type Terminal = Target & { session: string; cwd: string };
export type Hint = { host: string; local: string };

function group<T>(items: T[], field: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = field(item);
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

// Expand only ambiguous folder names, independently of the foreground app.
export function terminalFolders(items: Terminal[]) {
  const folders = new Map<string, string>();
  for (const entries of group(items, t => t.host).values()) {
    for (const peers of group(entries, t => t.cwd.split("/").filter(Boolean).at(-1) || t.cwd).values()) {
      const paths = [...new Set(peers.map(t => t.cwd))];
      if (paths.length < 2) continue;
      for (const item of peers)
        folders.set(paneKey(item), pathHint(item.cwd, paths));
    }
  }
  return folders;
}

function shortId(item: Terminal, peers: Terminal[]) {
  let size = 6;
  while (size < item.block_id.length && peers.some(other =>
    other !== item && other.block_id.endsWith(item.block_id.slice(-size)))) size++;
  // Keep the code directly searchable. A leading # selects file search.
  return item.block_id.slice(-size);
}

// Titles and working directories change. These hints are display metadata,
// never a key for routing, a rename value or part of the saved layout.
export function terminalHints(items: Terminal[], displayHost: (id: string) => string) {
  const hints = new Map<string, Hint>();
  for (const sameName of group(items, t => t.session).values()) {
    if (sameName.length < 2) continue;
    const hosts = group(sameName, t => t.host);
    const labels = group([...hosts.keys()], displayHost);
    for (const [id, entries] of hosts) {
      const name = displayHost(id);
      const host = hosts.size === 1 ? "" :
        labels.get(name)!.length === 1 ? name : name + " · " + id;
      const folders = group(entries, t => t.cwd);
      const paths = [...folders.keys()];
      for (const [cwd, siblings] of folders) {
        const path = folders.size > 1 ? pathHint(cwd, paths) : "";
        for (const item of siblings) {
          const local = entries.length === 1 ? "" :
            siblings.length > 1 || !path ? shortId(item, entries) : path;
          hints.set(paneKey(item), { host, local });
        }
      }
    }
  }
  return hints;
}
