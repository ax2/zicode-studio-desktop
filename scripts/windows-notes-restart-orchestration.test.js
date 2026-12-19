// @vitest-environment node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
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
    param($process, $candidate, $record)
    $record.startupObserved = @{ host=$true; window=$true; debugPortFile=$true; debugger=$true }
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
  expect(result.runs.map(({ startupObserved }) => startupObserved)).toEqual(Array(3).fill({
    host: true, window: true, debugPortFile: true, debugger: true,
  }));
  expect(result.active).toBe(0);
  expect(result.reserved).toBe(false);
});

it.skipIf(process.platform !== "win32")("records which owned startup endpoints appeared before readiness fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-notes-readiness-"));
  try {
    const result = await run(`
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type @'
public static class Issue64Gui {
  public static bool ShowWindow;
  public static uint WaitForSingleObject(System.IntPtr h, uint t) { return 258; }
  public static string Image(System.IntPtr h) { return "candidate"; }
  public static System.IntPtr[] Windows(System.IntPtr desktop, uint pid) {
    return ShowWindow ? new [] { new System.IntPtr(1) } : new System.IntPtr[0];
  }
}
'@
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile(${literal(scriptPath("./windows-notes-restart-platform.ps1"))},[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Invalid platform script' }
$fn=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Wait-NotesCandidateEndpoints'},$false)
. ([scriptblock]::Create($fn.Extent.Text))
$client=[Net.Http.HttpClient]::new()
$run=@{Handle=[IntPtr]::Zero;Id=$PID}
$candidate=@{Executable='candidate'}
# A fake host stops the verification after one sample. No real poll delay is needed.
function Start-Sleep { param([int]$Milliseconds) }
$results=@()
foreach ($case in 'host','window') {
  $profile=Join-Path ${literal(root)} $case
  if ($case -ceq 'host') {
    $dir=Join-Path $profile 'data/webview/EBWebView'
    [void][IO.Directory]::CreateDirectory($dir)
    [IO.File]::WriteAllText((Join-Path $dir 'DevToolsActivePort'),'12345')
  }
  [Issue64Gui]::ShowWindow=($case -ceq 'window')
  $script:case=$case; $script:count=0
  function Find-InstalledStartupHost {
    $script:count++
    if ($script:count -gt 1) { throw 'stop after sample' }
    if ($script:case -ceq 'host') { return [uri]'http://127.0.0.1:1234/' }
  }
  $record=[ordered]@{}
  try { Wait-NotesCandidateEndpoints $run $candidate ([IntPtr]::Zero) $profile $client $record }
  catch { if ($_.Exception.Message -cne 'stop after sample') { throw } }
  $results += $record.startupObserved
}
$client.Dispose()
@{results=$results} | ConvertTo-Json -Depth 4 -Compress
`);
    expect(result.results).toEqual([
      { host: true, window: false, debugPortFile: true, debugger: false },
      { host: false, window: true, debugPortFile: false, debugger: false },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform !== "win32")("binds debugger profile and Job to one listener sample and rejects foreign rows", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-notes-owned-debug-"));
  try {
    const result = await run(`
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -TypeDefinition 'public static class Issue64Gui {
  public static uint WaitForSingleObject(System.IntPtr h, uint t) { return 258; }
  public static string Image(System.IntPtr h) { return "candidate"; }
  public static System.IntPtr[] Windows(System.IntPtr desktop, uint pid) { return new [] { new System.IntPtr(1) }; }
}'
foreach ($spec in @(
  @{path=${literal(scriptPath("./verify-windows-installed-startup.ps1"))};name='Find-InstalledWebViewDebugger'},
  @{path=${literal(scriptPath("./windows-notes-restart-platform.ps1"))};name='Wait-NotesCandidateEndpoints'}
)) {
  $tokens=$null; $errors=$null
  $ast=[Management.Automation.Language.Parser]::ParseFile($spec.path,[ref]$tokens,[ref]$errors)
  if ($errors.Count) { throw 'Invalid debugger helper' }
  $fn=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $spec.name},$false)
  . ([scriptblock]::Create($fn.Extent.Text))
}
$profile=${literal(root)}
$webview=Join-Path $profile 'data/webview'
$debugDir=Join-Path $webview 'EBWebView'
[void][IO.Directory]::CreateDirectory($debugDir)
[IO.File]::WriteAllText((Join-Path $debugDir 'DevToolsActivePort'),'12345')
function Find-InstalledStartupHost { return [uri]'http://127.0.0.1:4321/' }
function Start-Sleep { param([int]$Milliseconds) }
function Get-NetTCPConnection {
  [CmdletBinding()]
  param([int]$LocalPort,[string]$State)
  if ($LocalPort -ne 12345 -or $State -cne 'Listen') { throw 'Unexpected listener query' }
  $script:reads++
  if ($script:test -ceq 'owned' -and $script:reads -gt 1) { throw 'Debugger queried a second listener sample' }
  if ($script:test -ceq 'empty-then-owned' -and $script:reads -eq 1) { return }
  if ($script:test -ceq 'seed-outside-job') {
    return [pscustomobject]@{LocalAddress='127.0.0.1';OwningProcess=1003}
  }
  [pscustomobject]@{LocalAddress='127.0.0.1';OwningProcess=1001}
  if ($script:test -ceq 'foreign-job') {
    [pscustomobject]@{LocalAddress='::1';OwningProcess=1002}
  }
  if ($script:test -ceq 'non-loopback') {
    [pscustomobject]@{LocalAddress='0.0.0.0';OwningProcess=1002}
  }
}
function Get-CimInstance {
  param([string]$ClassName,[string]$Filter)
  if ($ClassName -cne 'Win32_Process') { throw 'Unexpected process query' }
  if ($script:test -ceq 'missing-process-then-owned' -and $script:reads -eq 1) { return }
  $profilePath=if ($script:test -ceq 'foreign-profile') {'C:/different/profile'} else {$webview}
  $parent = if ($Filter -ceq "ProcessId=1002") { 999 } else { $PID }
  [pscustomobject]@{Name='msedgewebview2.exe';ParentProcessId=$parent;CommandLine="--user-data-dir=$profilePath"}
}
$run=[pscustomobject]@{Handle=[IntPtr]::Zero;Id=$PID}
$run | Add-Member -MemberType ScriptMethod -Name OwnsProcess -Value { param([uint32]$ProcessId) $ProcessId -in 1001,$PID }
$run | Add-Member -MemberType ScriptMethod -Name DescribeProcessJob -Value {
  param([uint32]$ProcessId)
  if ($ProcessId -eq 1003) { return 'not-member:0;job-list:not-member' }
  'open-process-failed:5;job-list:member'
}
$candidate=@{Executable='candidate'}
$client=[Net.Http.HttpClient]::new()
try {
  $results=@(foreach ($script:test in 'owned','empty-then-owned','missing-process-then-owned','foreign-job','seed-outside-job','foreign-profile','non-loopback') {
    $script:reads=0
    $record=[ordered]@{}
    $debugger=$null
    $errorMessage=$null
    try {
      $endpoints=Wait-NotesCandidateEndpoints $run $candidate ([IntPtr]::Zero) $profile $client $record
      $debugger=$endpoints.Debugger.AbsoluteUri
    } catch { $errorMessage=$_.Exception.Message }
    @{case=$script:test;reads=$script:reads;debugger=$debugger;error=$errorMessage;ownership=$record.debuggerOwnership}
  })
  @{results=$results} | ConvertTo-Json -Depth 6 -Compress
} finally { $client.Dispose() }
`);
    expect(result.results).toEqual([
      { case: "owned", reads: 1, debugger: "http://127.0.0.1:12345/", error: null,
        ownership: { state: "verified", listenerCount: 1, ownedListenerCount: 1 } },
      { case: "empty-then-owned", reads: 2, debugger: "http://127.0.0.1:12345/", error: null,
        ownership: { state: "verified", listenerCount: 1, ownedListenerCount: 1 } },
      { case: "missing-process-then-owned", reads: 2, debugger: "http://127.0.0.1:12345/", error: null,
        ownership: { state: "verified", listenerCount: 1, ownedListenerCount: 1 } },
      { case: "foreign-job", reads: 1, debugger: null, error: expect.stringMatching(/outside the owned candidate Job/),
        ownership: { state: "listener-outside-candidate-job", listenerCount: 2, ownedListenerCount: 1, jobMembership: "open-process-failed:5;job-list:member",
          candidateInJob: true, listenerParentIsCandidate: false } },
      { case: "seed-outside-job", reads: 1, debugger: null, error: expect.stringMatching(/outside the owned candidate Job/),
        ownership: { state: "listener-outside-candidate-job", listenerCount: 1, ownedListenerCount: 0, jobMembership: "not-member:0;job-list:not-member",
          candidateInJob: true, listenerParentIsCandidate: true } },
      { case: "foreign-profile", reads: 1, debugger: null, error: expect.stringMatching(/different profile/),
        ownership: { state: "different-webview-profile", listenerCount: 1, ownedListenerCount: 0 } },
      { case: "non-loopback", reads: 1, debugger: null, error: expect.stringMatching(/not loopback-only/),
        ownership: { state: "non-loopback-listener", listenerCount: 2, ownedListenerCount: 0 } },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);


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
  try {
    & ${literal(scriptPath("./verify-windows-notes-restart.ps1"))} -CurrentOnly -NewExecutable ${literal(exe)} ` +
      `-NewExecutableSha256 $expected -NewNotesSha256 '${sha}' -Receipt ${literal(receipt)}
  } catch { $_.Exception.Message }
}
@{errors=@($errors);receiptExists=(Test-Path -LiteralPath ${literal(receipt)})} | ConvertTo-Json -Compress
`);
    expect(checked.errors).toEqual([
      expect.stringMatching(/executable SHA-256 mismatch/),
      expect.stringMatching(/executable SHA-256 mismatch/),
      expect.stringMatching(/packaged Windows GUI candidate/),
      expect.stringMatching(/packaged Windows GUI candidate/),
    ]);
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
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class StudioNotesShortPath {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern uint GetShortPathName(string path, StringBuilder output, uint size);
}
'@
$originalRoot = ${literal(root)}
$buffer = [Text.StringBuilder]::new(32768)
$length = [StudioNotesShortPath]::GetShortPathName($originalRoot, $buffer, [uint32]$buffer.Capacity)
$testRoot = if ($length -gt 0 -and $length -lt $buffer.Capacity) { $buffer.ToString() } else { $originalRoot }
$clean = Get-NotesCandidateEnvironment $testRoot
@{ adapter=[StudioNotesCandidateProcess].Name; listenerHelper=(Get-Command Find-InstalledWebViewDebugger).Name; environment=$clean } | ConvertTo-Json -Compress
`, { ...process.env, OPENAI_API_KEY: "synthetic-environment-test", HTTP_PROXY: "http://127.0.0.1:9" });
    expect(result.adapter).toBe("StudioNotesCandidateProcess");
    expect(result.listenerHelper).toBe("Find-InstalledWebViewDebugger");
    const environment = Object.fromEntries(result.environment.map(entry => {
      const separator = entry.indexOf("=");
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    }));
    for (const [name, directory] of [
      ["USERPROFILE", "home"], ["TEMP", "temp"], ["TMP", "temp"],
      ["APPDATA", join("home", "AppData", "Roaming")],
      ["LOCALAPPDATA", join("home", "AppData", "Local")],
    ]) {
      expect(environment[name]).toBeTruthy();
      expect(await realpath(environment[name])).toBe(await realpath(join(root, directory)));
    }
    expect(result.environment).toContain("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=0 --remote-debugging-address=127.0.0.1");
    expect(result.environment.some(value => /^(?:HTTP_PROXY|OPENAI_API_KEY)=/.test(value))).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15_000);
