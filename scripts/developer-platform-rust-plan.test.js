// @vitest-environment node

import { describe, expect, it } from "vitest";
import { CHECKS } from "./developer-platform-checks.mjs";
import { bindWindowsCargoRunner, planWindowsTestReuse, REUSABLE_TEST_IDS, selectWindowsTestExecutable } from "./developer-platform-rust-plan.mjs";

const exe = "D:\\runner\\target\\debug\\deps\\zicode_studio_desktop-deadbeef.exe";
const pkg = "path+file:///D:/runner/repo/src-tauri#zicode-studio-desktop@0.8.1";
const artifact = (overrides = {}) => JSON.stringify({ reason: "compiler-artifact", package_id: pkg,
  target: { name: "zicode-studio-desktop", kind: ["bin"] }, profile: { test: true }, executable: exe, ...overrides });
const config = (stdout = artifact()) => ({ stdout, cargoExitCode: 0, targetDirectory: "D:\\runner\\target", expectedPackageId: pkg,
  platform: "win32", rustTarget: "x86_64-pc-windows-msvc" });

describe("Windows Cargo test reuse planning prototype", () => {
  it("binds the one matching app test executable and retains all eleven independent test contracts", () => {
    const selected = selectWindowsTestExecutable(config([JSON.stringify({ reason: "build-script-executed" }), artifact()].join("\n")));
    expect(selected).toBe(exe);
    const plan = planWindowsTestReuse(CHECKS, selected);
    expect(plan.map(step => step.id)).toEqual(REUSABLE_TEST_IDS);
    expect(new Set(plan.map(step => step.cargoTestName)).size).toBe(11);
    for (const step of plan) {
      const original = CHECKS.find(item => item.id === step.id);
      expect(step.command).toBe(exe);
      expect(step.args).toEqual([original.args[6], ...original.args.slice(8)]);
      expect(step.environment).toBe(original.environment);
      expect(step.receipt).toBe(original.receipt);
      expect(step.validateReceipt).toBe(original.validateReceipt);
    }
  });
  it("fails closed for wrong target, compilation failure and malformed cargo output", () => {
    expect(() => selectWindowsTestExecutable({ ...config(), platform: "linux" })).toThrow("unsupported_windows_test_target");
    expect(() => selectWindowsTestExecutable({ ...config(), rustTarget: "aarch64-pc-windows-msvc" })).toThrow("unsupported_windows_test_target");
    expect(() => selectWindowsTestExecutable({ ...config(), cargoExitCode: 1 })).toThrow("test_compilation_failed");
    expect(() => selectWindowsTestExecutable(config("not-json"))).toThrow("invalid_cargo_json");
  });
  it("rejects missing, ambiguous, wrong-profile, wrong-package or outside-target executables", () => {
    for (const stdout of ["", artifact({ profile: { test: false } }), artifact({ package_id: "another" }),
      [artifact(), artifact()].join("\n")]) expect(() => selectWindowsTestExecutable(config(stdout))).toThrow("expected_one_app_test_executable");
    for (const path of ["D:\\runner\\target-other\\bad.exe", "D:\\runner\\target\\..\\bad.exe", "relative.exe", "D:\\runner\\target\\debug\\app.dll"])
      expect(() => selectWindowsTestExecutable(config(artifact({ executable: path })))).toThrow("invalid_app_test_executable");
  });
  it("only binds the exact Cargo-supplied executable and expected runner arguments", () => {
    const expectedExecutable = selectWindowsTestExecutable(config());
    expect(bindWindowsCargoRunner({ argv: [exe, "--ignored"], expectedExecutable })).toBe(exe);
    for (const argv of [[exe], [exe, "--ignored", "--exact"], ["D:\\runner\\target\\other.exe", "--ignored"]]) {
      expect(() => bindWindowsCargoRunner({ argv, expectedExecutable })).toThrow("unexpected_cargo_runner_invocation");
    }
  });
  it("rejects missing or repeated steps, changed flags and duplicate exact test names", () => {
    expect(() => planWindowsTestReuse(CHECKS.filter(step => step.id !== REUSABLE_TEST_IDS[0]), exe)).toThrow("expected_one_step");
    const first = CHECKS.find(step => step.id === REUSABLE_TEST_IDS[0]);
    expect(() => planWindowsTestReuse([...CHECKS, first], exe)).toThrow("expected_one_step");
    const bad = CHECKS.map(step => step.id === first.id ? { ...step, args: step.args.filter(arg => arg !== "--exact") } : step);
    expect(() => planWindowsTestReuse(bad, exe)).toThrow("invalid_test_step");
    const second = REUSABLE_TEST_IDS[1], repeated = CHECKS.map(step => step.id === second ? { ...step, args: step.args.map((arg, i) => i === 6 ? first.args[6] : arg) } : step);
    expect(() => planWindowsTestReuse(repeated, exe)).toThrow("invalid_test_step");
  });
});
