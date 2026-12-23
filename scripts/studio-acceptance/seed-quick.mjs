// Two disposable, permission-free, local plugins with the same name and capability.
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

const [root] = process.argv.slice(2);
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true" ||
    process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    process.env.STUDIO_RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.GITHUB_REPOSITORY !== "ax2/zicode-studio-desktop" ||
    !process.env.RUNNER_TEMP || resolve(root) !== join(process.env.RUNNER_TEMP, "studio-check-quick", "fixture")) {
  throw Error("Use only on a disposable Studio Windows runner");
}
const hash = value => createHash("sha256").update(value).digest("hex");
const receipt = {};
await mkdir(root);
for (const source of ["alpha", "beta"]) {
  const plugin = join(root, source);
  await mkdir(plugin);
  await mkdir(join(plugin, "runtime"));
  const tools = [{ id: "fixture.format", title: "Studio Format 1375" }];
  if (source === "alpha") tools.push({ id: "fixture.lines", title: "Studio Multi\nLine 1496" });
  const manifest = JSON.stringify({
    schemaVersion: 1, name: "Studio Quick Fixture", id: "com.zicode.quick-" + source, publisher: "zicode",
    version: "0.1.0", description: "Synthetic quick tools for the installed Studio",
    runtime: { worker: "runtime/worker.js" },
    contributes: { capabilities: tools.map(tool => ({ ...tool, inputSchema: {
      type: "object", properties: { text: { type: "string", maxLength: 512 } },
      required: ["text"], additionalProperties: false,
    } })) },
    permissions: { required: [], optional: [] },
  }, null, 2);
  const worker = tools.map(({id}) =>
    "zicode.capabilities.register('" + id + "', input => ({ source: '" + source + "', text: input.text }));").join("\n");
  await writeFile(join(plugin, "plugin.json"), manifest, { flag: "wx" });
  await writeFile(join(plugin, "runtime", "worker.js"), worker, { flag: "wx" });
  receipt[source] = { manifest: hash(manifest), worker: hash(worker) };
}
await writeFile(join(root, "receipt.json"), JSON.stringify(receipt), { flag: "wx" });
console.log("Two synthetic quick-tool fixtures", receipt);
