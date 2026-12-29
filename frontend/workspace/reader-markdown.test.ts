import { test } from "node:test";
import assert from "node:assert/strict";
import { readerMarkdown } from "./reader-markdown.ts";

test("reader tilde fences keep lines, code, and ordinary tildes intact", () => {
  assert.equal(readerMarkdown("~~~ts\nalert(1)\n~~~\nwords"), "``` ts\nalert(1)\n```\nwords");
  assert.equal(readerMarkdown("~~~~\n```go\n~~~\n```\n~~~~~"), "````\n```go\n~~~\n```\n````");
  assert.equal(readerMarkdown("~~~\nunfinished"), "```\nunfinished");
  for (const source of ["~~x~~", "a ~~~ b", "```\n~~~\n```", "    ~~~ts"])
    assert.equal(readerMarkdown(source), source);
});
