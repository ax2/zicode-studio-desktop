# Exercise only the installer produced by this job on a clean hosted runner.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:STUDIO_RUNNER -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'ax2/zicode-studio-desktop' -or $env:GITHUB_REF -ne 'refs/heads/stable') {
    throw 'Use the dedicated development workflow on a hosted Windows runner'
}
$manifest = Join-Path $env:RUNNER_TEMP 'studio-development.json'
$doc = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
if ($doc.channel -cne 'development' -or $doc.desktop.revision -cne $env:GITHUB_SHA -or
    $doc.version -cnotmatch '^\d+\.\d+\.\d+-dev\.[1-9]\d*$' -or
    $doc.installer -cne "ZiCode.Studio.Dev_$($doc.version)_x64-setup.exe") {
    throw 'Unexpected installer identity'
}
$files = @(Get-ChildItem -File -LiteralPath "$env:CARGO_TARGET_DIR/release/bundle/nsis" -Filter '*-setup.exe')
if ($files.Count -ne 1) { throw 'Expected one Windows installer' }
$out = New-Item -ItemType Directory -Path "$env:RUNNER_TEMP/studio-dev-assets"
$setup = Join-Path $out.FullName $doc.installer
Copy-Item -LiteralPath $files[0].FullName -Destination $setup
Copy-Item -LiteralPath $manifest -Destination $out.FullName
$hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$key = Join-Path $uninstallKey 'ZiCode Studio Dev'
$stable = Join-Path $uninstallKey 'ZiCode Studio Desktop'
$default = Join-Path $env:LOCALAPPDATA 'ZiCode Studio Dev'
$target = Join-Path $env:RUNNER_TEMP 'apps\ZiCode Studio Dev'
$binary = Join-Path $target 'zicode-studio-dev.exe'
$devHome = Join-Path $env:LOCALAPPDATA 'zicode-studio-dev'
$devProfile = Join-Path $devHome 'profile'
$choice = Join-Path $devHome 'data-source'
$dailySelector = Join-Path $env:LOCALAPPDATA 'zicode\desktop-profile.json'
$personal = Join-Path $env:RUNNER_TEMP 'synthetic daily profile'
$isolated = Join-Path $env:RUNNER_TEMP 'explicit test profile'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'ZiCode Studio Dev.lnk'
if ($env:ZICODE_STUDIO_DEV_HOME) { throw 'Unexpected Dev data override' }
foreach ($entry in @($default, $target, $key, $stable, $devHome, $dailySelector, $personal, $isolated, $menu)) {
    if (Test-Path -LiteralPath $entry) { throw "Expected clean Windows runner at $entry" }
}

function Invoke-StudioSetup([string]$File, [string]$Options, [int]$Expected) {
    $program = Start-Process -FilePath $File -ArgumentList $Options -WindowStyle Hidden -PassThru -Wait
    if ($program.ExitCode -ne $Expected) { throw "$File $Options exited with $($program.ExitCode), expected $Expected" }
}

function Assert-DevInstallation([string]$Directory) {
    $reg = Get-ItemProperty -LiteralPath $key
    $program = Join-Path $Directory 'zicode-studio-dev.exe'
    $uninstaller = Join-Path $Directory 'uninstall.exe'
    if ($reg.DisplayVersion -cne $doc.version -or $reg.InstallLocation.Trim('"') -ne $Directory -or
        $reg.MainBinaryName -cne 'zicode-studio-dev.exe' -or $reg.UninstallString.Trim('"') -ne $uninstaller -or
        !(Test-Path -LiteralPath $uninstaller) -or (Test-Path -LiteralPath $stable) -or
        (Test-Path -LiteralPath "$Directory/zicode-studio-desktop.exe")) {
        throw 'Incorrect channel registration or installation directory'
    }
    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($program).ProductVersion
    if ($version -cne $doc.version -and $version -cne "$($doc.version).0") { throw "Unexpected application version $version" }
    if ((Get-Content -Raw -LiteralPath "$Directory/public/index.html") -cnotmatch 'name="studio-release-channel" content="development"') {
        throw 'Missing development channel in installed UI'
    }
    $shell = New-Object -ComObject WScript.Shell
    if (!(Test-Path -LiteralPath $menu) -or $shell.CreateShortcut($menu).TargetPath -ne $program) {
        throw 'Missing or incorrect Start menu shortcut'
    }
    Write-Output "Verified ZiCode Studio Dev $version installed in $Directory"
}

function Get-StartupLog([string]$ProfileDir) {
    if (!(Test-Path -LiteralPath "$ProfileDir/data/logs")) { return '' }
    $logs = Get-ChildItem -LiteralPath "$ProfileDir/data/logs" -File -Filter '*.log'
    return ($logs | ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw }) -join "`n"
}

function Assert-DevStartup([string]$ProfileDir, [string]$Options = '--tools-only') {
    $before = Get-StartupLog $ProfileDir
    $instance = Start-Process -FilePath $binary -ArgumentList $Options -WindowStyle Hidden -PassThru
    try {
        $ready = $false
        for ($i = 0; $i -lt 90; $i++) {
            Start-Sleep -Seconds 1
            if ($instance.HasExited) { throw "Desktop stopped before readiness, code $($instance.ExitCode)" }
            $lines = Get-StartupLog $ProfileDir
            if ($lines -match 'phase=startup_failed') { throw 'Native startup failed' }
            $ready = $true
            foreach ($phase in @('phase=event_loop_ready', 'phase=workspace_windows_created')) {
                if ([regex]::Matches($lines, $phase).Count -le [regex]::Matches($before, $phase).Count) {
                    $ready = $false
                }
            }
            if ($ready) { break }
        }
        if (!$ready -or !(Test-Path -LiteralPath "$ProfileDir/profile.json") -or
            !(Test-Path -LiteralPath "$ProfileDir/system/metadata/picot.sqlite3")) {
            throw "No ready desktop window and database at $ProfileDir"
        }
        Write-Output "Verified Dev startup with $ProfileDir"
    } catch {
        (Get-StartupLog $ProfileDir) -split "`n" | Select-Object -Last 30
        throw
    } finally {
        # Stop only the process this disposable test started, never a process by name.
        if (!$instance.HasExited) {
            $instance.Kill()
            $instance.WaitForExit()
        }
    }
}

