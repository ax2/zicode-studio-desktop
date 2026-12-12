// @vitest-environment node
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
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
      expect.objectContaining({
        name: "Check Rust on Windows",
        if: "runner.os == 'Windows' && steps.windows_test_trial.outputs.mode != 'targeted'",
      }),
      expect.objectContaining({ name: "Verify actual Windows installer process guards and installation", if: "runner.os == 'Windows'" }),
    ]));
  });

  it("only changes the source test gates after a pinned non-publishing Windows trial passes", () => {
    const release = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    const workflow = parse(release);
    expect(workflow.on.workflow_dispatch.inputs.windows_targeted_tests).toMatchObject({
      type: "boolean", default: false,
    });
    const { jobs } = workflow;
    const scope = jobs["prepare-release"].steps.find((step) => step.name === "Validate Windows targeted test trial scope");
    expect(scope.if).toContain("(inputs.publish || inputs.platform != 'windows' || inputs.windows_rust_without_check)");
    expect(scope.run).toContain("exit 1");
    const { steps } = jobs.build;
    const pin = steps.find((step) => step.name === "Preserve pinned Windows targeted test trial tools");
    const trial = steps.find((step) => step.id === "windows_test_trial");
    expect(trial.if).toContain(
      "runner.os == 'Windows' && github.event_name == 'workflow_dispatch' && inputs.platform == 'windows' && inputs.publish == false && inputs.windows_targeted_tests",
    );
    expect(pin.if).toContain("inputs.windows_targeted_tests || inputs.windows_scope_comparison");
    expect(steps.indexOf(pin)).toBeLessThan(steps.findIndex((step) => step.name === "Checkout pinned release commit"));
    expect(trial.env.RELEASE_SHA).toBe(`\${{ needs.prepare-release.outputs.release_sha }}`);
    expect(trial.run).toContain('"$env:RUNNER_TEMP/studio-release-verifier/run-windows-release-test-trial.mjs"');
    expect(trial["continue-on-error"]).toBeUndefined();
    expect(steps.find((step) => step.id === "release_frontend_tests").if).toBe(
      "steps.windows_test_trial.outputs.mode != 'targeted' && (steps.windows_test_trial.outputs.mode == 'full' || steps.signed_candidate.outputs.frontend_checks_verified != 'true')",
    );
    const guards = steps.find((step) => step.name === "Keep packaging and i18n guards in the Windows targeted test trial");
    const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    for (const guard of scripts.test.split(" && ").slice(1)) expect(guards.run).toContain(guard);
    const install = steps.find((step) => step.id === "installer-acceptance");
    expect(install.if).toBe("runner.os == 'Windows'");
    const evidence = steps.find((step) => step.name === "Retain Windows targeted test trial evidence");
    expect(evidence.if).toContain("steps.windows_test_trial.outcome == 'failure'");
    expect(evidence.with.path).toContain("windows-release-full-fallback.json");
  });

  it("keeps same-candidate scope comparisons opt-in and non-publishing", () => {
    const workflow = parse(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
    expect(workflow.on.workflow_dispatch.inputs.windows_scope_comparison).toMatchObject({
      type: "boolean", default: false,
    });
    const { steps } = workflow.jobs.build;
    const comparison = steps.find(step => step.id === "windows_scope_comparison");
    const validation = workflow.jobs["prepare-release"].steps.find(step => step.name === "Validate Windows scope comparison scope");
    expect(validation.if).toContain("inputs.publish || inputs.platform != 'windows' || inputs.windows_rust_without_check || inputs.windows_targeted_tests");
    expect(comparison.if).toContain("inputs.publish == false && inputs.windows_scope_comparison");
    expect(comparison.run).toContain("compare-windows-release-test-scopes.mjs");
    expect(comparison["continue-on-error"]).toBeUndefined();
    expect(steps.find(step => step.name === "Preserve pinned Windows targeted test trial tools").run)
      .toContain("scripts/compare-windows-release-test-scopes.mjs");
    const evidence = steps.find(step => step.name === "Retain Windows scope comparison evidence");
    expect(evidence.if).toContain("steps.windows_scope_comparison.outcome == 'failure'");
    expect(evidence.with.name).toContain("windows-release-scope-comparison-");
    expect(evidence.with.name).toContain("env.RELEASE_TAG");
    expect(workflow.jobs["publish-release"].if).toContain("inputs.publish == true");
  });

  it("runs the existing frontend release gate before attested packaging and reuses only verified evidence", () => {
    const workflow = name => parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"));
    const candidate = workflow("windows-candidate").jobs.build;
    const { steps } = workflow("release").jobs.build;
    const prepare = candidate.steps.findIndex(step => step.name === "Prepare runtime and extension inputs for candidate frontend tests");
    const testIndex = candidate.steps.findIndex(step => step.name === "Test frontend and packaging guards before candidate packaging");
    const packageIndex = candidate.steps.findIndex(step => step.name === "Build one Windows installer");
    expect(prepare).toBeGreaterThan(candidate.steps.findIndex(step => step.name === "Install locked dependencies"));
    expect(testIndex).toBeGreaterThan(prepare);
    expect(packageIndex).toBeGreaterThan(testIndex);
    expect(candidate.steps[prepare].if).toBe("inputs.rust_profile == 'standard' && inputs.attest_candidate");
    expect(candidate.steps[testIndex]).toMatchObject({ if: candidate.steps[prepare].if, run: "bun run test" });
    expect(candidate.steps[testIndex]["continue-on-error"]).toBeUndefined();
    for (const command of ["fetch:pi", "fetch:portable-git", "fetch:webview2", "fetch:bun-runtime", "build:extensions"]) {
      expect(candidate.steps[prepare].run).toContain(`bun run ${command}`);
    }
    const pin = steps.findIndex(step => step.name === "Preserve pinned release verification tools");
    expect(steps[pin].run).toContain("HEAD:.github/workflows/windows-candidate.yml");
    expect(pin).toBeLessThan(steps.findIndex(step => step.name === "Checkout pinned release commit"));
    const reuse = steps.find(step => step.id === "signed_candidate");
    expect(reuse.run).toContain("verify-windows-candidate-provenance.mjs");
    expect(reuse.run).toContain("$verified = $check | ConvertFrom-Json");
    expect(reuse.run).toContain("$verified.frontendChecksVerified -eq $true");
    expect(reuse.run).toContain("candidate run $($verified.runId), attempt $($verified.runAttempt)");
    expect(reuse.run).toContain("frontend_checks_verified=true");
  });

  it("loads the pinned Windows observer and trial without the candidate's scripts", () => {
    const release = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    const { jobs } = parse(release);
    for (const [steps, stepName, entries] of [
      [jobs["prepare-release"].steps, "Preserve pinned Windows release observer", ["observe-windows-release-tests.mjs"]],
      [jobs.build.steps, "Preserve pinned Windows targeted test trial tools", [
        "run-windows-release-test-trial.mjs", "compare-windows-release-test-scopes.mjs",
      ]],
    ]) {
      const directory = mkdtempSync(join(tmpdir(), "studio-release-verifier-"));
      try {
        const step = steps.find((step) => step.name === stepName);
        for (const path of step.run.match(/scripts\/[\w.-]+/g)) {
          copyFileSync(new URL(`../${path}`, import.meta.url), join(directory, basename(path)));
        }
        for (const entry of entries) {
          const moduleUrl = pathToFileURL(join(directory, entry)).href;
          execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(moduleUrl)})`]);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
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
    const steps = parse(yaml).jobs.platform.steps;
    const rustToolchain = steps.find((step) => step.uses === "dtolnay/rust-toolchain@stable");
    expect(rustToolchain).toMatchObject({
      if: "steps.plan.outputs.rust == 'true'",
      with: { components: "clippy" },
    });
    const rustCommands = steps.filter((step) => /^cargo (?:check|clippy)\b/.test(step.run ?? ""));
    expect(rustCommands.map((step) => step.run)).toEqual([
      "cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings",
    ]);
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
