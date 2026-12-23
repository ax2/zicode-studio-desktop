// Exercise the actual installed Studio tray in a disposable Windows Actions runner.
// Gesture entry is the app's existing right-button notification (vendor/tray-icon).
// Only a verified, visible Studio popup item is ever clicked. Never drive Explorer.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class QuickTray {
  [StructLayout(LayoutKind.Sequential)] public struct Pt { public int x,y; }
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int left,top,right,bottom; }
  [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x,y; public uint data,flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Mouse mouse; }
  delegate bool Visit(IntPtr window,IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit,IntPtr param);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int size);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string name,string title);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,IntPtr w,IntPtr l,uint flags,uint wait,out IntPtr answer);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetMenuString(IntPtr menu,uint which,StringBuilder text,int count,uint flags);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
  [DllImport("user32.dll")] static extern IntPtr GetSubMenu(IntPtr menu,int index);
  [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr window,IntPtr menu,uint index,out Box rect);
  [DllImport("user32.dll")] static extern int MenuItemFromPoint(IntPtr window,IntPtr menu,Pt point);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Pt pos);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pt point);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint SendInput(uint count,Input[] input,int size);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out Box rect);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window,IntPtr dc,uint flags);

  readonly uint pid;
  readonly IntPtr receiver;
  readonly IntPtr zero = IntPtr.Zero;
  static bool Actions() => Environment.GetEnvironmentVariable("GITHUB_ACTIONS")=="true" &&
    Environment.GetEnvironmentVariable("GITHUB_EVENT_NAME")=="workflow_dispatch" &&
    Environment.GetEnvironmentVariable("GITHUB_REPOSITORY")=="ax2/zicode-studio-desktop" &&
    Environment.GetEnvironmentVariable("STUDIO_RUNNER_ENVIRONMENT")=="github-hosted";
  public QuickTray(uint studio) {
    if (!Actions()) throw new InvalidOperationException("Disposable Studio checks only");
    pid=studio;
    var windows = Find("tray_icon_app",false);
    if (windows.Count>1) throw new InvalidOperationException("Ambiguous Studio tray windows");
    receiver=windows.Count==1 ? windows[0] : zero;
  }
  bool Owned(IntPtr h) => h!=zero && GetWindowThreadProcessId(h,out var owner)!=0 && owner==pid;
  bool Match(IntPtr h,string kind,bool visible) {
    if(!Owned(h) || (visible && !IsWindowVisible(h)))return false;
    var name=new StringBuilder(128);
    return GetClassName(h,name,name.Capacity)>0 && name.ToString()==kind;
  }
  List<IntPtr> Find(string kind,bool visible) {
    var windows=new List<IntPtr>();
    EnumWindows((h,p)=>{if(Match(h,kind,visible))windows.Add(h);return true;},zero);
    return windows;
  }
  public bool ShellPresent => FindWindow("Shell_TrayWnd",null)!=zero;
  public bool HasReceiver => Match(receiver,"tray_icon_app",false);
  public bool HasPointer => GetCursorPos(out _);
  public bool Focused => Owned(GetForegroundWindow()) && GetForegroundWindow()!=receiver;
  static IntPtr Until(Func<IntPtr> read,int max) {
    var start=Stopwatch.StartNew();
    do {
      IntPtr result=read();
      if(result!=IntPtr.Zero)return result;
      Thread.Sleep(45);
    } while(start.ElapsedMilliseconds<max);
    return IntPtr.Zero;
  }
  IntPtr Menu(IntPtr popup) {
    // MN_GETHMENU is sent to the app-owned #32768 window only.
    if (!Match(popup,"#32768",true) || SendMessageTimeout(popup,0x01E1,zero,zero,2,700,out var menu)==zero) return zero;
    return GetMenuItemCount(menu)>0 ? menu : zero;
  }
  IntPtr Popup(IntPtr target) => Until(()=>{
    foreach (var window in Find("#32768",true)) {
      var id=Menu(window);
      if(id!=zero && (target==zero || id==target))return window;
    }
    return zero;
  },3500);
  static string Label(IntPtr menu,int i) {
    var text=new StringBuilder(512);
    GetMenuString(menu,(uint)i,text,text.Capacity,0x400);
    return text.ToString().Split('\t')[0];
  }
  public string[] Labels {get; private set;}
  public IntPtr VisiblePopup {get; private set;}
  IntPtr child;
  public string Open() {
    if(!HasReceiver)return "Studio notification window unavailable";
    if(!HasPointer)return "No interactive runner cursor";
    if(Find("#32768",true).Count>0)throw new InvalidOperationException("Unexpected active Studio menu");
    if(!PostMessage(receiver,6002,new IntPtr(1),new IntPtr(0x205)))return "Studio did not receive the right-button notification";
    var parent=Popup(zero);
    if(parent==zero)return "No visible Studio popup after tray notification";
    var menu=Menu(parent);
    int index=-1;
    for(int i=0;i<GetMenuItemCount(menu);i++) {
      var name=Label(menu,i);
      if(name=="快捷工具" || name=="Quick tools") {
        if(index!=-1) throw new InvalidOperationException("Ambiguous quick submenu");
        index=i;
      }
    }
    if(index<0)throw new InvalidOperationException("Studio menu did not contain the quick tools submenu");
    child=GetSubMenu(menu,index);
    int count=GetMenuItemCount(child);
    if(child==zero || count<=0 || count>16)throw new InvalidOperationException("Unexpected quick submenu length");
    Labels=new string[count];
    for(int i=0;i<count;i++)Labels[i]=Label(child,i);
    if(!Hover(parent,menu,index))return "Runner could not point at Studio quick submenu";
    VisiblePopup=Popup(child);
    if(VisiblePopup==zero)return "Studio quick submenu did not open on hover";
    Thread.Sleep(190);
    return "";
  }
  bool At(IntPtr window,IntPtr menu,int i,Pt point) => Menu(window)==menu &&
    WindowFromPoint(point)==window && MenuItemFromPoint(zero,menu,point)==i;
  bool Hover(IntPtr window,IntPtr menu,int index) {
    if(Menu(window)!=menu || !GetMenuItemRect(zero,menu,(uint)index,out var rect))return false;
    var p=new Pt{x=(rect.left+rect.right)/2,y=(rect.top+rect.bottom)/2};
    if(!At(window,menu,index,p) || !SetCursorPos(p.x,p.y))return false;
    Thread.Sleep(100);
    return GetCursorPos(out var actual) && At(window,menu,index,actual);
  }
  public Box Bounds() {
    if(child==zero || Menu(VisiblePopup)!=child || !GetWindowRect(VisiblePopup,out var rect))throw new InvalidOperationException("Lost Studio submenu");
    return rect;
  }
  public bool Capture(IntPtr dc) => child!=zero && Menu(VisiblePopup)==child && PrintWindow(VisiblePopup,dc,2);
  public string Click(int index,string expected) {
    if (!Actions() || !HasReceiver || child==zero || Menu(VisiblePopup)!=child || index<0 ||
        index>=Labels.Length-1 || Label(child,index)!=expected || !expected.StartsWith("Studio ",StringComparison.Ordinal))
      throw new InvalidOperationException("Unexpected Studio menu selection");
    if (!Hover(VisiblePopup,child,index))return "Runner could not point at Studio submenu item";
    var click = new []{new Input{ mouse = new Mouse{flags=2} },new Input{mouse=new Mouse{flags=4}}};
    if (Label(child,index)!=expected || !GetCursorPos(out var cursor) || !At(VisiblePopup,child,index,cursor) ||
        !HasReceiver)throw new InvalidOperationException("Lost the verified Studio submenu item");
    if (SendInput(2,click,Marshal.SizeOf<Input>())!=2)return "Runner mouse click unsupported";
    if (Until(()=>Find("#32768",true).Count==0 ? new IntPtr(1) : zero,2200)==zero)
      throw new InvalidOperationException("Studio menu did not close after click");
    Until(()=>Focused ? new IntPtr(1) : zero,1400);
    return "";
  }
  public void Cancel() {
    if(HasReceiver && Find("#32768",true).Count>0)PostMessage(receiver,0x001F,zero,zero);
  }
}
