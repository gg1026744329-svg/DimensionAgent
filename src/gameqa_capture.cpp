// Separate Win32 worker. Only a selected HWND can be a capture source.
// stdin/stdout are private JSON lines. No screen, keyboard text or audio recording.
#include "dimension/json.hpp"
#include <windows.h>
#include <Xinput.h>
#include <bcrypt.h>
#include <dwmapi.h>
#include <psapi.h>
#include <pdh.h>
#include <pdhmsg.h>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <windows.graphics.capture.interop.h>
#include <d3d11.h>
#include <d3d11_1.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <gdiplus.h>
#include <sapi.h>
#include <algorithm>
#include <atomic>
#include <filesystem>
#include <iostream>
#include <mutex>
#include <condition_variable>
#include <thread>
#include <deque>
#include <string>
#include <vector>
#include <cmath>
#include <sstream>
#include <fcntl.h>
#include <io.h>
#include "gameqa_frames.hpp"
#include "gameqa_encoder.hpp"
#include "gameqa_markers.hpp"

namespace {
using dimension::Json;
using O=Json::Object;
using A=Json::Array;
using namespace winrt;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using namespace std::chrono_literals;
using ms=std::chrono::milliseconds;
using Clock=std::chrono::steady_clock;
Clock::time_point born;
long long elapsed(){return std::chrono::duration_cast<ms>(Clock::now()-born).count();}
std::mutex eventOutput;
void emit(std::string kind,O o={},long long when=-1){
    o["type"]=kind;o["ms"]=double(when<0?elapsed():when);
    std::lock_guard lock(eventOutput);
    std::cout<<Json(std::move(o)).dump()<<'\n'<<std::flush;
}
std::string str(const Json& v,const char* key,std::string d=""){
    auto f=v.find(key);return f&&f->is_string()?f->as_string():d;
}
int number(const Json& v,const char* key,int d){
    auto f=v.find(key);return f&&f->is_number()?static_cast<int>(f->as_number()):d;
}
bool flag(const Json& v,const char* key){
    auto f=v.find(key);return f&&f->is_bool()&&f->as_bool();
}
uint64_t ticks(FILETIME f){return (uint64_t(f.dwHighDateTime)<<32)|f.dwLowDateTime;}
std::string utf8(std::wstring_view s){return winrt::to_string(s);}
struct Target {
    DWORD pid=0,thread=0;
    HWND hwnd=nullptr;
    winrt::handle process;
    std::wstring name,title;
    std::string token;
    bool read(HWND w,bool own=false){
        if(!IsWindowVisible(w)||GetAncestor(w,GA_ROOT)!=w||w==GetShellWindow()||w==GetDesktopWindow())return false;
        DWORD cloaked=0;
        if(SUCCEEDED(DwmGetWindowAttribute(w,DWMWA_CLOAKED,&cloaked,sizeof cloaked))&&cloaked)return false;
        wchar_t text[260]={};if(!GetWindowTextW(w,text,260))return false;
        title=text;
        thread=GetWindowThreadProcessId(w,&pid);
        if(!pid||(!own&&pid==GetCurrentProcessId()))return false;
        process.attach(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,pid));
        if(!process)return false;
        DWORD n=260;
        if(!QueryFullProcessImageNameW(process.get(),0,text,&n))return false;
        name=std::filesystem::path(text).filename().wstring();
        if(_wcsicmp(name.c_str(),L"explorer.exe")==0||_wcsicmp(name.c_str(),L"DImensionagent.exe")==0||
           _wcsicmp(name.c_str(),L"ShellExperienceHost.exe")==0||_wcsicmp(name.c_str(),L"SearchHost.exe")==0)return false;
        FILETIME c,e,k,u;if(!GetProcessTimes(process.get(),&c,&e,&k,&u))return false;
        hwnd=w;
        token=std::to_string(reinterpret_cast<uintptr_t>(w))+"-"+std::to_string(pid)+"-"+std::to_string(thread)+"-"+std::to_string(ticks(c));
        return true;
    }
    bool valid()const{
        DWORD p=0;
        return IsWindow(hwnd)&&GetWindowThreadProcessId(hwnd,&p)==thread&&p==pid&&WaitForSingleObject(process.get(),0)==WAIT_TIMEOUT;
    }
};
A windows;
BOOL CALLBACK collect(HWND hwnd,LPARAM){
    try{
        Target t;if(!t.read(hwnd))return TRUE;
        RECT b{};GetClientRect(hwnd,&b);
        windows.push_back(O{{"id",t.token},{"title",utf8(t.title)},{"process",utf8(t.name)},{"pid",double(t.pid)},
            {"width",int(b.right)},{"height",int(b.bottom)},{"foreground",GetForegroundWindow()==hwnd}});
    }catch(...){}
    return windows.size()<300;
}
Target target;
std::atomic_bool stopped=false,paused=false;
std::atomic<long long> shotAt=-1;
std::wstring status=L"等待目标窗口";
std::mutex info;
void setStatus(std::wstring s){std::lock_guard lock(info);status=std::move(s);}
std::string fname(long long at,const char* ext){return "frame-"+std::to_string(at)+ext;}

// Only the isolated 10 s benchmark enables these probes. Keep at most one
// bounded batch per round, published after both media workers are joined.
struct CostTrace {
    struct Span {const char* phase;int begin,end,waiting;};
    std::mutex lock;
    std::vector<Span> spans;
    bool enabled=false;
    int dropped=0,peakQueue=0;
    void start(){spans.reserve(2048);enabled=true;}
    int now()const{
        return enabled?int(std::chrono::round<std::chrono::microseconds>(Clock::now()-born).count()):0;
    }
    void span(const char* phase,int begin,int end,int waiting=0){
        std::lock_guard guard(lock);
        if(spans.size()<2048)spans.push_back({phase,begin,end,waiting});
        else ++dropped;
    }
    void add(const char* phase,int begin,int waiting=0){
        if(enabled)span(phase,begin,now(),waiting);
    }
    void flush(){
        A data;data.reserve(spans.size());
        for(const auto& s:spans)data.emplace_back(A{s.phase,s.begin,s.end,s.waiting});
        emit("costTrace",{{"spansUs",std::move(data)},{"dropped",dropped},{"peakQueue",peakQueue}});
    }
} costs;

