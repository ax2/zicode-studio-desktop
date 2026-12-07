#Requires -Version 7.4
<#
.SYNOPSIS
Verifies signed Windows release artifacts with an approved public certificate.
.DESCRIPTION
Supply either artifact for its verification stage or both to verify a pair.
Use the SHA-256 fingerprint of the public DER certificate from the approved
signing service or certificate record. Each supplied file must carry an embedded
Authenticode signature and RFC 3161 timestamp. Successful output records the
final SHA-256 hashes, Windows trust status, certificate fingerprints and
authenticated timestamp times.
#>
param(
    [ValidateNotNullOrEmpty()][string]$InstallerPath,
    [ValidateNotNullOrEmpty()][string]$ApplicationPath,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$PublisherCertificateSha256
)

$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Windows Authenticode verification requires Windows.' }
Add-Type -AssemblyName System.Security.Cryptography.Pkcs

function Get-ReleaseFile([string]$Path) {
    $file = Get-Item -LiteralPath $Path
    if ($file -isnot [IO.FileInfo] -or $file.Extension -ine '.exe' -or
        $file.Attributes -band [IO.FileAttributes]::ReparsePoint -or $file.FullName.StartsWith('\\')) {
        throw 'Supply a regular executable on a local Windows drive.'
    }
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($file.FullName))
    if ($drive.DriveType -notin @('Fixed','Removable','Ram')) { throw 'Supply a regular executable on a local Windows drive.' }
    return $file
}

function Read-EmbeddedSigner([IO.FileStream]$Stream) {
    $pe = [System.Reflection.PortableExecutable.PEReader]::new(
        $Stream, [System.Reflection.PortableExecutable.PEStreamOptions]::LeaveOpen
    )
    try {
        # In this data directory only, the PE address is an offset in the file.
        $table = $pe.PEHeaders.PEHeader.CertificateTableDirectory
        if ($table.RelativeVirtualAddress -le 0 -or $table.Size -lt 8 -or $table.Size -gt 16MB -or
            [long]$table.RelativeVirtualAddress + $table.Size -gt $Stream.Length) {
            throw 'Missing or invalid embedded Authenticode certificate table.'
        }
        $Stream.Position = $table.RelativeVirtualAddress
        $reader = [IO.BinaryReader]::new($Stream, [Text.Encoding]::UTF8, $true)
        try {
            $length = $reader.ReadUInt32()
            $revision = $reader.ReadUInt16()
            $type = $reader.ReadUInt16()
            $padding = (8 - $length % 8) % 8
            if ($length -le 8 -or $length + $padding -ne $table.Size -or $revision -ne 0x0200 -or $type -ne 2) {
                throw 'Expected exactly one embedded PKCS#7 Authenticode record.'
            }
            $encoded = $reader.ReadBytes($table.Size - 8)
            if ($encoded.Length -ne $table.Size - 8) { throw 'Truncated Authenticode certificate table.' }
        } finally { $reader.Dispose() }
    } finally { $pe.Dispose() }

    $asn = [System.Formats.Asn1.AsnReader]::new(
        [ReadOnlyMemory[byte]]::new($encoded), [System.Formats.Asn1.AsnEncodingRules]::BER
    )
    $signedData = $asn.ReadEncodedValue()
    # A WIN_CERTIFICATE may carry up to seven bytes of zero alignment padding.
    $trailing = $encoded.Length - $signedData.Length
    if ($trailing -gt 7 -or ($trailing -gt 0 -and
        @($encoded[$signedData.Length..($encoded.Length - 1)] | Where-Object { $_ -ne 0 }).Count)) {
        throw 'Invalid Authenticode certificate padding.'
    }
    $cms = [Security.Cryptography.Pkcs.SignedCms]::new()
    $cms.Decode($signedData.ToArray())
    if ($cms.ContentInfo.ContentType.Value -cne '1.3.6.1.4.1.311.2.1.4' -or
        $cms.SignerInfos.Count -ne 1 -or !$cms.SignerInfos[0].Certificate) {
        throw 'Expected one embedded publisher certificate.'
    }
    return $cms.SignerInfos[0]
}

