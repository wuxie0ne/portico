import type { AgentCommand } from "./completion.ts";

export type Category = "model" | "thought_level" | "collaboration_mode" | "mode";

export interface SessionOption {
  type: "select";
  category: Category;
  id: string;
  name: string;
  currentValue: string;
  permission?: boolean;
  options: { value: string; name: string; description?: string }[];
}

export interface SessionDetails {
  config_options?: SessionOption[];
  config_error?: "config_rejected" | "config_unconfirmed" | "config_timeout";
  available_commands?: AgentCommand[];
  usage?: { used: number; size: number };
  quota?: { window: "PT5H" | "P7D"; usedPercent: number }[];
}

export function currentLabel(option: SessionOption) {
  const name = option.options.find(item => item.value === option.currentValue)?.name || option.currentValue;
  return choiceLabel(option.category, name, option.currentValue);
}

export function choiceLabel(category: Category, name: string, value: string) {
  // The compact control already identifies the setting. Preserve arbitrary
  // provider names and only expand a numeric GPT label if its ID agrees.
  if (category === "thought_level") return name.replace(/^Thinking:\s+(?=\S)/i, "");
  if (category === "model" && /^\d/.test(name) &&
      value.toLowerCase() === "gpt-" + name.toLowerCase().replaceAll(" ", "-"))
    return "GPT-" + name;
  return name;
}

// Occupancy of the current context and account quotas have different units.
// A session can temporarily exceed its window before compaction.
export function sessionUsage({ usage, quota }: SessionDetails) {
  const context = usage && Number.isSafeInteger(usage.used) && usage.used >= 0 &&
    Number.isSafeInteger(usage.size) && usage.size > 0
    ? { ...usage, left: Math.max(0, Math.round(100 * (1 - usage.used / usage.size))) }
    : undefined;
  function remaining(window: "P7D" | "PT5H") {
    const used = quota?.find(item => item.window === window)?.usedPercent;
    if (typeof used === "number" && used >= 0 && used <= 100) return Math.round(100 - used);
  }
  return { context, weekly: remaining("P7D"), hours: remaining("PT5H") };
}

export function windowLabel(size: number) {
  if (size < 1000) return String(size);
  if (size < 1_000_000) return Math.round(size / 1000) + "K";
  return Number((size / 1_000_000).toFixed(2)) + "M";
}

interface SessionRow {
  state: string;
  revision: number;
  turn: number;
  grant_to?: string | null;
  delegated_to?: string | null;
  from?: string | null;
}

// A native menu can stay open over an incoming change from another device.
// Bind the selected value to the exact version from which it was offered.
export function configurationChange(
  row: SessionRow, revision: number, option: SessionOption, value: string,
) {
  if (row.state !== "idle" || !Number.isSafeInteger(revision) || revision < 1 || row.revision < revision ||
      row.grant_to || row.delegated_to || row.from ||
      option.permission || !["model", "thought_level", "collaboration_mode"].includes(option.category) ||
      value === option.currentValue || !option.options.some(item => item.value === value)) return;
  return { turn: row.turn, revision, config_id: option.id, value };
}
