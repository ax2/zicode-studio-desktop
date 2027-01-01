# Only pass new, disposable paths. No credentials or real provider endpoints are used.
function New-DevProfileFixture([string]$ProfileDir, [string]$SelectorPath) {
    if ((Test-Path -LiteralPath $ProfileDir) -or (Test-Path -LiteralPath $SelectorPath)) {
        throw 'Refusing to replace a profile or profile selection'
    }
    $null = New-Item -ItemType Directory -Path $ProfileDir -ErrorAction Stop
    $scene = [Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes('programming'))
    $modelPath = "system/scenes/$([Convert]::ToHexString($scene,0,16).ToLowerInvariant())/agent/models.json"
    $modelId = "profile-fixture-$([guid]::NewGuid().ToString('N'))"
    $models = @{ providers = @{ 'studio-profile-fixture' = @{
        api = 'openai-completions'
        baseUrl = 'http://127.0.0.1:1/v1'
        authHeader = $false
        models = @(@{ id = $modelId; input = @('text') })
    } } }
    $files = [ordered]@{
        'profile.json' = '{"schemaVersion":1,"kind":"zicode-isolated-desktop"}' + [char]10
        'system/credentials/profile-permission.json' = '{"schemaVersion":1,"systemCredentials":false}'
        'data/desktop-update-mode.json' = '"manual"'
        $modelPath = $models | ConvertTo-Json -Compress -Depth 8
    }
    $expected = [ordered]@{}
    foreach ($entry in $files.GetEnumerator()) {
        $path = Join-Path $ProfileDir $entry.Key
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        [IO.File]::WriteAllText($path, $entry.Value)
        $expected[$entry.Key] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    }
    # Publish the selector last, with exclusive creation even if another writer raced the check.
    $selector = @{ schemaVersion = 1; profileRoot = $ProfileDir } | ConvertTo-Json -Compress
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($SelectorPath))
    $stream = [IO.File]::Open($SelectorPath, 'CreateNew', 'Write', 'None')
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($selector)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
    return @{
        Root = $ProfileDir; Expected = $expected; ModelPath = $modelPath; ModelId = $modelId
        Selector = $SelectorPath; SelectorHash = (Get-FileHash -LiteralPath $SelectorPath -Algorithm SHA256).Hash
    }
}

function Assert-DevProfilePreserved($Fixture, [string]$IsolatedDir, [string]$Stage) {
    if ((Get-FileHash -LiteralPath $Fixture.Selector -Algorithm SHA256 -ErrorAction Stop).Hash -cne $Fixture.SelectorHash) {
        throw "Profile selection changed during $Stage"
    }
    foreach ($entry in $Fixture.Expected.GetEnumerator()) {
        $file = Join-Path $Fixture.Root $entry.Key
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA256 -ErrorAction Stop).Hash -cne $entry.Value) {
            throw "Profile file changed during $Stage ($($entry.Key))"
        }
    }
    $isolatedModels = Join-Path $IsolatedDir $Fixture.ModelPath
    if ((Test-Path -LiteralPath $isolatedModels) -and [IO.File]::ReadAllText($isolatedModels).Contains($Fixture.ModelId)) {
        throw "Daily model copied to isolated profile during $Stage"
    }
}

# Check a real byte-range lock. The marker file itself persists across launches.
function Assert-DevProfileLock([string]$ProfileDir, [bool]$Held) {
    $lock = [IO.File]::Open((Join-Path $ProfileDir 'profile.lock'), 'Open', 'ReadWrite', 'ReadWrite, Delete')
    $busy = $false
    try {
        try { $lock.Lock(0, 1) }
        catch [IO.IOException] {
            if (($_.Exception.HResult -band 0xffff) -ne 33) { throw } # ERROR_LOCK_VIOLATION
            $busy = $true
        }
    } finally { $lock.Dispose() }
    if ($busy -ne $Held) { throw "Unexpected profile lock state (expected held = $Held)" }
}
