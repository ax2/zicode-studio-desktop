param(
  [string]$NsisRoot = (Join-Path $env:LOCALAPPDATA 'tauri/NSIS')
)
# Compile the production checks against disposable files and one private registry key.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$compiler = (Resolve-Path -LiteralPath (Join-Path $NsisRoot 'makensis.exe')).Path
$pluginDir = (Resolve-Path -LiteralPath (Join-Path $NsisRoot 'Plugins/x86-unicode/additional')).Path
$hooks = (Resolve-Path -LiteralPath "$PSScriptRoot/../src-tauri/windows/hooks.nsh").Path
$id = [guid]::NewGuid().ToString('N')
$base = [IO.Directory]::CreateDirectory("$PSScriptRoot/../.cache/task-scratch").FullName
$test = (New-Item -ItemType Directory -Path (Join-Path $base "install-1760-$id")).FullName
$folder = Join-Path $test 'Studio fixture'
$probe = Join-Path $test 'probe.exe'
$key = "Software\ZiCodeInstallFixture-$id"
$hive = [Microsoft.Win32.Registry]::CurrentUser
$reg = $null
$binary = 'studio-fixture.exe'
$uninstaller = 'uninstall.exe'
$files = @($binary, $uninstaller, 'public\index.html', 'extensions\picot-bridge.mjs', 'pi\pi.exe', 'bun\bun.exe')
$quiet = '"' + (Join-Path $folder $uninstaller) + '" /S'
$cases = [ordered]@{}

function Test-InstallProbe([string]$Case, [int]$Expected) {
  $p = Start-Process -FilePath $probe -WorkingDirectory $test -PassThru -WindowStyle Hidden
  try {
    if (!$p.WaitForExit(15000)) { $p.Kill(); $p.WaitForExit(); throw "Probe timeout for $Case" }
    $cases[$Case] = $p.ExitCode
    if ($p.ExitCode -ne $Expected) { throw "$Case exited with $($p.ExitCode), expected $Expected" }
  } finally { $p.Dispose() }
}

$source = @'
Unicode True
Name "Studio install verification fixture"
OutFile "probe.exe"
RequestExecutionLevel user
SilentInstall silent
!addplugindir "@PLUGIN@"
!include LogicLib.nsh
!define PRODUCTNAME "Studio fixture"
!define MAINBINARYNAME "studio-fixture"
!define UNINSTKEY "@KEY@"
!define MANUPRODUCTKEY "@KEY@"
!define VERSION "1.2.3-dev.1"
!define STARTMENUFOLDER ""
Var NoShortcutMode
Var UpdateMode
Var PassiveMode
Var StudioError
LangString appRunning 1033 "{{product_name}} is running. Close it and try again."
!include "@HOOKS@"
!insertmacro ZiCodeStudioFunctions
Section
  SetShellVarContext current
  StrCpy $INSTDIR "$EXEDIR\Studio fixture"
  StrCpy $NoShortcutMode 1
  StrCpy $UpdateMode 0
  StrCpy $PassiveMode 0
  IfFileExists "$EXEDIR\wizard" 0 preflight
    Call StudioDirectoryLeave
    SetErrorLevel 0
    Quit
  preflight:
  !insertmacro ZiCodeStudioPreflight
  ; Simulate a destination becoming unavailable after the folder check.
  IfFileExists "$EXEDIR\write" 0 verify_files
    IfFileExists "$EXEDIR\conflict" 0 write_uninstaller
      CreateDirectory "$INSTDIR\uninstall.exe"
    write_uninstaller:
    !insertmacro ZiCodeWriteUninstaller
    FileOpen $1 "$EXEDIR\registered" w
    FileClose $1
  verify_files:
  !insertmacro ZiCodeStudioVerifyInstall
  SetErrorLevel 0
SectionEnd
Section Uninstall
  SetErrorLevel 0
SectionEnd
'@

