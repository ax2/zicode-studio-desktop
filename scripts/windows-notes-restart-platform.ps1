# Read only the existing Win32 helper and listener functions. The installer test itself is never invoked.
$parseTokens = $null
$parseErrors = $null
$installerSource = [Management.Automation.Language.Parser]::ParseFile(
  "$PSScriptRoot/verify-windows-installer-runtime.ps1", [ref]$parseTokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'Could not parse the installed private desktop helper' }
$desktopHelper = $installerSource.Find({ param($node)
  $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -ceq 'Add-Type' -and
    $node.CommandElements.Count -eq 2 -and $node.CommandElements[1].Value -match 'public static class Issue64Gui'
}, $false)
if (!$desktopHelper) { throw 'The installed private desktop helper was not found' }
if (!('StudioNotesCandidateProcess' -as [type])) {
  Add-Type -TypeDefinition ($desktopHelper.CommandElements[1].Value + "`n" +
    (Get-Content -LiteralPath "$PSScriptRoot/windows-notes-candidate-process.cs" -Raw))
}

$startupSource = [Management.Automation.Language.Parser]::ParseFile(
  "$PSScriptRoot/verify-windows-installed-startup.ps1", [ref]$parseTokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'Could not parse the installed loopback verification helpers' }
foreach ($functionName in 'Find-InstalledStartupHost','Find-InstalledWebViewDebugger') {
  $definition = $startupSource.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $functionName
  }, $false)
  if (!$definition) { throw "Required installed verification helper missing: $functionName" }
  . ([scriptblock]::Create($definition.Extent.Text))
}

