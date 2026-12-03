// Interactive test window. Only this test executable can operate the synthetic
// selection dialog, and only after its selected item matches our random title.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;
using Map=System.Collections.Generic.Dictionary<string,object>;
class DesktopFixture : Form,IMessageFilter {
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32")] static extern bool ShowWindow(IntPtr h,int show);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32")] static extern void mouse_event(uint flags,int dx,int dy,int data,UIntPtr extra);
    [DllImport("user32")] static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
    [DllImport("user32")] static extern bool PostMessage(IntPtr hwnd,uint message,IntPtr w,IntPtr l);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int processId);
    readonly Button mark=new Button(); readonly TextBox edit=new TextBox(); readonly Panel pad=new Panel();
    readonly string helper,title; Form cover; int count,wheel,downwardScrolls; bool down,dragged;
    int[] shapes; bool pickedCircle;
    static readonly Color Marker=Color.FromArgb(35,108,174);
    DesktopFixture(string marker,string executable){
        title=Text=marker;helper=Path.GetFullPath(executable);BackColor=Marker;AutoScaleMode=AutoScaleMode.None;
        ClientSize=new Size(380,256);StartPosition=FormStartPosition.Manual;Location=new Point(40,64);
        mark.Text="Mark";mark.SetBounds(18,22,132,36);mark.Click+=(s,e)=>count++;
        edit.AccessibleName="Draft";edit.SetBounds(18,76,280,28);
        pad.Name="DragPad";pad.BackColor=Color.Gold;pad.SetBounds(20,130,280,80);pad.MouseDown+=(s,e)=>down=true;
        pad.MouseUp+=(s,e)=>{if(down)dragged=true;down=false;};
        pad.Paint+=(s,e)=>{
            if(shapes==null)return;
            for(int i=0;i<shapes.Length;i++){
                var r=new Rectangle(14+88*i,16,42,42);
                if(shapes[i]==0)e.Graphics.FillEllipse(Brushes.MediumVioletRed,r);
                if(shapes[i]==1)e.Graphics.FillRectangle(Brushes.DarkOrange,r);
                if(shapes[i]==2)e.Graphics.FillPolygon(Brushes.Turquoise,new[]{new Point(r.Left+21,r.Top),
                    new Point(r.Right,r.Top+21),new Point(r.Left+21,r.Bottom),new Point(r.Left,r.Top+21)});
            }
        };
        pad.MouseClick+=(s,e)=>{
            if(shapes==null)return;
            int dx=e.X-(14+88*Array.IndexOf(shapes,0)+21),dy=e.Y-37;
            pickedCircle=dx*dx+dy*dy<=21*21;
            edit.Text=pickedCircle?"选中了紫红色圆形":"未选中圆形";
        };
        Application.AddMessageFilter(this);
        Controls.AddRange(new Control[]{mark,edit,pad});Shown+=(s,e)=>{ShowWindow(Handle,5);new Thread(Commands){IsBackground=true}.Start();};
    }
    public bool PreFilterMessage(ref Message message){
        if(message.Msg==0x20a){
            var control=Control.FromHandle(message.HWnd);
            if(control!=null && control.FindForm()==this){
                var delta=(short)(message.WParam.ToInt64()>>16);wheel+=delta;
                var packed=message.LParam.ToInt64();
                var point=PointToClient(new Point((short)packed,(short)(packed>>16)));
                if(delta<0 && pad.Bounds.Contains(point))downwardScrolls++;
            }
        }
        return false;
    }
    object State(){var p=PointToClient(Cursor.Position);return new {ok=true,title,count,text=edit.Text,wheel,downwardScrolls,dragged,pickedCircle,
        width=ClientSize.Width,height=ClientSize.Height,cursorX=p.X,cursorY=p.Y,focused=ContainsFocus};}
    void FocusFixture(){
        if(cover!=null){cover.Close();cover=null;}
        Activate();SetForegroundWindow(Handle);
        if(GetForegroundWindow()==Handle)return;
        // A posted test approval is not a physical user gesture. Click only our own blank client area.
        TopMost=true;
        try {
            var point=PointToScreen(new Point(ClientSize.Width-48,ClientSize.Height-42));
            Cursor.Position=point;
            if(Cursor.Position!=point || WindowFromPoint(point)!=Handle)throw new Exception("Fixture focus point covered");
            mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);
        } finally {TopMost=false;}
    }
    bool Permission(string op){
        bool revoke=op=="revoke" || op=="hotkey" || op=="indicator";
        var condition=new PropertyCondition(AutomationElement.NameProperty,revoke?"DimensionAgent · 桌面控制中":"DimensionAgent · 窗口授权");
        var until=Stopwatch.StartNew();string stage="picker not visible";
        while(until.ElapsedMilliseconds<15000){
            try{
                foreach(AutomationElement win in AutomationElement.RootElement.FindAll(TreeScope.Children,condition)){
                    stage="picker found";
                    using(var proc=Process.GetProcessById(win.Current.ProcessId))
                        if(!String.Equals(proc.MainModule.FileName.Replace(@"\\?\",""),helper,StringComparison.OrdinalIgnoreCase))continue;
                    stage="helper matched";
                    if(revoke){
                        var labels=win.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text));
                        if(!labels.Cast<AutomationElement>().Any(x=>x.Current.Name.Contains(title)))continue;
                        if(op=="indicator")return true;
                        if(op=="hotkey"){
                            if(!labels.Cast<AutomationElement>().Any(x=>x.Current.Name.Contains("Ctrl+Alt+F12")))return false;
                            if(!(bool)Invoke(new Func<bool>(()=>GetForegroundWindow()==Handle)))throw new Exception("Fixture needs focus for hotkey");
                            foreach(byte key in new byte[]{17,18,123})keybd_event(key,0,0,UIntPtr.Zero);
                            foreach(byte key in new byte[]{123,18,17})keybd_event(key,0,2,UIntPtr.Zero);
                            return true;
                        }
                    }else{
                        var list=win.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.List));
                        if(list==null)continue;
                        stage="list found, size="+list.FindAll(TreeScope.Children,Condition.TrueCondition).Count;
                        var selected=((SelectionPattern)list.GetCurrentPattern(SelectionPattern.Pattern)).Current.GetSelection();
                        using(var self=Process.GetCurrentProcess()){
                            if(selected.Length!=1 || selected[0].Current.Name!=self.ProcessName+"    "+title)continue;
                        }
                    }
                    if(op=="picker")return true;
                    stage="target selected";
                    var control=win.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.NameProperty,
                        revoke?"停止控制":op=="deny"?"取消":"允许这个窗口"));
                    if(control==null||!control.Current.IsEnabled)continue;
                    // A synchronous UIA Invoke can lose its RPC reply when Cancel/Stop exits the helper.
                    var handle=new IntPtr(control.Current.NativeWindowHandle);int owner;
                    if(handle!=IntPtr.Zero && GetWindowThreadProcessId(handle,out owner)!=0 && owner==win.Current.ProcessId &&
                        PostMessage(handle,0xF5,IntPtr.Zero,IntPtr.Zero))return true;
                }
            }catch(ElementNotAvailableException){}catch(InvalidOperationException e){stage+=" "+e.GetType().Name;}
            Thread.Sleep(80);
        }
        throw new Exception("Matching synthetic consent control not found: "+stage);
    }
    void Commands(){
        Console.WriteLine("{\"ready\":true}");Console.Out.Flush();
        string line;var codec=new JavaScriptSerializer{MaxJsonLength=8*1024*1024};
        while((line=Console.ReadLine())!=null){
            string op="";object result;
            try {
                var req=codec.Deserialize<Map>(line);op=(string)req["op"];
                if(op=="approve"||op=="deny"||op=="revoke"||op=="picker"||op=="hotkey"||op=="indicator")result=new {ok=Permission(op)};
                else if(op=="pixels"){
                    using(var stream=new MemoryStream(Convert.FromBase64String((string)req["png"])))
                    using(var bmp=new Bitmap(stream)){
                        var color=bmp.GetPixel(bmp.Width-12,bmp.Height-12);
                        result=new {ok=Math.Abs(color.R-Marker.R)+Math.Abs(color.G-Marker.G)+Math.Abs(color.B-Marker.B)<25,
                            rgb=new[]{color.R,color.G,color.B},width=bmp.Width,height=bmp.Height};
                    }
                }else result=Invoke(new Func<object>(delegate {
                    if(op=="focus"){FocusFixture();}
                    else if(op=="cover"){cover=new Form{Text=title+" overlay",BackColor=Color.Magenta,StartPosition=FormStartPosition.Manual,
                        Bounds=Bounds,TopMost=true};cover.Show();cover.Activate();}
                    else if(op=="move")Left+=12;
                    else if(op=="reset")count=0;
                    else if(op=="challenge"){shapes=new[]{0,1,2}.OrderBy(i=>Guid.NewGuid()).ToArray();pad.BackColor=Color.White;pad.Invalidate();}
                    else if(op!="state"&&op!="quit")throw new Exception("unknown fixture operation");
                    return State();
                }));
            } catch(Exception ex){result=new {ok=false,error=ex.GetBaseException().Message};}
            Console.WriteLine(codec.Serialize(result));Console.Out.Flush();if(op=="quit")break;
        }
        BeginInvoke(new Action(Close));
    }
    [STAThread] static void Main(string[] args){
        Console.InputEncoding=new UTF8Encoding(false);Console.OutputEncoding=new UTF8Encoding(false);
        SetProcessDpiAwarenessContext(new IntPtr(-4));Application.EnableVisualStyles();
        Application.Run(new DesktopFixture(args[0],args[1]));
    }
}
