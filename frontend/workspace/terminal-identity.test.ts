import { test } from "node:test";
import assert from "node:assert/strict";
import { terminalHints } from "./terminal-identity.ts";
import { paneKey } from "./target.ts";

const terminal = (block_id: string, cwd: string, host = "one", session = "build") =>
  ({ host, session, cwd, session_id: "term:" + block_id, block_id });

test("only namesakes need context, matched independently of result order and filters", () => {
  const items = [
    terminal("a", "/app/src"), terminal("b", "/lib/src"), terminal("c", "/src"),
    terminal("d", "/app/src", "two"), terminal("e", "/lib/src", "two", "deploy"),
  ];
  const hints = terminalHints(items, id => id);
  assert.deepEqual(items.map(item => hints.get(paneKey(item))), [
    { host: "one", local: "app/src" }, { host: "one", local: "lib/src" },
    { host: "one", local: "/src" }, { host: "two", local: "" }, undefined,
  ]);
  assert.deepEqual(terminalHints(items.toReversed(), id => id), hints);
});

test("same host names, absent folders and short ID collisions remain distinguishable", () => {
  const items = [
    terminal("aaaa123456", "/work"), terminal("bbbb123456", "/work"),
    terminal("cccc123456", ""), terminal("aaaa123456", "/work", "two"),
  ];
  const hints = terminalHints(items, () => "Remote");
  assert.deepEqual(items.map(item => hints.get(paneKey(item))), [
    { host: "Remote · one", local: "a123456" }, { host: "Remote · one", local: "b123456" },
    { host: "Remote · one", local: "c123456" }, { host: "Remote · two", local: "" },
  ]);
  assert.equal(terminalHints(items.slice(0, 1), () => "Remote").size, 0);
});
