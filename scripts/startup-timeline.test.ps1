$ErrorActionPreference='Stop'
. "$PSScriptRoot/startup-timeline.ps1"
$watch=[Diagnostics.Stopwatch]::StartNew()
$t=New-StartupTimeline $watch
Add-StartupProbeObservation $t 'host' 10 15 $false
Add-StartupProbeObservation $t 'debugger' 16 18 $true
Add-StartupProbeObservation $t 'host' 50 54 $true
$s=Get-StartupTimeline $t
if ($s.probes.host.attempts -ne 2 -or $s.probes.host.cumulativeProbeMs -ne 9 -or $s.probes.host.lastFailureIntervalMs[0] -ne 10 -or $s.probes.host.firstSuccessIntervalMs[1] -ne 54) {throw 'incorrect intervals'}
if ($null -ne $s.probes.debugger.lastFailureIntervalMs) {throw 'no failure should be null'}
try { Add-StartupProbeObservation $t 'host' 70 71 $true; throw 'accepted post-success sample' } catch { if ($_.Exception.Message -eq 'accepted post-success sample') {throw} }
try { Add-StartupProbeObservation $t 'bad' 3 2 $false; throw 'accepted reversed interval' } catch { if ($_.Exception.Message -eq 'accepted reversed interval') {throw} }
$t2=New-StartupTimeline ([Diagnostics.Stopwatch]::StartNew())
$value=Invoke-StartupTimelineProbe $t2 'fixture' { 'actual-result' }
if($value -cne 'actual-result') {throw 'probe return value changed'}
try { Invoke-StartupTimelineProbe $t2 'error' { throw 'fixture-error' }; throw 'probe error swallowed' } catch { if ($_.Exception.Message -ne 'fixture-error') {throw} }
if (@($t2.probes | Where-Object name -eq 'error').Count) {throw 'error recorded as not-ready'}
Set-StartupTimelineMark $t2 'created'
try {Set-StartupTimelineMark $t2 'created'; throw 'duplicate accepted'} catch {if ($_.Exception.Message -eq 'duplicate accepted'){throw}}
'PASS synthetic intervals, overhead, return values, errors and marks'
