import assert from "node:assert/strict";
import { test } from "node:test";
import type { Reading } from "./readings.ts";
import { annotationReply } from "./reply-review.ts";

test("local feedback includes the reviewed source and published annotations, never a pending edit", () => {
  const review: Reading = {
    name: "plan.md",
    source: "",
    text: "contents",
    target: "host-session-block",
    draft: { annotations: [], feedback: "old", scrollTop: 8 },
  };
  assert.equal(annotationReply(review), "");
  review.words = "  a note ";
  assert.equal(annotationReply(review), "plan.md\n\na note");
  review.source = "docs/plan.md";
  review.draft = { annotations: [{}], feedback: " 30 days ", scrollTop: 0 };
  assert.equal(annotationReply(review), "docs/plan.md\n\n30 days\n\na note");
  review.draft.pending = { edit: { text: "3 days" } };
  assert.equal(annotationReply(review), "");
});

test("copying a marked passage does not repeat the conversation title or lose quoted separators", () => {
  const block = '## 1. (line 7) Feedback on: "One"\n> Two\n---\nThree';
  const title = "Codex · Private title";
  const intro = "I've reviewed this document and have 1 piece of feedback:";
  const review: Reading = {
    name: title, source: "Codex · abcdef12", text: "One",
    draft: { annotations: [{}], feedback: '# ' + title + '\n\n' + intro + '\n\n' + block + '\n\n---\n', scrollTop: 0 },
  };
  assert.equal(annotationReply(review), review.source + "\n\n" + block);
  review.draft.feedback = '# ' + title + '\n\n## Answers to your questions\n\nAnswer: Yes\n\n---\n';
  assert.equal(annotationReply(review), review.source + "\n\n## Answers to your questions\n\nAnswer: Yes");
});

test("terminal controls in a quote or filename stay visible and inert", () => {
  assert.equal(annotationReply({
    name: "file", text: "", source: "file\x07.md", words: "ok\t!",
    draft: { annotations: [{}], feedback: "example\x1b[201~\r\nnext", scrollTop: 0 },
  }), "file\\x07.md\n\nexample\\x1b[201~\nnext\n\nok\t!");
});
