import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hash } from "./studio-sdk.mjs";
import { restoreSdk } from "./studio-restore-sdk.mjs";

function fixture(t) {
  const scratch = ".cache/task-scratch";
  mkdirSync(scratch, { recursive: true });
  const parent = realpathSync(scratch);
  const root = mkdtempSync(join(parent, "sdk-restore-1781-"));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), parent);
    rmSync(root, { recursive: true, force: true });
  });
  const meta = { format: 1, id: "@zicode/studio-sdk", version: "1.2.3", contract: "1.0.0", revision: "a".repeat(40) };
  const files = {
    "core/index.ts": "export const sdk = true;\n",
    "core/package.json": JSON.stringify({ name: meta.id, version: meta.version, studioContract: meta.contract }),
  };
  const bytes = Buffer.from(JSON.stringify({ ...meta, files }) + "\n");
  const pin = { ...meta, sha256: hash(bytes) };
  const lock = join(root, "studio-sdk.lock.json");
  writeFileSync(lock, JSON.stringify(pin));
  writeFileSync(join(root, "studio-sdk.files.json"), JSON.stringify({ "sdk/index.ts": "core/index.ts" }));
  return {
    root, lock, pin, bytes, file: join(root, "sdk/index.ts"), archive: join(root, "offline.json"),
    cache: join(root, ".cache/studio-sdk", pin.sha256 + ".json"),
  };
}
const offline = () => assert.fail("Network request should never happen");

test("a verified SDK is installed once and the cache wins on later restores", t => {
  const { root, pin, file, cache, bytes } = fixture(t);
  const result = restoreSdk(root, undefined, (name, wanted) => {
    assert.equal(name, "sdk");
    assert.deepEqual(wanted, pin);
    return bytes;
  });
  assert.equal(result.changed, 1);
  assert.deepEqual(readFileSync(cache), bytes);
  assert.equal(restoreSdk(root, undefined, offline).changed, 0);
  writeFileSync(file, "my edits");
  assert.throws(() => restoreSdk(root, undefined, offline), /modified SDK file/);
  assert.equal(readFileSync(file, "utf8"), "my edits");
});

test("an offline archive never falls back to a network request, even on failure", t => {
  const { root, file, cache, archive, bytes } = fixture(t);
  writeFileSync(archive, "broken");
  assert.throws(() => restoreSdk(root, archive, offline), /digest mismatch/);
  assert(!existsSync(file) && !existsSync(cache));
  writeFileSync(archive, bytes);
  assert.equal(restoreSdk(root, archive, offline).changed, 1);
  writeFileSync(cache, "corrupt cache");
  assert.throws(() => restoreSdk(root, archive, offline), /digest mismatch/);
  assert.equal(readFileSync(cache, "utf8"), "corrupt cache");
});

test("a correct digest does not excuse a different source commit or an incompatible SDK contract", t => {
  const { root, file, cache, bytes, lock, pin } = fixture(t);
  writeFileSync(lock, JSON.stringify({ ...pin, revision: "b".repeat(40) }));
  assert.throws(() => restoreSdk(root, undefined, () => bytes), /identity mismatch/);
  writeFileSync(lock, JSON.stringify({ ...pin, contract: "2.0.0" }));
  assert.throws(() => restoreSdk(root, undefined, offline), /incompatible Studio SDK/);
  assert(!existsSync(file) && !existsSync(cache));
});
