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
        return StartOwned(executable, "--isolated-profile \"" + profile + "\" --open-folder \"" + workspace + "\"", directory, desktop, environment);
    }

    public static StudioNotesCandidateProcess StartInstalled(string executable, bool fromLogin, string directory, string desktop, string[] environment) {
        return StartOwned(executable, fromLogin ? "--zicode-studio-login" : "", directory, desktop, environment);
    }

    private static StudioNotesCandidateProcess StartOwned(string executable, string arguments, string directory, string desktop, string[] environment) {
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
            if (!CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, false, flags, nativeEnvironment,
                directory, ref startup, out run.child)) throw new Win32Exception();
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

    public bool OwnsProcess(uint pid) {
        var process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return false;
        try {
            bool owned;
            return IsProcessInJob(process, job, out owned) && owned;
        } finally { Issue64Gui.CloseHandle(process); }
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
