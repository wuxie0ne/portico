import { test } from "node:test";
import assert from "node:assert/strict";
import { hasNotes, rememberReading, type Reading } from "./readings.ts";

const snapshot = {name: "Plan", source: "Studio · /plan.md", text: "# Design"};

test("pasted Markdown and files from different hosts cannot inherit each other's notes", () => {
  const items: Reading[] = [];
  const entries = [
    ...["a","b"].map(host => ({...snapshot, file: {host, path: "/plan.md"}})),
    snapshot,
  ];
  for (const entry of entries) {
    const reading = rememberReading(items, undefined, entry)!;
    assert.equal(hasNotes(reading), false);
    reading.words = "keep";
    assert.equal(rememberReading(items, undefined, entry), reading);
  }
  assert.equal(items.length, entries.length);
});

test("a bounded reading list keeps the open snapshot and every kind of unsent feedback", () => {
  const items: Reading[] = [];
  for (let i = 0; i < 16; i++) rememberReading(items, undefined, {...snapshot, text: String(i)});
  const [open, pending, comment, stale] = items;
  pending!.draft.pending = {text: "edit"};
  comment!.draft.annotations = [{}];
  const latest = rememberReading(items, open, snapshot)!;
  assert.equal(items.length, 16);
  assert.ok(items.includes(open!) && items.includes(pending!) && items.includes(comment!));
  assert.ok(!items.includes(stale!));
  for (const item of items) if (item !== open) item.words = "note";
  assert.equal(rememberReading(items, open, {...snapshot, text: "overflow"}), undefined);
  assert.ok(items.includes(latest));
});

test("reopening Markdown preserves recent order and the chosen destination", () => {
  const items: Reading[] = [];
  const add = (id: string) => rememberReading(items, undefined, {...snapshot, source: id})!;
  const first = add("first");
  const last = add("last");
  last.chosenTarget = "other terminal";
  add("first");
  const middle = add("middle");
  add("last");
  assert.deepEqual(items, [first, middle, last]);
  assert.equal(items.at(-1)?.chosenTarget, "other terminal");
});
