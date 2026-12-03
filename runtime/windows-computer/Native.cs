using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;

namespace Dimension.Computer {
internal static class Native {
    internal delegate bool EnumProc(IntPtr hwnd, IntPtr data);
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X, Y; public Point(int x,int y) { X=x; Y=y; } }
    [StructLayout(LayoutKind.Sequential)] internal struct Rect { public int L,T,R,B; }
    [DllImport("user32")] internal static extern bool EnumWindows(EnumProc cb,IntPtr data);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,StringBuilder title,int size);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,StringBuilder name,int size);
    [DllImport("user32")] internal static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32")] internal static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32")] internal static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32",CharSet=CharSet.Unicode)] internal static extern bool SetProp(IntPtr hwnd,string key,IntPtr value);
    [DllImport("user32",CharSet=CharSet.Unicode)] internal static extern IntPtr GetProp(IntPtr hwnd,string key);
    [DllImport("user32",CharSet=CharSet.Unicode)] internal static extern IntPtr RemoveProp(IntPtr hwnd,string key);
    [DllImport("user32")] internal static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
    [DllImport("user32")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] internal static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32")] internal static extern bool ShowWindow(IntPtr hwnd,int show);
    [DllImport("user32")] internal static extern IntPtr GetAncestor(IntPtr hwnd,uint flag);
    [DllImport("user32")] internal static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32")] internal static extern bool GetClientRect(IntPtr hwnd,out Rect rect);
    [DllImport("user32")] internal static extern bool ClientToScreen(IntPtr hwnd,ref Point p);
    [DllImport("user32")] internal static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
    [DllImport("user32")] internal static extern bool GetWindowDisplayAffinity(IntPtr hwnd,out uint affinity);
    [DllImport("dwmapi")] internal static extern int DwmGetWindowAttribute(IntPtr hwnd,int attr,out Rect value,int size);
    [DllImport("dwmapi",EntryPoint="DwmGetWindowAttribute")] static extern int GetCloaked(IntPtr hwnd,int attr,out int value,int size);
    [DllImport("user32")] internal static extern bool PrintWindow(IntPtr hwnd,IntPtr dc,uint flags);
    [DllImport("user32")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] internal static extern bool RegisterHotKey(IntPtr hwnd,int id,uint mod,uint key);
    [DllImport("user32")] internal static extern bool UnregisterHotKey(IntPtr hwnd,int id);
    [DllImport("user32")] internal static extern short GetAsyncKeyState(int key);
    [DllImport("user32")] internal static extern int GetSystemMetrics(int index);
    [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32")] static extern bool CloseDesktop(IntPtr desk);
    [DllImport("user32")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("kernel32")] static extern uint GetCurrentThreadId();
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr obj,int index,StringBuilder value,int size,out int needed);
    [DllImport("advapi32",SetLastError=true)] static extern bool OpenProcessToken(IntPtr proc,uint access,out IntPtr token);
    [DllImport("advapi32",SetLastError=true)] static extern bool GetTokenInformation(IntPtr token,int kind,out int elevation,int size,out int used);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32",SetLastError=true)] static extern uint SendInput(uint count,Input[] inputs,int size);

    // INPUT's anonymous union has pointer alignment on x64.
    [StructLayout(LayoutKind.Sequential)] internal struct Mouse { public int X,Y; public uint Data,Flags,Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] internal struct Key { public ushort Vk,Scan; public uint Flags,Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Explicit)] internal struct Payload {
        [FieldOffset(0)] public Mouse Mouse;
        [FieldOffset(0)] public Key Key;
    }
    [StructLayout(LayoutKind.Sequential)] internal struct Input { public uint Type; public Payload Data; }
    internal static Input Keyboard(ushort key,ushort scan,uint flags) {
        return new Input {Type=1,Data=new Payload {Key=new Key {Vk=key,Scan=scan,Flags=flags}}};
    }
    internal static Input Pointer(uint flags,int x=0,int y=0,int wheel=0) {
        return new Input {Data=new Payload {Mouse=new Mouse {X=x,Y=y,Flags=flags,Data=unchecked((uint)wheel)}}};
    }
    internal static Input Move(Point pt) {
        int l=GetSystemMetrics(76),t=GetSystemMetrics(77),w=GetSystemMetrics(78),h=GetSystemMetrics(79);
        if(w<2 || h<2 || pt.X<l || pt.Y<t || pt.X>=l+w || pt.Y>=t+h) throw new Refusal("point_off_screen");
        return Pointer(0xC001,(int)Math.Round((pt.X-l)*65535.0/(w-1)),(int)Math.Round((pt.Y-t)*65535.0/(h-1)));
    }
    internal static void Send(List<Input> inputs) {
        if(inputs.Count==0 || SendInput((uint)inputs.Count,inputs.ToArray(),Marshal.SizeOf(typeof(Input)))!=inputs.Count)
            throw new Refusal("input_not_confirmed");
    }
    internal static string WindowTitle(IntPtr hwnd) {
        var s=new StringBuilder(300);GetWindowText(hwnd,s,s.Capacity);return s.ToString();
    }
    internal static Rectangle Client(IntPtr hwnd) {
        Rect r; var p=new Point();
        if(!GetClientRect(hwnd,out r)||!ClientToScreen(hwnd,ref p)||r.R<2||r.B<2||r.R>10000||r.B>10000||(long)r.R*r.B>32000000)
            throw new Refusal("window_geometry_unavailable");
        return new Rectangle(p.X,p.Y,r.R,r.B);
    }
    static string DesktopName(IntPtr desk) {
        var s=new StringBuilder(256);int bytes;
        return desk!=IntPtr.Zero && GetUserObjectInformation(desk,2,s,s.Capacity*2,out bytes)?s.ToString():"";
    }
    internal static bool OnInputDesktop() {
        var current=OpenInputDesktop(0,false,1);
        if(current==IntPtr.Zero)return false;
        try { string name=DesktopName(current);return name.Length>0 && name==DesktopName(GetThreadDesktop(GetCurrentThreadId())); }
        finally {CloseDesktop(current);}
    }
    static readonly HashSet<string> Excluded=new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "DimensionAgent-computer","DImensionagent","DImensionagent-native","Codex","ChatGPT","WindowsTerminal",
        "OpenConsole","conhost","cmd","powershell","pwsh","powershell_ise","mintty","wezterm-gui","alacritty",
        "consent","CredentialUIBroker","LogonUI","Taskmgr","mmc","regedit","runas","mstsc"
    };
    internal static bool Allowed(IntPtr hwnd,out string name,out int pid,out long start) {
        name="";pid=0;start=0;int cloaked;uint affinity;
        if(hwnd==IntPtr.Zero || !IsWindow(hwnd)||!IsWindowVisible(hwnd)||IsIconic(hwnd)||GetAncestor(hwnd,2)!=hwnd ||
           (GetCloaked(hwnd,14,out cloaked,4)==0 && cloaked!=0) ||
           (GetWindowDisplayAffinity(hwnd,out affinity) && affinity!=0))return false;
        var cl=new StringBuilder(128);GetClassName(hwnd,cl,cl.Capacity);
        if(cl.ToString()=="ConsoleWindowClass" || cl.ToString()=="Progman" || cl.ToString()=="WorkerW" || cl.ToString()=="Shell_TrayWnd")return false;
        GetWindowThreadProcessId(hwnd,out pid);
        try {using(var proc=Process.GetProcessById(pid)){
            name=proc.ProcessName;
            if(Excluded.Contains(name) || proc.SessionId!=Process.GetCurrentProcess().SessionId)return false;
            IntPtr token;if(!OpenProcessToken(proc.Handle,8,out token))return false;
            try {int elevated,used;if(!GetTokenInformation(token,20,out elevated,4,out used)||elevated!=0)return false;}
            finally {CloseHandle(token);}
            start=proc.StartTime.ToUniversalTime().Ticks;return true;
        }} catch {return false;}
    }
}
internal sealed class Refusal:Exception {internal Refusal(string reason):base(reason) {}}
}
