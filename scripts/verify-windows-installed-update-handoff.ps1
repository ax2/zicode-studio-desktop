#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$ReceiveReport,[Parameter(Mandatory)][string]$Receipt)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true

if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
  throw 'Installed update proof requires a fresh GitHub-hosted Windows runner without repository tokens'
}
$source='25bbc4b10d62f22c3f2eeacf6d5768860cdbc6aa'
$baselineSha='fb871b37c3806f99418856c261b3d10724b7d7412796a70feb9a30b82f1f661a'
$targetSha='e2bee02621ee00940d2ff626474dfb7bcfade1fd83f8f6d9890993581ab2696e'
$targetSource='67534f2fc7160fe7bd9ec701e52c70ddc630f605'
$uninstallKey='Software\Microsoft\Windows\CurrentVersion\Uninstall\ZiCode Studio Desktop'
$regPath="HKCU:\$uninstallKey"
$targetVersion='0.8.18'
$baselineVersion='0.8.17'
$artifactName="ZiCode Studio Desktop_${targetVersion}_x64-setup.exe"
$expectedName="ZiCode.Studio.Desktop_${targetVersion}_x64-setup.exe"
$summary=[ordered]@{schemaVersion=1;scope='exact frozen PowerShell helper with real public NSIS registration and installer';
  status='failed'; error=$null; stage='provenance'; helperSource=$source; baselineVersion=$baselineVersion; targetVersion=$targetVersion;
  productionSettingsOrTrayTested=$false; ordinaryRegistration=$false; waitedForOwnedParent=$false;
  installerLaunchCount=$null; installedTarget=$false; keptClosed=$false; isolatedDataPreserved=$false}
