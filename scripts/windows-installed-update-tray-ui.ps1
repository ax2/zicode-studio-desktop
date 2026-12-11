Add-Type -AssemblyName UIAutomationClient
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class StudioUpdateTrayQa {
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string title);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, int capacity, out int actual);
  public static uint Owner(IntPtr hwnd) { GetWindowThreadProcessId(hwnd, out uint pid); return pid; }
  public static string DesktopName(IntPtr handle) {
    var name=new StringBuilder(128);
    if (!GetUserObjectInformation(handle,2,name,name.Capacity*2,out int size)) throw new Win32Exception();
    return name.ToString();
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

function Find-HostedStudioTrayIcon($Tray) {
  $names=@('ZiCode Studio Desktop · Runs after windows close','ZiCode Studio Desktop · 关闭窗口后继续运行')
  $overflowOpened=$false
  $deadline=[DateTime]::UtcNow.AddSeconds(15)
  do {
    $matches=@(Get-OwnedAccessibleItems $Tray.hwnd $Tray.owner $names)
    if ($matches.Count -eq 1) { return @{ location='notification-area';accessibleName=$matches[0].Current.Name } }
    if ($matches.Count -gt 1) { throw 'More than one matching Studio tray icon' }
    $overflow=[StudioUpdateTrayQa]::FindWindow('NotifyIconOverflowWindow',$null)
    if ($overflow -ne [IntPtr]::Zero -and [StudioUpdateTrayQa]::Owner($overflow) -eq $Tray.owner -and [StudioUpdateTrayQa]::IsWindowVisible($overflow)) {
      $matches=@(Get-OwnedAccessibleItems $overflow $Tray.owner $names)
      if ($matches.Count -eq 1) { return @{ location='notification-overflow';accessibleName=$matches[0].Current.Name } }
      if ($matches.Count -gt 1) { throw 'More than one matching Studio tray icon in the overflow' }
    } elseif (!$overflowOpened) {
      $chevron=@(Get-OwnedAccessibleItems $Tray.hwnd $Tray.owner @('Show hidden icons') | Where-Object {
        $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button
      })
      if ($chevron.Count -eq 1) {
        $pattern=$chevron[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
        if ($pattern) { $pattern.Invoke(); $overflowOpened=$true }
      }
    }
    Start-Sleep -Milliseconds 230
  } while ([DateTime]::UtcNow -lt $deadline)
}
