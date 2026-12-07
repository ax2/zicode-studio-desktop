import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const out = process.argv[2];
if (!out) throw new Error("Specify a new output directory");
const root = resolve(import.meta.dirname, "..");

// Package content is trusted by digest, so Windows checkout line endings must not change it.
async function readPackageText(relativePath) {
  return (await readFile(resolve(root, relativePath), "utf8")).replace(/\r\n/g, "\n");
}
const result = await build({
  entryPoints: [resolve(root, "packages/habits-view/view.ts")],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  alias: { i18n: resolve(root, "packages/habits-view/i18n.ts") },
  legalComments: "inline",
});
const css = await readPackageText("public/native/plugins/habits-app.css");
const base = await readPackageText("packages/habits-view/base.css");
const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const target = resolve(out);
await mkdir(target, { recursive: false });
await mkdir(resolve(target, "views"));
await writeFile(
  resolve(target, "plugin.json"),
  await readPackageText("packages/habits-view/plugin.json"),
);
await writeFile(
  resolve(target, "views/main.html"),
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${base}\n${css}</style></head><body><main id="habits-root"></main><script>${js}</script></body></html>`,
);
console.log(`Built Habits View at ${target}`);
