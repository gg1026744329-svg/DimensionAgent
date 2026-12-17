#include "gameqa_encoder.hpp"
#include <iostream>
#include <stdexcept>
#include <string_view>
using gameqa::EncoderPolicy;
int main(){
    int checks=0;
    auto check=[&](bool condition,const char* detail){
        if(!condition)throw std::runtime_error(detail);
        ++checks;
    };
    EncoderPolicy stable,fast,slow,cold;
    for(int i=0;i<6000;i++){
        stable.committed(800+i%7+(i%13?0:400));
        stable.committed(0);
    }
    check(stable.allowHardware(),"stable or isolated spikes");
    for(int i=0;i<120;i++)stable.committed(1130);
    check(stable.allowHardware(),"stable window after resize");
    for(int i=0;i<15;i++)fast.committed(921+8*i);
    check(fast.allowHardware(),"do not switch before sufficient evidence");
    fast.committed(1041);
    check(!fast.allowHardware()&&std::string_view(fast.name())=="software-pressure","continuous growth");
    for(int i=0;i<400;i++)fast.committed(811);
    check(!fast.allowHardware(),"no oscillation after recovery");
    check(fast.retryOpen()&&fast.allowHardware()&&std::string_view(fast.name())=="auto-retry","compatibility retry");
    check(!fast.retryOpen(),"no retry loop");
    for(int i=0;i<220;i++)slow.committed(900+i);
    check(!slow.allowHardware(),"slow growth");
    check(cold.retryOpen()&&!cold.allowHardware()&&std::string_view(cold.name())=="software-retry","hardware open failure");
    check(!cold.retryOpen(),"second failure stops retry");
    using Q=gameqa::EncoderQueue;
    constexpr auto frame=1920ULL*1080*4;
    check(Q::fits(5,6*frame,0),"original six-frame budget even without telemetry");
    check(!Q::fits(6,7*frame,0),"no memory reading");
    check(!Q::fits(6,7*frame,1024*Q::MiB),"keep last GiB");
    check(!Q::fits(19,20*frame,2048*Q::MiB),"moderate pressure");
    check(Q::fits(15,16*frame,2048*Q::MiB),"moderate pressure shorter queue");
    check(Q::fits(31,32*frame,3072*Q::MiB),"cold 1080p encoder");
    check(!Q::fits(32,33*frame,8192*Q::MiB),"absolute frame limit");
    check(!Q::fits(4,257*Q::MiB,8192*Q::MiB),"absolute byte limit");
    std::cout<<"PASS "<<checks<<" encoder checks\n";
}

