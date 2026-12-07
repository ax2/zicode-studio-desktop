const { readdirSync, unlinkSync } = require("node:fs");
const path = require("node:path");

// This directory is exclusively generated React output, not application source.
// Never follow links or touch subdirectories and non-bundle files.
function pruneReactOutputs(outdir, outputs) {
  const expected = new Set(outputs.map((file) => path.resolve(file)));
  for (const entry of readdirSync(outdir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(js|css)$/.test(entry.name)) continue;
    const file = path.resolve(outdir, entry.name);
    if (!expected.has(file)) unlinkSync(file);
  }
}

module.exports = { pruneReactOutputs };
