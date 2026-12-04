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
    'index.html', 'native/app.js', 'native/browser/browser-app.js',
    'native/react/vendor.js', 'native/react/blog.js', 'native/react/notes.js', 'native/react/tool-center.js',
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

Add-Type -AssemblyName UIAutomationClient
$exe = (Get-Item -LiteralPath $Executable).FullName
if (Test-Path -LiteralPath $ProfileDirectory) { throw 'Startup acceptance requires a new isolated profile' }
$start = [Diagnostics.ProcessStartInfo]::new($exe)
$start.UseShellExecute = $false
$start.WorkingDirectory = [IO.Path]::GetDirectoryName($exe)
$start.ArgumentList.Add('--isolated-profile')
$start.ArgumentList.Add([IO.Path]::GetFullPath($ProfileDirectory))
$start.ArgumentList.Add('--tools-only')
$app = [Diagnostics.Process]::Start($start)
$client = $null
$mailVisible = $false
try {
  if ($CheckFrontend) {
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(3)
  }
  $element = [Windows.Automation.AutomationElement]
  $condition = [Windows.Automation.AndCondition]::new(
    [Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
    [Windows.Automation.OrCondition]::new(
      [Windows.Automation.PropertyCondition]::new($element::NameProperty, 'Mail'),
      [Windows.Automation.PropertyCondition]::new($element::NameProperty, '邮箱')
    )
  )
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  while ([DateTime]::UtcNow -lt $deadline) {
    $app.Refresh()
    if ($app.HasExited) { throw "Installed Studio exited during startup ($($app.ExitCode))" }
    if ($app.MainWindowHandle -ne [IntPtr]::Zero) {
      try {
        $window = $element::FromHandle($app.MainWindowHandle)
        $mail = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
        if ($mail -and $mail.Current.IsEnabled -and !$mail.Current.IsOffscreen) {
          $mailVisible = $true
          if (!$CheckFrontend) {
            Write-Host 'PASS installed Studio rendered the enabled Mail entry in its isolated workspace'
            return
          }
          $origin = Find-InstalledStartupHost $app $client
          if ($origin) {
            $hashes = Get-InstalledFrontendProof (Join-Path $start.WorkingDirectory 'public') $origin $client
            Write-Host 'PASS installed Studio rendered Mail and served the packaged frontend resources'
            return $hashes
          }
        }
      } catch [Windows.Automation.ElementNotAvailableException] {
        # A splash or WebView can be replaced while the native window initializes.
      }
    }
    Start-Sleep -Milliseconds 500
  }
  if ($CheckFrontend -and $mailVisible) { throw 'Installed Studio did not expose its own isolated frontend Host' }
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
