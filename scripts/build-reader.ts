// Build the optional review frame separately. Nothing imports this graph
// from the main application, including React and Plannotator's global styles.
import { build } from "esbuild";
import { hash } from "node:crypto";
import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const { metafile } = await build({
  entryPoints: ["reader/index.tsx"],
  tsconfig: "tsconfig.reader.json",
  outdir: "static",
  entryNames: "reader-chunk-[hash]",
  chunkNames: "reader-chunk-[hash]",
  assetNames: "reader-asset-[hash]",
  jsx: "automatic",
  bundle: true,
  minify: true,
  splitting: true,
  format: "esm",
  metafile: true,
  loader: { ".woff2": "file", ".webp": "file", ".png": "file" },
  // The workspace preloads this face. Keep its exact public URL in the
  // precompressed reader stylesheet so the sandbox can reuse the response.
  plugins: [{
    name: "shared-inter",
    setup(builder) {
      builder.onResolve({ filter: /\/inter-latin-wght-normal\.woff2$/ }, ({ resolveDir, path }) => {
        const version = hash("sha256", readFileSync(resolve(resolveDir, path))).slice(0, 24);
        return { path: "/inter.woff2?v=" + version, external: true };
      });
    },
  }],
});

// A tiny entry lets the browser fetch the viewer and its static imports
// concurrently. Keep the actual entry first for module evaluation order.
// Diagrams, grammars and the diff viewer stay behind dynamic imports.
const outputs = metafile.outputs;
const entry = Object.keys(outputs).find(path => outputs[path].entryPoint === "reader/index.tsx");
if (!entry || !outputs[entry].cssBundle) throw Error("Missing reader entry or styles");
const eager = new Set([entry]);
for (const path of eager) {
  for (const dependency of outputs[path].imports)
    if (dependency.kind === "import-statement") eager.add(dependency.path);
}
const modules = [...eager].map(path => {
  if (!/^static\/reader-chunk-[A-Z0-9]{8}\.js$/.test(path)) throw Error("Unexpected reader module " + path);
  return 'import "./' + path.slice("static/".length) + '";';
});
renameSync(outputs[entry].cssBundle, "static/reader.bundle.css");
writeFileSync("static/reader.bundle.js", modules.join("\n") + "\n");

// The published UI includes prebuilt Tailwind CSS. Collect notices from
// packages that contributed bytes, including code split into lazy chunks.
const roots = new Set(["node_modules/tailwindcss"]);
for (const output of Object.values(metafile.outputs)) {
  for (const [file, input] of Object.entries(output.inputs)) {
    const root = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
    if (root && input.bytesInOutput > 0) roots.add(root);
  }
}
const notices = [...roots].map(root => {
  const { name, version } = JSON.parse(readFileSync(root + "/package.json", "utf8"));
  const files = readdirSync(root).filter(file => /^(license|license-mit|notice|copying|ofl)(\.(md|txt))?$/i.test(file));
  if (!files.length && name !== "@viz-js/viz") throw Error("Missing reader license for " + name);
  return [name + " " + version, ...files.map(file => readFileSync(root + "/" + file, "utf8").trim())].join("\n\n");
});
writeFileSync("static/reader.LICENSE", [
  readFileSync("scripts/reader.NOTICE", "utf8").trim(),
  ...notices.sort(),
].join("\n\n") + "\n");
