import { cp, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const { detachedFixtureFor, resolveDetachedFixture } = await import(
  pathToFileURL(resolve(root, "scripts/devtools-detached-fixtures.mjs")).href
);
const fixture = "tests/fixtures/devtools-catalog-2026-10-18-9c17b7b91e84f1c7";
const receipt = JSON.parse(await readFile(join(root, `${fixture}-verification.json`), "utf8"));
if (!Array.isArray(receipt.packages) || receipt.packages.length !== 9) {
  throw new Error("Expected nine packages in the frozen registry receipt");
}
const bundle = join(root, `${fixture}-package-bundle`);
await mkdir(bundle);
for (const entry of receipt.packages) {
  const pinned = detachedFixtureFor(entry);
  if (!pinned || pinned.packagePath !== entry.path) {
    throw new Error(`Unknown package layout in the frozen registry receipt: ${entry.packageId}`);
  }
  const { packageDirectory } = await resolveDetachedFixture(root, pinned, {
    fetchMissing: process.env.GITHUB_ACTIONS === "true",
  });
  await cp(packageDirectory, join(bundle, pinned.packagePath), {
    recursive: true, force: false, errorOnExist: true,
  });
  console.log(`Staged verified registry fixture ${pinned.packageId} ${pinned.version}`);
}
