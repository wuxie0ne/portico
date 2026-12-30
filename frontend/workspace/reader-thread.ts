import type { ReaderPosition, ReaderThread, ReaderTurn } from "../transport/reader.ts";
import { hasNotes, type Reading } from "./readings.ts";
import { annotationReply } from "./reply-review.ts";

export interface ReaderMessage {
  kind: string;
  text: string;
  child?: unknown;
  status?: string;
  summary_turn?: number;
}

export interface ConversationThread extends ReaderThread {
  turnOffset?: number;
}

export interface ConversationPage extends ConversationThread {
  live?: ReaderTurn;
}

export interface ConversationReading {
  enabled?: boolean;
  snapshot?: Reading & { thread: ConversationThread };
  position?: ReaderPosition;
  appended?: string;
  detached?: string;
  staged?: unknown[];
  received?: unknown[];
}

export function unplacedNotes(state?: ConversationReading) {
  const item = state?.snapshot;
  if (!item || !hasNotes(item)) return false;
  if (item.draft.pending) return true;
  if (state.received && !remainingNotes(item.draft.annotations, state.received).length) return false;
  return annotationReply(item, "") !== state.appended;
}

// Editing a copy breaks its link. Undo can restore that same unique copy,
// even when the writer also added their own introduction or closing line.
export function trackCopy(state: ConversationReading, text: string) {
  const copy = state.appended ?? state.detached;
  if (!copy) return false;
  const start = text.indexOf(copy);
  const exact = start !== -1 && start === text.lastIndexOf(copy);
  if (exact === !!state.appended) return false;
  state.appended = exact ? copy : undefined;
  state.detached = exact ? undefined : copy;
  return true;
}

function editing(state: ConversationReading) {
  const pending = state.snapshot?.draft.pending as { edit?: { id?: string } } | undefined;
  return pending?.edit?.id;
}

// A copied comment is a snapshot. New notes can wait for another message,
// but replacing, deleting or editing a copied note makes the old text stale.
export function outdatedNotes(state?: ConversationReading) {
  if (!state?.appended || !state.staged?.length) return false;
  const draft = state.snapshot?.draft;
  const id = editing(state);
  if (id && state.staged.some(note => (note as { id?: string } | null)?.id === id)) return true;
  return remainingNotes(state.staged, draft?.annotations ?? []).length > 0;
}

// An accepted message retires only the exact set of notes the user placed
// in that message. When the destination changed, detach the copy but keep
// every original note available for the conversation it came from.
export function confirmAnnotations(state: ConversationReading | undefined, message?: string) {
  if (!state) return;
  if (state.appended && state.staged && message?.includes(state.appended))
    state.received = state.received ? state.received.concat(state.staged) : state.staged;
  state.appended = state.detached = state.staged = undefined;
}

// Keep the receipt until the frame has actually retired the marks. It can
// disappear between posting a message and receiving the updated draft.
// Cancelling an edit returns to the sent text. Saving different text keeps it.
export function pendingReceipt(state: ConversationReading) {
  const { received, snapshot } = state;
  if (!received || !snapshot) return;
  const notes = snapshot.draft.annotations;
  if (remainingNotes(notes, received).length === notes.length) {
    state.received = undefined;
    return;
  }
  const id = editing(state);
  if (id && received.some(note => (note as { id?: string } | null)?.id === id)) return;
  return received;
}

export function remainingNotes<T>(current: T[], received: unknown[]) {
  const sent = new Set(received.map(note => JSON.stringify(note)));
  return current.filter(note => !sent.has(JSON.stringify(note)));
}

// The same grouping determines visible replies and positions in Chat. A
// worker receives an assignment in place of a user message. Do not expose
// its task description as words attributed to the reader.
export function conversationTurns<T>(
  messages: readonly ReaderMessage[],
  start: (row: number, prompt: string, origin?: ReaderTurn["origin"]) => T,
  add: (turn: T, row: number, text: string) => void,
  activeSummary?: number,
) {
  const turns: T[] = [];
  let summary: number | undefined;
  for (const [row, message] of messages.entries()) {
    if (message.child) continue;
    if (message.kind === "user") {
      turns.push(start(row, message.text));
    } else if (message.kind === "delegate" && !message.status) {
      turns.push(start(row, "", "assignment"));
    } else if (message.kind === "agent" && message.text.trim()) {
      if (message.summary_turn && message.summary_turn !== summary) {
        summary = message.summary_turn;
        turns.push(start(row, "", "summary"));
      } else if (!turns.length) turns.push(start(row, ""));
      add(turns[turns.length - 1], row, message.text);
    }
  }
  // Summarizing old reports creates no user message. A tool may run before
  // the first word, while the previous complete reply is still annotatable.
  if (activeSummary && activeSummary !== summary) turns.push(start(messages.length, "", "summary"));
  return turns;
}

// The host can replay previous conversations, omit an old prefix and split a
// reply around tool calls. The host's current turn number is not a message ID.
export function readerPage(
  messages: readonly ReaderMessage[], busy: boolean, truncated: boolean, summaryTurn?: number, turn?: number,
): ConversationPage {
  const turns = conversationTurns<ReaderTurn>(messages,
    (_, prompt, origin) => origin ? { prompt, answer: "", origin } : { prompt, answer: "" },
    (turn, _, text) => { turn.answer += (turn.answer ? "\n\n" : "") + text; },
    busy ? summaryTurn : undefined);
  // Two long, identical replies can leave byte-for-byte identical tails.
  // Compare the window's movement, including a live turn, as a guard
  // against reusing old marks. A restored provider history may start at
  // any offset, so this cannot serve as an absolute reply identifier.
  const turnOffset = truncated && turn !== undefined ? turn - turns.length : undefined;
  const live = busy ? turns.pop() : undefined;
  return { turns, truncated, live, turnOffset };
}

export function sameReply(a?: ReaderTurn, b?: ReaderTurn) {
  return a?.prompt === b?.prompt && a?.answer === b?.answer && a?.origin === b?.origin;
}

// A highlight belongs to the exact document in which it was made. No fuzzy
// reattachment if replay or truncation changed even one earlier block.
export function extendsThread(previous: ConversationThread, page: ConversationThread) {
  return previous.truncated === page.truncated && previous.turnOffset === page.turnOffset &&
    previous.turns.length <= page.turns.length &&
    previous.turns.every((entry, i) => sameReply(entry, page.turns[i]));
}
