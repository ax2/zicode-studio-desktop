// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const platform = readFileSync(
  new URL("../.github/workflows/developer-platform.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");
const release = readFileSync(
  new URL("../.github/workflows/release.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

describe("release dependency cache reuse", () => {
  it("preserves the existing platform cache prefix and target directory", () => {
    const job = platform.match(/^  (\w+):\n    name: Platform checks/m)?.[1];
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
    expect(step).toContain("save-if: ${{ runner.os != 'Windows' || github.event_name != 'push' || github.ref_type != 'tag' }}");
  });

  it("keeps download retry settings out of the global compiler cache identity", () => {
    const globalSettings = release.split(/^jobs:/m)[0];
    expect(globalSettings).not.toContain("CARGO_HTTP_MULTIPLEXING");
    expect(globalSettings).not.toContain("CARGO_NET_RETRY");
    expect(release.match(/CARGO_HTTP_MULTIPLEXING: "false"/g)).toHaveLength(5);
    expect(release.match(/CARGO_NET_RETRY: "10"/g)).toHaveLength(5);
  });

  it("gives Windows candidates the same cache identity while retaining Cargo download settings", () => {
    const workflow = parse(
      readFileSync(new URL("../.github/workflows/windows-candidate.yml", import.meta.url), "utf8"),
    );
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
});
