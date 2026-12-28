import assert from "node:assert/strict";
import test from "node:test";
import { InputReview } from "./input-review.ts";

test("only time spent reviewing the original terminal counts", () => {
  const review = new InputReview();
  assert.equal(review.attached(), false);
  review.sent();
  assert.equal(review.attached(), true);
  assert.equal(review.display(false, 0), 0);
  assert.equal(review.display(true, 10000), 6000);
  assert.equal(review.display(false, 12000), 0);
  assert.equal(review.attached(), true);
  assert.equal(review.display(true, 30000), 4000);
  assert.equal(review.display(true, 34000), 0);
  assert.equal(review.pending, false);
  assert.equal(review.attached(), false);
});

test("an edit during review belongs to the new connection", () => {
  const review = new InputReview();
  review.sent();
  assert.equal(review.attached(), true);
  assert.equal(review.display(true, 0), 6000);
  review.sent();
  assert.equal(review.display(true, 6000), 0);
  assert.equal(review.attached(), true);
  assert.equal(review.display(true, 7000), 6000);
});
