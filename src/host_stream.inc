// State for one Windows job. The pipe readers never wait on model calls.
// Detailed logs remain bounded by kMaxStreamCaptureBytes in the main runner.
namespace {
struct HostPipeFeed {
    static constexpr std::size_t delta_limit=12*1024;
    static constexpr std::size_t input_limit=64*1024;
    mutable std::mutex mutex;
    std::condition_variable_any ready;
    std::string input, out, err;
    bool interactive=false, close_input=false, shutdown=false, omitted=false, closed=false;
    Json final;

    void append(bool is_err,std::string_view bytes) {
        std::lock_guard guard(mutex);
        auto& buffer=is_err?err:out;
        const auto n=std::min(bytes.size(),delta_limit-buffer.size());
        buffer.append(bytes.substr(0,n));
        if(n<bytes.size())omitted=true;
        ready.notify_all();
    }
    // Keep a split UTF-8 character until the next ReadFile. Decode legacy
    // Windows console streams through the same fallback as host_exec.
    static std::string consume(std::string& buffer,bool flush) {
        auto count=buffer.size();
        if(!flush&&count){
            auto i=count-1;
            while(i>0&&count-i<=4&&(static_cast<unsigned char>(buffer[i])&0xc0U)==0x80U)--i;
            const auto b=static_cast<unsigned char>(buffer[i]);
            const std::size_t n=b>=0xf0&&b<=0xf4?4:b>=0xe0&&b<=0xef?3:b>=0xc2&&b<=0xdf?2:1;
            if(count-i<n)count=i;
        }
        auto data=decode_output(std::string_view(buffer).substr(0,count),false);
        buffer.erase(0,count);
        return data;
    }
    void write_input(HANDLE pipe, bool& failed, std::stop_token stop) {
        for(;;) {
            std::string next;
            {
                std::unique_lock lk(mutex);
                ready.wait(lk,stop,[&]{return shutdown||close_input||!input.empty();});
                if(stop.stop_requested()||shutdown||input.empty())break;
                next.swap(input);
            }
            std::size_t i=0;
            while(i<next.size()){
                DWORD sent=0;
                if(!WriteFile(pipe,next.data()+i,static_cast<DWORD>(next.size()-i),&sent,nullptr)||!sent){
                    failed=true;
                    std::lock_guard guard(mutex);
                    close_input=true;
                    return;
                }
                i+=sent;
            }
        }
    }
};
} // namespace
