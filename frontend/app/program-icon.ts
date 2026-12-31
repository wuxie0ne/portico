import { icon } from "./dom.ts";

// Only the execution host's foreground name drives this decoration. Progress
// records can outlive a process, and a terminal title can contain arbitrary text.
export function programIcon(program?: string) {
  switch (program?.toLowerCase()) {
    case "codex": return "codex";
    case "vi":
    case "vim":
    case "vim.basic":
    case "nvim": return "vim";
    case "claude":
    case "gemini":
    case "opencode":
    case "agy":
    case "omp":
    case "pi": return "sparkles";
    default: return "";
  }
}

export function paintProgram(node: HTMLElement, glyph: ReturnType<typeof programIcon>) {
  if ((node.dataset.program || "") === glyph) return;
  node.replaceChildren();
  if (glyph) {
    node.dataset.program = glyph;
    icon(node, glyph);
  } else delete node.dataset.program;
}