# Do not install over a different channel, even if the user selects it manually.
$conflict = New-Item -ItemType Directory -Path "$env:RUNNER_TEMP/Studio stable fixture"
$sentinel = Join-Path $conflict.FullName 'zicode-studio-desktop.exe'
[IO.File]::WriteAllText($sentinel, 'stable fixture')
Invoke-StudioSetup $setup "/S /NS /D=$($conflict.FullName)" 43
if ([IO.File]::ReadAllText($sentinel) -cne 'stable fixture' -or
    (Get-ChildItem -Force -LiteralPath $conflict.FullName | Measure-Object).Count -ne 1) {
    throw 'Other channel directory changed'
}

# The directory cannot be created, or only the executable is locked.
$blocked = Join-Path $env:RUNNER_TEMP 'not a folder'
[IO.File]::WriteAllText($blocked, 'blocked')
Invoke-StudioSetup $setup "/S /NS /D=$blocked\Dev" 44
$locked = New-Item -ItemType Directory -Path "$env:RUNNER_TEMP/locked destination"
$old = Join-Path $locked.FullName 'zicode-studio-dev.exe'
[IO.File]::WriteAllText($old, 'previous version')
$handle = [IO.File]::Open($old, 'Open', 'Read', 'None')
try { Invoke-StudioSetup $setup "/S /NS /D=$($locked.FullName)" 44 } finally { $handle.Dispose() }
if ([IO.File]::ReadAllText($old) -cne 'previous version' -or [IO.File]::ReadAllText($blocked) -cne 'blocked' -or
    (Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $menu)) { throw 'Rejected installation changed files or registration' }

Invoke-StudioSetup $setup '/S' 0
Assert-DevInstallation $default
Invoke-StudioSetup "$default/uninstall.exe" '/S' 0
if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $menu)) { throw 'Default installation not removed' }

Invoke-StudioSetup $setup "/S /D=$target" 0
Assert-DevInstallation $target
node scripts/verify-studio-models.mjs $target "$target/extensions"
if ($LASTEXITCODE -ne 0) { throw 'Installed model and chat smoke check failed' }

# Only ever simulate daily data on this clean, disposable hosted runner.
$env:ZICODE_STUDIO_STARTUP_TIMING = '1'
$null = New-Item -ItemType Directory -Path $personal
[IO.File]::WriteAllText("$personal/profile.json", '{"schemaVersion":1,"kind":"zicode-isolated-desktop"}' + [char]10)
$null = [IO.Directory]::CreateDirectory((Split-Path -Parent $dailySelector))
$selector = @{ schemaVersion = 1; profileRoot = $personal } | ConvertTo-Json -Compress
if (Test-Path -LiteralPath $dailySelector) { throw 'Refusing to replace an existing daily profile' }
[IO.File]::WriteAllText($dailySelector, $selector)
Assert-DevStartup $devProfile
if ((Test-Path -LiteralPath $choice) -or (Test-Path -LiteralPath "$personal/profile.lock")) { throw 'Dev shared without consent' }
[IO.File]::WriteAllText("$devProfile/dev-only.txt", 'preserve')
[IO.File]::WriteAllText($choice, 'daily')
Invoke-StudioSetup $setup '/S /NS /UPDATE' 0
Assert-DevInstallation $target
if ([IO.File]::ReadAllText($choice) -cne 'daily') { throw 'Update changed selection' }
Assert-DevStartup $isolated ('--tools-only --isolated-profile "' + $isolated + '"')
if (Test-Path -LiteralPath "$personal/profile.lock") { throw 'Explicit isolation ignored' }
Assert-DevStartup $personal
[IO.File]::WriteAllText($choice, 'separate')
Assert-DevStartup $devProfile
if ([IO.File]::ReadAllText($dailySelector) -cne $selector -or (Test-Path -LiteralPath "$personal/dev-only.txt")) {
    throw 'Daily selector was overwritten or data was copied'
}

Invoke-StudioSetup "$target/uninstall.exe" '/S' 0
if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $stable) -or
    (Test-Path -LiteralPath $menu) -or [IO.File]::ReadAllText("$devProfile/dev-only.txt") -cne 'preserve' -or
    !(Test-Path -LiteralPath "$devProfile/system/metadata/picot.sqlite3") -or
    !(Test-Path -LiteralPath "$personal/system/metadata/picot.sqlite3") -or
    [IO.File]::ReadAllText($dailySelector) -cne $selector -or [IO.File]::ReadAllText($choice) -cne 'separate') {
    throw 'Uninstall did not preserve the profiles or remove the correct program'
}
if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $hash) { throw 'Tested bytes changed' }
"installer_sha=$hash" >> $env:GITHUB_OUTPUT
Write-Output "Verified blocked paths, first install, update, models and chat, separate, explicit and shared profiles, switch back and uninstall. SHA256 $hash"
