import assert from "node:assert/strict";
import { test } from "node:test";
import { isReaderDraft, isReaderPosition } from "./reader.ts";

test("only bounded conversation positions can direct a view change", () => {
  const position = { scrollTop: 40, anchor: { block: "block-21", top: -3.5 } };
  assert.ok(isReaderPosition(position));
  assert.ok(!isReaderDraft(position));
  const draft = { ...position, annotations: [], feedback: "" };
  assert.ok(isReaderDraft({ ...draft, place: { section: 2, line: 5, top: -3.5 } }));
  assert.ok(isReaderDraft({ ...draft, place: { section: 256, following: true } }));
  for (const place of [
    null, 2, {}, { section: -1 }, { section: 0.5 }, { section: 257 }, { section: 1, line: 0 },
    { section: 1, top: NaN }, { section: 2, line: Infinity }, { section: 2, following: 1 },
  ]) assert.ok(!isReaderDraft({ ...draft, place }));
  assert.ok(!isReaderPosition({ ...position, anchor: { block: "header", top: 4 } }));
  assert.ok(!isReaderPosition({ scrollTop: Infinity }));
});
