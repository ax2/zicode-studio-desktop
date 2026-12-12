#Requires -Version 7.4
# Dedicated acceptance branch. Only run on fresh hosted Windows guests.
param(
 [Parameter(Mandatory)][ValidateSet('init','inspect','assign','reopen','verify','view','view-disable','view-revoke','view-uninstall','install','reinstall','check','disable','enable','uninstall')][string]$Phase,
 [ValidateSet('A','B','both','T')][string]$Case='both'
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if($env:GITHUB_ACTIONS -cne 'true' -or $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN){throw 'Expected disposable Windows guest without credentials'}
$root=(Get-Item -LiteralPath "$PSScriptRoot/../../..").FullName
$area=Join-Path $root 'scripts/qa-v0820/1345-release'
$qa=if($Case -eq 'T'){Join-Path $root 'scripts/qa-v0820/1345-table'}else{$PSScriptRoot}
$packagePhase=$Phase -in 'install','reinstall','check','disable','enable','uninstall'
if($Case -eq 'T' -and !$packagePhase -and $Phase -ne 'init'){throw 'Wrong test profile'}
if($root -ine $env:GITHUB_WORKSPACE -or (Join-Path $root 'scripts/qa-v0820/1345-finance') -ine $PSScriptRoot){throw 'Unexpected workspace'}
function Assert-RegularPath([string]$path) {
  $item=Get-Item -LiteralPath $path
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){ throw 'Unexpected link in private path' }
}
foreach($p in 'scripts','scripts/qa-v0820',$area,$qa){Assert-RegularPath (Join-Path $root $p.Replace($root+'\',''))}
$verified=Get-Content -Raw -LiteralPath "$area/received.json" | ConvertFrom-Json
$receipt=Get-Content -Raw -LiteralPath "$area/runtime.json" | ConvertFrom-Json
$exe=Get-Item -LiteralPath "$area/runtime/zicode-studio-desktop.exe"
Assert-RegularPath $exe.DirectoryName
Assert-RegularPath $exe.FullName
if($verified.sourceCommit -cne 'f2fd44aafa87ccb6d4a8d1cd127557fee93cd8d6' -or $verified.runId -ne 48970796960 -or
  $verified.installation.verified.sha256 -cne $receipt.installerSha256 -or $verified.installation.verified.version -cne '0.8.20' -or
  $exe.VersionInfo.ProductVersion -notin @('0.8.20','0.8.20.0') -or (Get-FileHash -LiteralPath $exe.FullName).Hash -ine $receipt.exeSha256){throw 'Candidate receipt mismatch'}
. "$root/scripts/windows-notes-restart-platform.ps1"
$client=New-NotesLoopbackClient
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
$cases=if($Case -eq 'both'){@('A','B')}else{@($Case)}
$proof=[ordered]@{runId=$verified.runId;source=$verified.sourceCommit;exeSha256=$receipt.exeSha256;phase=$Phase;cases=[ordered]@{};time=(Get-Date).ToString('o');status='failed'}
$stamp=[datetime]::UtcNow.ToString('yyyyMMdd-HHmmssfff')
try {
 foreach($id in $cases){
  $profile=Join-Path $qa "profile-$id"
  if(Test-Path -LiteralPath $profile){
    Assert-RegularPath $profile
    if($Phase -eq 'init'){throw "Profile $id already initialized"}
    Assert-RegularPath "$profile/profile.json"
    if((Get-Content -LiteralPath "$profile/profile.json" -Raw).Trim() -cne '{"schemaVersion":1,"kind":"zicode-isolated-desktop"}'){throw 'Bad profile marker'}
    if(Get-ChildItem -LiteralPath $profile -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1){throw 'Profile contains links'}
  }elseif($Phase -ne 'init'){throw 'Prepare both profiles first'}
  $session=Join-Path $qa "isolated-$id"
  [void][IO.Directory]::CreateDirectory($session)
  Assert-RegularPath $session
  $launch=Get-NotesCandidateEnvironment $session
  $launch=[string[]]@(($launch | Where-Object { $_ -notlike 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=*' })+
    @('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --disable-background-networking --disable-component-update --disable-quic --proxy-server=http://127.0.0.1:1 --proxy-bypass-list="127.0.0.1;localhost;[::1]" --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"',
    'HTTP_PROXY=http://127.0.0.1:1','HTTPS_PROXY=http://127.0.0.1:1','ALL_PROXY=http://127.0.0.1:1','NO_PROXY=127.0.0.1,localhost,::1'))
  $record=[ordered]@{verified=$false}
  $proof.cases[$id]=$record
  $run=[StudioNotesCandidateProcess]::Start($exe.FullName,$profile,$exe.DirectoryName,$desktopName,$launch)
  try{
    $endpoint=Wait-NotesCandidateEndpoints $run @{Executable=$exe.FullName} $desktop $profile $client $record
    $record.hostPort=$endpoint.Host.Port
    if($Phase -eq 'init'){
      Start-Sleep -Milliseconds 1500
      if(!$run.ActiveProcesses()){throw 'The isolated candidate exited during startup'}
    }
    if($Phase -ne 'init'){
      $script=if($packagePhase){"$area/package-test.mjs"}else{"$qa/finance-webview.mjs"}
      $observed=& node $script $endpoint.Debugger.AbsoluteUri $endpoint.Host.AbsoluteUri $id $Phase
      if($LASTEXITCODE){throw "QA WebView failed: $Phase $id"}
      $record.product=($observed|ConvertFrom-Json -AsHashtable)
      if(!$record.product){throw 'Missing product response'}
    }
    if((Get-Content -LiteralPath "$profile/profile.json" -Raw).Trim() -cne '{"schemaVersion":1,"kind":"zicode-isolated-desktop"}'){throw 'Isolated marker missing'}
    $record.verified=$true
  } finally {
    try{$record.ownedProcessesRemaining=$run.Stop($desktop)}finally{$run.Dispose()}
    if($record.ownedProcessesRemaining){throw 'Owned processes remain'}
  }
 }
 $proof.status='passed'
} catch {
 $proof.error=$_.Exception.Message
 throw
}finally{
 $proof.guestDesktopHandleClosed=[Issue64Gui]::CloseDesktop($desktop)
 if(!$proof.guestDesktopHandleClosed){$proof.status='failed'}
 $client.Dispose()
 $proof|ConvertTo-Json -Depth 12|Set-Content -LiteralPath "$qa/native-$stamp-$Phase-$Case.json" -Encoding utf8NoBOM
}
if($proof.status -cne 'passed'){throw 'Check receipt for cleanup status'}
$proof|ConvertTo-Json -Depth 12
