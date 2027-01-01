// Only the explicit local sync command imports the package decoders. Never run
// downloaded app code during pin selection or write to a generated source tree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { sourceApp } from "./studio-app.mjs";
import { decode } from "./studio-sdk.mjs";
import { downloadPinnedSource } from "./studio-pinned-source.mjs";

function verifyPackage({name, next}) {
  if (name === "sdk") decode(next, downloadPinnedSource(name, next));
  else sourceApp(name).downloadPinned(next);
}

function clean(files) {
  const status = execFileSync("git", ["status", "--porcelain=v1", "--", ...files], {encoding: "utf8"});
  assert(!status.trim(), "Save local Studio lock edits before synchronizing releases");
}

export function syncSources(rows, {read, verify = verifyPackage, write = writeFileSync, check = clean}) {
  const changes = rows.filter(row => row.changed);
  if (!changes.length) return;
  check(rows.map(row => row.file));
  for (const row of changes) verify(row);
  for (const row of rows) assert.equal(read(row.file), row.raw, "Lock changed during verification: " + row.file);
  const written = [];
  try {
    for (const {file, next, raw} of changes) {
      const data = JSON.stringify(next, null, 2) + "\n";
      assert.equal(read(file), raw, "Concurrent edit: " + file);
      write(file, data);
      written.push({file, raw, data});
    }
  } catch (error) {
    for (const {file, raw, data} of written.reverse()) {
      if (read(file) === data) write(file, raw);
    }
    throw error;
  }
  console.log("Run bun run apps:restore and bun run apps:verify, review the diff, then commit the verified locks.");
}
