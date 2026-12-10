#Requires -Version 7.4
# Probe extracted payloads on a private desktop. Only the hosted replay downloads a historical package.
[CmdletBinding(DefaultParameterSetName='NotesReplay')]
param(
  [Parameter(Mandatory)][string]$InstallerReceipt,
  [Parameter(Mandatory)][string]$SourceCommit,
  [Parameter(Mandatory, ParameterSetName='NotesReplay')]
  [Parameter(Mandatory, ParameterSetName='CurrentOnly')][string]$Receipt,
  [Parameter(ParameterSetName='NotesReplay')][ValidateSet('0.8.0','0.7.10')][string]$BaselineVersion = '0.8.0',
  [Parameter(Mandatory, ParameterSetName='InstallerOnly')][switch]$VerifyInstaller,
  [Parameter(Mandatory, ParameterSetName='CurrentOnly')][switch]$CurrentOnly,
  [Parameter(Mandatory, ParameterSetName='InstallerOnly')]
  [Parameter(Mandatory, ParameterSetName='CurrentOnly')][string]$Installer,
  [Parameter(Mandatory, ParameterSetName='InstallerOnly')]
  [Parameter(Mandatory, ParameterSetName='CurrentOnly')][string]$Version,
  [Parameter(ParameterSetName='CurrentOnly')][string]$ArchiveTool = '7z.exe',
  [Parameter(ParameterSetName='CurrentOnly')][string]$BunExecutable = 'bun'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-OrdinaryNotesPackageFile([string]$Path) {
  $file = Get-Item -LiteralPath $Path
  if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a regular candidate package file'
  }
  return $file
}

function Read-NotesCandidateInstaller([string]$ReceiptPath, [string]$ExpectedCommit, [string]$InstallerPath, [string]$ExpectedVersion) {
  if ($ExpectedCommit -cnotmatch '^[a-f0-9]{40}$') { throw 'Expected the dispatched commit SHA' }
  $receiptFile = Get-OrdinaryNotesPackageFile $ReceiptPath
  $recorded = Get-Content -LiteralPath $receiptFile.FullName -Raw | ConvertFrom-Json -AsHashtable
  if ($recorded['sourceCommit'] -cne $ExpectedCommit -or $recorded['platform'] -cne 'windows-x64' -or
      $recorded['version'] -cnotmatch '^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$') {
    throw 'Candidate receipt does not match the dispatched Windows x64 build'
  }
  if ($ExpectedVersion -and $recorded['version'] -cne $ExpectedVersion) {
    throw 'Candidate installer version differs from the expected version'
  }
  $name = $recorded['file']
  if ($name -isnot [string] -or $name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or
      !$name.EndsWith("_$($recorded['version'])_x64-setup.exe", [StringComparison]::Ordinal)) {
    throw 'Invalid Windows installer name in the candidate receipt'
  }
  if (!$InstallerPath) { $InstallerPath = Join-Path $receiptFile.DirectoryName $name }
  $installer = Get-OrdinaryNotesPackageFile $InstallerPath
  if ($installer.Name -cne $name) { throw 'Candidate installer name differs from the same-job receipt' }
  $digest = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($installer.Length -le 0 -or $installer.Length -ne $recorded['bytes'] -or $digest -cne $recorded['sha256']) {
    throw 'Candidate NSIS bytes differ from the same-job receipt'
  }
  return @{ installer=$installer; receiptSha256=(Get-FileHash -LiteralPath $receiptFile.FullName -Algorithm SHA256).Hash.ToLowerInvariant();
    installerSha256=$digest; version=$recorded['version'] }
}

if ($PSCmdlet.ParameterSetName -eq 'InstallerOnly') {
  $candidate = Read-NotesCandidateInstaller $InstallerReceipt $SourceCommit $Installer $Version
  [ordered]@{ sourceCommit=$SourceCommit; version=$candidate.version; platform='windows-x64';
    file=$candidate.installer.Name; bytes=$candidate.installer.Length; sha256=$candidate.installerSha256 } | ConvertTo-Json
  return
}

