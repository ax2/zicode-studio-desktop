// @vitest-environment node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { parse } from "yaml";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const launch = promisify(execFile);

it("requires source and Notes startup checks after installing dependencies and before packaging", () => {
  const definition = parse(read("../.github/workflows/windows-candidate.yml"));
  const steps = definition.jobs.build.steps;
  const install = steps.findIndex(step => step.run === "bun install --frozen-lockfile");
  const check = steps.findIndex(step => step.run === "bun run check");
  const notesStartup = steps.findIndex(step => step.id === "notes-startup-preflight");
  const packageStep = steps.findIndex(step => step.id === "package");
  expect(install).toBeGreaterThanOrEqual(0);
  expect(check).toBeGreaterThan(install);
  expect(notesStartup).toBeGreaterThan(check);
  expect(packageStep).toBeGreaterThan(notesStartup);
  expect(steps[notesStartup].if).toBe("inputs.rust_profile == 'standard'");
  expect(steps[notesStartup]["continue-on-error"]).toBeUndefined();
  expect(steps[check].if).toBeUndefined();
  expect(steps[check]["continue-on-error"]).toBeUndefined();
});

it("uploads one Windows installer and makes its receipt independently available before optional replay", () => {
  const definition = parse(read("../.github/workflows/windows-candidate.yml"));
  expect(Object.keys(definition.on)).toEqual(["workflow_dispatch"]);
  const inputs = definition.on.workflow_dispatch.inputs;
  expect(inputs.notes_replay).toMatchObject({ type: "boolean", default: false });
  expect(inputs.attest_candidate).toMatchObject({ type: "boolean", default: false });
  expect(definition.permissions).toEqual({ contents: "read" });
  expect(Object.keys(definition.jobs)).toEqual(["build", "attest-standard"]);
  expect(definition.jobs["attest-standard"]).toMatchObject({
    needs: "build",
    if: "github.repository == 'ax2/zicode-studio-desktop' && inputs.rust_profile == 'standard' && inputs.attest_candidate",
  });
  const steps = definition.jobs.build.steps;
  const installUpload = steps.find(step => step.with?.name?.startsWith("studio-windows-candidate-"));
  const receiptUpload = steps.find(step => step.with?.name?.startsWith("studio-windows-receipt-"));
  const replay = steps.find(step => step.id === "notes-replay");
  const evidence = steps.find(step => step.with?.name?.startsWith("studio-windows-notes-replay-"));
  expect(steps.filter(step => /^\s*bun run build(?:\s|$)/m.test(step.run ?? ""))).toHaveLength(1);
  expect(steps.indexOf(installUpload)).toBeLessThan(steps.indexOf(replay));
  expect(installUpload.with.path.trim().split("\n")).toEqual([
    "${{ steps.candidate.outputs.installer }}", "target/release/bundle/nsis/receipt.json",
  ]);
  expect(steps.indexOf(receiptUpload)).toBeGreaterThan(steps.indexOf(installUpload));
  expect(steps.indexOf(receiptUpload)).toBeLessThan(steps.indexOf(replay));
  expect(receiptUpload.with).toMatchObject({
    name: "studio-windows-receipt-${{ github.sha }}${{ inputs.rust_profile != 'standard' && format('-{0}', inputs.rust_profile) || '' }}",
    path: "target/release/bundle/nsis/receipt.json",
    "if-no-files-found": "error",
    "retention-days": 7,
  });
  expect(replay.if).toBe("${{ inputs.notes_replay }}");
  expect(replay.run).toContain("verify-windows-candidate-notes.ps1");
  expect(replay.run).toContain("target/release/bundle/nsis/receipt.json");
  expect(evidence.if).toBe("${{ !cancelled() && inputs.notes_replay }}");
  expect(evidence.with.path.trim().split("\n")).toEqual([
    "${{ runner.temp }}/studio-windows-notes-outcome.json", "${{ runner.temp }}/studio-windows-notes-replay.json",
  ]);
});

