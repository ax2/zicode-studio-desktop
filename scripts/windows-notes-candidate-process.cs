public sealed class StudioNotesCandidateProcess : IDisposable {
    private const uint WaitTimeout = 258;
    private IntPtr job;
    private Issue64Gui.PI child;

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimit {
        public long PerProcessTime, PerJobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimit {
        public BasicLimit Basic;
        public ulong ReadCount, WriteCount, OtherCount, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint Faults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int type, ref ExtendedLimit information, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, int type, out Accounting information, int size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, int type, IntPtr buffer, int size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string app, StringBuilder args, IntPtr processAttributes, IntPtr threadAttributes,
        bool inherit, uint flags, IntPtr environment, string directory, ref Issue64Gui.SI startup, out Issue64Gui.PI process);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SaferCreateLevel(uint scope, uint level, uint flags, out IntPtr handle, IntPtr reserved);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SaferComputeTokenFromLevel(IntPtr level, IntPtr input,
        out Microsoft.Win32.SafeHandles.SafeAccessTokenHandle limited, uint flags, IntPtr reserved);
    [DllImport("advapi32.dll")]
    private static extern bool SaferCloseLevel(IntPtr handle);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessAsUser(Microsoft.Win32.SafeHandles.SafeAccessTokenHandle limited,
        string app, StringBuilder args, IntPtr pa, IntPtr ta, bool inherit, uint flags,
        IntPtr environment, string directory, ref Issue64Gui.SI startup, out Issue64Gui.PI process);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

    public uint Id { get { return child.pid; } }
    public IntPtr Handle { get { return child.process; } }

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    public static bool Restored(IntPtr window) {
        return Issue64Gui.Visible(window) && !IsIconic(window);
    }

    public static StudioNotesCandidateProcess Start(string executable, string profile, string directory, string desktop, string[] environment) {
        return StartOwned(executable, "--isolated-profile \"" + profile + "\"", directory, desktop, environment);
    }

    public static StudioNotesCandidateProcess StartIsolatedWorkspace(string executable, string profile, string workspace, string directory, string desktop, string[] environment) {
        return StartStandard(executable, "--isolated-profile \"" + profile + "\" --open-folder \"" + workspace + "\"", directory, desktop, environment);
    }

    public static StudioNotesCandidateProcess StartInstalled(string executable, bool fromLogin, string directory, string desktop, string[] environment) {
        return StartOwned(executable, fromLogin ? "--zicode-studio-login" : "", directory, desktop, environment);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IntegrityLabel { public IntPtr Sid; public uint Attributes; }
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int type, IntPtr buffer, int size, out int returned);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(IntPtr token, int type, ref IntegrityLabel label, int size);

    private static int Integrity(IntPtr token) {
        const int size = 128;
        var buffer = Marshal.AllocHGlobal(size);
        try {
            if (!GetTokenInformation(token, 25, buffer, size, out _)) throw new Win32Exception();
            var sid = new System.Security.Principal.SecurityIdentifier(Marshal.ReadIntPtr(buffer)).Value;
            if (!sid.StartsWith("S-1-16-")) throw new InvalidOperationException("Expected integrity label");
            return Int32.Parse(sid.Substring(7));
        } finally { Marshal.FreeHGlobal(buffer); }
    }

    private static void LowerToMedium(IntPtr token) {
        var sid = new System.Security.Principal.SecurityIdentifier("S-1-16-8192");
        var bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        var buffer = Marshal.AllocHGlobal(bytes.Length);
        try {
            Marshal.Copy(bytes, 0, buffer, bytes.Length);
            var label = new IntegrityLabel { Sid = buffer, Attributes = 0x20 };
            if (!SetTokenInformation(token, 25, ref label, Marshal.SizeOf(typeof(IntegrityLabel)) + bytes.Length))
                throw new Win32Exception();
        } finally { Marshal.FreeHGlobal(buffer); }
    }

    public static StudioNotesCandidateProcess StartNotes(string executable, string profile, string directory, string desktop, string[] environment) {
        return StartStandard(executable, "--isolated-profile \"" + profile + "\"", directory, desktop, environment);
    }

    private static StudioNotesCandidateProcess StartStandard(string executable, string arguments, string directory, string desktop, string[] environment) {
        // WebView2 may delegate browser startup outside the Job when the runner is elevated.
        // Only reduce the verifier's own rights. Never inherit handles or fall back to elevation.
        using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent()) {
            if (!new System.Security.Principal.WindowsPrincipal(identity).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator))
                return StartOwned(executable, arguments, directory, desktop, environment);
            Microsoft.Win32.SafeHandles.SafeAccessTokenHandle limited;
            // SAFER_SCOPEID_USER, SAFER_LEVELID_NORMALUSER, SAFER_LEVEL_OPEN.
            if (!SaferCreateLevel(2, 0x20000, 1, out var level, IntPtr.Zero)) throw new Win32Exception();
            try {
                if (!SaferComputeTokenFromLevel(level, identity.Token, out limited, 0, IntPtr.Zero))
                    throw new Win32Exception();
            } finally { SaferCloseLevel(level); }
            using (limited)
            using (var reduced = new System.Security.Principal.WindowsIdentity(limited.DangerousGetHandle())) {
                if (new System.Security.Principal.WindowsPrincipal(reduced).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator))
                    throw new InvalidOperationException("Expected a non-administrator verifier");
                var handle = limited.DangerousGetHandle();
                if (Integrity(handle) > 8192) LowerToMedium(handle);
                if (Integrity(handle) > 8192) throw new InvalidOperationException("Expected medium or lower integrity");
                return StartOwned(executable, arguments, directory, desktop, environment, limited);
            }
        }
    }

    private static StudioNotesCandidateProcess StartOwned(string executable, string arguments, string directory, string desktop, string[] environment,
        Microsoft.Win32.SafeHandles.SafeAccessTokenHandle limited = null) {
        var run = new StudioNotesCandidateProcess();
        var nativeEnvironment = Marshal.StringToHGlobalUni(String.Join("\0", environment) + "\0\0");
        try {
            run.job = CreateJobObject(IntPtr.Zero, null);
            if (run.job == IntPtr.Zero) throw new Win32Exception();
            var limit = new ExtendedLimit();
            limit.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (!SetInformationJobObject(run.job, 9, ref limit, Marshal.SizeOf(limit))) throw new Win32Exception();
            var startup = new Issue64Gui.SI();
            startup.cb = Marshal.SizeOf(startup);
            startup.desktop = "WinSta0\\" + desktop;
            const uint flags = 0x4 | 0x400 | 0x08000000; // Suspended, Unicode environment, no console.
            var command = new StringBuilder("\"" + executable + "\"");
            if (arguments.Length != 0) command.Append(" ").Append(arguments);
            bool created = limited == null
                ? CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, false, flags, nativeEnvironment,
                    directory, ref startup, out run.child)
                : CreateProcessAsUser(limited, executable, command, IntPtr.Zero, IntPtr.Zero, false, flags, nativeEnvironment,
                    directory, ref startup, out run.child);
            if (!created) throw new Win32Exception();
            if (!AssignProcessToJobObject(run.job, run.child.process)) {
                var failure = new Win32Exception();
                // This original handle still identifies our suspended child before job assignment.
                if (!TerminateProcess(run.child.process, 1) || Issue64Gui.WaitForSingleObject(run.child.process, 3000) != 0)
                    throw new InvalidOperationException("The suspended owned candidate did not stop after job assignment failed", failure);
                throw failure;
            }
            if (ResumeThread(run.child.thread) == UInt32.MaxValue) throw new Win32Exception();
            return run;
        } catch {
            run.Dispose();
            throw;
        } finally {
            Marshal.FreeHGlobal(nativeEnvironment);
        }
    }

    public uint ActiveProcesses() {
        Accounting information;
        if (!QueryInformationJobObject(job, 1, out information, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero))
            throw new Win32Exception();
        return information.ActiveProcesses;
    }

    private string ReadJobWithProcessHandle(uint pid, out int error) {
        error = 0;
        var process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) {
            error = Marshal.GetLastWin32Error();
            return "open-process-failed";
        }
        try {
            bool owned;
            if (IsProcessInJob(process, job, out owned)) return owned ? "member" : "not-member";
            error = Marshal.GetLastWin32Error();
            return "is-process-in-job-failed";
        } finally { Issue64Gui.CloseHandle(process); }
    }

    public bool OwnsProcess(uint pid) {
        return ReadJobWithProcessHandle(pid, out _) == "member";
    }

    // The Job list helps diagnose the failure. Only the existing handle check authorizes a connection.
    public string DescribeProcessJob(uint pid) {
        int error;
        var handle = ReadJobWithProcessHandle(pid, out error);
        return handle + ":" + error + ";job-list:" + ReadJobListMembership(pid);
    }

    private string ReadJobListMembership(uint pid) {
        if (job == IntPtr.Zero) return "no-job";
        const int headerSize = 8; // Two DWORDs precede a variable-length ULONG_PTR list.
        for (var capacity = 32; capacity <= 4096; capacity *= 2) {
            var size = headerSize + IntPtr.Size * capacity;
            var buffer = Marshal.AllocHGlobal(size);
            try {
                if (!QueryInformationJobObject(job, 3, buffer, size, IntPtr.Zero)) {
                    var error = Marshal.GetLastWin32Error();
                    if (error == 234) continue; // ERROR_MORE_DATA
                    return "query-failed:" + error;
                }
                var assigned = Marshal.ReadInt32(buffer);
                var count = Marshal.ReadInt32(buffer, 4);
                if (count < 0 || count > capacity || assigned < count) return "invalid-count";
                if (assigned > count) continue;
                for (var i = 0; i < count; i++) {
                    var item = Marshal.ReadIntPtr(buffer, headerSize + i * IntPtr.Size);
                    if (unchecked((ulong)item.ToInt64()) == pid) return "member";
                }
                return "not-member";
            } finally { Marshal.FreeHGlobal(buffer); }
        }
        return "capacity-exceeded";
    }

    public uint Stop(IntPtr desktop) {
        if (Issue64Gui.WaitForSingleObject(child.process, 0) == WaitTimeout) {
            foreach (var window in Issue64Gui.Windows(desktop, child.pid)) {
                uint owner;
                GetWindowThreadProcessId(window, out owner);
                if (owner == child.pid) Issue64Gui.PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
            }
            Issue64Gui.WaitForSingleObject(child.process, 2500);
        }
        if (ActiveProcesses() != 0 && !TerminateJobObject(job, 1) && ActiveProcesses() != 0) throw new Win32Exception();
        for (var attempt = 0; attempt < 80; attempt++) {
            if (ActiveProcesses() == 0) return 0;
            System.Threading.Thread.Sleep(100);
        }
        return ActiveProcesses();
    }

    public void Dispose() {
        if (job != IntPtr.Zero) { Issue64Gui.CloseHandle(job); job = IntPtr.Zero; }
        if (child.thread != IntPtr.Zero) { Issue64Gui.CloseHandle(child.thread); child.thread = IntPtr.Zero; }
        if (child.process != IntPtr.Zero) { Issue64Gui.CloseHandle(child.process); child.process = IntPtr.Zero; }
    }
}