// A completed file may outlive both pipes. Keep a receipt until the local
// coordinator commits the index row. Never index an unfinished encoder file.
bool writeReceipt(const std::string& file,const std::string& type,const O& data){
    try{
        auto name=to_hstring(file);
        winrt::handle inputFile{CreateFileW(name.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,
                                             FILE_ATTRIBUTE_NORMAL|FILE_FLAG_OPEN_REPARSE_POINT,nullptr)};
        LARGE_INTEGER length{};
        if(!inputFile||!GetFileSizeEx(inputFile.get(),&length)||length.QuadPart<=0||length.QuadPart>40*1024*1024)return false;
        winrt::handle mapping{CreateFileMappingW(inputFile.get(),nullptr,PAGE_READONLY,0,0,nullptr)};
        if(!mapping)return false;
        auto view=static_cast<BYTE*>(MapViewOfFile(mapping.get(),FILE_MAP_READ,0,0,0));
        if(!view)return false;
        BYTE digest[32]{};
        auto rc=BCryptHash(BCRYPT_SHA256_ALG_HANDLE,nullptr,0,view,static_cast<ULONG>(length.QuadPart),digest,32);
        UnmapViewOfFile(view);if(rc<0)return false;
        std::string hex;
        constexpr char chars[]="0123456789abcdef";
        for(auto b:digest){hex+=chars[b>>4];hex+=chars[b&15];}
        O record=data;record["sha256"]=hex;record["bytes"]=int(length.QuadPart);
        record["type"]=type;record["ms"]=double(elapsed());
        const auto bytes=Json(std::move(record)).dump();
        const auto path=to_hstring(file+".receipt");
        winrt::handle out{CreateFileW(path.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr)};
        DWORD written=0;
        return out&&WriteFile(out.get(),bytes.data(),DWORD(bytes.size()),&written,nullptr)&&written==bytes.size()&&FlushFileBuffers(out.get());
    }catch(...){return false;}
}
void publishMedia(const std::string& kind,const std::string& file,O record){
    const int begin=costs.now();
    record["receipt"]=writeReceipt(file,kind,record);
    costs.add(kind=="frame"?"pngReceipt":"mp4Receipt",begin);
    emit(kind,std::move(record));
}
struct Video {
    com_ptr<IMFSinkWriter> sink;
    gameqa::EncoderPolicy policy;
    DWORD track=0;int width=0,height=0,fps=30,count=0;
    long long start=0,last=0;
    A captured,markerCodes;
    std::string file;
    static com_ptr<IMFMediaType> media(const GUID& subtype,int w,int h,int fps){
        com_ptr<IMFMediaType> t;
        check_hresult(MFCreateMediaType(t.put()));
        check_hresult(t->SetGUID(MF_MT_MAJOR_TYPE,MFMediaType_Video));
        check_hresult(t->SetGUID(MF_MT_SUBTYPE,subtype));
        check_hresult(MFSetAttributeSize(t.get(),MF_MT_FRAME_SIZE,w,h));
        check_hresult(MFSetAttributeRatio(t.get(),MF_MT_FRAME_RATE,fps,1));
        check_hresult(MFSetAttributeRatio(t.get(),MF_MT_PIXEL_ASPECT_RATIO,1,1));
        check_hresult(t->SetUINT32(MF_MT_INTERLACE_MODE,MFVideoInterlace_Progressive));
        return t;
    }
    void begin(int w,int h,int rate,int mbps,long long at){
        width=w;height=h;start=at;fps=rate;count=0;captured.clear();markerCodes.clear();file=fname(at,".mp4");
        com_ptr<IMFAttributes> a;check_hresult(MFCreateAttributes(a.put(),2));
        check_hresult(a->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,policy.allowHardware()?TRUE:FALSE));
        check_hresult(MFCreateSinkWriterFromURL(to_hstring(file).c_str(),nullptr,a.get(),sink.put()));
        auto out=media(MFVideoFormat_H264,w,h,rate);
        out->SetUINT32(MF_MT_AVG_BITRATE,mbps*1000000);
        check_hresult(sink->AddStream(out.get(),&track));
        auto in=media(MFVideoFormat_RGB32,w,h,rate);
        in->SetUINT32(MF_MT_DEFAULT_STRIDE,w*4);
        check_hresult(sink->SetInputMediaType(track,in.get(),nullptr));
        check_hresult(sink->BeginWriting());
    }
    void write(const std::vector<BYTE>& bgra,long long at,bool calibration){
        const auto size=static_cast<DWORD>(bgra.size());
        com_ptr<IMFMediaBuffer> b;check_hresult(MFCreateMemoryBuffer(size,b.put()));
        BYTE* dst=nullptr;check_hresult(b->Lock(&dst,nullptr,nullptr));
        // Positive MF_MT_DEFAULT_STRIDE matches the top-down capture texture.
        memcpy(dst,bgra.data(),size);
        b->Unlock();b->SetCurrentLength(size);
        com_ptr<IMFSample> sample;check_hresult(MFCreateSample(sample.put()));
        // Send a uniform clock to the frame-rate converter. Real capture time
        // lives in the sidecar so cadence jitter cannot insert/drop a button frame.
        const auto pts=count*10000000LL/fps;
        sample->AddBuffer(b.get());sample->SetSampleTime(pts);
        sample->SetSampleDuration((count+1)*10000000LL/fps-pts);
        check_hresult(sink->WriteSample(track,sample.get()));last=at;count++;
        captured.emplace_back(int(at-start));
        // Only the isolated marker fixture paints a six-bit visual ID.
        // Read the captured pixels, never infer the ID from wall time.
        if(calibration&&width==500&&height==240){
            int code=0;
            for(int bit=0;bit<6;bit++)
                if(bgra[4*(178*width+30+bit*16)+1]>140)code|=1<<bit;
            markerCodes.emplace_back(code);
        }
    }
    void abort(){
        sink=nullptr;
        if(!file.empty())DeleteFileW(to_hstring(file).c_str());
        file.clear();
    }
    void finish(){
        if(!sink)return;
        const int begin=costs.now();
        auto rc=sink->Finalize();sink=nullptr;
        costs.add("finalize",begin);
        const int inspect=costs.now();
        check_hresult(rc);
        com_ptr<IMFSourceReader> reader;
        check_hresult(MFCreateSourceReaderFromURL(to_hstring(file).c_str(),nullptr,reader.put()));
        // Some hardware writers convert irregular source times to constant-rate PTS.
        // Store both clocks so a seek or button overlay follows the pictured frame.
        std::vector<LONGLONG> pts;
        for(int i=0;i<count+8;i++){
            com_ptr<IMFSample> sample;DWORD flags=0;LONGLONG at=0;
            check_hresult(reader->ReadSample(static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM),0,nullptr,&flags,&at,sample.put()));
            if(sample)pts.push_back(at);
            if(flags&MF_SOURCE_READERF_ENDOFSTREAM)break;
        }
        if(pts.empty())throw std::runtime_error("empty video");
        reader=nullptr;
        std::sort(pts.begin(),pts.end());
        O event{{"file",file},{"start",double(start)},{"end",double(last+1000/fps)},{"frames",int(pts.size())},{"width",width},{"height",height}};
        if(pts.size()==captured.size()){
            A playback;
            for(auto t:pts)playback.emplace_back(double(t-pts.front())/10000.);
            event["playback"]=std::move(playback);event["captured"]=std::move(captured);
            if(!markerCodes.empty())event["markerCodes"]=std::move(markerCodes);
        }else{event["approximate"]=true;event["sourceFrames"]=int(captured.size());}
        costs.add("index",inspect);
        event["encoderPolicy"]=policy.name();
        publishMedia("segment",file,std::move(event));
        file.clear();
        DWORD ownHandles=0;
        if(GetProcessHandleCount(GetCurrentProcess(),&ownHandles))policy.committed(ownHandles);
    }
};
struct Pixels {
    std::vector<BYTE> data;
    int w=0,h=0;
    bool save(long long at){
        if(data.empty())return false;
        const int begin=costs.now();
        Gdiplus::Bitmap bitmap(w,h,4*w,PixelFormat32bppRGB,data.data());
        const CLSID png={0x557cf406,0x1a04,0x11d3,{0x9a,0x73,0,0,0xf8,0x1e,0xf3,0x2e}};
        auto file=fname(at,".png");
        if(bitmap.Save(to_hstring(file).c_str(),&png,nullptr)!=Gdiplus::Ok)return false;
        int dark=0,n=0;
        for(int y=0;y<h;y+=12)for(int x=0;x<w;x+=12){
            const auto pixel=data.data()+4*(y*w+x);
            if(std::max({pixel[0],pixel[1],pixel[2]})<10)dark++;
            n++;
        }
        costs.add("png",begin);
        publishMedia("frame",file,{{"file",file},{"start",double(at)},{"end",double(at)},{"width",w},{"height",h},{"dark",dark>0.99*n}});
        return true;
    }
};
// PNG compression, hashing and flushing the receipt can stall for longer
// than a frame. Keep them off both the WGC reader and the MP4 encoder.
class StillWriter {
    struct Item {Pixels pixels;long long at;};
    std::mutex lock;
    std::condition_variable wake;
    std::deque<Item> queue;
    std::vector<BYTE> spare;
    size_t bytes=0;
    bool closing=false;
    std::thread writer;
    void drain(){
        while(true){
            Item item;
            {
                std::unique_lock guard(lock);
                wake.wait(guard,[&]{return closing||!queue.empty();});
                if(queue.empty())return;
                item=std::move(queue.front());queue.pop_front();
                bytes-=item.pixels.data.size();
            }
            bool saved=false;
            try{saved=item.pixels.save(item.at);}catch(...){}
            if(!saved)emit("degraded",{{"reason","截图写入失败，请检查磁盘空间。标记仍保留"}});
            std::lock_guard guard(lock);
            if(spare.empty())spare.swap(item.pixels.data);
        }
    }
public:
    StillWriter():writer([this]{drain();}){}
    bool push(const Pixels& p,long long at){
        std::lock_guard guard(lock);
        if(queue.size()>=4||bytes+p.data.size()>24u*1024*1024)return false;
        Item item{{{},p.w,p.h},at};
        item.pixels.data.swap(spare);
        item.pixels.data.assign(p.data.begin(),p.data.end());
        queue.push_back(std::move(item));bytes+=p.data.size();
        wake.notify_one();return true;
    }
    ~StillWriter(){
        {std::lock_guard guard(lock);closing=true;wake.notify_one();}
        if(writer.joinable())writer.join();
    }
};
struct Grab {
    com_ptr<ID3D11Device> device;
    com_ptr<ID3D11DeviceContext> context;
    com_ptr<ID3D11Texture2D> staging;
    IDirect3DDevice winDevice{nullptr};
    GraphicsCaptureItem item{nullptr};
    Direct3D11CaptureFramePool pool{nullptr};
    GraphicsCaptureSession session{nullptr};
    winrt::Windows::Graphics::SizeInt32 size{};
    std::shared_ptr<std::atomic_bool> closed=std::make_shared<std::atomic_bool>(false);
    const char* stage="WGC";
    event_token token{};
    void open(){
        if(!GraphicsCaptureSession::IsSupported())throw std::runtime_error("WGC unavailable");
        auto interop=get_activation_factory<GraphicsCaptureItem,IGraphicsCaptureItemInterop>();
        check_hresult(interop->CreateForWindow(target.hwnd,guid_of<GraphicsCaptureItem>(),put_abi(item)));
        size=item.Size();
        if(size.Width<2||size.Height<2)throw std::runtime_error("empty window");
        token=item.Closed([flag=closed](auto&&,auto&&){*flag=true;});
        stage="D3D";
        if(FAILED(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr,0,D3D11_SDK_VERSION,device.put(),nullptr,context.put()))){
            check_hresult(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_WARP,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                nullptr,0,D3D11_SDK_VERSION,device.put(),nullptr,context.put()));
            emit("degraded",{{"reason","当前图形设备使用软件采集，请注意工具负载"}});
        }
        auto dxgi=device.as<IDXGIDevice>();com_ptr<IInspectable> object;
        check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(),object.put()));
        winDevice=object.as<IDirect3DDevice>();
        stage="pool";
        pool=Direct3D11CaptureFramePool::CreateFreeThreaded(winDevice,DirectXPixelFormat::B8G8R8A8UIntNormalized,2,size);
        stage="session";
        session=pool.CreateCaptureSession(item);
        try{session.IsCursorCaptureEnabled(false);}catch(...){}
        session.StartCapture();
    }
    ~Grab(){
        try{if(item)item.Closed(token);if(session)session.Close();if(pool)pool.Close();}catch(...){}
    }
    bool copy(Pixels& p,int maxWidth,long long& at){
        auto frame=pool.TryGetNextFrame();if(!frame)return false;
        // Skip a queued old frame when the encoder ran more slowly than the window.
        if(auto latest=pool.TryGetNextFrame()){frame.Close();frame=std::move(latest);}
        LARGE_INTEGER counter{},frequency{};
        if(QueryPerformanceFrequency(&frequency)&&QueryPerformanceCounter(&counter)){
            const auto age=counter.QuadPart*1000.0/frequency.QuadPart-frame.SystemRelativeTime().count()/10000.;
            if(age>70.0)return false;
            if(age>=0)at=std::max(0LL,elapsed()-std::llround(age));
        }
        auto now=frame.ContentSize();
        if(now.Width<2||now.Height<2)return false;
        if(now.Width!=size.Width||now.Height!=size.Height){
            frame.Close();size=now;staging=nullptr;
            pool.Recreate(winDevice,DirectXPixelFormat::B8G8R8A8UIntNormalized,2,size);return false;
        }
        auto access=frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
        com_ptr<ID3D11Texture2D> tex;
        check_hresult(access->GetInterface(__uuidof(ID3D11Texture2D),tex.put_void()));
        D3D11_TEXTURE2D_DESC desc{};tex->GetDesc(&desc);
        if(!staging){
            desc.Usage=D3D11_USAGE_STAGING;desc.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
            desc.BindFlags=0;desc.MiscFlags=0;
            check_hresult(device->CreateTexture2D(&desc,nullptr,staging.put()));
        }
        const int begin=costs.now();
        context->CopyResource(staging.get(),tex.get());
        const int x=std::min<int>(desc.Width,size.Width),y=std::min<int>(desc.Height,size.Height);
        const double scale=std::min({1.,double(maxWidth)/x,double(maxWidth)/y});
        p.w=std::max(2,int(x*scale)&~1);p.h=std::max(2,int(y*scale)&~1);
        p.data.resize(size_t(p.w)*p.h*4);
        D3D11_MAPPED_SUBRESOURCE m{};
        const int map=costs.now();
        check_hresult(context->Map(staging.get(),0,D3D11_MAP_READ,0,&m));
        const int mapped=costs.now();
        for(int j=0;j<p.h;++j){
            const auto src=reinterpret_cast<const DWORD*>(static_cast<BYTE*>(m.pData)+(size_t(j)*y/p.h)*m.RowPitch);
            auto dst=reinterpret_cast<DWORD*>(p.data.data())+size_t(j)*p.w;
            if(p.w==x)memcpy(dst,src,p.w*4);
            else for(int i=0;i<p.w;i++)dst[i]=src[i*x/p.w];
        }
        context->Unmap(staging.get(),0);
        if(costs.enabled){
            const int copied=costs.now();
            costs.span("copy",begin,map);
            costs.span("map",map,mapped);
            costs.span("pixels",mapped,copied);
        }
        return true;
    }
};

