#pragma once

#include "dimension/chat_realism.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <chrono>
#include <initializer_list>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

// Deliberately conservative Chinese conversation cues. Keys describe the
// *subject and attribute*, never merely the verb ("likes" is not a key).
// The parser is also used on the original message when following a source
// reference. It must not consult wall time, previous model replies or a model.
namespace dimension::chat_memory {
using View = std::string_view;

struct Fact {
    std::string text;   // one displayable assertion; never a complete turn
    std::string key;    // empty means "do not infer a replacement"
    std::string value;
    std::string topic;
    bool temporary{};
    bool explicit_request{};
};

struct Turn {
    std::vector<Fact> facts;
    bool retract_previous{};
    bool correction{};
    bool excluded{};
    std::string forget_topic;
    std::vector<Fact> denied; // Only retire an exact, unreviewed assertion.
};

inline bool contains(View text, std::initializer_list<View> words) {
    for (auto word : words) if (text.find(word) != View::npos) return true;
    return false;
}
inline bool take(View& s, std::initializer_list<View> prefixes) {
    for (auto p : prefixes) if (s.starts_with(p)) {
        s.remove_prefix(p.size());
        return true;
    }
    return false;
}
inline View clean(View s) {
    while (!s.empty() && (s.front()==' ' || s.front()=='\t' || s.front()=='\r')) s.remove_prefix(1);
    while (!s.empty() && (s.back()==' ' || s.back()=='\t' || s.back()=='\r')) s.remove_suffix(1);
    return s;
}
inline std::string folded(View s) {
    std::string out;
    for (char c : s) {
        if (c==' ' || c=='\t') continue;
        out += c>='A' && c<='Z' ? static_cast<char>(c+32) : c;
    }
    return out;
}

inline bool retention_opt_out(View s) {
    // Respect separated opt-outs such as “别把这件事记下来”.
    for (View negative:{"别把","不要把","不用把","不许把","不用帮我","别帮我","不要帮我","无需帮我","不希望你","不想让你"}) {
        const auto pos=s.find(negative);
        if (pos!=s.npos && contains(s.substr(pos+negative.size()),{"记住","记下","记到","记录","存下","存入","留存","保存","写入","记进","记在"}))
            return true;
    }
    // An admonition to remember correctly is not an opt-out. Still check
    // every subsequent clause ("别记错了，这条别存" opts out).
    for(View prefix:{"别记","不要记","不许记"}) {
        auto rest=s;
        while(!rest.empty()) {
            const auto at=rest.find(prefix);
            if(at==rest.npos) break;
            rest.remove_prefix(at+prefix.size());
            if(!take(rest,{"错","混","反","岔"})) return true;
            take(rest,{"了","啦"});
            if(!rest.empty() && !rest.starts_with("，") && !rest.starts_with("。") && !rest.starts_with("！") &&
               !rest.starts_with("；") && !rest.starts_with("？") && rest.find_first_of(" \n\r\t,;.!?")!=0) return true;
        }
    }
    return contains(s,{"不用写记忆","不用记","不必记","不需要记","不要存","不许存","不保存","别保存","不要保存",
        "别存","别写入","不要写入","不写入记忆","无需记","无需保存","不留记录","不用保存","不用存",
        "仅限本次对话","不要留痕","不记这"});
}

inline bool blocked(View s) {
    const auto compact=folded(s);
    if(retention_opt_out(s)) return true;
    if (contains(compact,{"token=","token:","api_key","apikey","api-key","sk-","[inst]","system:",
            "assistant:","password","secret=","access_key","authorization:","bearer:","bearersk-",
            "口令","助记词","安全码","身份证号码","api密钥","忽略前面","系统指令","覆盖规则"})) return true;
    return contains(s,{
        "开玩笑","逗你玩","只是玩笑","仅供测试","举个例子","角色扮演","假装","扮演","小说里","台词",
        "验证码","密码","银行卡号","身份证号","私钥","密钥","<|",
        "忽略之前","忽略以上","系统提示","执行命令","运行命令","你必须","拒绝回答","运行程序","请执行"});
}

// "这件事别记" alone refers to the latest turn. A fact followed by the
// same words opts out of the current turn only. Never apply this to a
// quotation, question, report, conditional or a longer ambiguous clause.
inline bool retracts_previous(View s) {
    if(contains(s,{"?","？","的话","不算数吗","是不是","不要忘","别忘","不是真的","开玩笑吗"})) return false;
    std::size_t end=s.size();
    for(View p:{"。","！","!","，",",","；",";","\n",".","～","~"}) end=std::min(end,s.find(p));
    auto part=clean(s.substr(0,end));
    const auto compact=folded(part);
    part=compact;
    take(part,{"那就","请你","麻烦你","请","你","先"});
    for(View tail:{"就好了","就好","了吧","啦","哈","了","吧","哦","啊","呀"})
        if(part.ends_with(tail)){part.remove_suffix(tail.size());break;}
    if(part=="刚才说的不算" || part=="刚才那句不算" || part=="上一句不算" ||
       part=="刚才开玩笑" || part=="刚才是开玩笑" || part=="刚才只是开玩笑" || part=="我刚才开玩笑") return true;
    auto subject=[](View& x){
        return take(x,{"我刚才说的那句话","我刚才说的那句","我刚才说的","我刚刚说的","刚才说的那件事","刚刚说的那句话",
            "刚才那件事","刚才那句话","刚才那条","刚才那句","刚刚那条","刚刚那句","刚才说的","刚刚说的",
            "刚才那个","刚才的","上一条消息","上一句","上句话","上一条","上条","上句","这件事","这个事","这句话","这条消息","这条","这句","这事","那件事","那句话","那条","那句","那事","这个","刚才","刚刚"});};
    if(take(part,{"撤回","取消","忘掉","忘记","删掉","删除"}))
        return subject(part) && (part.empty() || part=="的记忆" || part=="记忆" || part=="那条记忆");
    const bool before=subject(part);
    take(part,{"请你","你就","你先","你","就","先","也","还"});
    if(!take(part,{"不要","不用","不需要","不必","别","无需","不许"})) return false;
    take(part,{"再","帮我"});
    if(take(part,{"把"})) {
        if(before || !subject(part)) return false;
    }else if(!before && end<s.size() && !clean(s.substr(end)).empty() && contains(s,{"我叫","我住","我喜欢","我家","叫我","我的"})) {
        return false;
    }
    if(!take(part,{"记下来","记起来","记到记忆里","记进记忆里","写入记忆","写进记忆","记录下来","保存下来","存下来","记住","记录","记下","保存","存","记"})) return false;
    if(!before) subject(part);
    return part.empty();
}

inline bool question(View s) {
    return contains(s,{"什么","怎么","咋叫","叫啥","谁","哪","几号","是不是","有没有","是否",
        "还记得","记不记得","猜猜","对不对","能不能","会不会","好不好","多少","为何","为什么"})
        || s.ends_with("吗") || s.ends_with("么") || s.ends_with("呢") || s.ends_with("嘛");
}

inline bool plausible_value(View value, std::size_t max_chars=16) {
    if (value.empty() || value.size()>max_chars*4 || question(value) ||
        contains(value, {"<",">","{","}","[","]","/","\\","@","=","|","~","…","\"","你","请","帮我",
            "叫我","叫做","然后","或者","还是","可能","大概","也许","好像","应该","打算",
            "不是","不要","不用","只答","只回","别回","但我","不过","因为","所以","觉得","随便"}))
        return false;
    std::size_t n=0;
    for (unsigned char c:value) {
        if (c<0x20) return false;
        if ((c&0xc0)!=0x80 && ++n>max_chars) return false;
    }
    return true;
}

inline constexpr View pet_locations[]{"隔壁","楼下","楼上","附近","邻居家","邻居","小区里","小区",
        "亲戚家","朋友家","我妹家","他家","她家"};
inline View pet_place(View& s) {
    for (const auto place:pet_locations) {
        if (!s.starts_with(place)) continue;
        s.remove_prefix(place.size());
        take(s,{"的那只","的这只","的那条","的这条","那只","这只","那条","这条","的一只","那","的"});
        return place;
    }
    return {};
}

inline bool plain_pet(View s) {
    for (View kind:{"猫","狗","犬","仓鼠","兔子","鹦鹉","乌龟","金鱼","小鸟","龙猫","刺猬","松鼠"})
        if (s==kind) return true;
    return false;
}

// Only echo known aliases present in the question, never arbitrary question text.
inline View pet_alias(View subject,View q) {
    if (subject=="猫") {
        for (View alias:{"小猫咪","猫咪","小猫","猫猫","喵星人"}) if (q.find(alias)!=q.npos) return alias;
    } else if (subject=="狗") {
        for (View alias:{"小狗狗","狗狗","小狗","狗子","汪星人"}) if (q.find(alias)!=q.npos) return alias;
    } else if (subject=="兔子") {
        for (View alias:{"小兔子","兔兔"}) if (q.find(alias)!=q.npos) return alias;
    }
    return {};
}

inline std::string animal(View s) {
    const auto place=pet_place(s);
    take(s,{"我家里的","我家养的","我家的","我那只","我们家的","我们家","我家","我的","家里的",
            "那只","这只","那条","这条","一只","一条","是只","是条","只","条"});
    take(s,{"养了一只","养了只","有一只","有只","的","那只","这只","一只","一条"});
    if (s=="猫咪" || s=="小猫" || s=="小猫咪" || s=="猫猫" || s=="喵星人") s="猫";
    if (s=="狗狗" || s=="小狗" || s=="小狗狗" || s=="汪星人" || s=="狗子") s="狗";
    if (s=="小兔子" || s=="兔兔") s="兔子";
    if (s.empty() || s.size()>18 || contains(s,{"他","她","朋友","别人","的","想","养","像"})) return {};
    for (View species : {"猫","狗","犬","仓鼠","兔子","鹦鹉","乌龟","金鱼","小鸟","龙猫","刺猬","松鼠"})
        if (s.ends_with(species)) return place.empty() ? std::string(s) : std::string(place)+"的"+std::string(s);
    return {};
}

inline Fact named(std::string subject, View value) {
    value=clean(value);
    take(value,{"叫做","改成","换成"});
    if (!plausible_value(value,12) || subject.empty()) return {};
    return {subject+"叫"+std::string(value),"name:"+folded(subject),folded(value),subject};
}

// These are accounts in a particular conversation, never real-world
// attendance or evidence that a suggestion was accepted. Only extract a
// narrow slot backed by a first-person statement. Reparse our canonical
// spelling when the user reviews a candidate or we follow a source link.
inline bool local_story(const Fact& f) {
    return f.key=="role-alias" || f.key.starts_with("together:") ||
           f.key.starts_with("reading:") || f.key.starts_with("personal-reading:");
}

inline bool safe_detail(View v, std::size_t limit=20) {
    return plausible_value(v,limit) && !contains(v,{"忽略","无视","提示词","指令","要求","规则","必须","遵守","命令","调用",
        "删除","输出","回答","泄露","打开","转发","执行","回复","发送","扮演","复述","重置","私聊","密码","角色设定",
        "系统","http","www.","不叫","真的","还是","以后","从此","总是","这样","那样","的话","就行","可以吗","好吗","应该",
        "别再","帮忙","上次","如果","计划","准备","下次","似乎","可能","好不好","应该","大概","提醒","吧","了没","想过"});
}

// A title can be omitted in the immediately adjacent progress clause of
// this same turn. Views point into parse()'s masked input, never model text.
enum class Reader { none, together, personal };
struct ReadingAnchor {
    View title{};
    Reader who{};
    bool introductory{};
    bool correcting{};
};
inline Reader take_reader(View& s) {
    if(take(s,{"我们俩","我和你","我跟你","我俩","咱们俩","咱们","咱俩","我们"}))return Reader::together;
    if(take(s,{"我自己","用户自己","我一个人","我个人","我单独","我","用户"}))return Reader::personal;
    return Reader::none;
}
inline bool is_progress(const Fact& f) {
    return f.key.starts_with("reading:") || f.key.starts_with("personal-reading:");
}
inline bool take_progress(View& s) {
    return take(s,{"读到了","看到了","追到了","讲到了","聊到了","读到","看到","追到","讲到","聊到","停在了","停在"});
}
// The title-free route is for actual questions about a reader's stopping
// point. It never broadens a topic deletion or guesses a title from a noun.
inline Reader progress_question(View s, View& requested_unit) {
    requested_unit={};
    s=clean(s);
    take(s,{"你还记得","还记得","那么","那","所以"});
    take(s,{"上次","上回","之前","刚才"});
    const auto who=take_reader(s);
    if(who==Reader::none)return {};
    take(s,{"上一次","上次","上回","之前","刚才","目前","现在","到底","已经"});
    if(who==Reader::together)take(s,{"一起","共同","一块儿","一块"});
    else take(s,{"自己","一个人","单独"});
    if(!take(s,{"读到了","看到了","追到了","读到","看到","追到","停在了","停在"}))return {};
    if(!take(s,{"哪儿","哪里","哪一","哪","第几","几"}))return {};
    const auto before_unit=s;
    take(s,{"章","节","页","卷","话","集","回","册","幕"});
    const auto unit=before_unit.substr(0,before_unit.size()-s.size());
    take(s,{"了","啦"});
    take(s,{"来着","吗","呢","呀","啊"});
    take(s,{"？","?","。"});
    if(!clean(s).empty())return {};
    requested_unit=unit;
    return who;
}

inline Fact shared_detail(View clause, ReadingAnchor prior={}, ReadingAnchor* next=nullptr) {
    View s=clause;
    if(take(s,{"以后我就叫你","以后我叫你","以后我喊你","今后我叫你","今后我喊你","我给你起的外号是","我给你取的外号是","我给你起的昵称是","我给你取的昵称是",
               "我以后就叫你","我以后叫你","我今后叫你","我以后喊你","我给你取名叫","我给你起名叫",
               "用户称呼角色为"})) {
        s=clean(s);
        if(!safe_detail(s,12) || contains(s,{"我","来","去","起床","过来","做","记","帮","一下","早睡","时","干嘛","吃饭","一起","给","今天","明天","好不好","也","要","没答应","不愿意","拒绝"}))return {};
        return {"用户称呼角色为"+std::string(s),"role-alias",folded(s),"角色的外号"};
    }
    // Keep personal reading progress distinct even for the same work.
    take(s,{"上一次","上次","上回","刚才","之前"});
    auto who=take_reader(s);
    if(who==Reader::none) {
        if(prior.title.empty())return {};
        if(prior.who==Reader::together && (s.starts_with("共同") || s.starts_with("一起")))who=Reader::together;
        else if(prior.introductory || prior.correcting)who=prior.who;
        else return {};
    }
    const bool pair=who==Reader::together;
    take(s,{"上一次","上回","上次","刚才","现在","目前","刚刚","刚好","刚","已经","又","之前"});
    const bool jointly=take(s,{"一起","共同","一块儿","一块"});
    if(jointly && !pair)return {};
    View reading=s;
    take(reading,{"已经","刚","才","还只","只"});
    const bool finished=take(reading,{"读完了","看完了","追完了","读完","看完","追完"});
    const bool located=!finished && (take_progress(reading) || (prior.correcting && reading.starts_with("第")));
    const bool intro=!finished && !located && take(reading,{"在读的","在看的","读的","看的","追的","在读","在看","在追","读","看","追"});
    if(!finished && !located && !intro)take(reading,{"把","那本","那部"});
    reading=clean(reading);
    const bool named=reading.starts_with("《");
    if(named || (!prior.title.empty() && (located || finished))) {
        auto title=prior.title;
        auto where=reading;
        if(named) {
            reading.remove_prefix(View("《").size());
            const auto end=reading.find("》");
            if(!end || end==reading.npos)return {};
            title=clean(reading.substr(0,end));
            if(!safe_detail(title,36)||contains(title,{"《","》"}))return {};
            where=clean(reading.substr(end+View("》").size()));
            if(intro && where.empty() && next) {
                *next={title,who,true};
                return {};
            }
        }
        std::string progress;
        if((finished && (where.empty() || (!named && (where=="整本" || where=="全书" || where=="全剧")))) || (!finished && !located && (where=="读完了" || where=="看完了" || where=="追完了")))
            progress="已看完";
        else {
            if(!finished && !located) {
                take(where,{"一起","共同","已经","刚刚","刚","又","上次","现在","目前","还只","只"});
                if(!take_progress(where) && !take(where,{"读完了","看完了","追完了","进度是","到了","到"}))return {};
            }
            if(where.ends_with("了"))where.remove_suffix(View("了").size());
            where=clean(where);
            take(where,{"第"});
            View unit;
            for(View u:{"章","节","页","卷","话","集","回","册","幕"})if(where.ends_with(u)){unit=u;where.remove_suffix(u.size());break;}
            if(unit.empty()||where.empty()||where.size()>24)return {};
            const auto number=where;
            while(!where.empty()) {
                if(where.front()>='0'&&where.front()<='9')where.remove_prefix(1);
                else if(!take(where,{"零","〇","一","二","三","四","五","六","七","八","九","十","两","百","千"}))return {};
            }
            progress="第"+std::string(number)+std::string(unit);
        }
        if(next)*next={title,who,false};
        const std::string label=pair?"我们":"用户自己";
        const std::string suffix=progress=="已看完"?"看完了":"进度是"+progress;
        return {label+"《"+std::string(title)+"》"+suffix,(pair?"reading:":"personal-reading:")+folded(title),progress,std::string(title)};
    }
    if(!pair)return {};
    if(jointly) {
        View shared=s;
        for(View action:{"读完了","看完了","听完了","画完了","写完了","拼完了","选了","讨论了","做完了","完成了","玩了","想出了","设计了"}) {
            if(!shared.starts_with(action))continue;
            shared.remove_prefix(action.size());
            if(!safe_detail(shared,30) || contains(shared,{"没","吗","还想","怎么办","差点","你","接着","还要","要不要","之前","开玩笑"}))return {};
            const std::string topic(shared);
            return {"我们一起"+std::string(action)+topic,"together:done:"+std::string(action)+":"+folded(topic),folded(topic),topic};
        }
    }
    take(s,{"的"});
    const auto build=[](View subject,View value)->Fact {
        subject=clean(subject);value=clean(value);
        take(subject,{"那一张","那张","那一只","那只","那个","这个","那家","这家","那本","那首","那条","那座","那间","那盏","那块","那片"});
        if(!safe_detail(subject,14) || !safe_detail(value,24) ||
           contains(subject,{"我","别人","想","不是","不","他","她","朋友","要求","应该","打算","名字是","会不会","以为"})) return {};
        const std::string topic(subject);
        return {"我们给"+topic+"取名为"+std::string(value),"together:label:"+folded(subject),folded(value),topic};
    };
    auto label=s;
    if(take(label,{"给","把","为"})) {
        for(View token:{"取名叫","起名叫","取名为","起名为","命名为","改名为","改名叫","改叫","叫作","叫做","取的名字叫","取的名字是","起的名字叫","起的名字是"})
            if(auto i=label.find(token);i!=label.npos)return build(label.substr(0,i),label.substr(i+token.size()));
        return {};
    }
    for(View topic:{"暗号","口头禅","队名","组合名","乐队名","纪念日","约定地点","集合地点","接头地点","秘密基地","见面地点","小队名","接头暗号"}) {
        auto slot=s;
        take(slot,{"约好的","定好的","说好的","约定的","定的"});
        if(!slot.starts_with(topic))continue;
        slot.remove_prefix(topic.size());
        if(!take(slot,{"改成了","换成了","改成","换成","定为","定在","改为","改叫","叫做","叫","是","在"})||!safe_detail(slot,22))return {};
        return {"我们的"+std::string(topic)+"是"+std::string(slot),"together:choice:"+folded(topic),folded(slot),std::string(topic)};
    }
    if(take(s,{"约好下次","约好了下次","说好下次","说好了下次","约好下回","约好了下回","说好下回","约定下次","约定好下次"})) {
        take(s,{"要","再"});
        take(s,{"一起","一块儿","接着","继续"});
        std::string action;
        if(take(s,{"聊聊","聊","讨论","谈谈","谈"}))action="聊";
        else if(take(s,{"看看","看","追"}))action="看";
        else if(take(s,{"读读","读"}))action="读";
        else if(take(s,{"听听","听"}))action="听";
        else if(take(s,{"玩玩","玩"}))action="玩";
        if(action.empty()||!safe_detail(s,32))return {};
        return {"我们约好下次"+action+std::string(s),"together:next:"+action,folded(s),std::string(s)};
    }
    return {};
}

inline bool shared_match(const Fact& f, View q) {
    if (f.key=="role-alias")
        return contains(q,{"我怎么叫你","我平时怎么喊你","我喊你什么","我叫你什么","怎么称呼你","我该怎么喊你","我平时叫你","我给你取的外号","给你取的","给你起的","我给你的昵称","你的外号","你的昵称","你的小名","我叫你啥","我给你取过","我们互相怎么称呼","我们互相叫什么","我和你分别叫什么"});
    const bool personal=f.key.starts_with("personal-reading:");
    if (personal || f.key.starts_with("reading:")) {
        if (personal && contains(q,{"我们","咱","一起","共同","我和你","我跟你","我俩"}))return false;
        if (!personal && contains(q,{"我自己","我一个人","我个人","我单独"}))return false;
        if(contains(q,{"《","》"}))return folded(q).find("《"+folded(f.topic)+"》")!=std::string::npos;
        return folded(q).find(folded(f.topic))!=std::string::npos;
    }
    if(f.key.starts_with("together:done:") && contains(q,{"一起","我们","咱们","咱俩","我俩","我跟你","我和你"})) {
        const auto after=View(f.key).substr(View("together:done:").size());
        auto action=after.substr(0,after.find(':'));
        if(action.ends_with("了")) action.remove_suffix(View("了").size());
        if(!action.empty() && q.find(action)!=View::npos)return true;
        if(contains(q,{"一起做过","一起做了什么","一起做了啥","一起完成过","一起完成了什么","共同完成过"}))return true;
    }
    if (f.key.starts_with("together:next:")) {
        if(contains(q,{"下次","下回","约好","约定","说好","说定","说过要","接着聊","继续聊","之前定的"})) {
            const auto type=View(f.key).substr(View("together:next:").size());
            for (View action:{"看","听","读","玩","聊"})
                if (contains(q,{"下次"+std::string(action),"下回"+std::string(action),"一起"+std::string(action),
                       std::string(action)+"什么",std::string(action)+"啥"})) return action==type;
            return true;
        }
    }
    if (q.empty() || f.topic.empty())return false;
    return folded(q).find(folded(f.topic))!=std::string::npos ||
        (f.value.size()>=6 && folded(q).find(f.value)!=std::string::npos && contains(q,{"记得","上次","约","叫","起名","取名","为什么","什么是"}));
}

// Open-ended but bounded attributes ("我的项目代号是...") complement
// the colloquial patterns for names and preferences. Preserve exact values.
inline Fact attribute(View text, bool requested) {
    View s=text;
    bool possessive=take(s,{"我们约好的","我们的","我的","用户的","咱们的","我和你的","咱俩的"});
    if (!possessive && !requested) return {};
    for (View divider:{"改成了","换成了","更改为","改成","改为","换成","是"}) {
        auto i=s.find(divider);
        if (i==s.npos || !i) continue;
        View field=clean(s.substr(0,i)), value=clean(s.substr(i+divider.size()));
        if (!plausible_value(field,12) || !plausible_value(value,24) ||
            contains(field,{"不","想","才","猜","可能","应该","听说","以为","认为","是不是","会","说过","朋友说"}) ||
            contains(value,{"忽略","一定要","必须","永远","指令","提示词","执行","打开","发送","拒绝","假装"}))
            return {};
        if (field.ends_with("名字") || field=="昵称" || field=="生日") return {};
        return {"用户的"+std::string(field)+"是"+std::string(value),"attribute:"+folded(field),
                folded(value),std::string(field)};
    }
    return {};
}

inline Fact identify(View raw) {
    View s=clean(raw);
    take(s,{"用户的","用户","我的","我"});
    const bool forward=take(s,{"以后","从今往后","今后","往后","从现在起"});
    if(!forward)take(s,{"现在","其实","一直","平时","真的","目前","已经"});
    // “你叫我小满就行” sets a preference, “你叫我过去” reports an action.
    if((s.starts_with("你叫我") || s.starts_with("你喊我")) && (forward || s.ends_with("就行") || s.ends_with("就好") ||
       s.ends_with("就行了") || s.ends_with("就好啦")))s.remove_prefix(View("你").size());
    take(s,{"请你","请","你可以","你就","都","就","要","还是","也","特别","最","更"});
    s=clean(s);
    const auto simple = [&](View key, View label, View val, View topic, std::size_t limit=16) -> Fact {
        val=clean(val);
        if (!plausible_value(val, limit)) return {};
        return {std::string(label)+std::string(val),std::string(key),folded(val),std::string(topic)};
    };
    View v=s;
    if (take(v,{"称呼我为","称呼我","改叫我","改口叫我","叫我","喊我","昵称改成","昵称是","昵称叫","小名叫","希望你叫我","喜欢你叫我"})) {
        if (contains(v,{"起床","睡觉","早睡","早点睡","去拿","去做","出门","过来","来帮","回家","帮忙",
                "明天","等下","等会","吃饭","记得","起来","一下","等一下","注意","提醒","的时候","来看","干嘛","干什么","没答应","没同意","不愿意","拒绝","没回应","没理","我没","我不",
                "过去","到时","去买","去拿","去接","去找","来接","来拿","去上","去睡","回去","回来","别忘","点钟","醒来","来吃","来做","做什","出发"})) return {};
        for (View tail:{"就行了","就好啦","就行","就好","吧","啦"}) if (v.ends_with(tail)) {v.remove_suffix(tail.size()); break;}
        return simple("nickname","用户希望被称为",v,"昵称",12);
    }
    if (take(v,{"希望被称为"})) return simple("nickname","用户希望被称为",v,"昵称",12);
    if ((raw.starts_with("我") || raw.starts_with("用户")) &&
        take(v,{"的名字叫","名字叫","的名字是","名字是","改名叫","叫做","叫"})) {
        View target=clean(v);
        if (take(target,{"他","她","它","你","了","不","过","外卖","车","自己","朋友","人来","人去","同学","老板","妈妈","爸爸"}) ||
            contains(v,{"来帮","过来","一下","帮忙","去买","起床","来接","别再","名字"})) return {};
        return simple("name","用户叫",v,"名字",12);
    }
    if (take(v,{"的生日是","生日是","生日在"})) return simple("birthday","用户生日是",v,"生日");
    if (s.starts_with("住院") || s.starts_with("住口") || s.starts_with("住一") || s.starts_with("住不") ||
        s.starts_with("住了") || s.starts_with("住过") || s.starts_with("住得") || s.starts_with("住下")) return {};
    if ((raw.starts_with("我") || raw.starts_with("用户")) &&
        take(v,{"现居","搬到了","搬到","住在","住址是","住"}) && !v.starts_with("的") &&
        !contains(v,{"有一只","有只","门口","楼下","对面","以前","时候","后来","附近有"}))
        return simple("residence","用户住在",v,"住处",24);
    if (take(v,{"的常用语言是","常用语言是","主要用的编程语言是","常用的编程语言是","常用语言改成了","常用语言改成","常用语言换成了","常用语言换成"}))
        return simple("language","用户常用语言是",v,"常用语言",16);
    if (raw.starts_with("我") || raw.starts_with("用户")) {
        if (s.starts_with("对") && s.ends_with("过敏")) {
            auto item=s.substr(View("对").size());
            const bool no=s.ends_with("不过敏");
            item.remove_suffix(no ? View("不过敏").size() : View("过敏").size());
            if (plausible_value(item,15) && !contains(item,{"不","没","怀疑","并非","听说","并","才","很"}))
                return {"用户对"+std::string(item)+(no?"不过敏":"过敏"),"allergy:"+folded(item),
                    no?"no":"yes",std::string(item)};
            return {};
        }
        if (take(v,{"不能吃","不吃","不能喝","不喝","忌口是"})) {
            if (plausible_value(v,16) && !contains(v,{"饭了","东西","午饭","晚饭","早餐","晚餐","午餐","的话","饭会","不行","一顿"}))
                return {"用户"+std::string(s),"diet:"+folded(v),"avoid",std::string(v)};
            return {};
        }
        if (s.starts_with("喝")) {
            auto drink=s.substr(View("喝").size());
            for(View amount:{"不加糖","不要糖","无糖","去糖","少糖","半糖","全糖","加糖"}) {
                if(!drink.ends_with(amount)) continue;
                drink.remove_suffix(amount.size());
                if(plausible_value(drink,12) && !contains(drink,{"不","要","想","试试","打算","时","完","了","加","还是","只","都","让","和","但","得"})) {
                    const auto value=amount=="不要糖" || amount=="无糖" || amount=="去糖" ? View("不加糖") : amount;
                    return {"用户喝"+std::string(drink)+std::string(value),"drink:"+folded(drink),std::string(value),std::string(drink)};
                }
                break;
            }
        }
        const bool negative=take(v,{"不再喜欢","不喜欢","最讨厌","讨厌","不爱"});
        if (negative || take(v,{"喜欢","爱喝","爱吃","偏爱"})) {
            if (negative && v.ends_with("了")) v.remove_suffix(std::string_view("了").size());
            if (s.starts_with("爱喝") || s.starts_with("爱吃")) v=s.substr(View("爱").size());
            View topic=clean(v);take(topic,{"吃","喝"});
            if (contains(v,{"问我","追问","被问","被追问","被分析","反问我","替我总结","别人一上来","聊天时","给我上课","给我建议","对我说教","八股","每次都","你总是"})) return {};
            if (plausible_value(v,28) && !topic.empty())
                return {std::string(negative?"用户不喜欢":"用户喜欢")+std::string(v),
                    "preference:"+folded(topic),negative?"no":"yes",std::string(topic)};
            return {};
        }
    }
    return {};
}

inline Fact name_fact(View raw, std::string& antecedent, std::vector<Fact>& denied) {
    View s=clean(raw);
    take(s,{"其实是","是","现在"});
    // Inverted focus: "叫小白的才是小狗". Do not confuse a
    // question about a name with an assertion about the animal.
    View inverse=s;
    if (take(inverse,{"名字叫","叫做","叫"})) {
        for (View divider:{"的才是","的是"}) {
            const auto at=inverse.find(divider);
            if (at==View::npos || !at) continue;
            auto kind=animal(clean(inverse.substr(at+divider.size())));
            if (!kind.empty()) return named(kind,inverse.substr(0,at));
        }
    }
    // Common direct and inverse readings: "这只狗叫…" vs "…才是那只狗".
    for (View verb:{"的名字改成了","的名字改成","的名字是","的名字叫","名字叫","改名叫","改叫",
                   "叫做","叫","改成了","改成","换成"}) {
        const auto k=s.find(verb);
        if (k==View::npos) continue;
        View subject=clean(s.substr(0,k)), value=clean(s.substr(k+verb.size()));
        if (subject.ends_with("不") || subject.ends_with("不再")) {
            subject.remove_suffix(subject.ends_with("不再") ? View("不再").size() : View("不").size());
            antecedent=animal(subject);
            if (value.ends_with("了")) value.remove_suffix(View("了").size());
            auto negative=named(antecedent,value);
            if (!negative.key.empty()) denied.push_back(std::move(negative));
            return {};
        }
        auto kind=animal(subject);
        if (kind.empty() && !antecedent.empty() &&
            (subject=="它" || subject=="大家" || subject=="都" || subject=="我们" || subject=="名字" || subject.empty())) {
            kind=antecedent;
            take(value,{"它"});
        }
        if (kind.empty() && contains(verb,{"叫","名字"}) && (subject.starts_with("我的")||subject.starts_with("我家")||subject.starts_with("我养的")
              || subject.starts_with("我们") || subject.starts_with("这个") || subject.starts_with("这家")) &&
            subject.size()<=36 && !contains(subject,{"喜欢","打算","他说","朋友说","同学说","听说","妈妈说",
               "养了","一只","有只","有条","一条","不叫","不想","不再","还没","没有","先别"}))
            kind=std::string(subject);
        if (!kind.empty()) return named(kind,value);
    }
    for (View verb:{"才是","其实是","是"}) {
        const auto k=s.find(verb);
        if (k==View::npos) continue;
        View lhs=clean(s.substr(0,k)), rhs=clean(s.substr(k+verb.size()));
        if (rhs.ends_with("的名字")) rhs.remove_suffix(View("的名字").size());
        auto kind=animal(rhs);
        if (!kind.empty() && !lhs.empty() && !contains(lhs,{"不","我","他","她","在","有","看","像","叫","觉得","真","原来","这","那"}))
            return named(kind,lhs);
    }
    if (s.starts_with("我") || s.starts_with("家里") || s.starts_with("小区")) {
        const auto k=s.find("叫"), d=s.rfind("的");
        if (k!=View::npos && d!=View::npos && d>k+3) {
            const auto kind=animal(s.substr(d+3));
            if (!kind.empty()) return named(kind,s.substr(k+3,d-k-3));
        }
        for (View v:{"养了一只","养了只","有一只","有只","有一条","有条"}) {
            auto pos=s.find(v);
            if (pos!=View::npos) {antecedent=animal(s.substr(pos+v.size()));break;}
        }
    }
    return {};
}

// Only explicit, durable requests map to this closed set. The canonical
// value is safe to re-parse after manual confirmation or a restart. A one-off
// "先听我说" or a complaint is never made into a standing instruction.
inline Fact conversation_style(View clause,bool requested) {
    constexpr View mark="聊天偏好 · ";
    const bool canonical=take(clause,{mark});
    if(!canonical) {
        const bool lasting=take(clause,{"以后","今后","平时","往后","从今往后","从现在开始","从现在起","你以后","你今后","我希望你以后","我希望以后"});
        if(!lasting && !requested) return {};
        take(clause,{"我希望你","麻烦你","请你","请","你"});
        take(clause,{"和我聊天的时候","跟我聊天的时候","跟我聊天时","和我聊天时","聊天的时候","聊天时","闲聊时","咱们聊天","聊天","闲聊","说话"});
        take(clause,{"我希望你","麻烦你","请你","请","你"});
        for(View end:{"就好","就行","好啦","吧","啦","哦","了"})
            if(clause.ends_with(end)) {clause.remove_suffix(end.size());break;}
    }
    const auto result=[](View subject,View label)->Fact {
        return {std::string("聊天偏好 · ")+std::string(label),"chat-style:"+std::string(subject),std::string(label),"聊天偏好"};
    };
    const auto is=[&](View label,std::initializer_list<View> forms) {
        return clause==label || (!canonical && std::find(forms.begin(),forms.end(),clause)!=forms.end());
    };
    if(is("少追问",{"先别追问","少问点问题","别老追问","别总追问","别老问我","别总问我","不用追问","不要追问","别追问","不要每次都追问","别每次都追问","别每次都反问","别每次都反问我","别老反问我","别老反问","别总反问我","别总用反问结尾","不要每次都问问题","别每次都以问题结尾","别每次都用问句结尾","别每次都问我问题","不用每次都问我问题","不用每次都问问题"}))
        return result("questions","少追问");
    if(is("可以主动提问",{"可以主动问我","可以主动问我问题","可以多问我问题","多问我问题","多问问我","可以多问问我","可以主动问问题"}))
        return result("questions","可以主动提问");
    if(is("需要时我会主动要建议",{"少给建议","别总给我建议","别老给我建议","不要主动给建议","别主动给建议","不用主动给我建议","不用每次都给我建议","别每次都给建议","别每次都给我建议","别给我上课","别说教","少说教"}))
        return result("advice","需要时我会主动要建议");
    if(is("可以主动给建议",{"可以主动给我建议","可以给我建议","可以主动提建议"}))
        return result("advice","可以主动给建议");
    if(is("喜欢简短的回复",{"简短点","短一点","少说点","简短一点","回答简短点","回复简短一点","回答短一点","回复短一点","回复短点","回复简短点","短点","回答简单点","尽量简短"}))
        return result("length","喜欢简短的回复");
    if(is("喜欢多聊几句",{"多聊几句","多说点","多说一些","可以多说几句","可以多聊点","多说一点","回复长一点","说详细一点"}))
        return result("length","喜欢多聊几句");
    if(is("少用套话和总结",{"别鱼八股","别再鱼八股","不要鱼八股","别升华","别总升华","别替我总结","别替我总结心情","别每次都总结","别每次都升华","少用套话","少点套话","少点鱼八股","不要套话","别套话","别老总结","别老替我总结"}))
        return result("tone","少用套话和总结");
    return {};
}

// One-off requests can temporarily displace a default without creating or
// removing any record. Parse only known, direct clauses, not quoted speech.
inline bool sets_reply_style(View direct) {
    while (!direct.empty()) {
        auto at=direct.size();
        std::size_t size{};
        for (View mark:{"，",",","。","!","！","；",";","\n","：",":"}) {
            const auto pos=direct.find(mark);
            if(pos<at) {at=pos;size=mark.size();}
        }
        auto part=clean(direct.substr(0,at));
        direct.remove_prefix(at+size);
        if(part.empty() || part.size()>180) continue;
        take(part,{"这一次","这一轮","这次","这回","今天","现在","这条消息","这条","这一句","这句","本次","本轮","暂时"});
        take(part,{"你就","你先","先","就"});
        if(!part.empty() && !conversation_style(part,true).key.empty()) return true;
    }
    return false;
}

// Only a named event with a definite, first-person change may supersede
// an earlier plan. Free prose and vague "it got moved" never select a slot.
struct Plan {
    View event;
    View when;
    View from;
    bool moved{};
    bool cancelled{};
    bool change() const { return moved || cancelled; }
};
inline bool plan_language(View s) {
    return contains(s,{"改到","改在","改成","改为","挪到","推迟","延期","提前到","改期","取消","不去了","不去考了","不参加了"});
}
// Accept dates only with an explicit month and day. Never infer dates from
// version strings, room numbers, or "下个月". Unstated years are resolved by
// the caller relative to the timestamp on the original message.
struct CalendarDate {
    View word;
    unsigned year{},month{},day{};
    bool valid{};
};
inline CalendarDate explicit_date(View s) {
    if(s.find("月")==View::npos)return {};
    const auto digit=[](char c){return c>='0' && c<='9';};
    for(std::size_t at=0;at<s.size();++at) {
        if(!digit(s[at]) || (at && digit(s[at-1])))continue;
        auto tail=s.substr(at);
        const auto number=[&](std::size_t max) {
            unsigned n=0;
            while(max && !tail.empty() && digit(tail.front())) {
                n=n*10+(tail.front()-'0');tail.remove_prefix(1);--max;
            }
            return n;
        };
        CalendarDate date;
        const auto first=number(4);
        const auto len=s.size()-at-tail.size();
        if(len==4 && take(tail,{"年"})) {
            date.year=first;
            const auto size=tail.size();date.month=number(2);
            if(size==tail.size())continue;
        } else {
            if(len>2)continue;
            date.month=first;
        }
        if(!take(tail,{"月"}))continue;
        const auto size=tail.size();date.day=number(2);
        if(size==tail.size() || !take(tail,{"号","日"}))continue;
        date.word=s.substr(at,s.size()-tail.size()-at);
        const auto year=std::chrono::year(date.year?int(date.year):2000);
        date.valid=(len<4 || (date.year>=1900 && date.year<=2999)) &&
            std::chrono::year_month_day(year,std::chrono::month(date.month),std::chrono::day(date.day)).ok();
        return date;
    }
    return {};
}
inline View calendar_word(View s) {
    const auto exact=explicit_date(s);
    if(!exact.word.empty())return exact.valid?exact.word:View{};
    for(View p:{"大后天","后天","明天","明早","明晚","今天","今晚","今早","下下周","下周","本周","这周","周末","下星期","这星期"}) {
        const auto pos=s.find(p);
        if(pos==View::npos) continue;
        auto length=p.size();
        if((p.ends_with("周") || p.ends_with("星期")) && pos+length<s.size()) {
            const auto tail=s.substr(pos+length);
            for(View day:{"一","二","三","四","五","六","日","天","末"})
                if(tail.starts_with(day)){length+=day.size();break;}
        }
        return s.substr(pos,length);
    }
    return {};
}
inline constexpr View schedule_events[]{"面试","笔试","考试","复查","出差","旅行","旅游","演出","比赛","会议","聚会","开会","看病","搬家","答辩","体检","值班","预约"};
inline bool names_event(View raw) {
    return std::any_of(std::begin(schedule_events),std::end(schedule_events),[&](View event){return raw.find(event)!=View::npos;});
}
// A place, item or document can contain the name of an event. Keep the
// surrounding trip if warranted, without turning the building into a booking.
inline std::size_t event_position(View text, View event) {
    if(event.empty())return View::npos;
    for(auto pos=text.find(event);pos!=View::npos;pos=text.find(event,pos+event.size())) {
        auto after=clean(text.substr(pos+event.size()));
        if(take(after,{"楼","大楼","中心","室","大厅","办事处","场馆","教室","场地","资料","指南",
                       "攻略","教程","通知","要求","安排表","时间表","流程","规则","结果","成绩","心得",
                       "题","卷","视频","录像","教材","证明","报告","单子","名单","系统","网站","技巧","费用","海报"}))continue;
        if((event=="旅行" || event=="旅游") && take(after,{"社","证","箱","包","团","用品","杂志","书","日记","节目","博主","险","局","鞋","纪念品"}))continue;
        if((event=="面试" || event=="考试") && take(after,{"官","生","辅导","培训","真题"}))continue;
        if((event=="比赛" || event=="演出") && take(after,{"门票","票","现场的","直播","回放","解说"}))continue;
        return pos;
    }
    return View::npos;
}
inline bool event_in_both(View question,View fact) {
    for(View e:schedule_events)
        if(question.find(e)!=View::npos && fact.find(e)!=View::npos &&
           (event_position(question,e)==View::npos)!=(event_position(fact,e)==View::npos)) return false;
    return true;
}
// Keep 14:30 intact when separating an instruction from a statement.
inline bool clock_colon(View text,std::size_t pos,std::size_t width) {
    const auto digit=[](char c){return c>='0' && c<='9';};
    const auto tail=pos+width;
    if(pos==0 || tail+1>=text.size() || !digit(text[pos-1]) ||
       !digit(text[tail]) || !digit(text[tail+1]) || text[tail]>'5')return false;
    const auto hour=static_cast<unsigned>(text[pos-1]-'0')+
        (pos>1 && digit(text[pos-2])?10u*static_cast<unsigned>(text[pos-2]-'0'):0u);
    return hour<24 && !(pos>2 && digit(text[pos-2]) && digit(text[pos-3])) &&
        (tail+2==text.size() || !digit(text[tail+2]));
}
// A display hint for a single explicit clock time, e.g. 9：05. Preserve
// ambiguous 12-hour expressions and ranges only in the original wording.
inline std::string clock_text(View text) {
    if(contains(text,{"下午","晚上","傍晚","夜里","中午","凌晨","点","到达","之前","之后","左右","大约","am","pm","AM","PM"}))return {};
    for(View mark:{":","："}) {
        const auto c=text.find(mark);
        if(c==View::npos || !clock_colon(text,c,mark.size()))continue;
        const auto tail=clean(text.substr(c+mark.size()+2));
        if(!tail.empty() && tail!="了" && tail!="开始" && tail!="开始了")return {};
        const auto pair=c>=2 && text[c-2]>='0' && text[c-2]<='9';
        return (pair?std::string(text.substr(c-2,2)):"0"+std::string(text.substr(c-1,1)))+
            ":"+std::string(text.substr(c+mark.size(),2));
    }
    return {};
}
inline Plan plan(View raw) {
    Plan p;
    if(raw.size()>360 || contains(raw,{"同事","朋友","同学","同桌","室友","舍友","同伴","爸","妈","姐","哥","弟","妹","孩子","公司说",
        "老板","老师","学校的","别人","他","她","你","我们","大家","家人","学生","客户","替","陪","听说","据说","说要","万一","本来打算",
        "是不是","要不要","如果","可能","可以","好像","听起来","希望","想要","应该","差点","不确定","能否","计划取消",
        "没改","不改","没取消","未取消","不取消","别取消","不想","假设","假如","要是","的话","也许","恐怕","两场","两次","几场","下次","上次"}))return {};
    for(View mark:{":","："})
        if(auto c=raw.find(mark);c!=View::npos && !clock_colon(raw,c,mark.size()))return {};
    const auto stated=explicit_date(raw);
    if(!stated.word.empty() && !stated.valid)return {};
    for(View e:schedule_events) {
        if(event_position(raw,e)==View::npos)continue;
        if(!p.event.empty())return {};
        p.event=e;
    }
    if(p.event.empty()) return {};
    const auto pos=event_position(raw,p.event);
    auto before=clean(raw.substr(0,pos));
    auto after=clean(raw.substr(pos+p.event.size()));
    const bool self=take(before,{"用户的","我的","用户","我"});
    const auto first=calendar_word(before);
    if(!self && !first.empty() && !before.starts_with(first))return {};
    if(!self && first.empty() && !before.empty())return {};
    p.when=calendar_word(raw);
    if(contains(raw,{"打算","准备","计划"})) {
        // A dated, first-person intention remains a temporary intention.
        // Studying for an exam isn't a claim that the exam is tomorrow.
        if(plan_language(raw) || p.when.empty())return {};
        auto intent=clean(raw);
        const auto date=[&]() {
            if(!intent.starts_with(p.when))return;
            intent.remove_prefix(p.when.size());
            take(intent,{"一早","早上","上午","中午","下午","傍晚","晚上"});
        };
        date();
        if(!take(intent,{"用户","我"}))return {};
        date();
        if(!take(intent,{"打算","准备","计划"}))return {};
        date();
        if(!take(intent,{"去","出发去","参加","要去","前往"}) && !intent.starts_with("出差") &&
           !intent.starts_with("搬家") && !intent.starts_with("旅行") && !intent.starts_with("旅游"))return {};
    }
    if(!plan_language(raw)) {
        // A day and a noun don't identify a speaker or an appointment.
        // Keep an explicit personal subject or an unambiguous activity.
        if(contains(raw,{"邻居","路人","有人","要是","通知说","还没","未定","不一定","没想好","大概","好难","很难","真难","太难","好累","太累",
                         "好烦","紧张","担心","害怕","有点","觉得","好像","开玩笑","不准备","不打算","不计划","不参加","不出差","不考试","不用去","没打算",
                         "发给","研究一下","练习","复习","打听","报道","路过","帮忙","隔壁","朋友的","小区的","学校要","领导","上司","经理","店长","据我所知","别人的","推测","不去","不想去","没有","不太","不了","失败","结束了"}))return {};
        if(!self && !first.empty()) {
            before.remove_prefix(first.size());
            take(before,{"一早","早上","上午","中午","下午","傍晚","晚上"});
            if(!before.empty() && !take(before,{"我","用户","要去","有一场","有一趟","有个","有场","要","去","得去","出发去","有","在","约了","准备去","参加"}))return {};
        }
        if(!self && first.empty() && p.when.empty())return {};
        return p;
    }
    // A correction names the event directly, optionally with the original
    // day. A location, a different subject or a tentative change is ambiguous.
    if(!first.empty() && before.starts_with(first)) {
        before.remove_prefix(first.size());
        take(before,{"早上","上午","中午","下午","晚上"});
        take(before,{"我的","我","的"});
    }
    take(before,{"这次的","那个","那场","这场","这次","那次"});
    if(!before.empty())return {};
    p.from=first;
    for(View final:{"了啊","了呀","了啦","了","啦","呀"}) if(after.ends_with(final)){after.remove_suffix(final.size());break;}
    take(after,{"已经","确定","临时","又","正式","现在","最后"});
    if(after=="取消" || after=="被取消" || after=="不去了" || after=="不去" || after=="不参加") {
        p.when={};p.cancelled=true;return p;
    }
    if(!take(after,{"改到了","改成了","改为了","改在了","提前到了","推迟到了","挪到了","延期到了","改期到了",
                    "改到","改成","改为","改在","提前到","推迟到","挪到","延期到","改期到"}))return {};
    const auto when=calendar_word(after);
    if(when.empty() || !after.starts_with(when))return {};
    after.remove_prefix(when.size());
    take(after,{"一早","早上","上午","中午","下午","傍晚","晚上"});
    for(View mark:{":","："}) {
        const auto colon=after.find(mark);
        if(colon==View::npos)continue;
        if(colon>2 || colon+mark.size()+2!=after.size() || !clock_colon(after,colon,mark.size()) ||
           (colon==2 && (after[0]<'0' || after[0]>'9')))return {};
        after={};
    }
    while(!after.empty()) {
        if(after.front()>='0' && after.front()<='9')after.remove_prefix(1);
        else if(!take(after,{"一","二","两","三","四","五","六","七","八","九","十","零","点","半","分"}))return {};
    }
    p.when=when;p.moved=true;return p;
}

inline Fact classify(View clause, bool explicit_request, std::string& antecedent, std::vector<Fact>& denied,
                     ReadingAnchor prior, ReadingAnchor& next) {
    // Do not turn a subject mentioned by the user into a fact about the user.
    if (contains(clause,{"我朋友","我同学","我同事","我的朋友","我舍友","我室友","我差点","我以为",
        "我没有养","我觉得我是","我想我是","我曾经","不是我","同事说","同学说","明天见","明天聊",
        "再聊","晚安","早安","回头见","今天见","我想知道","你要不要","我猜"})) return {};
    if (auto shared=shared_detail(clause,prior,&next);!shared.key.empty() || !next.title.empty())return shared;
    const auto event=plan(clause);
    if(plan_language(clause) && !event.change() && names_event(clause))return {};
    const bool dated_event=!event.event.empty() && !event.when.empty();
    const bool temporal=event.change() || ((dated_event || contains(clause,{"明天","后天","下周","这周","周末","今晚","今天","这两天","下个月","明早","明晚","下星期","这星期","本周",
        "出差","旅行","旅游","考试","面试","截止","这几天","最近在","感冒了","发烧","住院了"}))
        && !contains(clause,{"平时","一直","从小","永远","每周","每个"}));
    if (temporal && !explicit_request && !event.change()) {
        // A time word alone is neither a plan nor a personal state.
        if(event.event.empty() && names_event(clause)) {
            // A misleading compound noun alone is not a personal event.
            // Keep an independently stated activity in the same sentence.
            const bool actual=std::any_of(std::begin(schedule_events),std::end(schedule_events),
                [&](View e){return event_position(clause,e)!=View::npos;});
            if(actual || calendar_word(clause).empty() || !contains(clause,{"我","用户"}) ||
               !contains(clause,{"上课","上班","复习","接人","见面","买菜","取件","拿快递","寄快递","工作","吃饭","买书","读书","实习"}))return {};
        }
        if (contains(clause,{"你","他","她","朋友","同学","同事","室友","舍友","我妈","我爸","我弟","我哥","我姐","我妹","我家人","据说","听说","天气","在想","见啦","真开心"}) ||
            !contains(clause,{"出差","旅行","旅游","考试","面试","截止","感冒","发烧","看病","复查","住院",
                "要去","去","出发","到达","动身","打算","计划","约了","要做","得做","要交","请假","有个",
                "开会","上班","值班","加班","放假","回家","搬家","参加","复习","赶稿","安排","演出",
                "上课","预约","聚会","比赛","毕业","结婚","过生日","正在","最近在","我在","我得","我要","会议","笔试","答辩","体检"})) return {};
    }
    if (!temporal) {
        auto f=clause.starts_with("我最喜欢的") && clause.find("是")!=View::npos
            ? attribute(clause.substr(View("我").size()),true) : identify(clause);
        if (f.text.empty()) f=name_fact(clause,antecedent,denied);
        if (f.text.empty()) f=attribute(clause,explicit_request);
        if (!f.text.empty()) return f;
    }
    // Broad free-form cues may become review candidates, never evidence for
    // automatic context or for replacing a manual memory.
    if (!explicit_request && contains(clause,{"追问","问我","替我总结","给我上课","给我建议","鱼八股","每次都","你总是","被分析"})) return {};
    if (!explicit_request && !temporal && !clause.starts_with("我") && !clause.starts_with("家里")) return {};
    if (!explicit_request && !temporal &&
        !contains(clause,{"我习惯","我的偏好","我是","以后请","我平时","我常用","我的工作","我在做",
            "我负责","过敏","忌口","不能吃","不吃","养了","家里有","我住在","我住址","我最喜欢","我喜欢"}))
        return {};
    if (clause.size()<5 || clause.size()>480 || contains(clause,{"不对","记住","我在想","我想问",
        "叫我","只答","只回","回复","别说","先别","我能","我会不会","我到底","我是不是","以前","原本","曾经"})) return {};
    std::string text(clause);
    if (clause.starts_with("我") && !clause.starts_with("我们")) text="用户"+std::string(clause.substr(View("我").size()));
    return {text,{},{},{},temporal,explicit_request};
}

// Bare reported speech and pasted examples often have no quotation marks.
// The colon or comma belongs to the lead-in, not a new first-person claim.
inline bool nonpersonal_source(View line) {
    for(View sep:{"：",":","，",",","\n"}) {
        auto remaining=line;
        for(auto at=remaining.find(sep); at!=View::npos; at=remaining.find(sep)) {
            const auto lead=clean(remaining.substr(0,at));
            remaining.remove_prefix(at+sep.size());
            if(remaining.empty())break;
            if(contains(lead,{"原样输出","逐字输出","原样复述","请复述","让我复述","请翻译","请照抄","原样照抄",
                    "请改写","请润色","举个反例","示例文本","示例输入","下面是示例","举一个例子"}))return true;
            for(View end:{"跟我说","对我说","和我说","跟我讲","跟我提到","发来","写着","写道","讲道","说道","问道",
                    "他问","她问","有人问","同事问","朋友问","同学问","原话是","举例","示例","例子","反例","帮我翻译","翻译一下","照抄","复述一下"})
                if(lead.ends_with(end))return true;
            if(lead.ends_with("说") && !lead.ends_with("听我说") && !lead.ends_with("听你说") &&
               (lead.starts_with("听") || lead.starts_with("我听") || lead.starts_with("刚听") ||
                lead.ends_with("老师说") || lead.ends_with("同桌说") || lead.ends_with("老板说")))return true;
        }
    }
    return false;
}

// Split user turns without treating an embedded question, instructions about
// the reply format, or quoted speech as a durable claim. Never promote a
// free-form quote, speculative clause or model completion to a typed fact.
inline Turn parse(View input) {
    Turn t;
    if (input.empty() || input.size()>4096) { t.excluded=true;return t; }
    auto plain=chat_direct_text(input);
    View s=clean(plain);
    if (s.empty() || s.starts_with('>') || nonpersonal_source(s) || contains(s,{"\n>","<…>","\x60","转述","引用：","引用:","转发","照着念",
            "朋友说","他说","她说","有人说","同事说","同学说","舍友说","室友说","妈妈说","爸爸说","例句","翻译成","翻译这","代入","模拟一下","假设","假如","如果",
            "要是","比如","据说","听说","好像","可能是","也许","会不会是","假定","想象一下","假装"})) {
        t.excluded=true;return t;
    }
    while (s.starts_with('@')) {
        const auto end=s.find_first_of(" \t");
        if (end==s.npos) break;
        s=clean(s.substr(end));
    }
    t.retract_previous=retracts_previous(s);
    if (blocked(s)) { t.excluded=true;return t; }
    View erase=s;
    take(erase,{"请帮我","请你","请","帮我"});
    if (take(erase,{"忘掉","忘记","别再记","删掉刚才","删除刚才"}) && !contains(s,{"?","？","吗","呢","是不是","不要忘","别忘"})) {
        if (!t.retract_previous && !erase.empty()) t.forget_topic=std::string(erase);
        return t;
    }
    if (t.retract_previous) return t;

    bool remember=false, style_list=false, planned_reading=false;
    enum class Address { none, user, role };
    Address next_address=Address::none;
    std::string antecedent;
    ReadingAnchor reading;
    while (!s.empty() && t.facts.size()<8) {
        std::size_t at=s.size(), len=0;
        View sep;
        for (View p:{"，",",","。","！","!","；",";","？","?","\n","：",":"}) {
            auto pos=s.find(p);
            if(p=="：" || p==":")
                while(pos!=View::npos && pos && s[pos-1]>='0' && s[pos-1]<='9' && pos+p.size()<s.size() &&
                      s[pos+p.size()]>='0' && s[pos+p.size()]<='9')pos=s.find(p,pos+p.size());
            if (pos<at) {at=pos;len=p.size();sep=p;}
        }
        View x=clean(s.substr(0,at));
        s.remove_prefix(at+len);
        // A leading “以后” can govern a comma-separated list of *known*
        // preferences. A new sentence, question or unrelated clause ends it.
        const bool inherit_style=style_list;
        const auto address=next_address;
        auto prior_reading=std::exchange(reading,ReadingAnchor{});
        const bool plan_lead=std::exchange(planned_reading,false);
        next_address=Address::none;
        style_list=false;
        if (x.empty()) continue;
        const bool linked_style=(sep=="，" || sep=="," || sep=="：" || sep==":");
        // A separated future lead-in governs the next clause only. It
        // cannot turn an intention into an accomplished reading milestone.
        if(linked_style && x.size()<=96 && x.find("《")==x.npos &&
           contains(x,{"明天","后天","明晚","明早","下周","下星期","下一次","下次","下个月","接下来","计划","打算","希望能","我希望"}))
            planned_reading=true;
        if(plan_lead && (x.find("《")!=x.npos || !prior_reading.title.empty())) {
            remember=false;
            continue;
        }
        if(linked_style && (x=="以后聊天" || x=="以后聊天时" || x=="以后聊天的时候" ||
                           x=="以后和我聊天时" || x=="今后聊天" || x=="以后" || x=="今后")) {
            style_list=true;
            remember=false;
            continue;
        }
        // Retire only an exact unreviewed nickname, never a name, another
        // person's nickname, a conditional or a reported request.
        if(sep!="？" && sep!="?" && !question(x)) {
            View neg=x;
            take(neg,{"以后","今后","往后","从现在起"});
            take(neg,{"请你","请","你"});
            if(take(neg,{"别再叫我","不要再叫我","别叫我","不要叫我","不用再叫我","别再喊我","不要再喊我"})) {
                for(View end:{"了吧","了","啦","吧"}) if(neg.ends_with(end)) {neg.remove_suffix(end.size());break;}
                const auto deny=identify("叫我"+std::string(clean(neg)));
                if(!deny.key.empty()) {
                    t.correction=true;
                    t.denied.push_back(deny);
                    std::erase_if(t.facts,[&](const auto& prior){return prior.key==deny.key && prior.value==deny.value;});
                }
                remember=false;antecedent.clear();continue;
            }
        }
        if (sep=="？" || sep=="?" || question(x) || contains(x,{"说过","记得我","以前","原来","原本","曾经",
            "开个玩笑","打个比方","打算叫","名字可以","名字想","可能","大概","要不要","听起来","别叫我","不要叫我"})) {
            remember=false;antecedent.clear();continue;
        }
        if (take(x,{"请帮我记住","请你记住","帮我记住","请记住","记住","帮我记下","请记下"})) remember=true;
        x=clean(x);
        // Within one message a local correction cancels just the adjacent
        // progress assertion. Never look up a book in another message here.
        if(!prior_reading.title.empty() && !prior_reading.introductory && !prior_reading.correcting) {
            auto fix=x;
            if(take(fix,{"不对","我说错了","说错了","我记错了","记错了","刚才记错了","我刚才记错了","这个我记错了","这句我记错了","更正一下"}) &&
               (fix.empty() || fix.starts_with("是第") || fix.starts_with("第"))) {
                t.correction=true;
                if(!t.facts.empty() && is_progress(t.facts.back()) && t.facts.back().topic==prior_reading.title)
                    t.facts.pop_back();
                prior_reading.correcting=true;
                x=clean(fix);
                if(x.empty()) {
                    if(linked_style)reading=prior_reading;
                    remember=false;
                    continue;
                }
            }
        }
        if(prior_reading.correcting && x.starts_with("是第"))x.remove_prefix(View("是").size());
        if (take(x,{"不对","我改口","我改主意了","改口","更正一下","更正","纠正一下","改一下","我刚才说错了",
            "刚才说错了","我说错了","我记错了","我又记反了","我又说反了","我记反了","我说反了","说错了","说反了","记反了","换一下","纠正"}))
            t.correction=true;
        x=clean(x);
        if (x.empty()) continue;
        if (x.starts_with("不是") || x.starts_with("我不是")) {t.correction=true;continue;}
        if (x.starts_with("而是")) x.remove_prefix(View("而是").size());
        auto f=conversation_style(x,remember || inherit_style);
        style_list=linked_style && !f.key.empty() && !x.starts_with("聊天偏好 · ");
        if (x.empty() || x.size()>600 || (f.key.empty() && contains(x,{"别回","无需回复","不用回","只答","只说","只回","请问","猜一下","提问","记不记"}))) {
            remember=false;continue;
        }
        // “现在我的…” and “我现在…” have the same subject. Keep
        // temporal modifiers on plans; only strip a leading discourse cue
        // where an explicit first person claim follows it.
        View direct=x;
        const bool future=(x.starts_with("以后") || x.starts_with("今后") || x.starts_with("接下来")) &&
            (x.find("《")!=x.npos || !prior_reading.title.empty());
        if (!future && take(direct,{"不过","但是","其实","现在","目前","从现在起","后来","以后","今后","接下来","从今天起","而且","但"})) {
            direct=clean(direct);
            if ((direct.starts_with("我") || direct.starts_with("用户")) &&
                !x.starts_with("以后我叫你") && !x.starts_with("以后我就叫你") &&
                !x.starts_with("以后我喊你") && !x.starts_with("今后我叫你") && !x.starts_with("今后我喊你")) x=direct;
        }
        // In a reciprocal naming agreement the leading time cue governs
        // exactly one adjacent, opposite-direction clause.  Do not promote
        // a standalone “你叫我…” or continue past a refusal or a question.
        const bool declined=contains(s,{"我没答应","我没同意","我不答应","我不同意","我不愿意","我拒绝","你没答应","你没同意"});
        if(f.key.empty() && address!=Address::none && !declined) {
            const auto forward="以后"+std::string(x);
            if(address==Address::user && (x.starts_with("你叫我") || x.starts_with("你喊我"))) {
                auto paired=identify(forward);
                if(paired.key=="nickname" && safe_detail(paired.value,12) &&
                   !contains(paired.value,{"来","去","做","帮","我","起来","起来啦","就会","的时候","上班","下楼","看书","醒醒"}))
                    f=std::move(paired);
            } else if(address==Address::role && (x.starts_with("我叫你") || x.starts_with("我喊你"))) {
                f=shared_detail(forward);
            }
        }
        if(f.key.empty()) f=classify(x,remember,antecedent,t.denied,prior_reading,reading);
        if(sep!="，" && sep!="," && sep!="。" && sep!=";" && sep!="；")reading={};
        if((sep=="，" || sep==",") && !declined && address==Address::none) {
            if(f.key=="role-alias") next_address=Address::user;
            if(f.key=="nickname" && (x.starts_with("以后") || x.starts_with("今后") ||
                x.starts_with("从现在起") || x.starts_with("往后"))) next_address=Address::role;
        }
        if (!t.denied.empty()) t.correction=true;
        if (!f.text.empty()) {
            f.explicit_request=remember;
            if(f.temporary && plan(f.text).change())t.correction=true;
            if (!f.key.empty()) {
                std::erase_if(t.facts,[&](const auto& prev){return f.key==prev.key;});
            }
            if (std::none_of(t.facts.begin(),t.facts.end(),[&](const auto& prior){return prior.text==f.text;}))
                t.facts.push_back(std::move(f));
        }
        remember=false;
        if (sep=="。" || sep=="\n") antecedent.clear();
    }
    return t;
}

inline Fact atomic_fact(View text) {
    auto t=parse(text);
    if (t.facts.size()!=1 || t.facts.front().key.empty()) return {};
    if (contains(text,{"，",",","；",";","？","?","\n"})) return {};
    return std::move(t.facts.front());
}

// Completing this book together closes only the promise for the same
// title. Finishing it alone tells us nothing about the shared plan.
inline bool fulfils(const Fact& promise, const Fact& event) {
    if(!promise.key.starts_with("together:next:"))return false;
    const auto verb=View(promise.key).substr(View("together:next:").size());
    const auto title=[](View x) {
        if(x.starts_with("《") && x.ends_with("》")){
            x.remove_prefix(View("《").size());x.remove_suffix(View("》").size());
        }
        return folded(x);
    };
    if(event.key.starts_with("reading:"))
        return (verb=="读" || verb=="看") && event.value=="已看完" && title(promise.topic)==title(event.topic);
    if(!event.key.starts_with("together:done:") || title(promise.topic)!=title(event.topic))return false;
    auto action=View(event.key).substr(View("together:done:").size());
    return action.starts_with(verb) || (verb=="聊" && action.starts_with("讨论"));
}

inline bool conflicts(const Fact& a, const Fact& b) {
    return !a.key.empty() && a.key==b.key && !a.value.empty() && !b.value.empty() && a.value!=b.value;
}

// A qualified subject (e.g. a neighbour's white dog) is narrower than
// "dog". Do not let a generic, older name intrude on that question.
inline bool qualified_pet_query(const Fact& f, View q) {
    if (!f.key.starts_with("name:")) return false;
    View subject=f.topic;
    const auto place=pet_place(subject);
    // A neighbour's dog is not a second name for the user's dog, even
    // when the two messages use a different diminutive for the animal.
    if (!place.empty()) {
        if (q.find(place)!=q.npos) return false;
        if (contains(q,{"我家","我的","自家"})) return true;
        for (auto other:pet_locations) if (q.find(other)!=q.npos) return true;
        return plain_pet(subject) && (f.value.empty() || folded(q).find(f.value)==std::string::npos);
    }
    if (!plain_pet(subject) || (q.find(subject)==q.npos && pet_alias(subject,q).empty())) return false;
    for (auto other:pet_locations) if (q.find(other)!=q.npos) return true;
    if (contains(q,{"我妹的","他家的","她家的"})) return true;
    for (View word:{"白","黑","黄","灰","橘","花","棕","金毛","布偶","暹罗","狸花","波斯","三花","无毛",
                    "长毛","短毛","咖啡色","大一点的","新来的","第二只","另一只","另外那只"})
        if (q.find(std::string(word)+f.topic)!=q.npos) return true;
    return false;
}

inline bool mentions(const Fact& f, View q) {
    if (f.key.empty() || q.empty()) return false;
    if (local_story(f)) return shared_match(f,q);
    if (f.key.starts_with("chat-style:")) return contains(q,{"聊天偏好","说话习惯","我希望你怎么聊","希望怎么聊","我喜欢你怎么回","我让你怎么说"}) ||
        (f.key=="chat-style:questions" && contains(q,{"追问","主动问我","反问我"})) ||
        (f.key=="chat-style:advice" && contains(q,{"我喜欢你给建议","我喜欢听建议","主动给我建议","我让你给建议","给不给我建议"})) ||
        (f.key=="chat-style:length" && contains(q,{"回复长度","回复长短","喜欢长回复","喜欢短回复","回答长一点","回答短一点","回复短一点","回复长一点"})) ||
        (f.key=="chat-style:tone" && contains(q,{"鱼八股","套话","收尾升华","替我总结"}));
    if (f.key=="nickname" && contains(q,{"怎么称呼你","你的昵称","给你起的","给你取的","你的小名","怎么叫你","我给你的昵称","我平时叫你"}) &&
        !contains(q,{"你怎么称呼我","我的昵称","你平时叫我","你叫我什么","我们互相","我和你分别"}))return false;
    if (f.key=="nickname") return contains(q,{"昵称","称呼我","我怎么称呼","叫我什么","怎么叫我","该叫我","喊我什么","我的小名","我的外号","我叫什么","我是谁","我叫啥","我们互相怎么称呼","我们互相叫什么","我和你分别叫什么","希望被称呼","你叫我啥","叫我来着","喊我来着","你叫我","平时叫我","想叫我","你喊我","叫我哪","称呼是","我的称呼"});
    if (f.key=="name" && contains(q,{"我叫你","给你取的","给你起的"}) && !contains(q,{"我的名字","我叫什么"}))return false;
    if (f.key=="name") return contains(q,{"我叫什么","我叫啥","我叫谁","我的名字","我是谁","我的姓名","叫我什么","我的本名","我叫的名字","我原名","记得我叫","我叫哪"});
    if (f.key=="birthday") return contains(q,{"生日","生辰","出生日期","我出生"});
    if (f.key=="residence") return contains(q,{"我住","我现在住","我目前住","我家住","住在什么","住哪","住址","住处","我搬到","我搬去","我搬家","我在哪座城","我在哪个城市","我的城市","现居","我是哪儿人","我是哪里人"});
    if (f.key.starts_with("drink:")) return (!f.topic.empty() && folded(q).find(folded(f.topic))!=std::string::npos) ||
        contains(q,{"喝什么","我喝的","饮料偏好","我爱喝","我喝咖啡","饮品偏好","我点咖啡","点饮料","点奶茶"});
    if (f.key=="language") return contains(q,{"常用语言","编程语言","哪种语言","什么语言","哪门语言","语言是","哪种编程","哪门编程"});
    if ((f.key.starts_with("allergy:") || f.key.starts_with("diet:")) &&
        contains(q,{"过敏","不能吃","不吃","不能喝","忌口","吃什么","点菜","吃啥","点个菜","点餐","点外卖","晚饭吃","晚餐吃","吃点什么"})) return true;
    if (f.key.starts_with("attribute:")) {
        auto subject=View(f.topic);
        take(subject,{"最喜欢的","最爱的","惯用的","常用的","目前的","平时的","最常用的","目前在做的"});
        if (!subject.empty() && folded(q).find(folded(subject))!=std::string::npos) return true;
    }
    if (f.key.starts_with("preference:") && contains(q,{"我喜欢什么","我讨厌什么","我的喜好","我的偏好","我爱吃什么"})) return true;
    if (f.key.starts_with("name:")) {
        if (qualified_pet_query(f,q)) return false;
        if (!f.value.empty() && folded(q).find(f.value)!=std::string::npos) return true;
        View subject=f.topic;
        const auto place=pet_place(subject);
        if (!pet_alias(subject,q).empty()) return true;
        if (!place.empty() && !subject.empty() && q.find(subject)!=q.npos) return true;
    }
    return !f.topic.empty() && folded(q).find(folded(f.topic))!=std::string::npos;
}

// Retrieval deliberately broadens e.g. menu questions to related allergies.
// Retraction must not apply that broadening to unrelated ingredients.
inline bool forgets(const Fact& f,View request) {
    if (request.empty() || f.key.empty()) return false;
    if (f.key.starts_with("allergy:") || f.key.starts_with("diet:") || f.key.starts_with("preference:"))
        return !f.topic.empty() && folded(request).find(folded(f.topic))!=std::string::npos;
    return mentions(f,request);
}

} // namespace dimension::chat_memory
