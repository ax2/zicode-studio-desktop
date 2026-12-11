Add-Type -AssemblyName UIAutomationClient
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class StudioUpdateTrayQa {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left,top,right,bottom; }
  [StructLayout(LayoutKind.Sequential)] struct IconId {
    public uint size;
    public IntPtr window;
    public uint id;
    public Guid guid;
  }
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string title);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern bool IsChild(IntPtr hwnd, IntPtr child);
  [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref IconId id,out Rect rect);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr hwnd,uint msg,IntPtr w,IntPtr l,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr ReadWindowText(IntPtr hwnd,uint msg,IntPtr w,StringBuilder text,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetMenuString(IntPtr menu,uint item,StringBuilder buffer,int count,uint flags);
  [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr menu,uint item,uint flags);
  [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr window,IntPtr menu,uint item,out Rect rect);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, int capacity, out int actual);
  public static uint Owner(IntPtr hwnd) { GetWindowThreadProcessId(hwnd, out uint pid); return pid; }
  public static string DesktopName(IntPtr handle) {
    var name=new StringBuilder(128);
    if (!GetUserObjectInformation(handle,2,name,name.Capacity*2,out int size)) throw new Win32Exception();
    return name.ToString();
  }
  public static Rect? IconRect(IntPtr ownedWindow,uint icon) {
    var id=new IconId { size=(uint)Marshal.SizeOf<IconId>(), window=ownedWindow, id=icon };
    return Shell_NotifyIconGetRect(ref id,out Rect rect)==0 && rect.right>rect.left && rect.bottom>rect.top ? (Rect?)rect : null;
  }
  public static Point Center(Rect rect) { return new Point { x=rect.left+(rect.right-rect.left)/2, y=rect.top+(rect.bottom-rect.top)/2 }; }
  public static string ControlText(IntPtr hwnd) {
    var result=new StringBuilder(180);
    return ReadWindowText(hwnd,0xd,new IntPtr(result.Capacity),result,0x2,350,out IntPtr _)!=IntPtr.Zero ? result.ToString() : "";
  }
  public static Rect? ExactMenuItem(IntPtr popup,string[] labels) {
    if(SendMessageTimeout(popup,0x1e1,IntPtr.Zero,IntPtr.Zero,0x2,500,out IntPtr menu)==IntPtr.Zero || menu==IntPtr.Zero) return null;
    Rect? found=null;
    int count=Math.Min(32,GetMenuItemCount(menu));
    for(uint i=0;i<count;i++) {
      var text=new StringBuilder(160);
      if(GetMenuString(menu,i,text,text.Capacity,0x400)<=0 || Array.IndexOf(labels,text.ToString().Replace("&",""))<0) continue;
      if(found.HasValue || (GetMenuState(menu,i,0x400)&3)!=0 || !GetMenuItemRect(popup,menu,i,out Rect rect)) return null;
      found=rect;
    }
    return found;
  }
}
'@
function Get-HostedTrayWindow {
  $hwnd=[StudioUpdateTrayQa]::FindWindow('Shell_TrayWnd',$null)
  $owner=[StudioUpdateTrayQa]::Owner($hwnd)
  if ($hwnd -eq [IntPtr]::Zero -or !$owner -or ![StudioUpdateTrayQa]::IsWindowVisible($hwnd)) { throw 'The taskbar is not visible on this hosted desktop' }
  $explorer=[Diagnostics.Process]::GetProcessById($owner)
  $current=[Diagnostics.Process]::GetCurrentProcess()
  try {
    if ($explorer.ProcessName -ine 'explorer' -or $explorer.SessionId -ne $current.SessionId) { throw 'The taskbar belongs to another Windows session' }
    return @{ hwnd=$hwnd; owner=$owner }
  } finally { $explorer.Dispose(); $current.Dispose() }
}

function Get-OwnedAccessibleItems([IntPtr]$Window,[uint32]$Owner,[string[]]$Names) {
  $root=[Windows.Automation.AutomationElement]::FromHandle($Window)
  if (!$root -or $root.Current.ProcessId -ne $Owner) { return }
  foreach ($name in $Names) {
    $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$name)
    foreach ($entry in $root.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)) {
      if ($entry.Current.ProcessId -eq $Owner -and !$entry.Current.IsOffscreen -and !$entry.Current.BoundingRectangle.IsEmpty -and $entry.Current.IsEnabled) { $entry }
    }
  }
}

