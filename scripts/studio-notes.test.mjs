import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { decode, verify } from "./studio-notes.mjs";

const app = verify();
function check(data, digest) {
  const bytes = Buffer.from(JSON.stringify(data) + "\n");
  return decode(bytes, digest ?? createHash("sha256").update(bytes).digest("hex"));
}

test("desktop source matches the canonical published package", () => {
  assert.deepEqual(check(app), app);
});
test("rejects corrupted, mismatched and incomplete publications", () => {
  assert.throws(() => check(app, "0".repeat(64)), /digest/);
  for (const override of [{ id: "com.zicode.blog" }, { sdk: "0.0.0" }, { version: "latest" },
    { revision: "main" }, { files: {} }]) {
    assert.throws(() => check({ ...app, ...override }));
  }
});
test("allows flat notes sync test fixtures without accepting arbitrary dotted paths", () => {
  for (const name of ["task","conflicts"]) {
    const path = "src/notes-sync-" + name + ".fixture.ts";
    const files = { ...app.files, [path]: "export {};" };
    const sorted = Object.fromEntries(Object.keys(files).sort().map(key => [key,files[key]]));
    assert.equal(check({ ...app, files:sorted }).files[path],"export {};");
  }
});
test("never maps incoming source to arbitrary Host files or case aliases", () => {
  for (const key of ["../package.json", "src/../main.ts", "src/INDEX.ts",
    "src/notes-sync-task.fixture.js", "src/notes-sync-../main.fixture.ts", "src/config.js", "native/src/main.rs", "native/src/site.rs", "blog.css", "src/test.ts:other"]) {
    assert.throws(() => check({ ...app, files: { ...app.files, [key]: "invalid" } }),
      /Unexpected notes path|Duplicate path/);
  }
});
