import { hostBadge, machine } from "./machines.ts";

// Only the execution host's foreground name drives this decoration. Progress
// records can outlive a process, and a terminal title can contain arbitrary text.
export function programIcon(program?: string) {
  switch (program?.toLowerCase()) {
    case "codex": return "codex";
    case "vi":
    case "vim":
    case "vim.basic":
    case "nvim": return "vim";
    case "pi": return "pi";
    case "claude":
    case "gemini":
    case "opencode":
    case "agy":
    case "omp": return "sparkles";
    default: return "";
  }
}

export function paintProgram(node: HTMLElement, glyph: ReturnType<typeof programIcon> | "folder", host?: string) {
  const owner = glyph && host && machine(host);
  if (owner) hostBadge(node, owner, glyph);
  else if (node.dataset.program) {
    node.replaceChildren();
    node.classList.remove("hostBadge");
    node.style.removeProperty("--host-color");
    delete node.dataset.badge;
    delete node.dataset.program;
  }
}
