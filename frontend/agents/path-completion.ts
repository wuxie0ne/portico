import { displayPath, draftReference, joinPath } from "../files/paths.ts";
import { record, validResource } from "../workspace/target.ts";

export type PathEntry = { name: string; kind: "dir" | "file" };
export type Directory = Map<string, PathEntry["kind"]>;
export interface PathQuery { start: number; end: number; parts: string[]; prefix: string }

function safeName(name: string) {
  return !!name && name !== "." && name !== ".." && name !== ".git" &&
    !/[/\\]/.test(name) && displayPath(name) === name;
}

// Only complete a separate @token at the caret. A directory inserted by
// draftReference may be shell quoted, including an escaped apostrophe.
// Decode that form only; never interpret arbitrary command fragments.
export function pathQuery(value: string, end: number): PathQuery | undefined {
  if (!value.includes("@") || end < 1 || end > value.length || (end < value.length && !/\s/.test(value[end]))) return;
  const before = value.slice(0, end);
  const match = /(?:^|\s)@((?:'((?:[^']|'\\'')*)'\/)?([^\s'"]*))$/u.exec(before);
  if (!match) return;
  const quoted = match[2] === undefined ? "" : match[2].replaceAll("'\\''", "'") + "/";
  const path = (quoted + match[3]).replace(/^\.\//, "");
  if (path.startsWith("~") || path.length > 4095) return;
  const parts = path.split("/");
  const prefix = parts.pop()!;
  if (parts.length > 12 || !parts.every(safeName) || (prefix && !safeName(prefix) && prefix !== ".")) return;
  return { start: end - match[1].length - 1, end, parts, prefix };
}

export function directoryEntries(data: unknown, path: string): Directory | undefined {
  // The host can resolve aliases. Never use entries from a different root.
  if (!record(data) || data.path !== path || !Array.isArray(data.items) || data.items.length > 20000) return;
  const entries: Directory = new Map();
  for (const row of data.items) {
    if (!record(row) || (row.kind !== "dir" && row.kind !== "file") ||
        typeof row.name !== "string" || !safeName(row.name)) continue;
    entries.set(row.name, row.kind);
  }
  return entries;
}

export function pathMatches(entries: Directory, prefix: string): PathEntry[] {
  const exact = entries.get(prefix);
  const first: PathEntry[] = exact ? [{ name: prefix, kind: exact }] : [];
  const other: PathEntry[] = [];
  const query = prefix.toLowerCase();
  for (const [name, kind] of entries) {
    if (name === prefix || (name.startsWith(".") && !query.startsWith("."))) continue;
    const lower = name.toLowerCase();
    if (lower.startsWith(query)) first.push({ name, kind });
    else if (other.length < 12 && lower.includes(query)) other.push({ name, kind });
    if (first.length === 12) break;
  }
  return first.concat(other).slice(0, 12);
}

export function pathText(cwd: string, query: PathQuery, item: PathEntry) {
  const path = joinPath(cwd, [...query.parts, item.name].join("/"));
  return validResource("files", path) ? draftReference(cwd, path) : null;
}
