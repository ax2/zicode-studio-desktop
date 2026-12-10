import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { build } from "esbuild";

const out = process.argv[2];
if (!out) throw new Error("Specify a new output directory");
const root = resolve(import.meta.dirname, "..");

// Normalize checkout line endings so the Host can pin the same content on Windows.
async function readPackageText(path) {
  return (await readFile(resolve(root, path), "utf8")).replace(/\r\n/g, "\n");
}

const { outputFiles } = await build({
  absWorkingDir: root,
  nodePaths: (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean),
  entryPoints: ["packages/watch-view/view.ts"],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  alias: { i18n: resolve(root, "packages/watch-view/i18n.ts") },
  legalComments: "inline",
});

const styles = await Promise.all(
  [
    "public/style-theme.css",
    "public/design-system.css",
    "packages/watch-view/base.css",
    "public/native/plugins/watch-app.css",
  ].map(readPackageText),
);
const js = outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Web Watch</title>
<style>${styles.join("\n")}</style>
</head>
<body>
<main id="watch-root"></main>
<dialog id="watch-confirm" aria-labelledby="watch-confirm-message">
  <p id="watch-confirm-message"></p>
  <div class="watch-confirm-actions">
    <button type="button" class="ui-button" data-watch-cancel></button>
    <button type="button" class="ui-button ui-button--danger" data-watch-delete></button>
  </div>
</dialog>
<script>${js}</script>
</body>
</html>
`;

const target = resolve(out);
await mkdir(target);
await mkdir(resolve(target, "views"));
await writeFile(
  resolve(target, "plugin.json"),
  await readPackageText("packages/watch-view/plugin.json"),
);
await writeFile(resolve(target, "views/main.html"), html);
console.log(`Built Web Watch View at ${target}`);
