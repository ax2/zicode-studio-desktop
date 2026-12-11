#Requires -Version 7.4
param(
  [Parameter(Mandatory)][ValidatePattern('^StudioLogin-[0-9a-f]{32}$')][string]$DesktopName,
  [Parameter(Mandatory)][ValidateRange(1, [long]::MaxValue)][long]$WindowHandle,
  [Parameter(Mandatory)][ValidateRange(1, [uint32]::MaxValue)][uint32]$TargetPid,
  [Parameter(Mandatory)][ValidateSet('enable','disable','close')][string]$Action
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$references = @(
  [Windows.Automation.AutomationElement].Assembly.Location
  [Windows.Automation.AutomationIdentifier].Assembly.Location
  'System.Runtime', 'System.Threading.Thread', 'System.Runtime.InteropServices'
)
Add-Type -Path "$PSScriptRoot/windows-installed-login-uia.cs" -ReferencedAssemblies $references
[StudioInstalledLoginUia]::Run($DesktopName, [IntPtr]$WindowHandle, $TargetPid, $Action.ToLowerInvariant())
