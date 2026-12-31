# Local negative cases for the Windows development installer acceptance checks.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot/development-profile-fixture.ps1"

function Assert-ProfileRejection([string]$Reason, [scriptblock]$Action) {
    try { & $Action }
    catch {
        if ($_.Exception.Message.Contains($Reason)) { return }
        throw
    }
    throw "Expected rejection for $Reason"
}

$base = [IO.Directory]::CreateDirectory("$PSScriptRoot/../.cache/task-scratch").FullName
$name = "profile-1761-$([guid]::NewGuid().ToString('N'))"
$test = (New-Item -Path (Join-Path $base $name) -ItemType Directory).FullName
try {
    $personal = Join-Path $test 'daily profile'
    $selector = Join-Path $test 'selection/desktop-profile.json'
    $isolated = Join-Path $test 'explicit profile'
    $fixture = New-DevProfileFixture $personal $selector
    Assert-DevProfilePreserved $fixture $isolated 'initial'
    Assert-ProfileRejection 'Refusing to replace' { New-DevProfileFixture $personal "$test/other.json" }
    Assert-ProfileRejection 'Refusing to replace' { New-DevProfileFixture "$test/other" $selector }
    if ((Test-Path -LiteralPath "$test/other.json") -or (Test-Path -LiteralPath "$test/other")) {
        throw 'Profile collision left an extra selector or directory'
    }

    # A BOM changes the original bytes even when JSON deserializes identically.
    $bytes = [IO.File]::ReadAllBytes($selector)
    [IO.File]::WriteAllBytes($selector, [byte[]](@(0xef,0xbb,0xbf) + $bytes))
    Assert-ProfileRejection 'Profile selection changed' { Assert-DevProfilePreserved $fixture $isolated 'selector' }
    [IO.File]::WriteAllBytes($selector, $bytes)
    foreach ($file in @('profile.json', 'data/desktop-update-mode.json', 'system/credentials/profile-permission.json', $fixture.ModelPath)) {
        $path = Join-Path $personal $file
        $bytes = [IO.File]::ReadAllBytes($path)
        [IO.File]::WriteAllText($path, '{}')
        Assert-ProfileRejection "Profile file changed during test ($file)" { Assert-DevProfilePreserved $fixture $isolated 'test' }
        [IO.File]::WriteAllBytes($path, $bytes)
    }
    $leak = Join-Path $isolated $fixture.ModelPath
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($leak))
    [IO.File]::Copy((Join-Path $personal $fixture.ModelPath), $leak)
    Assert-ProfileRejection 'Daily model copied' { Assert-DevProfilePreserved $fixture $isolated 'isolated' }
    [IO.File]::WriteAllText($leak, '{"providers":{}}')
    Assert-DevProfilePreserved $fixture $isolated 'recovered'

    $owner = [IO.File]::Open("$personal/profile.lock", 'CreateNew', 'ReadWrite', 'ReadWrite, Delete')
    try {
        Assert-ProfileRejection 'Unexpected profile lock state' { Assert-DevProfileLock $personal $true }
        $owner.Lock(0, 1)
        Assert-DevProfileLock $personal $true
        Assert-ProfileRejection 'Unexpected profile lock state' { Assert-DevProfileLock $personal $false }
    } finally { $owner.Dispose() }
    Assert-DevProfileLock $personal $false
    Write-Output 'Verified preservation, collision, byte changes, model isolation and lock release'
} finally {
    $owned = (Resolve-Path -LiteralPath $test).Path
    if ($owned -ne (Join-Path (Resolve-Path -LiteralPath $base).Path $name)) { throw 'Unexpected fixture path' }
    Remove-Item -LiteralPath $owned -Recurse -Force
}
