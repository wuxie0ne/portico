import type { SessionDetails } from "./session.ts";

interface AgentRow {
  id: string;
  name: string;
  revision: number;
  [key: string]: unknown;
}

interface Transcript extends SessionDetails {
  id: string;
  revision?: number;
  truncated?: boolean;
  summary_turn?: number;
  messages: { kind: string; text: string; summary_turn?: number }[];
}

interface Snapshot {
  agents: AgentRow[];
  detail?: Transcript | (SessionDetails & { id: string; base: number; append: string; summary_turn?: number }) | null;
}

// Share the list poll with newly opened or streaming conversations first.
// Older hosts without conditional reads resend the full text on timeout.
export function agentPollViews<T extends { id: string; detail?: unknown }>(
  views: readonly T[], running: (id: string) => boolean,
  capabilities: { conditional_detail?: boolean; paired_detail?: boolean },
) {
  const pick = (items: readonly T[]) => items.find(view => view.detail === undefined) ??
    (capabilities.conditional_detail ? items.find(view => running(view.id)) ?? items[0] : undefined);
  const primary = pick(views);
  const second = primary && capabilities.paired_detail
    ? pick(views.filter(view => view.id !== primary.id)) : undefined;
  return [primary, second] as const;
}

// Pair the transcript with the revision of its own response. A second pane
// can read newer text than the host poll and must not append it twice.
export function agentSnapshot(snapshot: Snapshot, id?: string, previous?: Transcript | null) {
  const detail = snapshot.detail;
  if (!detail) return { ...snapshot, detail };
  if (detail.id !== id) throw Error("Unexpected agent transcript");
  const revision = snapshot.agents.find((row) => row.id === id)?.revision;
  if (!("append" in detail)) return { ...snapshot, detail: { ...detail, revision } };

  const { base, append, ...metadata } = detail;
  const last = previous?.messages.at(-1);
  if (!previous || previous.id !== id || previous.revision !== base ||
      last?.kind !== "agent" || typeof append !== "string")
    throw Error("Mismatched transcript base");
  // Keep the exact base immutable for concurrent readers and cancelled polls.
  const messages = previous.messages.slice();
  messages[messages.length - 1] = { ...last, text: last.text + append };
  // The host invalidates every append base when choices or commands change.
  // Counters are snapshots, so their disappearance must be reflected too.
  const { config_options, available_commands } = previous;
  return { ...snapshot, detail: { config_options, available_commands, ...metadata, messages, revision } };
}

// Stream tokens change revision without changing the picker or task list.
export function agentSummariesChanged(oldRows: ReadonlyMap<string, AgentRow>, rows: AgentRow[]) {
  return rows.length !== oldRows.size || rows.some((row) => {
    const old = oldRows.get(row.id);
    return !old || Object.keys(old).length !== Object.keys(row).length ||
      Object.keys(row).some((key) => key !== "revision" && row[key] !== old[key]);
  });
}

interface Capabilities {
  action_receipts?: boolean;
  review_receipts?: boolean;
  session_config?: boolean;
}

export function agentReceiptLookup(action: string, capabilities: Capabilities) {
  if (action === "configure" && capabilities.session_config) return "lookup_configure";
  if (capabilities.action_receipts &&
      ["prompt", "delegate", "request_report", "reply"].includes(action))
    return "lookup_" + action;
  if (capabilities.review_receipts) {
    if (action === "request_review") return "lookup_review";
    if (action === "summarize_checked") return "lookup_summary";
  }
}

// Names are editable. Put the distinguishing prefix first even in a clipped
// sidebar, without mutating the canonical target.
export function agentDisplayName(
  host: { rows: ReadonlyMap<string, Pick<AgentRow, "id" | "name">> } | undefined,
  id: string,
  label?: string,
) {
  const row = host?.rows.get(id);
  if (!host || !row) return label && id ? "#" + id.slice(0, 8) + " · " + label : label;
  label ??= row.name;
  for (const other of host.rows.values())
    if (other.id !== id && other.name === row.name)
      return "#" + id.slice(0, 8) + " · " + label;
  return label;
}

export function remainingReviews(lead?: { manual_pending?: number; reports?: number; review_issues?: number }) {
  const pending = lead?.manual_pending || 0;
  return Math.min(3, 6 - (lead?.reports || 0) - (lead?.review_issues || 0)) - pending;
}
