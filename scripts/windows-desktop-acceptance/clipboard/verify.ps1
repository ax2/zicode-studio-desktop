#Requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$RepoRoot,
  [Parameter(Mandatory)][string]$ReceiveReport,
  [Parameter(Mandatory)][long]$CandidateRunId,
  [Parameter(Mandatory)][int]$CandidateRunAttempt,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$SourceCommit,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$Receipt,
  [string]$ArchiveTool = '7z.exe',
  [string]$BunExecutable = 'bun'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:RUNNER_OS -cne 'Windows' -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or !$env:RUNNER_TEMP -or !$env:GITHUB_RUN_ID -or
    $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or
    $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or
    $env:GH_TOKEN -or $env:GITHUB_TOKEN -or $env:ACTIONS_RUNTIME_TOKEN) {
  throw 'Clipboard injection requires a disposable GitHub-hosted Windows runner without repository tokens'
}
if (Get-Process -Name zicode-studio-desktop -ErrorAction SilentlyContinue) {
  throw 'Clipboard verification needs a runner with no existing Studio process'
}
if (![Environment]::Is64BitProcess) { throw 'Clipboard verification needs 64-bit PowerShell' }

$repository = (Get-Item -LiteralPath $RepoRoot).FullName
$checkout = git -C $repository rev-parse --verify HEAD
if ($LASTEXITCODE -ne 0 -or $checkout -cnotmatch '^[0-9a-f]{40}$') { throw 'Could not identify the acceptance harness checkout' }
git -C $repository cat-file -e "${SourceCommit}^{commit}"
if ($LASTEXITCODE -ne 0) { throw 'The approved candidate commit is unavailable' }
$received = Get-Content -LiteralPath $ReceiveReport -Raw | ConvertFrom-Json -AsHashtable
$proof = $received['installation']['verified']
$setup = Get-Item -LiteralPath $received['installation']['installer']
if ($CandidateRunId -le 0 -or $CandidateRunAttempt -le 0 -or
    $received['runId'] -ne $CandidateRunId -or $proof['runId'] -ne $CandidateRunId -or
    $proof['runAttempt'] -ne $CandidateRunAttempt -or
    $received['sourceCommit'] -cne $SourceCommit -or $proof['sourceCommit'] -cne $SourceCommit -or
    $proof['version'] -cne $Version -or $proof['platform'] -cne 'windows-x64' -or
    $proof['file'] -cne $setup.Name -or $proof['bytes'] -ne $setup.Length -or
    $proof['sha256'] -cnotmatch '^[0-9a-f]{64}$' -or $proof['receiptSha256'] -cnotmatch '^[0-9a-f]{64}$' -or
    $setup.PSIsContainer -or ($setup.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Candidate is not the attested Windows installation input'
}
$runnerPath = Get-Item -LiteralPath $env:RUNNER_TEMP
if (!$runnerPath.PSIsContainer -or ($runnerPath.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw 'Expected a normal disposable runner temp directory'
}
$runnerRoot = [IO.Path]::TrimEndingDirectorySeparator($runnerPath.FullName)
$ownedPath = Join-Path $runnerRoot ('clip1422-' + [guid]::NewGuid().ToString('N').Substring(0,12))
$outputPath = [IO.Path]::GetFullPath($Receipt)
if (![IO.Path]::GetDirectoryName($outputPath).Equals($runnerRoot,[StringComparison]::OrdinalIgnoreCase)) {
  throw 'Place the new fixture receipt directly in RUNNER_TEMP'
}
$out = [IO.File]::Open($outputPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
$report = [ordered]@{
  schemaVersion=1; issue=1422; sourceCommit=$SourceCommit; acceptanceCommit=$checkout
  candidateRunId=$CandidateRunId; candidateRunAttempt=$CandidateRunAttempt
  installerSha256=$proof.sha256; result='failed'; stage='candidate-receipt'
}
$root = $null
$fixture = $null
$run = $null
$desktop = [IntPtr]::Zero
$client = $null

function Assert-Clip([bool]$Condition, [string]$Message) {
  if (!$Condition) { throw $Message }
}

try {
  $root = (New-Item -ItemType Directory -Path $ownedPath).FullName
  $installer = $setup.FullName
  $lock = [IO.File]::Open($installer,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($lock)) -ine $proof.sha256) {
      throw 'Installer digest changed since verification'
    }
    $archive = (Get-Command $ArchiveTool -CommandType Application).Source
    $payload = Join-Path $root 'payload'
    & $archive x $installer "-o$payload" -y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract the verified candidate payload' }
  } finally { $lock.Dispose() }
  if (Get-ChildItem -LiteralPath $payload -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) {
    throw 'Candidate payload unexpectedly contains a linked path'
  }
  $entries = @(Get-ChildItem -LiteralPath $payload -Recurse -File -Filter 'zicode-studio-desktop.exe')
  Assert-Clip ($entries.Count -eq 1) 'Expected exactly one candidate executable'
  $exe = $entries[0]
  $report.executableSha256 = (Get-FileHash -LiteralPath $exe.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  $candidate = @{ Executable = $exe.FullName }
  $bun = (Get-Command $BunExecutable -CommandType Application).Source
  . "$repository/scripts/windows-notes-restart-platform.ps1"
  Add-Type -Path "$PSScriptRoot/runner-input.cs"
  $desktop = [StudioClipboardRunnerInput]::OpenInputDesktop(0,$false,1)
  Assert-Clip ($desktop -ne [IntPtr]::Zero) 'Hosted runner has no accessible input desktop'
  $desktopName = [StudioClipboardRunnerInput]::RequireCurrentDesktop($desktop)
  $report.stage = 'local-provider'
  $launchEnvironment = Get-NotesCandidateEnvironment $root
  $client = New-NotesLoopbackClient
  $serviceStart = [Diagnostics.ProcessStartInfo]::new($bun)
  $serviceStart.UseShellExecute = $false
  $serviceStart.CreateNoWindow = $true
  $serviceStart.Environment.Clear()
  foreach ($item in $launchEnvironment) {
    $separator = $item.IndexOf('=')
    $serviceStart.Environment[$item.Substring(0,$separator)] = $item.Substring($separator + 1)
  }
  foreach ($name in 'GITHUB_ACTIONS','RUNNER_OS','STUDIO_RUNNER_ENVIRONMENT') {
    $serviceStart.Environment[$name] = [Environment]::GetEnvironmentVariable($name)
  }
  foreach ($argument in @("$PSScriptRoot/probe.mjs",'serve',$root)) { $serviceStart.ArgumentList.Add($argument) }
  $fixture = [Diagnostics.Process]::Start($serviceStart)
  $ready = Join-Path $root 'fixture-origin'
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  while (!(Test-Path -LiteralPath $ready -PathType Leaf) -and [DateTime]::UtcNow -lt $deadline) {
    if ($fixture.HasExited) { throw 'The owned loopback fixture exited during startup' }
    Start-Sleep -Milliseconds 100
  }
  $originText = Get-Content -LiteralPath $ready -Raw
  Assert-Clip ($originText -cmatch '^http://127\.0\.0\.1:[1-9][0-9]{0,4}/$') 'Invalid loopback fixture origin'
  $fixtureOrigin = [uri]$originText
  $serviceOwners = @(Get-NetTCPConnection -State Listen -LocalPort $fixtureOrigin.Port)
  Assert-Clip ($serviceOwners.Count -gt 0 -and !($serviceOwners | Where-Object {
    $_.OwningProcess -ne $fixture.Id -or $_.LocalAddress -cne '127.0.0.1'
  })) 'The translation fixture listener is not owned and loopback-only'

  function Invoke-ClipboardProbe([string]$View, [string]$Action, [string]$Text = '') {
    $proof = & $bun "$PSScriptRoot/probe.mjs" $View $repository $endpoints.Debugger.AbsoluteUri $endpoints.Host.AbsoluteUri $Action $Text
    if ($LASTEXITCODE -ne 0) { throw "Owned clipboard probe failed in $Action" }
    return ($proof | ConvertFrom-Json -AsHashtable)
  }

  function Invoke-Shortcut([string]$Text) {
    [void][StudioClipboardRunnerInput]::RequireCurrentDesktop($desktop)
    [StudioClipboardRunnerInput]::FocusOwnedWindow([Issue64Gui]::Windows($desktop,$run.Id), $run.Id)
    Set-Clipboard -Value $Text
    [StudioClipboardRunnerInput]::SendShortcut($run.Id)
  }

  function Assert-Requests([string[]]$Expected) {
    $deadline = [DateTime]::UtcNow.AddSeconds(2)
    do {
      $actual = $client.GetStringAsync([uri]::new($fixtureOrigin,'counts')).GetAwaiter().GetResult() |
        ConvertFrom-Json -NoEnumerate
      if (($actual -join '|') -ceq ($Expected -join '|')) { return }
      if ($actual.Count -ge $Expected.Count) { break }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Unexpected translation request order/count in $($report.stage)"
  }

  $profile = Join-Path $root 'profile'
  $report.stage = 'unapproved-hotkey'
  $run = [StudioNotesCandidateProcess]::Start($exe.FullName,$profile,$exe.DirectoryName,$desktopName,$launchEnvironment)
  $endpoints = Wait-NotesCandidateEndpoints $run $candidate $desktop $profile $client ([ordered]@{})
  $readyResult = Invoke-ClipboardProbe 'shell' 'ready'
  Assert-Clip (!$readyResult.approved -and $readyResult.shortcutRegistered) 'A fresh profile already has translation approval'
  Invoke-Shortcut 'OK'
  $unapproved = Invoke-ClipboardProbe 'popup' 'unapproved' 'OK'
  Assert-Clip $unapproved.checked 'Direct translation was not checked on a fresh profile'
  Assert-Requests @()

  $report.stage = 'approve-local-fixture'
  $algorithm = [Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes('programming'))
  $sceneKey = [Convert]::ToHexString($algorithm,0,16).ToLowerInvariant()
  $agentPath = [IO.Directory]::CreateDirectory((Join-Path $profile "system/scenes/$sceneKey/agent")).FullName
  $models = @{ providers = @{ 'studio-clipboard-fixture' = @{
    baseUrl = [uri]::new($fixtureOrigin,'v1').AbsoluteUri
    api = 'openai-completions'
    authHeader = $false
    models = @(@{ id='clipboard-fixture-model'; name='Clipboard loopback fixture'; input=@('text'); contextWindow=32768; maxTokens=2048 })
  } } }
  $modelsPath = Join-Path $agentPath 'models.json'
  if (Test-Path -LiteralPath $modelsPath) {
    $existing = Get-Content -LiteralPath $modelsPath -Raw | ConvertFrom-Json -AsHashtable
    if ($existing['providers'] -and $existing['providers'].Count) {
      throw 'Expected no configured model providers in the new profile'
    }
  }
  $models | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $modelsPath -Encoding utf8
  Assert-Clip (Invoke-ClipboardProbe 'shell' 'approve' $fixtureOrigin.AbsoluteUri).approved 'The loopback provider was not approved'

  $report.stage = 'default-and-manual'
  Invoke-Shortcut 'OK'
  Assert-Clip (Invoke-ClipboardProbe 'popup' 'result' 'OK').checked 'Direct translation was not checked'
  Assert-Requests @('OK')
  [void](Invoke-ClipboardProbe 'popup' 'disable')
  Invoke-Shortcut 'manual-fixture'
  [void](Invoke-ClipboardProbe 'popup' 'waiting' 'manual-fixture')
  Start-Sleep -Milliseconds 350
  Assert-Requests @('OK')
  [void](Invoke-ClipboardProbe 'popup' 'manual' 'manual-fixture')
  Assert-Requests @('OK','manual-fixture')

  $report.stage = 'restart-and-errors'
  Assert-Clip ($run.Stop($desktop) -eq 0) 'The first candidate process tree did not stop'
  $run.Dispose()
  $run = $null
  $run = [StudioNotesCandidateProcess]::Start($exe.FullName,$profile,$exe.DirectoryName,$desktopName,$launchEnvironment)
  $endpoints = Wait-NotesCandidateEndpoints $run $candidate $desktop $profile $client ([ordered]@{})
  Assert-Clip (Invoke-ClipboardProbe 'shell' 'ready').approved 'Local translation approval was lost across restart'
  Invoke-Shortcut 'restart-fixture'
  [void](Invoke-ClipboardProbe 'popup' 'waiting' 'restart-fixture')
  Assert-Requests @('OK','manual-fixture')
  [void](Invoke-ClipboardProbe 'popup' 'enable')
  Invoke-Shortcut ' '
  [void](Invoke-ClipboardProbe 'popup' 'empty' 'empty')
  Assert-Requests @('OK','manual-fixture')
  Invoke-Shortcut 'error-fixture'
  [void](Invoke-ClipboardProbe 'popup' 'error' 'error-fixture')
  Assert-Requests @('OK','manual-fixture','error-fixture')
  [void](Invoke-ClipboardProbe 'popup' 'retry' 'error-fixture')
  Assert-Requests @('OK','manual-fixture','error-fixture','error-fixture')

  $report.stage = 'latest-shortcut'
  Invoke-Shortcut 'old-fixture'
  [void](Invoke-ClipboardProbe 'popup' 'running' 'old-fixture')
  Assert-Requests @('OK','manual-fixture','error-fixture','error-fixture','old-fixture')
  Invoke-Shortcut 'latest-fixture'
  [void](Invoke-ClipboardProbe 'popup' 'result' 'latest-fixture')
  Start-Sleep -Milliseconds 4700
  [void](Invoke-ClipboardProbe 'popup' 'result' 'latest-fixture')
  $requests = @('OK','manual-fixture','error-fixture','error-fixture','old-fixture','latest-fixture')
  Assert-Requests $requests
  $report.requestCount = $requests.Count
  $report.stage = 'complete'
} finally {
  try {
    try {
      if ($run) {
        try { Assert-Clip ($run.Stop($desktop) -eq 0) 'The owned Studio job did not exit' }
        finally { $run.Dispose() }
      }
    } finally {
      try {
        if ($fixture) {
          try {
            if (!$fixture.HasExited) {
              $fixture.Kill()
              Assert-Clip ($fixture.WaitForExit(5000)) 'The owned fixture did not exit'
            }
          } finally { $fixture.Dispose() }
        }
      } finally {
        if ($client) { $client.Dispose() }
        if ($desktop -ne [IntPtr]::Zero) { [void][StudioClipboardRunnerInput]::CloseDesktop($desktop) }
        if ($root -and ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($root)) -ieq $runnerRoot) -and
            $root -ieq $ownedPath -and (Test-Path -LiteralPath $root)) {
          if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'The owned clipboard fixture directory became a linked path'
          }
          Remove-Item -LiteralPath $root -Recurse -Force
        }
      }
    }
    if ($report.stage -ceq 'complete') { $report.result = 'passed' }
  } finally {
    $data = [Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Depth 6))
    try { $out.Write($data,0,$data.Length) } finally { $out.Dispose() }
  }
}