function Get-HostedStudioIconByRect($Tray,[IntPtr]$Desktop,[uint32]$StudioPid,[switch]$ObserveOnly) {
  $owned=@([Issue64Gui]::Windows($Desktop,$StudioPid) | Where-Object { [Issue64Gui]::Class($_) -ceq 'tray_icon_app' -and [StudioUpdateTrayQa]::Owner($_) -eq $StudioPid })
  if ($owned.Count -ne 1) {
    if ($ObserveOnly) { return @{ownedTrayWindows=$owned.Count;iconRect=$false} }
    return
  }
  $overflow=[StudioUpdateTrayQa]::FindWindow('NotifyIconOverflowWindow',$null)
  $surfaces=@($Tray.hwnd)
  if ($overflow -ne [IntPtr]::Zero -and [StudioUpdateTrayQa]::Owner($overflow) -eq $Tray.owner -and [StudioUpdateTrayQa]::IsWindowVisible($overflow)) { $surfaces+=$overflow }
  # The pinned crate has one callback window per icon and a monotonic small
  # counter. Query bounds for that exact owned window only. No shell message is sent.
  $detected=@(for($id=0;$id -lt 8;$id++) {
    $rect=[StudioUpdateTrayQa]::IconRect($owned[0],$id)
    if (!$rect) { continue }
    $point=[StudioUpdateTrayQa]::Center($rect)
    $hit=[StudioUpdateTrayQa]::WindowFromPoint($point)
    $hitClass=[Issue64Gui]::Class($hit)
    $ownedHit=[StudioUpdateTrayQa]::Owner($hit) -eq $Tray.owner
    $belongs=@($surfaces | Where-Object { [StudioUpdateTrayQa]::IsChild($_,$hit) }).Count -eq 1
    @{location='Explorer notification toolbar';identification='Shell_NotifyIconGetRect';id=$id;point=$point;hit=$hit;
      hitClass=$hitClass;ownedHit=$ownedHit;belongsToNotificationSurface=$belongs}
  })
  if ($ObserveOnly) {
    return @{ownedTrayWindows=1;rectangles=@(foreach($item in $detected) { @{id=$item.id;hitClass=$item.hitClass;
      ownedHit=$item.ownedHit;belongsToNotificationSurface=$item.belongsToNotificationSurface} })}
  }
  $matches=@($detected | Where-Object { $_.ownedHit -and $_.belongsToNotificationSurface -and $_.hitClass -ceq 'ToolbarWindow32' })
  if ($matches.Count -gt 1) { throw 'Owned Studio tray callback produced ambiguous Explorer icon bounds' }
  if ($matches.Count -eq 1) { return $matches[0] }
}

function Find-HostedStudioTrayIcon($Tray,[IntPtr]$Desktop,[uint32]$StudioPid,[switch]$IncludeElement) {
  $names=@('ZiCode Studio Desktop · Runs after windows close','ZiCode Studio Desktop · 关闭窗口后继续运行','ZiCode Studio Desktop')
  $overflowOpened=$false
  $deadline=[DateTime]::UtcNow.AddSeconds(15)
  do {
    $matches=@(Get-OwnedAccessibleItems $Tray.hwnd $Tray.owner $names)
    if ($matches.Count -eq 1) {
      $result=@{ location='notification-area';accessibleName=$matches[0].Current.Name }
      if ($IncludeElement) { $result.element=$matches[0] }
      return $result
    }
    if ($matches.Count -gt 1) { throw 'More than one matching Studio tray icon' }
    $overflow=[StudioUpdateTrayQa]::FindWindow('NotifyIconOverflowWindow',$null)
    if ($overflow -ne [IntPtr]::Zero -and [StudioUpdateTrayQa]::Owner($overflow) -eq $Tray.owner -and [StudioUpdateTrayQa]::IsWindowVisible($overflow)) {
      $matches=@(Get-OwnedAccessibleItems $overflow $Tray.owner $names)
      if ($matches.Count -eq 1) {
        $result=@{ location='notification-overflow';accessibleName=$matches[0].Current.Name }
        if ($IncludeElement) { $result.element=$matches[0] }
        return $result
      }
      if ($matches.Count -gt 1) { throw 'More than one matching Studio tray icon in the overflow' }
      $byRect=Get-HostedStudioIconByRect $Tray $Desktop $StudioPid
      if ($byRect) {
        if ($IncludeElement) { return $byRect }
        return @{location=$byRect.location;identification=$byRect.identification;ownedIconId=$byRect.id}
      }
    } elseif (!$overflowOpened) {
      $chevron=@(Get-OwnedAccessibleItems $Tray.hwnd $Tray.owner @('Show hidden icons','Notification Chevron') | Where-Object {
        $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button
      })
      if ($chevron.Count -eq 1) {
        $pattern=$chevron[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
        if ($pattern) { $pattern.Invoke(); $overflowOpened=$true }
      } elseif ($chevron.Count -eq 0) {
        # Windows Server 2022's classic Explorer exposes this visible chevron
        # as an unnamed pane with ID 1502, observed in QA run 48719400610.
        $root=[Windows.Automation.AutomationElement]::FromHandle($Tray.hwnd)
        $classicId=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'1502')
        $classic=@($root.FindAll([Windows.Automation.TreeScope]::Descendants,$classicId) | Where-Object {
          $_.Current.ProcessId -eq $Tray.owner -and $_.Current.Name -ceq '' -and $_.Current.IsEnabled -and
          !$_.Current.IsOffscreen -and !$_.Current.BoundingRectangle.IsEmpty -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::Pane
        })
        if ($classic.Count -eq 1) { Invoke-HostedPointer $classic[0] $Tray.owner $false -ClassicChevron; $overflowOpened=$true }
      }
    }
    Start-Sleep -Milliseconds 230
  } while ([DateTime]::UtcNow -lt $deadline)
}

