import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryEntries, pathMatches, pathQuery, pathText, type Directory } from "./path-completion.ts";

const atEnd = (text: string) => pathQuery(text, text.length);

test("explicit relative references can appear in the middle of a prompt", () => {
  assert.deepEqual(atEnd("@"), { start: 0, end: 1, parts: [], prefix: "" });
  assert.deepEqual(pathQuery("See @src/app/ma later", 15),
    { start: 4, end: 15, parts: ["src", "app"], prefix: "ma" });
  assert.equal(atEnd("review\n@./中文/文")?.prefix, "文");
  assert.equal(pathQuery("see @a/b", 6), undefined);
  for (const text of ["", "user@example.org", "@/", "@~/", "@..", "@../foo", "@sub/../file",
    "@/etc", "@sub//dir", "@sub/./dir", "@sub/\\dir", "@.git/config", "@x\u202ey", "@" + "a/".repeat(13)])
    assert.equal(atEnd(text), undefined, text);
});

test("only listed, safe children from the exact directory can be suggested", () => {
  const listing = { path: "/app", items: [
    { name: "src", kind: "dir" }, { name: "src", kind: "dir" },
    { name: "README.md", kind: "file" }, { name: "link", kind: "blocked" },
    ...["", ".", "..", ".git", "../hidden", "bad\nname", "x\u202ey", "a\\b"].map(name => ({ name, kind: "dir" })),
  ] };
  assert.equal(directoryEntries(listing, "/app/src"), undefined);
  assert.deepEqual([...directoryEntries(listing, "/app")!], [["src", "dir"], ["README.md", "file"]]);
});

test("matches are bounded and prefer exact and leading names", () => {
  const rows: Directory = new Map([["myeditor", "dir"], ["editor", "dir"], ["Edit", "file"], [".env", "file"]]);
  for (let i = 0; i < 35; i++) rows.set("filename-" + i, "file");
  assert.deepEqual(pathMatches(rows, "Edit").map(e => e.name), ["Edit", "editor", "myeditor"]);
  assert.deepEqual(pathMatches(rows, ".").map(e => e.name), [".env"]);
  assert.equal(pathMatches(rows, "").length, 12);
  assert.ok(!pathMatches(rows, "").some(e => e.name === ".env"));
});

test("directory completion can continue through quoted names without reading outside cwd", () => {
  for (const name of ["regular", "two words", "a'b", "Sam's notes", "中文", "-leading"]) {
    const dir = pathText("/project", atEnd("@")!, { name, kind: "dir" })!;
    const nested = atEnd(dir + "/src/r")!;
    assert.deepEqual(nested.parts, [name, "src"]);
    const text = pathText("/project", nested, { name: "report.md", kind: "file" })!;
    assert.ok(text.includes("/src/report.md") && !text.includes("/project"));
  }
});
