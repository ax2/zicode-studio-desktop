#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$ReceiveReport,[Parameter(Mandatory)][string]$Receipt,[switch]$TrayOnly)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
  throw 'Explorer drag proof requires the disposable hosted Windows session without repository tokens'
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
$proof=[ordered]@{status='failed';stage='tray-desktop'; sourceCommit=$source; candidateRunId=$raw.runId; installerSha256=$sha; shortcutOnly=[bool]$TrayOnly;
  exactCandidateLaunch=$false; explorerDrop=$null; nativeTray=$null; ownedProcessesStopped=$false; isolatedProfileRemoved=$false; error=$null}
$receiptFile=[IO.File]::Open([IO.Path]::GetFullPath($Receipt),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
$root=$run=$client=$fixture=$folder=$nodeProcess=$stderr=$null
$desktop=[IntPtr]::Zero
try {
  . "$PSScriptRoot/windows-notes-restart-platform.ps1"
  . "$PSScriptRoot/windows-installed-update-tray-ui.ps1"
  . "$PSScriptRoot/windows-hosted-notes-tray-ui.ps1"
  . "$PSScriptRoot/windows-hosted-explorer-tools.ps1"
  Assert-HostedPinnedNotesSession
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
  $environment=[string[]](@((Get-NotesCandidateEnvironment $root) | Where-Object {$_ -notmatch '^WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='})+@(
    'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --disable-background-networking --disable-component-update --disable-quic --proxy-server=http://127.0.0.1:1 --proxy-bypass-list="127.0.0.1;localhost;[::1]" --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"',
    'HTTP_PROXY=http://127.0.0.1:1','HTTPS_PROXY=http://127.0.0.1:1','ALL_PROXY=http://127.0.0.1:1','NO_PROXY=127.0.0.1,localhost,::1'))
  $run=[StudioNotesCandidateProcess]::Start($app.FullName,$profile,$payload,'Default',$environment)
  $client=New-NotesLoopbackClient
  $proof.stage='observe-owned-app'
  $endpoints=Wait-NotesCandidateEndpoints $run @{Executable=$app.FullName} $desktop $profile $client $proof
  $proof.exactCandidateLaunch=$true
  $asset=Join-Path $payload 'public/native/react/tool-center.js'
  $proof.toolCenterSha256=(Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
  $served=$client.GetByteArrayAsync([uri]::new($endpoints.Host,'native/react/tool-center.js')).GetAwaiter().GetResult()
  if([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($served)).ToLowerInvariant() -cne $proof.toolCenterSha256){
    throw 'The real Host is serving a different Tool Center bundle'
  }
  $windows=@([Issue64Gui]::Windows($desktop,$run.Id) | Where-Object {
    [StudioHostedPinnedNotesUi]::IsMainWindow($_,$run.Id) -and [StudioHostedPinnedNotesUi]::IsWindowVisible($_)
  })
  if($windows.Count -ne 1){throw 'Expected one visible real Studio main window'}
  $window=$windows[0]
  $signals=[IO.Directory]::CreateDirectory((Join-Path $root 'signals')).FullName
  $selectedPath='not-used-in-shortcut-only'
  if(!$TrayOnly){
    $width=[StudioExplorerDrag1088]::GetSystemMetrics(0)
    $height=[StudioExplorerDrag1088]::GetSystemMetrics(1)
    if($width -lt 900 -or $height -lt 650 -or ![StudioExplorerDrag1088]::Move($window,0,0,($width-318),($height-65))){
      throw "The disposable screen cannot show a physical Studio/Explorer drag ($width x $height)"
    }

    $proof.stage='identify-explorer-fixture'
    $fixtureFolder=[IO.Directory]::CreateDirectory((Join-Path $root 'drop-fixtures')).FullName
    $fixturePath=Join-Path $fixtureFolder 'hosted-explorer $& drag {name}.json'
    [IO.File]::WriteAllText($fixturePath,'{"drag":"real Windows Explorer","n":40}')
    $fixture=Get-Item -LiteralPath $fixturePath
    $proof.sourceSha256=(Get-FileHash -LiteralPath $fixture.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $folder=Open-OwnedFixtureExplorer $fixture $tray.owner
    if(![StudioExplorerDrag1088]::Move($folder.window,($width-365),55,365,($height-115))){
      throw 'Could not keep the owned Explorer folder beside the main window'
    }
    $selectedPath=$fixture.FullName
  }
  $scope=if($TrayOnly){'shortcut-only'}else{'explorer-and-shortcut'}
  $proof.stage='wait-for-normal-tool-target'
  $node=(Get-Command node -CommandType Application | Select-Object -First 1).Source
  $start=[Diagnostics.ProcessStartInfo]::new($node)
  $start.UseShellExecute=$false
  $start.CreateNoWindow=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $start.Environment.Clear()
  foreach($variable in $environment){
    $parts=$variable.Split('=',2);$start.Environment[$parts[0]]=$parts[1]
  }
  $repo=Split-Path -Parent $PSScriptRoot
  foreach($argument in @("$PSScriptRoot/inspect-hosted-explorer-drop.mjs",$repo,$endpoints.Debugger.AbsoluteUri,
    $endpoints.Host.AbsoluteUri,$profile,$signals,$selectedPath,$scope)){
    $start.ArgumentList.Add($argument)
  }
  $nodeProcess=[Diagnostics.Process]::Start($start)
  $stdout=$nodeProcess.StandardOutput.ReadToEndAsync();$stderr=$nodeProcess.StandardError.ReadToEndAsync()

  function Wait-ProbeSignal([string]$Signal) {
    $path=Join-Path $signals $Signal
    $deadline=[DateTime]::UtcNow.AddSeconds(32)
    do {
      if($nodeProcess.HasExited){throw ("Probe exited before "+$Signal+": "+$stderr.GetAwaiter().GetResult().Trim())}
      if(Test-Path -LiteralPath $path -PathType Leaf){
        try {return Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable} catch {}
      }
      Start-Sleep -Milliseconds 125
    }while([DateTime]::UtcNow -lt $deadline)
    throw "Probe did not report $Signal"
  }

  if(!$TrayOnly){
    $point=Wait-ProbeSignal 'studio-drop-target.json'
    $proof.stage='physical-explorer-drag'
    $sourcePoint=Find-ExplorerSourcePoint $folder $fixture
    $target=[StudioExplorerDrag1088]::Target($window,$point.x,$point.y,$point.dpr,$point.width,$point.height)
    if(![StudioExplorerDrag1088]::Drag($folder.window,$sourcePoint,$window,$target)){
      throw 'Physical drag stopped before input because the exact Explorer or Studio window was obscured'
    }
    $proof.explorerDrop=@{source='Explorer folder view';physicalPointer=$true;fileBytes=$fixture.Length;
      explorerOwner=$tray.owner;studioOwner=$run.Id}
  }
  $proof.stage='physical-quick-tools-submenu'
  $ready=Wait-ProbeSignal 'studio-tray-ready.json'
  $proof.dragObservation=$ready.dropProof
  if($ready.title -cne 'JSON 文件格式化' -or !$ready.expectedAccessId){throw 'Unexpected favorite tool target'}
  $proof.expectedCatalogAccessId=$ready.expectedAccessId
  $proof.nativeTray=Invoke-HostedJsonTrayShortcut $tray $desktop $run.Id $ready.title
  $proof.stage='verify-tool-observations'
  if(!$nodeProcess.WaitForExit(30000)){throw 'Owned foreground WebView probe did not finish'}
  if($nodeProcess.ExitCode){throw $stderr.GetAwaiter().GetResult().Trim()}
  $proof.probe=$stdout.GetAwaiter().GetResult()|ConvertFrom-Json -AsHashtable
  if(!$proof.probe.nativeTrayShortcut.noResourceCalls -or
     !$proof.probe.nativeTrayShortcut.expectedAccessId -or
     $proof.probe.nativeTrayShortcut.expectedAccessId -cne $proof.probe.nativeTrayShortcut.receivedAccessId){
    throw 'The real tray shortcut did not preserve the exact registered JSON tool identity'
  }
  if(!$TrayOnly) {
    if(!$proof.probe.webView2ResolvedOriginalFile -or !$proof.probe.pendingBeforeConfirmation -or
      !$proof.probe.trustedCancelClearedPreview -or !$proof.probe.noByteReadOrResourceRequest -or
      (Get-FileHash -LiteralPath $fixture.FullName -Algorithm SHA256).Hash -ine $proof.sourceSha256){
      throw 'The real drop, original file or cancellation did not match'
    }
    $proof.sourceUnchanged=$true
  }
  $proof.status='passed'
} catch {
  $proof.error=$_.Exception.Message
} finally {
  if($nodeProcess){
    if(!$nodeProcess.HasExited){$nodeProcess.Kill();[void]$nodeProcess.WaitForExit(3000)}
    if($stderr -and $nodeProcess.HasExited){
      $proof.probeDiagnostic=$stderr.GetAwaiter().GetResult().Trim()
    }
    $nodeProcess.Dispose()
  }
  if($folder -and $fixture){
    try {
      if(([uri]$folder.automation.LocationURL).LocalPath -ieq $fixture.Directory.FullName -and
        [StudioUpdateTrayQa]::Owner($folder.window) -eq $tray.owner){
        $folder.automation.Quit()
      }
    }catch{$proof.explorerCleanupError=$_.Exception.Message}
  }
  if ($run) {
    try { $proof.ownedProcessesStopped=$run.Stop($desktop) -eq 0 }
    catch { $proof.cleanupError=$_.Exception.Message }
    finally { $run.Dispose() }
  } else { $proof.ownedProcessesStopped=$true }
  if ($client) { $client.Dispose() }
  if ($desktop -ne [IntPtr]::Zero) { [void][Issue64Gui]::CloseDesktop($desktop) }
  if ($root -and $proof.ownedProcessesStopped) {
    try { Remove-NotesCandidateFiles $root; $proof.isolatedProfileRemoved=!(Test-Path -LiteralPath $root) }
    catch { $proof.cleanupError=$_.Exception.Message }
  }
  try {
    $writer=[IO.StreamWriter]::new($receiptFile)
    $writer.WriteLine(($proof | ConvertTo-Json -Depth 8))
    $writer.Dispose()
  } finally { $receiptFile.Dispose() }
}
if ($proof.status -cne 'passed' -or !$proof.ownedProcessesStopped -or !$proof.isolatedProfileRemoved -or $proof.Contains('cleanupError') -or $proof.Contains('explorerCleanupError')) { throw "Explorer tool proof failed at $($proof.stage): $($proof.error)" }
