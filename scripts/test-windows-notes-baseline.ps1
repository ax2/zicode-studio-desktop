#Requires -Version 7.4
# Diagnose startup on a disposable runner. This never certifies a migration or candidate.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
  throw 'Baseline diagnostics require a disposable hosted Windows runner without repository tokens'
}

. "$PSScriptRoot/windows-notes-restart-platform.ps1"
# Use the exact same baseline pins and NSIS payload checks as the migration workflow.
$source = [Management.Automation.Language.Parser]::ParseFile(
  "$PSScriptRoot/verify-windows-candidate-notes.ps1", [ref]$parseTokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'Cannot parse the Notes candidate verifier' }
foreach ($helper in 'Get-NotesBaseline','Get-OrdinaryNotesPackageFile','Expand-NotesCandidate') {
  $definition = $source.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $helper
  }, $false)
  if (!$definition) { throw "Missing baseline helper: $helper" }
  . ([scriptblock]::Create($definition.Extent.Text))
}

$baseline = Get-NotesBaseline '0.8.0'
$root = [IO.Directory]::CreateTempSubdirectory('studio-notes-restart-').FullName
$installer = Join-Path $root 'baseline.exe'
$diagnostic = Join-Path $root 'webview.log'
$desktop = [IntPtr]::Zero
$client = $null
$run = $null
$record = [ordered]@{ version=$baseline.version; status='failed' }
try {
  curl.exe --fail --silent --show-error --retry 2 --max-time 300 --location --proto '=https' --proto-redir '=https' --output $installer $baseline.url
  if ($LASTEXITCODE -or (Get-OrdinaryNotesPackageFile $installer).Length -ne $baseline.bytes -or
      (Get-FileHash $installer).Hash -ine $baseline.sha256) { throw 'Baseline installer mismatch' }
  $package = Expand-NotesCandidate (Get-Command 7z.exe -CommandType Application).Source $installer (Join-Path $root 'runtime')
  if ($package.executableSha256 -cne $baseline.executableSha256) { throw 'Baseline executable mismatch' }
  $name = 'StudioNotes-' + [guid]::NewGuid().ToString('N')
  $desktop = [Issue64Gui]::CreateDesktop($name,[IntPtr]::Zero,[IntPtr]::Zero,0,0x1ff,[IntPtr]::Zero)
  if ($desktop -eq [IntPtr]::Zero) { throw 'Could not create the private desktop' }
  $client = New-NotesLoopbackClient
  $profile = Join-Path $root 'profile'
  $environment = Get-NotesCandidateEnvironment $root | ForEach-Object {
    if ($_ -like 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=*') { $_ + ' --enable-logging --log-file="' + $diagnostic + '"' }
    else { $_ }
  }
  $run = [StudioNotesCandidateProcess]::StartNotes($package.executable, $profile,
    (Split-Path $package.executable), $name, $environment)
  $record.initialRestrictedLevel = $run.InitialRestrictedLevel
  $record.launchLevel = $run.LaunchLevel
  $run.ObserveChildren()
  $record.runnerAdministrator = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $null = Wait-NotesCandidateEndpoints $run $package $desktop $profile $client $record
  $record.status = 'verified'
} finally {
  if ($client) { $client.Dispose() }
  try {
    if ($run) {
      $record.sampledChildren = $run.FinishObservation()
      $record.totalJobProcesses = $run.TotalProcesses()
      $record.jobProcessesBeforeClose = $run.ActiveProcesses()
      $record.ownedProcessesRemaining = $run.Stop($desktop)
      if ($record.ownedProcessesRemaining) { throw 'Baseline Job did not stop' }
    }
  } finally {
    if ($run) { $run.Dispose() }
    if ($desktop -ne [IntPtr]::Zero) { $record.privateDesktopClosed = [Issue64Gui]::CloseDesktop($desktop) }
    # Only classify error source files from the disposable baseline. Never export log text.
    if (Test-Path -LiteralPath $diagnostic -PathType Leaf) {
      $failures = @(Get-Content -LiteralPath $diagnostic -Tail 400 | Where-Object { $_ -match ':(?:ERROR|FATAL):' })
      $record.categories = @('sandbox','denied','access','crash','elevat','admin','desktop','profile','integrity','GPU','permission','job','process','token','policy','directory' |
        Where-Object { $failures -match $_ })
      $record.codes = @([regex]::Matches(($failures -join ' '), '\b0x[0-9a-fA-F]{8}\b') | ForEach-Object Value | Sort-Object -Unique)
      $record.errorSources = @($failures | ForEach-Object {
        if ($_ -match ':(?:ERROR|FATAL):(?:[\w\\/.-]+[\\/])?([a-z0-9_]+\.cc)\((\d+)\)') { $Matches[1] + ':' + $Matches[2] }
      } | Sort-Object -Unique)
    }
    $record | ConvertTo-Json -Depth 5
  }
  Remove-NotesCandidateFiles $root
  if ($desktop -ne [IntPtr]::Zero -and !$record.privateDesktopClosed) { throw 'Private desktop did not close' }
}
