[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ApprovalPath,
    [Parameter(Mandatory)][string]$CacheDirectory,
    [ValidatePattern('^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$')][string]$Version,
    [switch]$ReceiptOnly,
    [switch]$ParallelCandidateDownload,
    [switch]$ParallelCandidateProgress
)

$ErrorActionPreference = 'Stop'

function Read-DownloadBytes($InputStream, [byte[]]$Buffer) {
    $deadline = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(45))
    try {
        $InputStream.ReadAsync($Buffer, 0, $Buffer.Length, $deadline.Token).GetAwaiter().GetResult()
    } finally {
        $deadline.Dispose()
    }
}

function Write-CandidateRangeProgress([long]$ArtifactId, [int]$Part, [long]$Written, [long]$Length) {
    try {
        [Console]::Error.WriteLine("Candidate artifact $ArtifactId range $Part/2: $Written / $Length bytes written")
    } catch [IO.IOException] {
        # Closing the diagnostic stream must not interrupt the range.
    }
}

function Copy-ArchiveRange(
    $OutputStream, [long]$ExpectedSize, [long]$ArtifactId,
    [long]$RangeStart = 0, [long]$RangeEnd = -1, [switch]$Quiet, [int]$ProgressPart
) {
    $start = $RangeStart + $OutputStream.Length
    $end = if ($RangeEnd -eq -1) { $ExpectedSize - 1 } else { $RangeEnd }
    if ($RangeStart -lt 0 -or $start -gt $end -or $end -ge $ExpectedSize) {
        throw 'The candidate byte range is invalid.'
    }
    $rangeLength = $end - $RangeStart + 1
    $process = [Diagnostics.Process]::new()
    $process.StartInfo.FileName = 'gh'
    $process.StartInfo.UseShellExecute = $false
    $process.StartInfo.CreateNoWindow = $true
    $process.StartInfo.RedirectStandardOutput = $true
    $process.StartInfo.RedirectStandardError = $true
    $null = $process.StartInfo.Environment.Remove('GH_DEBUG')
    $null = $process.StartInfo.Environment.Remove('GH_FORCE_TTY')
    $process.StartInfo.Environment['NO_COLOR'] = '1'
    foreach ($argument in @('api', '--hostname', 'github.com', '--include', '-H', "Range: bytes=$start-$end", '-H',
        'Accept-Encoding: identity', "repos/ax2/zicode-studio-desktop/actions/artifacts/$ArtifactId/zip")) {
        $process.StartInfo.ArgumentList.Add($argument)
    }
    $started = $false
    try {
        $started = $process.Start()
        if (!$started) { throw 'Cannot start the authenticated GitHub CLI.' }
        $ignoredErrors = $process.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
        $inputStream = $process.StandardOutput.BaseStream
        $buffer = [byte[]]::new(1MB)
        $header = [Collections.Generic.List[byte]]::new()
        do {
            $count = Read-DownloadBytes $inputStream $buffer
            if (!$count) { throw 'GitHub closed the artifact response before sending its headers.' }
            $bodyOffset = 0
            $headerFinished = $false
            while ($bodyOffset -lt $count -and !$headerFinished) {
                $header.Add($buffer[$bodyOffset])
                $bodyOffset += 1
                $length = $header.Count
                if ($length -gt 32768) { throw 'GitHub artifact response headers are too large.' }
                $headerFinished = $length -ge 2 -and $header[$length - 1] -eq 10 -and
                    ($header[$length - 2] -eq 10 -or ($length -ge 4 -and $header[$length - 2] -eq 13 -and
                    $header[$length - 3] -eq 10 -and $header[$length - 4] -eq 13))
            }
        } until ($headerFinished)
        $lines = [Text.Encoding]::ASCII.GetString($header.ToArray()) -split '\r?\n'
        $ranges = @($lines -cmatch '^(?i:content-range):')
        $lengths = @($lines -cmatch '^(?i:content-length):')
        $encodings = @($lines -cmatch '^(?i:content-encoding):')
        if ($lines[0] -notmatch '^HTTP/\S+ 206(?: |$)' -or $ranges.Count -ne 1 -or
            $ranges[0] -ine "Content-Range: bytes $start-$end/$ExpectedSize" -or $lengths.Count -gt 1 -or
            ($lengths.Count -eq 1 -and $lengths[0] -ine "Content-Length: $($end - $start + 1)") -or
            $encodings.Count -gt 1 -or ($encodings.Count -eq 1 -and $encodings[0] -ine 'Content-Encoding: identity')) {
            throw "GitHub did not provide the approved byte range for artifact $ArtifactId. The local archive was not changed."
        }
        $OutputStream.Position = $OutputStream.Length
        $progress = [Diagnostics.Stopwatch]::StartNew()
        do {
            $bodyCount = $count - $bodyOffset
            if ($OutputStream.Position + $bodyCount -gt $rangeLength) { throw 'Artifact response exceeds the approved size.' }
            $OutputStream.Write($buffer, $bodyOffset, $bodyCount)
            if (($ProgressPart -or !$Quiet) -and $progress.ElapsedMilliseconds -ge 5000) {
                if ($ProgressPart) {
                    Write-CandidateRangeProgress $ArtifactId $ProgressPart $OutputStream.Position $rangeLength
                } else {
                    Write-Progress -Activity "Receiving candidate artifact $ArtifactId" -Status "$($OutputStream.Position) / $ExpectedSize bytes" -PercentComplete ([int](100 * $OutputStream.Position / $ExpectedSize))
                }
                $progress.Restart()
            }
            $bodyOffset = 0
            $count = Read-DownloadBytes $inputStream $buffer
        } while ($count -gt 0)
        if (!$process.WaitForExit(5000) -or $process.ExitCode -ne 0 -or $OutputStream.Length -ne $rangeLength) {
            throw "Artifact $ArtifactId transfer was incomplete. Retry with the same approval and cache directory."
        }
        $null = $ignoredErrors.GetAwaiter().GetResult()
    } finally {
        if (!$Quiet) { Write-Progress -Activity "Receiving candidate artifact $ArtifactId" -Completed }
        if ($started -and !$process.HasExited) { $process.Kill($true) }
        $process.Dispose()
    }
}