std::atomic<int> frameCount=0;
std::atomic_bool manual=false;
std::atomic<long long> recordUntil=-1;
bool isDemo=false;
int readRate=30;
bool available(){
    return !paused&&target.valid()&&IsWindowVisible(target.hwnd)&&!IsIconic(target.hwnd)&&
           (isDemo||GetForegroundWindow()==target.hwnd);
}
// Media Foundation startup and finalization can each block for several hundred
// milliseconds. Never let that delay feed back into the capture gap detector.
class Encoder {
    struct Item{Pixels pixels;long long at;};
    std::deque<Item> pending;
    std::mutex lock;
    std::condition_variable wake;
    size_t bytes=0;
    bool finished=false;
    std::thread thread;
    std::vector<BYTE> spare;
    void encode(int mbps){
        init_apartment(apartment_type::multi_threaded);
        Video video;
        auto close=[&]{
            if(!video.sink)return;
            video.finish();
            if(available()&&(!manual||recordUntil>=elapsed()))setStatus(L"录制中");
        };
        try{
            for(;;){
                Item next;
                int waiting=0;
                {
                    std::unique_lock guard(lock);
                    wake.wait(guard,[&]{return finished||!pending.empty();});
                    if(pending.empty())break;
                    next=std::move(pending.front());pending.pop_front();
                    waiting=int(pending.size());
                    bytes-=next.pixels.data.size();
                }
                auto& p=next.pixels;
                const auto at=next.at;
                if(at<0){close();continue;}
                if(video.sink&&(at-video.start>=5000||p.w!=video.width||p.h!=video.height||
                    at-video.last>std::max(250,3000/readRate)))close();
                if(!video.sink){
                    const int begin=costs.now();
                    try{video.begin(p.w,p.h,readRate,mbps,at);}
                    catch(const hresult_error&){
                        if(!video.policy.retryOpen())throw;
                        video.abort();
                        video.begin(p.w,p.h,readRate,mbps,at);
                    }
                    costs.add("open",begin,waiting);
                }
                const int write=costs.now();
                video.write(p.data,at,markerCalibration);
                costs.add("write",write,waiting);
                {std::lock_guard guard(lock);if(spare.empty())spare.swap(p.data);}
                if(at-video.start>=4900)close();
            }
            close();
        }catch(...){
            video.abort();stills=true;
            {std::lock_guard guard(lock);pending.clear();bytes=0;}
            emit("degraded",{{"reason","编码不可用，改为仅保存关键帧"}});
        }
        uninit_apartment();
    }
  public:
    std::atomic_bool stills{true};
    bool markerCalibration=false;
    void begin(int mbps){stills=false;thread=std::thread([this,mbps]{encode(mbps);});}
    bool push(Pixels& p,long long at){
        std::lock_guard guard(lock);
        if(stills)return false;
        const auto total=bytes+p.data.size();
        const auto waiting=static_cast<unsigned>(pending.size());
        if(!gameqa::EncoderQueue::fits(waiting,total,0)){
            MEMORYSTATUSEX mem{};mem.dwLength=sizeof mem;
            if(!GlobalMemoryStatusEx(&mem)||
               !gameqa::EncoderQueue::fits(waiting,total,std::min(mem.ullAvailPhys,mem.ullAvailPageFile)))return false;
        }
        bytes+=p.data.size();
        pending.push_back({std::move(p),at});
        if(costs.enabled)costs.peakQueue=std::max(costs.peakQueue,int(pending.size()));
        p.data.swap(spare);wake.notify_one();return true;
    }
    void boundary(){
        std::lock_guard guard(lock);
        if(!stills&&(pending.empty()||pending.back().at>=0)){
            pending.push_back({{},-1});wake.notify_one();
        }
    }
    void finish(){
        {std::lock_guard guard(lock);finished=true;wake.notify_one();}
        if(thread.joinable())thread.join();
    }
    ~Encoder(){finish();}
};
void capture(Json args){
    init_apartment(apartment_type::multi_threaded);
    const bool mf=SUCCEEDED(MFStartup(MF_VERSION));
    const int mbps=std::clamp(number(args,"bitrate",6),1,20);
    const int maxWidth=std::clamp(number(args,"width",1280),640,1920);
    Encoder encoder;
    encoder.markerCalibration=isDemo&&flag(args,"markCheck");
    if(mf&&!flag(args,"stills"))encoder.begin(mbps);
    if(!mf&&!flag(args,"stills"))emit("degraded",{{"reason","系统编码服务不可用，改为仅保存关键帧"}});
    auto& stills=encoder.stills;
    StillWriter images;
    long long nextImage=0;
    Pixels p;
    long long nextTry=0;
    int skipped=0;
    while(!stopped){
        if(!available()||(manual&&recordUntil<elapsed()&&shotAt<0)||nextTry>elapsed()){
            std::this_thread::sleep_for(75ms);continue;
        }
        try{
            Grab grab;
            try{grab.open();}catch(const hresult_error& e){throw std::runtime_error(std::string(grab.stage)+" "+std::to_string(e.code().value));}
            emit("source",{{"state",stills?"stills":"buffering"}});
            setStatus(stills?L"仅截图":L"正在校验首段");
            long long lastGood=elapsed(),lastAt=-1;
            auto deadline=Clock::now();
            while(!stopped&&available()&&!*grab.closed&&(!manual||recordUntil>=elapsed()||shotAt>=0)){
                auto at=elapsed();
                bool isNew=grab.copy(p,maxWidth,at);
                if(isNew&&at>lastAt&&available()&&!stopped){
                    lastGood=lastAt=at;
                    auto requested=shotAt.load();
                    const bool explicitShot=requested>=0&&at>=requested&&shotAt.compare_exchange_strong(requested,-1);
                    const bool recording=!manual||recordUntil>=at;
                    if(explicitShot||(recording&&at>=nextImage)){
                        if(!images.push(p,at))emit("degraded",{{"reason","截图队列已满，本次图片未保存，标记仍保留"}});
                        nextImage=at+(stills?1000:5000);
                    }
                    if(recording){
                        if(stills)setStatus(L"仅截图");
                        else if(encoder.push(p,at))frameCount++;
                        else if((++skipped)%30==1)emit("backlog",{{"skipped",skipped}});
                    }
                }
                if(elapsed()-lastGood>3500)throw std::runtime_error("no frames");
                // A low-rate reader can encounter an old full pool on every tick.
                // Drain it promptly and let the compositor publish a fresh frame.
                if(!isNew){
                    std::this_thread::sleep_for(6ms);
                    continue;
                }
                deadline+=std::chrono::microseconds(1000000/(stills?4:readRate));
                if(deadline<Clock::now())deadline=Clock::now();
                std::this_thread::sleep_until(deadline);
            }
            if(*grab.closed)stopped=true;
        }catch(...){
            std::string code;
            try{throw;}catch(const hresult_error& e){code=std::to_string(e.code().value);}
            catch(const std::runtime_error& e){code=e.what();}catch(...){code="unknown";}
            emit("source",{{"state","gap"},{"reason","窗口没有有效画面，检查最小化、权限或图形兼容性"},{"code",code}});
            nextTry=elapsed()+3000;setStatus(L"未采到画面");
        }
        encoder.boundary();p.data.clear();
        if(!stopped&&!available()){emit("source",{{"state","paused"}});setStatus(L"已暂停");}
        if(manual&&recordUntil<elapsed()){setStatus(L"手动待命");emit("source",{{"state","manual"}});}
    }
    encoder.finish();
    if(skipped)emit("backlog",{{"skipped",skipped}});
    if(mf)MFShutdown();
    uninit_apartment();
}

