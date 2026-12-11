#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$BuildReceipt,[Parameter(Mandatory)][string]$PreflightReceipt,[Parameter(Mandatory)][string]$Receipt,
  [ValidateSet('both','manual','tray','refusal')][string]$Scenario='both',[string]$TestExecutable)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) { throw 'Expected a disposable hosted Windows runner' }

$commit='25bbc4b10d62f22c3f2eeacf6d5768860cdbc6aa'
$baseline='0.8.17'
$target='0.8.18'
$targetBytes=371412564
$targetSha='e2bee02621ee00940d2ff626474dfb7bcfade1fd83f8f6d9890993581ab2696e'
$uninstallKey='Software\Microsoft\Windows\CurrentVersion\Uninstall\ZiCode Studio Desktop'
$registration="HKCU:\$uninstallKey"
$report=[ordered]@{status='failed';stage='validate exact inputs';sourceCommit=$commit;testSourceVersion=$baseline;targetVersion=$target;
  exactFrozenSource=$false;ordinaryRegistration=$false;requestedScenario=$Scenario;trials=[ordered]@{};error=$null}
$output=[IO.File]::Open([IO.Path]::GetFullPath($Receipt),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
$root=$client=$primary=$inputDesktop=$processClock=$null
$testProcesses=[Collections.Generic.List[object]]::new()
$trace='StudioUpdateUi1302-'+[guid]::NewGuid().ToString('N')

function Wait-Observed([int]$Seconds,[string]$Expected,[scriptblock]$Check) {
  $deadline=[DateTime]::UtcNow.AddSeconds($Seconds)
  do {
    $value=& $Check
    if ($value) { return $value }
    Start-Sleep -Milliseconds 190
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "Not observed before the deadline: $Expected"
}
function Is-Live($Run) { [Issue64Gui]::WaitForSingleObject($Run.Handle,0) -eq 258 }
function Get-Starts([string]$Name,[long]$Since) {
  foreach($event in @(Get-Event -SourceIdentifier $trace -ErrorAction SilentlyContinue)) {
    $item=$event.SourceEventArgs.NewEvent
    if ($item.ProcessName -ieq $Name -and [long]$item.TIME_CREATED -ge $Since) {
      @{pid=[uint32]$item.ProcessID;parent=[uint32]$item.ParentProcessID;fileTime=[long]$item.TIME_CREATED}
    }
  }
}
function Invoke-Settings($Endpoints,[string]$Version,[string]$Updates,[string]$Action) {
  & node "$PSScriptRoot/inspect-hosted-update-ui.mjs" $Endpoints.Debugger.AbsoluteUri $Endpoints.Host.AbsoluteUri $Version $Updates $Action $target |
    ConvertFrom-Json -AsHashtable
}
function Read-Preserved($Trial,[string]$Note,[string]$Attachment,[string]$ProfileMarker) {
  $Trial.originalNote=(Sha256 $Note) -ceq $Trial.originalNoteSha256
  $Trial.originalAttachment=(Sha256 $Attachment) -ceq $Trial.originalAttachmentSha256
  $Trial.originalProfileMarker=(Sha256 $ProfileMarker) -ceq $Trial.originalProfileMarkerSha256
}

try {
  . "$PSScriptRoot/windows-notes-restart-platform.ps1"
  . "$PSScriptRoot/windows-installed-update-tray-ui.ps1"
  $helperPath=Join-Path $PSScriptRoot 'verify-windows-installed-update-handoff.ps1'
  $helperAst=[Management.Automation.Language.Parser]::ParseFile($helperPath,[ref]$null,[ref]$null)
  foreach($name in 'Sha256','Validate-Bytes','Run-RealSetup') {
    $node=$helperAst.Find({param($item) $item -is [Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -ceq $name},$false)
    if (!$node) {throw "Missing verified hosted helper $name"}
    . ([scriptblock]::Create($node.Extent.Text))
  }
  $built=Get-Content -LiteralPath $BuildReceipt -Raw | ConvertFrom-Json -AsHashtable
  $preflight=Get-Content -LiteralPath $PreflightReceipt -Raw | ConvertFrom-Json -AsHashtable
  $payloadDirectory=Get-Item -LiteralPath $preflight.buildPayload
  $payload=$payloadDirectory.FullName
  $fixtureTemp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')
  if ($preflight.status -cne 'passed' -or $preflight.sourceCommit -cne $commit -or $preflight.candidateRunId -ne 48709048696 -or
      $preflight.exeSha256 -cne '6090c876ce88ef77e675e4a0d2b46c08d053903252c22edfcf0624b8cb1e3ad5' -or
      !$preflight.notificationIcon -or !$preflight.notificationMenu.rightClickOpenedOwnedTrayMenu -or
      $built.sourceCommit -cne $commit -or $built.status -cne 'test-exe-built' -or
      $built.testVersion -cne $baseline -or $built.nsisBuilt -ne $false -or $built.executableSha256 -cnotmatch '^[0-9a-f]{64}$' -or
      !$payloadDirectory.PSIsContainer -or $payloadDirectory.Name -cne 'payload' -or $payloadDirectory.Parent.Name -cnotlike 'studio-notes-restart-*' -or
      $payloadDirectory.Parent.Parent.FullName.TrimEnd('\','/') -ine $fixtureTemp -or
      (($payloadDirectory.Attributes -bor $payloadDirectory.Parent.Attributes) -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected the exact frozen client, verified payload, and hosted desktop preflight'
  }
  $testExe=if($TestExecutable){Validate-Bytes $TestExecutable $built.executableBytes $built.executableSha256}
    else{Validate-Bytes $built.executable $built.executableBytes $built.executableSha256}
  if ((Get-Item -LiteralPath $testExe).VersionInfo.ProductVersion -notin $baseline,"$baseline.0") { throw 'Version-only test EXE has an unexpected Windows identity' }
  foreach($asset in $built.candidateAssets.GetEnumerator()) {
    if ((Sha256 (Join-Path $payload $asset.Key)) -cne $asset.Value) { throw 'Candidate runtime resources changed since compilation' }
  }
  $report.exactFrozenSource=$true
  $report.testExeSha256=$built.executableSha256
  $catalog=Invoke-RestMethod -Uri 'https://api.github.com/repos/ax2/zicode-studio-desktop/releases?per_page=30' -MaximumRedirection 0
  $stable=@($catalog | Where-Object { !$_.draft -and !$_.prerelease -and $_.published_at -and $_.tag_name -cmatch '^v\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.tag_name.Substring(1) } -Descending)
  $asset=@($stable[0].assets | Where-Object Name -CEQ "ZiCode.Studio.Desktop_${target}_x64-setup.exe")
  if (!$stable -or $stable[0].tag_name -cne "v$target" -or $stable[0].id -ne 477635553 -or
      $asset.Count -ne 1 -or $asset[0].digest -cne "sha256:$targetSha" -or $asset[0].size -ne $targetBytes) {
    throw 'The highest stable production release is no longer the approved v0.8.18 target'
  }
  if ((Test-Path -LiteralPath $registration) -or (Test-Path -LiteralPath "HKLM:\$uninstallKey") -or
      (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'zicode')) -or
      (Get-Process zicode-studio-desktop -ErrorAction SilentlyContinue)) { throw 'The disposable account is not empty' }
  $inputDesktop=[StudioUpdateTrayQa]::OpenInputDesktop(0,$false,0x41)
  if ($inputDesktop -eq [IntPtr]::Zero -or [StudioUpdateTrayQa]::DesktopName($inputDesktop) -cne 'Default') { throw 'Expected the Explorer desktop on the disposable machine' }
  $tray=Get-HostedTrayWindow
  $root=[IO.Directory]::CreateTempSubdirectory('studio-notes-restart-').FullName
  $oldPackage=Join-Path $root 'baseline.exe'
  $baselineSha='fb871b37c3806f99418856c261b3d10724b7d7412796a70feb9a30b82f1f661a'
  $report.stage='receive official registered baseline'
  curl.exe --fail --location --proto '=https' --proto-redir '=https' --silent --show-error --retry 2 --max-time 220 --output $oldPackage 'https://github.com/ax2/zicode-studio-desktop/releases/download/v0.8.17/ZiCode.Studio.Desktop_0.8.17_x64-setup.exe'
  $oldPackage=Validate-Bytes $oldPackage 371394502 $baselineSha
  if ((Get-AuthenticodeSignature -LiteralPath $oldPackage).Status -notin @('Valid','NotSigned')) { throw 'Windows did not trust the official baseline' }
  $client=New-NotesLoopbackClient
  $null=Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier $trace

  $trialKinds=if($Scenario -ceq 'both'){@('manual','tray')}else{@($Scenario)}
  foreach($kind in $trialKinds) {
    $trial=[ordered]@{status='failed';intendedExit=$kind}
    $trialStarted=[DateTime]::UtcNow.ToFileTimeUtc()
    $report.trials[$kind]=$trial
    $report.stage="$kind normal NSIS registration"
    $trialRoot=[IO.Directory]::CreateDirectory((Join-Path $root $kind)).FullName
    $installed=Join-Path $trialRoot 'Installed Studio'
    $installedExe=Join-Path $installed 'zicode-studio-desktop.exe'
    Run-RealSetup $oldPackage $installed $baselineSha
    $installedValues=Get-ItemProperty -LiteralPath $registration
    if ($installedValues.InstallLocation.Trim('"') -ine $installed -or $installedValues.MainBinaryName -cne 'zicode-studio-desktop.exe' -or
        (Get-Item -LiteralPath $installedExe).VersionInfo.ProductVersion -notin $baseline,"$baseline.0") { throw 'Real baseline installation registration differs' }
    $report.ordinaryRegistration=$true
    $oldResources=[IO.Directory]::CreateDirectory((Join-Path $trialRoot 'registered-baseline-resources')).FullName
    foreach($relative in 'public','extensions','pi','bun','portable-git','webview2','zicode_studio_shell.dll') {
      $installedPath=Join-Path $installed $relative
      if (Test-Path -LiteralPath $installedPath) { Move-Item -LiteralPath $installedPath -Destination $oldResources }
      Copy-Item -LiteralPath (Join-Path $payload $relative) -Destination $installed -Recurse
    }
    Copy-Item -LiteralPath $testExe -Destination $installedExe -Force
    if ((Sha256 $installedExe) -cne $built.executableSha256) { throw 'The installed test-only executable has changed' }
    $profile=Join-Path $trialRoot 'profile'
    $updates=Join-Path $profile 'data/desktop-updates'
    $environment=Get-NotesCandidateEnvironment $trialRoot
    $primary=[StudioNotesCandidateProcess]::Start($installedExe,$profile,$installed,'Default',$environment)
    $testProcesses.Add($primary)
    if ($processClock) { $processClock.Dispose() }
    $processClock=[Diagnostics.Process]::GetProcessById($primary.Id)
    $null=$processClock.Handle
    $endpoints=Wait-NotesCandidateEndpoints $primary @{Executable=$installedExe} $inputDesktop $profile $client $trial
    $installedWindow=Wait-Observed 25 'the only restored owned Studio window' {
      $windows=@([Issue64Gui]::Windows($inputDesktop,$primary.Id) | Where-Object { [Issue64Gui]::Text($_) -ceq 'ZiCode Studio Desktop' -and [StudioNotesCandidateProcess]::Restored($_) })
      if ($windows.Count -eq 1) { $windows[0] }
    }
    $fixture=[IO.Directory]::CreateDirectory((Join-Path $profile 'data/notes/update-1302')).FullName
    $note=Join-Path $fixture 'synthetic.md'
    $attachment=Join-Path $fixture 'synthetic.bin'
    $profileMarker=Join-Path $profile 'profile.json'
    [IO.File]::WriteAllText($note,"# Synthetic $kind update note`n资料保留")
    [IO.File]::WriteAllBytes($attachment,[byte[]](0..255))
    $trial.originalNoteSha256=Sha256 $note
    $trial.originalAttachmentSha256=Sha256 $attachment
    $trial.originalProfileMarkerSha256=Sha256 $profileMarker

    $report.stage="$kind wait for the trusted ordinary Software updates surface"
    $trial.softwareUpdatesReady=Invoke-Settings $endpoints $baseline $updates 'preflight'
    $report.stage="$kind download in ordinary Software updates"
    $trial.productionDownload=Invoke-Settings $endpoints $baseline $updates 'start-download'
    $verifiedSetup=Wait-Observed 260 'the complete staged official package' {
      $candidates=@(Get-ChildItem -LiteralPath $updates -File -Filter 'candidate-*.exe' -ErrorAction SilentlyContinue)
      if ($candidates.Count -eq 1 -and $candidates[0].Length -eq $targetBytes) { $candidates[0] }
    }
    $trial.verifiedSetupSha256=Sha256 $verifiedSetup.FullName
    if ($verifiedSetup.Attributes -band [IO.FileAttributes]::ReparsePoint -or $trial.verifiedSetupSha256 -cne $targetSha) { throw 'Staged target is not the exact approved official installer' }
    $trial.signature=[string](Get-AuthenticodeSignature -LiteralPath $verifiedSetup.FullName).Status
    if ($trial.signature -notin @('Valid','NotSigned')) { throw 'Windows did not accept the staged installer' }
    $trial.verifiedState=Invoke-Settings $endpoints $baseline $updates 'expect-verified'

    if ($kind -ceq 'refusal') {
      $report.stage='independent refused installation while a second owned instance is running'
      $busyRoot=[IO.Directory]::CreateDirectory((Join-Path $trialRoot 'second-owned')).FullName
      $busy=[StudioNotesCandidateProcess]::Start($installedExe,(Join-Path $busyRoot 'profile'),$installed,'Default',(Get-NotesCandidateEnvironment $busyRoot))
      $testProcesses.Add($busy)
      $null=Wait-NotesCandidateEndpoints $busy @{Executable=$installedExe} $inputDesktop (Join-Path $busyRoot 'profile') $client ([ordered]@{})
      $trial.refusedAttempt=Invoke-Settings $endpoints $baseline $updates 'install'
      try { $trial.refusedActionable=Invoke-Settings $endpoints $baseline $updates 'check-instance-refusal' }
      catch { $trial.refusalObservationError=$_.Exception.Message }
      $trial.bothInstancesStillRunning=(Is-Live $primary) -and (Is-Live $busy)
      $trial.installerStarts=@(Get-Starts $verifiedSetup.Name $trialStarted)
      $trial.verifiedInstallerPreserved=(Sha256 $verifiedSetup.FullName) -ceq $targetSha
      if (!$trial.Contains('refusedActionable') -or !$trial.refusedActionable.explicitRetryStillAvailable -or
          !$trial.bothInstancesStillRunning -or $trial.installerStarts.Count -or !$trial.verifiedInstallerPreserved) {
        throw 'The independent second-instance resistance or its retry feedback was not fully established'
      }
      if ($busy.Stop($inputDesktop) -ne 0) { throw 'The exact owned second Studio process did not stop' }
      if (!(Is-Live $primary) -or (Sha256 $verifiedSetup.FullName) -cne $targetSha) { throw 'The original trial lost the same verified installer before retry' }
      $report.stage='manual retry with the same verified package after the owned second instance exits'
      $trial.installAction=Invoke-Settings $endpoints $baseline $updates 'install'
    }

    if ($kind -ceq 'manual') {
      $report.stage='manual: reveal managed directory'
      $trial.openDirectoryAction=Invoke-Settings $endpoints $baseline $updates 'open-folder'
      # A normal Explorer window is owned by the session shell. Only inspect the exact private path.
      $explorer=New-Object -ComObject Shell.Application
      try {
        $trial.openedActualExplorerDirectory=[bool](Wait-Observed 13 'the owned update path in Explorer' {
          foreach($view in $explorer.Windows()) { if ($view.Document.Folder.Self.Path -ieq $updates) { $true; break } }
        })
      } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($explorer) }
      $report.stage='manual: close button only hides to the tray and restore the same window'
      $trial.closeAction=Invoke-Settings $endpoints $baseline $updates 'close-window'
      $trial.closedWindowKeepsRunning=[bool](Wait-Observed 15 'the original process running without its window' {
        (Is-Live $primary) -and ![StudioNotesCandidateProcess]::Restored($installedWindow)
      })
      if (@(Get-Starts $verifiedSetup.Name $trialStarted).Count) { throw 'Closing only the normal window launched an installer' }
      Invoke-HostedStudioTray $tray $inputDesktop $primary.Id 'show'
      $trial.sameWindowRestored=[bool](Wait-Observed 15 'the original window restores from its tray icon' {
        (Is-Live $primary) -and [StudioNotesCandidateProcess]::Restored($installedWindow)
      })
      $report.stage='manual: Install and exit'
      $trial.installAction=Invoke-Settings $endpoints $baseline $updates 'install'
    } elseif ($kind -ceq 'tray') {
      $report.stage='tray: enable install-on-quit and decline once'
      $trial.configuredByUser=Invoke-Settings $endpoints $baseline $updates 'set-install-on-quit'
      $trial.cancelMenuAction=Invoke-HostedStudioTray $tray $inputDesktop $primary.Id 'quit'
      $trial.cancelledPrompt=Complete-HostedStudioQuit $inputDesktop $primary.Id 'keep-running' $target
      Start-Sleep -Milliseconds 700
      if (!(Is-Live $primary) -or @(Get-Starts $verifiedSetup.Name $trialStarted).Count -or (Sha256 $verifiedSetup.FullName) -cne $targetSha) {
        throw 'Declining the owned tray prompt exited Studio or changed the verified installer'
      }
      $trial.cancellationKeptRunning=$true
      $report.stage='tray: approve the exact version in real native confirmation'
      $trial.approveMenuAction=Invoke-HostedStudioTray $tray $inputDesktop $primary.Id 'quit'
      $trial.installAction=Complete-HostedStudioQuit $inputDesktop $primary.Id 'quit' $target
    }

    $report.stage="$kind installer result and original data"
    $trial.oldProcessExited=[bool](Wait-Observed 37 'only the original owned Studio exit' { !(Is-Live $primary) })
    $trial.oldProcessExitedFileTime=$processClock.ExitTime.ToUniversalTime().ToFileTimeUtc()
    $trial.installerStarts=@(Wait-Observed 20 'the Windows process-start record for that exact installer' { @(Get-Starts $verifiedSetup.Name $trialStarted) })
    if ($trial.installerStarts.Count -ne 1 -or $trial.installerStarts[0].fileTime -lt $trial.oldProcessExitedFileTime) {
      throw 'The verified installer did not start exactly once after the original Studio exited'
    }
    $terminal=Wait-Observed 220 'the installer exit, completed handoff and registered replacement' {
      $setupProcess=Get-Process -Id $trial.installerStarts[0].pid -ErrorAction SilentlyContinue
      if ($setupProcess -and $setupProcess.ProcessName -ieq [IO.Path]::GetFileNameWithoutExtension($verifiedSetup.Name)) { return }
      $outcome=Join-Path $updates 'result.json'
      if (Test-Path -LiteralPath $outcome -PathType Leaf) {
        try { $pendingResult=Get-Content -LiteralPath $outcome -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable }
        catch { $pendingResult=$null }
        if ($pendingResult -and $pendingResult.status -ceq 'failed') {
          $trial.updateResultFile=$pendingResult
          throw 'The real updater helper wrote a failed terminal result'
        }
      }
      $currentImage=Get-Item -LiteralPath $installedExe -ErrorAction SilentlyContinue
      $registered=Get-ItemProperty -LiteralPath $registration -ErrorAction SilentlyContinue
      if ($currentImage -and $currentImage.VersionInfo.ProductVersion -in $target,"$target.0" -and $registered -and
          $registered.PSObject.Properties['DisplayVersion'] -and $registered.PSObject.Properties['InstallLocation'] -and
          $registered.PSObject.Properties['MainBinaryName'] -and
          $registered.DisplayVersion -in $target,"$target.0" -and $registered.InstallLocation.Trim('"') -ieq $installed -and
          $registered.MainBinaryName -ceq 'zicode-studio-desktop.exe' -and !(Test-Path -LiteralPath $verifiedSetup.FullName)) {
        @{ productVersion=$currentImage.VersionInfo.ProductVersion; registeredVersion=$registered.DisplayVersion;
          registeredLocationMatches=$true;installerStopped=$true;helperReleasedStagedInstaller=$true }
      }
    }
    $trial.terminalInstall=$terminal
    $trial.installedVersion=$terminal.productVersion
    $trial.updateResultFile= & {
      $path=Join-Path $updates 'result.json'
      if (Test-Path -LiteralPath $path -PathType Leaf) { Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable }
    }
    $trial.installerStarts=@(Get-Starts $verifiedSetup.Name $trialStarted)
    $trial.updatedRegistry=(Get-ItemProperty -LiteralPath $registration).DisplayVersion -in $target,"$target.0"
    $trial.updatedExecutable=(Get-Item -LiteralPath $installedExe).VersionInfo.ProductVersion -in $target,"$target.0"
    Read-Preserved $trial $note $attachment $profileMarker
    if (($trial.updateResultFile -and ($trial.updateResultFile.status -cne 'installed' -or $trial.updateResultFile.version -cne $target)) -or $trial.installerStarts.Count -ne 1 -or
        !$trial.updatedRegistry -or !$trial.updatedExecutable -or !$trial.originalNote -or !$trial.originalAttachment -or !$trial.originalProfileMarker) {
      throw 'The real installer, successful result, installed version, or preserved original data differs'
    }
    if ($kind -cne 'tray') {
      $newProcess=Wait-Observed 35 'the production relaunch of the updated registered app' {
        $all=@(Get-CimInstance Win32_Process -Filter "Name='zicode-studio-desktop.exe'" | Where-Object { $_.ExecutablePath -ieq $installedExe -and $_.ProcessId -ne $primary.Id })
        if ($all.Count -eq 1 -and $all[0].CommandLine.Contains($profile,[StringComparison]::OrdinalIgnoreCase) -and $primary.OwnsProcess([uint32]$all[0].ProcessId)) { $all[0] }
      }
      $trial.newOwnedProcess=[uint32]$newProcess.ProcessId
      $newEndpoints=Wait-Observed 40 'the updated installed application Host and private WebView' {
        $child=[Diagnostics.Process]::GetProcessById($trial.newOwnedProcess)
        try {
          $hostOrigin=Find-InstalledStartupHost $child $client
          $debugger=Find-InstalledWebViewDebugger $profile
          if ($hostOrigin -and $debugger) { @{ Host=$hostOrigin; Debugger=$debugger } }
        } finally { $child.Dispose() }
      }
      $trial.singleRelaunch=@(Get-Starts 'zicode-studio-desktop.exe' $trial.installerStarts[0].fileTime).Count -eq 1
      if (!$trial.singleRelaunch) { throw 'Windows did not observe exactly one Studio relaunch' }
      $trial.actualUpdateResultInUi=Invoke-Settings $newEndpoints $target $updates 'check-result'
      if ($primary.Stop($inputDesktop) -ne 0) { throw 'The owned relaunched Studio did not stop for the separate tray trial' }
    } else {
      Start-Sleep -Milliseconds 900
      $trial.keptClosed=!@(Get-Process zicode-studio-desktop -ErrorAction SilentlyContinue).Count
      if (!$trial.keptClosed) { throw 'Install on quit relaunched Studio unexpectedly' }
      $reopen=[StudioNotesCandidateProcess]::Start($installedExe,$profile,$installed,'Default',$environment)
      $testProcesses.Add($reopen)
      $newEndpoints=Wait-NotesCandidateEndpoints $reopen @{Executable=$installedExe} $inputDesktop $profile $client ([ordered]@{})
      $trial.actualUpdateResultInUi=Invoke-Settings $newEndpoints $target $updates 'check-result'
    }
    $trial.status='passed'
    # The next baseline needs a fresh real registration. Only uninstall the app the fixture registered.
    if ($kind -ceq 'manual' -and $Scenario -ceq 'both') {
      $uninstaller=Get-Item -LiteralPath (Join-Path $installed 'uninstall.exe')
      if ($uninstaller.Attributes -band [IO.FileAttributes]::ReparsePoint -or
          (Get-ItemProperty -LiteralPath $registration).InstallLocation.Trim('"') -ine $installed) { throw 'The disposable Windows registration changed before cleanup' }
      $removal=Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -WindowStyle Hidden -PassThru
      try { if (!$removal.WaitForExit(90000) -or $removal.ExitCode -ne 0 -or (Test-Path -LiteralPath $registration)) { throw 'The disposable baseline could not be unregistered' } }
      finally { $removal.Dispose() }
    }
  }
  $report.status='passed'
} catch { $report.error=$_.Exception.Message }
finally {
  $report.ownedProcessesStopped=$true
  foreach($test in $testProcesses) {
    try { if ($test.Stop($inputDesktop) -ne 0) { $report.ownedProcessesStopped=$false } }
    catch { $report.ownedProcessesStopped=$false; $report.cleanupError=$_.Exception.Message }
    finally { $test.Dispose() }
  }
  Unregister-Event -SourceIdentifier $trace -ErrorAction SilentlyContinue
  Get-Event -SourceIdentifier $trace -ErrorAction SilentlyContinue | Remove-Event -ErrorAction SilentlyContinue
  if ($client) { $client.Dispose() }
  if ($processClock) { $processClock.Dispose() }
  if ($inputDesktop) { [void][Issue64Gui]::CloseDesktop($inputDesktop) }
  if ($root -and $report.ownedProcessesStopped) {
    try { Remove-NotesCandidateFiles $root } catch { $report.cleanupError=$_.Exception.Message }
  }
  try {
    $writer=[IO.StreamWriter]::new($output)
    $writer.WriteLine(($report | ConvertTo-Json -Depth 12))
    $writer.Dispose()
  } finally { $output.Dispose() }
}
if ($report.status -cne 'passed' -or !$report.ownedProcessesStopped -or $report.Contains('cleanupError')) {
  throw "Ordinary installed update verification stopped at $($report.stage): $($report.error)"
}
