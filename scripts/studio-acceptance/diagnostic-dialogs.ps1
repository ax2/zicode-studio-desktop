#Requires -Version 7.4
param(
  [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$StudioPid,
  [Parameter(Mandatory)][string]$Root,
  [Parameter(Mandatory)][ValidateSet('first')][string]$Phase
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:STUDIO_RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    ($env:RUNNER_ENVIRONMENT -and $env:RUNNER_ENVIRONMENT -ne 'github-hosted') -or !$env:RUNNER_TEMP) {
  throw 'Diagnostic acceptance is restricted to a GitHub-hosted Windows runner'
}
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Write-Output "Diagnostic picker PowerShell $($PSVersionTable.PSVersion) console $([Console]::OutputEncoding.WebName)"
$temp=[IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$Root=[IO.Path]::GetFullPath($Root).TrimEnd('\')
if ($env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch') {throw 'Studio manual verification only'}
$expectedRoots=@((Join-Path $temp 'studio-check-diagnostic\fixture'),(Join-Path $temp 'studio-check-result\fixture'))
$installed=Join-Path $temp 'studio-installed\zicode-studio-desktop.exe'
if ($Root -notin $expectedRoots -or $temp -notmatch '^[A-Za-z]:\\' -or $Root -match '["%]') {throw 'Unexpected diagnostic acceptance root'}
function Assert-DiagnosticPath([string]$Path,[bool]$Directory) {
  $entry=Get-Item -LiteralPath $Path -Force
  if ($entry.FullName -ine $Path -or $entry.PSIsContainer -ne $Directory -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected file type or reparse point in diagnostic acceptance path'
  }
}
foreach($path in @($temp,(Split-Path -Parent $Root),$Root,(Split-Path -Parent $installed))) {Assert-DiagnosticPath $path $true}
Assert-DiagnosticPath $installed $false
$process=Get-Process -Id $StudioPid
$ownedHandle=$process.Handle
function Assert-DiagnosticOwner {
  if ($ownedHandle -eq [IntPtr]::Zero -or $process.HasExited -or $process.Path -ine $installed) {throw 'Diagnostic acceptance lost the installed Studio process'}
}
Assert-DiagnosticOwner
if((Get-FileHash -LiteralPath $installed).Hash -cne '32930EA79ECF61BAB3EDA84916FEDDC3941DFC0BF9A66897E7E931173EB513E6') {throw 'Unexpected Studio binary'}
$source=Join-Path $Root 'diagnostic'
function Assert-DiagnosticFixture {
  Assert-DiagnosticOwner
  Assert-DiagnosticPath $source $true
  Assert-DiagnosticPath (Join-Path $source 'runtime') $true
  foreach($item in @("$source/plugin.json","$source/runtime/worker.js","$Root/receipt.json")) {
    Assert-DiagnosticPath ([IO.Path]::GetFullPath($item)) $false
  }
  $hashes=Get-Content "$Root/receipt.json" -Raw | ConvertFrom-Json
  if (@(Get-ChildItem -LiteralPath $source -Force).Count -ne 2 -or
      @(Get-ChildItem -LiteralPath "$source/runtime" -Force).Count -ne 1 -or
      (Get-FileHash -LiteralPath "$source/plugin.json").Hash -ine $hashes.manifest -or
      (Get-FileHash -LiteralPath "$source/runtime/worker.js").Hash -ine $hashes.worker) {throw 'Changed synthetic fixture'}
}
Assert-DiagnosticFixture
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StudioDiagnosticPicker {
  delegate bool Visit(IntPtr h,IntPtr a);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit,IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr dialog,Visit visit,IntPtr state);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint owner);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder s,int count);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr Read(IntPtr h,uint msg,IntPtr length,StringBuilder text,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr Write(IntPtr h,uint msg,IntPtr length,string text,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(IntPtr h,uint msg,IntPtr a,IntPtr b);
  static bool Owned(IntPtr h,uint pid) => h!=IntPtr.Zero && GetWindowThreadProcessId(h,out uint owner)!=0 && owner==pid && IsWindowVisible(h);
  static string Kind(IntPtr h) {var s=new StringBuilder(128);GetClassName(h,s,s.Capacity);return s.ToString();}
  public static bool Dialog(IntPtr h,uint pid) => Owned(h,pid) && Kind(h)=="#32770";
  public static IntPtr[] Dialogs(uint pid) {
    var list=new List<IntPtr>();
    EnumWindows((h,p)=>{if(Dialog(h,pid) && IsWindowEnabled(h))list.Add(h);return true;},IntPtr.Zero);
    return list.ToArray();
  }
  static void RequireControl(IntPtr dialog,IntPtr control,uint pid,string kind) {
    if (!Dialog(dialog,pid) || !IsWindowEnabled(dialog) || !Owned(control,pid) ||
        !IsWindowEnabled(control) || GetAncestor(control,2)!=dialog || Kind(control)!=kind)
      throw new InvalidOperationException("Lost an owned Studio file dialog control");
  }
  public static IntPtr Find(IntPtr dialog,uint pid,int button) {
    if(!Dialog(dialog,pid)) return IntPtr.Zero;
    var matches=new List<IntPtr>();
    EnumChildWindows(dialog,(h,p)=>{
      if(!Owned(h,pid) || !IsWindowEnabled(h))return true;
      int id=GetDlgCtrlID(h);
      if (button>0) {
        if (Kind(h)=="Button" && id==button) matches.Add(h);
      } else if (Kind(h)=="Edit") {
        bool field=id==1152 || id==1148;
        for(var parent=GetParent(h);parent!=IntPtr.Zero && parent!=dialog;parent=GetParent(parent)) {
          if(GetDlgCtrlID(parent)==1148 || GetDlgCtrlID(parent)==1152) {field=true;break;}
        }
        if(field)matches.Add(h);
      }
      return true;
    },IntPtr.Zero);
    if(matches.Count>1)throw new InvalidOperationException("Ambiguous Studio picker control");
    return matches.Count==1 ? matches[0] : IntPtr.Zero;
  }
  public static string Describe(IntPtr dialog,uint pid) {
    var labels=new List<string>();
    if(Dialog(dialog,pid))EnumChildWindows(dialog,(h,p)=>{
      if(Owned(h,pid) && (Kind(h)=="Button" || Kind(h)=="Edit")) labels.Add(Kind(h)+"#"+GetDlgCtrlID(h)+"/"+GetDlgCtrlID(GetParent(h)));
      return true;
    },IntPtr.Zero);
    return string.Join(",",labels);
  }
  public static string Text(IntPtr dialog,IntPtr h,uint pid,string kind) {
    RequireControl(dialog,h,pid,kind);
    var s=new StringBuilder(4096);
    if(Read(h,0x000D,new IntPtr(s.Capacity),s,2,2500,out var n)==IntPtr.Zero)throw new InvalidOperationException("Studio picker text unavailable");
    return s.ToString();
  }
  public static void SetName(IntPtr dialog,IntPtr edit,uint pid,string text) {
    RequireControl(dialog,edit,pid,"Edit");
    if(Write(edit,0x000C,IntPtr.Zero,text,2,2500,out var result)==IntPtr.Zero || result==IntPtr.Zero)
      throw new InvalidOperationException("Studio picker rejected filename");
  }
  public static void Click(IntPtr dialog, IntPtr h,uint pid,int id) {
    RequireControl(dialog,h,pid,"Button");
    if(GetDlgCtrlID(h)!=id || !PostMessage(h,0x00F5,IntPtr.Zero,IntPtr.Zero))
      throw new InvalidOperationException("Studio picker button did not match");
  }
}
'@

$clock=[Diagnostics.Stopwatch]::StartNew()
$dialog=[IntPtr]::Zero
do {
  Assert-DiagnosticOwner
  $dialogs=[StudioDiagnosticPicker]::Dialogs($StudioPid)
  if ($dialogs.Length -gt 1) {throw 'Ambiguous owned dialog'}
  if ($dialogs.Length -eq 1) {
    $dialog=$dialogs[0]
    $edit=[StudioDiagnosticPicker]::Find($dialog,$StudioPid,0)
    $ok=[StudioDiagnosticPicker]::Find($dialog,$StudioPid,1)
    $cancel=[StudioDiagnosticPicker]::Find($dialog,$StudioPid,2)
    if ($edit -ne [IntPtr]::Zero -and $ok -ne [IntPtr]::Zero -and $cancel -ne [IntPtr]::Zero){ break }
  }
  if($clock.Elapsed.TotalSeconds -ge 45){throw "Missing owned picker. Controls $([StudioDiagnosticPicker]::Describe($dialog,$StudioPid))"}
  Start-Sleep -Milliseconds 85
} while ($true)
Start-Sleep -Milliseconds 280
Assert-DiagnosticFixture
$label=[StudioDiagnosticPicker]::Text($dialog,$ok,$StudioPid,'Button').Replace('&','').Trim()
if($label -notmatch '^(Select Folder|Choose Folder|选择文件夹|选择文件夹目录)'){throw 'Expected a folder picker'}
[StudioDiagnosticPicker]::SetName($dialog,$edit,$StudioPid,$source)
Start-Sleep -Milliseconds 300
if([StudioDiagnosticPicker]::Text($dialog,$edit,$StudioPid,'Edit') -cne $source){throw 'Unexpected selection'}
Assert-DiagnosticFixture
[StudioDiagnosticPicker]::Click($dialog,$ok,$StudioPid,1)
$clock.Restart()
while([StudioDiagnosticPicker]::Dialog($dialog,$StudioPid)){
  Assert-DiagnosticOwner
  if($clock.Elapsed.TotalSeconds -ge 15){throw 'Studio did not accept the synthetic folder'}
  Start-Sleep -Milliseconds 100
}
Write-Output 'Selected the Studio-owned synthetic diagnostics folder.'
