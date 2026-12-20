#Requires -Version 7.4
# Exercises only a compiled synthetic GUI and its two private Jobs. No Studio candidates are launched.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'The private Windows desktop check requires Windows' }
. "$PSScriptRoot/windows-notes-restart-platform.ps1"

function Assert([bool]$Condition, [string]$Reason) { if (!$Condition) { throw $Reason } }
function Read-Proof([string]$Path, $Run) {
  $deadline = [DateTime]::UtcNow.AddSeconds(12)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) { return (Get-Content -LiteralPath $Path -Raw) }
    if ([Issue64Gui]::WaitForSingleObject($Run.Handle,0) -eq 0) {
      [uint32]$code = 0
      [void][Issue64Gui]::GetExitCodeProcess($Run.Handle,[ref]$code)
      throw ('Synthetic private GUI exited before proof (0x{0:X8})' -f $code)
    }
    Start-Sleep -Milliseconds 100
  }
  throw 'The synthetic private desktop fixture did not become ready'
}

function Assert-FixtureIdentity($Run, [string]$Directory, [string]$DesktopName, [IntPtr]$Desktop, [string]$Executable) {
  $main = (Read-Proof (Join-Path $Directory 'main.json') $Run) | ConvertFrom-Json
  $child = (Read-Proof (Join-Path $Directory 'worker.json') $Run) | ConvertFrom-Json
  Assert ($main.pid -eq $Run.Id -and $main.child -eq $child.pid -and $main.inJob -and $child.inJob) 'Both synthetic entry points must begin inside a Job'
  Assert ($main.desktop -ceq $DesktopName -and $child.desktop -ceq $DesktopName) 'The synthetic GUI and its child must identify the private desktop'
  Assert (($Run.OwnsProcess($main.pid)) -and ($Run.OwnsProcess($child.pid)) -and $Run.ActiveProcesses() -eq 2) 'The original two processes must be members of exactly this Job'
  Assert (([Issue64Gui]::Image($Run.Handle) -ieq $Executable) -and
    ([Issue64Gui]::Windows($Desktop,$Run.Id) | Where-Object { [Issue64Gui]::Text($_) -ceq 'Synthetic Notes private window' })) 'The expected fixture window was not enumerated on the private desktop'
  Assert (!$Run.OwnsProcess([uint32]$PID)) 'The verifier itself must not belong to the owned Job'
  return $main
}

