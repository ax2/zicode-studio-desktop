// @vitest-environment node
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { writeBuildOutput } from "./write-build-output.cjs";

it("creates missing bundles, keeps unchanged bytes and their mtime, and writes a changed bundle", () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "studio-build-output-"));
  try {
    const destination = path.join(root, "entry.js");
    const original = new Uint8Array([0, 1, 2]);
    writeBuildOutput(destination, original);
    expect(fs.readFileSync(destination)).toEqual(Buffer.from(original));

    const past = new Date("2020-01-01T00:00:00.000Z");
    fs.utimesSync(destination, past, past);
    const oldMtime = fs.statSync(destination).mtimeMs;
    writeBuildOutput(destination, new Uint8Array(original));
    expect(fs.statSync(destination).mtimeMs).toBe(oldMtime);

    const changed = Buffer.from([0, 1, 3]);
    writeBuildOutput(destination, changed);
    expect(fs.readFileSync(destination)).toEqual(changed);
    expect(fs.statSync(destination).mtimeMs).toBeGreaterThan(oldMtime);
  } finally {
    fs.rmSync(path.join(root, "entry.js"), { force: true });
    fs.rmdirSync(root);
  }
});

it.each([false, true])("keeps the installed bytes intact during Windows contention (permanent: %s)", (permanent) => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "studio-build-publish-"));
  const destination = path.join(root, "entry.js");
  const original = Buffer.from("complete previous bundle");
  const revision = Buffer.from("complete new bundle");
  fs.writeFileSync(destination, original);
  const readInstalled = () => fs.readFileSync(destination);
  const wait = vi.fn();
  const renameSync = vi.fn((source, target) => {
    expect(readInstalled()).toEqual(original);
    if (permanent || renameSync.mock.calls.length === 1) {
      throw Object.assign(new Error("destination is open"), { code: "EPERM" });
    }
    fs.renameSync(source, target);
  });
  const module = { exports: {} };
  try {
    runInNewContext(fs.readFileSync(new URL("./write-build-output.cjs", import.meta.url), "utf8"), {
      module,
      process: { platform: "win32" },
      Atomics: { wait },
      require(name) {
        if (name === "node:crypto") return { randomUUID: () => "owned-test-file" };
        if (name === "node:fs") return {
          ...fs,
          renameSync,
          writeFileSync(descriptor, data) {
            fs.writeFileSync(descriptor, data);
            expect(readInstalled()).toEqual(original);
          },
        };
        throw new Error(`Unexpected module ${name}`);
      },
    });
    const publish = () => module.exports.writeBuildOutput(destination, revision);
    if (permanent) expect(publish).toThrow("destination is open");
    else expect(publish).not.toThrow();
    expect(readInstalled()).toEqual(permanent ? original : revision);
    expect(wait).toHaveBeenCalledTimes(permanent ? 6 : 1);
    expect(fs.readdirSync(root)).toEqual(["entry.js"]);
  } finally {
    fs.rmSync(destination, { force: true });
    fs.rmdirSync(root);
  }
});
