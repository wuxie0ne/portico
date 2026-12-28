import assert from "node:assert/strict";
import test from "node:test";
import { openSite, siteRoots } from "./site.ts";

test("preview starts at the containing folder and excludes broader filesystem roots", () => {
  assert.deepEqual(siteRoots("~/site/pages/a.htm"), ["~/site/pages", "~/site"]);
  assert.deepEqual(siteRoots("/tmp/site/a.html"), ["/tmp/site", "/tmp"]);
  assert.deepEqual(siteRoots("~/index.html"), ["~"]);
});

test("leaving during an open revokes the late grant without replaying it", async t => {
  const view = new AbortController();
  const id = "a".repeat(32);
  const calls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "/api/site");
    calls.push(JSON.parse(String(options.body)));
    return Response.json({ id, url: "/preview/" + id + "/a.html" });
  });
  const opening = openSite("build", "~/site", "~/site/pages/a.html", false, view.signal);
  view.abort();
  await assert.rejects(opening, { name: "AbortError" });
  assert.deepEqual(calls, [
    { action: "open", host: "build", root: "~/site", path: "pages/a.html", scripts: false },
    { action: "close", id },
  ]);
});
