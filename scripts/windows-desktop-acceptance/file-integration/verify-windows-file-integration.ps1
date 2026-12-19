#Requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$RepositoryRoot,
  [Parameter(Mandatory)][string]$ReceiveReport,
  [Parameter(Mandatory)][long]$CandidateRunId,
  [Parameter(Mandatory)][int]$CandidateRunAttempt,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$SourceCommit,
  [Parameter(Mandatory)][string]$Receipt,
  [string]$Bun = 'bun'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA' -or
    $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN -or $env:ACTIONS_RUNTIME_TOKEN) {
  throw 'Use pwsh -STA in the disposable manual Windows runner job, without repository tokens'
}
$runnerPath = Get-Item -LiteralPath $env:RUNNER_TEMP
if (!$runnerPath.PSIsContainer -or ($runnerPath.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Expected a normal disposable runner temp directory'
}
$receiptPath = [IO.Path]::GetFullPath($Receipt)
if ([IO.Path]::GetDirectoryName($receiptPath) -ine [IO.Path]::TrimEndingDirectorySeparator($runnerPath.FullName)) {
  throw 'Place the new fixture receipt directly in RUNNER_TEMP'
}
$repo = (Get-Item -LiteralPath $RepositoryRoot).FullName
$runtime = (Get-Command $Bun -CommandType Application).Source
$attested = Get-Content -LiteralPath $ReceiveReport -Raw | ConvertFrom-Json -AsHashtable
$v = $attested['installation']['verified']
$setup = Get-Item -LiteralPath $attested['installation']['installer']
if ($CandidateRunId -le 0 -or $CandidateRunAttempt -le 0 -or
    $attested['runId'] -ne $CandidateRunId -or $v['runId'] -ne $CandidateRunId -or
    $v['runAttempt'] -ne $CandidateRunAttempt -or
    $attested['sourceCommit'] -cne $SourceCommit -or $v['sourceCommit'] -cne $SourceCommit -or
    $v['platform'] -cne 'windows-x64' -or $v['sha256'] -cnotmatch '^[0-9a-f]{64}$' -or
    $v['receiptSha256'] -cnotmatch '^[0-9a-f]{64}$' -or $v['version'] -cnotmatch '^\d+\.\d+\.\d+$' -or
    $v['file'] -cne $setup.Name -or $v['bytes'] -ne $setup.Length -or
    $setup.PSIsContainer -or ($setup.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Candidate is not the attested Windows installation input'
}
. (Join-Path $repo 'scripts/windows-notes-restart-platform.ps1')
Add-Type -Path (Join-Path $PSScriptRoot 'shell-context.cs')

$localData = [Environment]::GetFolderPath('LocalApplicationData')
$normalData = Join-Path $localData 'zicode'
$root = Join-Path $localData ('Studio Shell 验收 ' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $root 'Installed Studio 工作台'
$exe = Join-Path $install 'zicode-studio-desktop.exe'
$uninstaller = Join-Path $install 'uninstall.exe'
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\ZiCode Studio Desktop'
$classes = 'Software\Classes'
$capabilities = 'Software\ZiCodeStudio\DesktopFileIntegration\Capabilities'
$appId = 'ZiCode Studio Desktop File Integration'
$token = [guid]::NewGuid().ToString('N').Substring(0, 12)
$report = [ordered]@{
  schemaVersion=1; status='failed'; stage='preflight'; sourceCommit=$SourceCommit
  candidateRunId=$CandidateRunId; candidateRunAttempt=$CandidateRunAttempt; installerSha256=$v.sha256
  legacyShellMenuByWin32=$false; windows11FirstLevel=$false; defaultChangedViaSettings=$false
  scenarios=[Collections.Generic.List[object]]::new()
  defaultChecks=[Collections.Generic.List[object]]::new()
}
$matrix = @(
  @('.html', 'web-file', 'html'),
  @('.htm', 'web-file', 'html'),
  @('.url', 'web-shortcut', 'browser-address'),
  @('.pdf', 'pdf', 'pdf'),
  @('.txt', 'notes-text', 'notes-cancel'),
  @('.md', 'notes-text', 'notes-cancel'),
  @('.markdown', 'notes-text', 'notes-cancel'),
  @('.zicode-notes', 'notes-backup', 'notes-confirm')
)
$candidates = @{
  'http'='ZiCodeStudio.WebUrl'; 'https'='ZiCodeStudio.WebUrl'; '.url'='ZiCodeStudio.InternetShortcut'
  '.pdf'='ZiCodeStudio.Pdf'; '.txt'='ZiCodeStudio.NotesText'; '.md'='ZiCodeStudio.NotesText'
  '.markdown'='ZiCodeStudio.NotesText'; '.zicode-notes'='ZiCodeStudio.NotesBackup'
}
$types = @($candidates.Keys) + @('.html', '.htm', '.json')

function Read-Value([string]$Path, [string]$Name, [Microsoft.Win32.RegistryKey]$Registry = [Microsoft.Win32.Registry]::CurrentUser) {
  $key = $Registry.OpenSubKey($Path)
  if (!$key) { return }
  try { return $key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
  finally { $key.Dispose() }
}
function Has-Key([string]$Path) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Path)
  if (!$key) { return $false }
  $key.Dispose()
  return $true
}
function Assert-Candidates([bool]$Enabled) {
  $pointer = Read-Value 'Software\RegisteredApplications' $appId
  if (($Enabled -and $pointer -cne $capabilities) -or (!$Enabled -and $null -ne $pointer)) {
    throw 'Unexpected Default Apps application pointer'
  }
  foreach ($type in $candidates.Keys) {
    $progId = $candidates[$type]
    $category = if ($type.StartsWith('.')) { 'FileAssociations' } else { 'URLAssociations' }
    $mapped = Read-Value "$capabilities\$category" $type
    if (($Enabled -and $mapped -cne $progId) -or (!$Enabled -and ($null -ne $mapped -or (Has-Key "$classes\$progId")))) {
      throw "Unexpected candidate association mapping for $type"
    }
    if ($type.StartsWith('.')) {
      $openWithKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("$classes\$type\OpenWithProgids")
      try {
        $hasCandidateValue = $null -ne $openWithKey -and $openWithKey.GetValueNames() -icontains $progId
        if ($hasCandidateValue -ne $Enabled) { throw "Unexpected Open with candidate value for $type" }
      } finally { if ($openWithKey) { $openWithKey.Dispose() } }
    }
    if ($Enabled) {
      $command = Read-Value "$classes\$progId\shell\open\command" ''
      if (!$command -or !$command.StartsWith('"' + $exe + '" --open-associated ', [StringComparison]::OrdinalIgnoreCase) -or
          !$command.EndsWith(' "%1"', [StringComparison]::Ordinal)) { throw "Unexpected activation command for $type" }
    }
  }
  foreach ($unsupported in '.json', '.html', '.htm') {
    if ($null -ne (Read-Value "$capabilities\FileAssociations" $unsupported)) {
      throw "Unexpected default candidacy for $unsupported"
    }
  }
}
function Read-ChoiceTree([Microsoft.Win32.RegistryKey]$Key) {
  $state = [ordered]@{ values=[ordered]@{}; children=[ordered]@{} }
  foreach ($name in $Key.GetValueNames() | Sort-Object -CaseSensitive) {
    $state['values'][$name] = [ordered]@{
      kind=[string]$Key.GetValueKind($name)
      value=$Key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    }
  }
  foreach ($name in $Key.GetSubKeyNames() | Sort-Object -CaseSensitive) {
    $child = $Key.OpenSubKey($name)
    if (!$child) { throw 'User default registry data changed during the read' }
    try { $state['children'][$name] = Read-ChoiceTree $child } finally { $child.Dispose() }
  }
  return $state
}
function Get-ChoiceFingerprint([string]$Path) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Path)
  if (!$key) { return $null }
  try { $bytes = [Text.Encoding]::UTF8.GetBytes((Read-ChoiceTree $key | ConvertTo-Json -Depth 16 -Compress)) }
  finally { $key.Dispose() }
  return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
}
function Get-Defaults {
  $result = [ordered]@{}
  foreach ($type in $types) {
    $owner = if ($type.StartsWith('.')) {
      "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$type"
    } else {
      "Software\Microsoft\Windows\Shell\Associations\UrlAssociations\$type"
    }
    $result[$type] = [ordered]@{
      effective=[StudioShell1421]::Default($type)
      userClassDefault=Read-Value "$classes\$type" ''
      mergedClassDefault=Read-Value $type '' ([Microsoft.Win32.Registry]::ClassesRoot)
      userChoice=Get-ChoiceFingerprint "$owner\UserChoice"
      userChoiceLatest=Get-ChoiceFingerprint "$owner\UserChoiceLatest"
    }
  }
  return $result
}
function Confirm-PreservedDefault($Before, $After, [string]$Type, [string]$Candidate, [bool]$AllowInference) {
  foreach ($field in 'userClassDefault', 'mergedClassDefault', 'userChoice', 'userChoiceLatest') {
    if ($Before[$field] -cne $After[$field]) { throw "Windows default registry selection changed for $Type ($field)" }
  }
  if ($Before.effective -ceq $After.effective) { return $false }
  # Explorer can infer the sole Open With candidate for a previously unassigned extension.
  # This is only allowed while that exact ProgID is registered. Disable and uninstall must restore the original lookup.
  if ($AllowInference -and $Type.StartsWith('.') -and $Candidate -and $After.effective -ceq $Candidate -and
      $Before.effective -cin @('Unknown', 'unassigned') -and
      [string]::IsNullOrEmpty($Before.userClassDefault) -and [string]::IsNullOrEmpty($Before.mergedClassDefault) -and
      $null -eq $Before.userChoice -and $null -eq $Before.userChoiceLatest) { return $true }
  throw "Effective default handler changed for ${Type}: '$($Before.effective)' to '$($After.effective)'"
}
function Assert-Defaults([string]$Stage, [switch]$AllowInference) {
  $actual = Get-Defaults
  $inferred = [Collections.Generic.List[string]]::new()
  $report.defaultChecks.Add([ordered]@{ stage=$Stage; actual=$actual; inferredCandidates=$inferred })
  foreach ($type in $types) {
    if (Confirm-PreservedDefault $baseline[$type] $actual[$type] $type $candidates[$type] ([bool]$AllowInference)) {
      $inferred.Add($type)
    }
  }
}
function Wait-Condition([scriptblock]$Condition, [string]$Failure, [int]$Duration = 10) {
  $deadline = [DateTime]::UtcNow.AddSeconds($Duration)
  do {
    $result = & $Condition
    if ($result) { return $result }
    Start-Sleep -Milliseconds 175
  } while ([DateTime]::UtcNow -lt $deadline)
  throw $Failure
}
function Run-Setup([string]$File, [string]$Arguments) {
  $process = Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru
  try {
    if (!$process.WaitForExit(125000)) {
      $process.Kill($true)
      [void]$process.WaitForExit(3000)
      throw 'Owned installer did not exit'
    }
    if ($process.ExitCode) { throw "Owned installer exit $($process.ExitCode)" }
  } finally { $process.Dispose() }
}
$primaryShellPath = $null
function Invoke-Web([string]$Phase, [hashtable]$InputData = @{}) {
  if ($primaryShellPath) {
    $InputData = $InputData.Clone()
    $InputData.primaryShellPath = $primaryShellPath
  }
  $output = & $runtime (Join-Path $PSScriptRoot 'webview-probe.mjs') $repo $debugger.AbsoluteUri $origin.AbsoluteUri $Phase ($InputData | ConvertTo-Json -Compress)
  if ($LASTEXITCODE -ne 0) { throw "Installed WebView probe failed at $Phase" }
  $proof = $output | ConvertFrom-Json -AsHashtable
  if ($proof.Contains('registrationFailure')) {
    $failure = $proof.registrationFailure
    throw "Installed Studio $($failure.group)/$($failure.surface) registration rejected: $($failure.detail)"
  }
  return $proof
}
function Set-Registrations([string]$Surface, [bool]$Enabled) {
  $expected = if ($Enabled) { 'enabled' } else { 'disabled' }
  $states = [ordered]@{}
  foreach ($group in 'browser','pdf','notes-backup','notes-text') {
    $key = "$group/$Surface"
    try {
      $proof = Invoke-Web 'registrations' @{ group=$group; surface=$Surface; enabled=$Enabled }
      $state = if ($proof.Contains('states')) { $proof.states[$key] }
      if ($null -eq $state -or $proof.states.Count -ne 1 -or !$state.supported -or $state.state -cne $expected) {
        throw "Installed settings did not report $key as $expected"
      }
      $states[$key] = $state
    } catch {
      $report.registrationFailure = [ordered]@{
        group=$group; surface=$Surface; enabled=$Enabled; completed=$states; detail=$_.Exception.Message
      }
      throw
    }
  }
  $report.scenarios.Add(@{ surface=$Surface; enabled=$Enabled; states=$states })
}
function Write-Pdf([string]$Path) {
  $separator = [string][char]10
  $document = '%PDF-1.4' + $separator
  $objects = @(
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 360] /Contents 4 0 R >>',
    (@('<< /Length 0 >>', 'stream', 'endstream') -join $separator)
  )
  $positions = for ($i=0; $i -lt $objects.Count; $i++) {
    $document.Length
    $document += @("$($i+1) 0 obj", $objects[$i], 'endobj', '') -join $separator
  }
  $xref = $document.Length
  $document += @('xref', '0 5', '0000000000 65535 f ', '') -join $separator
  foreach ($position in $positions) { $document += ('{0:0000000000} 00000 n ' -f $position) + $separator }
  $document += @('trailer', '<< /Size 5 /Root 1 0 R >>', 'startxref', "$xref", '%%EOF', '') -join $separator
  [IO.File]::WriteAllText($Path, $document, [Text.Encoding]::ASCII)
}
function New-Fixture([string[]]$Row) {
  $extension, $verb, $phase = $Row
  $name = "关联验收 $token$extension"
  $path = Join-Path $root $name
  $base = [IO.Path]::GetFileNameWithoutExtension($name)
  $data = @{ name=$name; mark=$token; importTitle="$base (Imported)" }
  switch ($phase) {
    'html' {
      $data.source = "<h1>本地预览</h1><p><strong>$token</strong></p><a href='#local'>链接</a><script>document.documentElement.dataset.shellProof='$token'</script>"
      [IO.File]::WriteAllText($path, $data.source)
    }
    'browser-address' {
      $data.url = "https://studio-association.example/$token"
      [IO.File]::WriteAllLines($path, @('[InternetShortcut]', "URL=$($data.url)"))
    }
    'pdf' { Write-Pdf $path }
    'notes-confirm' {
      $date = '2026-01-01T00:00:00Z'
      $bookId = [guid]::NewGuid().ToString()
      $export = @{ schemaVersion=1; exportedAt=$date; notebook=@{
        id=$bookId; title=$base; createdAt=$date; updatedAt=$date; noteCount=1
      }; notes=@(@{ id=[guid]::NewGuid().ToString(); notebookId=$bookId; title="Shell proof $token"; createdAt=$date;
        updatedAt=$date; tags=@(); version='fixture'; content="Shell proof $token" }); attachments=@() }
      [IO.File]::WriteAllText($path, ($export | ConvertTo-Json -Depth 10 -Compress))
    }
    default { [IO.File]::WriteAllText($path, "Shell proof $token") }
  }
  return @{ path=$path; verb="ZiCodeStudio.$verb"; phase=$phase; data=$data }
}
function Find-Verb([string[]]$Paths, [string]$Verb, [bool]$Invoke = $false) {
  return [StudioShell1421]::Find($Paths, $Verb, $Invoke)
}
function Read-ShortcutVerbState([string]$Path) {
  $verbs = @([StudioShell1421]::Describe(@($Path)) | ForEach-Object { $_.UnicodeVerb; $_.AnsiVerb })
  return @($verbs | Where-Object { $_ -in 'open', 'print' } | Sort-Object -Unique)
}
function Read-ShortcutCommandState([Microsoft.Win32.RegistryKey]$Merged) {
  return @(foreach ($id in 'InternetShortcut','IE.AssocFile.URL') {
    foreach ($verbName in 'open','print') {
      [ordered]@{ class=$id; verb=$verbName; command=Read-Value "$id\shell\$verbName\command" '' $Merged }
    }
  })
}
function Test-ShortcutMenuClass(
  [hashtable]$Shortcut,
  [string[]]$OtherPaths,
  [string]$ClassId,
  [System.Collections.Specialized.OrderedDictionary]$Result
) {
  # Called only after this script verifies the attested disposable runner and owns its installation.
  if (!$ownedInstall -or $ClassId -cnotin @('*','InternetShortcut','IE.AssocFile.URL') -or
      [IO.Path]::GetExtension($Shortcut.path) -ine '.url' -or $OtherPaths.Count -ne 2 -or
      (($OtherPaths | ForEach-Object { [IO.Path]::GetExtension($_) } | Sort-Object) -join ',') -cne '.html,.txt') {
    throw 'Invalid disposable shortcut class experiment'
  }
  foreach ($file in @($Shortcut.path) + $OtherPaths) {
    $item = Get-Item -LiteralPath $file
    if ($item.PSIsContainer -or $item.DirectoryName -ine $root -or $item.BaseName -cne "关联验收 $token" -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'Shortcut experiment requires files created in the owned fixture directory'
    }
  }
  $verb = 'ZiCodeStudio.ShortcutProbe-' + [guid]::NewGuid().ToString('N')
  $user = [Microsoft.Win32.Registry]::CurrentUser
  $merged = [Microsoft.Win32.Registry]::ClassesRoot
  $mergedClass = $merged.OpenSubKey($ClassId)
  if (!$mergedClass) { $Result.skipped = 'class-absent'; return }
  $mergedClass.Dispose()
  $relative = "$ClassId\shell\$verb"
  $class = "$classes\$ClassId"
  $shell = "$class\shell"
  $path = "$classes\$relative"
  $classExisted = Has-Key $class
  $shellExisted = Has-Key $shell
  $mergedProbe = $merged.OpenSubKey($relative)
  if ($mergedProbe) { $mergedProbe.Dispose(); throw 'Unexpected pre-existing merged shortcut probe' }
  if (Has-Key $path) { throw 'Unexpected pre-existing per-user shortcut probe' }
  $before = Get-Defaults | ConvertTo-Json -Depth 5 -Compress
  $Result.originalVerbs = @(Read-ShortcutVerbState $Shortcut.path)
  # Keep command text in memory only. The receipt reports equality without exposing values.
  $beforeCommands = Read-ShortcutCommandState $merged | ConvertTo-Json -Compress -AsArray
  $key = $null
  $command = $null
  try {
    $key = $user.CreateSubKey($path)
    $key.SetValue('MUIVerb', $verb)
    if ($ClassId -ceq '*') { $key.SetValue('AppliesTo', 'System.FileExtension:=".url"') }
    $key.SetValue('MultiSelectModel', 'Single')
    $command = $key.CreateSubKey('command')
    $command.SetValue('', ('"{0}" --open-associated web-shortcut "%1"' -f $exe))
    $command.Close()
    $command = $null
    $key.Close()
    $key = $null
    [StudioShell1421]::RefreshAssociations()
    $Result.shortcutVisible = [bool](Find-Verb @($Shortcut.path) $verb)
    $Result.shortcutCaptionVisible = @([StudioShell1421]::Describe(@($Shortcut.path)) |
      Where-Object Caption -CEQ $verb).Count -eq 1
    $Result.otherTypes = @(foreach ($other in $OtherPaths) {
      @{ extension=[IO.Path]::GetExtension($other); visible=[bool](Find-Verb @($other) $verb)
        captionVisible=@([StudioShell1421]::Describe(@($other)) | Where-Object Caption -CEQ $verb).Count -gt 0 }
    })
    $activeVerbs = @(Read-ShortcutVerbState $Shortcut.path)
    $Result.missingOriginalVerbs = @($Result.originalVerbs | Where-Object { $_ -notin $activeVerbs })
    $Result.originalOpenAndPrintPresent = $Result.missingOriginalVerbs.Count -eq 0
    $Result.defaultsUnchanged = (Get-Defaults | ConvertTo-Json -Depth 5 -Compress) -ceq $before
    $Result.originalCommandsUnchanged = (Read-ShortcutCommandState $merged | ConvertTo-Json -Compress -AsArray) -ceq $beforeCommands
  } finally {
    if ($command) { $command.Dispose() }
    if ($key) { $key.Dispose() }
    $user.DeleteSubKeyTree($path, $false)
    foreach ($parent in @(@{path=$shell; existed=$shellExisted}, @{path=$class; existed=$classExisted})) {
      if ($parent.existed) { continue }
      $current = $user.OpenSubKey($parent.path)
      if (!$current) { continue }
      try { $empty = !$current.SubKeyCount -and !$current.ValueCount } finally { $current.Dispose() }
      if ($empty) { $user.DeleteSubKey($parent.path, $false) }
    }
    [StudioShell1421]::RefreshAssociations()
    $Result.removed = !(Has-Key $path) -and (Has-Key $shell) -eq $shellExisted -and (Has-Key $class) -eq $classExisted
    foreach ($file in @($Shortcut.path) + $OtherPaths) {
      if ((Find-Verb @($file) $verb) -or
          @([StudioShell1421]::Describe(@($file)) | Where-Object Caption -CEQ $verb).Count) {
        $Result.removed = $false
      }
    }
    $Result.defaultsRestored = (Get-Defaults | ConvertTo-Json -Depth 5 -Compress) -ceq $before
    $restoredVerbs = @(Read-ShortcutVerbState $Shortcut.path)
    $Result.originalVerbsRestored = ($restoredVerbs -join ',') -ceq ($Result.originalVerbs -join ',')
    $Result.originalCommandsRestored = (Read-ShortcutCommandState $merged | ConvertTo-Json -Compress -AsArray) -ceq $beforeCommands
    if (!$Result.removed -or !$Result.defaultsRestored -or !$Result.originalVerbsRestored -or !$Result.originalCommandsRestored) {
      throw 'Shortcut experiment did not restore the original Windows Shell state'
    }
  }
}
function Describe-FileMenu([hashtable]$Fixture, [string]$Executable) {
  $extension = [IO.Path]::GetExtension($Fixture.path)
  $verb = $Fixture.verb
  $entry = $verb.Substring('ZiCodeStudio.'.Length)
  $expected = '"{0}" --open-associated {1} "%1"' -f $Executable, $entry
  $diagnostic = [ordered]@{ extension=$extension; verb=$verb }
  try {
    $effective = [StudioShell1421]::Default($extension)
    $diagnostic.effectiveProgId = $effective
    $diagnostic.extensionProgId = Read-Value $extension '' ([Microsoft.Win32.Registry]::ClassesRoot)
    $diagnostic.registration = @(foreach ($class in @("SystemFileAssociations\$extension", $effective, $diagnostic.extensionProgId) | Select-Object -Unique) {
      if (!$class) { continue }
      $path = "$class\shell\$verb"
      $mergedView = [Microsoft.Win32.Registry]::ClassesRoot
      @{
        class=$class
        userCaption=Read-Value "$classes\$path" 'MUIVerb'
        mergedCaption=Read-Value $path 'MUIVerb' $mergedView
        userCommandMatches=(Read-Value "$classes\$path\command" '') -ieq $expected
        mergedCommandMatches=(Read-Value "$path\command" '' $mergedView) -ieq $expected
      }
    })
    $commandMatches = $false
    $diagnostic.associationStatus = [StudioShell1421]::AssociationCommandStatus($extension, $verb, $expected, [ref]$commandMatches)
    $diagnostic.associationCommandMatches = $commandMatches
  } catch {
    $diagnostic.registrationError = $_.Exception.Message
  }
  try {
    $diagnostic.items = @([StudioShell1421]::Describe(@($Fixture.path)))
  } catch {
    $diagnostic.menuError = $_.Exception.Message
  }
  return $diagnostic
}
$client = $null
$app = $null
$ownedInstall = $false
$fixtures = @()
$receiptHandle = [IO.File]::Open($receiptPath, 'CreateNew', 'Write', 'None')
try {
  if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $normalData) -or
      (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.zicode')) -or
      (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.pi/agent')) -or
      (Test-Path -LiteralPath (Join-Path $localData 'com.zicode.studio.desktop')) -or
      (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'com.zicode.studio.desktop')) -or
      (Test-Path -LiteralPath "HKCU:\$uninstallKey") -or (Test-Path -LiteralPath "HKLM:\$uninstallKey") -or
      (Get-Process zicode-studio-desktop -ErrorAction SilentlyContinue)) { throw 'Expected a fresh disposable Windows profile' }
  Assert-Candidates $false
  $baseline = Get-Defaults
  $report.defaultsBefore = [ordered]@{}
  foreach ($type in $types) { $report.defaultsBefore[$type] = $baseline[$type].effective }
  $report.defaultChecks.Add([ordered]@{ stage='preflight'; actual=$baseline; inferredCandidates=@() })
  [void][IO.Directory]::CreateDirectory($root)

  $report.stage = 'install-verified-candidate'
  $lock = [IO.File]::Open($setup.FullName, 'Open', 'Read', 'Read')
  try {
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($lock)) -ine $v.sha256) {
      throw 'Installer digest changed since verification'
    }
    Run-Setup $setup.FullName "/S /NS /D=$install"
  } finally { $lock.Dispose() }
  $location = Read-Value $uninstallKey 'InstallLocation'
  if (!$location -or $location.Trim('"') -ine $install -or
      (Read-Value $uninstallKey 'MainBinaryName') -cne 'zicode-studio-desktop.exe' -or
      !(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $uninstaller -PathType Leaf)) {
    throw 'Unexpected NSIS installation ownership'
  }
  $ownedInstall = $true
  if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -notin @($v.version, "$($v.version).0")) {
    throw 'Installed binary version is not the verified candidate version'
  }
  $report.executableSha256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
  $client = New-NotesLoopbackClient
  $launch = [Diagnostics.ProcessStartInfo]::new($exe)
  $launch.UseShellExecute = $false
  $launch.WorkingDirectory = $install
  $launch.Environment['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1'
  # Shell and Studio must be on the same desktop for single-instance WM_COPYDATA.
  $app = [Diagnostics.Process]::Start($launch)
  $origin = Wait-Condition { $app.Refresh(); if ($app.HasExited -or $app.Path -ine $exe) { throw 'Installed Studio process changed' }; Find-InstalledStartupHost $app $client } 'Missing owned Studio Host' 65
  $debugger = Wait-Condition { Find-InstalledWebViewDebugger $normalData 'webview' } 'Missing loopback WebView debugger in the fresh runner profile' 40
  $window = Wait-Condition { $app.Refresh(); if ($app.MainWindowHandle -ne [IntPtr]::Zero -and $app.MainWindowTitle -ceq "ZiCode Studio Desktop") { $app.MainWindowHandle } } 'Studio did not present a window'
  $report.studioPid = $app.Id
  $report.stage = 'enable'
  $initial = Invoke-Web 'startup-registrations'
  if ($initial.states.Count -ne 8 -or @($initial.states.Values | Where-Object { !$_.supported -or $_.state -cne 'disabled' }).Count) {
    throw 'Expected registration disabled after a fresh install'
  }
  if ($initial.workspacePath -cnotmatch '^/app/workspaces/[^/]+/sessions/[^/]+$') {
    throw 'Could not verify the primary Studio route'
  }
  $primaryShellPath = $initial.workspacePath
  $report.primaryShellPath = $primaryShellPath
  $fixtures = @(foreach ($row in $matrix) { New-Fixture $row })
  foreach ($fixture in $fixtures) {
    if (Find-Verb @($fixture.path) $fixture.verb) { throw 'Unexpected Studio association verb before configuration' }
  }
  Set-Registrations 'association' $true
  Assert-Candidates $true
  Assert-Defaults 'association-enabled' -AllowInference
  foreach ($fixture in $fixtures) {
    if (Find-Verb @($fixture.path) $fixture.verb) { throw 'Candidate registration also enabled the context menu' }
  }
  Set-Registrations 'contextMenu' $true
  $report.stage = 'shell-verbs'
  foreach ($fixture in $fixtures) {
    $caption = Find-Verb @($fixture.path) $fixture.verb $true
    if (!$caption) {
      $report.menuDiagnostic = Describe-FileMenu $fixture $exe
      if ($fixture.verb -ceq 'ZiCodeStudio.web-shortcut') {
        $negative = @($fixtures | Where-Object { [IO.Path]::GetExtension($_.path) -in '.html', '.txt' } | ForEach-Object path)
        $report.shortcutClassCompatibility = @()
        foreach ($classId in '*','InternetShortcut','IE.AssocFile.URL') {
          $proof = [ordered]@{ class=$classId }
          $report.shortcutClassCompatibility += ,$proof
          try { Test-ShortcutMenuClass $fixture $negative $classId $proof }
          catch { $proof.failed = $_.Exception.Message; break }
        }
      }
      throw "Shell did not enumerate $($fixture.verb) for $($fixture.data.name)"
    }
    $observation = Invoke-Web $fixture.phase $fixture.data
    if ($app.HasExited) { throw 'Shell activation lost the primary installed process' }
    $report.scenarios.Add(@{ shellVerb=$fixture.verb; shellCaption=$caption; probe=$observation })
  }
  $report.legacyShellMenuByWin32 = $true

  # The restored synthetic backup provides an independently verified existing notebook and note.
  $backup = $fixtures | Where-Object phase -CEQ 'notes-confirm'
  $appendName = "追加验收 $token.md"
  $appendPath = Join-Path $root $appendName
  $appendTitle = "Shell append $token"
  $appendBody = "New distinct Shell note body $token"
  [IO.File]::WriteAllLines($appendPath, @('---', "title: $appendTitle", '---', '', $appendBody))
  $appendCaption = Find-Verb @($appendPath) 'ZiCodeStudio.notes-text' $true
  if (!$appendCaption) { throw 'The Shell did not offer the Markdown append activation' }
  $append = Invoke-Web 'notes-append' @{
    name=$appendName; targetNotebook=$backup.data.importTitle
    previousTitle="Shell proof $token"; previousBody="Shell proof $token"
    appendTitle=$appendTitle; appendBody="`n$appendBody`n"
  }
  if ($app.HasExited) { throw 'Markdown append lost the primary installed process' }
  $report.scenarios.Add(@{ shellVerb='ZiCodeStudio.notes-text'; shellCaption=$appendCaption; append=$append })

  $json = Join-Path $root 'unrelated.json'
  [IO.File]::WriteAllText($json, '{"synthetic":true}')
  if (Find-Verb @($json) 'ZiCodeStudio.notes-backup') { throw 'Unrelated JSON exposed a Studio backup verb' }
  $txt = ($fixtures | Where-Object { $_.path.EndsWith('.txt') }).path
  $secondTxt = Join-Path $root '另一份.txt'
  [IO.File]::WriteAllText($secondTxt, 'synthetic second selection')
  if (Find-Verb @($txt, $secondTxt) 'ZiCodeStudio.notes-text') { throw 'Single-file import was offered for multiple items' }
  $report.scenarios.Add(@{ unrelatedJsonSkipped=$true; directMultiSelectSkipped=$true })

  $report.stage = 'close-and-reopen'
  # The Explorer verb opens and then reuses the tools workspace, not the primary window.
  $explorerTitle = 'ZiCode Studio Desktop · 工具 · .zicode'
  $explorerWindow = Wait-Condition {
    $handle = [StudioShell1421]::VisibleOwnedWindow([uint32]$app.Id, $explorerTitle)
    if ($handle -ne [IntPtr]::Zero -and $handle -ne $window) { $handle }
  } 'Explorer did not open a separate owned tools window'
  [void](Invoke-Web 'window-close')
  [void](Wait-Condition { ![StudioShell1421]::IsWindowVisible($explorerWindow) -and !$app.HasExited } 'Close did not hide the Explorer tools window')
  [void](Find-Verb @($fixtures[0].path) $fixtures[0].verb $true)
  [void](Invoke-Web 'html' $fixtures[0].data)
  [void](Wait-Condition {
    !$app.HasExited -and [StudioShell1421]::VisibleOwnedWindow([uint32]$app.Id, $explorerTitle) -eq $explorerWindow
  } 'Explorer launch did not restore the same tools window')
  $report.sameWindowRestored = $true

  $report.stage = 'disable'
  Set-Registrations 'association' $false
  Assert-Candidates $false
  Assert-Defaults 'association-disabled-with-menu'
  foreach ($fixture in $fixtures) {
    if (!(Find-Verb @($fixture.path) $fixture.verb)) { throw 'Disabling the default app candidate removed an independent context menu entry' }
  }
  Set-Registrations 'association' $true
  Set-Registrations 'contextMenu' $false
  Assert-Candidates $true
  Assert-Defaults 'association-enabled-without-menu' -AllowInference
  foreach ($fixture in $fixtures) {
    if (Find-Verb @($fixture.path) $fixture.verb) { throw 'Studio verb remained after disabling context menu' }
  }
  Set-Registrations 'association' $false
  Assert-Candidates $false
  Assert-Defaults 'both-disabled'
  Set-Registrations 'association' $true
  Set-Registrations 'contextMenu' $true
  Assert-Candidates $true
  Assert-Defaults 'before-uninstall' -AllowInference
  $report.stage = 'uninstall'
  $report.status = 'passed'
} catch {
  $report.error = $_.Exception.Message
} finally {
  try {
    if ($client) { $client.Dispose() }
    if ($app) {
      try {
        if (!$app.HasExited) {
          if ($app.Path -ine $exe) { throw 'Refusing to stop an unrelated process' }
          $app.Kill($true)
          if (!$app.WaitForExit(10000)) { throw 'Owned Studio did not stop' }
        }
      } finally { $app.Dispose() }
    }
    if ($ownedInstall) {
      Run-Setup $uninstaller "/S _?=$install"
      if (Test-Path -LiteralPath "HKCU:\$uninstallKey") { throw 'NSIS did not remove its owned installation' }
      Assert-Candidates $false
      Assert-Defaults 'after-uninstall'
      if (Test-Path -LiteralPath $exe) { throw 'NSIS did not remove the installed executable' }
      foreach ($row in $matrix) {
        $logical = "$classes\SystemFileAssociations\$($row[0])\shell\ZiCodeStudio.$($row[1])"
        if (Has-Key $logical) { throw "Owned Explorer registration remained after uninstall: $($row[0])" }
      }
      foreach ($fixture in $fixtures) {
        if (Find-Verb @($fixture.path) $fixture.verb) { throw 'The real Shell still offers the removed Studio command after uninstall' }
      }
      $report.uninstallRemovedAssociations = $true
    }
  } catch {
    $report.status = 'failed'
    $report.cleanupError = $_.Exception.Message
  } finally {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Depth 8) + [Environment]::NewLine)
    $receiptHandle.Write($bytes, 0, $bytes.Length)
    $receiptHandle.Dispose()
  }
}
if ($report.status -cne 'passed') { throw "Windows file integration acceptance failed at $($report.stage); see $Receipt" }
Write-Output "Windows file integration acceptance passed: $Receipt"
