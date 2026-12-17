// Sampling is opt-in and bound to an active foreground game. There is no
// text translation, global input hook, cursor path or arbitrary key capture.
struct GameControls {
    bool enabled=false,privateMode=false,previousActive=false;
    long long nextPadCheck=0;
    using Buttons=std::vector<std::string>;
    Buttons previous;
    static bool down(int key){return (GetAsyncKeyState(key)&0x8000)!=0;}
    void toggle(){
        privateMode=!privateMode;
        toast(privateMode?L"操作记录暂停":L"操作记录开启");
    }
    static bool inTextField(){
        GUITHREADINFO gui{sizeof(GUITHREADINFO)};
        if(!GetGUIThreadInfo(target.thread,&gui)||gui.hwndCaret)return true;
        if(gui.hwndFocus&&GetAncestor(gui.hwndFocus,GA_ROOT)!=target.hwnd)return true;
        wchar_t name[128]={};
        if(gui.hwndFocus&&GetClassNameW(gui.hwndFocus,name,128)){
            if(_wcsicmp(name,L"Edit")==0||_wcsnicmp(name,L"RichEdit",8)==0)return true;
        }
        return false;
    }
    void pad(Buttons& held,long long at){
        if(at<nextPadCheck)return;
        XINPUT_STATE state{};
        if(XInputGetState(0,&state)!=ERROR_SUCCESS){nextPadCheck=at+2000;return;}
        const auto& p=state.Gamepad;
        static constexpr std::pair<int,const char*> buttons[]={
            {XINPUT_GAMEPAD_A,"手柄 A"},{XINPUT_GAMEPAD_B,"手柄 B"},{XINPUT_GAMEPAD_X,"手柄 X"},{XINPUT_GAMEPAD_Y,"手柄 Y"},
            {XINPUT_GAMEPAD_LEFT_SHOULDER,"LB"},{XINPUT_GAMEPAD_RIGHT_SHOULDER,"RB"},
            {XINPUT_GAMEPAD_LEFT_THUMB,"LS"},{XINPUT_GAMEPAD_RIGHT_THUMB,"RS"},
            {XINPUT_GAMEPAD_DPAD_UP,"十字↑"},{XINPUT_GAMEPAD_DPAD_DOWN,"十字↓"},
            {XINPUT_GAMEPAD_DPAD_LEFT,"十字←"},{XINPUT_GAMEPAD_DPAD_RIGHT,"十字→"},
            {XINPUT_GAMEPAD_START,"Start"},{XINPUT_GAMEPAD_BACK,"Back"}};
        for(auto [mask,name]:buttons)if(p.wButtons&mask)held.emplace_back(name);
        if(p.bLeftTrigger>XINPUT_GAMEPAD_TRIGGER_THRESHOLD)held.emplace_back("LT");
        if(p.bRightTrigger>XINPUT_GAMEPAD_TRIGGER_THRESHOLD)held.emplace_back("RT");
        if(std::abs(int(p.sThumbLX))>14000)held.emplace_back(p.sThumbLX>0?"左杆→":"左杆←");
        if(std::abs(int(p.sThumbLY))>14000)held.emplace_back(p.sThumbLY>0?"左杆↑":"左杆↓");
    }
    void sample(long long at,bool active){
        Buttons held;
        if(active&&isDemo){
            // Deterministic fixture for playback. Never inspect physical devices in calibration.
            if(at%3000<1600)held.emplace_back("W");
            if(at%3000>=400&&at%3000<950)held.emplace_back("Space");
            if(at%3000>=1800&&at%3000<2100)held.emplace_back("手柄 A");
        }else if(active&&available()){
            if(!privateMode&&(inTextField()||down(VK_RETURN)))privateMode=true;
            if(privateMode||down(VK_LWIN)||down(VK_RWIN)||down(VK_MENU)){
                active=false;
            }else{
                static constexpr std::pair<int,const char*> buttons[]={
                    {'W',"W"},{'A',"A"},{'S',"S"},{'D',"D"},{'E',"E"},{'Q',"Q"},{'R',"R"},{'F',"F"},
                    {VK_UP,"↑"},{VK_LEFT,"←"},{VK_DOWN,"↓"},{VK_RIGHT,"→"},
                    {VK_SPACE,"Space"},{VK_SHIFT,"Shift"},{VK_CONTROL,"Ctrl"},
                    {VK_LBUTTON,"鼠标左"},{VK_RBUTTON,"鼠标右"},{VK_MBUTTON,"鼠标中"},
                    {VK_XBUTTON1,"侧键 1"},{VK_XBUTTON2,"侧键 2"}};
                for(auto [key,name]:buttons)if(down(key))held.emplace_back(name);
                pad(held,at);
            }
            if(!available()||!active){held.clear();active=false;}
        }else active=false;
        if(active==previousActive&&previous==held&&(!privateMode||controlLine.starts_with(L"操作暂停")))return;
        A activeButtons;
        controlLine=privateMode?L"操作暂停 · Ctrl Alt F7 继续":active?L"操作  ":L"操作待命";
        for(auto& key:held){
            activeButtons.emplace_back(key);
            controlLine+=std::wstring(to_hstring(key))+L"  ";
        }
        if(active&&held.empty())controlLine+=L"—";
        emit("controls",{{"held",activeButtons},{"active",active},{"privacy",privateMode},{"simulated",isDemo}},at);
        previous=std::move(held);previousActive=active;
    }
};
