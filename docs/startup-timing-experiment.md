# Startup observation experiment

This is an opt-in helper for a controlled Windows benchmark. It does not start Studio, configure a debugger, change builds or affect release defaults. Use an already-authorized isolated profile and the existing owned-process/private-desktop launcher. Keep candidate hashes, source, pairing order, warm-up, machine load and failed runs in the result.

Start one `Stopwatch` immediately before the launch call. Import the helper and pass it that clock. Record the return from process creation separately:

```powershell
. ./scripts/startup-timeline.ps1
$watch = [Diagnostics.Stopwatch]::StartNew()
$timeline = New-StartupTimeline $watch
# $native = <existing owned isolated process launch>
Set-StartupTimelineMark $timeline 'launchReturned'
# Hold the first successful result. Do not check that probe again:
# $hostResult = Invoke-StartupTimelineProbe $timeline 'host' { Find-InstalledStartupHost $app $client }
# $debugResult = Invoke-StartupTimelineProbe $timeline 'debugger' { Find-InstalledWebViewDebugger $profile }
# $windowResult = Invoke-StartupTimelineProbe $timeline 'window' { [bool]([Issue64Gui]::Windows($desktop, [uint32]$app.Id).Count) }
# Each failing probe may be retried; retain the original timeout and process-identity checks.
# After all three succeed:
Set-StartupTimelineMark $timeline 'workspaceProbeStarted'
# <existing normal workspace probe>
Set-StartupTimelineMark $timeline 'workspaceProbeFinished'
Get-StartupTimeline $timeline | ConvertTo-Json -Depth 8
```

Record the result even if a timeout or probe exception occurs; an exception is not a not-ready observation. The last failing and first succeeding *call intervals* show when an external observer checked each condition. Their edges are not exact internal readiness times: a call itself takes time, the schedule may be interrupted, checks may transiently fail, and checks can perturb startup. `cumulativeProbeMs` reports only wall time spent in that probe; it cannot simply be subtracted from total startup. The process-launch mark includes launcher overhead. Workspace probe duration includes the external client and its verification work.

For WebView page-relative timing, after attaching the existing loopback-only debugger to the correct owned profile and page, separately evaluate:

```js
(() => {
  const nav = performance.getEntriesByType('navigation')[0];
  const paint = performance.getEntriesByType('paint').find(x => x.name === 'first-contentful-paint');
  return { timeOrigin: performance.timeOrigin, domInteractiveMs: nav?.domInteractive ?? null,
    domContentLoadedMs: nav?.domContentLoadedEventEnd ?? null,
    firstContentfulPaintMs: paint?.startTime ?? null };
})()
```

Keep page values relative to their own navigation and retain `null` when unavailable. Do not add them to the stopwatch values or treat first contentful paint as proof that the normal workspace is usable. To isolate process-to-Host internal time rather than an observation interval would require an explicit opt-in application-side monotonic marker in a future build; the existing frozen candidates cannot provide that measurement. Run baseline and Thin LTO in alternating order with the same helper and report all individual observations and probe durations, not only medians.

Synthetic helper checks: `pwsh -NoProfile -File scripts/startup-timeline.test.ps1`. They do not launch Studio or access its data.
