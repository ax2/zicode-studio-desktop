#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Receipt)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
  throw 'The desktop capability check runs on a disposable GitHub-hosted Windows worker'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class StudioQACapability {
  [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint desiredAccess);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  public static bool HasInputDesktop() {
    var desktop=OpenInputDesktop(0,false,1);
    if (desktop==IntPtr.Zero) return false;
    CloseDesktop(desktop); return true;
  }
}

'@
$process=[Diagnostics.Process]::GetCurrentProcess()
$session=$process.SessionId
$process.Dispose()
$shell=[StudioQACapability]::GetShellWindow()
$tray=[StudioQACapability]::FindWindow('Shell_TrayWnd',$null)
[uint32]$owner=0
if ($tray -ne [IntPtr]::Zero) { [void][StudioQACapability]::GetWindowThreadProcessId($tray,[ref]$owner) }
$explorer=$false
if ($owner) {
  $shellProcess=[Diagnostics.Process]::GetProcessById($owner)
  try {$explorer=$shellProcess.ProcessName -ieq 'explorer' -and $shellProcess.SessionId -eq $session}
  finally {$shellProcess.Dispose()}
}
$proof=[ordered]@{status='observed'; sessionId=$session; inputDesktopAvailable=[StudioQACapability]::HasInputDesktop();
  explorerShell=$shell -ne [IntPtr]::Zero; trayPresent=$tray -ne [IntPtr]::Zero;
  trayVisible=$tray -ne [IntPtr]::Zero -and [StudioQACapability]::IsWindowVisible($tray); trayOwnedByExplorerInSession=$explorer}
$proof.canAttemptOrdinaryTrayAutomation=$proof.inputDesktopAvailable -and $proof.explorerShell -and $proof.trayVisible -and $proof.trayOwnedByExplorerInSession
$proof | ConvertTo-Json | Set-Content -LiteralPath $Receipt -Encoding utf8NoBOM
