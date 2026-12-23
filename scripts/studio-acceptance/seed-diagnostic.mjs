// Synthetic local plugin for the installed Studio. It cannot request permissions.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const [root] = process.argv.slice(2);
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true" ||
    process.env.STUDIO_RUNNER_ENVIRONMENT !== "github-hosted" || process.env.GITHUB_REPOSITORY !== "ax2/zicode-studio-desktop" ||
    !process.env.RUNNER_TEMP || !["diagnostic", "result"].some(id =>
      join(process.env.RUNNER_TEMP, "studio-check-" + id, "fixture") === resolve(root))) {
  throw Error("Use only on disposable Studio Windows runner");
}

const manifest = {
  schemaVersion: 1, id: "com.zicode.studio-diagnostic", name: "Studio Acceptance 1382",
  description: "Synthetic diagnostic fixture", version: "0.1.0", publisher: "zicode",
  runtime: { worker: "runtime/worker.js" },
  contributes: {
    capabilities: ["Timeout", "Cancel", "Failure", "Echo"].map(name => ({
      id: "fixture." + name.toLowerCase(), title: "Studio " + name + " 1382",
      inputSchema: {
        type: "object", properties: { text: { type: "string", maxLength: 8192 } },
        required: ["text"], additionalProperties: false,
      },
    })),
  },
  permissions: { required: [], optional: [] },
};
const worker = `
// Longer than the production worker limit, bounded even if that limit changes.
function slow(input) {
  const start = Date.now();
  while (Date.now() - start < 11000) {}
  return { text: "RESULT-MARKER-1382 " + input.text };
}
zicode.capabilities.register("fixture.timeout", slow);
zicode.capabilities.register("fixture.cancel", slow);
zicode.capabilities.register("fixture.failure", input => { throw Error("ERROR-MARKER-1382 " + input.text); });
zicode.capabilities.register("fixture.echo", input => ({ text: input.text }));
`;

const source = join(root, "diagnostic");
await mkdir(root);
await mkdir(source);
await mkdir(join(source, "runtime"));
const hash = data => createHash("sha256").update(data).digest("hex");
const json = JSON.stringify(manifest, null, 2);
await writeFile(join(source, "plugin.json"), json, { flag: "wx" });
await writeFile(join(source, "runtime", "worker.js"), worker, { flag: "wx" });
const receipt = { manifest: hash(json), worker: hash(worker) };
await writeFile(join(root, "receipt.json"), JSON.stringify(receipt), { flag: "wx" });
console.log("Seeded synthetic local plugin", manifest.id, receipt);
