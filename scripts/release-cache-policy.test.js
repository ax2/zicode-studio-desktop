// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

function readWorkflow(file) {
  return readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
}

const platform = readWorkflow("developer-platform");
const release = readWorkflow("release");

describe("release dependency cache reuse", () => {
  it("preserves the existing platform cache prefix and target directory", () => {
    const job = platform.match(/^ {2}(\w+):\n {4}name: Platform checks/m)?.[1];
    const inputKey = platform.match(/^\s+key: (developer-platform-.*)$/m)?.[1];
    const sharedKey = release.match(/^\s+shared-key: (.*)$/m)?.[1];
    expect(job).toBe("platform");
    expect(sharedKey).toBe(`${inputKey}-${job}`);
    for (const workflow of [platform, release]) {
      expect(workflow).toContain('workspaces: "src-tauri -> ../target"');
      expect(workflow).toContain("cache-on-failure: true");
    }
  });

  it("restores without saving Rust caches on Windows release tag pushes", () => {
    const step = release.split("      - name: Cache Rust build\n")[1]?.split("\n      - name:")[0];
    expect(step).toContain("uses: Swatinem/rust-cache@v2");
    expect(step).toContain(`save-if: \${{ runner.os != 'Windows' || github.event_name != 'push' || github.ref_type != 'tag' }}`);
  });

  it("keeps download retry settings out of the global compiler cache identity", () => {
    const globalSettings = release.split(/^jobs:/m)[0];
    expect(globalSettings).not.toContain("CARGO_HTTP_MULTIPLEXING");
    expect(globalSettings).not.toContain("CARGO_NET_RETRY");
    const { steps, env } = parse(release).jobs.build;
    const downloadSettings = { CARGO_HTTP_MULTIPLEXING: "false", CARGO_NET_RETRY: "10" };
    for (const key of Object.keys(downloadSettings)) expect(env).not.toHaveProperty(key);
    const cargoSteps = steps.filter((step) => step.env?.CARGO_HTTP_MULTIPLEXING || step.env?.CARGO_NET_RETRY);
    expect(cargoSteps.map((step) => step.name)).toEqual([
      "Run the opt-in Windows targeted test trial",
      "Check Rust on Unix",
      "Check Rust on Windows",
      "Verify real Pi to Host plugin invocation",
      "Prepare Windows Explorer selection bridge",
      "Build local platform bundles",
    ]);
    for (const step of cargoSteps) expect(step.env).toMatchObject(downloadSettings);
  });

  it("gives Windows candidates the same cache identity while retaining Cargo download settings", () => {
    const workflow = parse(readWorkflow("windows-candidate"));
    const job = workflow.jobs.build;
    const restore = job.steps.find((step) => step.name === "Restore shared Windows Rust cache");
    const downloadSettings = { CARGO_HTTP_MULTIPLEXING: "false", CARGO_NET_RETRY: "10" };

    const releaseKey = release.match(/^\s+shared-key: (.*)$/m)?.[1]?.replace(/\$\{\{ matrix\.os \}\}/, job["runs-on"]);
    expect(restore.with["shared-key"]).toBe(releaseKey);
    for (const key of Object.keys(downloadSettings)) {
      expect(workflow.env ?? {}).not.toHaveProperty(key);
      expect(job.env ?? {}).not.toHaveProperty(key);
      expect(restore.env ?? {}).not.toHaveProperty(key);
    }
    for (const name of ["Build one Windows installer", "Measure a warm Windows Rust rebuild"]) {
      expect(job.steps.find((step) => step.name === name).env).toMatchObject(downloadSettings);
    }
  });

  it("shares the Windows runtime archives from main with the candidate and release", () => {
    const platformSteps = parse(platform).jobs.platform.steps;
    const restore = platformSteps.find((step) => step.id === "windows-runtimes");
    const save = platformSteps.find((step) => step.uses === "actions/cache/save@v5");
    const populate = platformSteps.find((step) => step.name === "Populate shared Windows runtime cache on main");
    expect(save.if).toBe(populate.if);
    expect(save.if).toContain("github.ref == 'refs/heads/main'");
    expect(save.if).toContain("steps.windows-runtimes.outputs.cache-hit != 'true'");
    expect(platformSteps.findIndex((step) => step.name === "Install frontend dependencies")).toBeLessThan(
      platformSteps.indexOf(populate),
    );
    expect(platformSteps.indexOf(populate)).toBeLessThan(platformSteps.indexOf(save));
    expect(save.with).toEqual(restore.with);

    const candidate = parse(readWorkflow("windows-candidate")).jobs.build.steps.find(
      (step) => step.name === "Restore embedded runtimes",
    );
    const releaseWindows = Object.values(parse(release).jobs)
      .flatMap((job) => job.steps ?? [])
      .find((step) => step.name === "Restore embedded Windows runtimes");
    expect(candidate.with).toEqual(restore.with);
    expect(releaseWindows.with).toEqual({
      ...restore.with,
      key: restore.with.key.replace("windows-x64", `\${{ matrix.pi_target }}`),
    });
    for (const step of [restore, candidate, releaseWindows]) {
      expect(step.uses).toBe("actions/cache/restore@v5");
      expect(step.with).not.toHaveProperty("restore-keys");
    }
  });

  it("can prewarm the shared Windows runtimes without running a development build", () => {
    const workflow = parse(platform);
    expect(workflow.on.workflow_dispatch.inputs.warm_windows_runtime_cache_only).toMatchObject({
      type: "boolean",
      default: false,
    });
    const job = workflow.jobs.platform;
    const guard = job.steps.find((step) => step.name === "Require main and Windows for cache-only runs");
    expect(guard.if).toContain("github.ref != 'refs/heads/main' || inputs.platform != 'windows'");
    expect(job.strategy.matrix.include).toContain("!inputs.warm_windows_runtime_cache_only && inputs.platform == 'all'");
    for (const step of job.steps.filter(
      (entry) => entry.name === "Check developer platform" || entry.name === "Preserve check results" ||
        /rust-toolchain|rust-cache|setup-go|setup-python/.test(entry.uses ?? ""),
    )) {
      expect(step.if).toContain("!inputs.warm_windows_runtime_cache_only");
    }
    const install = job.steps.find((step) => step.name === "Install frontend dependencies");
    expect(install.if).toContain("steps.windows-runtimes.outputs.cache-hit != 'true'");
  });

  it("uses the same Bun download cache without caching installed dependencies", () => {
    const light = parse(readWorkflow("windows-light-checks")).jobs.platform.steps;
    const restore = light.find((step) => step.id === "bun-packages");
    const writer = light.find((step) => step.name === "Save Bun package downloads on main");
    expect(restore.uses).toBe("actions/cache/restore@v5");
    expect(writer.uses).toBe("actions/cache/save@v5");
    expect(writer.if).toContain("github.event_name == 'push'");
    expect(writer.if).toContain("github.ref == 'refs/heads/main'");
    expect(writer.if).toContain("steps.bun-packages.outputs.cache-hit != 'true'");
    expect(light.findIndex((step) => step.name === "Install frontend dependencies once")).toBeLessThan(
      light.indexOf(writer),
    );
    expect(writer.with).toEqual({
      path: restore.with.path,
      key: `\${{ steps.bun-packages.outputs.cache-primary-key }}`,
    });
    expect(restore.with.path).toBe("~/.bun/install/cache");
    expect(restore.with.key).toContain("hashFiles('bun.lock')");

    for (const content of [platform, release, readWorkflow("windows-candidate")]) {
      const steps = Object.values(parse(content).jobs).flatMap((job) => job.steps ?? []);
      const reader = steps.find((step) => step.name === "Restore Bun package downloads");
      expect(reader.uses).toBe("actions/cache/restore@v5");
      expect(reader.with).toEqual(restore.with);
    }
  });
});
