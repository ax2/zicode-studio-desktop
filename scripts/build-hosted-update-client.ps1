#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Payload,[Parameter(Mandatory)][string]$Target,
  [Parameter(Mandatory)][string]$Receipt,[ValidateSet('0.8.17','0.8.18')][string]$TestVersion='0.8.17')
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN -or
    $env:ZICODE_WINDOWS_UPDATE_PUBLISHER_SHA256 -or $env:PI_STUDIO_SKIP_BIN_CHECK) {
  throw 'The EXE-only test build requires a disposable Windows runner and the candidate build trust settings'
}

$sourceRoot=(Resolve-Path -LiteralPath $Source).ProviderPath
$payloadDirectory=Get-Item -LiteralPath $Payload
$payloadRoot=$payloadDirectory.FullName
$fixtureTemp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')
$workspace=[IO.Path]::GetFullPath($env:GITHUB_WORKSPACE).TrimEnd('\')+'\'
$targetRoot=[IO.Path]::GetFullPath($Target)
if (!$sourceRoot.StartsWith($workspace,[StringComparison]::OrdinalIgnoreCase) -and $sourceRoot -ine $workspace.TrimEnd('\')) { throw 'Expected the frozen checkout inside the GitHub job' }
if (!$payloadDirectory.PSIsContainer -or $payloadDirectory.Name -cne 'payload' -or $payloadDirectory.Parent.Name -cnotlike 'studio-notes-restart-*' -or
    $payloadDirectory.Parent.Parent.FullName.TrimEnd('\','/') -ine $fixtureTemp -or
    ($payloadDirectory.Parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $targetRoot -ine (Join-Path $workspace 'target')) {
  throw 'Expected the owned hosted extraction and workspace-local Cargo cache'
}
$commit='25bbc4b10d62f22c3f2eeacf6d5768860cdbc6aa'
if ((git -C $sourceRoot rev-parse HEAD) -cne $commit -or (git -C $sourceRoot status --porcelain --untracked-files=no)) { throw 'The hosted checkout is not the clean exact candidate source' }

function File-Sha([string]$path) {
  $file=Get-Item -LiteralPath $path
  if ($file.PSIsContainer -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Expected a regular candidate/build file' }
  (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
}
if ((File-Sha (Join-Path $payloadRoot 'zicode-studio-desktop.exe')) -cne '6090c876ce88ef77e675e4a0d2b46c08d053903252c22edfcf0624b8cb1e3ad5' -or
    (Get-Item -LiteralPath $payloadRoot).Attributes -band [IO.FileAttributes]::ReparsePoint -or
    (Get-ChildItem -LiteralPath $payloadRoot -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1)) {
  throw 'The preflight payload does not match the extracted candidate'
}

function Copy-CandidateDirectory([string]$From,[string]$To) {
  $fromPath=Join-Path $payloadRoot $From
  $toPath=Join-Path $sourceRoot $To
  if (!(Test-Path -LiteralPath $fromPath -PathType Container)) { throw "Frozen payload is missing $From" }
  [void][IO.Directory]::CreateDirectory($toPath)
  foreach ($entry in Get-ChildItem -LiteralPath $fromPath -Force) {
    Copy-Item -LiteralPath $entry.FullName -Destination $toPath -Recurse -Force
  }
}
Copy-CandidateDirectory 'public' 'public'
Copy-CandidateDirectory 'extensions' 'extensions/dist'
foreach($resource in 'bun','pi','portable-git','webview2') { Copy-CandidateDirectory $resource "src-tauri/resources/$resource" }
$shell=[IO.Directory]::CreateDirectory((Join-Path $sourceRoot 'src-tauri/resources/shell')).FullName
Copy-Item -LiteralPath (Join-Path $payloadRoot 'zicode_studio_shell.dll') -Destination $shell
$sameAssetPaths=[ordered]@{
  'public/index.html'='public/index.html';'public/native/react/settings.js'='public/native/react/settings.js';
  'public/native/react/notes.js'='public/native/react/notes.js';'extensions/picot-bridge.mjs'='extensions/dist/picot-bridge.mjs';
  'pi/pi.exe'='src-tauri/resources/pi/pi.exe';'bun/bun.exe'='src-tauri/resources/bun/bun.exe';
  'zicode_studio_shell.dll'='src-tauri/resources/shell/zicode_studio_shell.dll'
}
$digests=[ordered]@{}
foreach ($item in $sameAssetPaths.GetEnumerator()) {
  $hash=File-Sha (Join-Path $payloadRoot $item.Key)
  if ($hash -cne (File-Sha (Join-Path $sourceRoot $item.Value))) { throw "Candidate resource changed during staging: $($item.Key)" }
  $digests[$item.Key]=$hash
}
if (git -C $sourceRoot status --porcelain --untracked-files=no) { throw 'Candidate resource staging changed tracked source bytes' }

$oldConfig=$env:TAURI_CONFIG
$oldTarget=$env:CARGO_TARGET_DIR
Push-Location -LiteralPath $sourceRoot
try {
  $overlay=Get-Content -LiteralPath 'src-tauri/tauri.shell.windows.conf.json' -Raw | ConvertFrom-Json -AsHashtable
  $overlay.bundle.useLocalToolsDir=$true
  $overlay.version=$TestVersion
  $env:TAURI_CONFIG=$overlay | ConvertTo-Json -Depth 16 -Compress
  $env:CARGO_TARGET_DIR=$targetRoot
  cargo build --manifest-path src-tauri/Cargo.toml --locked --release --bin zicode-studio-desktop --features tauri/custom-protocol
} finally {
  $env:TAURI_CONFIG=$oldConfig
  $env:CARGO_TARGET_DIR=$oldTarget
  Pop-Location
}
$exe=Get-Item -LiteralPath (Join-Path $targetRoot 'release/zicode-studio-desktop.exe')
if ($exe.VersionInfo.ProductVersion -notin $TestVersion,"$TestVersion.0" -or
    @(Get-ChildItem -LiteralPath (Join-Path $targetRoot 'release') -Recurse -File -Filter '*_x64-setup.exe').Count -ne 0 -or
    (git -C $sourceRoot status --porcelain --untracked-files=no)) { throw 'Unexpected build version, installer, or modified tracked source' }
$manifest=[ordered]@{status='test-exe-built'; sourceCommit=$commit; executable=$exe.FullName; executableSha256=(File-Sha $exe.FullName);
  executableBytes=$exe.Length; testVersion=$TestVersion; productionSourceVersion='0.8.19'; nsisBuilt=$false; candidateAssets=$digests}
$manifest | ConvertTo-Json -Depth 12 | Out-File -LiteralPath $Receipt -NoClobber -Encoding utf8NoBOM
