import { test } from "node:test";
import assert from "node:assert/strict";
import { hasNotes, rememberReading, type Reading } from "./readings.ts";
import { validBatch } from "../transport/replies.ts";

const snapshot = {name: "Plan", source: "Studio · /plan.md", text: "# Design"};

test("unrelated files, selections and reply sessions cannot inherit each other's notes", () => {
  const items: Reading[] = [];
  const terminal = {host: "a", session_id: "term:1", block_id: "1"};
  const entries = [
    ...["a","b"].map(host => ({...snapshot, file: {host, path: "/plan.md"}})),
    ...["first","second"].map(target => ({...snapshot, target})),
    ...["one","two"].map(session => ({...snapshot, origin: {terminal, session, id: "1"}})),
    {...snapshot, origin: {terminal, session: "one", id: "2"}},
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

test("a reply batch is scoped to one active conversation or explicitly empty", () => {
  const reply = {id: "id", text: "text"};
  const batch = {agent:"pi", session:"a", replies:[reply]};
  assert.ok(validBatch(batch));
  assert.ok(validBatch({agent:"", session:"", replies:[]}));
  for (const change of [{session:""}, {agent:""}, {replies:[null]}, {replies:[{...reply, text:" "}]},
    {replies:Array(17).fill(reply)}, {replies:[{...reply, text:"a".repeat(262145)}]}]) {
    assert.ok(!validBatch({...batch, ...change}));
  }
});

test("restoring a missing reply keeps chronological order and the chosen destination", () => {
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

test("follow accepts a versioned preview separately from completed replies", () => {
  const preview = { id: "p", text: "Part one" };
  const version = "1c977d3c-75e1-41dc-bed4-8c684934c439";
  const batch = { agent: "codex", session: "s", replies: [], version, preview };
  assert.ok(validBatch(batch));
  assert.ok(validBatch({ ...batch, preview: undefined }));
  for (const change of [{ version: "invalid" }, { preview: null }, { preview: { ...preview, text: " " } },
    { preview: { ...preview, text: "x".repeat(262145) } }, { agent: "", session: "" }]) {
    assert.ok(!validBatch({ ...batch, ...change }));
  }
});
