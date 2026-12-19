// @vitest-environment node
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const dependencies = fileURLToPath(new URL("../node_modules", import.meta.url));

it("keeps the previous frontend bundles when a feature fails to compile", () => {
  const base = fs.realpathSync(tmpdir());
  const root = fs.mkdtempSync(path.join(base, "studio-react-build-"));
  const scripts = path.join(root, "scripts");
  const frontend = path.join(root, "frontend", "src");
  const feature = path.join(frontend, "features", "fixture", "index.ts");
  const output = path.join(root, "public", "native", "react");
  const read = (name) => fs.readFileSync(path.join(output, name), "utf8");
  const build = () => spawnSync(process.execPath, [path.join(scripts, "build-react.js")], {
    cwd: root,
    env: { ...process.env, NODE_PATH: dependencies },
    encoding: "utf8",
    windowsHide: true,
  });
  try {
    for (const dir of [scripts, path.dirname(feature), output]) fs.mkdirSync(dir, { recursive: true });
    for (const name of ["build-react.js", "write-build-output.cjs", "prune-react-outputs.cjs"]) {
      fs.copyFileSync(new URL(name, import.meta.url), path.join(scripts, name));
    }
    fs.writeFileSync(path.join(scripts, "react-feature-entries.cjs"), 'module.exports = { fixture: "fixture/index.ts" };');
    fs.writeFileSync(path.join(frontend, "vendor.ts"), 'export const generation = "new vendor";');
    fs.writeFileSync(feature, "export const invalid = ;");
    fs.writeFileSync(path.join(output, "vendor.js"), "previous vendor");
    fs.writeFileSync(path.join(output, "fixture.js"), "previous feature");
    fs.writeFileSync(path.join(output, "retired.js"), "previous retired resource");

    const failed = build();
    expect(failed.error).toBeUndefined();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("Unexpected");
    expect(read("vendor.js")).toBe("previous vendor");
    expect(read("fixture.js")).toBe("previous feature");
    expect(read("retired.js")).toBe("previous retired resource");

    fs.writeFileSync(feature, 'import { useImperativeHandle } from "react"; export const hook = useImperativeHandle;');
    const missing = build();
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("useImperativeHandle");
    expect(read("vendor.js")).toBe("previous vendor");
    expect(read("fixture.js")).toBe("previous feature");

    fs.writeFileSync(feature, 'export const generation = "new feature";');
    const succeeded = build();
    expect(succeeded.status, succeeded.stderr).toBe(0);
    expect(read("vendor.js")).toContain("new vendor");
    expect(read("fixture.js")).toContain("new feature");
    expect(fs.readdirSync(output).sort()).toEqual(["fixture.js", "vendor.js"]);
  } finally {
    if (path.dirname(fs.realpathSync(root)) === base) fs.rmSync(root, { recursive: true });
  }
});
