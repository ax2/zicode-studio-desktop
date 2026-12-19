// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, mkdirSync, promises as fsPromises, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import staging from "./stage-local-resources.js";

it("replaces same-size stale UI files beside the EXE independently of prepared resources", async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-local-resources-"));
  try {
    const debug = join(root, "debug");
    for (const dir of ["ui","debug/public","debug/build/public"]) mkdirSync(join(root,dir),{recursive:true});
    const live = join(debug,"public/mail.js");
    const prepared = join(debug,"build/public/mail.js");
    writeFileSync(join(root,"ui/mail.js"), "new");
    writeFileSync(prepared, "new");
    writeFileSync(live, "old");
    expect(await staging.stageLocalResources(root,debug,{ui:"public"})).toBe(1);
    expect(readFileSync(live,"utf8")).toBe("new");
    expect(statSync(live,{bigint:true}).ino).not.toBe(statSync(prepared,{bigint:true}).ino);
    expect(await staging.stageLocalResources(root,debug,{ui:"public"})).toBe(0);
    writeFileSync(join(root,"ui/mail.js"),"latest");
    expect(await staging.stageLocalResources(root,debug,{ui:"public"})).toBe(1);
    expect(readFileSync(live,"utf8")).toBe("latest");
    expect(readFileSync(prepared,"utf8")).toBe("new");
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});


it("detaches legacy shared UI and extension links once while keeping large runtimes linked", async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-resource-isolation-"));
  try {
    const debug = join(root, "debug");
    const resources = { ui: "public", dist: "extensions", runtime: "pi" };
    for (const [source, target] of Object.entries(resources)) {
      const prepared = join(debug, "build", target);
      for (const dir of [join(root, source), prepared, join(debug, target)]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(root, source, "asset"), "current");
      writeFileSync(join(prepared, "asset"), "current");
      linkSync(join(prepared, "asset"), join(debug, target, "asset"));
    }
    expect(await staging.stageLocalResources(root, debug, resources)).toBe(2);
    expect(await staging.stageLocalResources(root, debug, resources)).toBe(0);
    for (const target of ["public", "extensions"]) {
      writeFileSync(join(debug, "build", target, "asset"), "another");
      expect(readFileSync(join(debug, target, "asset"), "utf8")).toBe("current");
    }
    expect(statSync(join(debug, "pi", "asset")).nlink).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function withLinkedCheckout(test) {
  const root = mkdtempSync(join(tmpdir(), "studio-runtime-worktree-"));
  try {
    const primary = join(root, "primary");
    const linked = join(root, "parallel checkout");
    mkdirSync(primary);
    const git = (...args) => execFileSync("git", args, { cwd: primary, stdio: "ignore", windowsHide: true });
    git("init", "--quiet");
    git("-c", "user.name=Runtime test", "-c", "user.email=runtime@example.invalid",
      "-c", `core.hooksPath=${join(root, "no-hooks")}`,
      "commit", "--allow-empty", "--no-gpg-sign", "--quiet", "-m", "Fixture");
    git("worktree", "add", "--quiet", "--detach", linked);
    const shared = join(primary, "src-tauri", "resources");
    const config = join(linked, "src-tauri");
    mkdirSync(shared, { recursive: true });
    mkdirSync(join(config, "resources"), { recursive: true });
    await test({ root, shared, config, debug: join(root, "debug") });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function linkRuntime(target, link) {
  symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

it("stages the primary checkout's shared runtimes without linking the runnable copy to the source", async () => {
  await withLinkedCheckout(async ({ shared, config, debug }) => {
    const resources = {};
    for (const name of ["pi", "portable-git", "webview2", "bun"]) {
      const directory = join(shared, name);
      mkdirSync(directory);
      writeFileSync(join(directory, "runtime.bin"), name);
      linkRuntime(directory, join(config, "resources", name));
      resources[`./resources/${name}`] = name;
    }
    expect(await staging.stageLocalResources(config, debug, resources)).toBe(4);
    expect(await staging.stageLocalResources(config, debug, resources)).toBe(0);
    const live = join(debug, "pi", "runtime.bin");
    writeFileSync(join(shared, "pi", "runtime.bin"), "updated");
    expect(readFileSync(live, "utf8")).toBe("pi");
    expect(await staging.stageLocalResources(config, debug, resources)).toBe(1);
    expect(readFileSync(live, "utf8")).toBe("updated");
  });
});

it("recognizes a linked checkout recorded through an alternate directory path", async () => {
  await withLinkedCheckout(async ({ root, shared, config, debug }) => {
    const checkout = dirname(config);
    const alias = join(root, "alternate checkout path");
    linkRuntime(checkout, alias);
    const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
      cwd: checkout, encoding: "utf8", windowsHide: true,
    }).trim();
    const aliasedGitFile = join(alias, ".git").replaceAll("\\", "/");
    writeFileSync(join(gitDir, "gitdir"), aliasedGitFile + "\n");

    const bun = join(shared, "bun");
    mkdirSync(bun);
    writeFileSync(join(bun, "runtime.bin"), "shared runtime");
    linkRuntime(bun, join(config, "resources", "bun"));
    expect(await staging.stageLocalResources(config, debug, { "./resources/bun": "bun" })).toBe(1);
    expect(readFileSync(join(debug, "bun", "runtime.bin"), "utf8")).toBe("shared runtime");
  });
});

it("rejects external runtime targets, linked frontend roots, and nested links", async () => {
  await withLinkedCheckout(async ({ root, shared, config, debug }) => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "private.txt"), "fixture");
    linkRuntime(outside, join(config, "resources", "bun"));
    await expect(staging.stageLocalResources(config, debug, { "./resources/bun": "bun" }))
      .rejects.toThrow("corresponding primary checkout directory");

    linkRuntime(outside, join(config, "..", "public"));
    await expect(staging.stageLocalResources(config, debug, { "../public": "public" }))
      .rejects.toThrow("Expected a regular resource file");

    const pi = join(shared, "pi");
    mkdirSync(pi);
    linkRuntime(outside, join(pi, "nested"));
    linkRuntime(pi, join(config, "resources", "pi"));
    await expect(staging.stageLocalResources(config, debug, { "./resources/pi": "pi" }))
      .rejects.toThrow("Expected a regular resource file");
    expect(existsSync(join(debug, "pi", "nested", "private.txt"))).toBe(false);
  });
});

