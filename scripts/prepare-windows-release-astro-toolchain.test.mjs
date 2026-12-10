import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";

const directory = dirname(fileURLToPath(import.meta.url));
const script = join(directory, "prepare-windows-release-astro-toolchain.ps1");
const fixture = join(directory, "fixtures/windows-release-astro");
const packageJson = join(fixture, "package.json");
const production = readFileSync(join(directory, "../src-tauri/src/blog_workspace/astro_build.rs"), "utf8");

test("the frozen lock matches production and pins the Astro archive", () => {
  const lock = readFileSync(join(fixture, "bun.lock"));
  const lockPin = /^const LOCK: &str = "([a-f0-9]{64})";\r?$/m.exec(production)?.[1];
  assert.equal(createHash("sha256").update(lock).digest("hex"),
    lockPin);
  const manifest = JSON.parse(readFileSync(packageJson, "utf8"));
  assert.deepEqual(manifest.dependencies, { astro: "file:tool/astro-5.16.6.tgz" });
  assert.equal(manifest.name, "zicode-owned-astro-fixture");
  assert.match(lock.toString("utf8"), /"astro": "file:tool\/astro-5\.16\.6\.tgz"/);
  const archivePin = /"astro": \["astro@tool\/astro-5\.16\.6\.tgz", [^\n]+, "sha512-([A-Za-z0-9+/=]+)"\],/.exec(lock.toString("utf8"))?.[1];
  assert.ok(archivePin);
  assert.ok(readFileSync(script, "utf8").includes(Buffer.from(archivePin, "base64").toString("hex")));
  assert.equal(readFileSync(join(fixture, ".gitattributes"), "utf8").trim(), "bun.lock -text");
});

function prepare(args) {
  const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", script, ...args], {
    encoding: "utf8", windowsHide: true,
  });
  if (result.error) throw result.error;
  return { error: stripVTControlCharacters(result.stderr), exitCode: result.status };
}

const windows = process.platform === "win32";
test("an existing destination is rejected before accessing the supplied runtime", { skip: !windows }, () => {
  const result = prepare(["-Destination", fixture, "-Bun", packageJson]);
  assert.equal(result.exitCode, 1);
  assert.match(result.error, /The destination must be new/);
});

test("a wrong Bun digest cannot execute or create the fixture destination", { skip: !windows }, () => {
  const fresh = join(tmpdir(), `studio-astro-invalid-${randomUUID()}`);
  const result = prepare(["-Destination", fresh, "-Bun", packageJson]);
  assert.equal(result.exitCode, 1);
  assert.match(result.error, /Locked Astro fixture integrity failure/);
  assert.equal(existsSync(fresh), false);
});

test("a relative destination is rejected before accessing the supplied runtime", { skip: !windows }, () => {
  const fresh = `studio-astro-relative-${randomUUID()}`;
  const result = prepare(["-Destination", fresh, "-Bun", packageJson]);
  assert.equal(result.exitCode, 1);
  assert.match(result.error, /Use an absolute destination/);
  assert.equal(existsSync(fresh), false);
});
