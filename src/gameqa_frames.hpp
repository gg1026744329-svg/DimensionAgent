#pragma once
// The OS filters the real-time DXGI stream by process and event IDs.
// Only successful Present start times leave this reader. Never persist addresses.
#include <windows.h>
#include <evntrace.h>
#include <evntcons.h>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace gameqa {
class FrameTrace final {
    inline static constexpr GUID dxgi{0xca11c036,0x0102,0x4a2d,{0xa6,0xad,0xf0,0x3c,0xfe,0xd5,0xd3,0xc9}};
    struct Properties {
        EVENT_TRACE_PROPERTIES p{};
        wchar_t name[128]{};
        Properties(){
            p.Wnode.BufferSize=sizeof(Properties);p.Wnode.Flags=WNODE_FLAG_TRACED_GUID;
            p.Wnode.ClientContext=1;p.BufferSize=16;p.MinimumBuffers=3;p.MaximumBuffers=12;
            p.FlushTimer=1;p.LogFileMode=EVENT_TRACE_REAL_TIME_MODE|EVENT_TRACE_NO_PER_PROCESSOR_BUFFERING;
            p.LoggerNameOffset=sizeof(EVENT_TRACE_PROPERTIES);
        }
    };
    TRACEHANDLE id=0,reader=INVALID_PROCESSTRACE_HANDLE;
    std::thread pump;
    std::wstring name;
    DWORD pid=0;
    struct Start{LONGLONG at;uint64_t chain;USHORT expected;};
    std::map<DWORD,Start> pending;
    std::map<uint64_t,std::vector<LONGLONG>> completed;
    std::mutex lock,flushLock;
    LONGLONG origin=0,frequency=0,gate=0,until=0;
    uint64_t primary=0;
    bool overflow=false;
    ULONG lost=0;
    static LONGLONG ticks(){LARGE_INTEGER q{};QueryPerformanceCounter(&q);return q.QuadPart;}
    static std::wstring logger(const std::wstring& key){
        if(key.size()!=36||key.find_first_not_of(L"0123456789abcdef-")!=std::wstring::npos)return {};
        return L"DimensionAgent.RatkinQA-"+key;
    }
    static void WINAPI observe(EVENT_RECORD* row) noexcept {
        auto& self=*static_cast<FrameTrace*>(row->UserContext);
        auto& h=row->EventHeader;
        if(h.ProcessId!=self.pid||h.ProviderId!=dxgi||!row->UserData)return;
        try{
            std::lock_guard guard(self.lock);
            if(!self.gate||h.TimeStamp.QuadPart<self.gate||
               (self.until&&h.TimeStamp.QuadPart>=self.until))return;
            auto code=h.EventDescriptor.Id;
            if(code==42||code==55){
                self.pending.erase(h.ThreadId);
                auto bytes=(h.Flags&EVENT_HEADER_FLAG_32_BIT_HEADER)?4u:8u;
                if(row->UserDataLength<bytes+4||self.pending.size()>=128)return;
                uint64_t chain=0;DWORD flags=0;
                std::memcpy(&chain,row->UserData,bytes);
                std::memcpy(&flags,static_cast<const char*>(row->UserData)+bytes,4);
                if(!chain||(flags&1))return; // DXGI_PRESENT_TEST
                self.pending[h.ThreadId]={h.TimeStamp.QuadPart,chain,static_cast<USHORT>(code+1)};
            }else if(code==43||code==56){
                auto pos=self.pending.find(h.ThreadId);
                if(pos==self.pending.end())return;
                const auto start=pos->second;self.pending.erase(pos);
                if(start.expected!=code||row->UserDataLength<4)return;
                DWORD status=0;std::memcpy(&status,row->UserData,4);
                if(status!=ERROR_SUCCESS)return; // Includes occlusion and failed presents.
                if(self.completed.size()>=64&&!self.completed.count(start.chain)){self.overflow=true;return;}
                auto& batch=self.completed[start.chain];
                if(batch.size()>=8192){self.overflow=true;return;}
                batch.push_back(start.at);
            }
        }catch(...){/* ETW callbacks must not throw across the OS boundary. */}
    }
    ULONG fail(ULONG status){shutdown();return status;}
  public:
    struct Batch {
        std::vector<double> milliseconds;
        bool reset=false,multiple=false,dropped=false;
    };
    static ULONG recover(const std::wstring& key){
        auto label=logger(key);
        if(label.empty())return ERROR_INVALID_NAME;
        Properties opt;
        return ControlTraceW(0,label.c_str(),&opt.p,EVENT_TRACE_CONTROL_STOP);
    }
    ULONG open(DWORD process,const std::wstring& key,LONGLONG elapsedMs){
        pid=process;name=logger(key);
        if(!pid||name.empty()||id)return ERROR_INVALID_PARAMETER;
        LARGE_INTEGER hz{};if(!QueryPerformanceFrequency(&hz))return ERROR_NOT_SUPPORTED;
        frequency=hz.QuadPart;origin=ticks()-elapsedMs*frequency/1000;
        Properties opt;
        auto code=StartTraceW(&id,name.c_str(),&opt.p);
        if(code){id=0;return code;}
        EVENT_TRACE_LOGFILEW file{};file.LoggerName=name.data();
        file.ProcessTraceMode=PROCESS_TRACE_MODE_REAL_TIME|PROCESS_TRACE_MODE_EVENT_RECORD|PROCESS_TRACE_MODE_RAW_TIMESTAMP;
        file.Context=this;file.EventRecordCallback=observe;
        reader=OpenTraceW(&file);
        if(reader==INVALID_PROCESSTRACE_HANDLE)return fail(GetLastError());
        struct Ids {BOOLEAN include;UCHAR pad;USHORT count;USHORT list[4];} ids{TRUE,0,4,{42,43,55,56}};
        EVENT_FILTER_DESCRIPTOR filters[2]={{reinterpret_cast<ULONGLONG>(&pid),sizeof(pid),EVENT_FILTER_TYPE_PID},
            {reinterpret_cast<ULONGLONG>(&ids),sizeof(ids),EVENT_FILTER_TYPE_EVENT_ID}};
        ENABLE_TRACE_PARAMETERS flags{};flags.Version=ENABLE_TRACE_PARAMETERS_VERSION_2;
        flags.FilterDescCount=2;flags.EnableFilterDesc=filters;
        code=EnableTraceEx2(id,&dxgi,EVENT_CONTROL_CODE_ENABLE_PROVIDER,TRACE_LEVEL_INFORMATION,2,0,1000,&flags);
        if(code)return fail(code);
        try{pump=std::thread([this]{TRACEHANDLE h=reader;ProcessTrace(&h,1,nullptr,nullptr);});}
        catch(...){return fail(ERROR_NOT_ENOUGH_MEMORY);}
        return ERROR_SUCCESS;
    }
    bool ready()const{return id!=0;}
    void focus(bool on){
        if(!id)return;
        std::lock_guard guard(lock);
        // Keep already submitted events while ETW drains on focus loss.
        // The timestamp boundary also excludes buffered background activity.
        if(!on){until=ticks();return;}
        gate=ticks();until=0;
        pending.clear();completed.clear();primary=0;
    }
    void flush(){
        if(!id)return;
        std::lock_guard serialize(flushLock);
        Properties opt;
        const auto result=FlushTraceW(id,nullptr,&opt.p);
        if(result!=ERROR_SUCCESS||opt.p.EventsLost!=lost){
            std::lock_guard guard(lock);
            overflow=true;lost=opt.p.EventsLost;
        }
    }
    Batch drain(){
        std::lock_guard guard(lock);
        Batch out;
        if(overflow){out.dropped=true;overflow=false;primary=0;completed.clear();return out;}
        auto chosen=completed.end();
        for(auto it=completed.begin();it!=completed.end();++it){
            if(chosen==completed.end()||it->second.size()>chosen->second.size()||
               (it->second.size()==chosen->second.size()&&it->first==primary))chosen=it;
        }
        if(chosen!=completed.end()){
            out.reset=chosen->first!=primary;primary=chosen->first;
            out.multiple=completed.size()>1;
            auto& times=chosen->second;
            std::sort(times.begin(),times.end());
            for(auto v:times)out.milliseconds.push_back((v-origin)*1000.0/frequency);
        }
        completed.clear();
        return out;
    }
    void shutdown()noexcept{
        if(id){
            Properties opt;
            const auto result=ControlTraceW(id,nullptr,&opt.p,EVENT_TRACE_CONTROL_STOP);
            id=0;
            if(!result&&pump.joinable())pump.join();
        }
        if(reader!=INVALID_PROCESSTRACE_HANDLE){CloseTrace(reader);reader=INVALID_PROCESSTRACE_HANDLE;}
        if(pump.joinable())pump.join();
    }
    ~FrameTrace(){shutdown();}
};
} // namespace gameqa

