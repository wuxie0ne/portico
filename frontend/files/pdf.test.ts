import assert from "node:assert/strict";
import test from "node:test";
import { pdfLayout, pdfLimit, readPDF } from "./pdf.ts";

test("zoom preserves page proportions while limiting canvas memory", () => {
  const { width, height, scale } = pdfLayout(600, 900, 2800, 3);
  assert.equal(width, 2800);
  assert.equal(height, 4200);
  assert.ok((600 * scale) * (900 * scale) <= 4_000_001);
  assert.ok(pdfLayout(100, 10000, 1500, 2).scale * 10000 <= 4096);
  assert.throws(() => pdfLayout(0, 100, 200, 1));
});

test("PDF reads check both declared and delivered lengths before parsing", async t => {
  const source = { host: "A", path: "/a & b.pdf", size: 6 };
  const signal = new AbortController().signal;
  let response: Response;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/api/A/files/download?path=%2Fa+%26+b.pdf");
    return response;
  });
  await assert.rejects(readPDF({ ...source, size: pdfLimit + 1 }, signal));
  assert.equal(fetch.mock.callCount(), 0);
  for (const body of ["%PDF-", "%PDF-12", "hello!"]) {
    response = new Response(body);
    await assert.rejects(readPDF(source, signal));
  }
  response = new Response("%PDF-1", { headers: { "Content-Length": "7" } });
  await assert.rejects(readPDF(source, signal));
  response = new Response("%PDF-1");
  assert.deepEqual(await readPDF(source, signal), new TextEncoder().encode("%PDF-1"));
});
