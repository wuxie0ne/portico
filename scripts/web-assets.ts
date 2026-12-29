// Stage only browser dependencies, never a checkout or configuration file.
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const out = "server/cmd/portico/public/ui";
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
const copy = (name: string, source = "static/" + name) => copyFileSync(source, out + "/" + name);
const html = readFileSync("static/index.html", "utf8");
// The executable ships one application entry. Development and test overlays
// may replace this public name, but never extend the embedded file list.
for (const [, name] of html.matchAll(/href="\/([a-z0-9.-]+\.(?:svg|css))"/g)) copy(name);
for (const name of [
  "portico.webmanifest", "portico-192.png", "portico-512.png",
  "index.html", "app.bundle.js", "markdown.bundle.js", "ghostty-engine.js",
  "ghostty-web.js", "ghostty.wasm", "ghostty.LICENSE", "ghostty-web.LICENSE",
  "nerd.LICENSE", "nerd.woff2", "symbols.woff2",
]) copy(name);

// Stage the browser reader and its worker together. PDF.js asks for CMaps,
// standard fonts and image codecs only when the document needs them.
const pdf = "node_modules/pdfjs-dist/";
copy("pdf.js", pdf + "legacy/build/pdf.min.mjs");
copy("pdf.worker.js", pdf + "legacy/build/pdf.worker.min.mjs");
copy("pdf.LICENSE", pdf + "LICENSE");
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  for (const name of readdirSync(pdf + dir)) {
    if (name.includes("quickjs") || name.includes("QUICKJS")) continue;
    const source = pdf + dir + "/" + name;
    if (name.startsWith("LICENSE")) copy("pdf-" + dir + "-" + name + ".LICENSE", source);
    else if (/\.(bcmap|pfb|ttf|wasm|icc)$|_nowasm_fallback\.js$/.test(name)) copy(name, source);
  }
}

// Follow only the entry's current split chunks. Stale builds stay out of releases.
const modules = new Set(["editor.bundle.js"]);
for (const name of modules) {
  copy(name);
  for (const [chunk] of readFileSync("static/" + name, "utf8").matchAll(/editor-chunk-[A-Z0-9]{8}\.js/g))
    modules.add(chunk);
}
// Keep the optional viewer's large grammar and diagram graph compressed
// inside the executable. Stage only chunks reachable from the current build.
const reader = new Set(["reader.bundle.js", "reader.bundle.css"]);
for (const name of reader) {
  const source = readFileSync("static/" + name);
  if (!/\.(js|css)$/.test(name)) {
    copy(name);
    continue;
  }
  writeFileSync(out + "/" + name + ".gz", gzipSync(source));
  for (const [dependency] of source.toString().matchAll(/reader-(?:chunk-[A-Z0-9]{8}\.js|asset-[A-Z0-9]{8}\.(?:woff2|png|webp))/g))
    reader.add(dependency);
}
copy("reader.LICENSE");

const inter = "node_modules/@fontsource-variable/inter/";
copy("inter.LICENSE", inter + "LICENSE");
copy("inter.woff2", inter + "files/inter-latin-wght-normal.woff2");
const fonts = "node_modules/@fontsource/jetbrains-mono/";
copy("font-license.txt", fonts + "LICENSE");
for (const [name, weight] of [["mono", 400], ["bold", 700]])
  copy(name + ".woff2", fonts + "files/jetbrains-mono-latin-" + weight + "-normal.woff2");

// The runtime and WASM are served byte-for-byte and dominate cold transfers.
// Compress once here so the gateway needs no Brotli library or warm-up.
for (const name of ["ghostty.wasm", "ghostty-web.js"]) {
  const path = out + "/" + name;
  writeFileSync(path + ".br", brotliCompressSync(readFileSync(path), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
  }));
}
