using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;
using Map = System.Collections.Generic.Dictionary<string,object>;

namespace Dimension.Computer {
internal sealed class Worker {
    readonly bool fullAccess;
    Worker(bool fullAccess){this.fullAccess=fullAccess;}
    readonly object output=new object();
    readonly string session=Guid.NewGuid().ToString("N");
    Consent consent; Target target;
    string frame="";
    Rectangle geometry;
    int width,height;
    readonly List<AutomationElement> elements=new List<AutomationElement>();
    static readonly Dictionary<string,ushort> KeysByName=new Dictionary<string,ushort>(StringComparer.OrdinalIgnoreCase){
        {"enter",13},{"tab",9},{"escape",27},{"backspace",8},{"delete",46},{"left",37},{"up",38},{"right",39},{"down",40},
        {"home",36},{"end",35},{"pageup",33},{"pagedown",34},{"space",32}};
    static string Text(Map m,string key,int limit,bool optional=false){
        object value;if(!m.TryGetValue(key,out value)&&optional)return "";
        var text=value as string;if(text==null||text.Length>limit||(!optional&&text.Length==0))throw new Refusal("invalid_"+key);return text;
    }
    static int Number(Map m,string key,int lo,int hi){
        object value;if(!m.TryGetValue(key,out value)||!(value is int)||(int)value<lo||(int)value>hi)throw new Refusal("invalid_"+key);
        return (int)value;
    }
    void Emit(object value){lock(output){var codec=new JavaScriptSerializer{MaxJsonLength=8*1024*1024};Console.WriteLine(codec.Serialize(value));Console.Out.Flush();}}
    Map Open(Map m){
        if(consent!=null)throw new Refusal("request_already_used");
        string task=Text(m,"task",96),hint=Text(m,"app",384,true).Trim();
        Target automatic=null;
        if(fullAccess){
            if(hint.Length==0)throw new Refusal("window_target_required");
            if(!Native.OnInputDesktop())throw new Refusal("input_desktop_unavailable");
            var matches=Target.Matching(Target.OpenWindows(),hint);
            if(matches.Count==0)throw new Refusal("window_not_found");
            if(matches.Count>1)return new Map{{"ok",false},{"error","window_target_ambiguous"},{"noSideEffects",true},
                {"matches",matches.Take(8).Select(t=>new {application=t.App,window=t.Title}).ToArray()}};
            automatic=matches[0];
        }
        using(var ready=new ManualResetEventSlim()){
            var thread=new Thread(delegate(){
                try {
                    consent=new Consent(task,hint,automatic,stopped=>Emit(new {eventName="closed",reason=stopped?"user_stop":"session_ended"}));ready.Set();
                    Application.Run(consent);
                    if(consent.Granted!=null){
                        // stdin may be idle indefinitely. Closing the UI must release the desktop immediately.
                        Environment.Exit(0);
                    }
                } catch {ready.Set();if(consent!=null){consent.Revoked=true;consent.Decision.Set();}}
            });thread.IsBackground=true;thread.SetApartmentState(ApartmentState.STA);thread.Start();
            if(!ready.Wait(5000)||consent==null||!consent.Decision.Wait(65000)||consent.Revoked||consent.Granted==null)
                throw new Refusal(fullAccess?"window_target_unavailable":"permission_denied_or_expired");
        }
        target=consent.Granted;
        return new Map{{"ok",true},{"session",session},{"application",target.App},{"window",target.Title},
            {"authorization",fullAccess?"work_full_access":"window_picker"}};
    }
    void CheckTarget(bool foreground){
        if(consent!=null && consent.StoppedByUser)throw new Refusal("desktop_stopped_by_user");
        if(target==null || consent.Revoked || !target.Bound() || !target.Valid() || !Native.OnInputDesktop())throw new Refusal("permission_ended");
        if(foreground && Native.GetAncestor(Native.GetForegroundWindow(),2)!=target.Hwnd)throw new Refusal("user_must_refocus_target");
    }
    static bool Password(AutomationElement element){return element!=null && element.Current.IsPassword;}
    List<object> InspectControls(){
        elements.Clear();var controls=new List<object>();var clock=Stopwatch.StartNew();
        var root=AutomationElement.FromHandle(target.Hwnd);
        var walker=TreeWalker.ControlViewWalker;
        var stack=new Stack<AutomationElement>();stack.Push(root);
        while(stack.Count>0 && elements.Count<80 && clock.ElapsedMilliseconds<1150){
            var node=stack.Pop();
            try {
                var info=node.Current;
                if(info.IsPassword || info.IsOffscreen)continue;
                if(info.ProcessId==target.Pid){
                    elements.Add(node);
                    string name=info.Name??"", label=info.LocalizedControlType??"";
                    controls.Add(new {element=elements.Count,name=name.Substring(0,Math.Min(128,name.Length)),role=label,enabled=info.IsEnabled});
                }
                var siblings=new List<AutomationElement>();
                for(var c=walker.GetFirstChild(node);c!=null && siblings.Count<80 && clock.ElapsedMilliseconds<1150;c=walker.GetNextSibling(c))siblings.Add(c);
                for(int i=siblings.Count-1;i>=0;i--)stack.Push(siblings[i]);
            } catch(ElementNotAvailableException){} catch(InvalidOperationException){}
        }
        return controls;
    }
    Map Observe(){
        frame="";CheckTarget(false);geometry=Native.Client(target.Hwnd);
        string method;var png=Capture.Read(target.Hwnd,geometry,out width,out height,out method);
        List<object> controls;
        try{controls=InspectControls();}catch(Exception){elements.Clear();controls=new List<object>();}
        CheckTarget(false);
        if(geometry!=Native.Client(target.Hwnd))throw new Refusal("window_changed");
        frame=Guid.NewGuid().ToString("N");
        return new Map{{"ok",true},{"session",session},{"frame",frame},{"width",width},{"height",height},
            {"application",target.App},{"window",Native.WindowTitle(target.Hwnd)},{"capture",method},
            {"foreground",Native.GetAncestor(Native.GetForegroundWindow(),2)==target.Hwnd},
            {"controls",controls},{"png",Convert.ToBase64String(png)}};
    }
    Native.Point At(int x,int y){
        var pt=new Native.Point(geometry.X+(int)((x+.5)*geometry.Width/width),geometry.Y+(int)((y+.5)*geometry.Height/height));
        if(!geometry.Contains(pt.X,pt.Y) || Native.GetAncestor(Native.WindowFromPoint(pt),2)!=target.Hwnd)throw new Refusal("point_covered_or_outside_target");
        return pt;
    }
    Native.Point FromArgs(Map args,string x,string y){return At(Number(args,x,0,width-1),Number(args,y,0,height-1));}
    AutomationElement Element(Map args){
        if(elements.Count==0)throw new Refusal("no_control_in_frame");
        var el=elements[Number(args,"element",1,elements.Count)-1];
        var info=el.Current;
        if(info.ProcessId!=target.Pid || info.IsPassword || !info.IsEnabled || info.IsOffscreen)throw new Refusal("control_unavailable");
        RequireSameWindow(el);
        return el;
    }
    void RequireSameWindow(AutomationElement el){
        // Focus and controls must belong to the selected window, even for multi-window apps.
        for(var parent=el;parent!=null;parent=TreeWalker.RawViewWalker.GetParent(parent)){
            int h=parent.Current.NativeWindowHandle;
            if(h!=0){
                if(Native.GetAncestor(new IntPtr(h),2)!=target.Hwnd)throw new Refusal("control_outside_target");
                return;
            }
        }
        throw new Refusal("control_outside_target");
    }
    void CheckKeyboardTarget(){
        var focused=AutomationElement.FocusedElement;
        if(focused==null || focused.Current.ProcessId!=target.Pid || Password(focused))throw new Refusal("keyboard_focus_unavailable");
        RequireSameWindow(focused);
        foreach(int vk in new[]{16,17,18,91,92})if((Native.GetAsyncKeyState(vk)&0x8000)!=0)throw new Refusal("release_physical_modifiers");
    }
    void Act(string action,Map m){
        var events=new List<Native.Input>();
        if(action=="invoke"){
            object pattern;var el=Element(m);
            if(!el.TryGetCurrentPattern(InvokePattern.Pattern,out pattern))throw new Refusal("control_does_not_support_invoke");
            CheckTarget(true);((InvokePattern)pattern).Invoke();return;
        }
        if(action=="type_text"){
            CheckKeyboardTarget();string value=Text(m,"text",2048);
            if(value.Any(Char.IsControl))throw new Refusal("use_press_key_for_control_characters");
            foreach(char ch in value){events.Add(Native.Keyboard(0,ch,4));events.Add(Native.Keyboard(0,ch,6));}
        }else if(action=="press_key"){
            CheckKeyboardTarget();string key=Text(m,"key",24).ToLowerInvariant();ushort vk,modifier=0;
            if(key=="shift+tab"){modifier=16;vk=9;}
            else if(new[]{"ctrl+a","ctrl+c","ctrl+f","ctrl+z","ctrl+y"}.Contains(key)){modifier=17;vk=(ushort)Char.ToUpperInvariant(key[5]);}
            else if(!KeysByName.TryGetValue(key,out vk))throw new Refusal("unsupported_key");
            if(modifier!=0)events.Add(Native.Keyboard(modifier,0,0));
            events.Add(Native.Keyboard(vk,0,0));events.Add(Native.Keyboard(vk,0,2));if(modifier!=0)events.Add(Native.Keyboard(modifier,0,2));
        }else if(action=="click"||action=="scroll"||action=="drag"){
            foreach(int vk in new[]{1,2,4,16,17,18,91,92})if((Native.GetAsyncKeyState(vk)&0x8000)!=0)throw new Refusal("release_physical_buttons");
            Native.Point start=FromArgs(m,"x","y");events.Add(Native.Move(start));
            if(action=="scroll"){int steps=Number(m,"steps",-10,10);if(steps==0)throw new Refusal("invalid_steps");events.Add(Native.Pointer(0x800,0,0,steps*120));}
            else if(action=="drag"){
                int x=Number(m,"x",0,width-1),y=Number(m,"y",0,height-1),endX=Number(m,"toX",0,width-1),endY=Number(m,"toY",0,height-1);
                events.Add(Native.Pointer(2));
                for(int i=1;i<=16;i++)events.Add(Native.Move(At(x+(endX-x)*i/16,y+(endY-y)*i/16)));
                events.Add(Native.Pointer(4));
            }else{
                string button=Text(m,"button",8,true);
                if(button!=""&&button!="left"&&button!="right"&&button!="double")throw new Refusal("invalid_button");
                for(int i=0;i<(button=="double"?2:1);i++){events.Add(Native.Pointer(button=="right"?8u:2u));events.Add(Native.Pointer(button=="right"?16u:4u));}
            }
        }else throw new Refusal("unknown_action");
        CheckTarget(true);Native.Send(events);
    }
    Map Call(Map m) {
        string action=Text(m,"action",24);
        if(action=="open")return Open(m);
        if(target==null || Text(m,"session",48)!=session)throw new Refusal("unknown_session");
        if(action=="release")return new Map{{"ok",true},{"released",true}};
        if(action=="observe")return Observe();
        CheckTarget(true);
        if(frame==""||Text(m,"frame",48)!=frame||geometry!=Native.Client(target.Hwnd))throw new Refusal("observe_again");
        frame="";Act(action,m);
        return new Map{{"ok",true},{"session",session},{"applied",action},{"observeAgain",true}};
    }
    [MTAThread] static int Main(string[] args){
        Console.InputEncoding=new UTF8Encoding(false);Console.OutputEncoding=new UTF8Encoding(false);
        Native.SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        var worker=new Worker(args.Length==1 && args[0]=="--work-full-access");
        using(var gate=new Mutex(false,@"Local\DimensionAgent.WindowsComputer.Control.v1")){
            bool acquired=false;
            try {try{acquired=gate.WaitOne(0);}catch(AbandonedMutexException){acquired=true;}
                string line;
                while((line=Console.ReadLine())!=null){
                    Map msg=null,body;string action="";
                    try{
                        if(!acquired)throw new Refusal("desktop_busy");
                        msg=new JavaScriptSerializer().Deserialize<Map>(line);action=Text(msg,"action",24);
                        body=worker.Call(msg);
                    }catch(Refusal e){body=new Map{{"ok",false},{"error",e.Message},{"noSideEffects",e.Message!="input_not_confirmed"}};}
                    catch(Exception){body=new Map{{"ok",false},{"error","window_operation_unavailable"}};}
                    worker.Emit(new {reply=body});
                    if(!acquired||action=="release"||(action=="open"&&worker.target==null))break;
                }
            }finally{if(worker.target!=null)worker.target.Unbind();
                if(worker.consent!=null && !worker.consent.Revoked && worker.consent.IsHandleCreated)
                    try{worker.consent.BeginInvoke(new Action(worker.consent.EndSession));}catch(InvalidOperationException){}
                if(acquired)gate.ReleaseMutex();}
        }
        return 0;
    }
}
}
