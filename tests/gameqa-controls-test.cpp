// Run the production transition code against in-memory device states only.
#include "dimension/json.hpp"
#include <windows.h>
#include <Xinput.h>
#include <iostream>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

namespace fixture {
using dimension::Json;
using A=Json::Array;
using O=Json::Object;
struct Target {DWORD thread=1;HWND hwnd=reinterpret_cast<HWND>(1);} target;
bool isDemo=false,foreground=true,connected=true,loseFocus=false,caret=false,guiKnown=true;
std::wstring controlLine,focusClass=L"Game";
std::set<int> pressed,queried;
XINPUT_STATE controller{};
std::vector<Json> messages;
int reads=0,padReads=0,checks=0;
void check(bool ok,const char* label){
    if(!ok)throw std::runtime_error(label);
    ++checks;
}
bool available(){return foreground;}
void toast(const wchar_t*){}
std::wstring to_hstring(const std::string& s){return {s.begin(),s.end()};}
void emit(const char*,O data,long long){messages.emplace_back(std::move(data));}
// Namespace-local fakes shadow Windows device functions at compile time.
int GetAsyncKeyState(int key){
    reads++;queried.insert(key);
    if(loseFocus)foreground=false;
    return pressed.count(key)?0x8000:0;
}
BOOL GetGUIThreadInfo(DWORD,GUITHREADINFO* g){
    g->hwndFocus=target.hwnd;g->hwndCaret=caret?target.hwnd:nullptr;return guiKnown;
}
HWND GetAncestor(HWND h,UINT){return h;}
int GetClassNameW(HWND,wchar_t* name,int size){
    wcscpy_s(name,size,focusClass.c_str());return static_cast<int>(focusClass.size());
}
DWORD XInputGetState(DWORD i,XINPUT_STATE* state){
    if(i!=0)throw std::runtime_error("unexpected controller");
    padReads++;*state=controller;return connected?ERROR_SUCCESS:ERROR_DEVICE_NOT_CONNECTED;
}
#define GetAsyncKeyState ::fixture::GetAsyncKeyState
#define GetGUIThreadInfo ::fixture::GetGUIThreadInfo
#define GetAncestor ::fixture::GetAncestor
#define GetClassNameW ::fixture::GetClassNameW
#define XInputGetState ::fixture::XInputGetState
#include "../src/gameqa_controls.inc"
#undef GetAsyncKeyState
#undef GetGUIThreadInfo
#undef GetAncestor
#undef GetClassNameW
#undef XInputGetState
void run(){
    GameControls c;
    c.enabled=true;
    const auto sample=[&](int t,bool active=true){c.sample(t,active);};
    const auto held=[&](){return messages.back().at("held").dump();};
    const auto on=[&](){return messages.back().at("active").as_bool();};
    pressed={'W','Z','1',VK_SPACE,VK_XBUTTON1,VK_LBUTTON};
    controller.Gamepad.wButtons=XINPUT_GAMEPAD_A|XINPUT_GAMEPAD_RIGHT_SHOULDER;
    controller.Gamepad.bLeftTrigger=170;controller.Gamepad.sThumbLX=-19000;
    sample(10,false);
    check(!reads&&!padReads&&messages.empty(),"inactive sampling");
    sample(30);
    check(on()&&held()==R"(["W","Space","鼠标左","侧键 1","手柄 A","RB","LT","左杆←"])","mixed device chord");
    check(!queried.count('Z')&&!queried.count('1'),"outside supported controls");
    sample(45);check(messages.size()==1,"unchanged sample");
    pressed={VK_RBUTTON,VK_XBUTTON2,VK_SHIFT};controller={};
    sample(65);check(held()==R"(["Shift","鼠标右","侧键 2"])","release and another chord");
    pressed={VK_RETURN,'W'};sample(80);
    check(!on()&&held()=="[]"&&messages.back().at("privacy").as_bool(),"Enter pauses");
    pressed={'W'};const int before=reads;sample(100);
    check(!on()&&reads==before,"no keyboard reads while paused");
    c.toggle();sample(130);check(on()&&held()==R"(["W"])","resume");
    for(const auto* name:{L"Edit",L"RICHEDIT50W"}){
        focusClass=name;sample(200);check(!on()&&c.privateMode,"edit control protection");
        focusClass=L"Game";c.toggle();sample(215);
    }
    caret=true;sample(230);check(!on()&&c.privateMode,"caret protection");
    caret=false;c.toggle();sample(250);
    guiKnown=false;sample(270);check(!on()&&c.privateMode,"unknown GUI state");
    guiKnown=true;c.toggle();sample(285);
    loseFocus=true;sample(300);check(!on()&&held()=="[]","discard after foreground change");
    const int off=reads;sample(315);check(off==reads,"no reads in background");
    foreground=true;loseFocus=false;
    pressed={VK_MENU,'W'};sample(330);check(!on(),"Alt suppressed");
    pressed={'D'};connected=false;sample(350);const int count=padReads;
    sample(400);check(on()&&padReads==count&&held()==R"(["D"])","disconnected controller cooldown");
    connected=true;controller.Gamepad.wButtons=XINPUT_GAMEPAD_B;sample(2450);
    check(held()==R"(["D","手柄 B"])","controller reconnect");
    const int real=reads+padReads;
    isDemo=true;sample(3500);
    check(held()==R"(["W","Space"])"&&reads+padReads==real&&messages.back().at("simulated").as_bool(),"calibration isolation");
    sample(3550,false);check(!on()&&held()=="[]","closing release");
    std::cout<<"PASS "<<checks<<" control checks with synthetic input only\n";
}
}
int main(){
    try{fixture::run();return 0;}
    catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
}

