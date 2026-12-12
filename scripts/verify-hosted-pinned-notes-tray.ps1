#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$ReceiveReport,[Parameter(Mandatory)][string]$Receipt)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Set-StrictMode -Version Latest
. "$PSScriptRoot/windows-hosted-notes-tray-ui.ps1"
Assert-HostedPinnedNotesSession
$source='f2fd44aafa87ccb6d4a8d1cd127557fee93cd8d6'
$runId=48970796960
$version='0.8.20'
function Read-Regular([string]$Path) {
  $item=Get-Item -LiteralPath $Path
  if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Expected an ordinary candidate evidence file'}
  $item
}
function Read-Record([string]$Path) {Get-Content -LiteralPath (Read-Regular $Path).FullName -Raw|ConvertFrom-Json -AsHashtable}
function Digest([string]$Path) {(Get-FileHash -LiteralPath (Read-Regular $Path).FullName -Algorithm SHA256).Hash.ToLowerInvariant()}
$received=Read-Record $ReceiveReport
$verified=$received.installation.verified
$installer=Read-Regular $received.installation.installer
$receiptPath=Join-Path $installer.Directory.Parent.FullName 'receipt/receipt.json'
$provenance=Read-Record $receiptPath
if($received.runId -ne $runId -or $verified.runId -ne $runId -or $received.sourceCommit -cne $source -or $verified.sourceCommit -cne $source -or
   $verified.version -cne $version -or $verified.runAttempt -ne 1 -or $verified.platform -cne 'windows-x64' -or
   $verified.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $verified.receiptSha256 -cnotmatch '^[a-f0-9]{64}$' -or
   $installer.Name -cne "ZiCode Studio Desktop_${version}_x64-setup.exe" -or $installer.Name -cne $verified.file -or
   $installer.Length -ne $verified.bytes -or (Digest $installer.FullName) -cne $verified.sha256 -or (Digest $receiptPath) -cne $verified.receiptSha256 -or
   $provenance.schemaVersion -ne 2 -or $provenance.provenance.repository -cne 'ax2/zicode-studio-desktop' -or
   $provenance.provenance.event -cne 'workflow_dispatch' -or $provenance.provenance.runId -ne $runId -or
   $provenance.provenance.runAttempt -ne $verified.runAttempt -or $provenance.provenance.workflowSha -cne $source -or
   $provenance.provenance.workflowRef -cne 'ax2/zicode-studio-desktop/.github/workflows/windows-candidate.yml@refs/heads/release/v0.8.20-preflight' -or
   $provenance.sha256 -cne $verified.sha256 -or $provenance.file -cne $verified.file -or
   $provenance.platform -cne 'windows-x64' -or $provenance.version -cne $version -or $provenance.sourceCommit -cne $source -or
   $provenance.bytes -ne $verified.bytes){
  throw 'Expected the exact attested corrected v0.8.20 Windows candidate'
}
if(Get-Process -Name zicode-studio-desktop -ErrorAction SilentlyContinue){throw 'The hosted session already has a Studio process'}
$file=[IO.File]::Open([IO.Path]::GetFullPath($Receipt),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
$proof=[ordered]@{status='failed';stage='discover-hosted-desktop';issue=1306;version=$version;sourceCommit=$source;candidateRunId=$runId;
  installerSha256=$verified.sha256;installerReceiptSha256=$verified.receiptSha256;runAttempt=$verified.runAttempt;
  candidateLaunched=$false;hostedDesktopClosed=$false;ownedProcessesStopped=$false;isolatedProfileRemoved=$false;error=$null}
$desktop=[IntPtr]::Zero
$run=$client=$root=$null
try {
  . "$PSScriptRoot/windows-notes-restart-platform.ps1"
  . "$PSScriptRoot/windows-installed-update-tray-ui.ps1"
  $desktop=[StudioUpdateTrayQa]::OpenInputDesktop(0,$false,0x41)
  if($desktop -eq [IntPtr]::Zero -or [StudioUpdateTrayQa]::DesktopName($desktop) -cne 'Default'){throw 'Expected the connected hosted Explorer input desktop'}
  $tray=Get-HostedTrayWindow
  $guestTemp=Get-Item -LiteralPath $env:RUNNER_TEMP
  if(!$guestTemp.PSIsContainer -or ($guestTemp.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Expected runner temporary directory'}
  $env:TMP=$env:TEMP=$guestTemp.FullName
  $root=[IO.Directory]::CreateTempSubdirectory('studio-notes-restart-').FullName
  $payload=[IO.Directory]::CreateDirectory((Join-Path $root 'payload')).FullName
  $seven=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) '7-Zip/7z.exe'
  $proof.stage='verify-extracted-candidate'
  & $seven x $installer.FullName "-o$payload" -y|Out-Null
  if(Get-ChildItem -LiteralPath $payload -Recurse -Force -Attributes ReparsePoint|Select-Object -First 1){throw 'Candidate extraction contains a linked path'}
  $app=Read-Regular (Join-Path $payload 'zicode-studio-desktop.exe')
  if($app.VersionInfo.ProductVersion -notin @($version,"$version.0")){throw 'Expected the verified Windows candidate executable version'}
  $proof.executableSha256=Digest $app.FullName
  $proof.packagedAssets=[ordered]@{}
  foreach($asset in 'native/app.js','native/features/tray-pinned-notes-listener.js','native/react/notes.js'){
    $proof.packagedAssets[$asset]=Digest (Join-Path $payload "public/$asset")
  }
  $options='--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --disable-background-networking --disable-component-update --disable-quic --proxy-server=http://127.0.0.1:1 --proxy-bypass-list="127.0.0.1;localhost;[::1]" --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"'
  if(Get-NetTCPConnection -State Listen -LocalPort 1 -ErrorAction SilentlyContinue){throw 'Expected the rejecting web proxy port to be unused'}
  $env:NO_PROXY='127.0.0.1,localhost,::1'
  $environment=[string[]](@((Get-NotesCandidateEnvironment $root)|Where-Object{$_ -notmatch '^WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='})+
    @("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$options",'HTTP_PROXY=http://127.0.0.1:1','HTTPS_PROXY=http://127.0.0.1:1',
      'ALL_PROXY=http://127.0.0.1:1','NO_PROXY=127.0.0.1,localhost,::1'))
  $profile=Join-Path $root 'profile'
  $webview=Join-Path $profile 'data/webview'
  if($webview -notmatch '^[A-Za-z]:\\' -or (Test-Path -LiteralPath $profile)){throw 'Expected a fresh ordinary drive path'}
  $proof.webviewPathMode='product-default'
  $proof.webviewPathLength=$webview.Length
  if($environment -match '^WEBVIEW2_USER_DATA_FOLDER='){throw 'Unexpected WebView2 path override'}
  $proof.stage='launch-exact-notes-package'
  $run=[StudioNotesCandidateProcess]::Start($app.FullName,$profile,$payload,'Default',$environment)
  $client=New-NotesLoopbackClient
  $endpoint=Wait-NotesCandidateEndpoints $run @{Executable=$app.FullName} $desktop $profile $client $proof
  $proof.candidateLaunched=$true
  foreach($asset in $proof.packagedAssets.Keys){
    $bytes=$client.GetByteArrayAsync([uri]::new($endpoint.Host,$asset)).GetAwaiter().GetResult()
    if([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant() -cne $proof.packagedAssets[$asset]){
      throw 'The real Notes Host served an asset different from the attested extraction'
    }
  }
  $openTrayMenu={
    $icon=Find-HostedStudioTrayIcon $tray $desktop $run.Id -IncludeElement
    if(!$icon){throw 'The exact Explorer icon for the candidate tray was not found'}
    if($icon.ContainsKey('element')){Invoke-HostedPointer $icon.element $tray.owner $true}
    else {
      $fresh=Get-HostedStudioIconByRect $tray $desktop $run.Id
      if(!$fresh -or $fresh.id -ne $icon.id -or $fresh.hit -ne $icon.hit -or
         $fresh.point.x -ne $icon.point.x -or $fresh.point.y -ne $icon.point.y){
        throw 'The owned Explorer icon moved before the right click'
      }
      Invoke-VerifiedNativeHit $fresh.point $fresh.hit $tray.owner $true
    }
  }
  Invoke-HostedPinnedNotesStages $desktop $run.Id $endpoint $profile $openTrayMenu $proof
  $proof.shortcuts=[ordered]@{}
  $previousPort=$endpoint.Host.Port
  $legacyState='required'
  $reservation=$null
  try {
    foreach($phase in 'legacy','migrate','reopen'){
      $proof.stage="shortcuts-$phase"
      $record=$proof.shortcuts[$phase]=[ordered]@{}
      if($phase -ne 'legacy'){
        if($run.Stop($desktop) -ne 0){throw 'The previous owned candidate did not stop'}
        $run.Dispose()
        $run=$null
        if($phase -eq 'reopen'){$reservation=New-NotesPortReservation $previousPort}
        $run=[StudioNotesCandidateProcess]::Start($app.FullName,$profile,$payload,'Default',$environment)
        $endpoint=Wait-NotesCandidateEndpoints $run @{Executable=$app.FullName} $desktop $profile $client $record
      }
      if(($phase -eq 'reopen') -ne ($previousPort -ne $endpoint.Host.Port)){throw 'Unexpected restart port'}
      $result=& node "$PSScriptRoot/inspect-hosted-tray-notes.mjs" $phase $endpoint.Debugger.AbsoluteUri $endpoint.Host.AbsoluteUri $profile $legacyState
      $record.product=$result|ConvertFrom-Json -AsHashtable
      $record.storage=[ordered]@{}
      foreach($artifact in 'IndexedDB','QuotaManager','WebStorage','Local Storage'){
        $record.storage[$artifact]=Test-Path -LiteralPath (Join-Path $webview "EBWebView/Default/$artifact")
      }
      if($phase -eq 'legacy' -and !$record.product.legacyAvailable){$legacyState='unavailable'}
      if(!$record.product.verified -or $record.product.phase -cne $phase -or [int]$record.product.port -ne $endpoint.Host.Port -or
          $record.product.identity -cnotmatch '^[0-9a-f]{64}$' -or $record.product.identity -cne $proof.shortcuts.legacy.product.identity){
        throw 'Restart scope or synthetic notebook identity changed'
      }
    }
  }finally{if($reservation){$reservation.Stop()}}
  $proof.nativePortRestartVerified=$true
  if($legacyState -ne 'required'){throw 'The legacy IndexedDB source could not be opened; migration remains unverified'}
  $proof.shortcutsVerified=$true
  if(!$proof.notesTrayVerified){throw 'Actual Windows tray selections failed; see the separate per-item evidence'}
  $proof.status='passed'
} catch {
  $proof.error=$_.Exception.Message
} finally {
  if($run){
    try{$proof.ownedProcessesStopped=$run.Stop($desktop) -eq 0}
    catch{$proof.cleanupError=$_.Exception.Message}
    finally{$run.Dispose()}
  }else{$proof.ownedProcessesStopped=$true}
  if($client){$client.Dispose()}
  if($desktop -ne [IntPtr]::Zero){$proof.hostedDesktopClosed=[Issue64Gui]::CloseDesktop($desktop)}
  if($root -and $proof.ownedProcessesStopped){
    try{Remove-NotesCandidateFiles $root;$proof.isolatedProfileRemoved=!(Test-Path -LiteralPath $root)}
    catch{$proof.cleanupError=$_.Exception.Message}
  }
  if(!$proof.ownedProcessesStopped -or !$proof.hostedDesktopClosed -or !$proof.isolatedProfileRemoved -or $proof.Contains('cleanupError')){
    $proof.status='failed'
  }
  try {
    $writer=[IO.StreamWriter]::new($file)
    $writer.WriteLine(($proof|ConvertTo-Json -Depth 12))
    $writer.Dispose()
  } finally {
    $file.Dispose()
  }
}
if($proof.status -cne 'passed'){throw "Hosted Notes tray proof incomplete at $($proof.stage): $($proof.error)"}
