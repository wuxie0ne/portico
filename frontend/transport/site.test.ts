import assert from "node:assert/strict";
import test from "node:test";
import { openSite, referencedSources, siteRoots } from "./site.ts";

test("a static page can suggest only supported script locations, once each", () => {
  const npm = "https://cdn.jsdelivr.net/npm/";
  const cdn = "https://cdnjs.cloudflare.com/ajax/libs/";
  const modules = "https://esm.sh/";
  const sources = [npm, cdn, modules, "https://unpkg.com/"];
  const map = { imports: { chart: npm + "chart.js", helpers: npm + "helpers/", other: "https://unknown.test/" },
    scopes: { "/report/": { plot: cdn + "plot.js" } } };
  assert.deepEqual(referencedSources([
    { type: "importmap", src: "", textContent: "bad json" },
    { type: "importmap", src: "", textContent: JSON.stringify(map) },
    { type: "module", src: "", textContent: 'import "https://esm.sh/tables"' },
    { type: "", src: npm + "library", textContent: "" },
    { type: "", src: "https://unpkg.com.example/test", textContent: "" },
    { type: "application/json", src: "", textContent: '"https://unpkg.com/"' },
  ], sources), [npm, cdn, modules]);
  assert.deepEqual(referencedSources([
    { type: "", src: cdn + "plot.js", textContent: "" },
    { type: "module", src: "", textContent: 'import "https://cdn.jsdelivr.net/other/plot.js"' },
  ], sources), [cdn]);
});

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
