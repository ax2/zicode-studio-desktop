# Opt-in timing support for controlled startup experiments. Dot-source explicitly;
# production startup and build configuration do not import this file.
function New-StartupTimeline([Diagnostics.Stopwatch]$Clock) {
  if (!$Clock -or !$Clock.IsRunning) { throw 'A running monotonic stopwatch started immediately before process creation is required' }
  return @{ clock=$Clock; probes=[Collections.Generic.List[object]]::new(); marks=[ordered]@{} }
}

function Add-StartupProbeObservation($Timeline, [string]$Name, [double]$StartMs, [double]$EndMs, [bool]$Ready) {
  if (!$Name -or $StartMs -lt 0 -or $EndMs -lt $StartMs -or [double]::IsNaN($StartMs) -or [double]::IsNaN($EndMs) -or [double]::IsInfinity($EndMs)) {
    throw 'Invalid startup probe observation'
  }
  $previous = @($Timeline.probes | Where-Object name -CEQ $Name | Select-Object -Last 1)
  if ($previous.Count -and ($StartMs -lt $previous[0].endMs -or $previous[0].ready)) {
    throw 'Observations must be ordered and stop after first success for each probe'
  }
  $Timeline.probes.Add([pscustomobject]@{name=$Name; startMs=$StartMs; endMs=$EndMs; ready=$Ready})
}

function Invoke-StartupTimelineProbe($Timeline, [string]$Name, [scriptblock]$Probe) {
  $start = $Timeline.clock.Elapsed.TotalMilliseconds
  # Errors propagate, so a broken probe cannot be mistaken for not-ready.
  $value = & $Probe
  $end = $Timeline.clock.Elapsed.TotalMilliseconds
  Add-StartupProbeObservation $Timeline $Name $start $end ([bool]$value)
  return $value
}

function Set-StartupTimelineMark($Timeline, [string]$Name) {
  if (!$Name -or $Timeline.marks.Contains($Name)) { throw 'Startup mark must have a unique nonempty name' }
  $Timeline.marks[$Name] = $Timeline.clock.Elapsed.TotalMilliseconds
}

function Get-StartupTimeline($Timeline) {
  $summary = [ordered]@{}
  foreach ($name in @($Timeline.probes.name | Select-Object -Unique)) {
    $items = @($Timeline.probes | Where-Object name -CEQ $name)
    $success = $items | Where-Object ready | Select-Object -First 1
    $failed = $items | Where-Object { !$_.ready } | Select-Object -Last 1
    $sum = 0.0
    foreach ($item in $items) { $sum += $item.endMs - $item.startMs }
    $summary[$name] = [ordered]@{
      attempts=$items.Count
      firstSuccessIntervalMs=if ($success) { @($success.startMs, $success.endMs) } else { $null }
      lastFailureIntervalMs=if ($failed) { @($failed.startMs, $failed.endMs) } else { $null }
      cumulativeProbeMs=$sum
    }
  }
  return [ordered]@{marks=$Timeline.marks; probes=$summary; observations=@($Timeline.probes.ToArray())}
}
