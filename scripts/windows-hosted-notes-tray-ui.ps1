#Requires -Version 7.4
Set-StrictMode -Version Latest
if (!('StudioHostedPinnedNotesUi' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class StudioHostedPinnedNotesUi {
  [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window,uint flags);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window,StringBuilder name,int length);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr window,uint message,IntPtr wParam,IntPtr lParam,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window,uint message,IntPtr wParam,IntPtr lParam);
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] private static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window,out Rect bounds);
  [DllImport("user32.dll")] private static extern bool GetMenuItemRect(IntPtr window,IntPtr menu,uint position,out Rect bounds);
  [DllImport("user32.dll")] private static extern int GetMenuItemCount(IntPtr menu);
  [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern uint GetMenuItemID(IntPtr menu,int position);
  [DllImport("user32.dll")] private static extern uint GetMenuState(IntPtr menu,uint position,uint flags);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetMenuString(IntPtr menu,uint position,StringBuilder text,int size,uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetSubMenu(IntPtr menu,int position);

  public static bool Owns(IntPtr window,uint pid) {
    return window != IntPtr.Zero && GetWindowThreadProcessId(window,out uint owner)!=0 && owner==pid;
  }
  static bool ClassIs(IntPtr window,string expected) {
    var name=new StringBuilder(64);
    return GetClassName(window,name,name.Capacity)>0 && name.ToString()==expected;
  }
  public static bool IsMainWindow(IntPtr window,uint pid) {
    return Owns(window,pid) && GetAncestor(window,2)==window && !ClassIs(window,"#32770") && !ClassIs(window,"#32768") &&
      !ClassIs(window,"tray_icon_app") && GetWindowRect(window,out Rect bounds) && bounds.Right-bounds.Left>=350 && bounds.Bottom-bounds.Top>=350;
  }
  public static bool CloseMainWindow(IntPtr window,uint pid) {
    return IsMainWindow(window,pid) && IsWindowVisible(window) && PostMessage(window,0x10,IntPtr.Zero,IntPtr.Zero);
  }
  public static bool Dismiss(IntPtr window,uint pid) {
    return Owns(window,pid) && ClassIs(window,"tray_icon_app") && PostMessage(window,0x001f,IntPtr.Zero,IntPtr.Zero);
  }
  public static IntPtr ReadPopup(IntPtr window,uint pid) {
    if(!Owns(window,pid) || !ClassIs(window,"#32768") || !IsWindowVisible(window)) return IntPtr.Zero;
    if(SendMessageTimeout(window,0x01e1,IntPtr.Zero,IntPtr.Zero,0x2,450,out IntPtr menu)==IntPtr.Zero) return IntPtr.Zero;
    int count=GetMenuItemCount(menu);
    return count>0 && count<=40 ? menu : IntPtr.Zero;
  }
  public static string[] Labels(IntPtr menu) {
    int count=GetMenuItemCount(menu);
    if(count<1 || count>40) return Array.Empty<string>();
    var labels=new string[count];
    for(uint i=0;i<count;i++) {
      var text=new StringBuilder(256);
      GetMenuString(menu,i,text,text.Capacity,0x400);
      labels[i]=text.ToString();
    }
    return labels;
  }
  public static bool IsEnabled(IntPtr menu,uint position) {
    uint state=GetMenuState(menu,position,0x400);
    return state!=uint.MaxValue && (state & 0x3)==0;
  }
  public static bool ClickHighlighted(IntPtr popup,uint pid,IntPtr menu,uint position,uint itemId) {
    const uint ByPosition=0x400, Highlighted=0x80, Disabled=0x3;
    if(itemId==0 || itemId==uint.MaxValue || ReadPopup(popup,pid)!=menu ||
       GetMenuItemID(menu,(int)position)!=itemId || !GetCursorPos(out Point point) ||
       !GetMenuItemRect(popup,menu,position,out Rect item) || WindowFromPoint(point)!=popup ||
       point.X<item.Left || point.X>=item.Right || point.Y<item.Top || point.Y>=item.Bottom) return false;
    uint state=GetMenuState(menu,position,ByPosition);
    if(state==uint.MaxValue || (state & (Highlighted | Disabled))!=Highlighted) return false;
    mouse_event(0x02,0,0,0,UIntPtr.Zero);
    mouse_event(0x04,0,0,0,UIntPtr.Zero);
    return true;
  }
  public static bool PointAt(IntPtr popup,uint pid,IntPtr menu,uint position,bool click) {
    if(ReadPopup(popup,pid)!=menu || !IsEnabled(menu,position) ||
       !GetMenuItemRect(popup,menu,position,out Rect item) ||
       !GetWindowRect(popup,out Rect surface) || item.Right<=item.Left || item.Bottom<=item.Top) return false;
    var point=new Point{X=(item.Right+item.Left)/2,Y=(item.Bottom+item.Top)/2};
    if(point.X<surface.Left || point.Y<surface.Top || point.X>=surface.Right || point.Y>=surface.Bottom ||
       WindowFromPoint(point)!=popup || !SetCursorPos(point.X,point.Y) || WindowFromPoint(point)!=popup) return false;
    if(click) {
      mouse_event(0x02,0,0,0,UIntPtr.Zero);
      mouse_event(0x04,0,0,0,UIntPtr.Zero);
    }
    return true;
  }
}
'@
}