$root = [IO.Directory]::CreateTempSubdirectory('studio-notes-restart-').FullName
$desktop = [IntPtr]::Zero
$normal = $null
$linger = $null
$portOwner = $null
try {
  $exe = Join-Path $root 'notes-isolation-fixture.exe'
  $source = Join-Path $root 'notes-isolation-fixture.cs'
  [IO.File]::WriteAllText($source, @'
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class SyntheticNotesWindow {
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, uint length, out uint required);

    static void WriteProof(string directory, string name, string proof) {
        string final = Path.Combine(directory, name);
        string staged = final + ".pending";
        File.WriteAllText(staged, proof);
        File.Move(staged, final);
    }

    [STAThread] static int Main(string[] args) {
        using (var account = System.Security.Principal.WindowsIdentity.GetCurrent()) {
            if (new System.Security.Principal.WindowsPrincipal(account).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator))
                return 6;
        }
        bool inJob;
        var desktop = new StringBuilder(256);
        uint required;
        if (!IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out inJob) || !inJob ||
            !GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, desktop, 512, out required)) return 4;
        bool workspace = Environment.GetEnvironmentVariable("STUDIO_NOTES_FIXTURE_LINGER") == "1" && args.Length > 0 && args[0] == "--isolated-profile";
        if (workspace && (args.Length != 4 || args[2] != "--open-folder" || args[3] != Path.Combine(args[1], "workspace with spaces"))) return 7;
        if ((!workspace && args.Length != 2) || (args[0] != "--worker" && args[0] != "--isolated-profile")) return 5;
        string directory = args[1];
        int pid = Process.GetCurrentProcess().Id;
        string identity = "\"pid\":" + pid + ",\"inJob\":true,\"desktop\":\"" + desktop + "\"";
        if (args[0] == "--worker") {
            WriteProof(directory, "worker.json", "{" + identity + "}");
            Thread.Sleep(Timeout.Infinite);
            return 0;
        }
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start(1);
        try {
            var worker = Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--worker \"" + directory + "\"") { UseShellExecute = false, CreateNoWindow = true });
            using (worker)
            using (var form = new Form { Text = "Synthetic Notes private window" }) {
                var endpoint = (IPEndPoint)listener.LocalEndpoint;
                form.Shown += delegate {
                    WriteProof(directory, "main.json", "{" + identity + ",\"child\":" + worker.Id + ",\"port\":" + endpoint.Port + "}");
                };
                form.FormClosing += delegate(object sender, FormClosingEventArgs eventArgs) {
                    File.WriteAllText(Path.Combine(directory, "close-received"), "WM_CLOSE from owned verifier");
                    if (Environment.GetEnvironmentVariable("STUDIO_NOTES_FIXTURE_LINGER") == "1") eventArgs.Cancel = true;
                };
                Application.Run(form);
            }
        } finally { listener.Stop(); }
        return 0;
    }
}
'@)
  $csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  & $csc /nologo /target:winexe /r:System.Windows.Forms.dll "/out:$exe" $source
  if ($LASTEXITCODE) { throw 'Could not compile the synthetic Windows GUI fixture' }
  $desktopName = 'StudioNotes-' + [guid]::NewGuid().ToString('N')
  $desktop = [Issue64Gui]::CreateDesktop($desktopName,[IntPtr]::Zero,[IntPtr]::Zero,0,0x1ff,[IntPtr]::Zero)
  if ($desktop -eq [IntPtr]::Zero) { throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
  $environment = Get-NotesCandidateEnvironment $root
  $fixtureHome = Join-Path $root 'home'
  foreach ($entry in @{ APPDATA = 'AppData/Roaming'; LOCALAPPDATA = 'AppData/Local' }.GetEnumerator()) {
    $path = Join-Path $fixtureHome $entry.Value
    $available = ($environment -ccontains "$($entry.Key)=$path") -and (Test-Path -LiteralPath $path -PathType Container)
    Assert $available 'The synthetic Windows home must provide its ordinary AppData directories'
  }
  $cache = Join-Path $fixtureHome 'AppData/Local/Microsoft/Windows/INetCache'
  $cacheTarget = [IO.Directory]::CreateDirectory((Join-Path $cache 'IE')).FullName
  $null = New-Item -ItemType Junction -Path (Join-Path $cache 'Content.IE5') -Target $cacheTarget
  $normalDirectory = [IO.Directory]::CreateDirectory((Join-Path $root 'graceful')).FullName
  $lingerDirectory = [IO.Directory]::CreateDirectory((Join-Path $root 'timeout')).FullName
  $normal = [StudioNotesCandidateProcess]::StartNotes($exe,$normalDirectory,$root,$desktopName,$environment)
  $lingerEnvironment = [string[]](($environment + 'STUDIO_NOTES_FIXTURE_LINGER=1') | Sort-Object)
  $workspace = [IO.Directory]::CreateDirectory((Join-Path $lingerDirectory 'workspace with spaces')).FullName
  $linger = [StudioNotesCandidateProcess]::StartIsolatedWorkspace($exe,$lingerDirectory,$workspace,$root,$desktopName,$lingerEnvironment)
  $first = Assert-FixtureIdentity $normal $normalDirectory $desktopName $desktop $exe
  $second = Assert-FixtureIdentity $linger $lingerDirectory $desktopName $desktop $exe
  Assert (!$normal.OwnsProcess($second.pid) -and !$linger.OwnsProcess($first.pid)) 'Synthetic Jobs must remain independent'
  Assert ($normal.Stop($desktop) -eq 0) 'The graceful fixture or its descendant remained in the Job'
  [uint32]$normalCode = 99
  [void][Issue64Gui]::GetExitCodeProcess($normal.Handle,[ref]$normalCode)
  Assert ($normalCode -eq 0 -and (Test-Path -LiteralPath (Join-Path $normalDirectory 'close-received'))) 'The graceful fixture should reach its normal exit'
  Assert ($linger.ActiveProcesses() -eq 2) 'Stopping the first Job must not stop the separate synthetic Job'
  $portOwner = New-NotesPortReservation $first.port
  Assert ($portOwner.LocalEndpoint.Port -eq $first.port -and $portOwner.LocalEndpoint.Address.Equals([Net.IPAddress]::Loopback)) 'The old fixture port must be reserved on loopback'
  $portOwner.Stop()
  $portOwner = $null
  $portOwner = New-NotesPortReservation $first.port
  Assert ($portOwner.LocalEndpoint.Port -eq $first.port) 'The prior loopback reservation leaked its port'
  $portOwner.Stop()
  $portOwner = $null
  Assert ($linger.Stop($desktop) -eq 0) 'The timed-out synthetic GUI or its descendant remained in the Job'
  [uint32]$timeoutCode = 99
  [void][Issue64Gui]::GetExitCodeProcess($linger.Handle,[ref]$timeoutCode)
  Assert ($timeoutCode -eq 1 -and (Test-Path -LiteralPath (Join-Path $lingerDirectory 'close-received'))) 'The timed-out window should ignore its close request and be stopped by the Job'
} finally {
  if ($portOwner) { $portOwner.Stop() }
  if ($normal) { $normal.Dispose() }
  if ($linger) { $linger.Dispose() }
  $desktopClosed = $desktop -eq [IntPtr]::Zero -or [Issue64Gui]::CloseDesktop($desktop)
  Remove-NotesCandidateFiles $root
}
Assert ($desktopClosed -and !(Test-Path -LiteralPath $root)) 'The private desktop or temporary fixture was not cleaned'
[ordered]@{
  nonAdministrator=$true; guiInJobAtEntry=$first.inJob; privateDesktopIdentity=$first.desktop -ceq $desktopName; exactOwnedJobs=$true;
  gracefulExit=$normalCode; timedOutExit=$timeoutCode; twoDescendantsStopped=$true; unrelatedJobPreserved=$true;
  oldLoopbackPort=$first.port; oldPortReleasedAndRebound=$true; privateDesktopClosed=$desktopClosed; temporaryFixtureRemoved=$true
} | ConvertTo-Json -Compress
