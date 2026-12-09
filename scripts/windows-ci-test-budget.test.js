// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

it("bounds Windows harness concurrency while preserving explicit platform settings", () => {
  const platform = read("../.github/workflows/developer-platform.yml");
  expect(platform).toContain('elif [[ "$RUNNER_OS" == Windows ]]');
  expect(platform).toContain('RUST_TEST_THREADS="${RUST_TEST_THREADS:-2}" node scripts/developer-platform-checks.mjs');
  const release = read("../.github/workflows/release.yml");
  const windows = release.split("- name: Check Rust on Windows")[1].split("- name:")[0];
  expect(windows).toContain('RUST_TEST_THREADS: "2"');
  expect(windows).toContain("scripts/check-rust.sh");
  expect(read("./check-rust.sh")).toContain('cargo test --manifest-path "$MANIFEST"');
  expect(read("../src-tauri/src/project_environment/tests.rs")).toContain('tokio::time::timeout(Duration::from_secs(30)');
});

it("enables Windows long paths before the platform source checkout", () => {
  const platform = read("../.github/workflows/developer-platform.yml");
  const setting = platform.indexOf("git config --global core.longpaths true");
  expect(setting).toBeGreaterThan(-1);
  expect(setting).toBeLessThan(platform.indexOf("uses: actions/checkout@v6"));
});

it("only opts out of standalone Cargo check in a non-publishing Windows trial", () => {
  const workflow = parse(read("../.github/workflows/release.yml"));
  expect(workflow.on.workflow_dispatch.inputs.windows_rust_without_check).toMatchObject({
    type: "boolean",
    default: false,
  });
  const scope = workflow.jobs["prepare-release"].steps.find(step => step.name === "Validate Windows Rust trial scope");
  expect(scope.if).toBe(
    "${{ github.event_name == 'workflow_dispatch' && inputs.windows_rust_without_check && (inputs.publish || inputs.platform != 'windows') }}",
  );
  expect(scope.run).toContain("exit 1");

  const steps = workflow.jobs.build.steps;
  const index = name => steps.findIndex(step => step.name === name);
  const pin = index("Preserve pinned Windows Rust trial script");
  expect(pin).toBeGreaterThan(index("Checkout verification workflow source"));
  expect(pin).toBeLessThan(index("Checkout pinned release commit"));
  expect(steps[pin].run).toContain('cp scripts/check-rust.sh "$RUNNER_TEMP/studio-release-verifier/check-rust.sh"');

  const rust = steps[index("Check Rust on Windows")];
  expect(rust.if).toBe("runner.os == 'Windows' && steps.windows_test_trial.outputs.mode != 'targeted'");
  expect(rust.env.WINDOWS_RUST_WITHOUT_CHECK).toBe(
    "${{ github.event_name == 'workflow_dispatch' && inputs.windows_rust_without_check && !inputs.publish }}",
  );
  expect(rust.run).toContain('check-rust.sh" --without-check src-tauri/Cargo.toml');
  expect(rust.run).toContain("else {\n  & $bash scripts/check-rust.sh");
  expect(rust.run).toContain("exit $LASTEXITCODE");

  const script = read("./check-rust.sh");
  expect(script).toContain('cargo check --manifest-path "$MANIFEST" --all-targets');
  expect(script).toContain('cargo test --manifest-path "$MANIFEST"');
  expect(script).toContain('cargo clippy --manifest-path "$MANIFEST" --all-targets -- -D warnings');

  const pi = steps[index("Verify real Pi to Host plugin invocation")];
  expect(pi.if).toBeUndefined();
  expect(pi.run).toContain(
    "host_server::plugin_broker_tests::embedded_pi_invokes_the_real_host_plugin_broker -- --ignored --exact",
  );
  const installer = steps.find(step => step.id === "installer-acceptance");
  expect(installer.if).toBe("runner.os == 'Windows'");
  for (const gate of [rust, pi, installer]) expect(gate["continue-on-error"]).toBeUndefined();
});
