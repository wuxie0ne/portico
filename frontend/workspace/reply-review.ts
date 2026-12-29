import type { Reading } from "./readings.ts";

// Keep Plannotator's document order, line references, answers and labels.
// The local draft identifies its source once and doesn't need a second
// heading (which may include the terminal's private conversation title).
function comments({ name, draft }: Reading) {
  if (!draft.annotations.length) return "";
  const heading = "# " + name + "\n\n";
  if (!draft.feedback.startsWith(heading)) return draft.feedback.trim();
  return draft.feedback.slice(heading.length)
    .replace(/^I've reviewed this document and have \d+ pieces? of feedback:\n\n/, "")
    .replace(/\n---\n$/, "").trim();
}

// Neither an unfinished replacement nor the superseded words should travel.
export function annotationReply(review: Reading): string {
  if (review.draft.pending) return "";
  const feedback = comments(review);
  const note = review.words?.trim();
  if (!feedback && !note) return "";
  // Show control bytes as text in both the preview and the draft. A file or
  // quoted answer may contain terminal controls, including paste delimiters.
  return [review.source || review.name, feedback, note].filter(Boolean).join("\n\n")
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ch => "\\x" + ch.charCodeAt(0).toString(16).padStart(2, "0"));
}
