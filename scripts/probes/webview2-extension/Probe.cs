// Windows-only, standalone synthetic fixture. Never linked into Studio.
using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

static class Probe
{
    const string Sample = "https://fixture.test/sample.html";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;

    static void Check(bool ok, string step)
    {
        if (!ok) throw new InvalidOperationException(step);
        Console.WriteLine("ok " + step);
    }

    static async Task Visit(CoreWebView2 view, string uri, string expected)
    {
        var completed = new TaskCompletionSource<bool>();
        EventHandler<CoreWebView2NavigationCompletedEventArgs> handler =
            (_, e) => completed.TrySetResult(e.IsSuccess);
        view.NavigationCompleted += handler;
        try
        {
            view.Navigate(uri);
            if (!await completed.Task || view.Source != uri)
                throw new InvalidOperationException("Navigation failed: " + view.Source);
        }
        finally { view.NavigationCompleted -= handler; }

        // The extension writes the marker asynchronously. Negative cases must
        // remain empty for the entire observation window.
        for (int i = 0; i < (expected == "" ? 12 : 60); i++)
        {
            await Task.Delay(50);
            var result = await view.ExecuteScriptAsync("document.body.dataset.result || ''");
            if (result == "\"\"") continue;
            Check(result == "\"" + expected + "\"", "page returned " + result);
            return;
        }
        Check(expected == "", "no marker");
    }

    static async Task Run(IntPtr handle, string phase)
    {
        var options = new CoreWebView2EnvironmentOptions { AreBrowserExtensionsEnabled = true };
        var directory = Path.Combine(Root, phase == "separate" ? "profile-b" : "profile-a");
        var env = await CoreWebView2Environment.CreateAsync(null, directory, options);
        Console.WriteLine(phase + " WebView2 " + env.BrowserVersionString);
        var exited = new TaskCompletionSource<CoreWebView2BrowserProcessExitKind>();
        Check(Path.GetFullPath(env.UserDataFolder) == directory, "temporary data directory");
        var controller = await env.CreateCoreWebView2ControllerAsync(handle);
        var pid = controller.CoreWebView2.BrowserProcessId;
        Check(pid != 0, "browser process identified");
        env.BrowserProcessExited += (_, e) =>
        {
            if (e.BrowserProcessId == pid) exited.TrySetResult(e.BrowserProcessExitKind);
        };
        Exception failure = null;
        try { await Verify(controller, phase); }
        catch (Exception error) { failure = error; }
        finally
        {
            Console.WriteLine("closing controller");
            controller.Close();
            Console.WriteLine("controller closed");
        }
        Check(await exited.Task == CoreWebView2BrowserProcessExitKind.Normal, "normal browser exit");
        GC.KeepAlive(env);
        if (failure != null) throw new InvalidOperationException("Verification failed", failure);
    }

    static async Task Verify(CoreWebView2Controller controller, string phase)
    {
        controller.IsVisible = false;
        var view = controller.CoreWebView2;
        view.Settings.IsWebMessageEnabled = false;
        view.Settings.AreHostObjectsAllowed = false;
        Check(!view.Settings.IsWebMessageEnabled && !view.Settings.AreHostObjectsAllowed, "bridges off");
        view.SetVirtualHostNameToFolderMapping("fixture.test", Path.Combine(Root, "site"),
            CoreWebView2HostResourceAccessKind.Deny);
        // A and B must not share the page's storage, independently of chrome.storage.
        await Visit(view, "https://fixture.test/other.html", "");
        var marker = await view.ExecuteScriptAsync("localStorage.getItem('profile')");
        if (phase == "install" || phase == "separate")
        {
            Check(marker == "null", "empty origin storage");
            var value = phase == "install" ? "A" : "B";
            await view.ExecuteScriptAsync("localStorage.setItem('profile', '" + value + "')");
            marker = await view.ExecuteScriptAsync("localStorage.getItem('profile')");
        }
        Check(marker == (phase == "separate" ? "\"B\"" : "\"A\""), "origin storage matches profile");
        var profile = view.Profile;
        var idPath = Path.Combine(Root, "fixture.id");
        var id = phase == "install" ? null : File.ReadAllText(idPath);
        var installed = await profile.GetBrowserExtensionsAsync();
        var extension = installed.SingleOrDefault(x => x.Id == id);
        if (phase == "install" || phase == "separate")
        {
            await Visit(view, Sample, "");
            extension = await profile.AddBrowserExtensionAsync(Path.Combine(Root, "fixture"));
            if (id != null) Check(extension.Id == id, "same fixture ID in separate profile");
            else File.WriteAllText(idPath, extension.Id);
            Check(!installed.Any(x => x.Id == extension.Id), "new fixture ID in this profile");
            Check((await profile.GetBrowserExtensionsAsync()).Any(x => x.Id == extension.Id), "listed");
        }
        if (phase == "removed")
        {
            Check(extension == null, "removal persisted");
            await Visit(view, Sample, "");
            return;
        }
        Check(extension != null && extension.IsEnabled, "fixture enabled");
        await Visit(view, Sample, phase == "restart" ? "saved" : "fresh");
        await Visit(view, "https://fixture.test/other.html", "");
        await Visit(view, "chrome-extension://" + extension.Id + "/popup.html",
            "saved|Studio fixture|true|storage");
        if (phase == "install") return;

        // Leave the popup before disabling its owner to avoid racing its unload.
        await Visit(view, Sample, "saved");
        await extension.EnableAsync(false);
        Check(!extension.IsEnabled, "disabled");
        await Visit(view, Sample, "");
        await extension.EnableAsync(true);
        Check(extension.IsEnabled, "enabled again");
        await Visit(view, Sample, "saved");
        await extension.RemoveAsync();
        Check(!(await profile.GetBrowserExtensionsAsync()).Any(x => x.Id == id), "removed");
        await Visit(view, Sample, "");
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 1 || !new[] { "install", "separate", "restart", "removed" }.Contains(args[0]))
            return 2;
        var status = 1;
        using (var window = new Form())
        using (var timer = new Timer { Interval = 30000 })
        {
            var handle = window.Handle;
            timer.Tick += (_, e) => { Console.Error.WriteLine("Probe timed out"); Application.ExitThread(); };
            timer.Start();
            window.BeginInvoke(new Action(async () =>
            {
                try { await Run(handle, args[0]); status = 0; }
                catch (Exception error) { Console.Error.WriteLine(error); }
                finally { Application.ExitThread(); }
            }));
            Application.Run();
        }
        Console.WriteLine("message loop returned and owner disposed");
        return status;
    }
}