function Get-NotesCandidateEnvironment([string]$Root) {
  $variables = [Collections.Generic.SortedDictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($name in 'SystemRoot','WINDIR','SystemDrive','ComSpec','PATH','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS') {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ($value) { $variables[$name] = $value }
  }
  $variables['TEMP'] = [IO.Directory]::CreateDirectory((Join-Path $Root 'temp')).FullName
  $variables['TMP'] = $variables['TEMP']
  $variables['USERPROFILE'] = [IO.Directory]::CreateDirectory((Join-Path $Root 'home')).FullName
  $variables['APPDATA'] = [IO.Directory]::CreateDirectory((Join-Path $variables['USERPROFILE'] 'AppData/Roaming')).FullName
  $variables['LOCALAPPDATA'] = [IO.Directory]::CreateDirectory((Join-Path $variables['USERPROFILE'] 'AppData/Local')).FullName
  $variables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1'
  return [string[]]@($variables.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
}

function New-NotesLoopbackClient {
  $handler = [Net.Http.HttpClientHandler]::new()
  $handler.UseProxy = $false
  $handler.AllowAutoRedirect = $false
  $client = [Net.Http.HttpClient]::new($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(3)
  return $client
}

function Wait-NotesCandidateEndpoints($Run, $Candidate, [IntPtr]$Desktop, [string]$Profile, [Net.Http.HttpClient]$Client, $Record) {
  $owned = $null
  $observed = [ordered]@{ host=$false; window=$false; debugPortFile=$false; debugger=$false }
  $Record.startupObserved = $observed
  $ownership = [ordered]@{state="not-checked"; listenerCount=0; ownedListenerCount=0}
  $Record.debuggerOwnership = $ownership
  try {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    while ([DateTime]::UtcNow -lt $deadline) {
      if ([Issue64Gui]::WaitForSingleObject($Run.Handle, 0) -eq 0) {
        [uint32]$exitCode = 0
        [void][Issue64Gui]::GetExitCodeProcess($Run.Handle, [ref]$exitCode)
        throw ('Private candidate exited before its Notes Host was ready (0x{0:X8})' -f $exitCode)
      }
      if (!$owned) {
        if ([Issue64Gui]::Image($Run.Handle) -ine $Candidate.Executable) { throw 'Started the wrong candidate executable' }
        $owned = [Diagnostics.Process]::GetProcessById($Run.Id)
      }
      $origin = Find-InstalledStartupHost $owned $Client
      $windows = [Issue64Gui]::Windows($Desktop,$Run.Id)
      $observed.host = $observed.host -or [bool]$origin
      $observed.window = $observed.window -or [bool]$windows.Count
      $portFile = Join-Path $Profile 'data/webview/EBWebView/DevToolsActivePort'
      $observed.debugPortFile = $observed.debugPortFile -or (Test-Path -LiteralPath $portFile -PathType Leaf)
      if ($origin -and $windows.Count) {
        $debugger = Find-InstalledWebViewDebugger $Profile -Observation $ownership -OwnsProcess {
          param([uint32]$ProcessId, [uint32]$ParentProcessId)
          # Parentage is diagnostic only. Never accept a listener outside the Job.
          $member = $Run.OwnsProcess($ProcessId)
          if (!$member) {
            $ownership.jobMembership = $Run.DescribeProcessJob($ProcessId)
            $ownership.candidateInJob = $Run.OwnsProcess($Run.Id)
            $ownership.listenerParentIsCandidate = $ParentProcessId -eq $Run.Id
          }
          $member
        }
        $observed.debugger = $observed.debugger -or [bool]$debugger
        if ($debugger) {
          return @{ Host=$origin; Debugger=$debugger }
        }
      }
      Start-Sleep -Milliseconds 250
    }
    throw 'The owned candidate did not expose its private Host and WebView before the deadline'
  } finally { if ($owned) { $owned.Dispose() } }
}

function Invoke-NotesCandidateProbe([string]$Bun, [string]$Phase, $Endpoints, [string]$Profile, [string]$NotesSha256, [string[]]$Environment) {
  $start = [Diagnostics.ProcessStartInfo]::new($Bun)
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.Environment.Clear()
  foreach ($item in $Environment) {
    $separator = $item.IndexOf('=')
    $start.Environment[$item.Substring(0,$separator)] = $item.Substring($separator + 1)
  }
  foreach ($argument in @("$PSScriptRoot/verify-windows-notes-restart.mjs",$Phase,$Endpoints.Debugger.AbsoluteUri,$Endpoints.Host.AbsoluteUri,$Profile,$NotesSha256)) {
    $start.ArgumentList.Add($argument)
  }
  $probe = [Diagnostics.Process]::Start($start)
  try {
    $stdout = $probe.StandardOutput.ReadToEndAsync()
    $stderr = $probe.StandardError.ReadToEndAsync()
    $deadline = [DateTime]::UtcNow.AddSeconds(82)
    while (!$probe.WaitForExit(250) -and [DateTime]::UtcNow -lt $deadline) {}
    if (!$probe.HasExited) { throw 'The owned Notes probe did not exit before the deadline' }
    if ($probe.ExitCode) { throw "Notes $Phase probe exit $($probe.ExitCode): $($stderr.GetAwaiter().GetResult().Trim())" }
    $proof = $stdout.GetAwaiter().GetResult() | ConvertFrom-Json -AsHashtable
    if (!$proof -or $proof.phase -cne $Phase -or ([uri]$proof.origin).Port -ne $Endpoints.Host.Port -or
        $proof.notesAssetSha256 -cne $NotesSha256) { throw 'The probe receipt does not belong to the expected candidate and phase' }
    return $proof
  } finally {
    if (!$probe.HasExited) { $probe.Kill(); [void]$probe.WaitForExit(3000) }
    $probe.Dispose()
  }
}

function New-NotesPortReservation([int]$Port) {
  if ($Port -lt 1 -or (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)) {
    throw 'The previous owned Host port is not available for the controlled restart'
  }
  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
  try {
    $listener.ExclusiveAddressUse = $true
    $listener.Start(1)
    return $listener
  } catch { $listener.Stop(); throw }
}

function Remove-NotesCandidateFiles([string]$Root) {
  $directory = Get-Item -LiteralPath $Root
  $expectedParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')
  if (!$directory.PSIsContainer -or $directory.Parent.FullName.TrimEnd('\','/') -ine $expectedParent -or
      $directory.Name -cnotlike 'studio-notes-restart-*' -or $directory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Refusing to remove a directory outside the Notes verification fixture'
  }
  $links = @(Get-ChildItem -LiteralPath $directory.FullName -Recurse -Force -Attributes ReparsePoint)
  if ($links.Count) {
    # Windows may create this compatibility junction inside the fake user home.
    $cache = Join-Path $directory.FullName 'home/AppData/Local/Microsoft/Windows/INetCache'
    if ($links.Count -ne 1 -or $links[0].FullName -ine (Join-Path $cache 'Content.IE5') -or
        $links[0].LinkType -cne 'Junction' -or $links[0].Target -ine (Join-Path $cache 'IE')) {
      throw 'Refusing to recurse through an unexpected link in the Notes verification fixture'
    }
    [IO.Directory]::Delete($links[0].FullName, $false)
  }
  Remove-Item -LiteralPath $directory.FullName -Recurse -Force
}
