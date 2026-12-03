// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const command = fileURLToPath(
  new URL("./restore-devtools-diagnostics-fixture.mjs", import.meta.url),
);
const index = "3c596ae4ef0fd0a6b1b01f1b7a36978faa2f7579872ff1eb73f80f3f195615a7";
const packageSource =
  "tests/fixtures/devtools-9c17-bundle/release/plugin-candidates/diagnostics-0.1.4-candidate-02";
const receipt =
  "tests/fixtures/devtools-catalog-2026-10-18-9c17b7b91e84f1c7/package-receipts/com.zicode.devtools.diagnostics-0.1.4-verification.json";
const owned = [];

function fixture() {
  const scratch = resolve(".cache/task-scratch");
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "frozen-diagnostics-test-"));
  owned.push(root);
  const cache = join(root, "cache");
  const entry = join(cache, index);
  const output = join(root, "restore");
  const run = (target = output) => {
    const result = spawnSync(process.execPath, [command, cache, target, "--offline"], {
      encoding: "utf8",
      env: { ...process.env, PATH: "" },
      windowsHide: true,
    });
    if (result.error) throw result.error;
    return { status: result.status, result: JSON.parse(result.stdout || result.stderr) };
  };
  return { root, cache, entry, output, run };
}

afterEach(() => {
  for (const root of owned.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("restores the pinned verified package twice with no Git executable and preserves an existing output", () => {
  const f = fixture();
  mkdirSync(f.entry, { recursive: true });
  cpSync(packageSource, join(f.entry, "package"), { recursive: true });
  copyFileSync(receipt, join(f.entry, "verification.json"));
  expect(f.run()).toMatchObject({
    status: 0,
    result: { fileCount: 653, logicalBytes: 5_565_367, indexSha256: index },
  });
  expect(f.run(join(f.root, "second"))).toMatchObject({
    status: 0,
    result: { indexSha256: index },
  });
  expect(f.run()).toMatchObject({ status: 1, result: { code: "fixture_output_exists" } });
  expect(readFileSync(join(f.output, "verification.json"))).toEqual(readFileSync(receipt));
  expect(readdirSync(f.cache)).toEqual([index]);
}, 30_000);

it("refuses missing, incomplete, forged, and modified caches without publishing output", () => {
  const f = fixture();
  expect(f.run()).toMatchObject({ status: 1, result: { code: "fixture_cache_missing" } });
  expect(f.run(join(f.cache, "inside"))).toMatchObject({
    status: 1,
    result: { code: "fixture_paths_overlap" },
  });
  expect(existsSync(f.cache)).toBe(false);
  mkdirSync(f.entry, { recursive: true });
  expect(f.run()).toMatchObject({ status: 1, result: { code: "fixture_cache_incomplete" } });
  cpSync(packageSource, join(f.entry, "package"), { recursive: true });
  const forged = readFileSync(receipt);
  forged[forged.length - 1] ^= 1;
  writeFileSync(join(f.entry, "verification.json"), forged);
  expect(f.run()).toMatchObject({ status: 1, result: { code: "fixture_receipt_digest_mismatch" } });
  copyFileSync(receipt, join(f.entry, "verification.json"));
  const wasm = join(f.entry, "package", "runtime", "tools.wasm");
  const changed = readFileSync(wasm);
  changed[changed.length - 1] ^= 1;
  writeFileSync(wasm, changed);
  expect(f.run()).toMatchObject({ status: 1, result: { code: "package_digest_mismatch" } });
  expect(existsSync(f.output)).toBe(false);
  expect(readdirSync(f.root)).toEqual(["cache"]);
  expect(readFileSync(wasm)).toEqual(changed);
}, 30_000);