it("runs a separately named cold Windows profile comparison only on explicit dispatch", () => {
  const definition = parse(read("../.github/workflows/windows-candidate.yml"));
  expect(definition.on.workflow_dispatch.inputs.rust_profile).toMatchObject({
    type: "choice", default: "standard", options: ["standard", "baseline", "thin-lto"],
  });
  const steps = definition.jobs.build.steps;
  expect(steps.find(step => step.name === "Restore shared Windows Rust cache").if).toBe("inputs.rust_profile == 'standard'");
  expect(steps.find(step => step.id === "package").run).toContain("'thin-lto' { $cargoArgs += '--thin-lto-trial' }");
  const install = steps.find(step => step.name === "Verify fresh installation of the Windows profile trial");
  expect(install.if).toBe("inputs.rust_profile != 'standard'");
  expect(install.run).toContain("verify-windows-installer-runtime.ps1 -Installer $installer");
  expect(install.run).toContain("$report.cases.installedStartup.status");
  expect(install.run).not.toMatch(/PreviousInstaller|RequireUpgrade/);
  const measurements = steps.find(step => step.with?.name?.startsWith("studio-windows-rust-profile-"));
  expect(measurements.if).toContain("inputs.rust_profile != 'standard'");
  expect(measurements.if).toContain("!cancelled()");
  expect(measurements.with.path.trim().split("\n")).toEqual([
    "${{ runner.temp }}/studio-windows-rust-profile.json",
    "${{ runner.temp }}/studio-windows-rust-profile-installation.json",
    "target/cargo-timings/cargo-timing.html",
  ]);
  expect(read("../.github/workflows/release.yml")).not.toContain("--thin-lto-trial");
});