function Expand-NotesCandidate([string]$ArchiveTool, [string]$Installer, [string]$Destination) {
  & $ArchiveTool x $Installer "-o$Destination" -y | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not extract the verified NSIS payload' }
  if (Get-ChildItem -LiteralPath $Destination -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) {
    throw 'Unexpected linked path in the extracted Windows candidate'
  }
  $entries = @(Get-ChildItem -LiteralPath $Destination -Recurse -File -Filter 'zicode-studio-desktop.exe')
  if ($entries.Count -ne 1) { throw 'Expected exactly one Studio executable in the NSIS payload' }
  $exe = $entries[0]
  $notes = Get-OrdinaryNotesPackageFile (Join-Path $exe.DirectoryName 'public/native/react/notes.js')
  return @{ executable=$exe.FullName; executableSha256=(Get-FileHash -LiteralPath $exe.FullName -Algorithm SHA256).Hash.ToLowerInvariant();
    notesSha256=(Get-FileHash -LiteralPath $notes.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
}

function Get-NotesBaseline([string]$Version) {
  switch ($Version) {
    '0.8.0' {
      return @{ version='0.8.0'; bytes=370703139;
        sha256='ee36724c8be3787023d38bf8b438ba5368063b13aea158c6acf487a44538bba6';
        executableSha256='f818354e3387623f68a20dc89c01418a8473e4d645bf9ea62399468719c6c151';
        notesSha256=$null;
        url='https://github.com/ax2/zicode-studio-desktop/releases/download/v0.8.0/ZiCode.Studio.Desktop_0.8.0_x64-setup.exe' }
    }
    '0.7.10' {
      return @{ version='0.7.10'; bytes=370683834;
        sha256='81b6a923556d1542d92de2ca02e41a12245c3b3cde2e43a751a2ec18fc63773b';
        executableSha256='5b9b4e6e4a024db3b4ac129681fe2d986d8af50ddddc303a9f437b055bc3eeca';
        notesSha256='9055a71228faed02af0b1ce145380c18dd7893f982f2fb32b60d6ece21114745';
        url='https://github.com/ax2/zicode-studio-desktop/releases/download/v0.7.10/ZiCode.Studio.Desktop_0.7.10_x64-setup.exe' }
    }
    default { throw 'Unsupported Notes replay baseline' }
  }
}

$current = $PSCmdlet.ParameterSetName -ceq 'CurrentOnly'
if ($current) {
  if (!$CurrentOnly -or !$IsWindows -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
    throw 'Current candidate verification requires Windows without repository tokens'
  }
} elseif (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
  throw 'Notes candidate replay requires a disposable GitHub-hosted Windows runner without repository tokens'
}

$report = [ordered]@{ schemaVersion=1; sourceCommit=$SourceCommit; status='failed'; stage='candidate-receipt'; payloadsRemoved=$false }
$runDirectory = $null
$runnerTemp = $null
$summary = [IO.File]::Open([IO.Path]::GetFullPath($Receipt), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
  $candidate = Read-NotesCandidateInstaller $InstallerReceipt $SourceCommit $Installer $Version
  if ($current) { $report.verificationMode = 'current-package' }
  $report.candidate = [ordered]@{ version=$candidate.version; installer=$candidate.installer.Name; bytes=$candidate.installer.Length; installerSha256=$candidate.installerSha256;
    installerReceiptSha256=$candidate.receiptSha256 }
  $tempDirectory = if ($current) { [IO.Path]::GetTempPath() } else { $env:RUNNER_TEMP }
  $tempRoot = Get-Item -LiteralPath $tempDirectory
  if ($current -and ($tempRoot.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Use an ordinary Windows temporary directory for the extracted candidate'
  }
  $runnerTemp = [IO.Path]::TrimEndingDirectorySeparator($tempRoot.FullName)
  $ownedPath = Join-Path $runnerTemp ('n21-' + [guid]::NewGuid().ToString('N').Substring(0,12))
  if (Test-Path -LiteralPath $ownedPath) { throw 'A Windows Notes replay directory already exists' }
  $runDirectory = (New-Item -ItemType Directory -Path $ownedPath).FullName
  $archive = (Get-Command $ArchiveTool -CommandType Application).Source
  if (!$current) {
    $report.stage = 'public-baseline'
    $baselineSpec = Get-NotesBaseline $BaselineVersion
    $report.baseline = [ordered]@{ version=$baselineSpec.version; installerSha256=$baselineSpec.sha256 }

    $baseline = Join-Path $runDirectory 'baseline.exe'
    curl.exe --fail --location --proto '=https' --proto-redir '=https' --silent --show-error --retry 2 --max-time 300 --output $baseline $baselineSpec.url
    if ($LASTEXITCODE -ne 0) { throw "Could not download the pinned public v$BaselineVersion Windows x64 installer" }
    $baselineFile = Get-OrdinaryNotesPackageFile $baseline
    if ($baselineFile.Length -ne $baselineSpec.bytes -or (Get-FileHash -LiteralPath $baseline -Algorithm SHA256).Hash.ToLowerInvariant() -cne $baselineSpec.sha256) {
      throw "The downloaded v$BaselineVersion Windows x64 installer did not match the pinned SHA-256"
    }
    $report.baseline.bytes = $baselineFile.Length
    $old = Expand-NotesCandidate $archive $baseline (Join-Path $runDirectory 'old')
    # The verified installer digest binds every extracted resource. Historical
    # baselines can additionally pin a previously measured Notes asset digest.
    if ($old.executableSha256 -cne $baselineSpec.executableSha256 -or
        ($baselineSpec.notesSha256 -and $old.notesSha256 -cne $baselineSpec.notesSha256)) {
      throw "The extracted v$BaselineVersion executable or Notes asset did not match its verified original bytes"
    }
    $report.baseline.executableSha256 = $old.executableSha256
    $report.baseline.notesAssetSha256 = $old.notesSha256
  }
  $report.stage = 'candidate-payload'
  $new = Expand-NotesCandidate $archive $candidate.installer.FullName (Join-Path $runDirectory 'new')
  $boundCandidate = Read-NotesCandidateInstaller $InstallerReceipt $SourceCommit $Installer $Version
  if ($boundCandidate.installerSha256 -cne $candidate.installerSha256 -or $boundCandidate.receiptSha256 -cne $candidate.receiptSha256) {
    throw 'The candidate installer or its receipt changed during extraction'
  }
  $report.candidate.executableSha256 = $new.executableSha256
  $report.candidate.notesAssetSha256 = $new.notesSha256

  $report.stage = 'isolated-replay'
  $replayPath = Join-Path $runDirectory 'replay.json'
  try {
    $replayArguments = @{
      NewExecutable=$new.executable; NewExecutableSha256=$new.executableSha256; NewNotesSha256=$new.notesSha256
      Receipt=$replayPath; BunExecutable=$BunExecutable
    }
    if ($current) {
      $replayArguments.CurrentOnly = $true
    } else {
      $replayArguments.OldExecutable = $old.executable
      $replayArguments.OldExecutableSha256 = $old.executableSha256
      $replayArguments.OldNotesSha256 = $old.notesSha256
    }
    & "$PSScriptRoot/verify-windows-notes-restart.ps1" @replayArguments | Out-Null
  } finally {
    if (Test-Path -LiteralPath $replayPath -PathType Leaf) {
      $report.replay = Get-Content -LiteralPath $replayPath -Raw | ConvertFrom-Json -AsHashtable
    }
  }
  if (!$report.Contains('replay') -or $report.replay.status -cne 'passed') { throw 'The three-phase replay did not produce a passing receipt' }
  if ($current -and $report.replay['verificationMode'] -cne 'current-package') {
    throw 'The replay receipt must use only the current package'
  }
  $report.status = 'passed'
} catch {
  $report.error = $_.Exception.Message
  throw
} finally {
  if ($runDirectory -and (Test-Path -LiteralPath $runDirectory)) {
    try {
      $resolved = Get-Item -LiteralPath $runDirectory
      if ($resolved.FullName -ine $runDirectory -or $resolved.Parent.FullName -ine $runnerTemp -or $resolved.Name -cnotmatch '^n21-[a-f0-9]{12}$' -or
          ($resolved.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
          (Get-ChildItem -LiteralPath $resolved.FullName -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1)) {
        throw 'Refusing to remove a path outside the owned runner extraction directory'
      }
      Remove-Item -LiteralPath $resolved.FullName -Recurse -Force
      $report.payloadsRemoved = !(Test-Path -LiteralPath $runDirectory)
    } catch { $report.cleanupError = $_.Exception.Message }
  }
  if (!$report.payloadsRemoved) { $report.status = 'failed' }
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Depth 12) + "`n")
    $summary.Write($bytes, 0, $bytes.Length)
  } finally { $summary.Dispose() }
}
if ($report.status -cne 'passed') { throw 'Notes verification or payload cleanup failed; see the replay receipt' }
