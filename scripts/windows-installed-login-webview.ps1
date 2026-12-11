# WebView2 can put its browser process outside the application's Windows Job.
# Prove a fresh, exact profile and listener instead of allowing an arbitrary debugger.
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

function Get-StudioLoginDebuggerListenerId($Listeners) {
  if (!$Listeners.Count) { return }
  if ($Listeners | Where-Object LocalAddress -CNotIn @('127.0.0.1', '::1')) {
    throw 'The installed login debugger listens beyond loopback'
  }
  $ipv4 = @($Listeners | Where-Object LocalAddress -CEQ '127.0.0.1')
  if (!$ipv4.Count) { return }
  $owners = @($Listeners.OwningProcess | Sort-Object -Unique)
  if ($ipv4.Count -ne 1 -or $owners.Count -ne 1 -or $owners[0] -le 0) {
    throw 'The installed login debugger does not have one loopback listener owner'
  }
  return [uint32]$owners[0]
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
        if ($index -ge $arguments.Count) { throw 'Missing debugger profile argument' }
        $arguments[$index]
      }
    }
  )
  if ($values.Count -ne 1 -or ![IO.Path]::IsPathFullyQualified($values[0])) {
    throw 'The installed login debugger lacks one absolute profile argument'
  }
  return [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($values[0]))
}

function Confirm-StudioLoginDebuggerOwner($Owner, [uint32]$ListenerId, [string]$ExpectedProfile, [DateTime]$AppStartedUtc) {
  if (!$Owner -or $Owner.ProcessId -ne $ListenerId -or $Owner.Name -ine 'msedgewebview2.exe' -or
      !$Owner.CreationDate -or ([DateTime]$Owner.CreationDate).ToUniversalTime() -lt $AppStartedUtc) {
    throw 'The installed login debugger is not a freshly started WebView2 process'
  }
  $profile = Get-StudioLoginProfileArgument $Owner.CommandLine
  if (!$profile -or ![string]::Equals($profile, [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($ExpectedProfile)), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The installed login debugger belongs to a different profile'
  }
}

function Find-StudioLoginDebugger([string]$NormalData, [DateTime]$AppStartedUtc) {
  $webview = Join-Path $NormalData 'webview'
  $engine = Join-Path $webview 'EBWebView'
  $portFile = Join-Path $engine 'DevToolsActivePort'
  if (!(Test-Path -LiteralPath $portFile -PathType Leaf)) { return }
  foreach ($path in $NormalData, $webview, $engine, $portFile) {
    if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw 'Unexpected linked path in the fresh installed login profile'
    }
  }
  [int]$port = 0
  if (![int]::TryParse((Get-Content -LiteralPath $portFile -TotalCount 1), [ref]$port) -or $port -lt 1 -or $port -gt 65535) { return }
  $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
  $listenerId = Get-StudioLoginDebuggerListenerId $listeners
  if (!$listenerId) { return }
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$listenerId"
  # WebView2 passes the Chromium profile subdirectory (EBWebView) on its command line.
  Confirm-StudioLoginDebuggerOwner $owner $listenerId $engine $AppStartedUtc
  return @{
    endpoint = [uri]"http://127.0.0.1:$port/"
    processId = $listenerId
    startedUtc = ([DateTime]$owner.CreationDate).ToUniversalTime()
  }
}
