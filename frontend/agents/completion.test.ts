import assert from "node:assert/strict";
import { test } from "node:test";
import { commandMatches, commandText, type AgentCommand } from "./completion.ts";

const commands: AgentCommand[] = [
  { name: "skill:review", description: "Review code" },
  { name: "/review-branch", description: "Compare", input: { hint: "branch" } },
  { name: "review", description: "Review" },
  { name: "$review", description: "Use a skill" },
  { name: "status", description: "Status" },
];
const matches = (text: string) => commandMatches(commands, text).map(item => item.name);

test("prompt commands and literal Codex skills have separate prefixes", () => {
  assert.deepEqual(matches("/"), ["/skill:review", "/review-branch", "/review", "/status"]);
  assert.deepEqual(matches("$"), ["$review"]);
  assert.deepEqual(matches("$RE"), ["$review"]);
  assert.deepEqual(matches("/Re"), ["/review-branch", "/review", "/skill:review"]);
  assert.deepEqual(matches("/review"), ["/review", "/review-branch", "/skill:review"]);
  assert.deepEqual(matches("/skill:"), ["/skill:review"]);
  assert.equal(commands[0].name, "skill:review");
});

test("completion is confined to a bare first command token", () => {
  for (const text of ["", "review", " /", "prompt $", "here\n/", "/review ", "/review\na", "/a/b", "//", "$/"])
    assert.deepEqual(matches(text), []);
});

test("an exact spelling wins even if another extension changes only case", () => {
  const list = ["test", "Test", "test-next"].map(name => ({ name, description: "" }));
  for (const name of ["/Test", "/test"]) assert.equal(commandMatches(list, name)[0].name, name);
});

test("only the command token is inserted and only arguments get a trailing space", () => {
  const first = (text: string) => commandText(commandMatches(commands, text)[0]);
  assert.equal(first("/sta"), "/status");
  assert.equal(first("/review-b"), "/review-branch ");
  assert.equal(first("$"), "$review ");
});

test("unsafe tokens and duplicate spellings do not create choices", () => {
  const names = ["", "/", "abc\n", "foo bar", "\u202ecmd", "arg\0", "a/b", "/$skill", "/status", "status"];
  const options = names.map(name => ({ name, description: "" }));
  assert.deepEqual(commandMatches(options, "/").map(commandText), ["/status"]);
});
