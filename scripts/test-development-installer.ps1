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
    $doc.installer -cne "ZiCode.Studio.Desktop_$($doc.version)_x64-setup.exe") {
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
$key = Join-Path $uninstallKey 'ZiCode Studio Desktop'
$legacy = Join-Path $uninstallKey 'ZiCode Studio Dev'
$default = Join-Path $env:LOCALAPPDATA 'ZiCode Studio Desktop'
$target = Join-Path $env:RUNNER_TEMP 'apps\ZiCode Studio Desktop'
$binary = Join-Path $target 'zicode-studio-desktop.exe'
$devHome = Join-Path $env:LOCALAPPDATA 'zicode-studio-dev'
$dailySelector = Join-Path $env:LOCALAPPDATA 'zicode\desktop-profile.json'
$personal = Join-Path $env:RUNNER_TEMP 'synthetic daily profile'
$isolated = Join-Path $env:RUNNER_TEMP 'explicit test profile'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'ZiCode Studio Desktop.lnk'
if ($env:ZICODE_STUDIO_DEV_HOME) { throw 'Unexpected Dev data override' }
foreach ($entry in @($default, $target, $key, $legacy, $devHome, $dailySelector, $personal, $isolated, $menu)) {
    if (Test-Path -LiteralPath $entry) { throw "Expected clean Windows runner at $entry" }
}

function Invoke-StudioSetup([string]$File, [string]$Options, [int]$Expected) {
    $program = Start-Process -FilePath $File -ArgumentList $Options -WindowStyle Hidden -PassThru -Wait
    if ($program.ExitCode -ne $Expected) { throw "$File $Options exited with $($program.ExitCode), expected $Expected" }
}

function Assert-DevInstallation([string]$Directory) {
    $reg = Get-ItemProperty -LiteralPath $key
    $program = Join-Path $Directory 'zicode-studio-desktop.exe'
    $uninstaller = Join-Path $Directory 'uninstall.exe'
    if ($reg.DisplayVersion -cne $doc.version -or $reg.InstallLocation.Trim('"') -ne $Directory -or
        $reg.MainBinaryName -cne 'zicode-studio-desktop.exe' -or $reg.UninstallString.Trim('"') -ne $uninstaller -or
        $reg.QuietUninstallString -cne ('"' + $uninstaller + '" /S') -or
        !(Test-Path -LiteralPath $uninstaller) -or (Test-Path -LiteralPath $legacy) -or
        (Test-Path -LiteralPath "$Directory/zicode-studio-dev.exe")) {
        throw 'Incorrect channel registration or installation directory'
    }
    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($program).ProductVersion
    if ($version -cne $doc.version -and $version -cne "$($doc.version).0") { throw "Unexpected application version $version" }
    if ((Get-Content -Raw -LiteralPath "$Directory/public/index.html") -cnotmatch 'name="studio-release-channel" content="development"') {
        throw 'Missing development channel in installed UI'
    }
    foreach ($asset in @('plugins/blog-app.css', 'react/blog.js', 'react/mail.js', 'react/notes.js', 'react/tool-center.js', 'react/visual-assets.js', 'browser/browser-app.js')) {
        $expected = (Get-FileHash -LiteralPath "public/native/$asset" -Algorithm SHA256).Hash
        if ((Get-FileHash -LiteralPath "$Directory/public/native/$asset" -Algorithm SHA256).Hash -cne $expected) {
            throw "Installed application differs from the verified build: $asset"
        }
    }
    foreach ($file in @('blog', 'mail', 'notes', 'browser', 'visual-assets', 'tools')) {
        $lock = Get-Content -Raw -LiteralPath "studio-$file.lock.json" -ErrorAction Stop | ConvertFrom-Json
        if ($lock.revision -cne ($doc.sources | Where-Object id -eq "com.zicode.$file").revision) { throw "Wrong application revision for $file" }
    }
    $shell = New-Object -ComObject WScript.Shell
    if (!(Test-Path -LiteralPath $menu) -or $shell.CreateShortcut($menu).TargetPath -ne $program) {
        throw 'Missing or incorrect Start menu shortcut'
    }
    Write-Output "Verified ZiCode Studio Desktop $version installed in $Directory"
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

# Reject the obsolete side-by-side Dev folder. Current channels use the same executable.
$conflict = New-Item -ItemType Directory -Path "$env:RUNNER_TEMP/legacy Dev fixture"
$sentinel = Join-Path $conflict.FullName 'zicode-studio-dev.exe'
[IO.File]::WriteAllText($sentinel, 'legacy Dev fixture')
Invoke-StudioSetup $setup "/S /NS /D=$($conflict.FullName)" 43
if ([IO.File]::ReadAllText($sentinel) -cne 'legacy Dev fixture' -or
    (Get-ChildItem -Force -LiteralPath $conflict.FullName | Measure-Object).Count -ne 1) {
    throw 'Other channel directory changed'
}

# The directory cannot be created, or an existing executable is locked.
$blocked = Join-Path $env:RUNNER_TEMP 'not a folder'
[IO.File]::WriteAllText($blocked, 'blocked')
Invoke-StudioSetup $setup "/S /NS /D=$blocked\Dev" 44
$locked = New-Item -ItemType Directory -Path "$env:RUNNER_TEMP/locked destination"
$old = Join-Path $locked.FullName 'zicode-studio-desktop.exe'
[IO.File]::WriteAllText($old, 'previous version')
$oldUninstaller = Join-Path $locked.FullName 'uninstall.exe'
[IO.File]::WriteAllText($oldUninstaller, 'previous uninstaller')
foreach ($file in @($old, $oldUninstaller)) {
    $handle = [IO.File]::Open($file, 'Open', 'Read', 'None')
    try { Invoke-StudioSetup $setup "/S /NS /D=$($locked.FullName)" 44 } finally { $handle.Dispose() }
    if ([IO.File]::ReadAllText($old) -cne 'previous version' -or
        [IO.File]::ReadAllText($oldUninstaller) -cne 'previous uninstaller' -or
        (Get-ChildItem -Force -LiteralPath $locked.FullName | Measure-Object).Count -ne 2 -or
        [IO.File]::ReadAllText($blocked) -cne 'blocked' -or
        (Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $menu)) {
        throw 'Rejected installation changed files or registration'
    }
}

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
# Explicit test isolation still takes precedence. A normal launch must follow
# exactly the same saved profile selector as the installed stable build.
Assert-DevStartup $isolated ('--tools-only --isolated-profile "' + $isolated + '"')
if (Test-Path -LiteralPath "$personal/profile.lock") { throw 'Explicit isolation ignored' }
Assert-DevStartup $personal
[IO.File]::WriteAllText("$personal/keep.txt", 'preserve')
Invoke-StudioSetup $setup '/S /NS /UPDATE' 0
Assert-DevInstallation $target
Assert-DevStartup $personal
if ((Test-Path -LiteralPath $devHome) -or [IO.File]::ReadAllText($dailySelector) -cne $selector) {
    throw 'Installation created a separate Dev profile or changed Desktop configuration'
}

Invoke-StudioSetup "$target/uninstall.exe" '/S' 0
if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $legacy) -or
    (Test-Path -LiteralPath $menu) -or [IO.File]::ReadAllText("$personal/keep.txt") -cne 'preserve' -or
    !(Test-Path -LiteralPath "$personal/system/metadata/picot.sqlite3") -or
    [IO.File]::ReadAllText($dailySelector) -cne $selector) {
    throw 'Uninstall did not preserve the profile or remove the correct program'
}
if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $hash) { throw 'Tested bytes changed' }
"installer_sha=$hash" >> $env:GITHUB_OUTPUT
Write-Output "Verified blocked paths, first install, update, models and chat, explicit isolation, shared Desktop profile and uninstall. SHA256 $hash"