struct Cpu {
    uint64_t before=0;long long time=-1;
    Json read(HANDLE h,long long now){
        FILETIME c,e,k,u;
        if(!GetProcessTimes(h,&c,&e,&k,&u))return {};
        auto total=ticks(k)+ticks(u);
        Json result;
        if(time>=0&&now>time&&total>=before)
            result=std::round(double(total-before)/(now-time)/GetActiveProcessorCount(ALL_PROCESSOR_GROUPS))/100;
        before=total;time=now;return result;
    }
};
struct GPU {
    PDH_HQUERY q=nullptr;PDH_HCOUNTER engine=nullptr,memory=nullptr;
    std::wstring match,own;
    Json videoEncode;
    void start(){
        match=L"pid_"+std::to_wstring(target.pid)+L"_";
        own=L"pid_"+std::to_wstring(GetCurrentProcessId())+L"_";
        if(PdhOpenQueryW(nullptr,0,&q)!=ERROR_SUCCESS)return;
        PdhAddEnglishCounterW(q,L"\\GPU Engine(*)\\Utilization Percentage",0,&engine);
        PdhAddEnglishCounterW(q,L"\\GPU Process Memory(*)\\Dedicated Usage",0,&memory);
        PdhCollectQueryData(q);
    }
    Json value(PDH_HCOUNTER h,bool mem){
        if(!mem)videoEncode=Json{};
        if(!h)return {};
        DWORD bytes=0,count=0;
        if(PdhGetFormattedCounterArrayW(h,PDH_FMT_DOUBLE,&bytes,&count,nullptr)!=PDH_MORE_DATA||bytes>16*1024*1024)return {};
        std::vector<BYTE> storage(bytes);
        auto data=reinterpret_cast<PDH_FMT_COUNTERVALUE_ITEM_W*>(storage.data());
        if(PdhGetFormattedCounterArrayW(h,PDH_FMT_DOUBLE,&bytes,&count,data)!=ERROR_SUCCESS)return {};
        bool found=false;double v=0;
        for(DWORD i=0;i<count;i++){
            if(data[i].FmtValue.CStatus>1||!data[i].szName)continue;
            const std::wstring_view name(data[i].szName);
            const auto d=data[i].FmtValue.doubleValue;if(!std::isfinite(d)||d<0)continue;
            if(!mem&&name.starts_with(own)&&name.find(L"engtype_VideoEncode")!=name.npos&&
               (!videoEncode.is_number()||d>videoEncode.as_number()))videoEncode=std::round(d*100)/100;
            if(!name.starts_with(match))continue;
            found=true;v=mem?v+d:std::max(v,d);
        }
        if(!found)return {};
        return std::round(v*10/(mem?1048576.:1.))/10;
    }
    ~GPU(){if(q)PdhCloseQuery(q);}
};
std::mutex valuesMutex;
std::wstring values=L"等待采样",extra;
gameqa::FrameTrace presentations;
void deliverPresents(){
    static std::mutex order;
    std::lock_guard serialize(order);
    auto batch=presentations.drain();
    if(batch.milliseconds.empty()&&!batch.dropped)return;
    A times;
    for(auto t:batch.milliseconds)times.emplace_back(std::round(t*1000.)/1000.);
    emit("presents",{{"times",std::move(times)},{"reset",batch.reset},{"multiple",batch.multiple},{"dropped",batch.dropped}});
}
void sample(){
    GPU gpu;gpu.start();Cpu game,own;
    long long last=0;
    while(!stopped){
        const auto at=elapsed();
        if(!target.valid()){stopped=true;break;}
        const int n=frameCount.exchange(0);
        if(!available()){
            if(presentations.ready())deliverPresents();
            last=0;game={};own={};std::this_thread::sleep_for(150ms);continue;
        }
        if(presentations.ready()){presentations.flush();deliverPresents();}
        if(gpu.q)PdhCollectQueryData(gpu.q);
        auto load=gpu.value(gpu.engine,false),vram=gpu.value(gpu.memory,true);
        auto cpu=game.read(target.process.get(),at),overhead=own.read(GetCurrentProcess(),at);
        O row{{"cpu",cpu},{"toolCpu",overhead},{"gpu",load},{"vram",vram},{"videoEncode",gpu.videoEncode}};
        if(last&&at>last)row["captureFps"]=std::round(n*10000./(at-last))/10;
        last=at;
        auto mem=[&](HANDLE h,const char* key,bool gameProcess){
            PROCESS_MEMORY_COUNTERS_EX pm{};pm.cb=sizeof pm;
            if(GetProcessMemoryInfo(h,reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&pm),sizeof pm)){
                row[key]=std::round(pm.WorkingSetSize/104857.6)/10;
                if(gameProcess)row["privateMb"]=std::round(pm.PrivateUsage/104857.6)/10;
            }
        };
        mem(target.process.get(),"ram",true);mem(GetCurrentProcess(),"toolRam",false);
        DWORD handles=0;if(GetProcessHandleCount(target.process.get(),&handles))row["handles"]=double(handles);
        if(GetProcessHandleCount(GetCurrentProcess(),&handles))row["toolHandles"]=double(handles);
        MEMORYSTATUSEX sys{};sys.dwLength=sizeof sys;if(GlobalMemoryStatusEx(&sys))row["systemRam"]=int(sys.dwMemoryLoad);
        auto label=[](const Json& x){return x.is_number()?std::to_wstring(int(std::round(x.as_number()))):L"—";};
        {std::lock_guard lock(valuesMutex);
          values=L"CPU "+label(cpu)+L"%   GPU "+label(load)+L"%";
          extra=L"RAM "+label(row["ram"])+L"   VRAM "+label(vram)+L" MiB";}
        if(available())emit("sample",std::move(row),at);
        for(int i=0;i<10&&!stopped;i++)std::this_thread::sleep_for(95ms);
    }
}
std::atomic_bool speaking=false,voiceBusy=false;
void voiceResult(gameqa::Marker id,const std::string& note,const std::string& state){
    emit("voice",{{"mark",double(id.at)},{"markId",id.id},{"note",note},{"state",state}});
}
void dictation(gameqa::Marker id){
    const auto mark=id.at;
    bool initialized=false,opened=false;
    std::string result;
    try{
        init_apartment(apartment_type::multi_threaded);initialized=true;
        if(!speaking||stopped||!available())throw std::runtime_error("ended");
        // In-process Windows SAPI only. Never create a shared or cloud recognizer.
        auto rec=create_instance<ISpRecognizer>(CLSID_SpInprocRecognizer);
        auto mic=create_instance<ISpAudio>(CLSID_SpMMAudioIn);
        check_hresult(rec->SetInput(mic.get(),TRUE));
        com_ptr<ISpRecoContext> ctx;check_hresult(rec->CreateRecoContext(ctx.put()));
        check_hresult(ctx->SetNotifyWin32Event());
        check_hresult(ctx->SetInterest(SPFEI(SPEI_RECOGNITION),SPFEI(SPEI_RECOGNITION)));
        com_ptr<ISpRecoGrammar> grammar;check_hresult(ctx->CreateGrammar(1,grammar.put()));
        check_hresult(grammar->LoadDictation(nullptr,SPLO_STATIC));
        if(!speaking||stopped||!available())throw std::runtime_error("ended");
        check_hresult(grammar->SetDictationState(SPRS_ACTIVE));
        opened=true;
        emit("listening",{{"mark",double(mark)},{"markId",id.id}});
        while(speaking&&available()&&!stopped&&elapsed()-mark<30000){
            ctx->WaitForNotifyEvent(80);
            SPEVENT ev{};ULONG events=0;
            while(ctx->GetEvents(1,&ev,&events)==S_OK&&events){
                if(ev.elParamType==SPET_LPARAM_IS_OBJECT&&ev.lParam){
                    auto obj=reinterpret_cast<IUnknown*>(ev.lParam);
                    if(ev.eEventId==SPEI_RECOGNITION){
                        com_ptr<ISpRecoResult> r;
                        if(SUCCEEDED(obj->QueryInterface(__uuidof(ISpRecoResult),r.put_void()))){
                            wchar_t* text=nullptr;
                            if(SUCCEEDED(r->GetText(0,static_cast<ULONG>(SP_GETWHOLEPHRASE),TRUE,&text,nullptr))&&text){
                                result+=utf8(text);CoTaskMemFree(text);
                            }
                        }
                    }
                    obj->Release();
                }
            }
        }
        grammar->SetDictationState(SPRS_INACTIVE);
    }catch(...){}
    speaking=false;
    voiceResult(id,result,!result.empty()?"text":opened?"empty":"unavailable");
    if(initialized)uninit_apartment();
    voiceBusy=false;
}

