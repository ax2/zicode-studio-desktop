#Requires -Version 7.4
[CmdletBinding()]
param([ValidateSet('tools','favorites','result','mail','blog','blog-hugo','visual','browser','notes','diagnostic','save','quick','upgrade')][string]$Scenario)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:STUDIO_RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -cne 'ax2/zicode-studio-desktop' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or
    $env:GH_TOKEN -or $env:GITHUB_TOKEN -or $env:ACTIONS_RUNTIME_TOKEN) { throw 'Requires disposable GitHub Windows environment' }
$framework=if ($Scenario -eq 'blog-hugo') { 'hugo' } else { 'astro' }
if ($Scenario -eq 'blog-hugo') { $Scenario='blog' }
$base = Join-Path $env:RUNNER_TEMP "studio-check-$Scenario"
$profilePath = Join-Path $base 'profile'
$root = Join-Path $base 'fixture'
$report = Join-Path $env:RUNNER_TEMP 'studio-evidence'
$install = Join-Path $env:RUNNER_TEMP 'studio-installed'
$exe = Join-Path $install 'zicode-studio-desktop.exe'
$setup = Join-Path $env:RUNNER_TEMP 'studio-setup.exe'
if ((Test-Path $base) -or (Test-Path $install) -or (Test-Path $report) -or
    (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ZiCode Studio Desktop')) { throw 'Expected a fresh runner' }
$null = New-Item -ItemType Directory -Path $base,$report
# Import only the three existing verification functions, without executing the startup CLI.
$tokens=$errors=$null
$ast = [Management.Automation.Language.Parser]::ParseFile("$PSScriptRoot/../verify-windows-installed-startup.ps1",[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Invalid verification source' }
foreach ($name in 'Find-InstalledStartupHost','Find-InstalledWebViewDebugger','Get-InstalledFrontendProof') {
  $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$false)
  . ([scriptblock]::Create($fn.Extent.Text))
}
$lock = [IO.File]::OpenRead($setup)
try {
  $sha=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($lock))
  if ($lock.Length -ne 372325615 -or $sha -cne '79F809C74E8839D1EA5626958C4D0CD9E5497CF916A6C7752680C2FED6AB70EE') { throw 'Unexpected official installer' }
  $installer=Start-Process -FilePath $setup -ArgumentList "/S /NS /D=$install" -WindowStyle Hidden -PassThru
  if (!$installer.WaitForExit(150000) -or $installer.ExitCode) { throw 'Studio installation failed' }
  $installer.Dispose()
} finally { $lock.Dispose() }
if ((Get-Item $exe).VersionInfo.ProductVersion -notin '0.8.25','0.8.25.0') { throw 'Unexpected version' }
$proof=[ordered]@{ installer=$sha; exe=(Get-FileHash $exe).Hash; scenario=$Scenario; commit=$env:GITHUB_SHA; phases=@() }
Write-Host "Verified installer $sha, Studio $($proof.exe)"
$handler=[Net.Http.HttpClientHandler]::new()
$handler.UseProxy=$false
$handler.AllowAutoRedirect=$false
$client=[Net.Http.HttpClient]::new($handler)
$client.Timeout=[TimeSpan]::FromSeconds(3)

$reservations=[Collections.Generic.List[Net.Sockets.TcpListener]]::new()
$pluginCheck=$Scenario -in 'result','diagnostic','save','quick','upgrade'
$fixtureName=if($Scenario -eq 'result'){'diagnostic'}else{$Scenario}
function Invoke-ScenarioPhase([string]$Phase, [string]$Folder=$profilePath) {
  # The Host prefers port 57620. Occupy its old address on this disposable runner.
  if ($Phase -eq 'restart' -and $Scenario -in 'tools','notes') {
    $reserved=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,[int]$proof.phases[0].port)
    $reserved.Start()
    $reservations.Add($reserved)
  }
  $start=[Diagnostics.ProcessStartInfo]::new($exe)
  $start.UseShellExecute=$false
  $start.WorkingDirectory=$install
  foreach ($arg in '--isolated-profile',$Folder,'--tools-only') { $start.ArgumentList.Add($arg) }
  $start.Environment['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']='--remote-debugging-port=0 --remote-debugging-address=127.0.0.1'
  $app=[Diagnostics.Process]::Start($start)
  $helper=$null
  try {
    $deadline=[DateTime]::UtcNow.AddSeconds(85)
    do {
      Start-Sleep -Milliseconds 500
      if ($app.HasExited) { throw "Desktop exited during $Phase ($($app.ExitCode))" }
      $origin=Find-InstalledStartupHost $app $client
      $debugger=Find-InstalledWebViewDebugger $Folder
    } until (($origin -and $debugger) -or [DateTime]::UtcNow -gt $deadline)
    if (!$origin -or !$debugger -or $app.MainModule.FileName -ine $exe) { throw 'Isolated Host or WebView unavailable' }
    if ($Scenario -in 'tools','notes' -and $Phase -eq 'restart' -and $proof.phases[0].port -eq $origin.Port) { throw 'Host port unexpectedly reused' }
    $hashes=Get-InstalledFrontendProof (Join-Path $install 'public') $origin $client
    $proof.phases+=@{name=$Phase; pid=$app.Id; port=$origin.Port; assets=$hashes}
    Write-Host "Running $Scenario $Phase process $($app.Id) port $($origin.Port)"
    if ($Scenario -eq 'browser' -and $Phase -eq 'first') {
      node "$PSScriptRoot/check.mjs" browser setup $debugger.AbsoluteUri $origin.AbsoluteUri $root $report
    }
    if (($Scenario -eq 'visual' -and $Phase -in 'first','restart') -or (($Scenario -eq 'browser' -or $pluginCheck) -and $Phase -eq 'first')) {
      $helper=Start-Process -FilePath "$PSHOME/pwsh.exe" -ArgumentList "-NoProfile -NonInteractive -File $PSScriptRoot/$fixtureName-dialogs.ps1 -StudioPid $($app.Id) -Root $root -Phase $Phase" -PassThru -WindowStyle Hidden -RedirectStandardOutput "$report/dialogs-$Phase.txt" -RedirectStandardError "$report/dialogs-$Phase.err"
    }
    if ($Scenario -eq 'blog' -and $Phase -eq 'first') {
      $fixture=node "$PSScriptRoot/seed-blog.mjs" $root $framework | ConvertFrom-Json
      $selection=Join-Path $Folder 'data/blog-workspace.json'
      if (Test-Path $selection) { throw 'Blog site already configured' }
      $fixture.profilePath | ConvertTo-Json -Compress | Set-Content -LiteralPath $selection -Encoding utf8NoBOM
      Write-Host "Seeded $framework with $($fixture.files) files"
    }
    if ($Scenario -eq 'mail' -and $Phase -eq 'first') {
      node "$PSScriptRoot/check.mjs" mail setup $debugger.AbsoluteUri $origin.AbsoluteUri $root $report
      node "$PSScriptRoot/seed-mail.mjs" $Folder
    }
    node "$PSScriptRoot/check.mjs" $Scenario $Phase $debugger.AbsoluteUri $origin.AbsoluteUri $root $report
    if ($helper -and (!$helper.WaitForExit(5000) -or $helper.ExitCode)) { throw 'Dialog automation failed' }
  } finally {
    if ($helper) {
      if (!$helper.HasExited) { $helper.Kill() }
      $helper.Dispose()
      Get-Content "$report/dialogs-$Phase.txt","$report/dialogs-$Phase.err" -ErrorAction SilentlyContinue
    }
    if (!$app.HasExited) {
      [void]$app.CloseMainWindow()
      if (!$app.WaitForExit(4500)) { Write-Host 'Stopping only this isolated Studio process'; $app.Kill();$app.WaitForExit() }
    }
    $app.Dispose()
    $proof | ConvertTo-Json -Depth 6 | Set-Content "$report/identity.json" -Encoding utf8NoBOM
    Start-Sleep -Seconds 2
  }
}
try {
  if ($Scenario -eq 'visual') { node "$PSScriptRoot/seed-visual.mjs" $root }
  if ($Scenario -eq 'browser') { node "$PSScriptRoot/seed-browser.mjs" $root }
  if ($pluginCheck) { node "$PSScriptRoot/seed-$fixtureName.mjs" $root }
  Invoke-ScenarioPhase first
  if ($Scenario -eq 'browser') { node "$PSScriptRoot/seed-browser.mjs" $root check-first }
  if ($Scenario -eq 'blog') { node "$PSScriptRoot/seed-blog.mjs" $root $framework correct }
  if ($Scenario -eq 'visual') {
    $digest=(Get-Content "$report/first.json" -Raw | ConvertFrom-Json).previewSHA256
    if ($digest -notmatch '^[0-9a-f]{64}$') { throw 'Missing preview digest' }
    node "$PSScriptRoot/seed-visual.mjs" $root check $digest
    node "$PSScriptRoot/seed-visual.mjs" $root move
  }
  if ($Scenario -in 'tools','favorites') { Invoke-ScenarioPhase other (Join-Path $base 'other') }
  if (!$pluginCheck) { Invoke-ScenarioPhase restart }
  if ($Scenario -eq 'browser') { node "$PSScriptRoot/seed-browser.mjs" $root check-restart }
  if ($Scenario -eq 'blog') { node "$PSScriptRoot/seed-blog.mjs" $root $framework verify-restart }
  if ($Scenario -in 'tools','visual') { Invoke-ScenarioPhase verified }
  if ($Scenario -eq 'favorites') { Invoke-ScenarioPhase verified (Join-Path $base 'other') }
  if ($Scenario -eq 'visual') { node "$PSScriptRoot/seed-visual.mjs" $root check $digest }
} finally { foreach ($item in $reservations) { $item.Stop() }; $client.Dispose() }
Write-Host "PASS $Scenario"
