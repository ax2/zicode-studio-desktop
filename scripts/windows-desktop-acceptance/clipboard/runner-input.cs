using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class StudioClipboardRunnerInput {
    [StructLayout(LayoutKind.Sequential)]
    private struct Keyboard {
        public ushort VirtualKey, ScanCode;
        public uint Flags, Time;
        public UIntPtr ExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Mouse {
        public int X, Y;
        public uint Data, Flags, Time;
        public UIntPtr ExtraInfo;
    }
    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion {
        [FieldOffset(0)] public Keyboard Keyboard;
        [FieldOffset(0)] public Mouse Mouse;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input {
        public uint Kind;
        public InputUnion Value;
    }
    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, uint bytes, out uint needed);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);

    private static string Name(IntPtr desktop) {
        var name = new StringBuilder(128);
        uint required;
        if (desktop == IntPtr.Zero || !GetUserObjectInformation(desktop, 2, name, (uint)name.Capacity * 2, out required))
            throw new Win32Exception();
        return name.ToString();
    }

    public static string RequireCurrentDesktop(IntPtr original) {
        var active = OpenInputDesktop(0, false, 1);
        if (active == IntPtr.Zero) throw new Win32Exception();
        try {
            var name = Name(active);
            if (!String.Equals(name, Name(original), StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(name, Name(GetThreadDesktop(GetCurrentThreadId())), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The runner shell is not on the original interactive input desktop");
            return name;
        } finally { CloseDesktop(active); }
    }

    private static bool BelongsTo(IntPtr window, uint process) {
        uint owner;
        return window != IntPtr.Zero && GetWindowThreadProcessId(window, out owner) != 0 && owner == process;
    }

    public static void FocusOwnedWindow(IntPtr[] windows, uint process) {
        if (BelongsTo(GetForegroundWindow(), process)) return;
        foreach (var window in windows) {
            if (!BelongsTo(window, process) || !IsWindowVisible(window)) continue;
            if (!SetForegroundWindow(window)) continue;
            Thread.Sleep(50);
            if (BelongsTo(GetForegroundWindow(), process)) return;
        }
        throw new InvalidOperationException("The owned Studio process does not have a foreground window");
    }

    public static void SendShortcut(uint process) {
        var active = OpenInputDesktop(0, false, 1);
        if (active == IntPtr.Zero) throw new Win32Exception();
        try { RequireCurrentDesktop(active); }
        finally { CloseDesktop(active); }
        if (!BelongsTo(GetForegroundWindow(), process))
            throw new InvalidOperationException("Studio lost foreground input");
        const ushort Ctrl = 0x11, Shift = 0x10, Alt = 0x12, F8 = 0x77;
        foreach (var key in new ushort[] { Ctrl, Shift, Alt, F8 })
            if ((GetAsyncKeyState(key) & 0x8000) != 0)
                throw new InvalidOperationException("The disposable runner has an unexpected held key");
        var input = new[] { Key(Ctrl, false), Key(Shift, false), Key(F8, false), Key(F8, true), Key(Shift, true), Key(Ctrl, true) };
        var size = Marshal.SizeOf(typeof(Input));
        if (size != 40 || SendInput((uint)input.Length, input, size) != (uint)input.Length)
            throw new InvalidOperationException("Could not deliver the real Ctrl+Shift+F8 keyboard chord");
    }

    private static Input Key(ushort key, bool released) {
        return new Input {
            Kind = 1,
            Value = new InputUnion { Keyboard = new Keyboard { VirtualKey = key, Flags = released ? 2U : 0U } },
        };
    }
}