int overlayMode=1,corner=0,alpha=220,fontSize=15;
std::wstring frameLine=L"游戏帧率 —";
std::wstring queueLine=L"鼠族  ·  监控中";
std::wstring controlLine;
long long toastUntil=0;
std::wstring hint;
int chooser=0;
const wchar_t* labels[]={L"性能",L"画面",L"功能",L"逻辑",L"数值",L"音效",L"交互",L"优化建议"};
void toast(std::wstring s){hint=std::move(s);toastUntil=elapsed()+2500;}
#include "gameqa_controls.inc"
LRESULT CALLBACK overlayProc(HWND h,UINT msg,WPARAM w,LPARAM l){
    if(msg==WM_NCHITTEST)return HTTRANSPARENT;
    if(msg!=WM_PAINT)return DefWindowProcW(h,msg,w,l);
    PAINTSTRUCT ps;HDC dc=BeginPaint(h,&ps);
    RECT b{};GetClientRect(h,&b);
    HDC buf=CreateCompatibleDC(dc);
    HBITMAP bmp=CreateCompatibleBitmap(dc,b.right,b.bottom);
    auto old=SelectObject(buf,bmp);
    auto brush=CreateSolidBrush(RGB(15,30,39));FillRect(buf,&b,brush);DeleteObject(brush);
    SetBkMode(buf,TRANSPARENT);
    auto font=CreateFontW(-fontSize,0,0,0,FW_MEDIUM,0,0,0,DEFAULT_CHARSET,0,0,CLEARTYPE_QUALITY,0,L"Microsoft YaHei UI");
    auto prev=SelectObject(buf,font);
    int y=10;
    auto line=[&](const std::wstring& s,COLORREF color=RGB(233,240,243)){
        SetTextColor(buf,color);TextOutW(buf,13,y,s.c_str(),int(s.size()));y+=fontSize+8;
    };
    std::wstring title;{std::lock_guard lock(info);title=status;}
    auto sec=elapsed()/1000;
    line(L"●  QA   "+title+L"   "+std::to_wstring(sec/60)+L":"+(sec%60<10?L"0":L"")+std::to_wstring(sec%60),RGB(120,235,202));
    if(chooser){
        line(L"F9  选择分类   ·   再按取消",RGB(253,198,114));
        for(int i=0;i<4;i++)line(std::to_wstring(i+1)+L"   "+labels[i]+L"          "+std::to_wstring(i+5)+L"   "+labels[i+4]);
    }else{
        line(frameLine);
        if(!controlLine.empty())line(controlLine,RGB(164,227,255));
        if(overlayMode>=2){
            std::lock_guard lock(valuesMutex);line(values);
            if(overlayMode>=3)line(extra);
            line(queueLine);
        }
    }
    if(speaking)line(L"本地语音识别中  ·  松开结束",RGB(255,205,130));
    else if(elapsed()<toastUntil)line(hint,RGB(255,205,130));
    SelectObject(buf,prev);DeleteObject(font);
    BitBlt(dc,0,0,b.right,b.bottom,buf,0,0,SRCCOPY);
    SelectObject(buf,old);DeleteObject(bmp);DeleteDC(buf);EndPaint(h,&ps);return 0;
}