function Assert-HostedPinnedNotesSession {
  if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
      $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
      $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
    throw 'The physical tray probe requires a disposable hosted Windows desktop without repository tokens'
  }
}

function Wait-OwnedPinnedNotesPopup([IntPtr]$Desktop,[uint32]$StudioPid,[IntPtr]$ExactMenu,[string[]]$RootLabels) {
  $deadline=[DateTime]::UtcNow.AddSeconds(7)
  do {
    $popups=@(foreach($window in [Issue64Gui]::Windows($Desktop,$StudioPid)){
      $menu=[StudioHostedPinnedNotesUi]::ReadPopup($window,$StudioPid)
      if($menu -eq [IntPtr]::Zero){continue}
      $labels=[StudioHostedPinnedNotesUi]::Labels($menu)
      if(($ExactMenu -ne [IntPtr]::Zero -and $menu -eq $ExactMenu) -or
         ($ExactMenu -eq [IntPtr]::Zero -and @($labels|Where-Object{$_ -cin $RootLabels}).Count -eq 1)){
        @{window=$window;menu=$menu;labels=$labels}
      }
    })
    if($popups.Count -gt 1){throw 'Multiple native popup menus match the exact Studio owner and intended Notes component'}
    if($popups.Count -eq 1){return $popups[0]}
    Start-Sleep -Milliseconds 125
  } while ([DateTime]::UtcNow -lt $deadline)
  return $null
}

