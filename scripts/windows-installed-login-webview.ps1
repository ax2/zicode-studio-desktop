# WebView2 can put its browser process outside the application's Windows Job.
# Observe natural shutdown by exact fresh profile and process identity.
if (!('StudioLoginWindowsArguments' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class StudioLoginWindowsArguments {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CommandLineToArgvW(string commandLine, out int count);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    public static string[] Split(string commandLine) {
        int count;
        var pointer = CommandLineToArgvW(commandLine, out count);
        if (pointer == IntPtr.Zero) throw new Win32Exception();
        try {
            var result = new string[count];
            for (int i = 0; i < count; i++) {
                result[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer, i * IntPtr.Size));
            }
            return result;
        } finally { LocalFree(pointer); }
    }
}
'@
}

function Get-StudioLoginProfileArgument([string]$CommandLine) {
  if ([string]::IsNullOrWhiteSpace($CommandLine)) { return }
  $arguments = [StudioLoginWindowsArguments]::Split($CommandLine)
  $values = @(
    for ($index = 1; $index -lt $arguments.Count; $index++) {
      $argument = $arguments[$index]
      if ($argument.StartsWith('--user-data-dir=', [StringComparison]::OrdinalIgnoreCase)) {
        $argument.Substring('--user-data-dir='.Length)
      } elseif ($argument -ieq '--user-data-dir') {
        $index++
        if ($index -ge $arguments.Count) { throw 'Missing WebView2 profile argument' }
        $arguments[$index]
      }
    }
  )
  if ($values.Count -ne 1 -or ![IO.Path]::IsPathFullyQualified($values[0])) {
    throw 'The installed WebView2 process lacks one absolute profile argument'
  }
  return [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($values[0]))
}


function Find-StudioLoginWebView([string]$NormalData, [DateTime]$AppStartedUtc) {
  $webview = Join-Path $NormalData 'webview'
  $engine = Join-Path $webview 'EBWebView'
  if (!(Test-Path -LiteralPath $engine -PathType Container)) { return }
  foreach ($path in $NormalData, $webview, $engine) {
    if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw 'Unexpected linked path in the fresh installed login profile'
    }
  }
  $matches = @(
    foreach ($owner in Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'") {
      if (!$owner.CommandLine -or !$owner.CreationDate -or
          ([DateTime]$owner.CreationDate).ToUniversalTime() -lt $AppStartedUtc) { continue }
      $arguments = [StudioLoginWindowsArguments]::Split($owner.CommandLine)
      if ($arguments -match '^--type(?:=|$)') { continue }
      try { $profile = Get-StudioLoginProfileArgument $owner.CommandLine } catch { continue }
      if ($profile -and [string]::Equals($profile, [IO.Path]::GetFullPath($engine), [StringComparison]::OrdinalIgnoreCase)) {
        @{ processId = [uint32]$owner.ProcessId; startedUtc = ([DateTime]$owner.CreationDate).ToUniversalTime() }
      }
    }
  )
  if ($matches.Count -gt 1) { throw 'The fresh installed profile has more than one WebView2 browser process' }
  if ($matches.Count -eq 1) { return $matches[0] }
}
