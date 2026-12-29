import type { ReaderDraft } from "../transport/reader.ts";

export interface Reading {
  name: string;
  text: string;
  source: string;
  chosenTarget?: string;
  file?: { host: string; path: string };
  words?: string;
  draft: ReaderDraft;
}

export function hasNotes(item: Reading) {
  return !!(item.words || item.draft.pending || item.draft.annotations.length || item.draft.feedback);
}

// Only this page owns the notes. Bound the number of snapshots without
// expelling an open page, a comment being edited, or an unsent response.
export function rememberReading(
  items: Reading[], open: Reading | undefined, entry: Omit<Reading, "draft">,
): Reading | undefined {
  const existing = items.find(item => item.source === entry.source && item.text === entry.text &&
    item.file?.host === entry.file?.host && item.file?.path === entry.file?.path);
  if (existing) {
    items.splice(items.indexOf(existing), 1);
    items.push(existing);
    return existing;
  }
  if (items.length >= 16) {
    const index = items.findIndex(item => item !== open && !hasNotes(item));
    if (index === -1) return;
    items.splice(index, 1);
  }
  const reading = { ...entry, draft: { annotations: [], feedback: "", scrollTop: 0 } };
  items.push(reading);
  return reading;
}
