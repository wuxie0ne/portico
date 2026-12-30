import { test } from "node:test";
import assert from "node:assert/strict";
import {
  confirmAnnotations, extendsThread, outdatedNotes, pendingReceipt, readerPage, remainingNotes,
  trackCopy, unplacedNotes, type ConversationReading,
} from "./reader-thread.ts";

const ask = { kind: "user", text: "Please explain" };
const reply = { kind: "agent", text: "Repeated sentence." };
const history = [ask, reply, ask, reply];

test("the reader keeps repeated turns distinct and never projects tool arguments or child activity", () => {
  const page = readerPage([
    ...history, { kind: "tool", text: "private" }, { ...ask, child: {} },
    { kind: "agent", text: "child", child: {} }, { kind: "agent", text: "continued" },
    { kind: "report", text: "report only" }, { kind: "user", text: "next" },
  ], true, false);
  assert.deepEqual(page.turns, [
    { prompt: ask.text, answer: reply.text },
    { prompt: ask.text, answer: reply.text + "\n\ncontinued" },
  ]);
  assert.deepEqual(page.live, { prompt: "next", answer: "" });
  assert.ok(extendsThread(page, readerPage([...history, { kind: "agent", text: "continued" }], false, false)));
});

test("an active reply cannot move completed anchors or be mistaken for a complete answer", () => {
  const before = readerPage(history, true, false);
  const after = readerPage(history, false, false);
  assert.deepEqual(before.live, after.turns[1]);
  assert.ok(extendsThread(before, after));
  assert.ok(!extendsThread(after, before));
  assert.ok(!extendsThread(before, { ...after, truncated: true }));
  assert.ok(!extendsThread(before, readerPage([{ ...ask, text: "changed" }, reply], false, false)));
  const clipped = readerPage([reply, ask, reply], false, true);
  assert.equal(clipped.turns[0]?.prompt, "");
  assert.ok(!extendsThread(before, clipped));
});

test("identical clipped replies cannot inherit the previous window's marks", () => {
  const window = readerPage([reply], false, true, undefined, 5);
  assert.ok(extendsThread(window, readerPage([reply, ask], true, true, undefined, 6)));
  assert.ok(extendsThread(window, readerPage([reply, ask, reply], false, true, undefined, 6)));
  assert.ok(!extendsThread(window, readerPage([reply], false, true, undefined, 6)));
  // A provider can load old history before the host's first local turn.
  const loaded = readerPage(history, false, true, undefined, 0);
  assert.ok(extendsThread(loaded, readerPage([...history, ask], true, true, undefined, 1)));
});

test("confirmation consumes only the exact submitted notes and preserves later edits", () => {
  const first = { id: "1", text: "first" };
  const second = { id: "2", text: "second" };
  const staged = [first, second];
  const edited = { ...first, text: "edited" };
  const state: ConversationReading = { appended: "untouched export", staged };
  confirmAnnotations(state, "My introduction\nuntouched export");
  assert.equal(state.appended, undefined);
  assert.deepEqual(remainingNotes([edited, second, { id: "3" }], state.received!),
    [edited, { id: "3" }]);
  const changed: ConversationReading = { appended: "original export", staged };
  confirmAnnotations(changed, "changed export");
  assert.equal(changed.received, undefined);
});

test("undo reconnects exactly one copy until the next delivery", () => {
  const state: ConversationReading = { appended: "Original", staged: [{ id: "1" }] };
  assert.ok(trackCopy(state, "Original\nOriginal"));
  assert.equal(state.appended, undefined);
  assert.ok(!trackCopy(state, "Edited"));
  assert.ok(trackCopy(state, "Before\nOriginal\nAfter"));
  assert.equal(state.appended, "Original");
  assert.ok(trackCopy(state, ""));
  confirmAnnotations(state, "Other text");
  assert.ok(!trackCopy(state, "Original"));
  assert.equal(state.received, undefined);
});

test("a sent note survives a frame change only while an edit still needs a decision", () => {
  const note = { id: "1", text: "Keep" };
  const draft: NonNullable<ConversationReading["snapshot"]>["draft"] = {
    scrollTop: 0, annotations: [{ ...note }], feedback: "Keep",
  };
  const state: ConversationReading = {
    appended: "Keep", staged: [note],
    snapshot: { name: "Review", source: "Review", text: "", thread: readerPage(history, false, false), draft },
  };
  confirmAnnotations(state, "Keep");
  assert.ok(!unplacedNotes(state));
  assert.deepEqual(pendingReceipt(state), [note]);
  draft.pending = { edit: { id: note.id } };
  assert.equal(pendingReceipt(state), undefined);
  assert.ok(unplacedNotes(state));
  draft.pending = undefined;
  assert.deepEqual(pendingReceipt(state), [note]);
  draft.annotations = [{ ...note, text: "Revised" }];
  draft.feedback = "Revised";
  assert.equal(pendingReceipt(state), undefined);
  assert.equal(state.received, undefined);
  assert.ok(unplacedNotes(state));
});

test("only changes to a copied note can supersede the draft", () => {
  const note = { id: "1", text: "Keep" };
  const extra = { id: "2", text: "Later" };
  const state: ConversationReading = {
    appended: "Keep", staged: [note],
    snapshot: {
      name: "Review", source: "Review", text: "", thread: readerPage(history, false, false),
      draft: { scrollTop: 0, annotations: [{ ...note }, extra], feedback: "Keep Later" },
    },
  };
  const draft = state.snapshot!.draft;
  assert.ok(!outdatedNotes(state));
  draft.pending = { edit: { id: "2" } };
  assert.ok(!outdatedNotes(state));
  draft.pending = { edit: { id: "1" } };
  assert.ok(outdatedNotes(state));
  draft.pending = undefined;
  draft.annotations[0] = { ...note, text: "Changed" };
  assert.ok(outdatedNotes(state));
  draft.annotations.shift();
  assert.ok(outdatedNotes(state));
  confirmAnnotations(state);
  assert.equal(state.received, undefined);
  assert.equal(state.appended, undefined);
  assert.ok(!outdatedNotes(state));
});

test("assignments and summaries do not claim the previous user question", () => {
  const task = { kind: "delegate", text: "instruction" };
  const worker = readerPage([...history, task, reply], true, false);
  assert.equal(worker.turns.length, 2);
  assert.deepEqual(worker.live, { origin: "assignment", prompt: "", answer: reply.text });
  const lead = [...history, { ...task, status: "completed" }, { kind: "report", text: "material" }];
  const waiting = readerPage(lead, true, false, 3);
  assert.deepEqual(waiting.turns, worker.turns);
  assert.deepEqual(waiting.live, { origin: "summary", prompt: "", answer: "" });
  const first = { ...reply, summary_turn: 3 };
  const parts = [...lead, first, { kind: "tool", text: "read" }, { ...first, text: "done" }];
  const live = readerPage(parts, true, false, 3);
  assert.equal(live.live?.answer, reply.text + "\n\ndone");
  const next = readerPage([...parts, { ...reply, summary_turn: 4 }], false, false);
  assert.equal(next.turns.length, 4);
  assert.deepEqual(next.turns[2], live.live);
  assert.ok(extendsThread(live, next));
});
