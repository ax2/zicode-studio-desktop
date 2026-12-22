[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Executable,
  [Parameter(Mandatory)][string]$ProfileDirectory,
  [switch]$CheckFrontend
)
$ErrorActionPreference = 'Stop'

function Find-InstalledStartupHost([Diagnostics.Process]$Process, [Net.Http.HttpClient]$Client) {
  $listeners = Get-NetTCPConnection -OwningProcess $Process.Id -State Listen -LocalAddress '127.0.0.1' -ErrorAction SilentlyContinue
  foreach ($listener in $listeners) {
    $origin = [uri]"http://127.0.0.1:$($listener.LocalPort)/"
    try {
      $health = $Client.GetStringAsync([uri]::new($origin, 'health')).GetAwaiter().GetResult() | ConvertFrom-Json -AsHashtable
    } catch { continue }
    if ($health -and $health['status'] -ceq 'ok' -and $health['protocolVersion'] -eq 2 -and $health['lanAccessEnabled'] -eq $false) {
      return $origin
    }
  }
}

function Get-InstalledFrontendProof([string]$PublicDirectory, [uri]$Origin, [Net.Http.HttpClient]$Client) {
  $files = @(
    'index.html', 'native/app.js', 'native/browser/browser-app.js', 'native/plugins/plugin-shell.js',
    'native/browser/browser-profile-sync.js', 'native/browser/browser-bookmark-sync-tree.js',
    'native/browser/browser-bookmarks-data.js', 'native/browser/browser-address.js',
    'i18n.js', 'locales/zh-CN/index.js', 'locales/zh-CN/browser.js',
    'native/react/vendor.js', 'native/react/plugin-shell.js', 'native/react/mail.js',
    'native/react/blog.js', 'native/react/notes.js', 'native/react/visual-assets.js', 'native/react/tool-center.js',
    'style.bundle.css', 'vendor/chart.umd.js'
  )
  $allowedTypes = @{
    '.html' = @('text/html')
    '.js' = @('text/javascript', 'application/javascript')
    '.css' = @('text/css')
  }
  $hashes = [ordered]@{}
  foreach ($file in $files) {
    $local = Join-Path $PublicDirectory $file
    if (!(Test-Path -LiteralPath $local -PathType Leaf)) { throw "Installed frontend file is missing: $file" }
    if ((Get-Item -LiteralPath $local).Length -eq 0) { throw "Installed frontend file is empty: $file" }
    $expected = (Get-FileHash -LiteralPath $local -Algorithm SHA256).Hash
    $response = $Client.GetAsync([uri]::new($Origin, $file)).GetAwaiter().GetResult()
    try {
      if ($response.StatusCode -ne [Net.HttpStatusCode]::OK) { throw "Installed Host did not serve $file (HTTP $([int]$response.StatusCode))" }
      $contentType = $response.Content.Headers.ContentType
      if (!$contentType -or $contentType.MediaType -notin $allowedTypes[[IO.Path]::GetExtension($file)]) {
        throw "Installed Host served the wrong media type for $file"
      }
      $served = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
      $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($served))
      if ($actual -cne $expected) { throw "Installed Host bytes differ from the packaged file: $file" }
      $hashes[$file] = $actual
    } finally { $response.Dispose() }
  }
  return $hashes
}

