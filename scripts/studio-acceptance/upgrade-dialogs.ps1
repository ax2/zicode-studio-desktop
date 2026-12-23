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
  throw 'Upgrade acceptance is restricted to a GitHub-hosted Windows runner'
}
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Write-Output "Upgrade picker PowerShell $($PSVersionTable.PSVersion) console $([Console]::OutputEncoding.WebName)"
$temp=[IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$Root=[IO.Path]::GetFullPath($Root).TrimEnd('\')
if ($env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch') {throw 'Studio manual verification only'}
$expectedRoots=@((Join-Path $temp 'studio-check-upgrade\fixture'))
$installed=Join-Path $temp 'studio-installed\zicode-studio-desktop.exe'
if ($Root -notin $expectedRoots -or $temp -notmatch '^[A-Za-z]:\\' -or $Root -match '["%]') {throw 'Unexpected upgrade acceptance root'}
function Assert-UpgradePath([string]$Path,[bool]$Directory) {
  $entry=Get-Item -LiteralPath $Path -Force
  if ($entry.FullName -ine $Path -or $entry.PSIsContainer -ne $Directory -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected file type or reparse point in upgrade acceptance path'
  }
}
foreach($path in @($temp,(Split-Path -Parent $Root),$Root,(Split-Path -Parent $installed))) {Assert-UpgradePath $path $true}
Assert-UpgradePath $installed $false
$process=Get-Process -Id $StudioPid
$ownedHandle=$process.Handle
function Assert-UpgradeOwner {
  if ($ownedHandle -eq [IntPtr]::Zero -or $process.HasExited -or $process.Path -ine $installed) {throw 'Upgrade acceptance lost the installed Studio process'}
}
Assert-UpgradeOwner
if((Get-FileHash -LiteralPath $installed).Hash -cne '32930EA79ECF61BAB3EDA84916FEDDC3941DFC0BF9A66897E7E931173EB513E6') {throw 'Unexpected Studio binary'}
$receipt=Join-Path $Root 'receipt.json'
Assert-UpgradePath $receipt $false
$hashes=Get-Content -LiteralPath $receipt -Raw|ConvertFrom-Json
function Assert-UpgradeFixture {
  Assert-UpgradeOwner
  Assert-UpgradePath $source $false
  if ((Get-FileHash -LiteralPath $source).Hash -ine $hashes.packages.$version) {throw 'Unexpected test package'}
}
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StudioUpgradePicker {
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
  public static IntPtr[] ConfirmationButtons(IntPtr dialog,uint pid) {
    var matches=new List<IntPtr>();
    if (Dialog(dialog,pid) && IsWindowEnabled(dialog)) EnumChildWindows(dialog,(h,p)=>{
      if(Owned(h,pid) && IsWindowEnabled(h) && Kind(h)=="Button" && GetAncestor(h,2)==dialog)
        matches.Add(h);
      return true;
    },IntPtr.Zero);
    return matches.ToArray();
  }
  public static void ClickConfirmation(IntPtr dialog,IntPtr h,uint pid) {
    RequireControl(dialog,h,pid,"Button");
    int id=GetDlgCtrlID(h);
    if (id!=0 && id!=1)throw new InvalidOperationException("Unexpected confirmation button ID");
    Click(dialog,h,pid,id);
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

function Confirm-StudioTestPublisher {
  $summary=@{}
  $deadline=[DateTime]::UtcNow.AddSeconds(18)
  do {
    Assert-UpgradeFixture
    $dialogs=[StudioUpgradePicker]::Dialogs($StudioPid)
    if($dialogs.Length -gt 1){ throw 'Ambiguous Studio confirmation' }
    if($dialogs.Length -eq 1){
      $confirm=$dialogs[0]
      Add-Type -AssemblyName UIAutomationClient
      Add-Type -AssemblyName UIAutomationTypes
      $element=[Windows.Automation.AutomationElement]::FromHandle($confirm)
      if($element.Current.ProcessId -ne $StudioPid -or $element.Current.NativeWindowHandle -ne $confirm.ToInt64()){
        throw 'Unexpected approval window'
      }
      $items=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
        Where-Object {$_.Current.ProcessId -eq $StudioPid})
      $message=($items | ForEach-Object {$_.Current.Name}) -join ' '
      $buttons=@(foreach ($handle in [StudioUpgradePicker]::ConfirmationButtons($confirm,$StudioPid)) {
        $name=[StudioUpgradePicker]::Text($confirm,$handle,$StudioPid,'Button').Replace('&','').Trim()
        if(!$name){
          $control=[Windows.Automation.AutomationElement]::FromHandle($handle)
          if($control.Current.ProcessId -eq $StudioPid -and $control.Current.NativeWindowHandle -eq $handle.ToInt64()){
            $name=$control.Current.Name.Replace('&','').Trim()
          }
        }
        [PSCustomObject]@{label=$name;handle=$handle}
      })
      $yes=@($buttons | Where-Object {$_.label -match '^(OK|确定)(\s*\(O\))?$'})
      $no=@($buttons | Where-Object {$_.label -match '^(Cancel|取消)(\s*\(C\))?$'})
      if($message.Contains('Studio Test 1613') -and $message.Contains($hashes.fingerprint) -and
         $hashes.fingerprint -cmatch '^[0-9a-f]{64}$' -and $message -match '未请求权限|No permissions requested' -and
         $yes.Count -eq 1 -and $no.Count -eq 1){
        Assert-UpgradeFixture
        if(![StudioUpgradePicker]::Dialog($confirm,$StudioPid)){throw 'Lost confirmation dialog'}
        [StudioUpgradePicker]::ClickConfirmation($confirm,$yes[0].handle,$StudioPid)
        Write-Output 'Confirmed the ephemeral, permission-free publisher in the native dialog'
        do{Start-Sleep -Milliseconds 100}while([StudioUpgradePicker]::Dialog($confirm,$StudioPid) -and [DateTime]::UtcNow -lt $deadline)
        if([StudioUpgradePicker]::Dialog($confirm,$StudioPid)){throw 'Unexpected publisher confirmation timeout'}
        return
      }
      $summary=@{yes=$yes.Count;no=$no.Count;publisher=$message.Contains('Studio Test 1613');fingerprint=$message.Contains($hashes.fingerprint);noPermissions=($message -match '未请求权限|No permissions requested');labels=@($buttons|ForEach-Object {$_.label})}
    }
    Start-Sleep -Milliseconds 100
  }while([DateTime]::UtcNow -lt $deadline)
  if($dialogs.Length -eq 1){Write-Output ([StudioUpgradePicker]::Describe($dialogs[0],$StudioPid))}
  Write-Output ($summary|ConvertTo-Json -Compress)
  throw 'No exact native test-publisher dialog matched'
}
$report=Join-Path $temp 'studio-evidence'
Assert-UpgradePath $report $true
Add-Type -Path "$PSScriptRoot/quick-native.cs"
Add-Type -AssemblyName System.Drawing
$names=@{
  a='Studio Original · com.example.studio-upgrade'
  b='Studio Retired · com.example.studio-upgrade'
  r='Studio Renamed · com.example.studio-upgrade'
}
function Check-UpgradeMenu([string]$stage,[string]$order) {
  Assert-UpgradeFixture
  $native=[QuickTray]::new($StudioPid)
  $request=Join-Path $Root "$stage.request"
  $clock.Restart()
  while(!(Test-Path -LiteralPath $request)) {
    Assert-UpgradeOwner
    if ($clock.Elapsed.TotalSeconds -gt 130) {throw "No quick tool request for $stage"}
    Start-Sleep -Milliseconds 90
  }
  Assert-UpgradePath $request $false
  Assert-UpgradeOwner
  if ([IO.File]::ReadAllText($request) -cne $stage) {throw 'Unexpected quick tool stage'}
  $reply=[ordered]@{
    stage=$stage; shell=$native.ShellPresent; receiver=$native.HasReceiver
    status='unavailable'; reason=''; labels=@(); screenshot=$false; focused=$false
  }
  try {
    $reply.reason=$native.Open()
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
      Assert-UpgradeOwner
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
  if ($reply.status -eq 'unavailable') {throw 'Tray unavailable'}
}

$pick=0
foreach($version in @('1','2','3','2')){
$pick++
$source=Join-Path $Root "sample-$version.zicode-plugin"
Assert-UpgradeFixture
$clock=[Diagnostics.Stopwatch]::StartNew()
$dialog=[IntPtr]::Zero
do {
  Assert-UpgradeOwner
  $dialogs=[StudioUpgradePicker]::Dialogs($StudioPid)
  if ($dialogs.Length -gt 1) {throw 'Ambiguous owned dialog'}
  if ($dialogs.Length -eq 1) {
    $dialog=$dialogs[0]
    $edit=[StudioUpgradePicker]::Find($dialog,$StudioPid,0)
    $ok=[StudioUpgradePicker]::Find($dialog,$StudioPid,1)
    $cancel=[StudioUpgradePicker]::Find($dialog,$StudioPid,2)
    if ($edit -ne [IntPtr]::Zero -and $ok -ne [IntPtr]::Zero -and $cancel -ne [IntPtr]::Zero){ break }
  }
  if($clock.Elapsed.TotalSeconds -ge 45){throw "Missing owned picker. Controls $([StudioUpgradePicker]::Describe($dialog,$StudioPid))"}
  Start-Sleep -Milliseconds 85
} while ($true)
Start-Sleep -Milliseconds 280
Assert-UpgradeFixture
$label=[StudioUpgradePicker]::Text($dialog,$ok,$StudioPid,'Button').Replace('&','').Trim()
if($label -notmatch '^(Open|打开)'){throw 'Expected an open dialog'}
[StudioUpgradePicker]::SetName($dialog,$edit,$StudioPid,$source)
Start-Sleep -Milliseconds 300
if([StudioUpgradePicker]::Text($dialog,$edit,$StudioPid,'Edit') -cne $source){throw 'Unexpected selection'}
Assert-UpgradeFixture
[StudioUpgradePicker]::Click($dialog,$ok,$StudioPid,1)
$clock.Restart()
while([StudioUpgradePicker]::Dialog($dialog,$StudioPid)){
  Assert-UpgradeOwner
  if($clock.Elapsed.TotalSeconds -ge 15){throw 'Studio did not accept the synthetic package'}
  Start-Sleep -Milliseconds 100
}
Write-Output "Selected Studio sample package $version"
if ($pick -eq 1){
  Confirm-StudioTestPublisher
  Check-UpgradeMenu 'original-a' 'ab'
}
if ($pick -eq 3){Check-UpgradeMenu 'retained-a' 'ab'}
if ($pick -eq 4){Check-UpgradeMenu 'renamed-r' 'r'}
}
