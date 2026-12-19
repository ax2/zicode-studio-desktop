#!/usr/bin/env node
// Incremental React migration build (esbuild).
//
// Two passes:
//   1. vendor.ts bundles React/ReactDOM once into public/native/react/vendor.js,
//      mapped by the index.html import map.
//   2. each migrated feature (frontend/src/features/<name>/index.ts) bundles to
//      public/native/react/<name>.js with React externalized to the vendor copy.
const { build } = require("esbuild");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { writeBuildOutput } = require("./write-build-output.cjs");
const { pruneReactOutputs } = require("./prune-react-outputs.cjs");

const featureEntries = require("./react-feature-entries.cjs");

const root = path.resolve(__dirname, "..");
const outdir = path.join(root, "public", "native", "react");
const sharedExternal = [
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "i18n",
  "themes",
];

async function bundle(options) {
  const { outputFiles } = await build({ ...options, write: false });
  return outputFiles;
}

async function run() {
  const vendorOutputs = await bundle({
    entryPoints: { vendor: path.join(root, "frontend/src/vendor.ts") },
    outdir,
    bundle: true,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    minify: true,
    logLevel: "info",
  });
  const featureOutputs = await bundle({
    entryPoints: Object.fromEntries(Object.entries(featureEntries).map(([name, entry]) =>
      [name, path.join(root, "frontend/src/features", entry)])),
    outdir,
    bundle: true,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    external: sharedExternal,
    // This trusted parent controller dynamically imports the compiled tool form.
    // Keep it as a runtime module so generated output never becomes bundle input.
    plugins: [{
      name: "shared-runtime-modules",
      setup(builder) {
        // Legacy helpers imported by React must share the shell's locale and dictionary.
        builder.onResolve({ filter: /i18n\.js$/ }, ({ path: specifier, resolveDir }) =>
          path.resolve(resolveDir, specifier) === path.join(root, "public", "i18n.js")
            ? { path: "../../i18n.js", external: true }
            : undefined,
        );
        // Read-only previews share the renderer already shipped with the app.
        builder.onResolve({ filter: /public\/ui\/markdown\.js$/ }, ({ importer }) =>
          path.basename(importer) === "ReadOnlyMarkdown.tsx"
            ? { path: "../../ui/markdown.js", external: true }
            : undefined,
        );
        builder.onResolve({ filter: /directory-resource-runner\.js$/ }, () => ({
          path: "../plugins/directory-resource-runner.js", external: true,
        }));
      },
    }],
    minify: true,
    logLevel: "info",
  });
  // A failed feature build must leave the previous vendor bundle in place.
  const outputs = [...vendorOutputs, ...featureOutputs];
  // Link the emitted modules against the same React entry as the WebView.
  // Catch missing named exports before replacing any working runtime files.
  const files = new Map(outputs.map(file => [file.path, file.contents]));
  await build({
    entryPoints: featureOutputs.map(file => file.path).filter(name => name.endsWith(".js")),
    splitting: true,
    outdir,
    bundle: true,
    format: "esm",
    write: false,
    plugins: [{
      name: "check-react-exports",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, ({ path: specifier, kind }) => {
          if (kind === "entry-point") return { path: specifier };
          if (specifier === "react" || specifier.startsWith("react/") ||
              specifier === "react-dom" || specifier.startsWith("react-dom/")) {
            return { path: vendorOutputs[0].path };
          }
          return { path: specifier, external: true };
        });
        builder.onLoad({ filter: /.*/ }, ({ path: name }) => ({ contents: files.get(name) }));
      },
    }],
  });
  mkdirSync(outdir, { recursive: true });
  for (const file of outputs) writeBuildOutput(file.path, file.contents);
  pruneReactOutputs(outdir, outputs.map((file) => file.path));
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
