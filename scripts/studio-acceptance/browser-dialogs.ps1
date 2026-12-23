#Requires -Version 7.4
param(
  [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$StudioPid,
  [Parameter(Mandatory)][string]$Root,
  [Parameter(Mandatory)][ValidateSet('first','restart','verified')][string]$Phase
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:STUDIO_RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    ($env:RUNNER_ENVIRONMENT -and $env:RUNNER_ENVIRONMENT -ne 'github-hosted') -or !$env:RUNNER_TEMP) {
  throw 'Browser acceptance is restricted to a GitHub-hosted Windows runner'
}
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Write-Output "Browser picker PowerShell $($PSVersionTable.PSVersion) console $([Console]::OutputEncoding.WebName)"
$temp=[IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$Root=[IO.Path]::GetFullPath($Root).TrimEnd('\')
$expectedRoot=Join-Path $temp 'studio-check-browser\fixture'
$installed=Join-Path $temp 'studio-installed\zicode-studio-desktop.exe'
if ($Root -ine $expectedRoot -or $temp -notmatch '^[A-Za-z]:\\' -or $Root -match '["%]') {throw 'Unexpected browser acceptance root'}
function Assert-BrowserPath([string]$Path,[bool]$Directory) {
  $entry=Get-Item -LiteralPath $Path -Force
  if ($entry.FullName -ine $Path -or $entry.PSIsContainer -ne $Directory -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected file type or reparse point in browser acceptance path'
  }
}
foreach($path in @($temp,(Split-Path -Parent $Root),$Root,(Split-Path -Parent $installed))) {Assert-BrowserPath $path $true}
Assert-BrowserPath $installed $false
$process=Get-Process -Id $StudioPid
$ownedHandle=$process.Handle
function Assert-BrowserOwner {
  if ($ownedHandle -eq [IntPtr]::Zero -or $process.HasExited -or $process.Path -ine $installed) {throw 'Browser acceptance lost the installed Studio process'}
}
Assert-BrowserOwner

if($Phase -ne 'first'){throw 'Only the first run uses a file dialog'}
$marker=Join-Path $Root '.studio-browser-fixture'
Assert-BrowserPath $marker $false
if([IO.File]::ReadAllText($marker).Trim() -cne 'Studio browser #6 #7 #8 only'){throw 'Unexpected test fixture'}
$occupied=Join-Path $Root 'occupied.html'
$source=Join-Path $Root 'source.html'
$selected=Join-Path $Root 'selected.html'
Assert-BrowserPath $occupied $false
Assert-BrowserPath $source $false
if([IO.File]::ReadAllText($occupied).Trim() -cne 'Studio synthetic collision, never overwrite'){throw 'Unexpected collision marker'}
$occupiedHash=(Get-FileHash -LiteralPath $occupied).Hash
$sourceHash=(Get-FileHash -LiteralPath $source).Hash
function Assert-BrowserFixture {
  $allowed=@('source.html','.studio-browser-fixture','occupied.html')
  if(Test-Path -LiteralPath $selected){$allowed+='selected.html'}
  $found=@(Get-ChildItem -LiteralPath $Root -Force -Name)
  if(Compare-Object -ReferenceObject $allowed -DifferenceObject $found){throw 'Unexpected item in browser fixture'}
  foreach ($name in $allowed) { Assert-BrowserPath (Join-Path $Root $name) $false }
  if((Get-FileHash -LiteralPath $occupied).Hash -ne $occupiedHash -or (Get-FileHash -LiteralPath $source).Hash -ne $sourceHash) {throw 'Fixture content changed'}
}
Assert-BrowserFixture
if(Test-Path -LiteralPath $selected){throw 'Export must target a new file'}
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StudioBrowserPicker {
  delegate bool Visit(IntPtr h,IntPtr a);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit,IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr dialog,Visit visit,IntPtr state);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint owner);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint which);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder s,int count);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr Read(IntPtr h,uint msg,IntPtr length,StringBuilder text,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr Write(IntPtr h,uint msg,IntPtr length,string text,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr Send(IntPtr h,uint msg,IntPtr a,IntPtr b,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(IntPtr h,uint msg,IntPtr a,IntPtr b);
  static bool Owned(IntPtr h,uint pid) => h!=IntPtr.Zero && GetWindowThreadProcessId(h,out uint owner)!=0 && owner==pid && IsWindowVisible(h);
  static string Kind(IntPtr h) {var s=new StringBuilder(128);GetClassName(h,s,s.Capacity);return s.ToString();}
  public static bool Dialog(IntPtr h,uint pid) => Owned(h,pid) && Kind(h)=="#32770";
  public static bool ChildDialog(IntPtr dialog,IntPtr owner,uint pid) =>
    Dialog(dialog,pid) && Dialog(owner,pid) && GetWindow(dialog,4)==owner;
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
        // Common Item dialogs can expose Save As as a standalone Edit#1001.
        // A separate mode is used only when Save and bookmarks.html are also verified.
        bool field=id==1152 || id==1148 || (button==-1 && id==1001);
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
    if (id!=0 && id!=6)throw new InvalidOperationException("Unexpected confirmation button ID");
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
  public static void ReplaceSaveName(IntPtr dialog,IntPtr edit,uint pid,string text) {
    RequireControl(dialog,edit,pid,"Edit");
    // The modern Save As dialog can keep a separate pending filename on WM_SETTEXT.
    // Replace its selection in the filename control, producing an edit notification.
    if(Send(edit,0x00B1,IntPtr.Zero,new IntPtr(-1),2,2500,out _)==IntPtr.Zero ||
       Write(edit,0x00C2,new IntPtr(1),text,2,2500,out _)==IntPtr.Zero)
       throw new InvalidOperationException("Could not replace the filename in Studio Save As");
  }
  public static void Click(IntPtr dialog, IntPtr h,uint pid,int id) {
    RequireControl(dialog,h,pid,"Button");
    if(GetDlgCtrlID(h)!=id || !PostMessage(h,0x00F5,IntPtr.Zero,IntPtr.Zero))
      throw new InvalidOperationException("Studio picker button did not match");
  }
}
'@
function Confirm-BrowserCollision([IntPtr]$Dialog,[IntPtr]$Parent) {
  Assert-BrowserOwner
  Assert-BrowserFixture
  if(![StudioBrowserPicker]::ChildDialog($Dialog,$Parent,$StudioPid)){throw 'Unexpected overwrite dialog ownership'}
  if((Get-FileHash -LiteralPath $occupied).Hash -ne $occupiedHash){throw 'Occupied synthetic file changed before confirmation'}
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $element=[Windows.Automation.AutomationElement]::FromHandle($Dialog)
  if ($element.Current.ProcessId -ne $StudioPid -or $element.Current.NativeWindowHandle -ne $Dialog.ToInt64()){throw 'Unexpected confirmation window'}
  $texts=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
    Where-Object {$_.Current.ProcessId -eq $StudioPid} | ForEach-Object {$_.Current.Name}) -join ' '
  if($texts -notmatch '(?i)(^|[\\\s"''])occupied\.html(\s|["'']|$)' -or $texts -notmatch '(?i)already exists|replace|已存在|替换'){throw 'Not the synthetic occupied.html collision'}
  # Windows can give both confirmation buttons ID 0 or enable Yes only after a delay.
  # Resolve the exact affirmative name inside this collision dialog. Never use button order.
  $accept='^(Yes|Replace|\u662F|\u66FF\u6362)(\s*\([YR]\))?$'
  $timer=[Diagnostics.Stopwatch]::StartNew()
  do {
    Assert-BrowserOwner
    if(![StudioBrowserPicker]::ChildDialog($Dialog,$Parent,$StudioPid)){throw 'Lost the synthetic collision dialog'}
    $labels=@()
    $native=@(foreach ($handle in [StudioBrowserPicker]::ConfirmationButtons($Dialog,$StudioPid)) {
      $name=[StudioBrowserPicker]::Text($Dialog,$handle,$StudioPid,'Button').Replace('&','').Trim()
      if(!$name){
        $control=[Windows.Automation.AutomationElement]::FromHandle($handle)
        if($control.Current.ProcessId -eq $StudioPid -and $control.Current.NativeWindowHandle -eq $handle.ToInt64()){
          $name=$control.Current.Name.Replace('&','').Trim()
        }
      }
      $labels+=($name -replace '[^a-zA-Z()]','_')
      if($name -match $accept){$handle}
    })
    if($native.Count -gt 1){throw 'Ambiguous affirmative native controls'}
    $buttons=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
      Where-Object {$_.Current.ProcessId -eq $StudioPid -and $_.Current.ControlType.Id -eq [Windows.Automation.ControlType]::Button.Id})
    $affirmative=@($buttons | Where-Object {
      $_.Current.IsEnabled -and $_.Current.Name.Replace('&','').Trim() -match $accept
    })
    if($affirmative.Count -gt 1){throw 'Ambiguous affirmative automation controls'}
    if($native.Count -eq 1 -or $affirmative.Count -eq 1){break}
    if($timer.Elapsed.TotalSeconds -ge 5){
      $descriptions=($buttons | ForEach-Object {($_.Current.Name -replace '[^a-zA-Z()]','_') + '/' + $_.Current.IsEnabled}) -join ','
      throw "Unrecognized synthetic confirmation. UIA $descriptions; enabled native labels $($labels -join ','); controls $([StudioBrowserPicker]::Describe($Dialog,$StudioPid))"
    }
    Start-Sleep -Milliseconds 150
  } while($true)
  Assert-BrowserOwner
  Assert-BrowserFixture
  if(![StudioBrowserPicker]::ChildDialog($Dialog,$Parent,$StudioPid) -or
      (Get-FileHash -LiteralPath $occupied).Hash -ne $occupiedHash){throw 'Unexpected change to file confirmation'}
  if($native.Count -eq 1){
    [StudioBrowserPicker]::ClickConfirmation($Dialog,$native[0],$StudioPid)
    Write-Output 'Invoked the named native confirmation button'
  } else {
    if($affirmative[0].Current.ProcessId -ne $StudioPid -or !$affirmative[0].Current.IsEnabled -or
       $affirmative[0].Current.Name.Replace('&','').Trim() -notmatch $accept){throw 'Lost the affirmative automation button'}
    $invoke=$affirmative[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
    $invoke.Invoke()
    Write-Output 'Invoked the named automation confirmation button'
  }
  Write-Output 'Confirmed the occupied synthetic HTML for no-overwrite verification'
}
function Invoke-BrowserPicker([string]$Action,[ValidateSet('open','folder','save','cancel','occupied')][string]$Kind,[string]$Value='') {
  Write-Output "Waiting for browser picker $Action"
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $dialog=[IntPtr]::Zero
  do {
    Assert-BrowserOwner
    $dialogs=[StudioBrowserPicker]::Dialogs($StudioPid)
    if($dialogs.Length -gt 1){throw "More than one active Studio dialog for $Action"}
    if($dialogs.Length -eq 1) {
      $dialog=$dialogs[0]
      $fieldId=if($Kind -in 'save','occupied','cancel'){-1}else{0}
      $edit=[StudioBrowserPicker]::Find($dialog,$StudioPid,$fieldId)
      $ok=[StudioBrowserPicker]::Find($dialog,$StudioPid,1)
      $cancel=[StudioBrowserPicker]::Find($dialog,$StudioPid,2)
      if ($edit -ne [IntPtr]::Zero -and $ok -ne [IntPtr]::Zero -and $cancel -ne [IntPtr]::Zero){break}
    }
    if($clock.Elapsed.TotalSeconds -ge 65) {throw "Missing owned picker $Action. Controls $([StudioBrowserPicker]::Describe($dialog,$StudioPid))"}
    Start-Sleep -Milliseconds 85
  } while($true)
  if ($Kind -eq 'occupied') { Start-Sleep -Milliseconds 4000 } else { Start-Sleep -Milliseconds 280 }
  Assert-BrowserOwner
  Assert-BrowserFixture
  $label=[StudioBrowserPicker]::Text($dialog,$ok,$StudioPid,'Button').Replace('&','').Trim()
  $pattern=switch($Kind) {'open'{'^(Open|打开)'} 'folder'{'^(Select Folder|Choose Folder|选择文件夹|选择文件夹目录)'} default{'^(Save|保存)'}}
  if($label -notmatch $pattern){throw "Incorrect dialog type for $Action"}
  if($Kind -in 'save','occupied','cancel'){
    $initial=[StudioBrowserPicker]::Text($dialog,$edit,$StudioPid,'Edit')
    if($initial -notmatch '^bookmarks(\.html)?$'){throw "Not the Studio bookmark export for $Action"}
  }
  if ($Kind -eq 'cancel'){
    [StudioBrowserPicker]::Click($dialog,$cancel,$StudioPid,2)
  } else {
    if(!$Value){throw "Missing fixture selection for $Action"}
    if($Kind -in 'save','occupied'){
      if($Value -ine (Join-Path $Root $(if($Kind -eq 'occupied'){'occupied.html'}else{'selected.html'}))){throw 'Unexpected synthetic HTML target'}
      # The installed application supplies HTML as its default save extension.
      # Explorer appends it when the existing basename is replaced.
      $Value=$Value.Substring(0,$Value.Length-5)
      Write-Output "Selecting synthetic HTML using default extension (initial name $initial)"
      [StudioBrowserPicker]::ReplaceSaveName($dialog,$edit,$StudioPid,$Value)
    } else { [StudioBrowserPicker]::SetName($dialog,$edit,$StudioPid,$Value) }
    Start-Sleep -Milliseconds 300
    if ([StudioBrowserPicker]::Text($dialog,$edit,$StudioPid,'Edit') -cne $Value){throw "Studio picker selection differs for $Action"}
    Assert-BrowserOwner
    [StudioBrowserPicker]::Click($dialog,$ok,$StudioPid,1)
  }
  $confirmed=$false
  $clock.Restart()
  while([StudioBrowserPicker]::Dialog($dialog,$StudioPid)){
    Assert-BrowserOwner
    Start-Sleep -Milliseconds 100
    if(![StudioBrowserPicker]::Dialog($dialog,$StudioPid)){break}
    $dialogs=[StudioBrowserPicker]::Dialogs($StudioPid)
    if($dialogs.Length -eq 1 -and $dialogs[0] -ne $dialog -and !$confirmed) {
      if($Kind -ne 'occupied'){throw "Unexpected nested Studio dialog after $Action"}
      Start-Sleep -Milliseconds 180
      Confirm-BrowserCollision $dialogs[0] $dialog
      $confirmed=$true
    }
    if($clock.Elapsed.TotalSeconds -ge 20){throw "Studio did not finish $Action. Controls $([StudioBrowserPicker]::Describe($dialog,$StudioPid))"}
  }
  Write-Output "Completed browser picker $Action"
}

Invoke-BrowserPicker 'import' open $source
Invoke-BrowserPicker 'cancel' cancel
if(Test-Path -LiteralPath $selected){throw 'Cancellation created a file'}
Invoke-BrowserPicker 'selected' save $selected
Invoke-BrowserPicker 'conflict' occupied $occupied
Assert-BrowserPath $selected $false
Assert-BrowserFixture
Write-Output "Completed Studio Browser native file selections for $Phase"
