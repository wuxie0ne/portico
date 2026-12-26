import assert from "node:assert/strict";
import test from "node:test";
import { scrollRegion } from "./scroll-region.ts";

test("keep the prompt and a moving scrollbar thumb out of the transcript", () => {
  const old = ["header", "b│", "c│", "d┃", "e│", "f│", "prompt"];
  const next = ["header", "a│", "b┃", "c│", "d│", "e│", "prompt"];
  const band = { top: 1, end: 6, fixedRight: 1 };
  assert.deepEqual(scrollRegion(old, next, -1), { ...band, delta: -1 });
  assert.deepEqual(scrollRegion(next, old, 1), { ...band, delta: 1 });
  assert.equal(scrollRegion(old, next, 1), undefined);
  next[3] = "changed";
  assert.equal(scrollRegion(old, next, -1), undefined);
});

test("repeating data cannot identify a unique scroll distance", () => {
  const rows = Array.from("abcabcabcabc");
  assert.equal(scrollRegion(rows, rows.slice(1).concat("a"), 1), undefined);
});

test("a changing status row stays on the live canvas", () => {
  const old = [..."abcdefgh", "10%", "prompt"];
  const next = [..."xabcdefg", "9%", "prompt"];
  assert.deepEqual(scrollRegion(old, next, -1), { top: 0, end: 8, delta: -1, fixedRight: 0 });
});