std::mutex commands;
std::deque<Json> inbox;
void input(){
    std::string s;
    while(std::getline(std::cin,s)){
        try{
            auto j=Json::parse(s);
            if(str(j,"op")=="stop"){stopped=true;return;}
            std::lock_guard lock(commands);if(inbox.size()<64)inbox.push_back(std::move(j));
        }catch(...){}
    }
    stopped=true;
}
int visualMark=-1;
void drawCalibration(HDC dc,RECT b){
    auto brush=CreateSolidBrush(RGB(17,45,60));FillRect(dc,&b,brush);DeleteObject(brush);
    SetBkMode(dc,TRANSPARENT);SetTextColor(dc,RGB(230,251,245));
    const std::wstring banner=visualMark<0?L"RATKIN   /   FRAME CHECK":L"RATKIN   /   F8 MARKER CHECK";
    TextOutW(dc,25,25,banner.c_str(),int(banner.size()));
    const auto stamp=elapsed();
    const auto phase=stamp%3000;
    const std::wstring demoKeys=phase<400||(phase>=950&&phase<1600)?L"W":phase<950?L"W + Space":
        phase>=1800&&phase<2100?L"Gamepad A":L"--";
    auto stampText=std::to_wstring(stamp)+L" ms    /    SIM   "+demoKeys;
    if(visualMark>=0){
        constexpr const wchar_t* gestures[]={L"SINGLE",L"DOUBLE",L"HOLD"};
        stampText=std::to_wstring(stamp)+L" ms    /    "+(visualMark?
            L"QA-"+std::wstring(visualMark<10?L"00":L"0")+std::to_wstring(visualMark)+L"    "+gestures[(visualMark-1)%3]:L"READY");
    }
    SetTextColor(dc,RGB(143,223,211));
    TextOutW(dc,25,64,stampText.c_str(),int(stampText.size()));
    auto x=int(stamp/6)%420;
    RECT dot{24+x,120,64+x,160};
    brush=CreateSolidBrush(RGB(103,229,185));FillRect(dc,&dot,brush);
    if(visualMark>0)for(int bit=0;bit<6;bit++){
        RECT cell{24+bit*16,172,36+bit*16,184};
        if(visualMark&(1<<bit))FillRect(dc,&cell,brush);
    }
    // Independently recover the paint time from decoded frames, even across segment boundaries.
    for(int bit=0;bit<28;bit++){
        RECT cell{24+bit*16,196,36+bit*16,208};
        if(stamp&(1LL<<bit))FillRect(dc,&cell,brush);
    }
    DeleteObject(brush);
}
LRESULT CALLBACK demoProc(HWND h,UINT msg,WPARAM w,LPARAM l){
    if(msg!=WM_PAINT)return DefWindowProcW(h,msg,w,l);
    PAINTSTRUCT ps;HDC surface=BeginPaint(h,&ps);RECT b{};GetClientRect(h,&b);
    auto dc=CreateCompatibleDC(surface);
    auto bitmap=CreateCompatibleBitmap(surface,b.right,b.bottom);
    auto previous=SelectObject(dc,bitmap);
    drawCalibration(dc,b);
    BitBlt(surface,0,0,b.right,b.bottom,dc,0,0,SRCCOPY);
    SelectObject(dc,previous);DeleteObject(bitmap);DeleteDC(dc);
    EndPaint(h,&ps);return 0;
}
struct DiagnosticPlayer {
    com_ptr<ID3D11Device> device;
    com_ptr<ID3D11DeviceContext> context;
    com_ptr<IDXGISwapChain> chain;
    com_ptr<ID3D11Texture2D> image;
    HDC dc=nullptr;
    HBITMAP bitmap=nullptr;
    HGDIOBJ old=nullptr;
    void* pixels=nullptr;
    int submitted=0;
    ~DiagnosticPlayer(){
        if(old)SelectObject(dc,old);
        if(bitmap)DeleteObject(bitmap);
        if(dc)DeleteDC(dc);
    }
    bool open(HWND h){
        DXGI_SWAP_CHAIN_DESC sc{};sc.BufferDesc.Width=500;sc.BufferDesc.Height=240;
        sc.BufferDesc.Format=DXGI_FORMAT_B8G8R8A8_UNORM;sc.SampleDesc.Count=1;
        sc.BufferUsage=DXGI_USAGE_RENDER_TARGET_OUTPUT;sc.BufferCount=2;sc.OutputWindow=h;
        sc.Windowed=TRUE;sc.SwapEffect=DXGI_SWAP_EFFECT_FLIP_DISCARD;
        if(FAILED(D3D11CreateDeviceAndSwapChain(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,0,nullptr,0,D3D11_SDK_VERSION,
            &sc,chain.put(),device.put(),nullptr,context.put())))return false;
        if(FAILED(chain->GetBuffer(0,__uuidof(ID3D11Texture2D),image.put_void())))return false;
        BITMAPINFO bi{};bi.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);bi.bmiHeader.biWidth=500;
        bi.bmiHeader.biHeight=-240;bi.bmiHeader.biBitCount=32;bi.bmiHeader.biPlanes=1;
        dc=CreateCompatibleDC(nullptr);
        bitmap=CreateDIBSection(dc,&bi,DIB_RGB_COLORS,&pixels,nullptr,0);
        if(!dc||!bitmap||!pixels)return false;
        old=SelectObject(dc,bitmap);return true;
    }
    void present(){
        drawCalibration(dc,{0,0,500,240});GdiFlush();
        context->UpdateSubresource(image.get(),0,nullptr,pixels,500*4,0);
        if(chain->Present(0,0)==S_OK)submitted++;
    }
};
HWND createWindow(bool demo){
    WNDCLASSW c{};c.lpfnWndProc=demo?demoProc:overlayProc;c.hInstance=GetModuleHandleW(nullptr);
    c.lpszClassName=demo?L"DimensionQACalibration":L"DimensionQAOverlay";RegisterClassW(&c);
    auto h=CreateWindowExW(WS_EX_NOACTIVATE|(demo?WS_EX_APPWINDOW:WS_EX_TOOLWINDOW|WS_EX_LAYERED|WS_EX_TRANSPARENT|WS_EX_TOPMOST),
        c.lpszClassName,demo?L"DimensionAgent QA · 校准":L"DimensionAgent QA",WS_POPUP,16,16,500,240,
        nullptr,nullptr,c.hInstance,nullptr);
    if(demo)SetWindowPos(h,HWND_BOTTOM,0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE|SWP_SHOWWINDOW);
    return h;
}
#include "gameqa_benchmark.inc"
int run(Json opts){
    const bool bench=flag(opts,"benchWindow");
    isDemo=flag(opts,"calibrate");
    HWND demo=nullptr;
    if(bench){
        const auto id=str(opts,"target");
        if(!target.read(reinterpret_cast<HWND>(std::stoull(id)))||target.token!=id||!isBenchTarget())return 4;
        isDemo=true;
        born-=ms(std::clamp(number(opts,"offset",0),0,600000));
        costs.start();
    }else if(isDemo){demo=createWindow(true);if(!demo||!target.read(demo,true))return 4;}
    else{
        auto id=str(opts,"target");auto hwnd=reinterpret_cast<HWND>(std::stoull(id));
        if(!target.read(hwnd)||id!=target.token)return 4;
    }
    DiagnosticPlayer diagnostic;
    const bool selfTest=demo&&flag(opts,"selfTest");
    const bool markCheck=demo&&!selfTest&&flag(opts,"markCheck");
    if(markCheck)visualMark=0;
    if(selfTest&&!diagnostic.open(demo)){emit("error",{{"reason","DirectX 校准窗口不可用"}});return 6;}
    readRate=std::clamp(number(opts,"fps",30),5,60);
    const bool monitor=flag(opts,"monitor")&&!selfTest;
    manual=flag(opts,"manual");if(manual)setStatus(L"手动待命");
    if(monitor)setStatus(L"仅监测 · 无画面");
    overlayMode=std::clamp(number(opts,"overlay",2),0,3);
    corner=std::clamp(number(opts,"corner",0),0,3);
    alpha=std::clamp(number(opts,"alpha",220),90,255);
    fontSize=std::clamp(number(opts,"font",15),12,24);
    const int markKey=std::clamp(number(opts,"markKey",8),1,8)+VK_F1-1;
    const bool speech=flag(opts,"speech")&&!isDemo;
    GameControls controls;
    controls.enabled=!bench&&flag(opts,"controls");
    auto hud=createWindow(false);
    if(hud){SetLayeredWindowAttributes(hud,0,BYTE(alpha),LWA_ALPHA);SetWindowDisplayAffinity(hud,WDA_EXCLUDEFROMCAPTURE);}
    auto bind=[](int id,UINT mod,UINT key){
        if(!RegisterHotKey(nullptr,id,mod|MOD_NOREPEAT,key)){
            emit("conflict",{{"hotkey",id}});
            toast(id==8?L"标记键被占用 · 请在工作台改绑":L"按键冲突 · 详见工作台");
        }
    };
    if(!isDemo&&!RegisterHotKey(nullptr,12,MOD_CONTROL|MOD_ALT|MOD_NOREPEAT,VK_F12)){
        if(RegisterHotKey(nullptr,12,MOD_CONTROL|MOD_ALT|MOD_NOREPEAT,VK_PAUSE))
            emit("degraded",{{"reason","F12 被占用，急停改用 Ctrl + Alt + Pause"}});
        else emit("conflict",{{"hotkey",12}});
    }
    auto setChooser=[&](bool show){
        if(bool(chooser)==show)return;
        chooser=show?1:0;
        for(int i=0;i<8;i++){if(show)bind(21+i,0,'1'+i);else UnregisterHotKey(nullptr,21+i);}
    };
    auto toggleKeys=[&](bool on){
        if(isDemo)return;
        if(on){
            bind(8,0,markKey);bind(9,0,VK_F9);if(!monitor)bind(10,0,VK_F10);bind(11,0,VK_F11);bind(13,MOD_CONTROL,markKey);
            if(controls.enabled)bind(14,MOD_CONTROL|MOD_ALT,VK_F7);
        }else{setChooser(false);for(int i:{8,9,10,11,13,14})UnregisterHotKey(nullptr,i);}
    };
    std::thread(input).detach();
    if((!isDemo||selfTest||bench)&&flag(opts,"measureFrames")){
        const auto code=presentations.open(target.pid,std::filesystem::current_path().filename().wstring(),elapsed());
        emit("frameSource",{{"ready",code==0},{"code",int(code)}});
    }
    O ready{{"pid",double(target.pid)},{"manual",bool(manual)},{"process",utf8(target.name)}};
    if(bench)ready["baseQpc"]=std::chrono::duration<double,std::milli>(born.time_since_epoch()).count();
    emit("ready",std::move(ready));
    std::thread recorder,sampler(sample),voice;
    if(!monitor)recorder=std::thread(capture,opts);
    long long lastPaint=-1000,lastDemo=-1000,chooseAt=0,activeSince=0;
    bool wasActive=false;
    gameqa::MarkerKeys markerKeys;
    const auto testStart=elapsed();
    bool testMarked=false;
    auto mark=[&](std::string category,gameqa::MarkerChange change,bool snapshot,long long at){
        const auto id=change.marker;
        if(!change.priority){
            if(manual&&!snapshot)recordUntil=at+30000;
            if(!monitor)shotAt=at;
        }
        emit(change.priority?"priority":"mark",{{"category",category},{"mark",double(id.at)},{"markId",id.id},
            {"snapshot",snapshot},{"delay",double(std::max(0LL,elapsed()-at))}},at);
        toast(change.priority?L"已提升调查优先级":monitor?L"已记录标记与读数":L"已标记 · 正在保存现场");
    };
    auto press=[&](long long at){
        speaking=false;
        mark("待分类",markerKeys.press(at),false,at);
    };
    gameqa::Marker pendingVoice;
    auto checkHold=[&](long long at,bool down){
        if(!down)speaking=false;
        const auto id=markerKeys.sample(at,down);
        if(!id)return;
        const bool busy=voiceBusy;
        emit("hold",{{"mark",double(id.at)},{"markId",id.id},
            {"state",markCheck?"pending":!speech?"off":busy?"busy":"pending"}},at);
        if(markCheck){pendingVoice=id;return;}
        if(!speech){toast(L"已标记 · 本场未开语音");return;}
        if(busy){toast(L"已标记 · 上一条语音处理中");return;}
        // Only join after the old recognizer has released its resources.
        if(voice.joinable())voice.join();
        voiceBusy=true;speaking=true;
        try{voice=std::thread(dictation,id);}
        catch(...){voiceBusy=false;speaking=false;voiceResult(id,"","unavailable");}
    };
    int fixture=-1;
    long long pressedAt=0;
    bool second=false;
    while(!stopped){
        if(!target.valid()){emit("targetExit");break;}
        auto at=elapsed();
        if(demo&&!selfTest&&at-lastDemo>=32){InvalidateRect(demo,nullptr,FALSE);UpdateWindow(demo);lastDemo=at;}
        bool active=available();
        if(active!=wasActive){
            if(active&&presentations.ready())deliverPresents();
            presentations.focus(active);
            if(!active&&presentations.ready())presentations.flush();
            toggleKeys(active);wasActive=active;
            if(!active){markerKeys.reset();speaking=false;shotAt=-1;}
            else activeSince=at;
            emit("focus",{{"active",active}});
        }
        if(selfTest){
            const auto age=at-testStart;
            if(age>=12000){emit("diagnostic",{{"submitted",diagnostic.submitted},{"start",double(testStart)}});break;}
            if(active&&!testMarked&&age>=5000){testMarked=true;mark("性能",{markerKeys.separate(at)},false,at);}
            if(active&&(age<5000||age>=5350))diagnostic.present();
        }
        // A fixed local calibration route. Drive the real marker handlers
        // without registering keys, reading devices or opening the microphone.
        if(markCheck){
            if(!active){emit("error",{{"reason","标记校准窗口不可用"}});break;}
            if(fixture<59&&at>=testStart+1400+(fixture+1)*600&&at-pressedAt>=550){
                fixture++;pressedAt=at;second=false;press(at);
                visualMark=fixture+1;
                InvalidateRect(demo,nullptr,FALSE);UpdateWindow(demo);lastDemo=at;
            }
            const auto age=at-pressedAt;
            if(fixture>=0){
                if(fixture%3==1&&!second&&age>=140){press(at);second=true;}
                if(markerKeys.down())checkHold(at,age<(fixture%3==2?540:65));
                // Deliberately deliver the result AFTER the next single mark.
                if(pendingVoice&&at-pendingVoice.at>=765){
                    const bool ok=(pendingVoice.id/3)%2==1;
                    voiceResult(pendingVoice,ok?"模拟口述 "+std::to_string(pendingVoice.id)+" · 背包有点卡":"",ok?"text":"empty");
                    pendingVoice={};
                }
                if(fixture==59&&age>=1700){emit("markerDone",{{"start",double(testStart)}});break;}
            }
        }
        if(chooser&&at-chooseAt>7000)setChooser(false);
        MSG message{};
        while(PeekMessageW(&message,nullptr,0,0,PM_REMOVE)){
            if(message.message==WM_HOTKEY){
                const auto key=message.wParam;
                if(key==12){emit("emergency");stopped=true;break;}
                if(isDemo||!active||!available())continue;
                const auto keyAt=gameqa::MarkerKeys::queuedAt(elapsed(),GetTickCount(),message.time);
                if(keyAt+20<activeSince)continue;
                if(key==8){
                    press(keyAt);
                }else if(key==9){setChooser(!chooser);chooseAt=at;}
                else if(key>=21&&key<29&&chooser){mark(utf8(labels[key-21]),{markerKeys.separate(keyAt)},false,keyAt);setChooser(false);}
                else if(key==10)mark("截图",{markerKeys.separate(keyAt)},true,keyAt);
                else if(key==11){overlayMode=(overlayMode+1)%4;emit("overlay",{{"value",overlayMode}});}
                else if(key==13)emit("review");
                else if(key==14)controls.toggle();
            }else{TranslateMessage(&message);DispatchMessageW(&message);}
        }
        if(!isDemo&&markerKeys.down())checkHold(elapsed(),!stopped&&available()&&(GetAsyncKeyState(markKey)&0x8000));
        std::deque<Json> pending;
        {std::lock_guard guard(commands);pending.swap(inbox);}
        for(auto& j:pending){
            auto op=str(j,"op");
            if(op=="pause"){paused=flag(j,"value");markerKeys.reset();speaking=false;shotAt=-1;emit("pause",{{"paused",bool(paused)}});}
            if(op=="overlay")overlayMode=std::clamp(number(j,"value",2),0,3);
            if(op=="shot"&&!monitor){
                if(manual&&!flag(j,"snapshot"))recordUntil=at+30000;
                if(active)shotAt=at;
                toast(L"已标记 · 正在保存现场");
            }
            if(op=="heads"){
                frameLine=to_hstring(str(j,"frame"));queueLine=to_hstring(str(j,"queue"));
                if(!str(j,"hint").empty())toast(std::wstring(to_hstring(str(j,"hint"))));
            }
        }
        if(controls.enabled){
            const auto sampled=elapsed();
            controls.sample(sampled,active&&!stopped&&!paused&&!chooser&&(!manual||recordUntil>=sampled));
        }
        if(hud&&at-lastPaint>=(controls.enabled?50:150)){
            lastPaint=at;
            RECT b{};
            if(isDemo||!active||(!overlayMode&&!chooser)||!GetWindowRect(target.hwnd,&b))ShowWindow(hud,SW_HIDE);
            else{
                int width=fontSize*19,height=18+(fontSize+8)*((chooser?6:overlayMode==3?5:overlayMode==2?4:2)+((at<toastUntil||speaking)?1:0)+(!chooser&&!controlLine.empty()?1:0));
                const auto x=(corner&1)?b.left+18:b.right-width-18,y=(corner&2)?b.bottom-height-18:b.top+18;
                SetWindowPos(hud,HWND_TOPMOST,x,y,width,height,SWP_NOACTIVATE|SWP_SHOWWINDOW);
                InvalidateRect(hud,nullptr,FALSE);
            }
        }
        std::this_thread::sleep_for(15ms);
    }
    stopped=true;speaking=false;toggleKeys(false);if(!isDemo)UnregisterHotKey(nullptr,12);
    if(controls.enabled)controls.sample(elapsed(),false);
    if(hud)DestroyWindow(hud);
    if(recorder.joinable())recorder.join();
    sampler.join();if(voice.joinable())voice.join();
    if(presentations.ready()){presentations.shutdown();deliverPresents();}
    if(bench)costs.flush();
    if(demo)DestroyWindow(demo);
    emit("ended");return 0;
}
}
int wmain(int argc,wchar_t** argv){
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    SetErrorMode(SEM_FAILCRITICALERRORS|SEM_NOGPFAULTERRORBOX|SEM_NOOPENFILEERRORBOX);
    _setmode(_fileno(stdout),_O_BINARY);
    born=Clock::now();
    if(argc==2&&std::wstring_view(argv[1])==L"--qa-scene"){
        try{return benchScene();}catch(...){return 6;}
    }
    if(argc==2&&std::wstring_view(argv[1])==L"--recover-frames"){
        const ULONG rc=gameqa::FrameTrace::recover(std::filesystem::current_path().filename().wstring());
        return rc==ERROR_SUCCESS||rc==ERROR_WMI_INSTANCE_NOT_FOUND?0:5;
    }
    if(argc==2&&std::wstring_view(argv[1])==L"--windows"){
        EnumWindows(collect,0);std::cout<<Json(windows).dump()<<std::endl;return 0;
    }
    Gdiplus::GdiplusStartupInput inputConfig;
    ULONG_PTR cookie=0;Gdiplus::GdiplusStartup(&cookie,&inputConfig,nullptr);
    int rc=3;
    try{
        std::string first;
        if(std::getline(std::cin,first)){born=Clock::now();rc=run(Json::parse(first));}
    }catch(...){emit("error",{{"reason","采集进程无法启动"}});}
    Gdiplus::GdiplusShutdown(cookie);
    // stdin may be blocked in its reader until the coordinator closes its pipe.
    std::cout.flush();ExitProcess(rc);
}