function Find-InstalledWebViewDebugger(
  [string]$ProfileDirectory,
  [string]$WebViewPath = 'data/webview',
  [scriptblock]$OwnsProcess,
  [System.Collections.IDictionary]$Observation
) {
  $webview = [IO.Path]::GetFullPath((Join-Path $ProfileDirectory $WebViewPath))
  $portFile = Join-Path $webview 'EBWebView/DevToolsActivePort'
  if ($Observation) {
    $Observation.state = 'awaiting-debug-port-file'
    $Observation.listenerCount = 0
    $Observation.ownedListenerCount = 0
  }
  if (!(Test-Path -LiteralPath $portFile -PathType Leaf)) { return }
  if ((Get-Item -LiteralPath $portFile).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Unexpected linked Studio debug port receipt'
  }
  [int]$port = 0
  if (![int]::TryParse((Get-Content -LiteralPath $portFile -TotalCount 1), [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
    if ($Observation) { $Observation.state = 'awaiting-valid-debug-port' }
    return
  }

  # Keep address, profile and optional Job ownership checks on the same
  # listener sample. An empty startup sample cannot authorize a debugger.
  $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
  if ($Observation) { $Observation.listenerCount = $listeners.Count }
  if ($listeners | Where-Object { $_.LocalAddress -cnotin '127.0.0.1','::1' }) {
    if ($Observation) { $Observation.state = 'non-loopback-listener' }
    throw 'Studio WebView debugger is not loopback-only'
  }
  if (!($listeners | Where-Object LocalAddress -CEQ '127.0.0.1')) {
    if ($Observation) { $Observation.state = 'awaiting-ipv4-loopback-listener' }
    return
  }
  foreach ($listener in $listeners) {
    $processId = [uint32]$listener.OwningProcess
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
    if (!$owner) {
      if ($Observation) { $Observation.state = 'listener-process-unavailable' }
      return
    }
    if ($owner.Name -ine 'msedgewebview2.exe' -or !$owner.CommandLine -or
        !$owner.CommandLine.Contains($webview, [StringComparison]::OrdinalIgnoreCase)) {
      if ($Observation) { $Observation.state = 'different-webview-profile' }
      throw 'Studio WebView debugger belongs to a different profile'
    }
    if ($OwnsProcess) {
      if (!(& $OwnsProcess $processId $owner.ParentProcessId)) {
        if ($Observation) { $Observation.state = 'listener-outside-candidate-job' }
        throw 'The Studio WebView debugger listener is outside the owned candidate Job'
      }
      if ($Observation) { $Observation.ownedListenerCount++ }
    }
  }
  if ($Observation) { $Observation.state = 'verified' }
  return [uri]"http://127.0.0.1:$port/"
}


if (!$CheckFrontend) { Add-Type -AssemblyName UIAutomationClient }
$exe = (Get-Item -LiteralPath $Executable).FullName
if (Test-Path -LiteralPath $ProfileDirectory) { throw 'Startup acceptance requires a new isolated profile' }
$ProfileDirectory = [IO.Path]::GetFullPath($ProfileDirectory)
$start = [Diagnostics.ProcessStartInfo]::new($exe)
$start.UseShellExecute = $false
$start.WorkingDirectory = [IO.Path]::GetDirectoryName($exe)
$start.ArgumentList.Add('--isolated-profile')
$start.ArgumentList.Add($ProfileDirectory)
$start.ArgumentList.Add('--tools-only')
if ($CheckFrontend) {
  $start.Environment['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1'
}
$app = [Diagnostics.Process]::Start($start)
$client = $null
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  if ($CheckFrontend) {
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(3)
    while ([DateTime]::UtcNow -lt $deadline) {
      if ($app.HasExited) { throw "Installed Studio exited during startup ($($app.ExitCode))" }
      $origin = Find-InstalledStartupHost $app $client
      $debugger = Find-InstalledWebViewDebugger $ProfileDirectory
      if ($origin -and $debugger) {
        $assets = Get-InstalledFrontendProof (Join-Path $start.WorkingDirectory 'public') $origin $client
        $observed = & bun "$PSScriptRoot/verify-windows-installed-shell.mjs" $debugger.AbsoluteUri $origin.AbsoluteUri
        if ($LASTEXITCODE) { throw 'Installed Studio WebView route verification failed' }
        $shell = $observed | ConvertFrom-Json -AsHashtable
        Write-Host ("PASS installed Studio opened {0} and served the packaged frontend resources" -f ($shell.visited -join ", "))
        return [ordered]@{ assetHashes=$assets; visited=$shell.visited; visibleEnabledEntry=$shell.visibleEnabledEntry }
      }
      Start-Sleep -Milliseconds 400
    }
    throw 'Installed Studio did not start its isolated Host and WebView'
  }
  $element = [Windows.Automation.AutomationElement]
  $condition = [Windows.Automation.AndCondition]::new(
    [Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
    [Windows.Automation.OrCondition]::new(
      [Windows.Automation.PropertyCondition]::new($element::NameProperty, 'Mail'),
      [Windows.Automation.PropertyCondition]::new($element::NameProperty, '邮箱')
    )
  )
  while ([DateTime]::UtcNow -lt $deadline) {
    $app.Refresh()
    if ($app.HasExited) { throw "Installed Studio exited during startup ($($app.ExitCode))" }
    if ($app.MainWindowHandle -ne [IntPtr]::Zero) {
      try {
        $window = $element::FromHandle($app.MainWindowHandle)
        $mail = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
        if ($mail -and $mail.Current.IsEnabled -and !$mail.Current.IsOffscreen) {
          Write-Host 'PASS installed Studio rendered the enabled Mail entry in its isolated workspace'
          return
        }
      } catch [Windows.Automation.ElementNotAvailableException] {
        # A splash or WebView can be replaced while the native window initializes.
      }
    }
    Start-Sleep -Milliseconds 500
  }
  throw 'Installed Studio did not render the Mail entry in its isolated workspace'
} finally {
  if ($client) { $client.Dispose() }
  try {
    if (!$app.HasExited) {
      [void]$app.CloseMainWindow()
      if (!$app.WaitForExit(3000)) { $app.Kill(); $app.WaitForExit() }
    }
  } finally { $app.Dispose() }
}
