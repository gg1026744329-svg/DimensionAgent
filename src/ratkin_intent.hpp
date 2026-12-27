#pragma once

#include "dimension/work_skill_selection.hpp"
#include <algorithm>
#include <initializer_list>
#include <string>
#include <string_view>

namespace dimension::ratkin_intent {
using Words = std::initializer_list<std::string_view>;
enum class Mode { ordinary, open, delegate, local };

inline std::string_view trim(std::string_view s) {
    const auto i=s.find_first_not_of(" \t\r\n");
    if (i==s.npos) return {};
    return s.substr(i,s.find_last_not_of(" \t\r\n")-i+1);
}
inline bool take(std::string_view& s, Words words, bool name=false) {
    for (auto word:words) if (s.starts_with(word)) {
        const auto rest=s.substr(word.size());
        // Check the untrimmed boundary: "subagents to..." is a command,
        // "RatkinForGame" and "subagent_list" are other names.
        if (name && !rest.empty() && ((rest.front()>='a' && rest.front()<='z') ||
            rest.front()=='_' || rest.front()=='/')) continue;
        s=trim(rest);
        return true;
    }
    return false;
}
inline bool starts(std::string_view s, Words words) { return take(s,words); }
inline bool contains(std::string_view s, Words words) {
    for (auto word:words) if (s.find(word)!=s.npos) return true;
    return false;
}
inline bool show(Mode m) { return m==Mode::open || m==Mode::delegate; }

inline bool subject(std::string_view& s) {
    take(s,{"一下","出来"});
    take(s,{"至少","最多","另外","新的","the ","some "});
    const auto digits=s.find_first_not_of("0123456789");
    if (digits && digits!=s.npos) s=trim(s.substr(digits));
    else take(s,{"一","两","二","三","四","五","六","七","八","九","十","几","多","a ","an ","one ","two ","three ","four "});
    take(s,{"个","位","名","只","组"});
    take(s,{"独立的","独立","新的","轻量级","轻量","并行的","并行","independent ","parallel ","lightweight "});
    return take(s,{"子智能体","子智能代理","子代理","子助手","子agents","子agent","子 agent","鼠族","鼠群","蜂群",
                 "ratkin","sub-agents","sub-agent","subagents","subagent","sub agents","sub agent"},true);
}

// This is an explicit Work request, not a search of model context, quoted
// records or tools. Leave ambiguous tasks to the ordinary coordinator.
inline Mode classify(std::string_view input,std::string_view* task=nullptr) {
    input=trim(input);
    if (input.starts_with("【来自群聊「")) {
        constexpr std::string_view marker="\n\n【本次单人 Work 任务要求】\n";
        auto split=input.rfind(marker);
        if (split==input.npos) return Mode::ordinary;
        input=trim(input.substr(split+marker.size()));
    }
    while (!take_work_skill(input).empty()) {}
    if (input.empty()) return Mode::ordinary;
    std::string line(input.substr(0,std::min<std::size_t>(1024,input.find_first_of("\n\r"))));
    for (char& c:line) if (c>='A' && c<='Z') c=char(c-'A'+'a');
    auto s=trim(line);
    const bool more=input.size()>line.size();
    if (s=="/team" && !more) return Mode::open;
    if (s=="/ratkin") return more?Mode::delegate:Mode::open;
    if (starts(s,{"/ratkin ","/ratkin\t","/ratkin：","/ratkin:"})) return Mode::delegate;
    if (starts(s,{"#","/","@",">","[","【","'","\"","“","「","《","~","\x60"}) ||
        contains(s,{"原文如下","翻译以下","这句话","这段话","举例说明","用户说","提示词示例","以下内容","原样输出"}))
        return Mode::ordinary;
    Mode result=Mode::ordinary;
    // Only scan a few actual request clauses. Never parse prompt examples
    // following a colon, a code block, an attachment, or a quotation.
    for (int clause=0;clause<5 && !s.empty();++clause) {
        auto at=s.size();
        std::size_t sep=0;
        for (std::string_view p:{"，",",","。","；",";","!","！"}) {
            const auto i=s.find(p);
            if (i<at) {at=i;sep=p.size();}
        }
        auto part=trim(s.substr(0,at));
        if (part.empty()) break;
        const bool next=at<s.size();
        s=trim(s.substr(at+sep));
        const bool quoted=contains(part,{"“","”","「","」","\"","\x60","<",">"});
        if (starts(part,{"怎么","如何","为什么","比如","例如","假如","如果","假设","介绍","请问","你觉得","你认为","what ","how ","why "}) ||
            starts(part,{"“","「","\"","\x60","<",">"})) break;
        for (int n=0;n<5 && take(part,{"搭档","那就","这次","现在","然后","另外","顺便","还是","直接","再","请你","请","麻烦你","麻烦",
                                        "你帮我","帮我","给我","你","please ","then "});++n) {}
        const bool deny=take(part,{"先不用","暂时不要","暂时不用","不需要","先不要","先别","先不","不要再","不用再","别再","不要","无需","禁止","不用","不许","别","不准",
                                   "do not ","don't ","never ","no "});
        take(part,{"先","再","继续","并行","另外"});
        bool assigned=false;
        if (part.starts_with("把") || part.starts_with("将")) {
            const auto pos=part.find("交给");
            if (pos!=part.npos && pos<150 && !contains(part.substr(0,pos),{"不要","不要再","别","不想","不再","用法","例子"})) {
                assigned=pos>std::string_view("把").size();
                part=part.substr(pos);
            }
        }
        const bool action=take(part,{"打开","开启","开","启动","启用","调出","调用","调动","派出","派遣","派","安排","召唤","叫上","叫","唤起",
                                     "使用","用","让","找","交给","分配给","拉起","拉","招募","创建","新增",
                                     "open ","show ","spawn ","start ","use ","launch ","call ","delegate to ","ask ","enable "});
        if ((action || deny) && subject(part)) {
            if (starts(part,{"这个","这种","之后","后没","后会","怎么","是不是","和鼠族","然后呢","有什么区别","是什么意思","是什么","是指","有什么","有哪些","会不会","怎么","为什么","是否","支持吗",
                             "可以吗","好吗","吗","呢","有用吗","有什么用","功能","报错","失败","按钮","接口","时","？","?"}) ||
                (part.starts_with("的") && !part.starts_with("的面板")) ||
                contains(part,{"方案好吗","有什么区别","有什么好处","怎么做","是什么意思","代表什么","意味着","指的是","是否合适"}))
                return Mode::ordinary;
            if (deny) result=Mode::local;
            else {
                if (task && !part.empty()) *task=input.substr(static_cast<std::size_t>(part.data()-line.data()));
                const bool panel=take(part,{"的面板","面板","列表","侧栏","窗口","panel","list"});
                take(part,{"出来","一下"});
                take(part,{"吧","呀","啊","即可","就行","please","."});
                const bool bare=!assigned && part.empty() && s.empty() && !more;
                result=(panel || bare) ? Mode::open : Mode::delegate;
            }
        } else if ((deny && starts(part,{"分工","派工","委派","招人"})) ||
                   starts(part,{"不用分工","取消分工","不要派工","不要分工","别派工","不要委派","只由主会话","主会话自己做",
                                "你自己做","自己完成","自己做","do it yourself","work alone"})) {
            result=Mode::local;
        }
        if (!next || quoted || contains(part,{"：",":","？","?"})) break;
    }
    return result;
}
} // namespace dimension::ratkin_intent
