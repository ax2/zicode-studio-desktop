import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { detachedFixtureFor, resolveDetachedFixture } from "./devtools-detached-fixtures.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const receipt = JSON.parse(await readFile(new URL(
  "../tests/fixtures/devtools-catalog-2026-10-18-9c17b7b91e84f1c7-verification.json",
  import.meta.url,
), "utf8"));
const paths = {};
for (const entry of receipt.packages) {
  const fixture = detachedFixtureFor(entry);
  if (!fixture) throw Error(`Unknown frozen registry fixture: ${entry.packageId}`);
  const result = await resolveDetachedFixture(root, fixture, {
    fetchMissing: process.env.GITHUB_ACTIONS === "true",
  });
  paths[entry.packageId] = result.packageDirectory;
}
process.stdout.write(JSON.stringify(paths));
