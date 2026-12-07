#Requires -Version 7.4
<#
.SYNOPSIS
Records and checks an opt-in Windows signing trial without signing or installing artifacts.
.DESCRIPTION
Record the application's signature in the bundler's signing callback after the
approved signer succeeds and before the callback returns. After installation,
provide that record and the trusted installer runtime receipt from the same
trial. The final installer is independently verified against the same pin.
#>
[CmdletBinding(DefaultParameterSetName='BeforePackaging')]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$PublisherCertificateSha256,
    [Parameter(Mandatory,ParameterSetName='BeforePackaging')][string]$ApplicationPath,
    [Parameter(Mandatory,ParameterSetName='AfterInstall')][string]$InstallerPath,
    [Parameter(Mandatory,ParameterSetName='AfterInstall')][string]$BeforePackagingReceiptPath,
    [Parameter(Mandatory,ParameterSetName='AfterInstall')][string]$InstallationReceiptPath
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'The Windows signing trial requires Windows.' }
$pin = $PublisherCertificateSha256.ToLowerInvariant()
$verify = Join-Path $PSScriptRoot 'verify-windows-release-signatures.ps1'

function Test-SameSignature($Expected, $Observed) {
    if (!$Observed) { return $false }
    foreach ($key in 'role','bytes','sha256','windowsAuthenticode','publisherCertificateSha256') {
        if ($Expected[$key] -cne $Observed[$key]) { return $false }
    }
    return $Expected.timestamp.type -ceq $Observed.timestamp.type -and
        $Expected.timestamp.certificateSha256 -ceq $Observed.timestamp.certificateSha256 -and
        [DateTimeOffset]$Expected.timestamp.timeUtc -eq [DateTimeOffset]$Observed.timestamp.timeUtc
}

if ($PSCmdlet.ParameterSetName -eq 'BeforePackaging') {
    $proof = & $verify -ApplicationPath $ApplicationPath -PublisherCertificateSha256 $pin |
        ConvertFrom-Json -AsHashtable
    [ordered]@{ schemaVersion=1; testOnly=$true; phase='beforePackaging';
        publisherCertificateSha256=$pin; application=$proof.artifacts[0] } | ConvertTo-Json -Depth 5
    return
}

$before = Get-Content -LiteralPath $BeforePackagingReceiptPath -Raw | ConvertFrom-Json -AsHashtable
$application = $before.application
if ($before.schemaVersion -ne 1 -or $before.testOnly -isnot [bool] -or !$before.testOnly -or
    $before.phase -cne 'beforePackaging' -or $before.publisherCertificateSha256 -cne $pin -or
    $application.role -cne 'application' -or $application.publisherCertificateSha256 -cne $pin -or
    $application.windowsAuthenticode -cne 'Valid' -or $application.sha256 -cnotmatch '^[a-f0-9]{64}$' -or
    $application.bytes -le 0 -or $application.timestamp.type -cne 'RFC3161' -or
    $application.timestamp.certificateSha256 -cnotmatch '^[a-f0-9]{64}$' -or !$application.timestamp.timeUtc) {
    throw 'The before-packaging receipt does not attest an application with the approved publisher.'
}
$installation = Get-Content -LiteralPath $InstallationReceiptPath -Raw | ConvertFrom-Json -AsHashtable
if ($installation.schemaVersion -ne 1 -or $installation.cases.cleanInstall.status -cne 'passed' -or
    $installation.cases.installerSignature.status -cne 'passed' -or
    $installation.cases.installedExecutableSignature.status -cne 'passed' -or
    $installation.cases.installedStartup.status -cne 'passed' -or
    ($installation.previousInstallerSha256 -and $installation.cases.upgradeAndData.status -cne 'passed') -or
    $installation.signatures.publisherCertificateSha256 -cne $pin) {
    throw 'The installation receipt lacks a completed signed install and startup with the approved publisher.'
}
$proof = & $verify -InstallerPath $InstallerPath -PublisherCertificateSha256 $pin |
    ConvertFrom-Json -AsHashtable
$installer = $proof.artifacts[0]
if ($installer.sha256 -ceq $application.sha256 -or
    $installer.sha256 -ine $installation.installerSha256 -or $installer.bytes -ne $installation.installerBytes -or
    !(Test-SameSignature $installer $installation.signatures.installer)) {
    throw 'The verified installer does not match the installer used during acceptance.'
}
if (!(Test-SameSignature $application $installation.signatures.application) -or
    $application.sha256 -ine $installation.startup.executableSha256) {
    throw 'The installed and launched application does not match the signed application recorded before packaging.'
}
if ([DateTimeOffset]$installer.timestamp.timeUtc -lt [DateTimeOffset]$application.timestamp.timeUtc) {
    throw 'The authenticated installer timestamp precedes the application timestamp.'
}
[ordered]@{ schemaVersion=1; testOnly=$true; phase='afterInstall';
    publisherCertificateSha256=$pin; installer=$installer; application=$installation.signatures.application;
    startupExecutableSha256=$installation.startup.executableSha256.ToLowerInvariant() } | ConvertTo-Json -Depth 5
