using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class StudioShell1421 {
    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);

    public static void RefreshAssociations() {
        SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero);
    }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214e6-0000-0000-c000-000000000046")]
    interface IShellFolder {
        [PreserveSig] int ParseDisplayName(IntPtr one, IntPtr two, IntPtr three, IntPtr four, IntPtr five, IntPtr six);
        [PreserveSig] int EnumObjects(IntPtr one, uint two, IntPtr three);
        [PreserveSig] int BindToObject(IntPtr one, IntPtr two, IntPtr three, IntPtr four);
        [PreserveSig] int BindToStorage(IntPtr one, IntPtr two, IntPtr three, IntPtr four);
        [PreserveSig] int CompareIDs(IntPtr one, IntPtr two, IntPtr three);
        [PreserveSig] int CreateViewObject(IntPtr one, IntPtr two, IntPtr three);
        [PreserveSig] int GetAttributesOf(uint one, IntPtr two, IntPtr three);
        [PreserveSig] int GetUIObjectOf(IntPtr window, uint count, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] IntPtr[] items, ref Guid iid, IntPtr reserved, [MarshalAs(UnmanagedType.Interface)] out IContextMenu contextMenu);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214e4-0000-0000-c000-000000000046")]
    interface IContextMenu {
        [PreserveSig] int QueryContextMenu(IntPtr menu, uint index, uint first, uint last, uint flags);
        [PreserveSig] int InvokeCommand(ref InvokeCommandInfo info);
        [PreserveSig] int GetCommandString(UIntPtr offset, uint flags, IntPtr reserved, IntPtr text, uint length);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct InvokeCommandInfo {
        public int Size;
        public uint Flags;
        public IntPtr Window;
        public IntPtr Verb;
        public IntPtr Parameters;
        public IntPtr Directory;
        public int Show;
        public uint HotKey;
        public IntPtr Icon;
    }

    [DllImport("Shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHParseDisplayName(string name, IntPtr bind, out IntPtr pidl, uint attrIn, out uint attrOut);
    [DllImport("Shell32.dll")]
    static extern int SHBindToParent(IntPtr pidl, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IShellFolder folder, out IntPtr child);
    [DllImport("User32.dll", SetLastError = true)]
    static extern IntPtr CreatePopupMenu();
    [DllImport("User32.dll")]
    static extern bool DestroyMenu(IntPtr menu);
    [DllImport("User32.dll")]
    static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("User32.dll")]
    static extern uint GetMenuItemID(IntPtr menu, int pos);
    [DllImport("User32.dll")]
    static extern IntPtr GetSubMenu(IntPtr menu, int pos);
    [DllImport("User32.dll", CharSet = CharSet.Unicode)]
    static extern int GetMenuString(IntPtr menu, uint item, StringBuilder buf, int len, uint flags);
    [DllImport("User32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("Shlwapi.dll", CharSet = CharSet.Unicode)]
    static extern int AssocQueryString(uint flags, uint associationString, string type, string extra, StringBuilder result, ref uint size);

    delegate bool EnumerateWindow(IntPtr window, IntPtr unused);
    [DllImport("User32.dll", SetLastError = true)]
    static extern bool EnumWindows(EnumerateWindow callback, IntPtr unused);
    [DllImport("User32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr window, out uint owner);
    [DllImport("User32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);

    public static IntPtr VisibleOwnedWindow(uint processId, string expectedTitle) {
        IntPtr found = IntPtr.Zero;
        bool duplicate = false;
        var title = new StringBuilder(512);
        if (!EnumWindows((window, unused) => {
            GetWindowThreadProcessId(window, out uint owner);
            if (owner != processId || !IsWindowVisible(window)) return true;
            title.Clear();
            if (GetWindowText(window, title, title.Capacity) <= 0 || title.ToString() != expectedTitle) return true;
            if (found != IntPtr.Zero) duplicate = true;
            found = window;
            return true;
        }, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception();
        if (duplicate) throw new InvalidOperationException("Multiple owned windows match the Explorer workspace");
        return found;
    }

    // Match the user's effective ProgID. Compare HRESULTs if a type has no registered app.
    public static string Default(string type) {
        var result = new StringBuilder(4096);
        uint size = (uint)result.Capacity;
        int hr = AssocQueryString(type.StartsWith(".") ? 0u : 0x1000u, 20, type, null, result, ref size);
        if (hr == 0) return result.ToString();
        if (hr == unchecked((int)0x80070483) || hr == unchecked((int)0x80070002)) return "unassigned";
        Marshal.ThrowExceptionForHR(hr);
        throw new InvalidOperationException("AssocQueryString did not supply a ProgID");
    }

    public sealed class MenuEntry {
        public int Depth { get; set; }
        public uint Id { get; set; }
        public string Caption { get; set; }
        public int? UnicodeStatus { get; set; }
        public string UnicodeVerb { get; set; }
        public int? AnsiStatus { get; set; }
        public string AnsiVerb { get; set; }
    }

    public static int AssociationCommandStatus(string extension, string verb, string expected, out bool matches) {
        var command = new StringBuilder(4096);
        uint size = (uint)command.Capacity;
        const uint commandString = 1;
        int status = AssocQueryString(0, commandString, extension, verb, command, ref size);
        matches = status == 0 && string.Equals(command.ToString(), expected, StringComparison.OrdinalIgnoreCase);
        return status;
    }

    static void InspectMenu(IContextMenu context, IntPtr menu, uint first, uint last, IntPtr text,
                            int depth, List<MenuEntry> entries) {
        const int maxEntries = 100, maxDepth = 4, capacity = 512;
        int count = GetMenuItemCount(menu);
        if (count < 0) throw new System.ComponentModel.Win32Exception();
        for (int i = 0; i < count && entries.Count < maxEntries; ++i) {
            var caption = new StringBuilder(capacity);
            GetMenuString(menu, (uint)i, caption, capacity, 0x0400); // MF_BYPOSITION
            uint id = GetMenuItemID(menu, i);
            IntPtr submenu = GetSubMenu(menu, i);
            if (String.IsNullOrEmpty(caption.ToString()) && submenu == IntPtr.Zero && (id < first || id > last))
                continue;
            var entry = new MenuEntry { Depth = depth, Id = id, Caption = caption.ToString() };
            if (id >= first && id <= last) {
                UIntPtr offset = (UIntPtr)(id - first);
                Marshal.WriteInt16(text, 0);
                int unicode = context.GetCommandString(offset, 4, IntPtr.Zero, text, capacity); // GCS_VERBW
                entry.UnicodeStatus = unicode;
                if (unicode == 0) entry.UnicodeVerb = Marshal.PtrToStringUni(text, capacity).Split('\0')[0];
                Marshal.WriteInt16(text, 0);
                int ansi = context.GetCommandString(offset, 0, IntPtr.Zero, text, capacity); // GCS_VERBA
                entry.AnsiStatus = ansi;
                if (ansi == 0) entry.AnsiVerb = Marshal.PtrToStringAnsi(text, capacity).Split('\0')[0];
            }
            entries.Add(entry);
            // Snapshot existing submenu entries without initializing dynamic handlers.
            if (depth < maxDepth && submenu != IntPtr.Zero)
                InspectMenu(context, submenu, first, last, text, depth + 1, entries);
        }
    }

    public static MenuEntry[] Describe(string[] paths) {
        var entries = new List<MenuEntry>();
        FindCore(paths, null, false, entries);
        return entries.ToArray();
    }

    // Build the actual classic Shell menu without showing a menu or using Explorer UI.
    // All test arguments are files in one disposable directory.
    public static string Find(string[] paths, string canonical, bool invoke) {
        return FindCore(paths, canonical, invoke, null);
    }

    static string FindCore(string[] paths, string canonical, bool invoke, List<MenuEntry> entries) {
        if (paths.Length == 0) throw new ArgumentException("Missing Shell item");
        var ids = new IntPtr[paths.Length];
        var children = new IntPtr[paths.Length];
        IShellFolder folder = null;
        IContextMenu context = null;
        IntPtr menu = IntPtr.Zero;
        IntPtr text = IntPtr.Zero;
        try {
            for (int i = 0; i < paths.Length; ++i) {
                uint attributes;
                Marshal.ThrowExceptionForHR(SHParseDisplayName(paths[i], IntPtr.Zero, out ids[i], 0, out attributes));
                var shellFolder = typeof(IShellFolder).GUID;
                IShellFolder candidate;
                Marshal.ThrowExceptionForHR(SHBindToParent(ids[i], ref shellFolder, out candidate, out children[i]));
                if (i == 0) folder = candidate;
                else Marshal.ReleaseComObject(candidate);
            }
            var contextId = typeof(IContextMenu).GUID;
            Marshal.ThrowExceptionForHR(folder.GetUIObjectOf(IntPtr.Zero, (uint)paths.Length, children, ref contextId, IntPtr.Zero, out context));
            menu = CreatePopupMenu();
            if (menu == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
            const uint first = 1, last = 0x6fff;
            Marshal.ThrowExceptionForHR(context.QueryContextMenu(menu, 0, first, last, 0));
            int count = GetMenuItemCount(menu);
            if (count < 0) throw new System.ComponentModel.Win32Exception();
            text = Marshal.AllocHGlobal(1024);
            if (entries != null) {
                InspectMenu(context, menu, first, last, text, 0, entries);
                return null;
            }
            for (int i = 0; i < count; ++i) {
                uint id = GetMenuItemID(menu, i);
                if (id < first || id > last) continue;
                uint offset = id - first;
                Marshal.WriteInt16(text, 0);
                const uint canonicalUnicode = 4;
                if (context.GetCommandString((UIntPtr)offset, canonicalUnicode, IntPtr.Zero, text, 512) != 0 ||
                    !canonical.Equals(Marshal.PtrToStringUni(text), StringComparison.OrdinalIgnoreCase)) continue;
                var caption = new StringBuilder(512);
                if (GetMenuString(menu, (uint)i, caption, caption.Capacity, 0x0400) <= 0)
                    throw new InvalidOperationException("Expected visible Shell command caption");
                if (invoke) {
                    var info = new InvokeCommandInfo {
                        Size = Marshal.SizeOf(typeof(InvokeCommandInfo)),
                        Flags = 0x100, // CMIC_MASK_NOASYNC
                        Verb = new IntPtr(offset),
                        Show = 1
                    };
                    Marshal.ThrowExceptionForHR(context.InvokeCommand(ref info));
                }
                return caption.ToString();
            }
            return null;
        } finally {
            if (menu != IntPtr.Zero) DestroyMenu(menu);
            if (text != IntPtr.Zero) Marshal.FreeHGlobal(text);
            if (context != null) Marshal.ReleaseComObject(context);
            if (folder != null) Marshal.ReleaseComObject(folder);
            foreach (IntPtr id in ids) if (id != IntPtr.Zero) Marshal.FreeCoTaskMem(id);
        }
    }
}
