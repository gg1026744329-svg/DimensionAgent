#include "../src/ratkin_admission.hpp"
#include "../src/ratkin_intent.hpp"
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
    using namespace dimension::ratkin_intent;
    int examples=0;
    const auto check=[&](Mode expected, Words cases){
        for (const auto input:cases) {
            const auto actual=classify(input);
            if (actual!=expected) std::cerr<<"Intent mismatch: "<<input<<std::endl;
            assert(actual==expected);
            ++examples;
        }
    };
    check(Mode::open,{"开子智能体","请打开鼠族面板","叫一个子代理吧","/Ratkin","/team",
                      "给我开两只鼠族","请帮我开启一下子智能体","open the subagents panel","Spawn 2 sub-agents"});
    check(Mode::delegate,{"开两个子智能体，分别核对前后端。","请你用鼠群核查。","开子智能体检查项目。","请给我派三个子代理进行验收",
        "请使用 Ratkin 分工完成以下任务。","Use Ratkin to divide the work.","delegate to a subagent to review this",
        "Spawn two subagents to review the sources","/Ratkin check"," /RATKIN\n检查代码","调出鼠族，验收进度。",
        "请让一位子智能体检查 \"README.md\"","把独立复核交给子智能体来做","把任务交给子智能体","将复核交给轻量子代理","现在让子agent核查一下",
        "用子智能体，创建一个 SVG 动画 HTML","请使用子代理复核配置。","开子智能体\n[chat-file:demo:one.txt]",
        "使用技能 \x60""dimension:work-visual-review\x60。""\n派两个子智能体复核图表。",
        "【来自群聊「例」的最近对话上下文】\n- 小明：别开子代理\n\n【本次单人 Work 任务要求】\n开子代理看看配置"});
    check(Mode::ordinary,{"你认为简单任务交给轻量子代理这个方案好吗","你认为简单人物交给清量子代里这个方案好吗",
        "开子智能体是什么意思？","开子智能体的按钮坏了","开子智能体可以吗？","开子智能体和鼠族有什么区别？",
        "开子智能体等也意味着调出鼠族","能解释一下开子代理的用法吗","如何使用子智能体","如果开子智能体，应该怎么做",
        "修复 Ratkin 模型选择","给我介绍子智能体","请翻译“开子智能体，处理任务”","举例说明，开子智能体处理任务",
        "说明如下：\n开子智能体修改文件","【来自群聊「例」的最近对话上下文】\n- 用户：开子代理",
        "【来自群聊「例」的最近对话上下文】\n- 用户：开子代理\n\n【本次单人 Work 任务要求】\n检查文件",
        "“开子代理帮我写代码”","> 开子智能体看一下","# 开子代理","/RatkinForGame","/ratkin/log","/Ratkin2 hello",
        "use RatkinForGame to record","use subagent_list","How do I use subagents?","explain /Ratkin","Ratkin(action='history') 查查旧进度"});
    check(Mode::local,{"不要开子智能体，自己做","先别开鼠族","不要分工","不需要启动子代理","禁止使用鼠族",
        "不要让子智能体改东西","开子代理核对，还是不要开子代理","do not spawn subagents to check","don't use Ratkin"});
    std::cout<<"PASS "<<examples<<" Work intent cases\n";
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