function Read-HostedPinnedNotesTrayMenu(
  [IntPtr]$Desktop,[uint32]$StudioPid,[scriptblock]$OpenTrayMenu,[AllowEmptyCollection()][string[]]$Expected=@(),[int]$ClickIndex=-1,[System.Collections.IDictionary]$Receipt
) {
  Assert-HostedPinnedNotesSession
  $Expected=@($Expected|Where-Object{$_})
  if($StudioPid -eq 0 -or $Desktop -eq [IntPtr]::Zero -or $ClickIndex -lt -1 -or $ClickIndex -ge $Expected.Count){
    throw 'Invalid isolated tray selection'
  }
  $owners=@([Issue64Gui]::Windows($Desktop,$StudioPid)|Where-Object{
    [Issue64Gui]::Class($_) -ceq 'tray_icon_app' -and [StudioHostedPinnedNotesUi]::Owns($_,$StudioPid)
  })
  if($owners.Count -ne 1){throw 'Expected exactly one tray owner in the verified candidate process'}
  $mayDismiss=$true
  try {
    $null=& $OpenTrayMenu
    $labels=@('Pinned notes','置顶笔记')
    $root=Wait-OwnedPinnedNotesPopup $Desktop $StudioPid ([IntPtr]::Zero) $labels
    if(!$root){throw 'The hosted physical right click did not show an owned Notes root menu'}
    $position=0
    while($root.labels[$position] -cnotin $labels){$position++}
    $child=[StudioHostedPinnedNotesUi]::GetSubMenu($root.menu,$position)
    if($child -eq [IntPtr]::Zero){throw 'The expected Notes entry did not own a submenu'}
    if(![StudioHostedPinnedNotesUi]::PointAt($root.window,$StudioPid,$root.menu,$position,$false)){
      throw 'The native pointer could not reach the matching owned Notes submenu header'
    }
    $submenu=Wait-OwnedPinnedNotesPopup $Desktop $StudioPid $child @()
    if(!$submenu -and [StudioHostedPinnedNotesUi]::PointAt($root.window,$StudioPid,$root.menu,$position,$true)){
      $submenu=Wait-OwnedPinnedNotesPopup $Desktop $StudioPid $child @()
    }
    if(!$submenu){throw 'The actual Notes submenu did not appear in the owned physical desktop'}
    if($Expected.Count -eq 0) {
      if($submenu.labels.Count -ne 1 -or $submenu.labels[0] -cnotin @('No pinned notes','没有置顶笔记') -or
         [StudioHostedPinnedNotesUi]::IsEnabled($child,0)){
        throw 'The empty Notes submenu did not match its disabled placeholder'
      }
    } elseif(($submenu.labels -join "`n") -cne ($Expected -join "`n")){
      throw ("Different native Notes labels. Expected: "+($Expected -join ', ')+" | actual: "+($submenu.labels -join ', '))
    }
    $proof=[ordered]@{nativeMenu=$true;labels=@($submenu.labels);menuItemCount=$Expected.Count}
    if($ClickIndex -ge 0) {
      if(!$Receipt){throw "The physical selection diagnostic requires an owned receipt"}
      $ids=@(for($i=0;$i -lt $Expected.Count;$i++){[StudioHostedPinnedNotesUi]::GetMenuItemID($child,$i)})
      $Receipt.selection=[ordered]@{popup=[long]$submenu.window;labels=@($submenu.labels);menuItemIds=$ids;targetIndex=$ClickIndex}
      if(($ids -contains 0) -or ($ids -contains [uint32]::MaxValue) -or
         @($ids|Select-Object -Unique).Count -ne $Expected.Count){
        throw 'The actual submenu did not assign distinct native IDs to the equal-title notes'
      }
      if(![StudioHostedPinnedNotesUi]::PointAt($submenu.window,$StudioPid,$child,$ClickIndex,$false)){
        throw 'The exact Notes row did not own the candidate pointer'
      }
      $deadline=[DateTime]::UtcNow.AddSeconds(3)
      do {
        if([StudioHostedPinnedNotesUi]::ClickHighlighted($submenu.window,$StudioPid,$child,$ClickIndex,$ids[$ClickIndex])){
          $Receipt.selection.highlightedBeforeClick=$true
          $proof.clickedIndex=$ClickIndex
          $proof.clickedMenuItemId=$ids[$ClickIndex]
          $mayDismiss=$false
          return $proof
        }
        Start-Sleep -Milliseconds 45
      } while([DateTime]::UtcNow -lt $deadline)
      throw 'The exact Notes row never became highlighted under the verified physical cursor'
      $mayDismiss=$false
    }
    return $proof
  } finally {
    if($mayDismiss){[void][StudioHostedPinnedNotesUi]::Dismiss($owners[0],$StudioPid)}
  }
}

function Wait-OwnedNotesWindowVisibility([IntPtr]$Window,[uint32]$StudioPid,[bool]$Visible) {
  $deadline=[DateTime]::UtcNow.AddSeconds(8)
  do {
    if(![StudioHostedPinnedNotesUi]::Owns($Window,$StudioPid)){throw 'The original owned candidate HWND was destroyed'}
    if([StudioHostedPinnedNotesUi]::IsWindowVisible($Window) -eq $Visible){return}
    Start-Sleep -Milliseconds 100
  } while([DateTime]::UtcNow -lt $deadline)
  throw 'The original Studio window did not change visibility as expected'
}