function Get-CandidateRangeStage([string]$Path, [switch]$Create) {
    $stage = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (!$stage -and $Create) { $stage = [IO.Directory]::CreateDirectory($Path) }
    if (!$stage) { return }
    if ($stage -isnot [IO.DirectoryInfo] -or ($stage.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The candidate range cache must be a regular directory.'
    }
    foreach ($entry in Get-ChildItem -LiteralPath $stage.FullName -Force) {
        if ($entry.Name -cnotin @('prefix-bytes', 'first.part', 'second.part') -or
            $entry.PSIsContainer -or $entry.LinkType -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Unexpected entry in the candidate range cache.'
        }
    }
    $stage
}

function Clear-CandidateRangeStage([string]$Path) {
    $stage = Get-CandidateRangeStage $Path
    if (!$stage) { return }
    foreach ($name in @('prefix-bytes', 'first.part', 'second.part')) {
        [IO.File]::Delete((Join-Path $stage.FullName $name))
    }
    [IO.Directory]::Delete($stage.FullName)
}

function Add-CandidateRangeDigest($Hash, $Stream, [long]$Remaining) {
    $Stream.Position = 0
    $buffer = [byte[]]::new(1MB)
    while ($Remaining -gt 0) {
        $count = $Stream.Read($buffer, 0, [int][Math]::Min($buffer.Length, $Remaining))
        if ($count -eq 0) { throw 'A candidate segment ended before hashing finished.' }
        $Hash.AppendData($buffer, 0, $count)
        $Remaining -= $count
    }
}

function Copy-ParallelCandidateRanges(
    $OutputStream, [long]$ExpectedSize, [long]$ArtifactId, [string]$StagePath, [string]$Digest, [switch]$ShowProgress
) {
    # The archive stays exclusively open while resuming its own ranges.
    $stage = Get-CandidateRangeStage $StagePath -Create
    $anchor = Join-Path $stage.FullName 'prefix-bytes'
    if (![IO.File]::Exists($anchor)) {
        if (Get-ChildItem -LiteralPath $stage.FullName -Force | Select-Object -First 1) {
            throw 'The stored ranges do not have an archive prefix.'
        }
        [IO.File]::WriteAllText($anchor, $OutputStream.Length.ToString([Globalization.CultureInfo]::InvariantCulture))
    }
    if ((Get-Item -LiteralPath $anchor).Length -gt 20) { throw 'Invalid candidate range prefix.' }
    [long]$offset = 0
    if (![long]::TryParse([IO.File]::ReadAllText($anchor), [Globalization.NumberStyles]::None,
            [Globalization.CultureInfo]::InvariantCulture, [ref]$offset) -or
        $offset -gt $OutputStream.Length -or $ExpectedSize - $offset -lt 2) {
        throw 'Invalid candidate range prefix.'
    }
    $middle = $offset + [long][Math]::Floor(($ExpectedSize - $offset) / 2)
    $ranges = @(
        @{ number = 1; start = $offset; end = $middle - 1; path = Join-Path $stage.FullName 'first.part' }
        @{ number = 2; start = $middle; end = $ExpectedSize - 1; path = Join-Path $stage.FullName 'second.part' }
    )
    $definitions = @(
        'function Read-DownloadBytes {', ${function:Read-DownloadBytes}.ToString(), '}',
        'function Copy-ArchiveRange {', ${function:Copy-ArchiveRange}.ToString(), '}',
        'function Write-CandidateRangeProgress {', ${function:Write-CandidateRangeProgress}.ToString(), '}'
    ) -join [Environment]::NewLine
    $results = @($ranges | ForEach-Object -ThrottleLimit 2 -Parallel {
        $ErrorActionPreference = 'Stop'
        try {
            . ([scriptblock]::Create($using:definitions))
            $part = [IO.File]::Open($_.path, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
            try {
                $length = $_.end - $_.start + 1
                if ($part.Length -gt $length) { throw 'Candidate range exceeds its expected length.' }
                $progressPart = if ($using:ShowProgress) { $_.number } else { 0 }
                if ($progressPart) { Write-CandidateRangeProgress $using:ArtifactId $progressPart $part.Length $length }
                if ($part.Length -lt $length) {
                    Copy-ArchiveRange $part $using:ExpectedSize $using:ArtifactId -RangeStart $_.start -RangeEnd $_.end -Quiet -ProgressPart $progressPart
                    if ($progressPart) { Write-CandidateRangeProgress $using:ArtifactId $progressPart $part.Length $length }
                }
            } finally {
                try { $part.Flush($true) } finally { $part.Dispose() }
            }
            $true
        } catch { $false }
    })
    if ($results.Count -ne 2 -or $results -contains $false) {
        throw 'Parallel candidate transfer failed. Retry with -ParallelCandidateDownload to resume both stored ranges.'
    }

    # Verify the whole archive before copying the ranges over the original prefix.
    $streams = @()
    $matches = $false
    try {
        $sha = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
        try {
            Add-CandidateRangeDigest $sha $OutputStream $offset
            foreach ($range in $ranges) {
                $part = [IO.File]::OpenRead($range.path)
                $streams += $part
                $length = $range.end - $range.start + 1
                if ($part.Length -ne $length) { throw 'Unexpected candidate range length.' }
                Add-CandidateRangeDigest $sha $part $length
            }
            $matches = [Convert]::ToHexString($sha.GetHashAndReset()) -ieq $Digest
        } finally { $sha.Dispose() }
        if ($matches) {
            $OutputStream.Position = $offset
            foreach ($part in $streams) {
                $part.Position = 0
                $part.CopyTo($OutputStream)
            }
        }
    } finally {
        foreach ($part in $streams) { $part.Dispose() }
    }
    if (!$matches) {
        Clear-CandidateRangeStage $StagePath
        throw 'The candidate ranges did not match the approved SHA-256. The original prefix was kept.'
    }
}

function Get-ArchivePath($Artifact, [string]$Directory) {
    $digest = $Artifact.digest.Substring('sha256:'.Length)
    Join-Path $Directory "$($Artifact.id)-$digest.zip"
}

function Receive-Archive($Artifact, [string]$Directory, [switch]$Parallel, [switch]$ShowProgress) {
    $digest = $Artifact.digest.Substring('sha256:'.Length)
    $path = Get-ArchivePath $Artifact $Directory
    $existing = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($existing -and ($existing.PSIsContainer -or $existing.LinkType -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw 'The candidate archive cache entry is not a regular file.'
    }
    # The open Windows file handle serializes competing transfers and is released even if the process stops.
    $file = [IO.File]::Open($path, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    try {
        $expectedSize = [long]$Artifact.size_in_bytes
        $offset = $file.Length
        if ($offset -gt $expectedSize) { throw 'The cached archive exceeds its approved size.' }
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $stagePath = "$path.ranges"
        if ($Parallel -and $offset -lt $expectedSize -and
            ($expectedSize - $offset -ge 8MB -or (Test-Path -LiteralPath $stagePath))) {
            Copy-ParallelCandidateRanges $file $expectedSize $Artifact.id $stagePath $digest -ShowProgress:$ShowProgress
        } elseif ($offset -lt $expectedSize) {
            Copy-ArchiveRange $file $expectedSize $Artifact.id
        }
        $timer.Stop()
        $downloadMs = $timer.ElapsedMilliseconds
        $timer.Restart()
        $file.Flush($true)
        $file.Position = 0
        $actual = (Get-FileHash -InputStream $file -Algorithm SHA256).Hash
        if ($actual -ine $digest) { throw "The cached archive for artifact $($Artifact.id) does not match its approved SHA-256." }
        try { Clear-CandidateRangeStage $stagePath }
        catch { Write-Warning 'The archive is verified. Its range cache could not be safely cleared.' }
        $timer.Stop()
        [ordered]@{ id = $Artifact.id; path = $path; bytes = $expectedSize; sha256 = $digest;
            resumedAt = $offset; downloadedBytes = $expectedSize - $offset; downloadMs = $downloadMs; verifyMs = $timer.ElapsedMilliseconds }
    } finally {
        $file.Dispose()
    }
}

function Clear-VerifiedCandidateArchive($Artifact, [string]$Directory, [switch]$RecheckDigest) {
    $path = Get-ArchivePath $Artifact $Directory
    try {
        $cached = Get-Item -LiteralPath $path -Force
        if ($cached.PSIsContainer -or $cached.LinkType -or ($cached.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Write-Warning 'The verified installer is ready. The candidate archive cache entry is not a regular file.'
            return $false
        }
        # A reused installer is attested independently of the cached ZIP.
        # Only remove a leftover archive matching the same approved artifact.
        if ($RecheckDigest -and ($cached.Length -ne [long]$Artifact.size_in_bytes -or
            (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ine $Artifact.digest.Substring('sha256:'.Length))) {
            Write-Warning 'The verified installer is ready. The cached archive does not match the approved artifact.'
            return $false
        }
        [IO.File]::Delete($path)
        return $true
    } catch [Management.Automation.ItemNotFoundException] {
        return $true
    } catch {
        Write-Warning 'The verified installer is ready. Retry with the same approval and directory to clean up the cached archive.'
        return $false
    }
}

function Expand-CandidateEntries([string]$ArchivePath, [string]$Directory, $ExpectedEntries) {
    $target = [IO.Directory]::CreateDirectory($Directory)
    if ($target.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'The extraction directory must be a regular directory.' }
    $archive = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
    try {
        if ($archive.Entries.Count -ne $ExpectedEntries.Count) { throw 'Unexpected candidate archive contents.' }
        foreach ($entry in $archive.Entries) {
            if (!$ExpectedEntries.Contains($entry.FullName) -or $entry.Length -le 0 -or
                $entry.Length -gt $ExpectedEntries[$entry.FullName][1] -or $entry.Length -lt $ExpectedEntries[$entry.FullName][0]) {
                throw 'Unexpected candidate archive entry or size.'
            }
        }
        foreach ($name in $ExpectedEntries.Keys) {
            $entry = $archive.GetEntry($name)
            if (!$entry -or $entry.FullName -cne $name -or
                @($archive.Entries | Where-Object FullName -ceq $name).Count -ne 1) {
                throw 'Missing or duplicate expected candidate archive entry.'
            }
            $output = Join-Path $target.FullName $name
            $existing = Get-Item -LiteralPath $output -Force -ErrorAction SilentlyContinue
            if ($existing) {
                if ($existing.PSIsContainer -or $existing.LinkType -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                    $existing.Length -ne $entry.Length) { throw 'The previous extraction does not match the archive inventory.' }
                continue
            }
            $staged = Join-Path $target.FullName ([Guid]::NewGuid().ToString('N') + '.partial')
            try {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $staged)
                [IO.File]::Move($staged, $output)
            } finally {
                if ([IO.File]::Exists($staged)) { [IO.File]::Delete($staged) }
            }
        }
    } finally {
        $archive.Dispose()
    }
}

function Get-VerifiedInstaller($Metadata, $Transfer, [string]$Directory, [string]$AppVersion, [string]$ScriptRoot) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $receiptDir = Join-Path $Directory 'receipt'
    $packageDir = Join-Path $Directory 'package'
    $receiptEntries = @{ 'receipt.json' = @(1, 64KB) }
    if ($Transfer) { Expand-CandidateEntries $Transfer.receipt.path $receiptDir $receiptEntries }
    $receiptPath = Join-Path $receiptDir 'receipt.json'
    foreach ($path in $receiptDir,$packageDir,$receiptPath) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw 'The candidate inspection data contains a linked path.'
        }
    }
    $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
    $name = $receipt.file
    if ($receipt.version -cne $AppVersion -or $receipt.sourceCommit -cne $Metadata.approved.sourceCommit -or
        $receipt.platform -cne 'windows-x64' -or $receipt.bytes -le 0 -or $name -isnot [string] -or
        $name -match '^(?:\.|(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$))' -or
        $name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ne -1 -or
        !$name.EndsWith("_${AppVersion}_x64-setup.exe", [StringComparison]::Ordinal)) {
        throw 'The independent receipt does not describe the approved Windows installer.'
    }
    $packageEntries = @{ 'receipt.json' = @(1, 64KB); $name = @($receipt.bytes, $receipt.bytes) }
    if ($Transfer) { Expand-CandidateEntries $Transfer.candidate.path $packageDir $packageEntries }
    $installer = Join-Path $packageDir $name
    $embedded = Join-Path $packageDir 'receipt.json'
    foreach ($path in $installer,$embedded) {
        $item = Get-Item -LiteralPath $path -Force
        if ($item.PSIsContainer -or $item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'The candidate package contains a linked or non-file path.'
        }
    }
    $unpackMs = $timer.ElapsedMilliseconds
    $timer.Restart()
    $prepared = Join-Path $Directory 'verification'
    $verification = [IO.Directory]::CreateDirectory($prepared)
    if ($verification.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'The candidate verification directory must be a regular directory.' }
    # Per-invocation verifier inputs cannot be overwritten by a concurrent inspection.
    $id = [Guid]::NewGuid().ToString('N')
    $metadataPath = Join-Path $prepared "$id-metadata.json"
    $expectedPath = Join-Path $prepared "$id-expected.json"
    try {
        $Metadata.approved | Add-Member -NotePropertyName version -NotePropertyValue $AppVersion
        [IO.File]::WriteAllText($metadataPath, ($Metadata | ConvertTo-Json -Depth 100 -Compress))
        [IO.File]::WriteAllText($expectedPath, ($Metadata.approved | ConvertTo-Json -Depth 5 -Compress))
        Push-Location (Split-Path -Parent $ScriptRoot)
        try {
            $verified = node (Join-Path $ScriptRoot 'verify-windows-candidate-provenance.mjs') `
                $metadataPath $expectedPath $receiptPath $installer $embedded | ConvertFrom-Json
            if ($LASTEXITCODE -ne 0 -or !$verified) { throw 'Installer and receipt did not pass candidate provenance verification.' }
        } finally { Pop-Location }
    } finally {
        [IO.File]::Delete($metadataPath)
        [IO.File]::Delete($expectedPath)
    }
    [ordered]@{ installer = $installer; verified = $verified; unpackMs = $unpackMs; provenanceMs = $timer.ElapsedMilliseconds }
}

if ($ReceiptOnly -and $Version) { throw 'ReceiptOnly cannot prepare a verified installer.' }
$timer = [Diagnostics.Stopwatch]::StartNew()
$metadata = node (Join-Path $PSScriptRoot 'read-windows-candidate-actions.mjs') --local-approval $ApprovalPath | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$metadata.approved) { throw 'Could not verify metadata for the local candidate approval.' }
$timer.Stop()
$metadataMs = $timer.ElapsedMilliseconds
$destination = [IO.Directory]::CreateDirectory((Join-Path $CacheDirectory ([string]$metadata.run.id)))
if ($destination.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'The candidate cache directory must be a regular directory.' }
$jobs = @($metadata.jobs | ForEach-Object {
    if ($_.started_at -and $_.completed_at) {
        [ordered]@{ name = $_.name; elapsedMs = [long](([DateTimeOffset]$_.completed_at - [DateTimeOffset]$_.started_at).TotalMilliseconds) }
    }
})
$report = [ordered]@{ runId = $metadata.run.id; sourceCommit = $metadata.approved.sourceCommit; jobs = $jobs; metadataMs = $metadataMs }
$packageDir = Join-Path $destination.FullName 'package'
$preparedInstallers = @(
    if ($Version -and (Test-Path -LiteralPath (Join-Path $packageDir 'receipt.json') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $destination.FullName 'receipt/receipt.json') -PathType Leaf)) {
        Get-ChildItem -LiteralPath $packageDir -File -Filter "*_${Version}_x64-setup.exe"
    }
)
if ($preparedInstallers.Count -eq 1) {
    $report.installation = Get-VerifiedInstaller $metadata $null $destination.FullName $Version $PSScriptRoot
    $report.reusedInstaller = $true
} else {
    $report.receipt = Receive-Archive $metadata.artifacts.receipt $destination.FullName
    if (!$ReceiptOnly) {
        $report.candidate = Receive-Archive $metadata.artifacts.candidate $destination.FullName -Parallel:$ParallelCandidateDownload -ShowProgress:$ParallelCandidateProgress
    }
    if ($Version) {
        $report.installation = Get-VerifiedInstaller $metadata $report $destination.FullName $Version $PSScriptRoot
    }
}
if ($report['installation']) {
    if (Clear-VerifiedCandidateArchive $metadata.artifacts.candidate $destination.FullName `
            -RecheckDigest:([bool]$report['reusedInstaller'])) {
        if ($report['candidate']) { $report['candidate'].Remove('path') }
    } else {
        $report.archiveCleanupPending = $true
    }
}
$report | ConvertTo-Json -Depth 5
