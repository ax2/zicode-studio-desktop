import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECKS, runWindowsReuseBatch } from "./developer-platform-checks.mjs";
import { executeRunner } from "./developer-platform-rust-runner.mjs";
const executable = "D:\\runner\\target\\debug\\deps\\zicode_studio_desktop-deadbeef.exe";
const env = { CARGO_TARGET_DIR: "D:\\runner\\target", ZICODE_REUSE_OUTPUT: "D:\\runner\\evidence", ZICODE_CI_EXPECTED_RUST_TARGET: "x86_64-pc-windows-msvc", RUST_TEST_THREADS: "2", PATH: "cargo-prepared" };
const args = () => ({ argv: [executable, "--ignored"], env, cwd: "D:\\runner\\src-tauri", platform: "win32", checks: CHECKS,
  exists: () => true, read: () => "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 42 filtered out",
  run: (step, options) => ({ id: step.id, status: "passed", exitCode: 0, log: `${step.id}.log`, cwd: options.cwd, path: options.env.PATH }) });
describe("Windows Cargo runner opt-in", () => {
  it("runs exactly eleven separate cases with Cargo's working directory and environment", () => {
    const result = executeRunner(args());
    expect(result.passed).toBe(true); expect(result.results).toHaveLength(11);
    expect(new Set(result.results.map(row => row.id)).size).toBe(11);
    expect(result.results.every(row => row.cwd === "D:\\runner\\src-tauri" && row.path === "cargo-prepared")).toBe(true);
  });
  it("does not accept zero tests or failed child results", () => {
    expect(executeRunner({ ...args(), read: () => "test result: ok. 0 passed; 0 failed; 0 ignored;" }).passed).toBe(false);
    expect(executeRunner({ ...args(), run: step => ({ id: step.id, status: "failed", log: "failure.log" }) }).passed).toBe(false);
  });
  it("rejects unexpected target, missing executable and malformed runner args", () => {
    expect(() => executeRunner({ ...args(), platform: "linux" })).toThrow("unsupported_windows_test_target");
    expect(() => executeRunner({ ...args(), exists: () => false })).toThrow("invalid_app_test_executable");
    expect(() => executeRunner({ ...args(), argv: [executable] })).toThrow("unexpected_cargo_runner_invocation");
    expect(() => executeRunner({ ...args(), argv: ["D:\\elsewhere\\studio.exe", "--ignored"] })).toThrow("invalid_app_test_executable");
  });
  it("fails closed when the Cargo runner report is absent, truncated, or inconsistent", () => {
    const directory = mkdtempSync(join(tmpdir(), "zicode-reuse-test-"));
    try {
      const context = { cwd: directory, directory, env, spawn: () => ({ status: 0 }) };
      expect(runWindowsReuseBatch(context).batch.errorCode).toBe("invalid_runner_report");
      writeFileSync(join(directory, "rust-reuse-results.json"), JSON.stringify({ schemaVersion: 1, results: [], passed: true }));
      expect(runWindowsReuseBatch(context).batch.errorCode).toBe("invalid_runner_report");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
