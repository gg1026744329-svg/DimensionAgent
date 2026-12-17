#include "../src/ratkin_admission.hpp"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>
#include <future>
#include <iostream>
#include <vector>

using namespace std::chrono_literals;
using dimension::RatkinAdmission;
using Ticket = RatkinAdmission::Ticket;

int main() {
    RatkinAdmission gate;
    Ticket first(gate,"work",1,{});
    assert(first.leader());
    Ticket other(gate,"other",1,{});
    Ticket retry(gate,"work",2,{});
    assert(other.leader() && retry.leader());
    std::stop_source cancel;
    auto wait=[&](std::stop_token stop) {
        Ticket follower(gate,"work",1,stop);
        return follower.leader();
    };
    auto stopped=std::async(std::launch::async,wait,cancel.get_token());
    assert(stopped.wait_for(50ms)==std::future_status::timeout);
    cancel.request_stop();
    assert(stopped.wait_for(1s)==std::future_status::ready && !stopped.get());
    const auto start=std::chrono::steady_clock::now();
    Ticket timeout(gate,"work",1,{},50ms);
    const auto elapsed=std::chrono::steady_clock::now()-start;
    assert(!timeout.leader() && elapsed>=40ms && elapsed<1s);
    std::vector<std::future<bool>> peers;
    for(int i=0;i<12;++i) peers.push_back(std::async(std::launch::async,wait,std::stop_token{}));
    for(auto& peer:peers) assert(peer.wait_for(5ms)==std::future_status::timeout);
    first.release(true);
    for(auto& peer:peers) assert(peer.wait_for(1s)==std::future_status::ready && !peer.get());
    Ticket warm(gate,"work",1,{});
    assert(!warm.leader());
    warm.release(false,402);
    warm.release(true);
    Ticket skipped(gate,"work",1,{});
    assert(skipped.peer_status()==402 && !skipped.leader());
    Ticket slow(gate,"slow",1,{});
    Ticket fast(gate,"slow",1,{},1ms);
    fast.release(false,401);
    slow.release(true);
    Ticket auth(gate,"slow",1,{});
    assert(auth.peer_status()==401);
    Ticket fresh(gate,"slow",2,{});
    assert(fresh.leader() && !fresh.peer_status());
    for (int code : {403,404,429,500}) {
        const auto key=std::to_string(code);
        Ticket rejected(gate,key,1,{});
        rejected.release(false,code);
        Ticket allowed(gate,key,1,{});
        assert(allowed.leader() && !allowed.peer_status());
    }
    std::future<bool> pending;
    try {
        Ticket broken(gate,"error",1,{});
        assert(broken.leader());
        pending=std::async(std::launch::async,[&] {
            Ticket next(gate,"error",1,{});
            return next.leader();
        });
        assert(pending.wait_for(50ms)==std::future_status::timeout);
        throw 1;
    } catch (int) {}
    assert(pending.wait_for(1s)==std::future_status::ready && !pending.get());
    Ticket blocked(gate,"billing",1,{});
    auto peer=std::async(std::launch::async,[&] {
        Ticket next(gate,"billing",1,{});
        return (next.peer_status()==402);
    });
    assert(peer.wait_for(50ms)==std::future_status::timeout);
    blocked.release(false,402);
    assert(peer.get());
    Ticket again(gate,"billing",1,{});
    Ticket new_attempt(gate,"billing",2,{});
    Ticket independent(gate,"different",1,{});
    assert((again.peer_status()==402) && !again.leader());
    assert(new_attempt.leader() && !(new_attempt.peer_status()==402));
    assert(independent.leader() && !(independent.peer_status()==402));
    Ticket recovery(gate,"error",1,{});
    assert(recovery.leader());
    std::cout << "passed: isolation, cancellation, timeout, 12 peers, warm rejection, late success, status filtering, exception recovery\n";
}
