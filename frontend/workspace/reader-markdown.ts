// Plannotator 0.71 parses backtick fences only. Keep the original source for
// copying. Remove when its parser handles tilde fences (including embedded
// backticks and unfinished blocks) in the reader regression tests.
export function readerMarkdown(source: string) {
  if (!source.includes("~~~")) return source;
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const open = /^( {0,3})(~{3,}|`{3,})(.*)$/.exec(lines[i]);
    if (!open) continue;
    const [, indent, fence, info] = open;
    const end = new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}\\s*$");
    const start = i;
    let width = 3;
    while (++i < lines.length && !end.test(lines[i])) {
      const ticks = /^\s*(`{3,})/.exec(lines[i]);
      if (ticks) width = Math.max(width, ticks[1].length + 1);
    }
    if (fence[0] !== "~") continue;
    const marker = "`".repeat(width);
    lines[start] = indent + marker + (info ? " " + info.trim() : "");
    if (i < lines.length) lines[i] = indent + marker;
  }
  return lines.join("\n");
}