function Get-Rfc3161Evidence(
    [Security.Cryptography.Pkcs.SignerInfo]$Signer,
    [Security.Cryptography.X509Certificates.X509Certificate2]$WindowsTimestampCertificate
) {
    # Recognize both the Windows Authenticode and the CMS signature timestamp attributes.
    $values = @($Signer.UnsignedAttributes | Where-Object {
        $_.Oid.Value -in @('1.3.6.1.4.1.311.3.3.1', '1.2.840.113549.1.9.16.2.14')
    } | ForEach-Object { $_.Values })
    if ($values.Count -ne 1) { throw 'Expected exactly one embedded RFC 3161 signature timestamp.' }

    $encoded = [ReadOnlyMemory[byte]]::new([byte[]]$values[0].RawData)
    [Security.Cryptography.Pkcs.Rfc3161TimestampToken]$token = $null
    [int]$consumed = 0
    if (![Security.Cryptography.Pkcs.Rfc3161TimestampToken]::TryDecode($encoded, [ref]$token, [ref]$consumed) -or
        $consumed -ne $encoded.Length) {
        throw 'Embedded RFC 3161 timestamp is malformed.'
    }
    [Security.Cryptography.X509Certificates.X509Certificate2]$timestampSigner = $null
    if (!$token.VerifySignatureForSignerInfo($Signer, [ref]$timestampSigner) -or !$timestampSigner) {
        throw 'RFC 3161 timestamp did not verify against the embedded publisher signature.'
    }
    $sha256 = [Security.Cryptography.HashAlgorithmName]::SHA256
    $timestampSignerSha256 = $timestampSigner.GetCertHashString($sha256)
    if ($timestampSignerSha256 -cne $WindowsTimestampCertificate.GetCertHashString($sha256)) {
        throw 'Windows and the verified RFC 3161 token reported different timestamp signers.'
    }
    return [ordered]@{
        type = 'RFC3161'
        timeUtc = $token.TokenInfo.Timestamp.UtcDateTime.ToString('o')
        certificateSha256 = $timestampSignerSha256.ToLowerInvariant()
    }
}

function Confirm-ReleaseSignature([IO.FileInfo]$File, [string]$Role) {
    # Deny write and delete sharing while Windows verifies the file and the final hash is read.
    $stream = [IO.File]::Open($File.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        $authenticode = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $File.FullName
        if ($authenticode.Status -ne 'Valid') { throw "Windows Authenticode status is $($authenticode.Status)." }
        if ($authenticode.SignatureType -ne 'Authenticode' -or !$authenticode.SignerCertificate) {
            throw 'Windows did not verify an embedded Authenticode publisher.'
        }
        $sha256 = [Security.Cryptography.HashAlgorithmName]::SHA256
        $publisher = $authenticode.SignerCertificate.GetCertHashString($sha256)
        if ($publisher -ine $PublisherCertificateSha256) { throw 'Publisher certificate does not match the approved SHA-256 fingerprint.' }
        if (!$authenticode.TimeStamperCertificate) { throw 'Windows reported no verified timestamp signer.' }
        $signer = Read-EmbeddedSigner $stream
        if ($signer.Certificate.GetCertHashString($sha256) -cne $publisher) {
            throw 'The embedded signer differs from the publisher verified by Windows.'
        }
        $timestamp = Get-Rfc3161Evidence $signer $authenticode.TimeStamperCertificate
        $stream.Position = 0
        return [ordered]@{
            role = $Role
            file = $File.Name
            bytes = $stream.Length
            sha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
            windowsAuthenticode = 'Valid'
            publisherCertificateSha256 = $publisher.ToLowerInvariant()
            timestamp = $timestamp
        }
    } catch {
        throw "$($Role) ($($File.Name)): $($_.Exception.Message)"
    } finally { $stream.Dispose() }
}

if (!$InstallerPath -and !$ApplicationPath) { throw 'Supply an installer path, an application path, or both.' }
$files = [ordered]@{}
if ($InstallerPath) { $files.installer = Get-ReleaseFile $InstallerPath }
if ($ApplicationPath) { $files.application = Get-ReleaseFile $ApplicationPath }
if ($files.Count -eq 2 -and $files.installer.FullName -ieq $files.application.FullName) {
    throw 'Supply distinct installer and application files.'
}
$verified = @(
    foreach ($role in $files.Keys) { Confirm-ReleaseSignature $files[$role] $role }
)
if ($verified.Count -eq 2 -and $verified[0].sha256 -ceq $verified[1].sha256) {
    throw 'Installer and application are byte-identical.'
}
[ordered]@{ schemaVersion = 1; artifacts = $verified } | ConvertTo-Json -Depth 5
