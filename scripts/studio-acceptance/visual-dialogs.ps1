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
  throw 'Visual acceptance is restricted to a GitHub-hosted Windows runner'
}
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Write-Output "Visual picker PowerShell $($PSVersionTable.PSVersion) console $([Console]::OutputEncoding.WebName)"
$temp=[IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$Root=[IO.Path]::GetFullPath($Root).TrimEnd('\')
$expectedRoot=Join-Path $temp 'studio-check-visual\fixture'
$installed=Join-Path $temp 'studio-installed\zicode-studio-desktop.exe'
if ($Root -ine $expectedRoot -or $temp -notmatch '^[A-Za-z]:\\' -or $Root -match '["%]') {throw 'Unexpected visual acceptance root'}
function Assert-VisualPath([string]$Path,[bool]$Directory) {
  $entry=Get-Item -LiteralPath $Path -Force
  if ($entry.FullName -ine $Path -or $entry.PSIsContainer -ne $Directory -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected file type or reparse point in visual acceptance path'
  }
}
foreach($path in @($temp,(Split-Path -Parent $Root),$Root,(Split-Path -Parent $installed))) {Assert-VisualPath $path $true}
Assert-VisualPath $installed $false
$process=Get-Process -Id $StudioPid
$ownedHandle=$process.Handle
function Assert-VisualOwner {
  if ($ownedHandle -eq [IntPtr]::Zero -or $process.HasExited -or $process.Path -ine $installed) {throw 'Visual acceptance lost the installed Studio process'}
}
Assert-VisualOwner
$managed=@('same.png','tall.png','alpha.png')
$linked=@('same.png','alias.png','lost.png','single.png')
$replacements=@('same.png','copy-a.png','copy-b.png','single-new.png')
$groups=@{managed=$managed;linked=@();offline=@();replacements=$replacements}
if($Phase -eq 'first'){$groups.linked=$linked}else{$groups.offline=$linked}
$marker=Join-Path $Root '.studio-visual-fixture'
Assert-VisualPath $marker $false
if([IO.File]::ReadAllText($marker).Trim() -cne 'Visual assets 8 9 10 v1'){throw 'Unexpected gallery fixture'}
function Assert-VisualFixture {
  $allowed=@('managed','linked','replacements','offline','.studio-visual-fixture','occupied.png')
  if ($Phase -ne 'first') {$allowed+='sheet.png'}
  $found=@(Get-ChildItem -LiteralPath $Root -Force -Name)
  if(Compare-Object -ReferenceObject $allowed -DifferenceObject $found){throw 'Unexpected item in visual fixture'}
  foreach ($name in $groups.Keys) {
    $dir=Join-Path $Root $name
    Assert-VisualPath $dir $true
    $actual=@(Get-ChildItem -LiteralPath $dir -Name -Force)
    if(Compare-Object -ReferenceObject @($groups[$name]) -DifferenceObject $actual){throw "Unexpected $name file set"}
    foreach($file in $groups[$name]) {Assert-VisualPath (Join-Path $dir $file) $false}
  }
  Assert-VisualPath (Join-Path $Root 'occupied.png') $false
  if($Phase -ne 'first') {Assert-VisualPath (Join-Path $Root 'sheet.png') $false}
}
Assert-VisualFixture
if($Phase -eq 'verified'){Write-Output 'Visual persisted state requires no native picker';exit 0}
$occupied=Join-Path $Root 'occupied.png'
$occupiedHash=(Get-FileHash -LiteralPath $occupied).Hash
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StudioVisualPicker {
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
        // A separate mode is used only when Save and contact-sheet.png are also verified.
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
function Confirm-VisualCollision([IntPtr]$Dialog,[IntPtr]$Parent) {
  Assert-VisualOwner
  Assert-VisualFixture
  if(![StudioVisualPicker]::ChildDialog($Dialog,$Parent,$StudioPid)){throw 'Unexpected overwrite dialog ownership'}
  if((Get-FileHash -LiteralPath $occupied).Hash -ne $occupiedHash){throw 'Occupied synthetic file changed before confirmation'}
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $element=[Windows.Automation.AutomationElement]::FromHandle($Dialog)
  if ($element.Current.ProcessId -ne $StudioPid -or $element.Current.NativeWindowHandle -ne $Dialog.ToInt64()){throw 'Unexpected confirmation window'}
  $texts=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
    Where-Object {$_.Current.ProcessId -eq $StudioPid} | ForEach-Object {$_.Current.Name}) -join ' '
  if($texts -notmatch '(?i)(^|[\\\s"''])occupied\.png(\s|["'']|$)' -or $texts -notmatch '(?i)already exists|replace|已存在|替换'){throw 'Not the synthetic occupied.png collision'}
  # Windows can give both confirmation buttons ID 0 or enable Yes only after a delay.
  # Resolve the exact affirmative name inside this collision dialog. Never use button order.
  $accept='^(Yes|Replace|\u662F|\u66FF\u6362)(\s*\([YR]\))?$'
  $timer=[Diagnostics.Stopwatch]::StartNew()
  do {
    Assert-VisualOwner
    if(![StudioVisualPicker]::ChildDialog($Dialog,$Parent,$StudioPid)){throw 'Lost the synthetic collision dialog'}
    $labels=@()
    $native=@(foreach ($handle in [StudioVisualPicker]::ConfirmationButtons($Dialog,$StudioPid)) {
      $name=[StudioVisualPicker]::Text($Dialog,$handle,$StudioPid,'Button').Replace('&','').Trim()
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
      throw "Unrecognized synthetic confirmation. UIA $descriptions; enabled native labels $($labels -join ','); controls $([StudioVisualPicker]::Describe($Dialog,$StudioPid))"
    }
    Start-Sleep -Milliseconds 150
  } while($true)
  Assert-VisualOwner
  Assert-VisualFixture
  if(![StudioVisualPicker]::ChildDialog($Dialog,$Parent,$StudioPid) -or
      (Get-FileHash -LiteralPath $occupied).Hash -ne $occupiedHash){throw 'Unexpected change to file confirmation'}
  if($native.Count -eq 1){
    [StudioVisualPicker]::ClickConfirmation($Dialog,$native[0],$StudioPid)
    Write-Output 'Invoked the named native confirmation button'
  } else {
    if($affirmative[0].Current.ProcessId -ne $StudioPid -or !$affirmative[0].Current.IsEnabled -or
       $affirmative[0].Current.Name.Replace('&','').Trim() -notmatch $accept){throw 'Lost the affirmative automation button'}
    $invoke=$affirmative[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
    $invoke.Invoke()
    Write-Output 'Invoked the named automation confirmation button'
  }
  Write-Output 'Confirmed the occupied synthetic PNG for no-overwrite verification'
}
function Invoke-VisualPicker([string]$Action,[ValidateSet('open','folder','save','cancel','occupied')][string]$Kind,[string]$Value='') {
  Write-Output "Waiting for visual picker $Action"
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $dialog=[IntPtr]::Zero
  do {
    Assert-VisualOwner
    $dialogs=[StudioVisualPicker]::Dialogs($StudioPid)
    if($dialogs.Length -gt 1){throw "More than one active Studio dialog for $Action"}
    if($dialogs.Length -eq 1) {
      $dialog=$dialogs[0]
      $fieldId=if($Kind -in 'save','occupied','cancel'){-1}else{0}
      $edit=[StudioVisualPicker]::Find($dialog,$StudioPid,$fieldId)
      $ok=[StudioVisualPicker]::Find($dialog,$StudioPid,1)
      $cancel=[StudioVisualPicker]::Find($dialog,$StudioPid,2)
      if ($edit -ne [IntPtr]::Zero -and $ok -ne [IntPtr]::Zero -and $cancel -ne [IntPtr]::Zero){break}
    }
    if($clock.Elapsed.TotalSeconds -ge 65) {throw "Missing owned picker $Action. Controls $([StudioVisualPicker]::Describe($dialog,$StudioPid))"}
    Start-Sleep -Milliseconds 85
  } while($true)
  Start-Sleep -Milliseconds 280
  Assert-VisualOwner
  Assert-VisualFixture
  $label=[StudioVisualPicker]::Text($dialog,$ok,$StudioPid,'Button').Replace('&','').Trim()
  $pattern=switch($Kind) {'open'{'^(Open|打开)'} 'folder'{'^(Select Folder|Choose Folder|选择文件夹|选择文件夹目录)'} default{'^(Save|保存)'}}
  if($label -notmatch $pattern){throw "Incorrect dialog type for $Action"}
  if($Kind -in 'save','occupied','cancel'){
    $initial=[StudioVisualPicker]::Text($dialog,$edit,$StudioPid,'Edit')
    if($initial -notmatch '^contact-sheet(\.png)?$'){throw "Not the Studio contact sheet for $Action"}
  }
  if ($Kind -eq 'cancel'){
    [StudioVisualPicker]::Click($dialog,$cancel,$StudioPid,2)
  } else {
    if(!$Value){throw "Missing fixture selection for $Action"}
    if($Kind -in 'save','occupied'){
      if($Value -ine (Join-Path $Root $(if($Kind -eq 'occupied'){'occupied.png'}else{'sheet.png'}))){throw 'Unexpected synthetic PNG target'}
      # The installed application supplies PNG as its default save extension.
      # Explorer appends it when the existing basename is replaced.
      $Value=$Value.Substring(0,$Value.Length-4)
      Write-Output "Selecting synthetic PNG using default extension (initial name $initial)"
      [StudioVisualPicker]::ReplaceSaveName($dialog,$edit,$StudioPid,$Value)
    } else { [StudioVisualPicker]::SetName($dialog,$edit,$StudioPid,$Value) }
    Start-Sleep -Milliseconds 300
    if ([StudioVisualPicker]::Text($dialog,$edit,$StudioPid,'Edit') -cne $Value){throw "Studio picker selection differs for $Action"}
    Assert-VisualOwner
    [StudioVisualPicker]::Click($dialog,$ok,$StudioPid,1)
  }
  $confirmed=$false
  $clock.Restart()
  while([StudioVisualPicker]::Dialog($dialog,$StudioPid)){
    Assert-VisualOwner
    Start-Sleep -Milliseconds 100
    if(![StudioVisualPicker]::Dialog($dialog,$StudioPid)){break}
    $dialogs=[StudioVisualPicker]::Dialogs($StudioPid)
    if($dialogs.Length -eq 1 -and $dialogs[0] -ne $dialog -and !$confirmed) {
      if($Kind -ne 'occupied'){throw "Unexpected nested Studio dialog after $Action"}
      Start-Sleep -Milliseconds 180
      Confirm-VisualCollision $dialogs[0] $dialog
      $confirmed=$true
    }
    if($clock.Elapsed.TotalSeconds -ge 20){throw "Studio did not finish $Action. Controls $([StudioVisualPicker]::Describe($dialog,$StudioPid))"}
  }
  Write-Output "Completed visual picker $Action"
}
function Get-VisualMultiSelection([string]$Directory) {
  return (($groups[$Directory] | ForEach-Object {'"'+(Join-Path $Root $Directory $_)+'"'}) -join ' ')
}
if ($Phase -eq 'first'){
  Invoke-VisualPicker 'import-managed' open (Get-VisualMultiSelection 'managed')
  Invoke-VisualPicker 'linked-folder' folder (Join-Path $Root 'linked')
  Invoke-VisualPicker 'linked-files' open (Get-VisualMultiSelection 'linked')
  Invoke-VisualPicker 'save-cancel' cancel
  Invoke-VisualPicker 'save-occupied' occupied $occupied
  if((Get-FileHash -LiteralPath $occupied).Hash -ne $occupiedHash){throw 'Occupied synthetic PNG was overwritten'}
  Start-Sleep -Milliseconds 450
  foreach ($item in @(Get-ChildItem -LiteralPath $Root -File)) {
    if ($item.Name -notin '.studio-visual-fixture','occupied.png') {
      if ($item.Name -match '^(occupied|sheet|contact-sheet)(\.png)*$') {Write-Output "Unexpected synthetic output $($item.Name)"}
      throw 'Unexpected file after occupied-name save'
    }
  }
  Assert-VisualFixture
  Invoke-VisualPicker 'save-sheet' save (Join-Path $Root 'sheet.png')
} else {
  foreach($action in @('cancel','apply')){
    Invoke-VisualPicker "relink-$action-folder" folder (Join-Path $Root 'replacements')
    Invoke-VisualPicker "relink-$action-files" open (Get-VisualMultiSelection 'replacements')
  }
}
if((Get-FileHash -LiteralPath $occupied).Hash -ne $occupiedHash){throw 'Occupied synthetic PNG was overwritten'}
Write-Output "Completed Studio Visual Assets native dialogs for $Phase"
