import assert from "node:assert/strict";
import { test } from "node:test";
import { isReaderDraft } from "../transport/reader.ts";
import { createDraft, hasDraft, replyWords, reviewFor } from "./inbox-review.ts";

const file = { id: "att_A", name: "plan.md", kind: "markdown", sent_sha256: "0123456789abcdef" };

test("reading remembers position without making a reply or sharing annotations with a revision", () => {
  const draft = createDraft("first");
  const original = reviewFor(draft, "msg_a", file);
  original.draft.scrollTop = 120;
  assert.equal(hasDraft(draft), false);
  original.draft.annotations.push({ id: "a" });
  original.draft.feedback = "second occurrence";
  assert.equal(hasDraft(draft), true);
  assert.equal(reviewFor(draft, "msg_a", { ...file }), original);
  for (const candidate of [
    reviewFor(draft, "msg_b", file),
    reviewFor(draft, "msg_a", { ...file, id: "att_B" }),
    reviewFor(draft, "msg_a", { ...file, sent_sha256: "0123456789aaaaaa" }),
    reviewFor(createDraft("another"), "msg_a", file),
  ]) assert.deepEqual(candidate.draft.annotations, []);
  assert.equal(replyWords(draft), "plan.md @ 0123456789\n\nsecond occurrence");
});

test("feedback collects only current comments and includes the general reply once", () => {
  const draft = createDraft("first");
  draft.words = "overall";
  const first = reviewFor(draft, "msg_a", file);
  const second = reviewFor(draft, "msg_b", { ...file, name: "new.md" });
  for (const review of [first, second]) {
    review.draft.annotations.push({});
    review.draft.feedback = review.message;
  }
  assert.equal(replyWords(draft), "plan.md @ 0123456789\n\nmsg_a\n\n---\n\nnew.md @ 0123456789\n\nmsg_b\n\noverall");
  first.draft.annotations = [];
  assert.equal(replyWords(draft), "new.md @ 0123456789\n\nmsg_b\n\noverall");
  assert.ok(isReaderDraft(second.draft));
  for (const invalid of [null, [], { ...second.draft, scrollTop: NaN }, { type: "send", target: file }])
    assert.equal(isReaderDraft(invalid), false);
});

test("two identical messages never share a review and pending input cannot become feedback", () => {
  const draft = createDraft("first");
  const message = { name: "Plan", body: "Same text" };
  const a = reviewFor(draft, "msg_a", message);
  const b = reviewFor(draft, "msg_b", message);
  a.draft.pending = { text: "undecided" };
  assert.ok(hasDraft(draft));
  assert.equal(replyWords(draft), "");
  b.draft.annotations = [{ id: "second" }];
  b.draft.feedback = "second only";
  assert.equal(replyWords(draft), "Plan @ msg_b\n\nsecond only");
  assert.equal(a.draft.annotations.length, 0);
});
