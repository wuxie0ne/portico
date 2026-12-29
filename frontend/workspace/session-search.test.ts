import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesSearch, searchTerms } from "./session-search.ts";

test("sidebar and switcher terms can span label, host and path in either order", () => {
  const fields = ["Studio", "前端 Review", "/work/项目/src", undefined];
  const terms = searchTerms("  ＲＥＶＩＥＷ 项目\tSTUDIO 前端 review ");
  assert.deepEqual(terms, ["review", "项目", "studio", "前端"]);
  assert.ok(matchesSearch(terms, fields));
  assert.ok(!matchesSearch([...terms, "test"], fields));
  assert.ok(matchesSearch(searchTerms(""), fields));
  assert.ok(matchesSearch(searchTerms("＃Issue"), ["#issue-15"]));
});

test("a long paste stays literal and cannot silently select a partial match", () => {
  const query = Array.from({ length: 80 }, (_, index) => "word" + index).join(" ");
  const terms = searchTerms(query);
  assert.deepEqual(terms, [query]);
  assert.ok(matchesSearch(terms, [query]));
  assert.ok(!matchesSearch(terms, [query.slice(0, -1)]));
});
