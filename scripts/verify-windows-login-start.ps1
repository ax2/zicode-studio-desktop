#Requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$ReceiveReport,
  [Parameter(Mandatory)][long]$CandidateRunId,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$SourceCommit,
  [Parameter(Mandatory)][string]$Receipt,
  [switch]$ConfigMigration,
  [switch]$BookmarkRetry
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
  throw 'Installed login smoke requires a disposable GitHub-hosted Windows runner without repository tokens'
}

$entry = 'ZiCode Studio Desktop'
$worker = 'ZiCode Studio Automation'
$registry = 'Software\Microsoft\Windows\CurrentVersion'
$runKey = "$registry\Run"
$uninstallKey = "$registry\Uninstall\$entry"
$userKey = [Microsoft.Win32.Registry]::CurrentUser
$machineKey = [Microsoft.Win32.Registry]::LocalMachine

function Read-Value($Hive, [string]$SubKey, [string]$Name) {
  $key = $Hive.OpenSubKey($SubKey)
  if (!$key) { return }
  try { $key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
  finally { $key.Dispose() }
}

function Run-Setup([string]$Image, [string]$Arguments) {
  $process = Start-Process -FilePath $Image -ArgumentList $Arguments -WindowStyle Hidden -PassThru
  try {
    if (!$process.WaitForExit(120000)) {
      $process.Kill($true)
      [void]$process.WaitForExit(3000)
      throw 'Owned NSIS process timed out'
    }
    if ($process.ExitCode -ne 0) { throw "NSIS process exited with code $($process.ExitCode)" }
  } finally { $process.Dispose() }
}

function Wait-Window([IntPtr]$Window, [bool]$Restored) {
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  while ([DateTime]::UtcNow -lt $deadline) {
    if ([StudioNotesCandidateProcess]::Restored($Window) -eq $Restored) { return }
    Start-Sleep -Milliseconds 150
  }
  throw "The original native window did not reach restored=$Restored"
}

function Invoke-LoginCleanupStep([string]$Name, [scriptblock]$Operation, [Collections.Generic.List[string]]$Errors) {
  try {
    & $Operation | Out-Null
    return $true
  } catch {
    $Errors.Add("${Name}: $($_.Exception.Message)")
    return $false
  }
}

function Check-AbsentRegistration {
  if ($null -ne (Read-Value $userKey $runKey $entry) -or
      $null -ne (Read-Value $machineKey $runKey $entry) -or
      $null -ne (Read-Value $userKey $runKey $worker)) { throw 'Unexpected existing Studio startup entry' }
}

$root = [IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'), ('Studio Login Test ' + [guid]::NewGuid().ToString('N').Substring(0, 10)))
$installed = Join-Path $root 'Installed Studio'
$exe = Join-Path $installed 'zicode-studio-desktop.exe'
$uninstaller = Join-Path $installed 'uninstall.exe'
$expectedCommand = '"' + $exe + '" --zicode-studio-login'
$normalData = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'zicode'
$desktopName = 'StudioLogin-' + [guid]::NewGuid().ToString('N')
$report = [ordered]@{ schemaVersion=1; status='failed'; stage='provenance'; candidateRunId=$CandidateRunId
  sourceCommit=$SourceCommit; defaultOff=$false; registeredForTestUser=$false; exactCommand=$false
  existingInstanceRestored=$false; removedNewEntry=$false; ownedProcessesStopped=$false; systemLoginTested=$false }
$summary = [IO.File]::Open([IO.Path]::GetFullPath($Receipt), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
$desktop = [IntPtr]::Zero
$primary = $null
$secondary = $null
$client = $null
$process = $null
$webview = $null
$installationOwned = $false
try {
  $received = Get-Content -LiteralPath $ReceiveReport -Raw | ConvertFrom-Json -AsHashtable
  $verified = $received['installation']['verified']
  $setup = Get-Item -LiteralPath $received['installation']['installer']
  if ($CandidateRunId -le 0 -or $received['runId'] -ne $CandidateRunId -or $verified['runId'] -ne $CandidateRunId -or
      $received['sourceCommit'] -cne $SourceCommit -or $verified['sourceCommit'] -cne $SourceCommit -or
      $verified['platform'] -cne 'windows-x64' -or $verified['sha256'] -cnotmatch '^[0-9a-f]{64}$' -or
      $verified['receiptSha256'] -cnotmatch '^[0-9a-f]{64}$' -or $verified['version'] -cnotmatch '^\d+\.\d+\.\d+$' -or
      $verified['file'] -cne $setup.Name -or $verified['bytes'] -ne $setup.Length -or
      $setup.PSIsContainer -or ($setup.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Installer does not match the independently verified Windows candidate receipt'
  }
  $report.installerSha256 = $verified['sha256']
  $report.stage = 'fresh-runner'
  if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $normalData) -or
      (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.zicode')) -or
      (Test-Path -LiteralPath "HKCU:\$uninstallKey") -or (Test-Path -LiteralPath "HKLM:\$uninstallKey") -or
      (Get-Process zicode-studio-desktop -ErrorAction SilentlyContinue)) { throw 'Expected a fresh disposable Studio account' }
  Check-AbsentRegistration
  . "$PSScriptRoot/windows-notes-restart-platform.ps1"
  . "$PSScriptRoot/windows-installed-login-webview.ps1"
  if ($BookmarkRetry) {
# This disposable runner has no other Studio sessions. Its normal desktop
# keeps the WebView process in the same job as the application.
if(Get-Process -Name zicode-studio-desktop -ErrorAction SilentlyContinue){throw 'The hosted session already has a Studio process'}
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class HostedDesktop {
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern IntPtr OpenDesktop(string name, uint flags, bool inherit, uint access);
}
"@
$desktopName='Default'
$desktop=[HostedDesktop]::OpenDesktop($desktopName,0,$false,0x41)
if($desktop -eq [IntPtr]::Zero){throw 'Cannot access the hosted guest desktop'}
  } else {
  $desktop = [Issue64Gui]::CreateDesktop($desktopName, [IntPtr]::Zero, [IntPtr]::Zero, 0, 0x1ff, [IntPtr]::Zero)
  if ($desktop -eq [IntPtr]::Zero) { throw 'Could not create the private test desktop' }
  }

  $report.stage = 'normal-install'
  # Keep the attested bytes locked between hashing and Windows opening the installer.
  $lock = [IO.File]::Open($setup.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($lock)) -ine $report.installerSha256) {
      throw 'The installer digest changed after provenance verification'
    }
    Run-Setup $setup.FullName "/S /NS /D=$installed"
  } finally { $lock.Dispose() }
  $location = Read-Value $userKey $uninstallKey 'InstallLocation'
  if (!$location -or $location.Trim('"') -ine $installed -or
      (Read-Value $userKey $uninstallKey 'MainBinaryName') -cne 'zicode-studio-desktop.exe' -or
      !(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $uninstaller -PathType Leaf)) {
    throw 'NSIS did not register the installed executable and uninstaller for the test user'
  }
  $installationOwned = $true
  if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -notin @($verified['version'], "$($verified['version']).0")) {
    throw 'Installed executable version differs from the candidate'
  }
  $report.executableSha256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
  Check-AbsentRegistration

  if ($BookmarkRetry) {
    $report.stage = 'bookmark-retry'
    if ($env:GITHUB_REF -cne 'refs/heads/test/1256-installed-bookmark-retry' -or
        $CandidateRunId -ne 48970796960 -or $SourceCommit -cne 'f2fd44aafa87ccb6d4a8d1cd127557fee93cd8d6' -or
        $report.executableSha256 -cne '9f3fdd8fb1957388e28bb57af7a55d43c1ab55c9bad51356b600ad7ad2666e10') { throw 'Unexpected QA candidate' }
    $client = New-NotesLoopbackClient
    $arguments = @()
    foreach ($role in 'sender','receiver') {
      $profile = Join-Path $root "profile-$role"
      if (Test-Path -LiteralPath $profile) { throw 'Profile must be fresh' }
      $environment = Get-NotesCandidateEnvironment (Join-Path $root $role)
      $environment = [string[]]@($environment | ForEach-Object {
        if ($_ -like 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=*') {
          "$_ --disable-background-networking --disable-component-update --proxy-server=http://127.0.0.1:1 --proxy-bypass-list=127.0.0.1;localhost"
        } else { $_ }
      })
      $child = [StudioNotesCandidateProcess]::Start($exe,$profile,$installed,$desktopName,$environment)
      if ($role -eq 'sender') { $primary=$child } else { $secondary=$child }
      $report[$role] = [ordered]@{}
      $endpoint = Wait-NotesCandidateEndpoints $child @{Executable=$exe} $desktop $profile $client $report[$role]
      if ((Get-Content -LiteralPath "$profile/profile.json" -Raw).Trim() -cne '{"schemaVersion":1,"kind":"zicode-isolated-desktop"}') { throw 'Profile marker missing' }
      $arguments += $endpoint.Debugger.AbsoluteUri,$endpoint.Host.AbsoluteUri
    }
    $response = & node "$PSScriptRoot/probes/installed-bookmark-retry.mjs" @arguments
    $report.bookmarks = $response | ConvertFrom-Json -AsHashtable
    if (!$report.bookmarks.receiverReadBack -or !$report.bookmarks.sourceIntact -or
        !$report.bookmarks.staleRejected -or !$report.bookmarks.freshApproved -or $report.bookmarks.sequence -ne 1) {
      throw 'Incomplete bookmark verification'
    }
  } else {

  $report.stage = 'normal-settings'
  # Keep the actual disposable runner profile and the application's ordinary paths.
  # Limit the child environment and leave WebView debugging disabled.
  $environment = Get-NotesCandidateEnvironment $root
  $normalEnvironment = @($environment | Where-Object { $_ -notmatch '^(USERPROFILE|APPDATA|LOCALAPPDATA|WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS)=' })
  foreach ($name in 'USERPROFILE','APPDATA','LOCALAPPDATA') {
    $normalEnvironment += "$name=$([Environment]::GetEnvironmentVariable($name))"
  }
  if (Test-Path -LiteralPath $normalData) { throw 'The installed login profile already existed before Studio started' }
  if ($ConfigMigration) {
    $report.stage = 'seed-config'
    . "$PSScriptRoot/windows-installed-config-fixture.ps1"
    $cases = New-StudioMigrationFixture ([Environment]::GetFolderPath('UserProfile')) ([Environment]::GetFolderPath('LocalApplicationData'))
    $report.stage = 'installed-startup'
  }
  $primary = [StudioNotesCandidateProcess]::StartInstalled($exe, $false, $installed, $desktopName, $normalEnvironment)
  $client = New-NotesLoopbackClient
  $process = [Diagnostics.Process]::GetProcessById($primary.Id)
  if ([Issue64Gui]::Image($primary.Handle) -ine $exe -or !$primary.OwnsProcess([uint32]$process.Id)) {
    throw 'Started a different or unowned installed Studio process'
  }
  $appStartedUtc = $process.StartTime.ToUniversalTime()
  $deadline = [DateTime]::UtcNow.AddSeconds(65)
  do {
    if ($process.HasExited) { throw 'Normal Studio process exited before its main window was ready' }
    $origin = Find-InstalledStartupHost $process $client
    $windows = @([Issue64Gui]::Windows($desktop, $primary.Id) | Where-Object {
      [Issue64Gui]::Text($_) -ceq 'ZiCode Studio Desktop' -and [StudioNotesCandidateProcess]::Restored($_)
    })
    if ($origin -and $windows.Count -eq 1) {
      $webview = Find-StudioLoginWebView $normalData $appStartedUtc
      if ($webview) { break }
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  if (!$origin -or $windows.Count -ne 1 -or !$webview) { throw 'The installed Host, owned window and fresh WebView were not ready' }
  $original = $windows[0]
  $report.webview = [ordered]@{
    processId = $webview.processId
    jobMember = $primary.OwnsProcess($webview.processId)
    freshProfileVerified = $true
    exited = $false
  }
  function Invoke-LoginWindow([ValidateSet('enable','close','disable')][string]$Action) {
    if ($process.HasExited -or (Find-InstalledStartupHost $process $client) -ne $origin -or
        [Issue64Gui]::Windows($desktop, $primary.Id) -notcontains $original -or
        ![StudioNotesCandidateProcess]::Restored($original)) {
      throw 'The tested installed process no longer owns the normal window and verified Host'
    }
    # Release UI Automation's provider connections before hiding or stopping Studio.
    $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $PSHOME 'pwsh.exe'))
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($argument in '-NoProfile', '-NonInteractive', '-File', "$PSScriptRoot/windows-installed-login-uia.ps1",
        '-DesktopName', $desktopName, '-WindowHandle', $original.ToInt64().ToString(),
        '-TargetPid', $primary.Id.ToString(), '-Action', $Action) {
      $start.ArgumentList.Add($argument)
    }
    $probe = [Diagnostics.Process]::Start($start)
    try {
      $stdout = $probe.StandardOutput.ReadToEndAsync()
      $stderr = $probe.StandardError.ReadToEndAsync()
      if (!$probe.WaitForExit(40000)) { throw 'The owned Settings UI Automation probe timed out' }
      if ($probe.ExitCode) { throw "Settings UI Automation failed: $($stderr.GetAwaiter().GetResult().Trim())" }
      $result = $stdout.GetAwaiter().GetResult().Trim()
      $expected = if ($Action -ceq 'close') { @('close-request') } else { @('settings-navigation/toggle','toggle') }
      if ($result -cnotin $expected) { throw 'Unexpected private window probe response' }
      return $result
    } finally {
      try {
        if (!$probe.HasExited) {
          $probe.Kill()
          if (!$probe.WaitForExit(3000)) { throw 'The owned private window probe did not exit' }
        }
      } finally { $probe.Dispose() }
    }
  }

  if ($ConfigMigration) {
    $report.stage = 'config-migration'
    $report.migrations = Test-StudioMigrationFixture $cases
    Check-AbsentRegistration
  } else {
    $report.uiAutomation = [ordered]@{ ownedWindow=$true; enabled=$null; disabled=$null }
    $report.uiAutomation.enabled = Invoke-LoginWindow 'enable'
    $report.defaultOff = $true
    $command = Read-Value $userKey $runKey $entry
    if ($command -cne $expectedCommand -or $null -ne (Read-Value $machineKey $runKey $entry) -or
        $null -ne (Read-Value $userKey $runKey $worker)) { throw 'The user startup entry was not the exact independent Studio command' }
    $report.registeredForTestUser = $true
    $report.exactCommand = $true

    $report.stage = 'existing-instance'
    $report.uiAutomation.close = Invoke-LoginWindow 'close'
    Wait-Window $original $false
    if ((Read-Value $userKey $runKey $entry) -cne $expectedCommand) { throw 'Startup command changed before execution' }
    # The exact reported command was checked above. Start only that installed exe
    # and marker, by native process handle. No shell evaluation of registry text.
    $secondary = [StudioNotesCandidateProcess]::StartInstalled($exe, $true, $installed, $desktopName, $normalEnvironment)
    Wait-Window $original $true
    [uint32]$secondaryExit = 1
    if ([Issue64Gui]::WaitForSingleObject($secondary.Handle, 5000) -ne 0 -or
        ![Issue64Gui]::GetExitCodeProcess($secondary.Handle, [ref]$secondaryExit) -or $secondaryExit -ne 0 -or
        [Issue64Gui]::WaitForSingleObject($primary.Handle, 0) -ne 258 -or
        [Issue64Gui]::Windows($desktop, $primary.Id) -notcontains $original) {
      throw 'Login command did not return to the same running instance'
    }
    $report.existingInstanceRestored = $true

    $report.stage = 'remove-entry'
    $report.uiAutomation.disabled = Invoke-LoginWindow 'disable'
    Check-AbsentRegistration
    $report.removedNewEntry = $true
  }
  }
  $report.stage = 'cleanup'
  $report.status = 'passed'
} catch {
  $report.error = $_.Exception.Message
} finally {
  $cleanupErrors = [Collections.Generic.List[string]]::new()
  try {
    [void](Invoke-LoginCleanupStep 'Release probes' {
      try { if ($client) { $client.Dispose() } } finally { if ($process) { $process.Dispose() } }
    } $cleanupErrors)

    $report.ownedProcessesStopped = $true
    foreach ($child in @($secondary, $primary)) {
      if (!$child) { continue }
      $stopped = Invoke-LoginCleanupStep "Stop owned process $($child.Id)" {
        try {
          if ($child.Stop($desktop) -ne 0) { throw 'Owned Studio processes did not stop' }
        } finally { $child.Dispose() }
      } $cleanupErrors
      if (!$stopped) { $report.ownedProcessesStopped = $false }
    }
    [void](Invoke-LoginCleanupStep 'Close owned desktop' {
      if ($desktop -ne [IntPtr]::Zero -and ![Issue64Gui]::CloseDesktop($desktop)) { throw 'The private desktop did not close' }
    } $cleanupErrors)

    if ($webview) {
      [void](Invoke-LoginCleanupStep 'Observe verified WebView shutdown' {
        # The WebView2 browser process may live outside our Job. Observe its own
        # exit after the owned app stops; no independent process is terminated.
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        do {
          $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($webview.processId)"
          if (!$owner -or ($owner.CreationDate -and ([DateTime]$owner.CreationDate).ToUniversalTime() -ne $webview.startedUtc)) {
            $report.webview.exited = $true
            break
          }
          Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $deadline)
        if (!$report.webview.exited) { throw 'The verified WebView did not exit after Studio stopped' }
      } $cleanupErrors)
    }

    if ($installationOwned) {
      [void](Invoke-LoginCleanupStep 'Clear owned installation and registration' {
        $key = $userKey.OpenSubKey($runKey, $true)
        if ($key) {
          try {
            $actual = $key.GetValue($entry, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($null -ne $actual) {
              if ($actual -cne $expectedCommand) { throw 'A different command appeared in the runner startup entry' }
              $key.DeleteValue($entry, $false)
            }
          } finally { $key.Dispose() }
        }
        Check-AbsentRegistration
        Run-Setup $uninstaller "/S _?=$installed"
        if ((Test-Path -LiteralPath "HKCU:\$uninstallKey") -or (Test-Path -LiteralPath $exe)) {
          throw 'Uninstall did not clear the owned runner registration and application'
        }
      } $cleanupErrors)
    }
  } catch {
    $cleanupErrors.Add($_.Exception.Message)
  } finally {
    if ($cleanupErrors.Count) {
      $report.status = 'failed'
      $report.cleanupError = $cleanupErrors -join [Environment]::NewLine
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Depth 6) + [Environment]::NewLine)
    try { $summary.Write($bytes, 0, $bytes.Length) } finally { $summary.Dispose() }
  }
}
if ($report.status -cne 'passed') { throw 'Installed Windows acceptance failed; see the receipt' }
