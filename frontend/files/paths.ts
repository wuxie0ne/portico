// Paths belong to the remote POSIX host, regardless of the browser platform.
export function joinPath(directory: string, name: string): string {
  return directory.replace(/\/$/, "") + "/" + name;
}

export function parentPath(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

// Keep controls in untrusted filenames from changing the switcher layout
// or reversing an extension. Always use the original path for file access.
export function displayPath(path: string): string {
  return path.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

// Show only enough path segments to distinguish the target from its peers.
// Retain the root slash when the full path is itself a suffix of another.
export function pathHint(path: string, peers: readonly string[]): string {
  if (!path || path === "/") return path;
  let start = path.lastIndexOf("/");
  while (start >= 0) {
    const suffix = path.slice(start);
    if (!peers.some(other => other !== path && other.endsWith(suffix))) return suffix.slice(1);
    if (!start) break;
    start = path.lastIndexOf("/", start - 1);
  }
  return path;
}

export function resolveFilePath(value: string, folder?: string, home?: string): string {
  if (!value || value === "~") return "~";
  if (value.startsWith("~/") && home) value = joinPath(home, value.slice(2));
  if (!value.startsWith("/") && !value.startsWith("~/"))
    value = joinPath(folder || "~", value);
  const parts: string[] = [];
  for (const part of value.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return (value.startsWith("/") ? "/" : "") + parts.join("/");
}

export function relativePath(base: string, path: string): string {
  const source = base.split("/").filter(Boolean);
  const dest = path.split("/").filter(Boolean);
  let same = 0;
  while (same < source.length && source[same] === dest[same]) same++;
  const relative =
    [...source.slice(same).map(() => ".."), ...dest.slice(same)].join("/") ||
    ".";
  return relative.startsWith("-") ? "./" + relative : relative;
}

// Reject terminal controls even inside quotes. The caller localizes the error.
export function shellPath(path: string): string | null {
  if (/[\x00-\x1f\x7f-\x9f]/.test(path)) return null;
  return /^[\p{L}\p{N}._/@:+,-]+$/u.test(path)
    ? path
    : "'" + path.replaceAll("'", "'\\''") + "'";
}

export function referenceRange(start?: number, end?: number): string {
  if (start === undefined || !Number.isInteger(start) || start < 1) return "";
  return "#L" + start + (end !== undefined && Number.isInteger(end) && end > start ? "-L" + end : "");
}

export function draftReference(cwd: string, path: string, start?: number, end?: number): string | null {
  const name = shellPath(path.startsWith("/") ? relativePath(cwd, path) : path);
  return name === null ? null : "@" + name + referenceRange(start, end);
}
