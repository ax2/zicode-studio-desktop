// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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
import {
  agentAssistFixture,
  detachedFixtureFor,
  diagnosticsFixture,
  inspectFixture,
  inspectStrictFixture,
  jsonObjectFixture,
  springActuatorFixture,
  textFixture,
  resolveDetachedFixture,
  traceFixture,
  transformsFixture,
  urlTextResourceFixture,
} from "./devtools-detached-fixtures.mjs";
import {
  resolveDiagnosticsFixture,
  restoreVerifiedFixture,
} from "./restore-devtools-diagnostics-fixture.mjs";

const command = fileURLToPath(
  new URL("./restore-devtools-diagnostics-fixture.mjs", import.meta.url),
);
const owned = [];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture() {
  const scratch = resolve(".cache/task-scratch");
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "frozen-diagnostics-test-"));
  owned.push(root);
  const cache = join(root, "cache");
  const wasmBytes = Buffer.from("synthetic diagnosis");
  const files = [{ path: "tools.wasm", size: wasmBytes.length, sha256: hash(wasmBytes) }];
  const index = hash(JSON.stringify(files));
  const receipt = Buffer.from(
    JSON.stringify({
      directoryIndexSha256: index,
      directoryIndexEncoding: {
        hash: "SHA-256",
        encoding: "UTF-8",
        content: "files array in listed order",
        objectKeyOrder: ["path", "size", "sha256"],
        ensureAscii: false,
        separators: [",", ":"],
        trailingNewline: false,
      },
      files,
    }),
  );
  const definition = {
    commit: "synthetic",
    indexSha256: index,
    receiptSha256: hash(receipt),
    receiptBytes: receipt.length,
    fileCount: files.length,
    logicalBytes: wasmBytes.length,
    acquire: () => {
      throw Error("fixture_fetch_unexpected");
    },
  };
  const entry = join(cache, index);
  const output = join(root, "restore");
  const seed = () => {
    mkdirSync(join(entry, "package"), { recursive: true });
    writeFileSync(join(entry, "package", "tools.wasm"), wasmBytes);
    writeFileSync(join(entry, "verification.json"), receipt);
  };
  const run = (target = output) => restoreVerifiedFixture(cache, target, true, definition);
  return { root, cache, entry, index, output, receipt, seed, run };
}

afterEach(() => {
  for (const root of owned.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("restores a verified package twice without fetching and preserves an existing output", async () => {
  const f = fixture();
  f.seed();
  await expect(f.run()).resolves.toMatchObject({ fileCount: 1, indexSha256: f.index });
  await expect(f.run(join(f.root, "second"))).resolves.toMatchObject({ indexSha256: f.index });
  await expect(f.run()).rejects.toThrow("fixture_output_exists");
  expect(readFileSync(join(f.output, "verification.json"))).toEqual(f.receipt);
  expect(readdirSync(f.cache)).toEqual([f.index]);
});

it("refuses missing, incomplete, forged, and modified caches without publishing output", async () => {
  const f = fixture();
  await expect(f.run()).rejects.toThrow("fixture_cache_missing");
  await expect(f.run(join(f.cache, "inside"))).rejects.toThrow("fixture_paths_overlap");
  expect(existsSync(f.cache)).toBe(false);
  mkdirSync(f.entry, { recursive: true });
  await expect(f.run()).rejects.toThrow("fixture_cache_incomplete");
  f.seed();
  const forged = Buffer.from(f.receipt);
  forged[forged.length - 1] ^= 1;
  writeFileSync(join(f.entry, "verification.json"), forged);
  await expect(f.run()).rejects.toThrow("fixture_receipt_digest_mismatch");
  writeFileSync(join(f.entry, "verification.json"), f.receipt);
  const wasm = join(f.entry, "package", "tools.wasm");
  const changed = readFileSync(wasm);
  changed[changed.length - 1] ^= 1;
  writeFileSync(wasm, changed);
  await expect(f.run()).rejects.toThrow("package_digest_mismatch");
  expect(existsSync(f.output)).toBe(false);
  expect(readdirSync(f.root)).toEqual(["cache"]);
  expect(readFileSync(wasm)).toEqual(changed);
});

it("keeps the normal CLI offline and tells an offline verifier how to prepare the missing package", async () => {
  const f = fixture();
  const result = spawnSync(process.execPath, [command, f.cache, f.output, "--offline"], {
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
    windowsHide: true,
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toEqual({ restored: false, code: "fixture_cache_missing" });
  await expect(
    resolveDiagnosticsFixture(f.root, {
      fetchMissing: true,
      env: { ZICODE_DEVTOOLS_FIXTURES_OFFLINE: "1" },
    }),
  ).rejects.toThrow("scripts/restore-devtools-diagnostics-fixture.mjs");
  expect(readdirSync(f.root)).toEqual([]);
});

it("resolves the nine registry fixtures with the original Inspect 0.1.2 identity", () => {
  const receipt = JSON.parse(readFileSync(
    "tests/fixtures/devtools-catalog-2026-10-18-9c17b7b91e84f1c7-verification.json",
    "utf8",
  ));
  expect(receipt.packages).toHaveLength(9);
  for (const entry of receipt.packages) {
    const fixture = detachedFixtureFor(entry);
    expect(fixture).toMatchObject({
      packageId: entry.packageId,
      version: entry.packageVersion,
      indexSha256: entry.directoryIndexSha256,
    });
  }
  const inspect = receipt.packages.find(entry => entry.packageId === "com.zicode.devtools.inspect");
  expect(inspect.packageVersion).toBe("0.1.2");
  expect(detachedFixtureFor(inspect)).toBe(inspectFixture);
  expect(detachedFixtureFor({ ...inspect, packageVersion: "0.1.4" })).toBeUndefined();
  expect(detachedFixtureFor({
    packageId: inspectStrictFixture.packageId,
    packageVersion: inspectStrictFixture.version,
    directoryIndexSha256: inspectStrictFixture.indexSha256,
  })).toBe(inspectStrictFixture);
});

it.each([transformsFixture, traceFixture, jsonObjectFixture, springActuatorFixture, inspectFixture, inspectStrictFixture, agentAssistFixture, textFixture, urlTextResourceFixture])("gives $name its own frozen receipt and offline recovery command", async (definition) => {
  const f = fixture();
  const entry = {
    packageId: definition.packageId,
    packageVersion: definition.version,
    directoryIndexSha256: definition.indexSha256,
  };
  expect(detachedFixtureFor(entry)).toBe(definition);
  expect(
    detachedFixtureFor({ ...entry, directoryIndexSha256: diagnosticsFixture.indexSha256 }),
  ).toBeUndefined();
  expect(detachedFixtureFor({ ...entry, packageVersion: "0.1.0" })).toBeUndefined();
  const script = `./restore-devtools-${definition.name}-fixture.mjs`;
  const recover = fileURLToPath(
    new URL(script, import.meta.url),
  );
  const result = spawnSync(process.execPath, [recover, f.cache, f.output, "--offline"], {
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
    windowsHide: true,
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toEqual({ restored: false, code: "fixture_cache_missing" });
  await expect(
    resolveDetachedFixture(f.root, definition, {
      fetchMissing: true,
      env: { ZICODE_DEVTOOLS_FIXTURES_OFFLINE: "1" },
    }),
  ).rejects.toThrow(`scripts/restore-devtools-${definition.name}-fixture.mjs`);
  expect(readdirSync(f.root)).toEqual([]);
});