try {
  $source = $source.Replace('@KEY@', $key).Replace('@HOOKS@', $hooks).Replace('@PLUGIN@', $pluginDir)
  $path = Join-Path $test 'probe.nsi'
  [IO.File]::WriteAllText($path, $source, [Text.UTF8Encoding]::new($true))
  & $compiler /V1 $path
  if ($LASTEXITCODE -ne 0) { throw 'Failed to compile production NSIS checks' }
  $marker = Join-Path $test 'wizard'
  [IO.File]::WriteAllText($marker, 'directory page only')
  Test-InstallProbe 'wizard without destination' 0
  if (Test-Path -LiteralPath $folder) { throw 'Directory page created the destination before guarded preflight' }
  [IO.File]::Delete($marker)
  Test-InstallProbe 'preflight without destination' 45
  if (!(Test-Path -LiteralPath $folder -PathType Container) -or (Get-ChildItem -LiteralPath $folder -Force)) {
    throw 'Preflight did not prepare a clean writable directory'
  }
  if ($null -ne $hive.OpenSubKey($key)) { throw 'Unexpected existing fixture key' }
  $reg = $hive.CreateSubKey($key)
  $reg.SetValue('', $folder)
  $reg.SetValue('MainBinaryName', $binary)
  $reg.SetValue('InstallLocation', '"' + $folder + '"')
  $reg.SetValue('DisplayVersion', '1.2.3-dev.1')
  $reg.SetValue('UninstallString', '"' + (Join-Path $folder $uninstaller) + '"')
  $reg.SetValue('QuietUninstallString', $quiet)
  foreach ($file in $files) {
    $path = Join-Path $folder $file
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
    [IO.File]::WriteAllText($path, 'unchanged fixture')
  }
  Test-InstallProbe 'complete' 0
  foreach ($file in @($binary, $uninstaller)) {
    $path = Join-Path $folder $file
    $lock = [IO.File]::Open($path, 'Open', 'Read', 'None')
    try { Test-InstallProbe "locked $file" 44 } finally { $lock.Dispose() }
    [IO.File]::SetAttributes($path, [IO.FileAttributes]::ReadOnly)
    try { Test-InstallProbe "read-only $file" 44 } finally { [IO.File]::SetAttributes($path, [IO.FileAttributes]::Normal) }
    if ([IO.File]::ReadAllText($path) -cne 'unchanged fixture') { throw "Modified $file" }
  }
  $reg.DeleteValue('QuietUninstallString')
  Test-InstallProbe 'missing quiet uninstall' 45
  $reg.SetValue('QuietUninstallString', $quiet.Replace(' /S', ' /s'))
  Test-InstallProbe 'non-silent argument' 45
  $reg.SetValue('QuietUninstallString', $quiet.Replace('Studio fixture', 'different folder'))
  Test-InstallProbe 'wrong uninstall folder' 45
  $reg.SetValue('QuietUninstallString', $quiet)
  foreach ($file in $files) {
    $path = Join-Path $folder $file
    if ([IO.File]::ReadAllText($path) -cne 'unchanged fixture') { throw "Changed contents of $file" }
    [IO.File]::Delete($path)
    Test-InstallProbe "missing $file" 45
    [IO.File]::WriteAllText($path, '')
    Test-InstallProbe "empty $file" 45
    [IO.File]::WriteAllText($path, 'unchanged fixture')
  }
  Test-InstallProbe 'repaired' 0
  $path = Join-Path $folder $uninstaller
  [IO.File]::Delete($path)
  [IO.File]::WriteAllText("$test\write", 'test')
  [IO.File]::WriteAllText("$test\conflict", 'test')
  Test-InstallProbe 'late write failure' 45
  if (Test-Path -LiteralPath "$test\registered") { throw 'Continued to registration after failure' }
  [IO.Directory]::Delete($path)
  [IO.File]::Delete("$test\conflict")
  Test-InstallProbe 'write uninstaller' 0
  if (!(Test-Path -LiteralPath "$test\registered") -or !(Test-Path -LiteralPath $path -PathType Leaf)) {
    throw 'Successful write did not reach registration'
  }
  $cases | ConvertTo-Json -Compress
} finally {
  if ($null -ne $reg) { $reg.Dispose(); $hive.DeleteSubKey($key) }
  $root = (Resolve-Path -LiteralPath $base).Path
  $owned = (Resolve-Path -LiteralPath $test).Path
  if ($owned -ne (Join-Path $root "install-1760-$id")) { throw 'Unexpected fixture path' }
  Remove-Item -LiteralPath $owned -Recurse -Force
}