it("repairs missing and same-size changed files across resource batches", async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-resource-batches-"));
  try {
    const debug = join(root, "debug");
    const ui = join(root, "ui");
    const output = join(debug, "public");
    mkdirSync(ui);
    mkdirSync(output, { recursive: true });
    for (let index = 0; index < 20; index++) {
      const name = `${String(index).padStart(2, "0")}.bin`;
      const source = join(ui, name);
      const target = join(output, name);
      const bytes = index === 17 ? Buffer.alloc(1024 * 1024 + 13, 65) : Buffer.from(name);
      writeFileSync(source, bytes);
      if (index === 18) continue;
      if (index === 17) bytes[bytes.length - 1] = 66;
      writeFileSync(target, bytes);
      const time = new Date("2026-01-01T00:00:00Z");
      utimesSync(source, time, time);
      utimesSync(target, time, time);
    }
    expect(await staging.stageLocalResources(root, debug, { ui: "public" })).toBe(2);
    expect(readFileSync(join(output, "17.bin")).equals(readFileSync(join(ui, "17.bin")))).toBe(true);
    expect(readFileSync(join(output, "18.bin"), "utf8")).toBe("18.bin");
    expect(await staging.stageLocalResources(root, debug, { ui: "public" })).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("waits for the target read to close before reporting a source read failure", async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-resource-read-error-"));
  const debug = join(root, "debug");
  const source = join(root, "source.bin");
  const target = join(debug, "live.bin");
  const sourceError = Error("source read failed");
  const originalOpen = fsPromises.open.bind(fsPromises);
  let targetClosed = false;
  let targetStarted;
  const started = new Promise(resolve => { targetStarted = resolve; });
  let releaseTarget;
  const ready = new Promise(resolve => { releaseTarget = resolve; });
  const open = vi.spyOn(fsPromises, "open").mockImplementation(async (file, ...args) => {
    if (file === source) throw sourceError;
    if (file === target) {
      targetStarted();
      await ready;
      const handle = await originalOpen(file, ...args);
      return {
        read: handle.read.bind(handle),
        async close() {
          await handle.close();
          targetClosed = true;
        },
      };
    }
    return originalOpen(file, ...args);
  });
  let comparison;
  try {
    mkdirSync(debug);
    writeFileSync(source, "abc");
    writeFileSync(target, "xyz");
    let finished = false;
    comparison = staging.stageLocalResources(root, debug, { "source.bin": "live.bin" })
      .catch(error => { finished = true; return error; });
    await Promise.race([started, comparison.then(() => { throw Error("Comparison ended before opening target"); })]);
    await new Promise(resolve => setImmediate(resolve));
    expect(finished).toBe(false);
    releaseTarget();
    expect(await comparison).toBe(sourceError);
    expect(targetClosed).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("xyz");
  } finally {
    releaseTarget();
    await comparison;
    open.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it("applies successive sources with the same output name in order", async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-resource-shared-name-"));
  try {
    const debug = join(root, "debug");
    mkdirSync(debug);
    writeFileSync(join(root, "first.bin"), "abc");
    writeFileSync(join(root, "second.bin"), "xyz");
    const target = join(debug, "live.bin");
    writeFileSync(target, "old");
    const resources = { "first.bin": "live.bin", "second.bin": "live.bin" };
    expect(await staging.stageLocalResources(root, debug, resources)).toBe(2);
    expect(readFileSync(target, "utf8")).toBe("xyz");
    expect(readFileSync(join(root, "first.bin"), "utf8")).toBe("abc");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
