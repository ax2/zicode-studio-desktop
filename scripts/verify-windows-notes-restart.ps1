#Requires -Version 7.4
[CmdletBinding(DefaultParameterSetName='Migration')]
param(
  [Parameter(Mandatory, ParameterSetName='Migration')][string]$OldExecutable,
  [Parameter(Mandatory, ParameterSetName='Migration')][string]$OldExecutableSha256,
  [Parameter(Mandatory, ParameterSetName='Migration')][string]$OldNotesSha256,
  [Parameter(Mandatory, ParameterSetName='CurrentOnly')][switch]$CurrentOnly,
  [Parameter(Mandatory)][string]$NewExecutable,
  [Parameter(Mandatory)][string]$NewExecutableSha256,
  [Parameter(Mandatory)][string]$NewNotesSha256,
  [Parameter(Mandatory)][string]$Receipt,
  [string]$BunExecutable = 'bun'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This candidate verifier requires Windows' }
. "$PSScriptRoot/windows-notes-restart-sequence.ps1"

function Assert-GuiExecutable([string]$Path) {
  $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
  try {
    if ($reader.ReadUInt16() -ne 0x5A4D) { throw 'Expected a Windows PE executable' }
    $reader.BaseStream.Position = 0x3c
    $header = $reader.ReadInt32()
    if ($header -lt 64 -or $header + 94 -gt $reader.BaseStream.Length) { throw 'Invalid Windows PE header' }
    $reader.BaseStream.Position = $header
    if ($reader.ReadUInt32() -ne 0x4550) { throw 'Invalid Windows PE signature' }
    $reader.BaseStream.Position = [long]$header + 24 + 68
    if ($reader.ReadUInt16() -ne 2) { throw 'Use the packaged Windows GUI candidate, not the shared Debug executable' }
  } finally { $reader.Dispose() }
}

function Read-Candidate([string]$Path, [string]$ExecutableSha256, [string]$NotesSha256) {
  if ($ExecutableSha256 -notmatch '^[a-f0-9]{64}$' -or $NotesSha256 -notmatch '^[a-f0-9]{64}$') {
    throw 'Provide the expected SHA-256 of the executable and packaged Notes resource'
  }
  $file = Get-Item -LiteralPath $Path
  if ($file.PSIsContainer -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint -or $file.Name -ine 'zicode-studio-desktop.exe') {
    throw 'Provide the original installed or extracted Studio executable'
  }
  if ((Get-FileHash -LiteralPath $file.FullName).Hash -ine $ExecutableSha256) { throw 'Candidate executable SHA-256 mismatch' }
  Assert-GuiExecutable $file.FullName
  $notes = Get-Item -LiteralPath (Join-Path $file.DirectoryName 'public/native/react/notes.js')
  if ($notes.PSIsContainer -or $notes.Attributes -band [IO.FileAttributes]::ReparsePoint -or
      (Get-FileHash -LiteralPath $notes.FullName).Hash -ine $NotesSha256) { throw 'Candidate Notes resource SHA-256 mismatch' }
  return @{ Executable=$file.FullName; Directory=$file.DirectoryName; ExecutableSha256=$ExecutableSha256.ToLowerInvariant(); NotesSha256=$NotesSha256.ToLowerInvariant() }
}

function Wait-QuietProfile([string]$Profile) {
  $lock = Join-Path $Profile 'profile.lock'
  $deadline = [DateTime]::UtcNow.AddSeconds(6)
  while (Test-Path -LiteralPath $lock -PathType Leaf) {
    try {
      $handle = [IO.File]::Open($lock, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
      $handle.Dispose()
      return
    } catch {
      $cause = $_.Exception.GetBaseException()
      if ($cause -isnot [IO.IOException] -or ($cause.HResult -band 0xFFFF) -notin 32, 33 -or [DateTime]::UtcNow -ge $deadline) { throw }
      Start-Sleep -Milliseconds 100
    }
  }
}

$old = $null
if ($PSCmdlet.ParameterSetName -ceq 'Migration') {
  $old = Read-Candidate $OldExecutable $OldExecutableSha256 $OldNotesSha256
} elseif (!$CurrentOnly) {
  throw 'Current-only verification requires -CurrentOnly'
}
$new = Read-Candidate $NewExecutable $NewExecutableSha256 $NewNotesSha256
if (!$old) {
  # The seed probe creates the synthetic draft fixture. Reuse the same verified package for every launch.
  $old = $new
} elseif ($old.ExecutableSha256 -ceq $new.ExecutableSha256) {
  throw 'The baseline and migration candidate executables must be distinct'
}
$bun = (Get-Command $BunExecutable -CommandType Application -ErrorAction Stop).Source
$receiptPath = [IO.Path]::GetFullPath($Receipt)
# Reserve the receipt without overriding an existing file before any process starts.
$receiptFile = [IO.File]::Open($receiptPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)

$root = $null
$client = $null
$desktop = [IntPtr]::Zero
$leftover = $false
$phases = [Collections.Generic.List[object]]::new()
$report = [ordered]@{ schemaVersion=1; phases=$phases; profileRemoved=$false; privateDesktopClosed=$false; status='failed' }
if ($CurrentOnly) { $report.verificationMode = 'current-package' }
try {
  . "$PSScriptRoot/windows-notes-restart-platform.ps1"
  $root = [IO.Directory]::CreateTempSubdirectory('studio-notes-restart-').FullName
  $profile = Join-Path $root 'profile'
  $launchEnvironment = Get-NotesCandidateEnvironment $root
  $client = New-NotesLoopbackClient
  $desktopName = 'StudioNotes-' + [guid]::NewGuid().ToString('N')
  $desktop = [Issue64Gui]::CreateDesktop($desktopName,[IntPtr]::Zero,[IntPtr]::Zero,0,0x1ff,[IntPtr]::Zero)
  if ($desktop -eq [IntPtr]::Zero) { throw 'Could not create the isolated Studio test desktop' }

  Invoke-NotesRestartSequence $old $new $phases -Start {
    param($candidate)
    Wait-QuietProfile $profile
    $portFile = Join-Path $profile 'data/webview/EBWebView/DevToolsActivePort'
    if (Test-Path -LiteralPath $portFile) {
      $oldPortFile = Get-Item -LiteralPath $portFile
      if ($oldPortFile.PSIsContainer -or $oldPortFile.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid stale private debugger receipt' }
      Remove-Item -LiteralPath $portFile -ErrorAction Stop
    }
    if ((Get-FileHash -LiteralPath $candidate.Executable).Hash -ine $candidate.ExecutableSha256) { throw 'Candidate changed before startup' }
    [StudioNotesCandidateProcess]::StartNotes($candidate.Executable, $profile, $candidate.Directory, $desktopName, $launchEnvironment)
  } -WaitForHost {
    param($run, $candidate, $record)
    Wait-NotesCandidateEndpoints $run $candidate $desktop $profile $client $record
  } -Verify {
    param($phase, $candidate, $endpoints)
    Invoke-NotesCandidateProbe $bun $phase $endpoints $profile $candidate.NotesSha256 $launchEnvironment
  } -Stop {
    param($run)
    try { $run.Stop($desktop) }
    catch { $script:leftover = $true; throw }
    finally { $run.Dispose() }
  } -Reserve {
    param($port)
    New-NotesPortReservation $port
  } -Release {
    param($listener)
    $listener.Stop()
  }
  $report.status = 'passed'
} catch {
  $report.error = $_.Exception.Message
  throw
} finally {
  if ($client) { $client.Dispose() }
  if ($desktop -ne [IntPtr]::Zero) { $report.privateDesktopClosed = [Issue64Gui]::CloseDesktop($desktop) }
  if ($root) {
    $report.retainedDiagnosticDirectory = $root
    if (!$leftover -and !(($phases | Where-Object { $_.Contains('ownedProcessesRemaining') -and $_.ownedProcessesRemaining -ne 0 }))) {
      try {
        Wait-QuietProfile $profile
        Remove-NotesCandidateFiles $root
        $report.profileRemoved = !(Test-Path -LiteralPath $root)
        if ($report.profileRemoved) { $report.Remove('retainedDiagnosticDirectory') }
      } catch { $report.cleanupError = $_.Exception.Message }
    }
  }
  if (!$report.profileRemoved -or !$report.privateDesktopClosed) { $report.status = 'failed' }
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Depth 10) + "`n")
    $receiptFile.Write($bytes, 0, $bytes.Length)
  } finally { $receiptFile.Dispose() }
}
if ($report.status -cne 'passed') { throw 'Candidate checks or cleanup did not complete; see the verification receipt' }
$report | ConvertTo-Json -Depth 10
