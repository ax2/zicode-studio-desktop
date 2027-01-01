#!/usr/bin/env node
/**
 * Bundle each pi extension TypeScript source under `extensions/` into a
 * self-contained ESM file under `extensions/dist/`.
 *
 * Why this exists
 * ---------------
 * pi loads extensions with jiti and resolves their `import` statements via
 * Node's module algorithm at runtime. In dev that works because the source
 * lives next to this repo's `node_modules/`. Inside a packaged `.app`, the
 * raw `extensions/*.ts` is shipped without `node_modules`. Bundling here
 * inlines runtime deps so shipped extensions are fully self-contained.
 *
 * Notes
 * - We keep node built-ins external (esbuild does this automatically with
 *   `platform: "node"`).
 * - `@earendil-works/pi-coding-agent` (and its legacy `@mariozechner/...`
 *   alias) are external too: extensions only `import type` from them, but we
 *   still mark them external defensively in case any value-level imports are
 *   added later — the pi runtime provides those at load time.
 * - Output is `.mjs` (ESM). pi's extension loader treats the module's
 *   `export default` as the factory function. Bundling as CJS hides the
 *   default behind `module.exports.default`, which jiti does not unwrap, so
 *   pi rejects it with "Extension does not export a valid factory function".
 */

const path = require("node:path");
const fs = require("node:fs");
const esbuild = require("esbuild");
const { writeBuildOutput } = require("./write-build-output.cjs");
const { followRedirectsCompatPlugin } = require("./follow-redirects-compat.cjs");

const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "extensions");
const OUT_DIR = path.join(SRC_DIR, "dist");

// [inputPath, outputName] — outputName defaults to inputPath with .ts→.mjs
const ENTRIES = [
  ["picot-bridge.ts"],
  ["studio-model-service.ts"],
  ["plugin-broker.ts"],
  ["chat-inbox/extension-entry.ts", "pi-chat.mjs"],
];

const EXTERNAL = [
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-tui",
  "@mariozechner/pi-coding-agent",
  "@mariozechner/pi-ai",
  "@mariozechner/pi-tui",
  "@sinclair/typebox",
  "typebox",
];

async function buildOne(entrySpec) {
  const [entry, outName] = Array.isArray(entrySpec) ? entrySpec : [entrySpec];
  const inFile = path.join(SRC_DIR, entry);
  const modelService = entry === "studio-model-service.ts";
  if (!fs.existsSync(inFile)) {
    throw new Error(`[build-extensions] required entry is missing: ${entry}`);
  }
  const outFile = path.join(OUT_DIR, outName || entry.replace(/\.ts$/, ".mjs"));
  const { outputFiles } = await esbuild.build({
    write: false,
    entryPoints: [inFile],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    // This entry runs under the bundled Bun, without a Pi session or node_modules.
    // Bun provides undici itself. The npm build expects Node-only worker APIs.
    external: modelService ? ["undici"] : EXTERNAL,
    plugins: [followRedirectsCompatPlugin()],
    sourcemap: false,
    minify: false,
    legalComments: "none",
    logLevel: "info",
    // Some bundled CJS deps expect `require` / `__dirname` / `__filename`
    // to exist at runtime. esbuild's ESM output does not provide them, so we
    // shim them via banner.
    banner: {
      js: modelService ? "" : [
        "import { createRequire as __piCreateRequire } from 'node:module';",
        "import { fileURLToPath as __piFileURLToPath } from 'node:url';",
        "import { dirname as __piDirname } from 'node:path';",
        "const require = __piCreateRequire(import.meta.url);",
        "const __filename = __piFileURLToPath(import.meta.url);",
        "const __dirname = __piDirname(__filename);",
      ].join("\n"),
    },
  });
  for (const file of outputFiles) writeBuildOutput(file.path, file.contents);
  const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
  console.log(`[build-extensions] ${entry} -> ${path.relative(ROOT, outFile)} (${sizeKb} KB)`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const entry of ENTRIES) {
    await buildOne(entry);
  }
}

main().catch((err) => {
  console.error("[build-extensions] failed:", err);
  process.exit(1);
});