it.skipIf(process.platform !== "win32")("binds the trial measurements to the installer, executable and Cargo report", async () => {
  const root = await mkdtemp(join(tmpdir(), "windows-profile-measurement-"));
  try {
    const nsis = join(root, "target", "release", "bundle", "nsis");
    const timingDir = join(root, "target", "cargo-timings");
    const configDir = join(root, "src-tauri");
    await Promise.all([nsis, timingDir, configDir].map(dir => mkdir(dir, { recursive: true })));
    await Promise.all([
      writeFile(join(nsis, "ZiCode.Studio.Desktop_0.8.1_x64-setup.exe"), "installer"),
      writeFile(join(root, "target", "release", "zicode-studio-desktop.exe"), "executable"),
      writeFile(join(timingDir, "cargo-timing.html"), "cargo timing"),
      writeFile(join(configDir, "tauri.conf.json"), JSON.stringify({ version: "0.8.1" })),
    ]);
    const workflow = parse(read("../.github/workflows/windows-candidate.yml"));
    const script = join(root, "record.ps1");
    await writeFile(script, `function git { $global:LASTEXITCODE=0 }
function rustc { $global:LASTEXITCODE=0; return 'rustc fixture' }
${workflow.jobs.build.steps.find(step => step.id === "candidate").run}`);
    const env = { ...process.env, GITHUB_SHA: "a".repeat(40), GITHUB_OUTPUT: join(root, "github-output"),
      RUNNER_TEMP: root, RUST_PROFILE_TRIAL: "thin-lto", PACKAGE_ELAPSED_MS: "12345" };
    await launch("pwsh", ["-NoProfile", "-File", script], { cwd: root, windowsHide: true, timeout: 12_000, env });
    const receipt = JSON.parse(await readFile(join(nsis, "receipt.json"), "utf8"));
    const report = JSON.parse(await readFile(join(root, "studio-windows-rust-profile.json"), "utf8"));
    expect(receipt).toMatchObject({ sourceCommit: env.GITHUB_SHA, rustProfileTrial: "thin-lto",
      sha256: createHash("sha256").update("installer").digest("hex") });
    expect(report).toMatchObject({ candidate: receipt, packageElapsedMs: 12345, rustc: "rustc fixture",
      executableBytes: 10, executableSha256: createHash("sha256").update("executable").digest("hex"),
      cargoTimingSha256: createHash("sha256").update("cargo timing").digest("hex") });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("only enables release Notes replay by explicit Windows dispatch and retains its evidence", () => {
  const definition = parse(read("../.github/workflows/release.yml"));
  expect(definition.on.workflow_dispatch.inputs.notes_replay).toMatchObject({ type: "boolean", default: false });
  const prepare = definition.jobs["prepare-release"].steps.find(step => step.name === "Validate Notes replay scope");
  expect(prepare.if).toContain("inputs.platform != 'windows'");
  const steps = definition.jobs.build.steps;
  const build = steps.findIndex(step => step.name === "Build local platform bundles");
  const replay = steps.findIndex(step => step.id === "release-notes-replay");
  const evidence = steps.findIndex(step => step.name === "Retain Windows Notes replay evidence");
  const installer = steps.findIndex(step => step.id === "installer-acceptance");
  expect(build).toBeGreaterThanOrEqual(0);
  expect(replay).toBeGreaterThan(build);
  expect(evidence).toBeGreaterThan(replay);
  expect(installer).toBeGreaterThan(evidence);
  expect(steps[replay].if).toContain("github.event_name == 'workflow_dispatch'");
  expect(steps[replay].if).toContain("inputs.platform == 'windows'");
  expect(steps[replay].if).toContain("inputs.notes_replay");
  expect(steps[evidence].if).toContain("always()");
  expect(steps[evidence].with.path).toContain("studio-release-notes-replay.json");
});

it.skipIf(process.platform !== "win32")("uses the warm target and restores the source without replacing the installer", async () => {
  const root = await mkdtemp(join(tmpdir(), "windows-profile-rebuild-"));
  try {
    const definition = parse(read("../.github/workflows/windows-candidate.yml"));
    expect(definition.on.workflow_dispatch.inputs.warm_rebuild).toMatchObject({ type: "boolean", default: false });
    const steps = definition.jobs.build.steps;
    const rebuild = steps.find(step => step.name === "Measure a warm Windows Rust rebuild");
    expect(rebuild.if).toBe("inputs.warm_rebuild && inputs.rust_profile != 'standard'");
    expect(steps.indexOf(rebuild)).toBeGreaterThan(steps.findIndex(step => step.id === "notes-replay"));

    const paths = {
      source: "src-tauri/src/main.rs",
      bundle: "target/release/bundle/nsis/fixture.exe",
      exe: "target/release/zicode-studio-desktop.exe",
      timings: "target/cargo-timings/cargo-timing.html",
    };
    await Promise.all(Object.values(paths).map(async file => {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), file);
    }));
    const sha = value => createHash("sha256").update(value).digest("hex");
    const script = join(root, "run.ps1");
    await writeFile(script, `
function bun {
  if ((Get-Content -Raw -LiteralPath '${paths.source}') -notmatch 'Windows warm rebuild measurement') {
    throw 'The build only sees the original source'
  }
  if (($args -join ' ') -ne 'run scripts/build-desktop.js --rust-timings --no-bundle --thin-lto-trial') {
    throw 'Unexpected rebuild arguments'
  }
  if ($env:TEST_WARM_FAILURE -eq '1') { $global:LASTEXITCODE=1; return }
  Set-Content -LiteralPath '${paths.exe}' -Value 'rebuilt exe'
  Set-Content -LiteralPath '${paths.timings}' -Value 'fresh cargo timing'
  $global:LASTEXITCODE=0
}
${rebuild.run}`);
    const env = { ...process.env, RUNNER_TEMP: root, GITHUB_SHA: "b".repeat(40), RUST_PROFILE_TRIAL: "thin-lto" };
    await writeFile(join(root, "studio-windows-rust-profile.json"), JSON.stringify({
      candidate: { sourceCommit: env.GITHUB_SHA, rustProfileTrial: env.RUST_PROFILE_TRIAL, file: "fixture.exe", sha256: sha(paths.bundle) },
      rustc: "synthetic rustc",
    }));
    const run = failure => launch("pwsh", ["-NoProfile", "-File", script], {
      cwd: root, windowsHide: true, timeout: 12_000, env: { ...env, TEST_WARM_FAILURE: failure },
    });
    await run("0");
    const report = JSON.parse(await readFile(join(root, "studio-windows-rust-rebuild.json"), "utf8"));
    expect(report).toMatchObject({
      sourceCommit: env.GITHUB_SHA,
      rustProfileTrial: env.RUST_PROFILE_TRIAL,
      coldInstallerSha256: sha(paths.bundle),
      cargoTimingSha256: sha(await readFile(join(root, paths.timings))),
    });
    expect(await readFile(join(root, paths.source), "utf8")).toBe(paths.source);
    await expect(run("1")).rejects.toThrow(/Warm Rust rebuild failed/);
    expect(await readFile(join(root, paths.source), "utf8")).toBe(paths.source);
    expect(await readFile(join(root, paths.bundle), "utf8")).toBe(paths.bundle);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("scopes candidate reuse to the release steps that consume the verified receipt", () => {
  const workflow = parse(read("../.github/workflows/release.yml"));
  const job = workflow.jobs.build;
  expect(workflow.env ?? {}).not.toHaveProperty("CANDIDATE_REUSE");
  expect(job.env ?? {}).not.toHaveProperty("CANDIDATE_REUSE");
  const consumers = job.steps.filter((step) => step.run?.includes("$env:CANDIDATE_REUSE"));
  expect(consumers.map((step) => step.id ?? step.name)).toEqual([
    "release-notes-replay",
    "installer-acceptance",
    "Extract Windows candidate for local acceptance",
  ]);
  for (const step of job.steps) {
    if (consumers.includes(step)) {
      expect(step.env.CANDIDATE_REUSE).toBe(`\${{ needs.prepare-release.outputs.windows_candidate != '' }}`);
    } else {
      expect(step.env ?? {}).not.toHaveProperty("CANDIDATE_REUSE");
    }
  }
});

it.skipIf(process.platform !== "win32")("binds the release replay to its frozen commit, installer and built EXE", async () => {
  const root = await mkdtemp(join(tmpdir(), "release-notes-binding-"));
  try {
    const nsis = join(root, "target", "release", "bundle", "nsis");
    const verifierDir = join(root, "studio-release-verifier");
    await mkdir(nsis, { recursive: true });
    await mkdir(verifierDir);
    const installer = join(nsis, "ZiCode Studio Desktop_0.8.1_x64-setup.exe");
    const exe = join(root, "target", "release", "zicode-studio-desktop.exe");
    await writeFile(installer, "synthetic installer");
    await writeFile(exe, "synthetic executable");
    const workflow = parse(read("../.github/workflows/release.yml"));
    const step = workflow.jobs.build.steps.find(item => item.id === "release-notes-replay");
    const script = join(root, "run.ps1");
    await writeFile(script, `function git { $global:LASTEXITCODE=0; return $env:RELEASE_SHA }\n${step.run}`);
    await writeFile(join(verifierDir, "verify-windows-candidate-notes.ps1"), `
param($InstallerReceipt,$SourceCommit,$Receipt)
$inputReceipt=Get-Content -Raw -LiteralPath $InstallerReceipt | ConvertFrom-Json
if ($inputReceipt.sourceCommit -cne $SourceCommit -or $inputReceipt.sha256 -cne
    (Get-FileHash -LiteralPath (Join-Path (Split-Path $InstallerReceipt) $inputReceipt.file)).Hash.ToLowerInvariant()) {
  throw 'Frozen installer receipt mismatch'
}
$exeHash=(Get-FileHash -LiteralPath 'target/release/zicode-studio-desktop.exe').Hash.ToLowerInvariant()
if ($env:TEST_NOTE_MISMATCH -eq 'exe') { $exeHash='0'*64 }
if ($env:TEST_NOTE_MISMATCH -eq 'installer') { Add-Content -LiteralPath (Join-Path (Split-Path $InstallerReceipt) $inputReceipt.file) -Value 'changed' }
@{status='passed';candidate=@{executableSha256=$exeHash}} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Receipt
`);
    const env = {
      ...process.env,
      RUNNER_TEMP: root,
      RELEASE_SHA: "a".repeat(40),
      APP_VERSION: "0.8.1",
      CANDIDATE_REUSE: "false",
    };
    const run = mismatch => launch("pwsh", ["-NoProfile", "-File", script], {
      cwd: root, windowsHide: true, timeout: 12_000, env: { ...env, TEST_NOTE_MISMATCH: mismatch },
    });
    await run("");
    const receipt = JSON.parse(await readFile(join(nsis, "notes-candidate-receipt.json"), "utf8"));
    expect(receipt).toMatchObject({
      sourceCommit: env.RELEASE_SHA, version: "0.8.1", platform: "windows-x64",
      file: "ZiCode Studio Desktop_0.8.1_x64-setup.exe", bytes: 19,
      sha256: createHash("sha256").update("synthetic installer").digest("hex"),
    });
    await expect(run("exe")).rejects.toThrow(/candidate differs/);
    await expect(run("installer")).rejects.toThrow(/candidate differs/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

it("defaults to the verified v0.8.0 installer while retaining the v0.7.10 baseline", () => {
  const script = read("./verify-windows-candidate-notes.ps1");
  expect(script).toContain("[ValidateSet('0.8.0','0.7.10')][string]$BaselineVersion = '0.8.0'");
  expect(script).toContain("https://github.com/ax2/zicode-studio-desktop/releases/download/v0.8.0/ZiCode.Studio.Desktop_0.8.0_x64-setup.exe");
  expect(script).toContain("ee36724c8be3787023d38bf8b438ba5368063b13aea158c6acf487a44538bba6");
  expect(script).toContain("f818354e3387623f68a20dc89c01418a8473e4d645bf9ea62399468719c6c151");
  expect(script).toContain("https://github.com/ax2/zicode-studio-desktop/releases/download/v0.7.10/ZiCode.Studio.Desktop_0.7.10_x64-setup.exe");
  expect(script).toContain("81b6a923556d1542d92de2ca02e41a12245c3b3cde2e43a751a2ec18fc63773b");
  expect(script).toContain("5b9b4e6e4a024db3b4ac129681fe2d986d8af50ddddc303a9f437b055bc3eeca");
  expect(script).toContain("9055a71228faed02af0b1ce145380c18dd7893f982f2fb32b60d6ece21114745");
  expect(script).toContain("verify-windows-notes-restart.ps1");
});

it.skipIf(process.platform !== "win32")("selects pinned public baseline metadata and rejects unknown versions", async () => {
  const verifier = fileURLToPath(new URL("./verify-windows-candidate-notes.ps1", import.meta.url));
  const source = `
$ErrorActionPreference = 'Stop'
$tokens=$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile('${verifier.replaceAll("'", "''")}',[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Invalid Windows candidate verifier' }
$definition=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Get-NotesBaseline'},$false)
. ([scriptblock]::Create($definition.Extent.Text))
$unsupported=$false
try { Get-NotesBaseline '0.7.9' } catch { $unsupported=$true }
@{ current=(Get-NotesBaseline '0.8.0'); historical=(Get-NotesBaseline '0.7.10'); unsupported=$unsupported } | ConvertTo-Json -Compress
`;
  const encoded = Buffer.from(source, "utf16le").toString("base64");
  const { stdout } = await launch("pwsh", ["-NoProfile", "-EncodedCommand", encoded], {
    windowsHide: true, timeout: 6_000,
  });
  const result = JSON.parse(stdout);
  expect(result.current).toMatchObject({
    version: "0.8.0", bytes: 370703139,
    sha256: "ee36724c8be3787023d38bf8b438ba5368063b13aea158c6acf487a44538bba6",
    executableSha256: "f818354e3387623f68a20dc89c01418a8473e4d645bf9ea62399468719c6c151",
    notesSha256: null,
  });
  expect(result.historical).toMatchObject({
    version: "0.7.10", bytes: 370683834,
    sha256: "81b6a923556d1542d92de2ca02e41a12245c3b3cde2e43a751a2ec18fc63773b",
    notesSha256: "9055a71228faed02af0b1ce145380c18dd7893f982f2fb32b60d6ece21114745",
  });
  expect(result.unsupported).toBe(true);
});

it.skipIf(process.platform !== "win32")("binds the same-job NSIS to its commit, filename, size and bytes before any payload can run", async () => {
  const directory = await mkdtemp(join(tmpdir(), "windows-notes-receipt-"));
  const name = "ZiCode Studio Desktop_0.8.1_x64-setup.exe";
  const commit = "a".repeat(40);
  const content = "synthetic package bytes";
  const digest = createHash("sha256").update(content).digest("hex");
  const installerReceipt = { sourceCommit: commit, version: "0.8.1", platform: "windows-x64", file: name, bytes: content.length, sha256: digest };
  try {
    const verifier = fileURLToPath(new URL("./verify-windows-candidate-notes.ps1", import.meta.url));
    const fixture = join(directory, "test-binding.ps1");
    const receiptPath = join(directory, "receipt.json");
    await writeFile(join(directory, name), content);
    await writeFile(fixture, `
param($Verifier,$Receipt,$Commit)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$tokens=$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($Verifier,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Invalid Windows candidate verifier' }
foreach ($function in 'Get-OrdinaryNotesPackageFile','Read-NotesCandidateInstaller') {
  $definition=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $function},$false)
  . ([scriptblock]::Create($definition.Extent.Text))
}
try {
  $candidate=Read-NotesCandidateInstaller $Receipt $Commit
  @{installerSha256=$candidate.installerSha256;version=$candidate.version} | ConvertTo-Json -Compress
}
catch { @{error=$_.Exception.Message} | ConvertTo-Json -Compress }
`);
    const check = async change => {
      await writeFile(receiptPath, JSON.stringify({ ...installerReceipt, ...change }));
      const result = await launch("pwsh", ["-NoProfile", "-File", fixture, verifier, receiptPath, commit], {
        windowsHide: true, timeout: 6_000,
      });
      return JSON.parse(result.stdout);
    };
    expect(await check({})).toMatchObject({ installerSha256: digest, version: "0.8.1" });
    expect((await check({ sourceCommit: "b".repeat(40) })).error).toMatch(/dispatched Windows x64 build/);
    expect((await check({ file: `..\\${name}` })).error).toMatch(/Invalid Windows installer name/);
    expect((await check({ bytes: 1 })).error).toMatch(/NSIS bytes differ/);
    expect((await check({ sha256: "0".repeat(64) })).error).toMatch(/NSIS bytes differ/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 12_000);

it.skipIf(process.platform !== "win32")("checks a separately downloaded candidate receipt without running the package", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-local-candidate-"));
  const receipts = join(directory, "receipts");
  const installer = join(directory, "ZiCode Studio Desktop_0.8.1_x64-setup.exe");
  const receipt = join(receipts, "receipt.json");
  const commit = "a".repeat(40);
  const content = "non-executable candidate fixture";
  const sha256 = createHash("sha256").update(content).digest("hex");
  const verifier = fileURLToPath(new URL("./verify-windows-candidate-notes.ps1", import.meta.url));
  const verify = (version = "0.8.1", source = commit) => launch("pwsh", [
    "-NoProfile", "-File", verifier, "-VerifyInstaller", "-InstallerReceipt", receipt,
    "-SourceCommit", source, "-Version", version, "-Installer", installer,
  ], { windowsHide: true, timeout: 6_000 });
  try {
    await mkdir(receipts);
    await writeFile(installer, content);
    await writeFile(receipt, JSON.stringify({ sourceCommit: commit, version: "0.8.1", platform: "windows-x64",
      file: "ZiCode Studio Desktop_0.8.1_x64-setup.exe", bytes: content.length, sha256 }));
    const { stdout } = await verify();
    expect(JSON.parse(stdout)).toMatchObject({ sourceCommit: commit, version: "0.8.1", sha256, bytes: content.length });
    await expect(verify("0.8.2")).rejects.toThrow(/expected version/i);
    await expect(verify("0.8.1", "b".repeat(40))).rejects.toThrow(/dispatched Windows x64 build/i);
    await writeFile(installer, content.replace("fixture", "content"));
    await expect(verify()).rejects.toThrow(/NSIS bytes differ/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

it.skipIf(process.platform !== "win32")("checks and cleans a current-only candidate without enabling hosted baseline replay", async () => {
  const root = await mkdtemp(join(tmpdir(), "windows-notes-current-"));
  const verifier = fileURLToPath(new URL("./verify-windows-candidate-notes.ps1", import.meta.url));
  const source = "a".repeat(40);
  const file = "ZiCode.Studio.Desktop_0.8.10_x64-setup.exe";
  const installer = join(root, file);
  const receipt = join(root, "receipt.json");
  const bytes = "synthetic package";
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const env = { ...process.env, TEMP: root, TMP: root, GH_TOKEN: "", GITHUB_TOKEN: "",
    GITHUB_ACTIONS: "false", RUNNER_OS: "", STUDIO_RUNNER_ENVIRONMENT: "" };
  const run = (report, ...args) => launch("pwsh", ["-NoProfile", "-File", verifier,
    "-InstallerReceipt", receipt, "-SourceCommit", source, "-Receipt", report, ...args], {
    cwd: root, windowsHide: true, timeout: 12_000, env,
  });
  const current = ["-CurrentOnly", "-Installer", installer, "-Version", "0.8.10",
    "-ArchiveTool", join(root, "fixture-archiver-does-not-exist.exe")];
  const input = { file, version: "0.8.10", sourceCommit: source, platform: "windows-x64", bytes: bytes.length };
  try {
    await writeFile(installer, bytes);
    await writeFile(receipt, JSON.stringify({ ...input, sha256 }));
    await expect(run(join(root, "hosted.json"))).rejects.toThrow(/disposable GitHub-hosted/);
    const checked = join(root, "current.json");
    await expect(run(checked, ...current)).rejects.toThrow(/fixture-archiver-does-not-exist/);
    expect(JSON.parse(await readFile(checked, "utf8"))).toMatchObject({
      sourceCommit: source, verificationMode: "current-package", status: "failed", payloadsRemoved: true,
      candidate: { version: "0.8.10", installer: file, installerSha256: sha256 },
    });
    await writeFile(receipt, JSON.stringify({ ...input, sha256: "0".repeat(64) }));
    await expect(run(join(root, "bad-digest.json"), ...current)).rejects.toThrow(/NSIS bytes differ/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