$proof=[IO.File]::Open([IO.Path]::GetFullPath($Receipt),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
$root=$desktopName=$subscription=$null
$desktop=[IntPtr]::Zero
$primary=$parent=$launcher=$client=$null
function Sha256([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Validate-Bytes([string]$Path,[long]$Bytes,[string]$Sha) {
  $inputFile=Get-Item -LiteralPath $Path
  if ($inputFile.PSIsContainer -or ($inputFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $inputFile.Length -ne $Bytes -or (Sha256 $inputFile.FullName) -cne $Sha) { throw 'Input installer does not match its public identity' }
  $inputFile.FullName
}
function Run-RealSetup([string]$Path,[string]$Location,[string]$Sha) {
  $pin=[IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($pin)) -ine $Sha) { throw 'Baseline installer bytes changed' }
    $process=Start-Process -FilePath $Path -ArgumentList "/S /NS /D=$Location" -WindowStyle Hidden -PassThru
    try {
      if (!$process.WaitForExit(120000)) { throw 'Baseline setup timed out' }
      if ($process.ExitCode -ne 0) { throw "Baseline setup exit $($process.ExitCode)" }
    } finally {
      if (!$process.HasExited) { $process.Kill($true);[void]$process.WaitForExit(3000) }
      $process.Dispose()
    }
  } finally {$pin.Dispose()}
}
function Test-OnlyWindowsPowerShellProgress([string]$Text) {
  if (!$Text) { return $true }
  $prefix='#< CLIXML'
  if (!$Text.StartsWith($prefix,[StringComparison]::Ordinal)) { return $false }
  $settings=[Xml.XmlReaderSettings]::new()
  $settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit
  $settings.MaxCharactersInDocument=131072
  $reader=$null
  try {
    $reader=[Xml.XmlReader]::Create([IO.StringReader]::new($Text.Substring($prefix.Length).Trim()),$settings)
    $document=[Xml.XmlDocument]::new()
    $document.Load($reader)
    $top=$document.DocumentElement
    if ($top.LocalName -cne 'Objs' -or $top.NamespaceURI -cne 'http://schemas.microsoft.com/powershell/2004/04') { return $false }
    $records=@($top.ChildNodes | Where-Object {$_.NodeType -eq [Xml.XmlNodeType]::Element})
    return $records.Count -gt 0 -and @($records | Where-Object {
      $_.LocalName -cne 'Obj' -or $_.GetAttribute('S') -cne 'progress'
    }).Count -eq 0
  } catch {
    return $false
  } finally {
    if ($reader) { $reader.Dispose() }
  }
}
function Setup-Starts([string]$Trace,[string]$File,[uint32]$HelperPid) {
  foreach ($observed in @(Get-Event -SourceIdentifier $Trace -ErrorAction SilentlyContinue)) {
    $row=$observed.SourceEventArgs.NewEvent
    if ($row.ProcessName -ieq $File -and [uint32]$row.ParentProcessID -eq $HelperPid) {
      [uint32]$row.ProcessID
    }
  }
}

try {
  $received=Get-Content -Raw -LiteralPath $ReceiveReport | ConvertFrom-Json -AsHashtable
  $verified=$received.installation.verified
  if ($received.sourceCommit -cne $targetSource -or $verified.sourceCommit -cne $targetSource -or $verified.platform -cne 'windows-x64' -or
      $verified.version -cne $targetVersion -or $verified.file -cne $artifactName -or $verified.sha256 -cne $targetSha -or
      $verified.bytes -ne 371412564 -or [long]$verified.runId -ne [long]$received.runId -or [long]$verified.runId -le 0) {
    throw 'Expected the exact attested v0.8.18 package matching its published Windows installer'
  }
  $update=Validate-Bytes $received.installation.installer $verified.bytes $targetSha
  if ([IO.Path]::GetFileName($update) -cne $artifactName) { throw 'Unexpected attested installer filename' }
  $catalog=Invoke-RestMethod -Uri 'https://api.github.com/repos/ax2/zicode-studio-desktop/releases/tags/v0.8.18' -MaximumRedirection 0
  $asset=@($catalog.assets | Where-Object {$_.name -ceq $expectedName})
  if ($catalog.id -ne 477635553 -or $catalog.target_commitish -cne $targetSource -or $catalog.draft -or $catalog.prerelease -or !$catalog.published_at -or
      $asset.Count -ne 1 -or $asset[0].state -cne 'uploaded' -or $asset[0].digest -cne "sha256:$targetSha" -or
      $asset[0].size -ne $verified.bytes -or $asset[0].browser_download_url -cne "https://github.com/ax2/zicode-studio-desktop/releases/download/v$targetVersion/$expectedName") {
    throw 'Published target metadata no longer matches the approved installer'
  }
  $helperPath=Join-Path $PSScriptRoot '../src-tauri/src/desktop_update_handoff.ps1'
  $frozenBlob=git -C $PSScriptRoot rev-parse "${source}:src-tauri/src/desktop_update_handoff.ps1"
  $currentBlob=git -C $PSScriptRoot hash-object --path=src-tauri/src/desktop_update_handoff.ps1 -- $helperPath
  if ($frozenBlob -cne 'a49800f707609041becf7d65dcc52b4affc4f0a3' -or $currentBlob -cne $frozenBlob) {
    throw 'QA helper bytes differ from frozen v0.8.19 source'
  }
  $summary.helperBlob=$frozenBlob
  $summary.targetInstallerSha256=$targetSha
  $summary.targetReleaseId=$catalog.id
  $summary.targetCandidateRunId=$received.runId
  $summary.stage='disposable-account'
  $userHome=[Environment]::GetFolderPath('UserProfile')
  $ordinaryData=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'zicode'
  if ((Test-Path -LiteralPath $regPath) -or (Test-Path -LiteralPath "HKLM:\$uninstallKey") -or
      (Test-Path -LiteralPath $ordinaryData) -or (Test-Path -LiteralPath (Join-Path $userHome '.zicode')) -or
      (Get-Process zicode-studio-desktop -ErrorAction SilentlyContinue)) {
    throw 'Expected an unused disposable Windows account'
  }

  $root=[IO.Directory]::CreateTempSubdirectory('studio-notes-restart-').FullName
  $profile=Join-Path $root 'profile'
  $installDir=Join-Path $root 'Installed Studio'
  $app=Join-Path $installDir 'zicode-studio-desktop.exe'
  $oldPackage=Join-Path $root 'baseline.exe'
  $summary.stage='official-baseline-install'
  $oldUrl='https://github.com/ax2/zicode-studio-desktop/releases/download/v0.8.17/ZiCode.Studio.Desktop_0.8.17_x64-setup.exe'
  curl.exe --fail --location --proto '=https' --proto-redir '=https' --silent --show-error --retry 2 --max-time 210 --output $oldPackage $oldUrl
  $oldPackage=Validate-Bytes $oldPackage 371394502 $baselineSha
  $oldSignature=Get-AuthenticodeSignature -LiteralPath $oldPackage
  if ($oldSignature.Status -notin @('Valid','NotSigned')) { throw 'Windows rejected the published baseline installer signature' }
  $summary.windowsBaselineSignature=[string]$oldSignature.Status
  Run-RealSetup $oldPackage $installDir $baselineSha
  $registered=Get-ItemProperty -LiteralPath $regPath
  if ($registered.InstallLocation.Trim('"') -ine $installDir -or $registered.MainBinaryName -cne 'zicode-studio-desktop.exe' -or
      (Get-Item -LiteralPath $app).VersionInfo.ProductVersion -notin $baselineVersion,"$baselineVersion.0") {
    throw 'Real baseline NSIS installation did not produce the expected launcher registration'
  }
  $summary.ordinaryRegistration=$true
  $summary.baselineInstallerSha256=$baselineSha

  $summary.stage='real-parent'
  . "$PSScriptRoot/windows-notes-restart-platform.ps1"
  $desktopName='StudioUpdater-'+[guid]::NewGuid().ToString('N')
  $desktop=[Issue64Gui]::CreateDesktop($desktopName,[IntPtr]::Zero,[IntPtr]::Zero,0,0x1ff,[IntPtr]::Zero)
  if ($desktop -eq [IntPtr]::Zero) { throw 'Private hosted desktop unavailable' }
  $environment=[string[]](@((Get-NotesCandidateEnvironment $root) | Where-Object {$_ -notmatch '^WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='})+
    @('HTTP_PROXY=http://127.0.0.1:1','HTTPS_PROXY=http://127.0.0.1:1','ALL_PROXY=http://127.0.0.1:1','NO_PROXY=127.0.0.1,localhost,::1'))
  $primary=[StudioNotesCandidateProcess]::Start($app,$profile,$installDir,$desktopName,$environment)
  $parent=[Diagnostics.Process]::GetProcessById($primary.Id)
  $client=New-NotesLoopbackClient
  $deadline=[DateTime]::UtcNow.AddSeconds(20)
  do {
    if ($parent.HasExited -or [Issue64Gui]::Image($primary.Handle) -ine $app) {throw 'Installed baseline parent process is no longer identifiable'}
    $origin=Find-InstalledStartupHost $parent $client
    if ($origin) {break}
    Start-Sleep -Milliseconds 180
  } while ([DateTime]::UtcNow -lt $deadline)
  if (!$origin) { throw 'Installed baseline never exposed its owned local Host' }
  $summary.ownedBaselineHostReady=$true
  $notes=[IO.Directory]::CreateDirectory((Join-Path $profile 'data/notes/update-1302')).FullName
  $note=Join-Path $notes 'synthetic.md'
  $attachment=Join-Path $notes 'synthetic.bin'
  [IO.File]::WriteAllText($note,"# Synthetic installed update note`n资料保留")
  [IO.File]::WriteAllBytes($attachment,[byte[]](0..255))
  $noteSha=Sha256 $note
  $attachmentSha=Sha256 $attachment

  $summary.stage='exact-frozen-helper'
  $updates=[IO.Directory]::CreateDirectory((Join-Path $profile 'data/desktop-updates')).FullName
  $installerName='candidate-'+[guid]::NewGuid().ToString()+'.exe'
  $staged=Join-Path $updates $installerName
  [IO.File]::Copy($update,$staged)
  $staged=Validate-Bytes $staged $verified.bytes $targetSha
  $signature=Get-AuthenticodeSignature -LiteralPath $staged
  if ($signature.Status -notin @('Valid','NotSigned')) { throw 'Windows rejected the actual published installer signature' }
  $summary.windowsInstallerSignature=[string]$signature.Status
  $trace='StudioUpdate1302-'+[guid]::NewGuid().ToString('N')
  $subscription=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier $trace
  $handoff=[ordered]@{pid=$primary.Id;executable=$app;installer=$staged;expectedSha256=$targetSha;publisherCertificateSha256=$null;
    version=$targetVersion;updatesDir=$updates;arguments=@('--isolated-profile',$profile);relaunch=$false}
  $shell=Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
  $start=[Diagnostics.ProcessStartInfo]::new($shell)
  $start.UseShellExecute=$false
  $start.CreateNoWindow=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $start.WorkingDirectory=$updates
  $start.Environment.Clear()
  foreach ($entry in $environment) {
    $pair=$entry.Split('=',2)
    $start.Environment[$pair[0]]=$pair[1]
  }
  foreach ($arg in '-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',
      [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes([IO.File]::ReadAllText($helperPath)))) {
    $start.ArgumentList.Add($arg)
  }
  $start.Environment['ZICODE_UPDATE_HANDOFF']=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($handoff | ConvertTo-Json -Compress)))
  $launcher=[Diagnostics.Process]::Start($start)
  $ready=$launcher.StandardOutput.ReadLineAsync()
  $err=$launcher.StandardError.ReadToEndAsync()
  if (!$ready.Wait(45000) -or $ready.GetAwaiter().GetResult() -cne 'ready') {
    $line=if($ready.IsCompleted){$ready.GetAwaiter().GetResult()}else{'no helper output'}
    throw "The actual helper did not accept the real installed parent: $line"
  }
  Start-Sleep -Milliseconds 400
  if ($parent.HasExited -or $launcher.HasExited -or @(Setup-Starts $trace $installerName $launcher.Id).Count -ne 0) {
    throw 'Actual installer started before the owned parent exited'
  }
  $summary.waitedForOwnedParent=$true

  $summary.stage='installer-and-data'
  $summary.parentStoppedByOwnedTest=$true
  if ($primary.Stop($desktop) -ne 0 -or !$parent.WaitForExit(5000)) { throw 'Could not stop the fixture-only baseline process' }
  $completed=$launcher.WaitForExit(150000)
  $summary.helperExited=$completed
  $observations=[ordered]@{
    processExit={
      if (!$completed) { throw 'The exact frozen helper timed out' }
      $summary.helperExitCode=$launcher.ExitCode
      if ($launcher.ExitCode -ne 0) { throw "The exact frozen helper exited $($launcher.ExitCode)" }
    }
    trace={
      $starts=@(Setup-Starts $trace $installerName $launcher.Id)
      $summary.installerLaunchCount=$starts.Count
      $summary.installerProcessIds=$starts
      if ($starts.Count -ne 1) { throw 'Process trace did not observe exactly one direct launch of the proved installer' }
    }
    result={
      $final=Get-Content -Raw -LiteralPath (Join-Path $updates 'result.json') | ConvertFrom-Json
      $summary.helperResultStatus=$final.status
      $summary.helperResultVersion=$final.version
      if ($final.status -cne 'installed' -or $final.version -cne $targetVersion) { throw 'Helper did not report the expected installed version' }
    }
    registration={
      $installedRecord=Get-ItemProperty -LiteralPath $regPath
      $summary.registeredLocationMatches=$installedRecord.InstallLocation.Trim('"') -ieq $installDir
      $summary.installedExeVersion=(Get-Item -LiteralPath $app).VersionInfo.ProductVersion
      $summary.installedExeSha256=Sha256 $app
      $summary.installedTarget=$summary.registeredLocationMatches -and $summary.installedExeVersion -in @($targetVersion,"$targetVersion.0")
      if (!$summary.installedTarget) { throw 'NSIS did not register the expected installed target and version' }
    }
    closed={
      $summary.stagedInstallerRemoved=!(Test-Path -LiteralPath $staged)
      $summary.keptClosed=!(Get-Process zicode-studio-desktop -ErrorAction SilentlyContinue)
      if (!$summary.keptClosed -or !$summary.stagedInstallerRemoved) { throw 'Quit-mode update did not remain closed and remove its staged installer' }
    }
    preservedData={
      $summary.noteBeforeSha256=$noteSha
      $summary.attachmentBeforeSha256=$attachmentSha
      $summary.noteAfterSha256=Sha256 $note
      $summary.attachmentAfterSha256=Sha256 $attachment
      $summary.isolatedDataPreserved=$summary.noteAfterSha256 -ceq $noteSha -and $summary.attachmentAfterSha256 -ceq $attachmentSha
      if (!$summary.isolatedDataPreserved) { throw 'Actual upgrade changed isolated user data' }
    }
    diagnostics={
      if (!$err.IsCompleted) { throw 'The helper did not close its diagnostic stream' }
      $errorText=$err.GetAwaiter().GetResult().Trim()
      if (!(Test-OnlyWindowsPowerShellProgress $errorText)) { throw "Unexpected helper stderr: $errorText" }
      $summary.windowsPowerShellProgressObserved=[bool]$errorText
    }
  }
  $summary.postcheckErrors=[ordered]@{}
  foreach ($observation in $observations.GetEnumerator()) {
    try { & $observation.Value }
    catch { $summary.postcheckErrors[$observation.Key]=$_.Exception.Message }
  }
  if ($summary.postcheckErrors.Count) { throw ('Failed independent observations: ' + ($summary.postcheckErrors.Keys -join ', ')) }
  $summary.status='passed'
} catch {
  $summary.error=$_.Exception.Message
} finally {
  if ($launcher) {
    if (!$launcher.HasExited) { $launcher.Kill($true);[void]$launcher.WaitForExit(4000) }
    $launcher.Dispose()
  }
  if ($parent) {$parent.Dispose()}
  if ($primary) {
    try {
      if ($primary.Stop($desktop) -ne 0) {throw 'Owned baseline processes remain'}
    } catch {$summary.status='failed';$summary.cleanupError=$_.Exception.Message} finally {$primary.Dispose()}
  }
  if ($client) {$client.Dispose()}
  if ($desktop -ne [IntPtr]::Zero) {[void][Issue64Gui]::CloseDesktop($desktop)}
  if ($subscription) {
    Unregister-Event -SourceIdentifier $trace -ErrorAction SilentlyContinue
    Remove-Event -SourceIdentifier $trace -ErrorAction SilentlyContinue
  }
  $bytes=[Text.Encoding]::UTF8.GetBytes(($summary | ConvertTo-Json -Depth 8))
  $proof.Write($bytes)
  $proof.Dispose()
}
if ($summary.status -cne 'passed') { throw "Installed helper acceptance failed at $($summary.stage): $($summary.error)" }
