import { execFile, execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const windows = process.platform === "win32" ? it : it.skip;

windows("reports each concurrent candidate range and preserves resume and digest checks", async () => {
  const script = `
$ErrorActionPreference = 'Stop'
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile(
  (Join-Path $PWD 'scripts/receive-windows-candidate.ps1'), [ref]$null, [ref]$parseErrors
)
if ($parseErrors) { throw 'Production receiver did not parse.' }
$names = @('Copy-ParallelCandidateRanges', 'Get-CandidateRangeStage', 'Clear-CandidateRangeStage',
  'Add-CandidateRangeDigest', 'Write-CandidateRangeProgress')
$functions = $ast.EndBlock.Statements | Where-Object {
  $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -in $names
}
. ([scriptblock]::Create(($functions.Extent.Text -join [Environment]::NewLine)))
function Read-DownloadBytes {}
function Copy-ArchiveRange(
    $OutputStream, [long]$ExpectedSize, [long]$ArtifactId,
    [long]$RangeStart = 0, [long]$RangeEnd = -1, [switch]$Quiet, [int]$ProgressPart
) {
  $content = [Text.Encoding]::ASCII.GetBytes('abcdefghijklmnop')
  $expectedPart = if ($ArtifactId -eq 5) { 0 } elseif ($RangeStart -eq 5) { 1 } else { 2 }
  if ($ExpectedSize -ne $content.Length -or !$Quiet -or $ProgressPart -ne $expectedPart) { throw 'Unexpected test range.' }
  # The parent releases this reader only after observing the other real worker's bytes.
  if ($ArtifactId -eq 1 -and $RangeStart -eq 5 -and [Console]::ReadLine() -cne 'continue') {
    throw 'The live progress observation was not acknowledged.'
  }
  $received = $OutputStream.Length
  $trace = Join-Path $env:ZICODE_TEST_CANDIDATE_TRACE "$ArtifactId-$RangeStart.log"
  [IO.File]::AppendAllText($trace, "$received,")
  $OutputStream.Position = $received
  $start = $RangeStart + $received
  if ($received -eq 0 -and $ArtifactId -eq 2 -and $RangeStart -eq 10) {
    $OutputStream.Write($content, [int]$start, 2)
    throw 'Simulated second connection interrupted.'
  }
  if ($received -eq 0 -and $ArtifactId -eq 3 -and $RangeStart -eq 5) {
    $OutputStream.Write($content, [int]$start, 1)
    throw 'Simulated first connection interrupted.'
  }
  if ($ArtifactId -eq 4) { $content[5] = 0 }
  $OutputStream.Write($content, [int]$start, [int]($RangeEnd - $start + 1))
}

$root = [IO.Directory]::CreateTempSubdirectory('studio-range-test-')
$env:ZICODE_TEST_CANDIDATE_TRACE = $root.FullName
$encoding = [Text.Encoding]::ASCII
$expected = $encoding.GetBytes('abcdefghijklmnop')
$digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($expected))
try {
  $results = foreach ($artifact in 1,2,3,4,5) {
    $archive = [IO.MemoryStream]::new()
    $stage = Join-Path $root.FullName "$artifact.ranges"
    try {
      $archive.Write($encoding.GetBytes('abcde'))
      $firstError = $null
      try { Copy-ParallelCandidateRanges $archive 16 $artifact $stage $digest -ShowProgress:($artifact -ne 5) }
      catch { $firstError = $_.Exception.Message }
      $initial = $encoding.GetString($archive.ToArray())
      if ($artifact -in @(2,3)) {
        # An interrupted copy may have expanded the archive past its stored prefix.
        $archive.Position = $archive.Length
        $archive.Write($encoding.GetBytes('zz'))
        Copy-ParallelCandidateRanges $archive 16 $artifact $stage $digest -ShowProgress
      }
      $first = [IO.File]::ReadAllText((Join-Path $root.FullName "$artifact-5.log"))
      $second = [IO.File]::ReadAllText((Join-Path $root.FullName "$artifact-10.log"))
      $storedBeforeCleanup = [IO.Directory]::Exists($stage)
      Clear-CandidateRangeStage $stage
      @{
        initial = $initial; final = $encoding.GetString($archive.ToArray())
        error = $firstError; first = $first; second = $second
        storedBeforeCleanup = $storedBeforeCleanup; cleaned = ![IO.Directory]::Exists($stage)
      }
    } finally { $archive.Dispose() }
  }
  $stage = [IO.Directory]::CreateDirectory((Join-Path $root.FullName 'linked.ranges'))
  $foreign = Join-Path $root.FullName 'unrelated.part'
  [IO.File]::WriteAllText($foreign, 'unrelated bytes')
  New-Item -ItemType HardLink -Path (Join-Path $stage.FullName 'first.part') -Target $foreign | Out-Null
  $linkError = $null
  try { Clear-CandidateRangeStage $stage.FullName } catch { $linkError = $_.Exception.Message }
  ConvertTo-Json -Compress @{cases=@($results);linked=@{error=$linkError;unrelated=[IO.File]::ReadAllText($foreign)}}
} finally {
  $temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
  if ($root.Parent.FullName -ine $temp -or !$root.Name.StartsWith('studio-range-test-')) {
    throw 'Unexpected temporary test directory.'
  }
  [IO.Directory]::Delete($root.FullName, $true)
}
`;
  const { stdout, stderr } = await new Promise((resolve, reject) => {
    const child = execFile(
      "pwsh.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { encoding: "utf8", timeout: 10_000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      },
    );
    let diagnostics = "";
    child.stderr.on("data", (chunk) => {
      diagnostics += chunk;
      if (
        diagnostics.includes("artifact 1 range 1/2: 0 / 5 bytes written") &&
        diagnostics.includes("artifact 1 range 2/2: 6 / 6 bytes written") &&
        !child.stdin.writableEnded
      ) {
        child.stdin.end("continue\n");
      }
    });
  });
  const { cases, linked } = JSON.parse(stdout);
  expect(stderr).toContain("artifact 2 range 2/2: 2 / 6 bytes written");
  expect(stderr).toContain("artifact 3 range 1/2: 1 / 5 bytes written");
  expect(stderr).toContain("artifact 4 range 1/2: 5 / 5 bytes written");
  expect(stderr).not.toContain("artifact 5");
  expect(cases).toEqual([
    { initial: "abcdefghijklmnop", final: "abcdefghijklmnop", error: null, first: "0,", second: "0,", storedBeforeCleanup: true, cleaned: true },
    { initial: "abcde", final: "abcdefghijklmnop", error: expect.stringContaining("resume both stored ranges"), first: "0,", second: "0,2,", storedBeforeCleanup: true, cleaned: true },
    { initial: "abcde", final: "abcdefghijklmnop", error: expect.stringContaining("resume both stored ranges"), first: "0,1,", second: "0,", storedBeforeCleanup: true, cleaned: true },
    { initial: "abcde", final: "abcde", error: expect.stringContaining("did not match the approved SHA-256"), first: "0,", second: "0,", storedBeforeCleanup: false, cleaned: true },
    { initial: "abcdefghijklmnop", final: "abcdefghijklmnop", error: null, first: "0,", second: "0,", storedBeforeCleanup: true, cleaned: true },
  ]);
  expect(linked).toEqual({ error: expect.stringContaining("Unexpected entry"), unrelated: "unrelated bytes" });
}, 15_000);

windows("selects a prepared Windows installer only when both receipts exist and the installer is unique", () => {
  const script = `
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile(
  (Join-Path $PWD 'scripts/receive-windows-candidate.ps1'), [ref]$null, [ref]$parseErrors
)
if ($parseErrors) { throw 'Production receiver did not parse.' }
$assignments = @($ast.EndBlock.Statements | Where-Object {
  $_ -is [Management.Automation.Language.AssignmentStatementAst] -and
  $_.Left.VariablePath.UserPath -in @('packageDir', 'preparedInstallers')
})
if ($assignments.Count -ne 2) { throw 'Cannot locate the receiver cache selection.' }
$selectPrepared = [scriptblock]::Create(($assignments.Extent.Text -join [Environment]::NewLine))
$destination = [IO.Directory]::CreateTempSubdirectory('studio-receiver-test-')
try {
  $Version = '9.7.3'
  $result = [ordered]@{}
  . $selectPrepared
  $result.empty = $preparedInstallers.Count

  $package = $destination.CreateSubdirectory('package')
  $receipt = $destination.CreateSubdirectory('receipt')
  [IO.File]::WriteAllText((Join-Path $package.FullName 'receipt.json'), '{}')
  [IO.File]::WriteAllText((Join-Path $package.FullName 'Studio_9.7.3_x64-setup.exe'), 'installer')
  . $selectPrepared
  $result.missingReceipt = $preparedInstallers.Count

  [IO.File]::WriteAllText((Join-Path $receipt.FullName 'receipt.json'), '{}')
  [IO.File]::WriteAllText((Join-Path $package.FullName 'Studio_9.7.2_x64-setup.exe'), 'other')
  . $selectPrepared
  $result.unique = $preparedInstallers.Count
  $result.selectedName = $preparedInstallers[0].Name

  [IO.File]::WriteAllText((Join-Path $package.FullName 'Other_9.7.3_x64-setup.exe'), 'duplicate')
  . $selectPrepared
  $result.ambiguous = $preparedInstallers.Count
  $result | ConvertTo-Json -Compress
} finally {
  $temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
  if ($destination.Parent.FullName -ine $temp -or !$destination.Name.StartsWith('studio-receiver-test-')) {
    throw 'Unexpected temporary receiver test directory.'
  }
  [IO.Directory]::Delete($destination.FullName, $true)
}
`;
  const report = execFileSync(
    "pwsh.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { encoding: "utf8", timeout: 20_000, windowsHide: true },
  );
  expect(JSON.parse(report)).toEqual({
    empty: 0,
    missingReceipt: 0,
    unique: 1,
    selectedName: "Studio_9.7.3_x64-setup.exe",
    ambiguous: 2,
  });
});

windows("cleans a verified candidate in strict mode with or without a transfer report", () => {
  const script = `
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile(
  (Join-Path $PWD 'scripts/receive-windows-candidate.ps1'), [ref]$null, [ref]$parseErrors
)
if ($parseErrors) { throw 'Production receiver did not parse.' }
$branch = @($ast.EndBlock.Statements | Where-Object {
  $_ -is [Management.Automation.Language.IfStatementAst] -and $_.Extent.Text -like 'if ($report*installation*) {*'
})
if ($branch.Count -ne 1) { throw 'Cannot locate the receiver archive cleanup.' }
$cleanArchive = [scriptblock]::Create($branch[0].Extent.Text)
$rechecks = @()
function Clear-VerifiedCandidateArchive($artifact, $directory, [switch]$RecheckDigest) {
  $script:rechecks += $RecheckDigest.IsPresent
  return $true
}
$metadata = @{ artifacts = @{ candidate = 1 } }
$destination = Get-Item -LiteralPath $PWD
$report = [ordered]@{ receipt = @{ size = 1 } }
. $cleanArchive
$receiptOnly = $rechecks.Count

$report = [ordered]@{ installation = @{ verified = $true }; candidate = [ordered]@{ path = 'archive.zip'; bytes = 1 } }
. $cleanArchive
$hasArchivePath = $report.candidate.Contains('path')

$report = [ordered]@{ installation = @{ verified = $true }; reusedInstaller = $true }
. $cleanArchive
[ordered]@{ receiptOnlyCalls = $receiptOnly; hasArchivePath = $hasArchivePath; rechecks = $rechecks } |
  ConvertTo-Json -Compress
`;
  const report = execFileSync(
    "pwsh.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { encoding: "utf8", timeout: 20_000, windowsHide: true },
  );
  expect(JSON.parse(report)).toEqual({
    receiptOnlyCalls: 0,
    hasArchivePath: false,
    rechecks: [false, true],
  });
});
