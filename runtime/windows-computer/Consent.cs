using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace Dimension.Computer {
internal sealed class Target {
    const string GrantProperty="DimensionAgent.WindowsComputer.WindowGrant.v1";
    readonly IntPtr stamp=new IntPtr(BitConverter.ToInt64(Guid.NewGuid().ToByteArray(),0) | 1L);
    internal readonly IntPtr Hwnd; internal readonly string App,Title; internal readonly int Pid; internal readonly long Start;
    internal Target(IntPtr h,string app,string title,int pid,long start){Hwnd=h;App=app;Title=title;Pid=pid;Start=start;}
    public override string ToString(){return App+"    "+Title;}
    // The property belongs to this window instance and disappears when its HWND is destroyed.
    internal bool Bind(){return Native.SetProp(Hwnd,GrantProperty,stamp);}
    internal bool Bound(){return Native.GetProp(Hwnd,GrantProperty)==stamp;}
    internal void Unbind(){if(Bound())Native.RemoveProp(Hwnd,GrantProperty);}
    internal bool Valid(){
        string app;int pid;long start;
        return Native.Allowed(Hwnd,out app,out pid,out start)&&pid==Pid&&start==Start&&app==App;
    }
    internal static List<Target> OpenWindows(){
        var items=new List<Target>();
        Native.EnumWindows(delegate(IntPtr hwnd,IntPtr unused){
            string title=Native.WindowTitle(hwnd),app;int pid;long started;
            if(title.Length>0 && Native.Allowed(hwnd,out app,out pid,out started))
                items.Add(new Target(hwnd,app,title,pid,started));
            return true;
        },IntPtr.Zero);
        return items;
    }
    internal static List<Target> Matching(List<Target> windows,string hint){
        var comparison=StringComparison.OrdinalIgnoreCase;
        var exact=windows.FindAll(t=>t.Title.Equals(hint,comparison) || t.ToString().Equals(hint,comparison));
        if(exact.Count!=0)return exact;
        var byApp=windows.FindAll(t=>t.App.Equals(hint,comparison) || (t.App+".exe").Equals(hint,comparison));
        return byApp.Count!=0?byApp:windows.FindAll(t=>t.Title.IndexOf(hint,comparison)>=0);
    }
}
internal sealed class Consent : Form {
    internal readonly ManualResetEventSlim Decision=new ManualResetEventSlim();
    internal volatile Target Granted;
    internal volatile bool Revoked;
    internal volatile bool StoppedByUser;
    readonly ListBox windows=new ListBox();
    readonly Label info=new Label();
    readonly Button grant=new Button(),stop=new Button(),refresh=new Button();
    readonly Stopwatch elapsed=Stopwatch.StartNew();
    readonly string requested;
    readonly Target automatic;
    bool ending;
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
    internal Consent(string task,string hint,Target automaticTarget,Action<bool> reportClosed) {
        requested=hint;automatic=automaticTarget;
        Name="DimensionComputerConsent"; Text="DimensionAgent · 窗口授权";TopMost=true;
        StartPosition=FormStartPosition.CenterScreen;FormBorderStyle=FormBorderStyle.FixedDialog;
        MaximizeBox=false;MinimizeBox=false;AutoScaleMode=AutoScaleMode.Dpi;ClientSize=new Size(515,311);
        Font=new Font("Microsoft YaHei UI",9F);
        info.SetBounds(12,10,490,52);info.Text="Work 任务 "+task+" 请求查看并操作一个窗口。请选择允许的目标。授权最长 10 分钟，可随时停止。"+
            (String.IsNullOrWhiteSpace(hint)?"":"\r\n任务指定："+hint);
        windows.Name="TargetWindows";windows.AccessibleName="允许操作的窗口";windows.SetBounds(12,68,490,176);
        refresh.Text="刷新窗口";refresh.SetBounds(12,258,92,34);refresh.Click+=(s,e)=>ListTargets();
        grant.Name="Grant";grant.Text="允许这个窗口";grant.SetBounds(224,258,140,34);grant.Enabled=false;grant.Click+=(s,e)=>Approve();
        stop.Name="Stop";stop.Text="取消";stop.SetBounds(374,258,128,34);stop.Click+=(s,e)=>Close();CancelButton=stop;
        windows.SelectedIndexChanged+=(s,e)=>grant.Enabled=windows.SelectedItem is Target;
        Controls.AddRange(new Control[]{info,windows,refresh,grant,stop});
        if(automatic!=null){
            // Prepare the stop indicator before the form ever becomes visible.
            StartPosition=FormStartPosition.Manual;ShowInTaskbar=false;ShowIndicator(automatic);
        }
        Shown+=(s,e)=>{
            Native.ShowWindow(Handle,automatic==null?5:8);
            timer.Start();
            if(automatic==null)ListTargets();
            else if(!BeginControl(automatic))EndSession();
        };
        timer.Interval=250;
        timer.Tick+=(s,e)=>{
            var t=Granted;
            if(elapsed.Elapsed>(t==null?TimeSpan.FromSeconds(60):TimeSpan.FromMinutes(10)) ||
                (t!=null && (!t.Bound()||!Native.OnInputDesktop())))EndSession();
        };
        FormClosing+=(s,e)=>{
            StoppedByUser=Granted!=null && !ending;
            Revoked=true;
            if(Granted!=null){Granted.Unbind();reportClosed(StoppedByUser);}
            Decision.Set();
        };
        FormClosed+=(s,e)=>{timer.Stop();Native.UnregisterHotKey(Handle,71);};
    }
    protected override bool ShowWithoutActivation{get{return automatic!=null;}}
    internal void EndSession(){ending=true;Close();}
    void ListTargets(){
        var items=Target.OpenWindows();
        windows.Items.Clear();
        foreach(var item in items)windows.Items.Add(item);
        if(requested.Length>0){
            int matches=0,idx=-1;
            for(int i=0;i<items.Count;i++)if(items[i].ToString().IndexOf(requested,StringComparison.OrdinalIgnoreCase)>=0){idx=i;matches++;}
            if(matches==1)windows.SelectedIndex=idx;
        }
    }
    void Approve(){
        var target=windows.SelectedItem as Target;
        if(target==null || !BeginControl(target))ListTargets();
    }
    void ShowIndicator(Target target){
        windows.Visible=grant.Visible=refresh.Visible=false;
        Text="DimensionAgent · 桌面控制中";
        ClientSize=new Size(386,74);
        info.SetBounds(10,5,252,62);stop.SetBounds(267,14,110,42);stop.Text="停止控制";
        var area=Screen.FromHandle(target.Hwnd).WorkingArea;
        Location=new System.Drawing.Point(Math.Max(area.Left,area.Right-Width-10),area.Top+10);
    }
    bool BeginControl(Target target){
        if(!target.Valid() || !Native.OnInputDesktop() || !target.Bind())return false;
        if(automatic==null)ShowIndicator(target);
        bool shortcut=Native.RegisterHotKey(Handle,71,0x4003,0x7B);
        info.Text=(automatic==null?"已授权 ":"完全访问 ")+target.App+" · "+target.Title+"\r\n"+(shortcut?"Ctrl+Alt+F12 或按钮可停止":"按右侧按钮可停止");
        Native.SetForegroundWindow(target.Hwnd);
        elapsed.Restart();Granted=target;Decision.Set();return true;
    }
    protected override void WndProc(ref Message m){if(m.Msg==0x312 && (int)m.WParam==71){Close();return;}base.WndProc(ref m);}
}
}
