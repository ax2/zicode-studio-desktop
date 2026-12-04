param([Parameter(Mandatory)][string]$OutputRoot)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($OutputRoot)
if (Test-Path -LiteralPath $root) { throw 'Choose a new directory for the isolated Unity adapter sample.' }
[IO.Directory]::CreateDirectory($root) | Out-Null
$source = Join-Path $PSScriptRoot '../../integrations/unity/Editor/ZiCodeAnimationPackage.cs'
Add-Type -Path (Resolve-Path -LiteralPath $source).Path
$codec = [ZiCode.UnityEditor.ZiCodeAnimationPackage]

function Assert-Equal($Actual, $Expected, [string]$Message) {
    if ($Actual -cne $Expected) { throw "$Message. Expected $Expected. Got $Actual." }
}

function Assert-Rejected([scriptblock]$Operation, [string]$Reason) {
    try { & $Operation }
    catch {
        if ($_.Exception.ToString().Contains($Reason)) { return }
        throw
    }
    throw "Expected rejection for $Reason."
}

# Generated 2 × 1 RGBA fixtures with a visible pixel and a transparent pixel.
$red = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4nGP4z8DwnwEIAAz8Af9rOp6TAAAAAElFTkSuQmCC'
$blue = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4nGNgUPjfwAAEAAljAaAKnIliAAAAAElFTkSuQmCC'
$green = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4nGNQOJHwnwEIAA28AkhV4FylAAAAAElFTkSuQmCC'
function Write-Sequence([string]$Name, [string[]]$Frames, [int[]]$Times, [bool]$Looped) {
    $folder = Join-Path $root $Name
    [IO.Directory]::CreateDirectory((Join-Path $folder 'frames')) | Out-Null
    $paths = @()
    $hashes = [ordered]@{}
    $recipe = @()
    for ($i = 0; $i -lt $Frames.Length; $i++) {
        $relative = 'frames/frame-{0:000}.png' -f ($i + 1)
        $path = Join-Path $folder $relative
        [IO.File]::WriteAllBytes($path, [Convert]::FromBase64String($Frames[$i]))
        $paths += $relative
        $hashes[$relative] = (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
        $recipe += [ordered]@{ x = 0; y = 0; width = 2; height = 1; durationMs = $Times[$i]; anchorX = 1; anchorY = 1 }
    }
    $manifest = Join-Path $folder 'manifest.json'
    [ordered]@{
        schemaVersion = 1; format = 'pngSequence'
        recipe = [ordered]@{ looped = $Looped; frames = $recipe }
        canvas = [ordered]@{ width = 2; height = 1; originX = 1; originY = 1 }
        frameFiles = $paths; fileSha256 = $hashes
    } | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
    return $manifest
}

$first = Write-Sequence 'studio-first' @($red, $blue) @(125, 275) $true
$update = Write-Sequence 'studio-reexport' @($red, $green) @(350, 150) $false
$firstPackage = Join-Path $root 'first.zicodeanimation'
$secondPack = Join-Path $root 'repeat.zicodeanimation'
$firstInfo = $codec::Pack($first, $firstPackage, $null)
$codec::Pack($first, $secondPack, $null) | Out-Null
$firstSha = $codec::FileSha256($firstPackage)
Assert-Equal ($codec::FileSha256($secondPack)) $firstSha 'Repeat package SHA-256'
if ($IsWindows) {
    $extendedManifest = if ($first.StartsWith('\\')) { '\\?\UNC\' + $first.Substring(2) } else { '\\?\' + $first }
    $extendedPackage = Join-Path $root 'extended-source.zicodeanimation'
    $codec::Pack($extendedManifest, $extendedPackage, $null) | Out-Null
    Assert-Equal ($codec::FileSha256($extendedPackage)) $firstSha 'Extended Windows export path retains the ZIP bytes'
}
Assert-Equal ($firstInfo.Recipe.Frames.DurationMs -join ',') '125,275' 'Uneven source duration'
Assert-Equal $firstInfo.Canvas.OriginY 1 'Source bottom anchor'

$zip = [IO.Compression.ZipFile]::OpenRead($firstPackage)
try {
    foreach ($entry in $zip.Entries) {
        $stream = $entry.Open()
        try { $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)) }
        finally { $stream.Dispose() }
        $reference = Join-Path (Split-Path -Parent $first) $entry.FullName
        Assert-Equal $digest (Get-FileHash -LiteralPath $reference).Hash "Original manifest or frame bytes $($entry.FullName)"
    }
}
finally { $zip.Dispose() }

