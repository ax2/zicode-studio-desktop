# Only synthetic files. The caller owns a fresh disposable Windows account.
function New-StudioMigrationFixture([string]$UserDirectory, [string]$LocalDirectory) {
  $legacy = Join-Path $UserDirectory '.pi'
  $data = Join-Path $LocalDirectory 'zicode'
  $system = Join-Path $UserDirectory '.zicode'
  foreach ($root in $legacy, $data, $system) {
    if (Test-Path -LiteralPath $root) { throw 'Configuration replay requires three absent profile roots' }
  }

  $cases = foreach ($name in 'agent', 'scenes', 'credentials') {
    $old = if ($name -eq 'agent') { $legacy } else { $data }
    $source = Join-Path $old "$name/fixture-资料"
    $destination = Join-Path $system "$name/fixture-资料"
    $state = Join-Path $system '.legacy-config-migrations'
    $pending = Join-Path $state "$name.pending"
    $files = [ordered]@{
      (Join-Path $source 'conflict.txt') = "old-$name"
      (Join-Path $source 'missing.txt') = "完整-$name`r`n"
      (Join-Path $destination 'conflict.txt') = "edited-$name"
      (Join-Path $destination 'local.txt') = "local-$name"
      $pending = "partial-$name"
    }
    $expected = [ordered]@{}
    foreach ($path in $files.Keys) {
      [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
      $bytes = [Text.Encoding]::UTF8.GetBytes($files[$path])
      $file = [IO.File]::Open($path, [IO.FileMode]::CreateNew)
      try { $file.Write($bytes) } finally { $file.Dispose() }
      if ($path -ne $pending) { $expected[$path] = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) }
    }
    $expected[(Join-Path $destination 'missing.txt')] = $expected[(Join-Path $source 'missing.txt')]
    @{ name=$name; pending=$pending; complete=(Join-Path $state "$name.complete"); expected=$expected }
  }
  return $cases
}

function Test-StudioMigrationFixture($Cases) {
  if (($Cases.name -join ',') -cne 'agent,scenes,credentials') { throw 'Expected all three migrations' }
  $verified = [ordered]@{}
  foreach ($case in $Cases) {
    if ((Test-Path -LiteralPath $case.pending) -or !(Test-Path -LiteralPath $case.complete -PathType Leaf)) {
      throw "Migration did not finish for $($case.name)"
    }
    $marker = Get-Item -LiteralPath $case.complete -Force
    if (($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $marker.Length -ne 0) {
      throw "Invalid migration marker for $($case.name)"
    }
    foreach ($path in $case.expected.Keys) {
      $file = Get-Item -LiteralPath $path -Force -ErrorAction Stop
      if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
          (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $case.expected[$path]) {
        throw "Unexpected configuration bytes for $($case.name)"
      }
    }
    $verified[$case.name] = @{ matchedFiles=$case.expected.Count; completed=$true; pendingRemoved=$true }
  }
  return $verified
}