function Get-HostedTrayAccessibilityEvidence($Tray) {
  foreach ($class in 'Shell_TrayWnd','NotifyIconOverflowWindow') {
    $handle=[StudioUpdateTrayQa]::FindWindow($class,$null)
    if ($handle -eq [IntPtr]::Zero -or [StudioUpdateTrayQa]::Owner($handle) -ne $Tray.owner) {
      @{name=$class;exists=$false}
      continue
    }
    $element=[Windows.Automation.AutomationElement]::FromHandle($handle)
    $entries=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition))
    $known=@(foreach($entry in $entries) {
      $current=$entry.Current
      if ($current.Name -match 'ZiCode|Notif|hidden|icons' -or $current.AutomationId -eq '1502') {
        @{name=$current.Name;id=$current.AutomationId;type=$current.ControlType.ProgrammaticName;offscreen=$current.IsOffscreen}
      }
    })
    @{name=$class;exists=$true;visible=[StudioUpdateTrayQa]::IsWindowVisible($handle);accessibleCount=$entries.Count;notificationControls=$known}
  }
}

function Invoke-HostedPointer($Element,[uint32]$Owner,[bool]$Right,[switch]$ClassicChevron) {
  if ($ClassicChevron) {
    if ($Element.Current.AutomationId -cne '1502' -or $Right) { throw 'Unexpected classic notification area control' }
    $bounds=$Element.Current.BoundingRectangle
    $point=[Windows.Point]::new($bounds.Left+$bounds.Width/2,$bounds.Top+$bounds.Height/2)
  } else { $point=$Element.GetClickablePoint() }
  $identity=$Element.GetRuntimeId() -join '/'
  $hit=[Windows.Automation.AutomationElement]::FromPoint($point)
  if (!$hit -or $hit.Current.ProcessId -ne $Owner -or ($hit.GetRuntimeId() -join '/') -cne $identity) { throw 'The host pointer does not identify the exact expected control' }
  if (![StudioUpdateTrayQa]::SetCursorPos([int]$point.X,[int]$point.Y)) { throw 'Cannot position a pointer in the disposable Windows session' }
  $hit=[Windows.Automation.AutomationElement]::FromPoint($point)
  if (!$hit -or $hit.Current.ProcessId -ne $Owner -or ($hit.GetRuntimeId() -join '/') -cne $identity) { throw 'The target changed while acknowledging pointer position' }
  $down,$up=if($Right){0x08,0x10}else{0x02,0x04}
  [StudioUpdateTrayQa]::mouse_event($down,0,0,0,[UIntPtr]::Zero)
  [StudioUpdateTrayQa]::mouse_event($up,0,0,0,[UIntPtr]::Zero)
}