function Invoke-HostedPinnedNotesStages(
  [IntPtr]$Desktop,[uint32]$StudioPid,$Endpoint,[string]$Profile,[scriptblock]$OpenTrayMenu,[System.Collections.IDictionary]$Proof
) {
  Assert-HostedPinnedNotesSession
  . (Join-Path $PSScriptRoot 'windows-notes-listener-trace.ps1')
  function Run-Stage([string]$Stage) {
    $PSNativeCommandUseErrorActionPreference=$false
    $value=& node "$PSScriptRoot/inspect-hosted-tray-notes.mjs" $Stage $Endpoint.Debugger.AbsoluteUri $Endpoint.Host.AbsoluteUri $Profile 2>&1
    if($LASTEXITCODE -or !$value){
      $lines=@($value|ForEach-Object{[string]$_}|Where-Object{$_ -match '^Error:'}|Select-Object -First 1)
      $detail=if($lines.Count){$lines[0]}else{"Node exit code $LASTEXITCODE"}
      throw "The owned Notes candidate failed stage ${Stage}: $detail"
    }
    return $value|ConvertFrom-Json -AsHashtable
  }
  $Proof.notesStages=[ordered]@{}
  $Proof.notesTrayVerified=$false
  $Proof.scope='same-title-native-product-listener'
  $Proof.stage='notes-seed'
  $Proof.notesStages.seed=Run-Stage 'seed'
  $Proof.stage='notes-twins'
  $Proof.notesStages.twins=Run-Stage 'twins'
  $candidateWindows=@([Issue64Gui]::Windows($Desktop,$StudioPid)|Where-Object{
    [StudioHostedPinnedNotesUi]::IsMainWindow($_,$StudioPid) -and [StudioHostedPinnedNotesUi]::IsWindowVisible($_)
  })
  if($candidateWindows.Count -ne 1){throw 'Expected the one regular Notes window before testing tray restoration'}
  $original=$candidateWindows[0]
  $expected=$Proof.notesStages.twins.expectedVisibleMenuTitles
  $name='alpha'
  $Proof.stage='notes-open-twin-alpha'
  $before=Run-Stage 'before-alpha'
  $entry=$Proof.notesStages[$name]=[ordered]@{before=$before}
  $node=(Get-Command node -ErrorAction Stop).Source
  $trace=Start-NotesListenerTrace $node (Join-Path $PSScriptRoot 'trace-hosted-notes-listener.mjs') $Endpoint $Profile
  try{
    if(![StudioHostedPinnedNotesUi]::CloseMainWindow($original,$StudioPid)){throw 'Could not send ordinary Close to the exact regular Notes window'}
    Wait-OwnedNotesWindowVisibility $original $StudioPid $false
    $entry.originalWindowHidden=$true
    $entry.click=Read-HostedPinnedNotesTrayMenu $Desktop $StudioPid $OpenTrayMenu @($expected) 1 $entry
    Wait-OwnedNotesWindowVisibility $original $StudioPid $true
    $entry.originalWindowRestored=$true
    $entry.original=$original.ToInt64()
    $entry.product=Run-Stage 'after-alpha'
    if($entry.product.Contains('observation')){
      Write-Host ('Hosted Notes observation: '+($entry.product.observation|ConvertTo-Json -Depth 8 -Compress))
    }
  }finally{
    try{
      $entry.productTrace=Complete-NotesListenerTrace $trace
      Write-Host ('Packaged Notes listener trace: '+($entry.productTrace|ConvertTo-Json -Depth 8 -Compress))
    }catch{
      $entry.productTraceError=$_.Exception.Message
      Write-Host ('Packaged Notes listener trace incomplete: '+$entry.productTraceError)
    }
  }
  if($entry.Contains('productTraceError')){throw $entry.productTraceError}
  if($entry.product.status -cne 'correct-twin-opened'){
    if($entry.product.Contains('failure')){throw ("The real selected Notes row did not open: "+$entry.product.failure)}
    throw 'No positive Alpha selection result was observed'
  }
}
