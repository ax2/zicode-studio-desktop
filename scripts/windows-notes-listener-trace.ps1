function Start-NotesListenerTrace(
  [string]$Node,[string]$TraceScript,$Endpoint,[string]$Profile,[string[]]$Environment
) {
  $start=[Diagnostics.ProcessStartInfo]::new($Node)
  $start.UseShellExecute=$false
  $start.CreateNoWindow=$true
  $start.RedirectStandardInput=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  if($Environment){
    $start.Environment.Clear()
    foreach($entry in $Environment){
      $pair=$entry.Split('=',2)
      $start.Environment[$pair[0]]=$pair[1]
    }
  }
  foreach($arg in $TraceScript,$Endpoint.Debugger.AbsoluteUri,$Endpoint.Host.AbsoluteUri,$Profile){
    $start.ArgumentList.Add($arg)
  }
  $process=[Diagnostics.Process]::Start($start)
  $stderr=$process.StandardError.ReadToEndAsync()
  try{
    $reading=$process.StandardOutput.ReadLineAsync()
    if(!$reading.Wait(17000) -or !$reading.Result){
      $detail=if($stderr.IsCompleted){$stderr.Result.Trim()}else{'Timed out binding exact product trace lines'}
      throw "Could not arm the same-WebView trace: $detail"
    }
    $ready=$reading.Result|ConvertFrom-Json -AsHashtable
    if($ready.status -cne 'trace-ready' -or @($ready.stages).Count -ne 7){throw 'The trace did not bind all seven exact diagnostics'}
    return @{process=$process;stderr=$stderr;ready=$ready}
  }catch{
    if(!$process.HasExited){$process.Kill();[void]$process.WaitForExit(3000)}
    $process.Dispose()
    throw
  }
}

function Complete-NotesListenerTrace($Trace) {
  $process=$Trace.process
  try{
    $process.StandardInput.WriteLine('finish')
    $process.StandardInput.Close()
    $reading=$process.StandardOutput.ReadToEndAsync()
    if(!$process.WaitForExit(15000)){throw 'The isolated trace did not exit after the one bounded action'}
    if($process.ExitCode){throw "Private trace failed: $($Trace.stderr.Result.Trim())"}
    $result=$reading.Result.Trim()|ConvertFrom-Json -AsHashtable
    if($result.status -cne 'trace-complete' -or @($result.unexpectedPauses).Count){
      throw 'A breakpoint paused the WebView or the scoped observation was incomplete'
    }
    return @{positions=$Trace.ready.stages;steps=$result.steps;unexpectedPauses=$result.unexpectedPauses}
  }finally{
    if(!$process.HasExited){$process.Kill();[void]$process.WaitForExit(3000)}
    $process.Dispose()
  }
}
