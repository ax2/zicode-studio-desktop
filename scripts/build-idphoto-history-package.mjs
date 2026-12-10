#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const output = process.argv[2];
if (!output) throw new Error("Specify a new ID Photo history package directory");
const root = resolve(import.meta.dirname, "..");
const read = async (file) => (await readFile(resolve(root, file), "utf8")).replace(/\r\n/g, "\n");
const { outputFiles } = await build({
  absWorkingDir: root,
  entryPoints: ["packages/idphoto-history-view/view.tsx"],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  alias: { i18n: resolve(root, "packages/idphoto-history-view/i18n.ts") },
  legalComments: "inline",
});
const styles = await Promise.all(["public/style-theme.css", "public/design-system.css", "public/native/plugins/idphoto-app.css"].map(read));
const bundle = outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ID Photo History</title>
<style>${styles.join("\n")}</style>
</head>
<body>
<main id="idphoto-history"></main>
<script>${bundle}</script>
</body>
</html>
`;
const target = resolve(output);
await mkdir(target);
await mkdir(resolve(target, "views"));
await writeFile(resolve(target, "plugin.json"), await read("packages/idphoto-history-view/plugin.json"));
await writeFile(resolve(target, "views/main.html"), html);
console.log(`Built ID Photo history package at ${target}`);
