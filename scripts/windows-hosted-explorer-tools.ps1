#Requires -Version 7.4
Set-StrictMode -Version Latest
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class StudioExplorerDrag1088 {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
  [StructLayout(LayoutKind.Sequential)] private struct Rect { public int left,top,right,bottom; }
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd,int command);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int width,int height,uint flags);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd,out Rect rect);
  [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd,ref Point point);
  [DllImport("user32.dll")] private static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
  public static bool Move(IntPtr hwnd,int x,int y,int width,int height) {
    if(hwnd==IntPtr.Zero || GetAncestor(hwnd,2)!=hwnd) return false;
    ShowWindow(hwnd,9);
    return SetWindowPos(hwnd,IntPtr.Zero,x,y,width,height,0x0014);
  }
  public static Point Target(IntPtr studio,int x,int y,double dpr,int width,int height) {
    if(dpr<0.5 || dpr>3 || x<0 || y<0 || x>=width || y>=height || !GetClientRect(studio,out Rect rect) ||
       Math.Abs(rect.right-width*dpr)>24 || Math.Abs(rect.bottom-height*dpr)>24)
      throw new InvalidOperationException("The DOM and physical Studio viewports do not match");
    var point=new Point{x=(int)Math.Round(x*dpr),y=(int)Math.Round(y*dpr)};
    if(!ClientToScreen(studio,ref point) || !Hits(studio,point))
      throw new InvalidOperationException("The drop target is not visibly owned by Studio");
    return point;
  }
  private static bool Hits(IntPtr root,Point point) {
    var hit=WindowFromPoint(point);
    return hit!=IntPtr.Zero && GetAncestor(hit,2)==root;
  }
  public static bool Drag(IntPtr explorer,Point source,IntPtr studio,Point target) {
    if(explorer==studio || !Hits(explorer,source) || !Hits(studio,target) ||
       !SetCursorPos(source.x,source.y) || !Hits(explorer,source)) return false;
    mouse_event(0x02,0,0,0,UIntPtr.Zero);
    try {
      Thread.Sleep(200);
      for(int i=1;i<=24;i++) {
        int x=source.x+(target.x-source.x)*i/24, y=source.y+(target.y-source.y)*i/24;
        if(!SetCursorPos(x,y)) throw new InvalidOperationException("Physical drag pointer failed");
        Thread.Sleep(45);
      }
      Thread.Sleep(400);
      return true;
    } finally { mouse_event(0x04,0,0,0,UIntPtr.Zero); }
  }
}
'@
function Open-OwnedFixtureExplorer([IO.FileInfo]$Fixture,[uint32]$ExplorerPid){
  $shell=New-Object -ComObject Shell.Application
  $parent=$Fixture.Directory.FullName
  $shell.Explore($parent)
  $end=[DateTime]::UtcNow.AddSeconds(14)
  do {
    $matches=@(foreach($candidate in $shell.Windows()){
      try {
        $window=[IntPtr][long]$candidate.HWND
        if([StudioUpdateTrayQa]::Owner($window) -ne $ExplorerPid){continue}
        $folder=([uri]$candidate.LocationURL).LocalPath
        if($folder -ieq $parent -and [Issue64Gui]::Class($window) -cin @('CabinetWClass','ExploreWClass')){
          @{window=$window;automation=$candidate;shell=$shell}
        }
      } catch {}
    })
    if($matches.Count -gt 1){throw 'Multiple Explorer folders match the isolated file directory'}
    if($matches.Count -eq 1){
      $owned=$matches[0]
      $item=$owned.automation.Document.Folder.ParseName($Fixture.Name)
      if(!$item -or $item.Path -ine $Fixture.FullName){throw 'Could not resolve the generated file in Explorer'}
      $owned.automation.Document.SelectItem($item,29)
      return $owned
    }
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $end)
  throw 'Explorer did not open the dedicated fixture directory'
}
function Find-ExplorerSourcePoint($Owned,[IO.FileInfo]$Fixture){
  $folder=([uri]$Owned.automation.LocationURL).LocalPath
  $selected=$Owned.automation.Document.SelectedItems()
  if($folder -ine $Fixture.Directory.FullName -or $selected.Count -ne 1 -or
     $selected.Item(0).Path -ine $Fixture.FullName){throw 'Explorer selection changed before the drag'}
  $name=[Windows.Automation.AutomationElement]::NameProperty
  $match=[Windows.Automation.OrCondition]::new([Windows.Automation.PropertyCondition]::new($name,$Fixture.Name),
    [Windows.Automation.PropertyCondition]::new($name,$Fixture.BaseName))
  $root=[Windows.Automation.AutomationElement]::FromHandle($Owned.window)
  $end=[DateTime]::UtcNow.AddSeconds(6)
  do {
    $items=@($root.FindAll([Windows.Automation.TreeScope]::Descendants,$match) | Where-Object {
      !$_.Current.IsOffscreen -and $_.Current.ProcessId -eq $root.Current.ProcessId -and
      $_.Current.ControlType -in @([Windows.Automation.ControlType]::ListItem,[Windows.Automation.ControlType]::DataItem)
    })
    if($items.Count -gt 1){throw 'Multiple visible Explorer rows match the file'}
    if($items.Count -eq 1){
      $point=$items[0].GetClickablePoint()
      $hit=[Windows.Automation.AutomationElement]::FromPoint($point)
      if($hit.Current.ProcessId -ne $root.Current.ProcessId){throw 'Source point does not belong to Explorer'}
      $result=[StudioExplorerDrag1088+Point]::new()
      $result.x=[int]$point.X; $result.y=[int]$point.Y
      return $result
    }
    Start-Sleep -Milliseconds 125
  }while([DateTime]::UtcNow -lt $end)
  throw 'The generated Explorer row has no visible physical bounds'
}
function Invoke-HostedJsonTrayShortcut($Tray,[IntPtr]$Desktop,[uint32]$StudioPid,[string]$ToolTitle){
  $icon=Find-HostedStudioTrayIcon $Tray $Desktop $StudioPid -IncludeElement
  if(!$icon){throw 'The owned notification icon is unavailable'}
  if($icon.ContainsKey('element')){
    Invoke-HostedPointer $icon.element $Tray.owner $true
  }else{
    $fresh=Get-HostedStudioIconByRect $Tray $Desktop $StudioPid
    if(!$fresh -or $fresh.hit -ne $icon.hit -or $fresh.id -ne $icon.id){throw 'Explorer notification icon moved'}
    Invoke-VerifiedNativeHit $fresh.point $fresh.hit $Tray.owner $true
  }
  $labels=@('Quick tools','快捷工具')
  $root=Wait-OwnedPinnedNotesPopup $Desktop $StudioPid ([IntPtr]::Zero) $labels
  if(!$root){throw 'The window owner did not expose a Quick tools popup'}
  $position=0
  while($root.labels[$position] -cnotin $labels){$position++}
  $child=[StudioHostedPinnedNotesUi]::GetSubMenu($root.menu,$position)
  if($child -eq [IntPtr]::Zero -or ![StudioHostedPinnedNotesUi]::PointAt($root.window,$StudioPid,$root.menu,$position,$false)){
    throw 'Could not reach the native Quick tools submenu'
  }
  $submenu=Wait-OwnedPinnedNotesPopup $Desktop $StudioPid $child @()
  if(!$submenu -and [StudioHostedPinnedNotesUi]::PointAt($root.window,$StudioPid,$root.menu,$position,$true)){
    $submenu=Wait-OwnedPinnedNotesPopup $Desktop $StudioPid $child @()
  }
  if(!$submenu){throw 'The expected native Quick tools submenu did not appear'}
  $matches=@(for($i=0;$i -lt $submenu.labels.Count;$i++){
    if($submenu.labels[$i] -cin @($ToolTitle,($ToolTitle+' · ZiDevTools'))){$i}
  })
  if($matches.Count -ne 1){
    throw ('The submenu did not expose exactly one JSON tool row; observed labels: '+($submenu.labels -join ' / '))
  }
  $ready=[DateTime]::UtcNow.AddSeconds(2)
  do {
    if([StudioHostedPinnedNotesUi]::PointAt($submenu.window,$StudioPid,$child,$matches[0],$true)){
      return @{submenu=$root.labels[$position];tool=$submenu.labels[$matches[0]];physicalClick=$true}
    }
    Start-Sleep -Milliseconds 100
  }while([DateTime]::UtcNow -lt $ready)
  throw ('The exact visible JSON tool row did not accept the hit-tested pointer; observed labels: '+($submenu.labels -join ' / '))
}
