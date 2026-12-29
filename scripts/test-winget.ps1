# Only enable local manifests and install/uninstall on a clean GitHub-hosted VM.
param(
    [Parameter(Mandatory)][ValidateSet('validate','install','remove','upgrade','verify')][string]$Phase,
    [string]$Previous = $env:PREVIOUS_VERSION,
    [string]$Current = $env:CURRENT_VERSION
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:STUDIO_RUNNER -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop') { throw 'Requires a disposable Studio runner' }
if ([version]$Previous -ge [version]$Current) { throw 'Upgrade must increase the version' }
$name = 'ZiCode Studio Desktop'
$key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$name"
$dir = Join-Path $env:LOCALAPPDATA $name
$exe = Join-Path $dir 'zicode-studio-desktop.exe'
$profileRoot = Join-Path $env:RUNNER_TEMP 'winget acceptance profile'
if ($Phase -eq 'validate' -and ((Test-Path $key) -or (Test-Path $dir) -or (Test-Path $profileRoot))) { throw 'Expected a clean machine' }
if ($Phase -eq 'validate' -and (!(Get-Command winget.exe -ErrorAction SilentlyContinue) -or [version]((winget.exe --version).TrimStart('v')) -lt [version]'1.28.0')) {
    # Older hosted images cannot validate schema 1.28. Upgrade the runner only.
    $source = 'https://github.com/microsoft/winget-cli/releases/download/v1.30.320'
    $bundle = 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe.msixbundle'
    $deps = 'DesktopAppInstaller_Dependencies.zip'
    $pins = @{
        $bundle = 'b2e5161a4e767b18965712a709ddb1b9c01e277a315deb0e125637fa2e627a3c'
        $deps = '30201a7a84d2204ec2f22729794f86f726cde5c6f33437d1e54a2bc113b500a0'
    }
    foreach ($file in $pins.Keys) {
        $path = Join-Path $env:RUNNER_TEMP $file
        Invoke-WebRequest "$source/$file" -OutFile $path -MaximumRetryCount 2
        if ((Get-FileHash $path).Hash -ne $pins[$file]) { throw "Digest mismatch for $file" }
    }
    Expand-Archive "$env:RUNNER_TEMP/$deps" "$env:RUNNER_TEMP/wg-deps"
    $x64 = @(Get-ChildItem "$env:RUNNER_TEMP/wg-deps/x64" -File -Include *.appx,*.msix -Recurse | ForEach-Object FullName)
    Add-AppxPackage -Path "$env:RUNNER_TEMP/$bundle" -DependencyPath $x64
}

function Invoke-StudioWinGet {
    if ($Phase -eq 'validate') {
        & winget.exe @args
        if ($LASTEXITCODE -ne 0) { throw "winget $args failed ($LASTEXITCODE)" }
        return
    }
    $command = Start-Process -FilePath winget.exe -ArgumentList $args -NoNewWindow -PassThru
    if (!$command.WaitForExit(90000)) {
        throw "Timeout running winget $args"
    }
    if ($command.ExitCode -ne 0) { throw "winget $args failed ($($command.ExitCode))" }
}
# Before Microsoft publishes the version there is no catalog entry to install.
# Fetch through WinGet and execute the exact NSIS switches from the validated YAML.
function Install-ManifestPackage([string]$Manifest, [switch]$Upgrade) {
    if ($env:USE_CATALOG -eq 'true' -and $Manifest -eq $new) {
        $verb = if ($Upgrade) { 'upgrade' } else { 'install' }
        Invoke-StudioWinGet $verb --id ZiCode.Studio --exact --source winget --version $Current --silent --disable-interactivity --accept-source-agreements
        return
    }
    $yaml = Get-Content -LiteralPath "$Manifest/ZiCode.Studio.installer.yaml" -Raw
    $hash = [regex]::Match($yaml,'(?m)^  InstallerSha256: ([A-F0-9]{64})\r?$').Groups[1].Value
    $silent = [regex]::Match($yaml,'(?m)^  Silent: (/S)\r?$').Groups[1].Value
    $update = [regex]::Match($yaml,'(?m)^  Upgrade: (/UPDATE)\r?$').Groups[1].Value
    if (!$hash -or !$silent -or !$update) { throw 'Unrecognized Studio manifest' }
    $dest = Join-Path $env:RUNNER_TEMP "downloads/$hash"
    if (!(Test-Path $dest)) {
        $null = New-Item -ItemType Directory -Path $dest -Force
        Invoke-StudioWinGet download --manifest $Manifest --download-directory $dest --disable-interactivity --accept-source-agreements
    }
    $files = @(Get-ChildItem -LiteralPath $dest -Recurse -File -Filter '*.exe')
    if ($files.Count -ne 1 -or (Get-FileHash $files[0].FullName).Hash -cne $hash) { throw 'Wrong WinGet payload' }
    $options = if ($Upgrade) { "$silent $update" } else { $silent }
    Write-Host "Testing WinGet package $hash with NSIS $options"
    $setup = Start-Process -FilePath $files[0].FullName -ArgumentList $options -NoNewWindow -PassThru
    if (!$setup.WaitForExit(150000)) { throw 'NSIS installation timed out' }
    if ($setup.ExitCode -ne 0) { throw "Setup failed ($($setup.ExitCode))" }
}
function Assert-StudioVersion([string]$Version) {
    $arp = Get-ItemProperty -LiteralPath $key
    Write-Host "ARP: $($arp.DisplayName) / $($arp.Publisher) / $($arp.DisplayVersion)"
    if ($arp.DisplayName -cne $name -or $arp.DisplayVersion -cne $Version -or
        $arp.InstallLocation.Trim('"') -ne $dir -or !(Test-Path $exe)) { throw 'Unexpected installation' }
    $actual = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion
    if ($actual -notin @($Version, "$Version.0")) { throw "Wrong executable version $actual" }
    $manifest = Join-Path $env:RUNNER_TEMP "manifests/$Version/ZiCode.Studio.locale.en-US.yaml"
    if ("Publisher: $($arp.Publisher)" -cnotin (Get-Content -LiteralPath $manifest)) { throw 'Publisher mismatch' }
}
function Remove-TestInstall([string]$Manifest) {
    if ($env:USE_CATALOG -eq 'true') {
        Invoke-StudioWinGet uninstall --id ZiCode.Studio --exact --source winget --silent --disable-interactivity --accept-source-agreements
    } else {
        Invoke-StudioWinGet uninstall --manifest $Manifest --silent --disable-interactivity --accept-source-agreements
    }
    # Older releases register only UninstallString. NSIS then opens a separate
    # confirmation after WinGet reports success. Only confirm this VM's own app.
    Add-Type -AssemblyName UIAutomationTypes,UIAutomationClient
    # NSIS exposes the button's HWND, but not the UI Automation Invoke pattern.
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class StudioUninstallDialog {
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
}
'@
    $tree = [Windows.Automation.TreeScope]
    $all = [Windows.Automation.Condition]::TrueCondition
    $root = [Windows.Automation.AutomationElement]::RootElement
    for ($i = 0; $i -lt 60; $i++) {
        if (!(Test-Path $key) -and !(Test-Path $exe)) { return }
        Start-Sleep 1
        foreach ($window in $root.FindAll($tree::Children, $all)) {
            if ($window.Current.Name -notlike "$name*Uninstall*") { continue }
            $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($window.Current.ProcessId)"
            if (!$owner -or $owner.Name -ne 'Un.exe' -or
                !$owner.CommandLine.TrimEnd('\').EndsWith("_?=$dir", [StringComparison]::OrdinalIgnoreCase)) { continue }
            foreach ($element in $window.FindAll($tree::Descendants, $all)) {
                if ($element.Current.NativeWindowHandle -and $element.Current.AutomationId -eq '1' -and
                    $element.Current.Name.Replace('&','') -eq 'Uninstall' -and $element.Current.IsEnabled) {
                    Write-Host 'Confirming the legacy NSIS uninstall, keeping the default data retention choice'
                    $button = [IntPtr]$element.Current.NativeWindowHandle
                    if (![StudioUninstallDialog]::PostMessage($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) {
                        throw 'Could not confirm the NSIS uninstall'
                    }
                    break
                }
            }
        }
    }
    Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*_?=$dir*" } | Select-Object Name,CommandLine | Format-List | Out-Host
    $root.FindAll($tree::Children,$all) | ForEach-Object { if ($_.Current.Name -like "*$name*") { Write-Host $_.Current.Name } }
    throw 'Incomplete uninstall'
}
function Test-StudioWindow {
    $before = (Get-Content "$profileRoot/data/logs/*.log" -ErrorAction SilentlyContinue) -join "`n"
    $ready = [regex]::Matches($before, 'phase=event_loop_ready').Count
    $windows = [regex]::Matches($before, 'phase=workspace_windows_created').Count
    $env:ZICODE_STUDIO_STARTUP_TIMING = '1'
    $app = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru -ArgumentList ('--tools-only --isolated-profile "' + $profileRoot + '"')
    try {
        for ($i = 0; $i -lt 90; $i++) {
            Start-Sleep 1
            if ($app.HasExited) { throw "Startup failed: $($app.ExitCode)" }
            $log = (Get-Content "$profileRoot/data/logs/*.log" -ErrorAction SilentlyContinue) -join "`n"
            if ($log -match 'phase=startup_failed') { throw 'Native startup failed' }
            if ([regex]::Matches($log, 'phase=event_loop_ready').Count -gt $ready -and
                [regex]::Matches($log, 'phase=workspace_windows_created').Count -gt $windows -and
                (Test-Path "$profileRoot/system/metadata/picot.sqlite3")) {
                Write-Host 'Desktop window and profile database ready'
                return
            }
        }
        throw 'Window not ready'
    } finally {
        if (!$app.HasExited) { $app.Kill(); $app.WaitForExit() }
    }
}

$old = Join-Path $env:RUNNER_TEMP "manifests/$Previous"
$new = Join-Path $env:RUNNER_TEMP "manifests/$Current"
if ($Phase -eq 'validate') {
    Invoke-StudioWinGet --version
    Invoke-StudioWinGet settings --enable LocalManifestFiles
    foreach ($path in @($old,$new)) { Invoke-StudioWinGet validate --manifest $path }
    return
}
if ($Phase -eq 'install') {
    Install-ManifestPackage $new
    Assert-StudioVersion $Current
    return
}
if ($Phase -eq 'remove') {
    Assert-StudioVersion $Current
    Remove-TestInstall $new
    return
}
if ($Phase -eq 'upgrade') {
    Install-ManifestPackage $old
    Assert-StudioVersion $Previous
    # Let the previous installed build initialize a real, empty isolated profile.
    Test-StudioWindow
    Set-Content -LiteralPath "$profileRoot/keep.txt" -Value 'preserve' -NoNewline
    Install-ManifestPackage $new -Upgrade
    Assert-StudioVersion $Current
    return
}
Assert-StudioVersion $Current
Test-StudioWindow
Remove-TestInstall $new
if ((Get-Content -LiteralPath "$profileRoot/keep.txt" -Raw) -cne 'preserve' -or
    !(Test-Path "$profileRoot/system/metadata/picot.sqlite3")) { throw 'Lost application data' }
Write-Host "Verified WinGet $Previous -> $Current, startup, removal and data retention"
