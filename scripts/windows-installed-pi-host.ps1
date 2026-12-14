# Loaded by the hosted installed-candidate verifier after the owned NSIS install.
function Invoke-InstalledPiHost {
  param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$SourceCommit,
    [Parameter(Mandatory)][IntPtr]$Desktop,
    [Parameter(Mandatory)][string]$DesktopName,
    [Parameter(Mandatory)]$Report,
    [Parameter(Mandatory)][ref]$Primary
  )

  $profile = Join-Path $Root 'isolated-pi-profile'
  $workspace = [IO.Directory]::CreateDirectory((Join-Path $Root 'synthetic-workspace')).FullName
  $pi = Get-Item -LiteralPath (Join-Path $Directory 'pi/pi.exe')
  if ($pi.PSIsContainer -or ($pi.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a regular Pi executable in the owned installed directory'
  }
  $repo = Split-Path -Parent $PSScriptRoot
  $pin = git -C $repo show "${SourceCommit}:scripts/pi-version.json"
  if ($LASTEXITCODE) { throw 'The approved candidate Pi version lock is unavailable' }
  $expected = ($pin | ConvertFrom-Json).version
  if ($expected -cnotmatch '^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$') { throw 'Invalid locked Pi version' }
  $version = (& $pi.FullName --version | Out-String).Trim()
  if ($LASTEXITCODE -or $version -cne $expected) { throw 'Installed Pi version differs from the approved candidate lock' }
  $piHash = (Get-FileHash -LiteralPath $pi.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  $environment = Get-NotesCandidateEnvironment $Root
  $client = New-NotesLoopbackClient
  try {
    $Report.stage = 'bundled-pi-startup'
    $Primary.Value = [StudioNotesCandidateProcess]::StartIsolatedWorkspace(
      $Executable, $profile, $workspace, $Directory, $DesktopName, $environment)
    $endpoints = Wait-NotesCandidateEndpoints $Primary.Value @{Executable=$Executable} $Desktop $profile $client $Report
    $Report.stage = 'bundled-pi-host'
    $json = node (Join-Path $PSScriptRoot 'windows-installed-pi-host.mjs') $endpoints.Debugger.AbsoluteUri $endpoints.Host.AbsoluteUri
    if ($LASTEXITCODE -or !$json) { throw 'Installed Studio did not complete the bundled Pi Host probe' }
    $proof = $json | ConvertFrom-Json -AsHashtable
    if ($proof.runtimeMode -cne 'ai' -or !$proof.sameWorkspaceSession -or
        !$proof.getState.empty -or !$proof.getState.idle -or $proof.getCommands.picotConfigSource -cne 'extension') {
      throw 'The Host response did not prove the fresh AI session and the bundled extension'
    }

    $children = @(Get-CimInstance Win32_Process -Filter "Name='pi.exe'" | Where-Object {
      $Primary.Value.OwnsProcess([uint32]$_.ProcessId) -and $_.ExecutablePath -ieq $pi.FullName
    })
    if ($children.Count -ne 1 -or (Get-FileHash -LiteralPath $pi.FullName -Algorithm SHA256).Hash -ine $piHash) {
      throw 'The verified installed Pi executable was not the sole bundled Pi child of the owned job'
    }
    $Report.bundledPi = @{
      version=$version; sha256=$piHash; ownedChild=$true; runtime=$proof
    }
  } finally { $client.Dispose() }
}
