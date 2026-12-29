import type { Snapshot } from "../transport/inbox.ts";
import type { ReaderDraft } from "../transport/reader.ts";

export interface Review {
  source: Snapshot | { name: string; body: string };
  message: string;
  draft: ReaderDraft;
}

export interface InboxDraft {
  words: string;
  revision: string;
  uncertain: boolean;
  reviews: Map<string, Review>;
}

export function createDraft(revision: string): InboxDraft {
  return { words: "", revision, uncertain: false, reviews: new Map() };
}

export function reviewFor(draft: InboxDraft, message: string, source: Review["source"]): Review {
  // Thread ownership is provided by the outer draft. Even identical files
  // from separate messages have separate annotation anchors.
  const key = "body" in source
    ? JSON.stringify([message, "body"])
    : JSON.stringify([message, source.id, source.sent_sha256]);
  let review = draft.reviews.get(key);
  if (!review) {
    review = { message, source, draft: { annotations: [], feedback: "", scrollTop: 0 } };
    draft.reviews.set(key, review);
  }
  return review;
}

export function comments(draft: InboxDraft) {
  return [...draft.reviews.values()].filter(r => r.draft.annotations.length);
}

export function unfinishedReview(draft: InboxDraft) {
  return [...draft.reviews.values()].find(r => r.draft.pending);
}

export function hasDraft(draft: InboxDraft) {
  return !!draft.words || comments(draft).length > 0 || !!unfinishedReview(draft);
}

export function reviewFeedback(draft: InboxDraft): string {
  return comments(draft).map(({ source, message, draft: review }) =>
    source.name + " @ " + ("body" in source ? message : source.sent_sha256.slice(0, 10)) + "\n\n" + review.feedback.trim(),
  ).join("\n\n---\n\n");
}

export function replyWords(draft: InboxDraft) {
  return [reviewFeedback(draft), draft.words.trim()].filter(Boolean).join("\n\n");
}
