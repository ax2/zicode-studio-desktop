// @vitest-environment node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);
const scriptPath = name => fileURLToPath(new URL(name, import.meta.url));
const literal = value => `'${value.replaceAll("'", "''")}'`;
const run = async (source, env = process.env) => {
  const command = Buffer.from(source, "utf16le").toString("base64");
  const { stdout } = await execute("pwsh", ["-NoProfile", "-EncodedCommand", command], { timeout: 12_000, windowsHide: true, env });
  return JSON.parse(stdout);
};

const simulate = fault => run(`
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. ${literal(scriptPath("./windows-notes-restart-sequence.ps1"))}
$fault=${literal(fault)}
$runs=[Collections.Generic.List[object]]::new()
$events=[Collections.Generic.List[string]]::new()
$state=[ordered]@{ next=0; active=0; reserved=$false }
$old=@{ExecutableSha256='old-exe';NotesSha256='old-notes'}
$new=@{ExecutableSha256='new-exe';NotesSha256='new-notes'}
$failure=$null
try {
  Invoke-NotesRestartSequence $old $new $runs -Start {
    param($candidate)
    if ($state.active) { throw 'previous process still active' }
    $state.next++
    $state.active=$state.next
    $events.Add("start:$($candidate.ExecutableSha256):$($state.active)")
    @{ Id=$state.active }
  } -WaitForHost {
    param($process, $candidate)
    $port = if ($state.reserved -and $fault -cne 'wrong-port') { 37116 } else { 37115 }
    @{Host=[uri]"http://127.0.0.1:$port/";Debugger=[uri]'http://127.0.0.1:37110/'}
  } -Verify {
    param($phase, $candidate, $endpoints)
    $events.Add("probe:$($phase):$($endpoints.Host.Port)")
    if ($phase -ceq 'reopen' -and $fault -ceq 'probe') { throw 'verification failure' }
    @{ phase=$phase; origin=$endpoints.Host.AbsoluteUri; notesAssetSha256=$candidate.NotesSha256 }
  } -Stop {
    param($process)
    if ($state.active -ne $process.Id) { throw 'attempted stop of a different process' }
    $events.Add("stop:$($process.Id)")
    if ($fault -ceq 'cleanup') { return 1 }
    $state.active=0
    0
  } -Reserve {
    param($port)
    if ($state.active) { throw 'port reserved before previous process exited' }
    $events.Add("reserve:$port")
    $state.reserved=$true
    @{ port=$port }
  } -Release {
    param($listener)
    $events.Add("release:$($listener.port)")
    $state.reserved=$false
  }
} catch { $failure=$_.Exception.Message }
@{events=$events;runs=$runs;failure=$failure;active=$state.active;reserved=$state.reserved} | ConvertTo-Json -Depth 8 -Compress
`);

it.skipIf(process.platform !== "win32")("starts and stops three owned processes, then releases only the prior port reservation", async () => {
  const result = await simulate("");
  expect(result.failure).toBeNull();
  expect(result.events).toEqual([
    "start:old-exe:1", "probe:seed:37115", "stop:1",
    "start:new-exe:2", "probe:migrate:37115", "stop:2",
    "reserve:37115", "start:new-exe:3", "probe:reopen:37116", "stop:3", "release:37115",
  ]);
  expect(result.runs.map(({ ownedProcessesRemaining }) => ownedProcessesRemaining)).toEqual([0, 0, 0]);
  expect(result.active).toBe(0);
  expect(result.reserved).toBe(false);
});

it.skipIf(process.platform !== "win32").each([
  ["probe", /verification failure/, true],
  ["wrong-port", /different Host port/, false],
])("stops the owned final process and releases the port on %s failure", async (fault, message, probed) => {
  const result = await simulate(fault);
  expect(result.failure).toMatch(message);
  expect(result.events.includes("probe:reopen:37116")).toBe(probed);
  expect(result.events.slice(-2)).toEqual(["stop:3", "release:37115"]);
  expect(result.runs[2].status).toBe("failed");
  expect(result.reserved).toBe(false);
});

it.skipIf(process.platform !== "win32")("refuses to start the next phase when the owned candidate tree did not stop", async () => {
  const result = await simulate("cleanup");
  expect(result.failure).toMatch(/process tree did not exit/);
  expect(result.events).toEqual(["start:old-exe:1", "probe:seed:37115", "stop:1"]);
  expect(result.runs[0]).toMatchObject({ status: "failed", ownedProcessesRemaining: 1 });
});

it.skipIf(process.platform !== "win32")("rejects an unverified executable and a console PE before creating the receipt or starting a process", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-notes-preflight-"));
  try {
    const exe = join(root, "zicode-studio-desktop.exe");
    const receipt = join(root, "receipt.json");
    const image = Buffer.alloc(160);
    image.writeUInt16LE(0x5a4d, 0);
    image.writeInt32LE(64, 0x3c);
    image.writeUInt32LE(0x4550, 64);
    image.writeUInt16LE(3, 64 + 24 + 68);
    await writeFile(exe, image);
    const sha = createHash("sha256").update(image).digest("hex");
    const checked = await run(`
$ErrorActionPreference = 'Stop'
$errors = foreach ($expected in '${"0".repeat(64)}','${sha}') {
  try {
    & ${literal(scriptPath("./verify-windows-notes-restart.ps1"))} -OldExecutable ${literal(exe)} ` +
      `-OldExecutableSha256 $expected -OldNotesSha256 '${sha}' -NewExecutable ${literal(exe)} ` +
      `-NewExecutableSha256 '${sha}' -NewNotesSha256 '${sha}' -Receipt ${literal(receipt)}
  } catch { $_.Exception.Message }
}
@{errors=@($errors);receiptExists=(Test-Path -LiteralPath ${literal(receipt)})} | ConvertTo-Json -Compress
`);
    expect(checked.errors[0]).toMatch(/executable SHA-256 mismatch/);
    expect(checked.errors[1]).toMatch(/packaged Windows GUI candidate/);
    expect(checked.receiptExists).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "win32")("compiles the private-desktop adapter with the release helper and excludes inherited accounts and proxies", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-notes-environment-"));
  try {
    const result = await run(`
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. ${literal(scriptPath("./windows-notes-restart-platform.ps1"))}
$clean = Get-NotesCandidateEnvironment ${literal(root)}
@{ adapter=[StudioNotesCandidateProcess].Name; listenerHelper=(Get-Command Find-InstalledWebViewDebugger).Name; environment=$clean } | ConvertTo-Json -Compress
`, { ...process.env, OPENAI_API_KEY: "synthetic-environment-test", HTTP_PROXY: "http://127.0.0.1:9" });
    expect(result.adapter).toBe("StudioNotesCandidateProcess");
    expect(result.listenerHelper).toBe("Find-InstalledWebViewDebugger");
    expect(result.environment).toContain(`USERPROFILE=${join(root, "home")}`);
    expect(result.environment).toContain(`TEMP=${join(root, "temp")}`);
    expect(result.environment).toContain("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=0 --remote-debugging-address=127.0.0.1");
    expect(result.environment.some(value => /^(?:HTTP_PROXY|OPENAI_API_KEY)=/.test(value))).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15_000);
