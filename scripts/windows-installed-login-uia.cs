using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

public static class StudioInstalledLoginUia
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetThreadDesktop(IntPtr desktop);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenDesktop(string name, uint flags, bool inherit, uint access);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr desktop);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

    private delegate bool EnumWindow(IntPtr window, IntPtr unused);

    [DllImport("user32.dll")]
    private static extern bool EnumDesktopWindows(IntPtr desktop, EnumWindow callback, IntPtr unused);

    private const string LoginId = "desktop-login-start-toggle";
    private static readonly Condition LoginSelector = new OrCondition(
        new PropertyCondition(AutomationElement.AutomationIdProperty, LoginId),
        new PropertyCondition(AutomationElement.NameProperty, "Open Studio when I sign in to Windows"),
        new PropertyCondition(AutomationElement.NameProperty, "登录 Windows 时打开 Studio")
    );
    private static readonly Condition SettingsSelector = new AndCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
        new OrCondition(
            new PropertyCondition(AutomationElement.NameProperty, "Settings"),
            new PropertyCondition(AutomationElement.NameProperty, "设置")
        )
    );

    private static AutomationElement FindControl(AutomationElement root, Condition selector, AutomationPattern pattern)
    {
        AutomationElement result = null;
        foreach (AutomationElement item in root.FindAll(TreeScope.Descendants, selector))
        {
            if (!item.Current.IsEnabled || !item.TryGetCurrentPattern(pattern, out _)) continue;
            if (result != null) throw new InvalidOperationException("More than one matching Settings control");
            result = item;
        }
        return result;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    private static void RequireWindowOwner(IntPtr window, uint owner)
    {
        if (GetWindowThreadProcessId(window, out var actualOwner) == 0 || owner != actualOwner)
            throw new InvalidOperationException("The installed login window no longer belongs to the owned process");
    }

    private static AutomationElement StudioWindow(IntPtr window, uint owner)
    {
        RequireWindowOwner(window, owner);
        var root = AutomationElement.FromHandle(window);
        if (root == null || root.Current.ProcessId != owner || root.Current.NativeWindowHandle != window.ToInt64())
            throw new InvalidOperationException("UI Automation returned a different native window");
        return root;
    }

    public static string Run(string desktopName, IntPtr window, uint owner, string action)
    {
        if (window == IntPtr.Zero || owner == 0)
            throw new ArgumentException("An owned window and process are required");
        if (action != "enable" && action != "disable" && action != "close")
            throw new ArgumentException("Unknown private window acceptance action", nameof(action));
        var desktop = OpenDesktop(desktopName, 0, false, 0x1ff);
        if (desktop == IntPtr.Zero)
            throw new InvalidOperationException("Could not open the named private desktop: " + Marshal.GetLastWin32Error());
        bool completed = false;
        try
        {
            var found = false;
            EnumDesktopWindows(desktop, (candidate, _) =>
            {
                found = candidate == window;
                return !found;
            }, IntPtr.Zero);
            if (!found) throw new InvalidOperationException("The native window is not on the named private desktop");
            var result = RunOnDesktop(desktop, window, owner, action);
            completed = true;
            return result;
        }
        finally
        {
            if (!CloseDesktop(desktop) && completed)
                throw new InvalidOperationException("Could not release the private desktop handle: " + Marshal.GetLastWin32Error());
        }
    }

    private static string RunOnDesktop(IntPtr desktop, IntPtr window, uint owner, string action)
    {
        string result = null;
        Exception error = null;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var worker = new Thread(() =>
        {
            try
            {
                if (!SetThreadDesktop(desktop)) throw new InvalidOperationException("Cannot attach to the private desktop: " + Marshal.GetLastWin32Error());
                if (action == "close")
                {
                    RequireWindowOwner(window, owner);
                    if (!PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero))
                        throw new InvalidOperationException("Could not send the private window its normal close request");
                    result = "close-request";
                    return;
                }
                bool enable = action == "enable";
                bool settingsOpened = false;
                bool toggleInvoked = false;
                var before = enable ? ToggleState.Off : ToggleState.On;
                var after = enable ? ToggleState.On : ToggleState.Off;
                while (clock.ElapsedMilliseconds < 26000)
                {
                    try
                    {
                        var root = StudioWindow(window, owner);
                        var login = FindControl(root, LoginSelector, TogglePattern.Pattern);
                        if (login == null)
                        {
                            if (!settingsOpened && !toggleInvoked)
                            {
                                var settings = FindControl(root, SettingsSelector, InvokePattern.Pattern);
                                if (settings != null)
                                {
                                    if (settings.Current.IsOffscreen)
                                        throw new InvalidOperationException("The normal Settings navigation is offscreen");
                                    if (clock.ElapsedMilliseconds >= 26000) break;
                                    var openSettings = (InvokePattern)settings.GetCurrentPattern(InvokePattern.Pattern);
                                    settingsOpened = true;
                                    openSettings.Invoke();
                                }
                            }
                        }
                        else
                        {
                            var toggle = (TogglePattern)login.GetCurrentPattern(TogglePattern.Pattern);
                            if (!toggleInvoked)
                            {
                                if (toggle.Current.ToggleState != before)
                                    throw new InvalidOperationException("The installed Settings switch did not show the expected initial state");
                                if (login.Current.IsOffscreen)
                                {
                                    if (login.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var scroll))
                                        ((ScrollItemPattern)scroll).ScrollIntoView();
                                    if (login.Current.IsOffscreen)
                                        throw new InvalidOperationException("The installed login switch remained offscreen");
                                }
                                if (clock.ElapsedMilliseconds >= 26000) break;
                                toggleInvoked = true;
                                toggle.Toggle();
                            }
                            else if (toggle.Current.ToggleState == after)
                            {
                                result = settingsOpened ? "settings-navigation/toggle" : "toggle";
                                return;
                            }
                        }
                    }
                    catch (ElementNotAvailableException)
                    {
                        // WebView can replace Settings or the initial shell while loading.
                    }
                    Thread.Sleep(150);
                }
                throw new TimeoutException(toggleInvoked ? "The login switch did not reach its final state" :
                    settingsOpened ? "The login switch did not become available after opening Settings" :
                    "The private native window did not expose the normal Settings navigation or login switch");
            }
            catch (Exception failure) { error = failure; }
        });
        worker.IsBackground = true;
        worker.SetApartmentState(ApartmentState.MTA);
        worker.Start();
        if (!worker.Join(30000)) throw new TimeoutException("The private desktop UI Automation provider stopped responding");
        if (error != null) throw error;
        return result;
    }
}
