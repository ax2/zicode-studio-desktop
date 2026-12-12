import { createHash } from "node:crypto";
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

// Check both reviewed files before creating an installable directory. The
// Host independently verifies the entire directory when it opens the View.
const manifest = await readPackageText("packages/watch-view/plugin.json");
const reviewed = [
  ["plugin.json", manifest, "55ebf70667b10ff0497382e3884034f3decb5683a792cc6c87f437c17ef92ef5"],
  ["views/main.html", html, "2a89137df58bb2709df69fff744b8cbff4d3099748e6c2f3bc351265a1bcb721"],
];
for (const [name, contents, expected] of reviewed) {
  if (createHash("sha256").update(contents).digest("hex") !== expected) {
    throw new Error(`Web Watch 1.0.0: ${name} differs from the approved package. Check the pinned inputs and dependencies.`);
  }
}

const target = resolve(out);
await mkdir(target);
await mkdir(resolve(target, "views"));
for (const [name, contents] of reviewed) await writeFile(resolve(target, name), contents);
console.log(`Built Web Watch View at ${target}`);
