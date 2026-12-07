#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ArtifactPath,
    [Parameter(Mandatory)][string]$ApplicationInputPath,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$PublisherCertificateSha256,
    [Parameter(Mandatory)][string]$SignerPath,
    [Parameter(Mandatory)][string]$SignerArgumentsPath,
    [Parameter(Mandatory)][string]$BeforePackagingReceiptPath
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'The signing trial requires Windows.' }

function Read-TrialFile([string]$Path) {
    if (![IO.Path]::IsPathFullyQualified($Path)) { throw 'The trial requires absolute file paths.' }
    $item = Get-Item -LiteralPath $Path
    if ($item -isnot [IO.FileInfo] -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'The trial requires regular files.'
    }
    return $item
}

$artifact = Read-TrialFile $ArtifactPath
$signer = Read-TrialFile $SignerPath
if ($artifact.Extension -notin '.exe', '.dll' -or $signer.Extension -ine '.exe') {
    throw 'The trial requires a Windows binary and a native signing executable.'
}
if (![IO.Path]::IsPathFullyQualified($ApplicationInputPath) -or
    ![IO.Path]::IsPathFullyQualified($BeforePackagingReceiptPath)) {
    throw 'The trial requires absolute application and receipt paths.'
}
$applicationPath = [IO.Path]::GetFullPath($ApplicationInputPath)
$recordApplication = $artifact.FullName -ieq $applicationPath
if ($recordApplication -and (Test-Path -LiteralPath $BeforePackagingReceiptPath)) {
    throw 'Use a new application receipt for this signing trial.'
}

$argsFile = Read-TrialFile $SignerArgumentsPath
if ($argsFile.Length -gt 16KB) { throw 'Signer arguments exceed the trial input limit.' }
$signerArguments = Get-Content -LiteralPath $argsFile.FullName -Raw | ConvertFrom-Json -NoEnumerate
if ($signerArguments -isnot [array] -or
    @($signerArguments | Where-Object { $_ -isnot [string] }).Count -ne 0 -or
    @($signerArguments | Where-Object { $_ -ceq '%1' }).Count -ne 1) {
    throw 'Signer arguments must be a JSON array of strings with one separate %1 entry.'
}
$nativeArguments = foreach ($argument in $signerArguments) {
    if ($argument -ceq '%1') { $artifact.FullName } else { $argument }
}
& $signer.FullName @nativeArguments *> $null
if ($LASTEXITCODE -ne 0) { throw "The approved signer exited with code $LASTEXITCODE." }

if ($recordApplication) {
    $proof = & (Join-Path $PSScriptRoot 'test-windows-signing-handoff.ps1') `
        -ApplicationPath $artifact.FullName -PublisherCertificateSha256 $PublisherCertificateSha256
    $bytes = [Text.Encoding]::UTF8.GetBytes(($proof -join [Environment]::NewLine) + [Environment]::NewLine)
    $receipt = [IO.File]::Open($BeforePackagingReceiptPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $receipt.Write($bytes, 0, $bytes.Length) } finally { $receipt.Dispose() }
}
