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
  throw 'Quick acceptance is restricted to a GitHub-hosted Windows runner'
}
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Write-Output "Quick picker PowerShell $($PSVersionTable.PSVersion) console $([Console]::OutputEncoding.WebName)"
$temp=[IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$Root=[IO.Path]::GetFullPath($Root).TrimEnd('\')
if ($env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch') {throw 'Studio manual verification only'}
$expectedRoots=@((Join-Path $temp 'studio-check-quick\fixture'))
$installed=Join-Path $temp 'studio-installed\zicode-studio-desktop.exe'
if ($Root -notin $expectedRoots -or $temp -notmatch '^[A-Za-z]:\\' -or $Root -match '["%]') {throw 'Unexpected quick acceptance root'}
function Assert-QuickPath([string]$Path,[bool]$Directory) {
  $entry=Get-Item -LiteralPath $Path -Force
  if ($entry.FullName -ine $Path -or $entry.PSIsContainer -ne $Directory -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected file type or reparse point in quick acceptance path'
  }
}
foreach($path in @($temp,(Split-Path -Parent $Root),$Root,(Split-Path -Parent $installed))) {Assert-QuickPath $path $true}
Assert-QuickPath $installed $false
$process=Get-Process -Id $StudioPid
$ownedHandle=$process.Handle
function Assert-QuickOwner {
  if ($ownedHandle -eq [IntPtr]::Zero -or $process.HasExited -or $process.Path -ine $installed) {throw 'Quick acceptance lost the installed Studio process'}
}
Assert-QuickOwner
if((Get-FileHash -LiteralPath $installed).Hash -cne '32930EA79ECF61BAB3EDA84916FEDDC3941DFC0BF9A66897E7E931173EB513E6') {throw 'Unexpected Studio binary'}
$report=Join-Path $temp 'studio-evidence'
Assert-QuickPath $report $true
function Assert-QuickFixture {
  Assert-QuickOwner
  Assert-QuickPath $source $true
  Assert-QuickPath (Join-Path $source 'runtime') $true
  foreach($item in @("$source/plugin.json","$source/runtime/worker.js","$Root/receipt.json")) {
    Assert-QuickPath ([IO.Path]::GetFullPath($item)) $false
  }
  $hashes=(Get-Content "$Root/receipt.json" -Raw | ConvertFrom-Json).$fixture
  if (@(Get-ChildItem -LiteralPath $source -Force).Count -ne 2 -or
      @(Get-ChildItem -LiteralPath "$source/runtime" -Force).Count -ne 1 -or
      (Get-FileHash -LiteralPath "$source/plugin.json").Hash -ine $hashes.manifest -or
      (Get-FileHash -LiteralPath "$source/runtime/worker.js").Hash -ine $hashes.worker) {throw 'Changed synthetic fixture'}
}
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StudioQuickPicker {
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

foreach ($fixture in 'alpha','beta') {
$source=Join-Path $Root $fixture
Assert-QuickFixture
$clock=[Diagnostics.Stopwatch]::StartNew()
$dialog=[IntPtr]::Zero
do {
  Assert-QuickOwner
  $dialogs=[StudioQuickPicker]::Dialogs($StudioPid)
  if ($dialogs.Length -gt 1) {throw 'Ambiguous owned dialog'}
  if ($dialogs.Length -eq 1) {
    $dialog=$dialogs[0]
    $edit=[StudioQuickPicker]::Find($dialog,$StudioPid,0)
    $ok=[StudioQuickPicker]::Find($dialog,$StudioPid,1)
    $cancel=[StudioQuickPicker]::Find($dialog,$StudioPid,2)
    if ($edit -ne [IntPtr]::Zero -and $ok -ne [IntPtr]::Zero -and $cancel -ne [IntPtr]::Zero){ break }
  }
  if($clock.Elapsed.TotalSeconds -ge 45){throw "Missing owned picker. Controls $([StudioQuickPicker]::Describe($dialog,$StudioPid))"}
  Start-Sleep -Milliseconds 85
} while ($true)
Start-Sleep -Milliseconds 280
Assert-QuickFixture
$label=[StudioQuickPicker]::Text($dialog,$ok,$StudioPid,'Button').Replace('&','').Trim()
if($label -notmatch '^(Select Folder|Choose Folder|选择文件夹|选择文件夹目录)'){throw 'Expected a folder picker'}
[StudioQuickPicker]::SetName($dialog,$edit,$StudioPid,$source)
Start-Sleep -Milliseconds 300
if([StudioQuickPicker]::Text($dialog,$edit,$StudioPid,'Edit') -cne $source){throw 'Unexpected selection'}
Assert-QuickFixture
[StudioQuickPicker]::Click($dialog,$ok,$StudioPid,1)
$clock.Restart()
while([StudioQuickPicker]::Dialog($dialog,$StudioPid)){
  Assert-QuickOwner
  if($clock.Elapsed.TotalSeconds -ge 15){throw 'Studio did not accept the synthetic folder'}
  Start-Sleep -Milliseconds 100
}
Write-Output "Selected Studio quick fixture $fixture"
}

Add-Type -Path "$PSScriptRoot/quick-native.cs"
Add-Type -AssemblyName System.Drawing
Assert-QuickOwner
$native=[QuickTray]::new($StudioPid)
Write-Output "Studio tray window $($native.HasReceiver) notification area $($native.ShellPresent) pointer $($native.HasPointer)"
$names=@{
  a='Studio Format 1375 · com.zicode.quick-alpha'
  b='Studio Format 1375 · com.zicode.quick-beta'
  m='Studio Multi Line 1496 · com.zicode.quick-alpha'
}
$orders=[ordered]@{
 'added-a'='abm'
 'added-b'='abm'
 'moved-m'='amb'
 'removed-a'='ab'
 'disabled-b'='b'
}
foreach ($stage in $orders.Keys) {
  $request=Join-Path $Root "$stage.request"
  $clock.Restart()
  while(!(Test-Path -LiteralPath $request)) {
    Assert-QuickOwner
    if ($clock.Elapsed.TotalSeconds -gt 130) {throw "No quick tool request for $stage"}
    Start-Sleep -Milliseconds 90
  }
  Assert-QuickPath $request $false
  Assert-QuickOwner
  if ([IO.File]::ReadAllText($request) -cne $stage) {throw 'Unexpected quick tool stage'}
  $reply=[ordered]@{
    stage=$stage; shell=$native.ShellPresent; receiver=$native.HasReceiver
    status='unavailable'; reason=''; labels=@(); screenshot=$false; focused=$false
  }
  try {
    $reply.reason=$native.Open()
    $order=$orders[$stage]
    if ($null -ne $native.Labels) {
      $reply.labels=@($native.Labels)
      if ($native.Labels.Length -ne ($order.Length + 1) -or $native.Labels[-1] -notmatch '^(添加 / 管理快捷工具|Choose quick tools)') {
        throw 'Unexpected Studio quick menu length or manage action'
      }
      for ($i=0;$i -lt $order.Length;$i++) {
        if ($names[[string]$order[$i]] -cne $native.Labels[$i]) { throw "Unexpected native menu order at $i" }
      }
    }
    if (!$reply.reason) {
      $box=$native.Bounds()
      $w=$box.right-$box.left
      $h=$box.bottom-$box.top
      if ($w -lt 10 -or $h -lt 10 -or $w -gt 2400 -or $h -gt 1200) {throw 'Unexpected Studio popup dimensions'}
      $image=[Drawing.Bitmap]::new($w,$h)
      try {
        $g=[Drawing.Graphics]::FromImage($image)
        try {
          $dc=$g.GetHdc()
          try { $reply.screenshot=$native.Capture($dc) } finally { $g.ReleaseHdc($dc) }
        } finally { $g.Dispose() }
        if ($reply.screenshot) {
          $image.Save((Join-Path $report "tray-$stage.png"),[Drawing.Imaging.ImageFormat]::Png)
        }
      } finally { $image.Dispose() }
      Assert-QuickOwner
      $key=[string]$stage[-1]
      $reply.reason=$native.Click($order.IndexOf($key),$names[$key])
      if (!$reply.reason) {
        $reply.status='clicked'
        $reply.focused=$native.Focused
      }
    }
  } catch {
    $reply.status='failed'
    $reply.reason=$_.Exception.Message
  } finally {
    $native.Cancel()
  }
  $json=$reply|ConvertTo-Json -Compress
  $tempReply=Join-Path $Root "$stage.tmp"
  [IO.File]::WriteAllText($tempReply,$json)
  [IO.File]::Move($tempReply,(Join-Path $Root "$stage.json"))
  Write-Output $json
  if ($reply.status -eq 'failed') {throw 'Quick menu did not match Studio state'}
  if ($reply.status -eq 'unavailable') {break}
}