$project = Join-Path $root 'OfflineProject'
$assets = Join-Path $project 'Assets'
$library = Join-Path $project 'Library'
[IO.Directory]::CreateDirectory($assets) | Out-Null
[IO.Directory]::CreateDirectory($library) | Out-Null
$target = Join-Path $assets 'Hero.zicodeanimation'
$untouched = Join-Path $assets 'UserOwned.asset'
$meta = "$target.meta"
$initialStage = Join-Path $library 'initial.tmp'
Copy-Item -LiteralPath $firstPackage -Destination $initialStage
$codec::Publish($initialStage, $target, [NullString]::Value, [Action]{})
Set-Content -LiteralPath $meta -Value 'guid: 0123456789abcdef0123456789abcdef' -NoNewline
Set-Content -LiteralPath $untouched -Value 'user-owned content' -NoNewline
$metaHash = (Get-FileHash -LiteralPath $meta).Hash
$untouchedHash = (Get-FileHash -LiteralPath $untouched).Hash
$staged = Join-Path $library 'update.tmp'
$codec::Pack($update, $staged, $null) | Out-Null
$updatedSha = $codec::FileSha256($staged)
Assert-Rejected { $codec::Publish($staged, $target, $firstSha, [Action]{ throw 'synthetic import failure' }) } 'synthetic import failure'
Assert-Equal ($codec::FileSha256($target)) $firstSha 'Failed reimport must restore the previous package'
$codec::Pack($update, $staged, $null) | Out-Null
$codec::Publish($staged, $target, $firstSha, [Action]{})
Assert-Equal ($codec::FileSha256($target)) $updatedSha 'Successful reimport updates the selected source'
Assert-Equal ((($codec::Read($target, $null)).Recipe.Frames.DurationMs) -join ',') '350,150' 'Updated timing'
Assert-Equal ($codec::Read($target, $null)).Recipe.Looped $false 'Updated loop state'
Assert-Equal (Get-FileHash -LiteralPath $meta).Hash $metaHash 'Unity metadata bytes'
Assert-Equal (Get-FileHash -LiteralPath $untouched).Hash $untouchedHash 'Unrelated user asset bytes'

$stale = Join-Path $library 'stale.tmp'
Copy-Item -LiteralPath $firstPackage -Destination $stale
Assert-Rejected { $codec::Publish($stale, $target, $firstSha, [Action]{}) } 'changed after confirmation'
Assert-Rejected { $codec::Publish($stale, $target, [NullString]::Value, [Action]{}) } 'already has Unity metadata'
Assert-Equal ($codec::FileSha256($target)) $updatedSha 'A stale confirmation or occupied path cannot change the asset'

$modified = Write-Sequence 'invalid-frame' @($red, $blue) @(125, 275) $true
[IO.File]::WriteAllBytes((Join-Path (Split-Path -Parent $modified) 'frames/frame-001.png'), [Convert]::FromBase64String($green))
Assert-Rejected { $codec::Pack($modified, $staged, $null) } 'SHA-256'
if (Test-Path -LiteralPath $staged) { throw 'Rejected frame left a staged package.' }
$walk = Get-Content -LiteralPath $modified -Raw | ConvertFrom-Json
$walk.frameFiles[0] = '../outside.png'
$walk | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $modified -Encoding utf8NoBOM
Assert-Rejected { $codec::Pack($modified, $staged, $null) } 'frame order'
Assert-Equal ($codec::FileSha256($target)) $updatedSha 'Rejected external input leaves the project asset intact'

[ordered]@{
    packageBytesDeterministic = $true; exactOriginalFrames = $true; preservedMetadata = $true
    unrelatedAssetPreserved = $true; rollbackRestoredSource = $true; rejectsFrameTamperingAndTraversal = $true
    rejectsStaleConfirmationAndOccupiedPath = $true
    windowsExtendedSourcePath = $IsWindows
    unityEditorExecuted = $false; firstManifest = $first; updatedManifest = $update
    firstPackageSha256 = $firstSha; reimportPackageSha256 = $updatedSha
} | ConvertTo-Json
