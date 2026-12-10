import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const windows = process.platform === "win32" ? it : it.skip;

windows("appends two staged candidate ranges in order and preserves an existing prefix on failure", () => {
  const script = `
$ErrorActionPreference = 'Stop'
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
  (Join-Path $PWD 'scripts/receive-windows-candidate.ps1'), [ref]$null, [ref]$parseErrors
)
if ($parseErrors) { throw 'Production receiver did not parse.' }
$parallel = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -eq 'Copy-ParallelCandidateRanges'
}, $false)
. ([scriptblock]::Create($parallel.Extent.Text))
function Read-DownloadBytes {}
function Copy-ArchiveRange(
    $OutputStream, [long]$ExpectedSize, [long]$ArtifactId,
    [long]$RangeStart = 0, [long]$RangeEnd = -1, [switch]$Quiet
) {
  $content = [Text.Encoding]::ASCII.GetBytes('abcdefghijklmnop')
  if ($ExpectedSize -ne $content.Length -or !$Quiet) { throw 'Unexpected test range.' }
  $OutputStream.Write($content, [int]$RangeStart, [int]($RangeEnd - $RangeStart + 1))
  if ($ArtifactId -eq 2 -and $RangeStart -gt 6) { throw 'Simulated incomplete response.' }
}
$results = foreach ($artifact in 1,2) {
  $archive = [IO.MemoryStream]::new()
  try {
    $archive.Write([Text.Encoding]::ASCII.GetBytes('abcde'))
    $failed = $false
    try { Copy-ParallelCandidateRanges $archive 16 $artifact } catch { $failed = $true }
    @{ bytes = [Text.Encoding]::ASCII.GetString($archive.ToArray()); failed = $failed }
  } finally { $archive.Dispose() }
}
ConvertTo-Json -Compress -InputObject @($results)
`;
  const report = execFileSync(
    "pwsh.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { encoding: "utf8", timeout: 20_000, windowsHide: true },
  );
  expect(JSON.parse(report)).toEqual([
    { bytes: "abcdefghijklmnop", failed: false },
    { bytes: "abcde", failed: true },
  ]);
});
