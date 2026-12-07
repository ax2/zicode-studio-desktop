import { mkdtempSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { pruneReactOutputs } from "./prune-react-outputs.cjs";

it("removes retired generated scripts and styles only after a successful build", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "zicode-react-prune-"));
  try {
    const active = path.join(dir, "active.js");
    const style = path.join(dir, "active.css");
    writeFileSync(active, "current");
    writeFileSync(style, "current css");
    writeFileSync(path.join(dir, "old.js"), "stale");
    writeFileSync(path.join(dir, "old.css"), "stale css");
    writeFileSync(path.join(dir, "unrelated.txt"), "preserved");
    mkdirSync(path.join(dir, "nested"));
    writeFileSync(path.join(dir, "nested", "old.js"), "preserved nested file");
    pruneReactOutputs(dir, [active, style]);
    expect(readFileSync(active, "utf8")).toBe("current");
    expect(readFileSync(style, "utf8")).toBe("current css");
    expect(() => readFileSync(path.join(dir, "old.js"))).toThrow();
    expect(() => readFileSync(path.join(dir, "old.css"))).toThrow();
    expect(readFileSync(path.join(dir, "unrelated.txt"), "utf8")).toBe("preserved");
    expect(readFileSync(path.join(dir, "nested", "old.js"), "utf8")).toBe("preserved nested file");
  } finally {
    for (const file of ["active.js", "active.css", "old.js", "old.css", "unrelated.txt", "nested/old.js"]) {
      rmSync(path.join(dir, file), { force: true });
    }
    rmdirSync(path.join(dir, "nested"));
    rmdirSync(dir);
  }
});
