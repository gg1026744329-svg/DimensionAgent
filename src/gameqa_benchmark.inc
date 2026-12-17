// Independent DirectX workload. This process never opens another window,
// registers a hotkey or queries input. Only its own Present calls are timed.
constexpr auto benchClass=L"DimensionQABenchScene";
bool isBenchTarget(){
    wchar_t name[128]{},path[32768]{},own[32768]{};
    DWORD n=32768;
    return target.valid()&&GetClassNameW(target.hwnd,name,128)&&std::wstring_view(name)==benchClass&&
        GetModuleFileNameW(nullptr,own,32768)&&QueryFullProcessImageNameW(target.process.get(),0,path,&n)&&
        !_wcsicmp(own,path);
}
int benchScene(){
    WNDCLASSW c{};c.lpfnWndProc=DefWindowProcW;c.hInstance=GetModuleHandleW(nullptr);
    c.lpszClassName=benchClass;
    if(!RegisterClassW(&c))return 6;
    constexpr int w=1280,h=720;
    // Windows Graphics Capture can reject tool windows. Use the same
    // capturable non-activating app window as the 12-second self-test.
    auto window=CreateWindowExW(WS_EX_NOACTIVATE|WS_EX_APPWINDOW,benchClass,L"DimensionAgent · 录屏开销校准",
        WS_POPUP,8,8,w,h,nullptr,nullptr,c.hInstance,nullptr);
    if(!window||!SetWindowPos(window,HWND_BOTTOM,0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE|SWP_SHOWWINDOW))return 6;
    Target scene;if(!scene.read(window,true))return 6;
    DXGI_SWAP_CHAIN_DESC sc{};sc.BufferDesc.Width=w;sc.BufferDesc.Height=h;
    sc.BufferDesc.Format=DXGI_FORMAT_B8G8R8A8_UNORM;sc.SampleDesc.Count=1;
    sc.BufferUsage=DXGI_USAGE_RENDER_TARGET_OUTPUT;sc.BufferCount=2;sc.OutputWindow=window;
    sc.Windowed=TRUE;sc.SwapEffect=DXGI_SWAP_EFFECT_FLIP_DISCARD;
    com_ptr<ID3D11Device> device;com_ptr<ID3D11DeviceContext> context;
    com_ptr<IDXGISwapChain> chain;com_ptr<ID3D11Texture2D> surface;com_ptr<ID3D11RenderTargetView> view;
    check_hresult(D3D11CreateDeviceAndSwapChain(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,0,nullptr,0,D3D11_SDK_VERSION,
        &sc,chain.put(),device.put(),nullptr,context.put()));
    check_hresult(chain->GetBuffer(0,__uuidof(ID3D11Texture2D),surface.put_void()));
    check_hresult(device->CreateRenderTargetView(surface.get(),nullptr,view.put()));
    auto draw=context.as<ID3D11DeviceContext1>();
    D3D11_FEATURE_DATA_D3D11_OPTIONS caps{};
    check_hresult(device->CheckFeatureSupport(D3D11_FEATURE_D3D11_OPTIONS,&caps,sizeof caps));
    if(!caps.ClearView)return 6;
    winrt::handle timer{CreateWaitableTimerExW(nullptr,nullptr,CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,TIMER_ALL_ACCESS)};
    if(!timer)return 6;
    auto pipe=GetStdHandle(STD_INPUT_HANDLE);
    auto pump=[&](DWORD& bytes){
        MSG m{};
        while(PeekMessageW(&m,nullptr,0,0,PM_REMOVE)){TranslateMessage(&m);DispatchMessageW(&m);}
        return IsWindowVisible(window)&&!IsIconic(window)&&PeekNamedPipe(pipe,nullptr,0,nullptr,&bytes,nullptr);
    };
    emit("scene",{{"target",scene.token},{"pid",double(scene.pid)}});
    DWORD bytes=0;
    while(pump(bytes)&&!bytes&&elapsed()<15000)Sleep(5);
    char command=0;
    if(!bytes||!ReadFile(pipe,&command,1,&bytes,nullptr)||command!='G')return 7;
    constexpr float bg[]{.045f,.082f,.15f,1.f},colors[][4]={{.21f,.35f,.56f,1.f},{.27f,.76f,.76f,1.f},{.94f,.68f,.34f,1.f}};
    // Leave JSON allocation, formatting and the pipe entirely outside the
    // measured loop. All timestamps are from the same monotonic clock.
    struct Tick {int slot,begin,pumped,awake,drawn,done;};
    std::vector<Tick> trace;trace.reserve(1200);
    const auto start=Clock::now();
    auto us=[&](Clock::time_point t){return int(std::chrono::round<std::chrono::microseconds>(t-start).count());};
    int skipped=0;
    for(int slot=0;slot<1200;){
        const auto begin=Clock::now();
        if(!pump(bytes))return 7;
        const auto deadline=start+std::chrono::microseconds(slot*1000000LL/120);
        LARGE_INTEGER due{};
        const auto pumped=Clock::now();
        due.QuadPart=std::chrono::duration_cast<std::chrono::nanoseconds>(pumped-deadline).count()/100;
        if(due.QuadPart<0&&(!SetWaitableTimer(timer.get(),&due,0,nullptr,nullptr,FALSE)||WaitForSingleObject(timer.get(),200)!=WAIT_OBJECT_0))return 6;
        const auto awake=Clock::now();
        const auto t=std::chrono::duration<double>(awake-start).count();
        if(t>=10.)break;
        // The same route in wall time, irrespective of dropped render slots.
        draw->ClearRenderTargetView(view.get(),bg);
        for(int line=0;line<3;line++){
            D3D11_RECT bars[64];
            for(int i=0;i<64;i++){
                int bottom=h-45-line*215;
                int height=int(96+52*std::sin(i*.17+t*(line+1))+36*std::cos(i*.33-t*4));
                bars[i]={i*20+3,bottom-height,i*20+17,bottom};
            }
            draw->ClearView(view.get(),colors[line],bars,64);
        }
        const auto drawn=Clock::now();
        auto result=chain->Present(0,0);
        const auto done=Clock::now();
        const double at=std::chrono::duration<double,std::milli>(done-start).count();
        if(FAILED(result))return 6;
        if(result==S_OK)trace.push_back({slot,us(begin),us(pumped),us(awake),us(drawn),us(done)});
        else skipped++;
        slot=std::max(slot+1,int(at*.12));
    }
    A times,stages;times.reserve(trace.size());stages.reserve(trace.size());
    for(const auto& t:trace){
        times.emplace_back(t.done/1000.);
        stages.emplace_back(A{t.slot,t.begin,t.pumped,t.awake,t.drawn,t.done});
    }
    emit("series",{{"times",std::move(times)},{"stagesUs",std::move(stages)},{"skipped",skipped},
        {"startQpc",std::chrono::duration<double,std::milli>(start.time_since_epoch()).count()}});
    while(pump(bytes)&&elapsed()<40000)Sleep(20);
    return 0;
}
