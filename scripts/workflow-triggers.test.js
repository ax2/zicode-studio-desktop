// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

function triggers(name) {
  const yaml = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");
  const block = yaml.split(/^on:[ \t]*\r?\n/m)[1]?.split(/^\S/m)[0] ?? "";
  return { block, events: [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((entry) => entry[1]) };
}

describe("GitHub build triggers", () => {
  for (const name of ["tests", "developer-platform", "docs"]) {
    it(`runs ${name} only when manually dispatched`, () => {
      expect(triggers(name).events).toEqual(["workflow_dispatch"]);
    });
  }

  it("defaults manual platform checks to Windows", () => {
    expect(triggers("developer-platform").block).toMatch(/^\s+default: windows\r?$/m);
  });

  it("preserves release tags and an explicit manual entry point", () => {
    const { block, events } = triggers("release");
    expect(events).toEqual(["push", "workflow_dispatch"]);
    expect(block).toMatch(/^ {2}push:\r?\n {4}tags:\r?\n {6}- "v\*"\r?$/m);
    expect(block).toMatch(/^\s+default: windows\r?$/m);
  });

  it("observes Windows release scope without feeding advisory results into release jobs", () => {
    const release = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    const { jobs } = parse(release);
    const { steps, outputs } = jobs["prepare-release"];
    const observe = steps.find((step) => step.name === "Observe Windows release test scope");
    expect(observe).toMatchObject({
      "continue-on-error": true,
      env: {
        RELEASE_SHA: `\${{ steps.release-source.outputs.sha }}`,
        APP_VERSION: `\${{ steps.release-source.outputs.version }}`,
      },
    });
    expect(observe.run).toContain('node "$RUNNER_TEMP/observe-windows-release-tests.mjs"');
    expect(observe.run).toContain("Observer failed to run; full release checks remain in effect.");
    expect(observe.id).toBeUndefined();
    const preserve = steps.find((step) => step.name === "Preserve pinned Windows release observer");
    expect(preserve["continue-on-error"]).toBe(true);
    expect(preserve.run).toContain("scripts/windows-release-version-metadata.mjs");
    expect(steps.indexOf(preserve)).toBeLessThan(steps.findIndex((step) => step.name === "Checkout release tag"));
    expect(steps.indexOf(observe)).toBeGreaterThan(steps.findIndex((step) => step.name === "Verify tag matches application versions"));
    expect(JSON.stringify(outputs)).not.toMatch(/obser|test_scope|proposedMode/);
    expect(jobs.build.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Test frontend and packaging guards", run: "bun run test" }),
      expect.objectContaining({ name: "Check Rust on Windows", if: "runner.os == 'Windows'" }),
      expect.objectContaining({ name: "Verify actual Windows installer process guards and installation", if: "runner.os == 'Windows'" }),
    ]));
  });

  it("runs the single optional Windows check for PRs and pushes to main", () => {
    const { block, events } = triggers("windows-light-checks");
    const yaml = readFileSync(new URL("../.github/workflows/windows-light-checks.yml", import.meta.url), "utf8");
    expect(events).toEqual(["pull_request", "push"]);
    expect(block.match(/branches: \[main\]/g)).toHaveLength(2);
    expect(block).not.toMatch(/^\s+paths(?:-ignore)?:/m);
    expect(yaml).toMatch(/permissions:\s+contents: read/);
    expect(yaml).toContain("cancel-in-progress: true");
    expect(yaml).toContain("persist-credentials: false");
    expect(yaml).toContain("package-manager-cache: false");
    expect(yaml).toMatch(/name: Check Rust on Windows\s+if: steps\.plan\.outputs\.rust == 'true'/);
    expect(yaml).toContain("cargo check --locked");
    expect(yaml).not.toMatch(/pull_request_target|cargo build|bun run (?:build|fetch:pi)/);
    const cacheSteps = parse(yaml).jobs.platform.steps.filter((step) =>
      step.uses?.startsWith("actions/cache"),
    );
    expect(cacheSteps.map((step) => step.uses)).toEqual([
      "actions/cache/restore@v5",
      "actions/cache/save@v5",
    ]);
    expect(cacheSteps.map((step) => step.with.path)).toEqual([
      "~/.bun/install/cache",
      "~/.bun/install/cache",
    ]);
  });

  it("resolves the check plan path inside both runner steps", () => {
    const { jobs } = parse(readFileSync(new URL("../.github/workflows/windows-light-checks.yml", import.meta.url), "utf8"));
    const [job] = Object.values(jobs);
    expect(Object.values(job.env ?? {})).not.toEqual(expect.arrayContaining([expect.stringMatching(/\brunner\./)]));
    const plan = job.steps.find((step) => step.id === "plan");
    const check = job.steps.find((step) => step.name === "Run selected source checks and tests");
    const path = "(Join-Path $env:RUNNER_TEMP 'zicode-windows-light-checks.json')";
    expect(plan).toMatchObject({ shell: "pwsh", run: `node scripts/windows-light-checks.mjs plan ${path}` });
    expect(check).toMatchObject({ shell: "pwsh", run: `node scripts/windows-light-checks.mjs check ${path}` });
  });

  it("uses the manual Windows Rust cache and saves only after a successful main push", () => {
    const { jobs } = parse(readFileSync(new URL("../.github/workflows/windows-light-checks.yml", import.meta.url), "utf8"));
    const { steps } = jobs.platform;
    const prepare = steps.find((step) => step.name === "Prepare Rust workspace");
    const cache = steps.find((step) => step.uses === "Swatinem/rust-cache@v2");
    expect(prepare.if).toBe("steps.plan.outputs.rust == 'true'");
    expect(prepare.run).toContain('"CARGO_TARGET_DIR=$env:GITHUB_WORKSPACE/target" >> $env:GITHUB_ENV');
    expect(cache).toMatchObject({
      if: "steps.plan.outputs.rust == 'true'",
      with: {
        workspaces: "src-tauri -> ../target",
        key: "developer-platform-windows-2022",
        "save-if": `\${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}`,
        "cache-on-failure": false,
      },
    });
    expect(steps.indexOf(prepare)).toBeLessThan(steps.indexOf(cache));
    expect(steps.indexOf(cache)).toBeLessThan(steps.findIndex((step) => step.name === "Check Rust on Windows"));
  });
});
