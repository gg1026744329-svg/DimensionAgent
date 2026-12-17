// Manual hardware check. Creates its own non-activating D3D11 window. No user input.
#include "../src/gameqa_frames.hpp"
#include <d3d11.h>
#include <wrl/client.h>
#include <iostream>
#include <chrono>
using Microsoft::WRL::ComPtr;
using Clock=std::chrono::steady_clock;
int wmain(int argc,wchar_t** argv){
    if(argc!=2)return 2;
    WNDCLASSW wc{};wc.lpfnWndProc=DefWindowProcW;wc.hInstance=GetModuleHandleW(nullptr);wc.lpszClassName=L"RatkinPerfTest";RegisterClassW(&wc);
    auto h=CreateWindowExW(WS_EX_NOACTIVATE|WS_EX_APPWINDOW,wc.lpszClassName,L"QA frame pacing",WS_POPUP,16,16,480,240,nullptr,nullptr,wc.hInstance,nullptr);
    if(!h)return 3;
    SetWindowPos(h,HWND_BOTTOM,0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE|SWP_SHOWWINDOW);
    DXGI_SWAP_CHAIN_DESC sc{};sc.BufferDesc.Width=480;sc.BufferDesc.Height=240;sc.BufferDesc.Format=DXGI_FORMAT_B8G8R8A8_UNORM;
    sc.SampleDesc.Count=1;sc.BufferUsage=DXGI_USAGE_RENDER_TARGET_OUTPUT;sc.BufferCount=2;sc.OutputWindow=h;sc.Windowed=1;sc.SwapEffect=DXGI_SWAP_EFFECT_FLIP_DISCARD;
    ComPtr<IDXGISwapChain> chain;ComPtr<ID3D11Device> device;ComPtr<ID3D11DeviceContext> context;
    if(FAILED(D3D11CreateDeviceAndSwapChain(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,0,nullptr,0,D3D11_SDK_VERSION,&sc,&chain,&device,nullptr,&context)))return 4;
    ComPtr<ID3D11Texture2D> image;if(FAILED(chain->GetBuffer(0,IID_PPV_ARGS(&image))))return 5;
    ComPtr<ID3D11RenderTargetView> view;if(FAILED(device->CreateRenderTargetView(image.Get(),nullptr,&view)))return 6;
    gameqa::FrameTrace trace;
    const auto zero=Clock::now();
    if(auto code=trace.open(GetCurrentProcessId(),argv[1],0)){std::cerr<<"DXGI timing unavailable "<<code<<std::endl;return 7;}
    bool pass=true;
    for(int rate:{30,60,20,-25,60}){
        trace.focus(rate>0);
        const auto t=Clock::now();
        int submitted=0;std::vector<double> truth;
        for(int i=0;i<std::abs(rate);i++){
            MSG msg{};while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE))DispatchMessageW(&msg);
            const float c[]={.1f,.32f+float(i%3)/10,.3f,1};
            context->ClearRenderTargetView(view.Get(),c);
            chain->Present(0,DXGI_PRESENT_TEST);
            double ms=std::chrono::duration<double,std::milli>(Clock::now()-zero).count();
            if(chain->Present(0,0)==S_OK){submitted++;if(rate>0)truth.push_back(ms);}
            std::this_thread::sleep_until(t+std::chrono::microseconds((i+1)*1000000/std::abs(rate)));
        }
        trace.flush();Sleep(180);
        auto batch=trace.drain();
        double maxError=0;
        if(batch.milliseconds.size()!=truth.size()||batch.dropped||submitted!=std::abs(rate))pass=false;
        else for(size_t i=0;i<truth.size();++i)maxError=std::max(maxError,std::abs(batch.milliseconds[i]-truth[i]));
        if(maxError>20)pass=false;
        std::cout<<"{\"rate\":"<<rate<<",\"success\":"<<submitted<<",\"observed\":"<<batch.milliseconds.size()<<",\"maxError\":"<<maxError<<",\"times\":[";
        bool first=true;
        for(double ms:batch.milliseconds){if(!first)std::cout<<",";std::cout<<ms;first=false;}
        std::cout<<"]}"<<std::endl;
    }
    trace.shutdown();DestroyWindow(h);
    return pass?0:8;
}
