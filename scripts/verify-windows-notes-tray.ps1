#requires -Version 7.0
# Observe real WebView pulses while Studio is in the tray. This test has no
# credential access and never configures or starts a remote transfer.
[CmdletBinding()]
param(
  [ValidateRange(90, 1800)][int]$Seconds = 420
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Requires a Windows desktop with a notification area.' }
$repo = Split-Path $PSScriptRoot
$exe = (Get-Item -LiteralPath (Join-Path $repo 'target/debug/zicode-studio-desktop.exe')).FullName
$profileRoot = Join-Path $repo '.cache/task-scratch/1505-notes-tray'
if (Test-Path -LiteralPath $profileRoot) {
  $dir = Get-Item -LiteralPath $profileRoot
  if (!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-Content -LiteralPath (Join-Path $profileRoot 'profile.json') -Raw | ConvertFrom-Json).kind -cne 'zicode-isolated-desktop') {
    throw 'Expected an isolated QA profile.'
  }
}
$log = Join-Path $profileRoot 'data/logs/ZiCode Studio Desktop.log'
function Get-NotesTickCount([string]$Visibility) {
  if (!(Test-Path -LiteralPath $log)) { return 0 }
  return @(Select-String -LiteralPath $log -SimpleMatch "[notes-sync] tick visible=$Visibility").Count
}
$initialVisible = Get-NotesTickCount 'true'
$initialHidden = Get-NotesTickCount 'false'
$start = [Diagnostics.ProcessStartInfo]::new($exe)
$start.WorkingDirectory = Split-Path $exe
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.ArgumentList.Add('--isolated-profile')
$start.ArgumentList.Add($profileRoot)
$start.Environment['ZICODE_NOTES_TICK_TRACE'] = '1'
$app = [Diagnostics.Process]::Start($start)
try {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ($true) {
    $app.Refresh()
    if ($app.HasExited) { throw 'Studio exited before its first foreground tick.' }
    if ($clock.Elapsed.TotalSeconds -ge 120) { throw 'Missing visible tick. Check the Debug build and desktop session.' }
    if ($app.MainWindowTitle -ceq 'ZiCode Studio Desktop' -and (Get-NotesTickCount 'true') -gt $initialVisible) { break }
    Start-Sleep -Milliseconds 500
  }
  $visible = Get-NotesTickCount 'true'
  if (!$app.CloseMainWindow()) { throw 'Could not send the window to the tray.' }
  $clock.Restart()
  $seen = 0
  $last = 0
  $longest = 0
  while ($clock.Elapsed.TotalSeconds -lt $Seconds) {
    Start-Sleep -Milliseconds 500
    # The single-instance helper still owns a window after the workspace hides.
    # Read the actual workspace visibility recorded by the Rust command.
    if ($app.HasExited) { throw 'Studio exited instead of remaining in the tray.' }
    if ((Get-NotesTickCount 'true') -gt $visible) {
      throw 'Studio did not stay hidden.'
    }
    $count = (Get-NotesTickCount 'false') - $initialHidden
    if ($count -gt $seen) {
      $now = $clock.Elapsed.TotalSeconds
      $longest = [Math]::Max([double]$longest, ($now - $last))
      $last = $now
      $seen = $count
      Write-Host ("Hidden tick {0} at {1:N1}s" -f $seen, $now)
    }
  }
  $longest = [Math]::Max([double]$longest, ($clock.Elapsed.TotalSeconds - $last))
  [pscustomobject]@{ Seconds = $Seconds; HiddenTicks = $seen; MaxObservedGapSeconds = [Math]::Round($longest, 1) }
  # Allow a throttled minute plus polling jitter. Always include the final quiet period.
  if (!$seen -or $longest -gt 65) { throw 'Hidden WebView stopped delivering regular sync ticks.' }
} finally {
  try {
    if (!$app.HasExited) { $app.Kill(); $app.WaitForExit() }
  } finally { $app.Dispose() }
}
