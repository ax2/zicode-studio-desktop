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
$target = Join-Path $env:LOCALAPPDATA 'ZiCode Studio Dev'
$binary = Join-Path $target 'zicode-studio-dev.exe'
$profile = Join-Path $env:LOCALAPPDATA 'zicode-studio-dev\profile'
foreach ($entry in @($target, $key, $stable, $profile)) {
    if (Test-Path -LiteralPath $entry) { throw "Expected clean Windows runner at $entry" }
}

function Invoke-StudioSetup([string]$File, [string]$Options, [int]$Expected) {
    $program = Start-Process -FilePath $File -ArgumentList $Options -WindowStyle Hidden -PassThru -Wait
    if ($program.ExitCode -ne $Expected) { throw "$File exited with $($program.ExitCode), expected $Expected" }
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

Invoke-StudioSetup $setup '/S /NS' 0
$reg = Get-ItemProperty -LiteralPath $key
if ($reg.DisplayVersion -cne $doc.version -or $reg.InstallLocation.Trim('"') -ne $target -or
    (Test-Path -LiteralPath $stable) -or (Test-Path -LiteralPath "$target/zicode-studio-desktop.exe")) {
    throw 'Incorrect channel registration or installation directory'
}
$version = [Diagnostics.FileVersionInfo]::GetVersionInfo($binary).ProductVersion
if ($version -cne $doc.version -and $version -cne "$($doc.version).0") { throw "Unexpected application version $version" }
if ((Get-Content -Raw -LiteralPath "$target/public/index.html") -cnotmatch 'name="studio-release-channel" content="development"') {
    throw 'Missing development channel in installed UI'
}
node scripts/verify-studio-models.mjs $target "$target/extensions"
if ($LASTEXITCODE -ne 0) { throw 'Installed model and chat smoke check failed' }

$env:ZICODE_STUDIO_STARTUP_TIMING = '1'
$instance = Start-Process -FilePath $binary -ArgumentList '--tools-only' -WindowStyle Hidden -PassThru
try {
    $ready = $false
    for ($i = 0; $i -lt 90; $i++) {
        Start-Sleep -Seconds 1
        if ($instance.HasExited) { throw "Desktop stopped before readiness, code $($instance.ExitCode)" }
        if (!(Test-Path -LiteralPath "$profile/data/logs")) { continue }
        $logs = Get-ChildItem -LiteralPath "$profile/data/logs" -File -Filter '*.log'
        $lines = ($logs | ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw }) -join "`n"
        if ($lines -match 'phase=startup_failed') { throw 'Native startup failed' }
        if ($lines -match 'phase=event_loop_ready' -and $lines -match 'phase=workspace_windows_created') {
            $ready = $true
            break
        }
    }
    if (!$ready -or !(Test-Path -LiteralPath "$profile/profile.json") -or
        !(Test-Path -LiteralPath "$profile/system/metadata/picot.sqlite3")) {
        throw 'No ready desktop window and isolated profile'
    }
    Write-Output "Verified startup of ZiCode Studio Dev $version in the development profile"
} catch {
    if (Test-Path -LiteralPath "$profile/data/logs") {
        Get-ChildItem -File -LiteralPath "$profile/data/logs" -Filter '*.log' |
            ForEach-Object { Get-Content -LiteralPath $_.FullName -Tail 30 }
    }
    throw
} finally {
    # Stop only the process this disposable test started, never a process by name.
    if (!$instance.HasExited) {
        $instance.Kill()
        $instance.WaitForExit()
    }
}
Invoke-StudioSetup "$target/uninstall.exe" '/S' 0
if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $stable) -or
    !(Test-Path -LiteralPath "$profile/system/metadata/picot.sqlite3")) {
    throw 'Uninstall did not preserve the profile or remove the correct program'
}
if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $hash) { throw 'Tested bytes changed' }
"installer_sha=$hash" >> $env:GITHUB_OUTPUT
Write-Output "Verified channel conflict protection, install, model service, chat, startup and uninstall. SHA256 $hash"