function Invoke-VerifiedNativeHit($Point,[IntPtr]$Window,[uint32]$Owner,[bool]$Right) {
  $hit=[StudioUpdateTrayQa]::WindowFromPoint($Point)
  if ($hit -ne $Window -or [StudioUpdateTrayQa]::Owner($hit) -ne $Owner -or ![StudioUpdateTrayQa]::SetCursorPos($Point.x,$Point.y) -or
      [StudioUpdateTrayQa]::WindowFromPoint($Point) -ne $Window) { throw 'The genuine cursor target is no longer the expected owned native control' }
  $down,$up=if($Right){0x08,0x10}else{0x02,0x04}
  [StudioUpdateTrayQa]::mouse_event($down,0,0,0,[UIntPtr]::Zero)
  [StudioUpdateTrayQa]::mouse_event($up,0,0,0,[UIntPtr]::Zero)
}

function Invoke-HostedStudioTray($Tray,[IntPtr]$Desktop,[uint32]$StudioPid,[ValidateSet('show','quit','inspect-menu')][string]$Action) {
  $icon=Find-HostedStudioTrayIcon $Tray $Desktop $StudioPid -IncludeElement
  if (!$icon) { throw 'The owned Studio notification icon is unavailable' }
  $right=$Action -cne 'show'
  if ($icon.ContainsKey('element')) { Invoke-HostedPointer $icon.element $Tray.owner $right }
  else {
    $fresh=Get-HostedStudioIconByRect $Tray $Desktop $StudioPid
    if (!$fresh -or $fresh.id -ne $icon.id -or $fresh.hit -ne $icon.hit -or $fresh.point.x -ne $icon.point.x -or $fresh.point.y -ne $icon.point.y) { throw 'The Explorer icon moved before the real click' }
    Invoke-VerifiedNativeHit $fresh.point $fresh.hit $Tray.owner $right
  }
  if (!$right) { return }
  $quitNames=@('Quit ZiCode Studio','退出 ZiCode Studio')
  $deadline=[DateTime]::UtcNow.AddSeconds(10)
  do {
    $menus=@([Issue64Gui]::Windows($Desktop,$StudioPid) | Where-Object {
      [Issue64Gui]::Class($_) -ceq '#32768' -and [Issue64Gui]::Visible($_) -and [StudioUpdateTrayQa]::Owner($_) -eq $StudioPid
    })
    $targets=@(foreach($menu in $menus){ Get-OwnedAccessibleItems $menu $StudioPid $quitNames })
    if ($targets.Count -gt 1) { throw 'Multiple accessible actions match the owned Studio tray quit command' }
    $nativeMenu=$null
    if (!$targets.Count -and $menus.Count -eq 1) { $nativeMenu=[StudioUpdateTrayQa]::ExactMenuItem($menus[0],$quitNames) }
    if ($targets.Count -eq 1 -or $nativeMenu) {
      if ($Action -ceq 'inspect-menu') {
        $quitLabel=if($targets.Count){$targets[0].Current.Name}else{'exact native Quit label'}
        $owner=@([Issue64Gui]::Windows($Desktop,$StudioPid) | Where-Object { [Issue64Gui]::Class($_) -ceq 'tray_icon_app' -and [StudioUpdateTrayQa]::Owner($_) -eq $StudioPid })
        if ($owner.Count -ne 1 -or ![Issue64Gui]::PostMessage($owner[0],0x001f,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'The owned tray menu could not be dismissed' }
        return @{rightClickOpenedOwnedTrayMenu=$true;quitLabel=$quitLabel;quitNotInvoked=$true}
      }
      if ($targets.Count) { Invoke-HostedPointer $targets[0] $StudioPid $false }
      else { Invoke-VerifiedNativeHit ([StudioUpdateTrayQa]::Center($nativeMenu)) $menus[0] $StudioPid $false }
      return @{ownedNotificationClick=$true;nativeMenuSelection=$true;action='quit'}
    }
    Start-Sleep -Milliseconds 220
  } while ([DateTime]::UtcNow -lt $deadline)
  throw 'Right click did not expose an identifiable owned Studio tray Quit command'
}

function Complete-HostedStudioQuit([IntPtr]$Desktop,[uint32]$StudioPid,[ValidateSet('keep-running','quit')][string]$Choice,[string]$TargetVersion) {
  $labels=if($Choice -ceq 'keep-running') { @('Keep running','继续运行') } else { @('Quit Studio','退出 Studio') }
  $byId=[Windows.Automation.AutomationElement]::AutomationIdProperty
  $byContent=[Windows.Automation.PropertyCondition]::new($byId,'ContentText')
  $byName=[Windows.Automation.AutomationElement]::NameProperty
  $scope=[Windows.Automation.TreeScope]::Descendants
  $accepted=@(
    "Quit Studio? Running tools will stop and unsaved results may be lost. Verified update v$TargetVersion will install after you quit.",
    "退出 Studio？正在运行的工具将停止，尚未保存的结果可能丢失。 退出后将安装已校验的 v$TargetVersion 更新。"
  )
  $observations=@{}
  $deadline=[DateTime]::UtcNow.AddSeconds(13)
  do {
    $matches=@(foreach($hwnd in [Issue64Gui]::Windows($Desktop,$StudioPid)) {
      if ([Issue64Gui]::Class($hwnd) -cne '#32770' -or ![Issue64Gui]::Visible($hwnd) -or [StudioUpdateTrayQa]::Owner($hwnd) -ne $StudioPid) { continue }
      $dialog=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
      $summary=$dialog.FindFirst($scope,$byContent)
      $content=if($summary){($summary.Current.Name -replace '\s+',' ').Trim()}else{''}
      $native=@(foreach($child in [Issue64Gui]::Windows($Desktop,$StudioPid)) {
        if ([StudioUpdateTrayQa]::IsChild($hwnd,$child) -and [StudioUpdateTrayQa]::Owner($child) -eq $StudioPid -and [Issue64Gui]::Visible($child)) {
          @{window=$child;class=[Issue64Gui]::Class($child);id=[StudioUpdateTrayQa]::GetDlgCtrlID($child);text=[StudioUpdateTrayQa]::ControlText($child)}
        }
      })
      $named=@(foreach($label in $labels) {
        $property=[Windows.Automation.PropertyCondition]::new($byName,$label)
        $dialog.FindAll($scope,$property)
      })
      $observations[[string]$hwnd]=@{ caption=[Issue64Gui]::Text($hwnd);content=$content;
        buttons=@(foreach($button in $named){@{name=$button.Current.Name;id=$button.Current.AutomationId}});
        native=@(foreach($control in $native){@{class=$control.class;id=$control.id;text=$control.text}}) }
      if ([Issue64Gui]::Text($hwnd) -cne 'ZiCode Studio Desktop' -or !$summary -or $content -cnotin $accepted) { continue }
      $expectedNative=@($native | Where-Object { $_.class -ceq 'Button' -and $_.id -gt 0 -and $_.text.Replace('&','').Trim() -cin $labels -and [Issue64Gui]::Enabled($_.window) })
      if ($expectedNative.Count -gt 1) { throw 'The exact owned native dialog button is ambiguous' }
      if ($expectedNative.Count -eq 1) {
        @{handle=$hwnd;id=$expectedNative[0].id;buttonName=$expectedNative[0].text;content=$content;identifiedBy='Win32 named child button'}
        continue
      }
      foreach($button in $named) {
        if (!$button.Current.IsEnabled -or $button.Current.ProcessId -ne $StudioPid -or $button.Current.Name.Replace('&','').Trim() -cnotin $labels) { continue }
        if ($button.Current.AutomationId -cmatch '^CommandButton_(\d+)$') {
          @{handle=$hwnd;id=[int]$Matches[1];buttonName=$button.Current.Name;content=$content;identifiedBy='UIA named command button'}
        }
      }
    })
    if ($matches.Count -gt 1) { throw 'The installed update confirmation is ambiguous' }
    if ($matches.Count -eq 1) {
      if (![Issue64Gui]::PostMessage($matches[0].handle,0x0466,[IntPtr]$matches[0].id,[IntPtr]::Zero)) { throw 'Could not choose the exact owned update confirmation' }
      return @{targetVersion=$TargetVersion;choice=$Choice;nativeConfirmation=$true;buttonId=$matches[0].id;button=$matches[0].buttonName;content=$matches[0].content;identifiedBy=$matches[0].identifiedBy}
    }
    Start-Sleep -Milliseconds 140
  } while ([DateTime]::UtcNow -lt $deadline)
  throw ('No owned native prompt offered this exact target for installation on quit. Observed owned dialogs: ' + (ConvertTo-Json -InputObject @($observations.Values) -Compress -Depth 6))
}
