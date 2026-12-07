# Each callback handles only the supplied candidate and the exact resources it opened.
function Invoke-NotesRestartSequence($Old, $New, $Phases, [scriptblock]$Start, [scriptblock]$WaitForHost,
    [scriptblock]$Verify, [scriptblock]$Stop, [scriptblock]$Reserve, [scriptblock]$Release) {
  $initial = $null
  $reservation = $null
  try {
    foreach ($phase in 'seed','migrate','reopen') {
      $candidate = if ($phase -ceq 'seed') { $Old } else { $New }
      $record = [ordered]@{ phase=$phase; executableSha256=$candidate.ExecutableSha256; notesSha256=$candidate.NotesSha256; status='started' }
      $Phases.Add($record)
      $run = $null
      try {
        if ($phase -ceq 'reopen') { $reservation = & $Reserve $initial.Port }
        $run = & $Start $candidate
        $record.pid = $run.Id
        $endpoints = & $WaitForHost $run $candidate $record
        $origin = $endpoints.Host
        $record.host = $origin.AbsoluteUri
        $record.debugger = $endpoints.Debugger.AbsoluteUri
        if ($phase -ceq 'seed') { $initial = $origin }
        if ($phase -ceq 'migrate' -and $origin.Port -ne $initial.Port) { throw 'Migration did not return to the seeded Host port' }
        if ($phase -ceq 'reopen' -and $origin.Port -eq $initial.Port) { throw 'Reopen did not select a different Host port' }
        $record.proof = & $Verify $phase $candidate $endpoints
        $record.status = 'passed'
      } catch {
        $record.status = 'failed'
        $record.error = $_.Exception.Message
        throw
      } finally {
        if ($run) {
          try {
            $record.ownedProcessesRemaining = & $Stop $run
            if ($record.ownedProcessesRemaining -ne 0) { throw 'The owned candidate process tree did not exit' }
          } catch {
            $record.status = 'failed'
            $record.cleanupError = $_.Exception.Message
            throw
          }
        }
      }
    }
  } finally {
    if ($reservation) { & $Release $reservation }
  }
}
