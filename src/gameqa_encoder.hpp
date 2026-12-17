#pragma once
#include <algorithm>
#include <cstdint>
#include <limits>

namespace gameqa {
// A 1080p BGRA frame occupies almost 8 MiB. During a cold encoder open,
// the usual 48 MiB queue covers only 100 ms at 60 fps. Permit a bounded
// burst when both free physical memory and commit headroom are ample.
// The queue allocates on demand and only one spare frame is retained.
struct EncoderQueue {
    static constexpr std::uint64_t MiB=1024*1024;
    static constexpr std::uint64_t normal=48*MiB;
    static constexpr std::uint64_t limit=256*MiB;
    static constexpr bool fits(unsigned pending,std::uint64_t bytesAfter,std::uint64_t available){
        if(pending<24&&bytesAfter<=normal)return true;
        if(pending>=32||bytesAfter>limit||available<=1024*MiB)return false;
        return bytesAfter<=(available-1024*MiB)/8;
    }
};

// Only the recorder's own post-commit handle counts are comparable. Some
// hardware MFTs retain resources each time a new sink writer is created.
// Use minima of four segments to reject short peaks. A one-off change in
// device or window setup must not itself look like a continuing trend.
class EncoderPolicy {
    using Count=std::uint32_t;
    static constexpr Count none=std::numeric_limits<Count>::max();
    Count minimum=none,baseline=none,previous=none,riseStart=0;
    unsigned samples=0,rises=0,high=0;
    enum class Mode {automatic,pressure,softwareRetry,automaticRetry};
    Mode mode=Mode::automatic;
public:
    bool allowHardware()const{return mode==Mode::automatic||mode==Mode::automaticRetry;}
    const char* name()const{
        switch(mode){
        case Mode::pressure:return "software-pressure";
        case Mode::softwareRetry:return "software-retry";
        case Mode::automaticRetry:return "auto-retry";
        default:return "auto";
        }
    }
    // One retry at open time only. No frame has entered the writer yet.
    bool retryOpen(){
        if(mode==Mode::automatic)mode=Mode::softwareRetry;
        else if(mode==Mode::pressure)mode=Mode::automaticRetry;
        else return false;
        return true;
    }
    void committed(Count handles){
        if(mode!=Mode::automatic||!handles||handles==none)return;
        minimum=std::min(minimum,handles);
        if(++samples<4)return;
        const auto current=minimum;
        samples=0;minimum=none;
        baseline=std::min(baseline,current);
        if(current>previous&&current-previous>=12){
            if(!rises)riseStart=previous;
            ++rises;
        }else rises=0;
        // Slower drift also needs repeated confirmation above the low mark.
        high=current-baseline>=192&&current>previous?high+1:0;
        if((rises>=3&&current-riseStart>=64)||high>=3)mode=Mode::pressure;
        previous=current;
    }
};
}

