#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$ReceiveReport,[Parameter(Mandatory)][string]$Receipt,[switch]$KeepPayload)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
  throw 'Update UI preflight requires the disposable hosted Windows session without repository tokens'
}
$source='25bbc4b10d62f22c3f2eeacf6d5768860cdbc6aa'
$version='0.8.19'
$raw=Get-Content -LiteralPath $ReceiveReport -Raw | ConvertFrom-Json -AsHashtable
$verified=$raw.installation.verified
$installer=Get-Item -LiteralPath $raw.installation.installer
$sha='adc38e54813a52de1fbefd26e441394e18848cf0cce9a0e502e95da763a801b1'
if ($raw.runId -ne 48709048696 -or $verified.runId -ne $raw.runId -or $raw.sourceCommit -cne $source -or
    $verified.sourceCommit -cne $source -or $verified.version -cne $version -or $verified.platform -cne 'windows-x64' -or
    $verified.sha256 -cne $sha -or $verified.receiptSha256 -cnotmatch '^[0-9a-f]{64}$' -or
    $installer.Name -cne "ZiCode Studio Desktop_${version}_x64-setup.exe" -or $verified.file -cne $installer.Name -or
    $verified.bytes -ne $installer.Length -or $installer.PSIsContainer -or ($installer.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash -ine $sha) {
  throw 'The exact attested v0.8.19 Windows candidate is required'
}
if (Get-Process -Name zicode-studio-desktop -ErrorAction SilentlyContinue) { throw 'The hosted session already has a Studio process' }
$proof=[ordered]@{status='failed';stage='tray-desktop'; sourceCommit=$source; candidateRunId=$raw.runId; installerSha256=$sha;
  exactCandidateLaunch=$false; settings=$null; notificationIcon=$null; ownedProcessesStopped=$false; error=$null}
$receiptFile=[IO.File]::Open([IO.Path]::GetFullPath($Receipt),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
$root=$run=$client=$null
$desktop=[IntPtr]::Zero
try {
  . "$PSScriptRoot/windows-notes-restart-platform.ps1"
  . "$PSScriptRoot/windows-installed-update-tray-ui.ps1"
  $desktop=[StudioUpdateTrayQa]::OpenInputDesktop(0,$false,0x41)
  if ($desktop -eq [IntPtr]::Zero -or [StudioUpdateTrayQa]::DesktopName($desktop) -cne 'Default') { throw 'The Explorer input desktop is unavailable' }
  $tray=Get-HostedTrayWindow
  $root=[IO.Directory]::CreateTempSubdirectory('studio-notes-restart-').FullName
  $payload=[IO.Directory]::CreateDirectory((Join-Path $root 'payload')).FullName
  $seven=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) '7-Zip/7z.exe'
  $proof.stage='unpack-exact-candidate'
  & $seven x $installer.FullName "-o$payload" -y | Out-Null
  if (Get-ChildItem -LiteralPath $payload -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) { throw 'Candidate extraction contains a linked path' }
  $app=Get-Item -LiteralPath (Join-Path $payload 'zicode-studio-desktop.exe')
  $appHash=(Get-FileHash -LiteralPath $app.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($appHash -cne '6090c876ce88ef77e675e4a0d2b46c08d053903252c22edfcf0624b8cb1e3ad5' -or $app.VersionInfo.ProductVersion -notin @($version,"$version.0")) {
    throw 'The extracted executable differs from the verified v0.8.19 candidate'
  }
  $proof.exeSha256=$appHash
  $profile=Join-Path $root 'profile'
  $environment=Get-NotesCandidateEnvironment $root
  $run=[StudioNotesCandidateProcess]::Start($app.FullName,$profile,$payload,'Default',$environment)
  $client=New-NotesLoopbackClient
  $proof.stage='observe-owned-app-and-settings'
  $endpoints=Wait-NotesCandidateEndpoints $run @{Executable=$app.FullName} $desktop $profile $client $proof
  $proof.exactCandidateLaunch=$true
  try { $proof.notificationIcon=Find-HostedStudioTrayIcon $tray $desktop $run.Id }
  catch { $proof.notificationIconError=$_.Exception.Message }
  if (!$proof.notificationIcon) {
    try { $proof.trayAccessibility=@(Get-HostedTrayAccessibilityEvidence $tray) }
    catch { $proof.trayAccessibilityError=$_.Exception.Message }
    try { $proof.trayNativeIdentity=Get-HostedStudioIconByRect $tray $desktop $run.Id -ObserveOnly }
    catch { $proof.trayNativeIdentityError=$_.Exception.Message }
  }
  try {
    $proof.settings=(& node "$PSScriptRoot/inspect-hosted-update-ui.mjs" $endpoints.Debugger.AbsoluteUri $endpoints.Host.AbsoluteUri $version (Join-Path $profile 'data/desktop-updates') | ConvertFrom-Json -AsHashtable)
  } catch { $proof.settingsError=$_.Exception.Message }
  if (!$proof.settings -or $proof.settings.status -cne 'passed') { throw 'Ordinary Software updates UI did not pass preflight' }
  if (!$proof.notificationIcon) { throw 'The unique owned Studio notification icon was not found in Explorer' }
  $proof.stage='observe actual right-click tray menu'
  $proof.notificationMenu=Invoke-HostedStudioTray $tray $desktop $run.Id 'inspect-menu'
  if ($KeepPayload) { $proof.buildPayload=$payload }
  $proof.status='passed'
} catch {
  $proof.error=$_.Exception.Message
} finally {
  if ($run) {
    try { $proof.ownedProcessesStopped=$run.Stop($desktop) -eq 0 }
    catch { $proof.cleanupError=$_.Exception.Message }
    finally { $run.Dispose() }
  } else { $proof.ownedProcessesStopped=$true }
  if ($client) { $client.Dispose() }
  if ($desktop -ne [IntPtr]::Zero) { [void][Issue64Gui]::CloseDesktop($desktop) }
  if ($root -and $proof.ownedProcessesStopped -and (!$KeepPayload -or $proof.status -cne 'passed')) {
    try { Remove-NotesCandidateFiles $root } catch { $proof.cleanupError=$_.Exception.Message }
  }
  try {
    $writer=[IO.StreamWriter]::new($receiptFile)
    $writer.WriteLine(($proof | ConvertTo-Json -Depth 8))
    $writer.Dispose()
  } finally { $receiptFile.Dispose() }
}
if ($proof.status -cne 'passed' -or !$proof.ownedProcessesStopped -or $proof.Contains('cleanupError')) { throw "Startup tray preflight failed at $($proof.stage): $($proof.error)" }
