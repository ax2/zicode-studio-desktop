# Requires an existing .NET Framework WebView2 SDK folder with its x64 loader.
param([Parameter(Mandatory)][string]$Sdk)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Use pwsh on Windows.' }
if (Get-ChildItem Env: | Where-Object Name -Like 'WEBVIEW2_*') {
    throw 'Use a shell without WebView2 environment overrides.'
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$core = Get-Item -LiteralPath (Join-Path $Sdk 'Microsoft.Web.WebView2.Core.dll')
$loader = Get-Item -LiteralPath (Join-Path $Sdk 'runtimes\win-x64\native\WebView2Loader.dll')
$repo = (Resolve-Path "$PSScriptRoot/../../..").Path
$work = Join-Path $repo '.cache/task-scratch/20'
$run = Join-Path $work ([guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run | Out-Null
Write-Output "WebView2 fixture SDK $($core.VersionInfo.ProductVersion)"
Write-Verbose "Temporary fixture $run"
Copy-Item -LiteralPath $core.FullName,$loader.FullName -Destination $run
Copy-Item -LiteralPath "$PSScriptRoot/fixture","$PSScriptRoot/site" -Recurse -Destination $run
$exe = Join-Path $run 'Probe.exe'
& $compiler /nologo /platform:x64 "/out:$exe" "/r:$($core.FullName)" /r:System.Windows.Forms.dll (Join-Path $PSScriptRoot 'Probe.cs')
if ($LASTEXITCODE) { throw 'Probe compilation failed.' }
foreach ($step in 'install','separate','restart','removed') {
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    # The in-process timer cannot fire when the STA stops pumping messages or
    # after Application.Run has returned. Bound the entire probe process too.
    $stdout = Join-Path $run "$step.out"
    $stderr = Join-Path $run "$step.err"
    $probe = Start-Process -FilePath $exe -ArgumentList $step -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    try {
        if (-not $probe.WaitForExit(45000)) {
            if (-not $probe.HasExited) { $probe.Kill() }
            throw "Probe process timed out in $step after 45 seconds."
        }
        if ($probe.ExitCode -ne 0) { throw "Probe failed in $step." }
    } finally {
        $probe.Dispose()
        Get-Content -LiteralPath $stdout,$stderr
    }
    $markers = Get-Content -LiteralPath $stdout
    if ($markers -notcontains 'ok normal browser exit' -or
        $markers -notcontains 'message loop returned and owner disposed') {
        throw "Missing shutdown evidence in $step."
    }
    Write-Output "$step returned in $($elapsed.ElapsedMilliseconds) ms"
}
Write-Output 'PASS: all four probe processes returned normally.'

# Only the fresh, successful run belongs to this invocation. Retain failed runs for inspection.
$actual = (Resolve-Path -LiteralPath $run).Path
if ($actual -ne $run -or (Split-Path $actual -Parent) -ne $work -or
    (Get-Item -LiteralPath $actual).LinkType -or
    (Get-ChildItem -LiteralPath $actual -Recurse -Force -Attributes ReparsePoint)) {
    throw 'Unexpected temporary directory structure; retained for inspection.'
}
Remove-Item -LiteralPath $actual -Recurse -Force
