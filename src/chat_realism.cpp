#include "dimension/chat_realism.hpp"
#include "dimension/default_roster.hpp"
#include "dimension/persona_fields.hpp"
#include "chat_memory_facts.hpp"

#include <algorithm>
#include <chrono>
#include <cctype>
#include <ctime>
#include <initializer_list>
#include <set>
#include <utility>

namespace dimension {
namespace {

std::vector<std::string> extract_utf8_chars(std::string_view text);
std::string trim_ws(std::string_view s) {
    std::size_t b = 0;
    while (b < s.size() && (s[b] == ' ' || s[b] == '\t' || s[b] == '\r' || s[b] == '\n')) ++b;
    std::size_t e = s.size();
    while (e > b && (s[e - 1] == ' ' || s[e - 1] == '\t' || s[e - 1] == '\r' || s[e - 1] == '\n')) --e;
    return std::string(s.substr(b, e - b));
}

std::string clip_utf8_safe(std::string_view s, std::size_t max_bytes) {
    if (s.size() <= max_bytes) return std::string(s);
    std::size_t cut = max_bytes;
    while (cut > 0 && (static_cast<unsigned char>(s[cut]) & 0xC0U) == 0x80U) --cut;
    return std::string(s.substr(0, cut));
}


std::size_t approx_char_count(std::string_view s) {
    std::size_t count = 0;
    for (unsigned char c : s) {
        if ((c & 0xC0U) != 0x80U) ++count;
    }
    return count;
}



} // namespace

std::string current_local_time_anchor() {
    const auto now = std::chrono::system_clock::now();
    const std::time_t tt = std::chrono::system_clock::to_time_t(now);
    std::tm local_tm{};
#ifdef _WIN32
    localtime_s(&local_tm, &tt);
#else
    localtime_r(&tt, &local_tm);
#endif
    static constexpr const char* kWeekdays[] = {
        "周日", "周一", "周二", "周三", "周四", "周五", "周六"
    };
    const int wday = (local_tm.tm_wday >= 0 && local_tm.tm_wday < 7) ? local_tm.tm_wday : 0;
    const int h = local_tm.tm_hour;
    const char* phase = "白天";
    if (h >= 0 && h < 5) phase = "凌晨深夜";
    else if (h < 9) phase = "清晨";
    else if (h < 12) phase = "上午";
    else if (h < 14) phase = "午间";
    else if (h < 18) phase = "下午";
    else if (h < 22) phase = "晚上";
    else phase = "深夜";

    char buf[32]{};
    std::snprintf(buf, sizeof(buf), "%02d:%02d", local_tm.tm_hour, local_tm.tm_min);
    return std::string(kWeekdays[wday]) + phase + " " + buf;
}

static bool contains_group_word(std::string_view user_text) {
    static constexpr std::string_view kBroadcastWords[] = {
        "大家", "所有人", "各位", "你们都", "你们几个", "每人都", "各自说说", "全员", "@all", "@所有人"
    };
    for (const auto w : kBroadcastWords) {
        if (user_text.find(w) != std::string::npos) return true;
    }
    return false;
}

namespace {
std::string_view trim_chat_tail(std::string_view s) {
    while (!s.empty()) {
        bool found = false;
        for (const std::string_view mark : {" ", "\t", "\n", "\r", "　", "。", ".", "!", "！", "～", "~", "…"}) {
            if (!s.ends_with(mark)) continue;
            s.remove_suffix(mark.size());
            found = true;
            break;
        }
        if (!found) break;
    }
    return s;
}

bool contains_chat_phrase(std::string_view s, std::initializer_list<std::string_view> phrases) {
    return std::any_of(phrases.begin(), phrases.end(), [s](auto phrase) {
        return s.find(phrase) != s.npos;
    });
}

// Only relax the stock cards' forced "joke, then fix" in conversation.
// Comparing the whole visible card protects custom voices and saved personas.
// Apply editorial direction only to an unchanged library profile. Neither the
// role name, popularity metadata nor a user-supplied section on its own is
// enough to opt in. This is a content index, not an identity/security check.
struct Cadence {
    std::uint64_t fingerprint;
    std::string_view name, everyday, personal, comfort;
};
constexpr Cadence voices[] = {
#include "chat_cadence.inc"
};
static_assert([] {
    for(std::size_t i=1;i<std::size(voices);++i)
        if(voices[i-1].fingerprint>=voices[i].fingerprint)return false;
    return true;
}());

const Cadence* library_voice(std::string_view name, std::string_view raw) {
    if (raw.empty() || raw.size()>16384) return nullptr;
    std::uint64_t key=14695981039346656037ULL;
    for(const unsigned char c:raw) if(c!='\r') key=(key^c)*1099511628211ULL;
    const auto it=std::lower_bound(std::begin(voices),std::end(voices),key,
        [](const Cadence& v,std::uint64_t k){return v.fingerprint<k;});
    return it!=std::end(voices) && it->fingerprint==key && it->name==name ? it : nullptr;
}

// Strip import scaffolding only for known catalogue originals. Keep unfamiliar
// profiles (including an edited copy with the same name) verbatim in Chat.
std::string conversational_persona(std::string_view raw, const Cadence* voice) {
    if (!voice) return strip_persona_craft_section(raw);
    auto fields=split_persona(raw);
    auto& self=fields["who_am_i"];
    auto& personality=fields["personality"];
    auto& speech=fields["speech_style"];
    if(!fields["role_profile"].empty()) {
        static constexpr std::string_view stock_endings[]{
#include "chat_import_tails.inc"
        };
        for(auto* section:{&personality,&speech}) {
            for(;;) {
                const auto tail=std::find_if(std::begin(stock_endings),std::end(stock_endings),
                    [&](auto ending){return section->ends_with(ending);});
                if(tail==std::end(stock_endings))break;
                section->resize(section->size()-tail->size());
                *section=trim_ws(*section);
            }
        }
    }
    const auto cut=[&](std::string& v,std::string_view noise) {
        if (const auto at=v.find(noise);at!=v.npos) v=trim_ws(v.substr(0,at));
    };
    cut(self,"说话时保持这个角色的口吻与性格");
    if (!personality.empty()) {
        if (auto at=self.find(personality);at!=self.npos)
            self=trim_ws(self.substr(0,at))+"\n"+trim_ws(self.substr(at+personality.size()));
    }
    auto& prefs=fields["preferences"];
    cut(prefs,"厌恶：讨厌把这个人的原则当成儿戏，也不愿做与性格明显相反的事。");
    if(prefs.starts_with("爱好：愿意把「") || (prefs.starts_with("爱好：") &&
       personality.find(trim_ws(prefs.substr(std::string_view("爱好：").size())))!=personality.npos))prefs.clear();
    cut(fields["role_profile"],"- 角色库热度排名");
    fields["work_attitude"].clear();
    // Generic generated tails and task-centric delivery instructions compete
    // with the actual voice. Replace only the matched library's speech slot.
    if(fields["role_profile"].empty())speech.clear();
    else {
        cut(speech,"说话时保持这样的感觉");
        cut(speech,"整体用词和节奏都跟");
        if(!speech.empty() && personality.starts_with(speech))speech.clear();
    }
    // The imported Ram card uses a different spelling for Rem and
    // generalizes a nickname specific to Subaru (web novel, arc 2, ch. 47).
    if(voice->name=="拉姆")speech.clear();
    auto card=join_persona(fields);
    if(voice->name=="宫内莲华") {
        // The original card repeats the Japanese suffix in three sections.
        // Leave the greeting intact, conveying the ending in this chat's language.
        for(std::string_view mark:{"「～のん」","「〜のん」"})
            for(auto pos=card.find(mark);pos!=card.npos;pos=card.find(mark,pos))
                card.replace(pos,mark.size(),"轻软的尾音");
    }
    if(voice->name=="拉姆") {
        for(auto pos=card.find("雷姆");pos!=card.npos;pos=card.find("雷姆",pos+std::string_view("蕾姆").size()))
            card.replace(pos,std::string_view("雷姆").size(),"蕾姆");
    }
    std::erase(card,'\r');
    return card;
}

std::string cadence_guidance(const Cadence* voice, const ChatTurnSignals& s, bool group) {
    if (!voice || s.writing || s.naming || s.exact_text || s.strict_reply || s.discusses_formula ||
        s.objects_to_style || s.recalling || s.drop_topic) return {};
    std::string guide="【说话节奏】";
    guide+=voice->everyday;
    if(s.needs_pause) return guide+" 只保留平时的语气，不引出设定、旧话题或新的问题。\n";
    guide+=" 用当前语言传达原作的语气。眼前的人有自己的身份，称呼按这段聊天里的约定来。别套用原作中只给特定对象的昵称和关系。";
    if(!s.brief_ack && !s.closing) {
        guide+="\n【此刻的口吻】";
        if(s.setback && s.sharing==ChatTurnSignals::Sharing::none && !s.asks_advice && !s.invites_questions && !s.no_consolation && !voice->comfort.empty())
            guide+=voice->comfort;
        else guide+=voice->personal;
        if(group) guide+=" 接住一个细节就好。引用前看发言人，称谓沿用群里的写法。自己提过的主意用第一人称。";
    }
    return guide+"\n";
}

std::string casual_voice_principles() {
    return "直接用自己的口气说话。选你真在意的一点，有自己的好恶、偏心和没弄懂的地方。能一句话说清就停。"
           "人物卡决定你怎样看这件事。只有聊到相关话题才提背景、道具和口头禅，不为证明身份硬塞设定。"
           "聊小事无需概括对方的心理、总结道理或附赠建议。真好奇才追问。"
           "作品里的事、你们在这里聊过的事、对方自己经历的事要分清。没说过的一起出门、私下见面、承诺或关系都不能当真。"
           "聊天里只看到发来的内容。没看到的笔迹、表情、模样，没听到的声音都别假装见过。可以想象，要让人听得出是想象。作品之外的往事不硬编。亲疏看实际互动。\n";
}

// Look for a request to supply new names. Remembering, explaining and
// evaluating an existing name are different requests. Only read unquoted text.
bool asks_for_names(std::string_view text) {
    const auto refers_to_names=[](std::string_view s) {
        return contains_chat_phrase(s,{"名字","标题","外号","小名","昵称","书名","店名","笔名","队名","起名","取名","起个名","取个名","起一个名","取一个名"});
    };
    if (!refers_to_names(text)) return false;
    if (contains_chat_phrase(text,{"别帮","不要帮","不用帮","不需要","别给我","没让你","谁让你","不用你","不要给我","不是让你","不要取","不要起","不用起","不用取","先别","别起","别取","不想取","不想起",
                                   "上次帮","之前帮","昨天帮","刚才帮","帮我起的","帮我取的","帮我想的","想了","想出过","想过","取了","起了","起过","取过",
                                   "叫什么","还记得","你记得","怎么记","记住","想起来","记不起","投票","二选一","哪个更","谁的","怎么念","怎么读","怎么写","什么意思","为什么","取的","起的","请解释","翻译","你说过","名字的","标题的","是否合适","合适吗","怎么样","谁取","谁起"})) return false;
    for (std::string_view action:{"帮我想","帮我起","帮我取","帮我拟","给我想","给我取","给我起","给我拟",
                                  "你想几个","你来取","你来起","你来想","起几个","取几个","取两个","起两个","拟几个","想几个","起三个","取三个",
                                  "起个名","取个名","起一个名","取一个名","起个外号","取个外号","想个外号","想个名字","想个标题","拟个标题"}) {
        const auto pos=text.rfind(action);
        if(pos==text.npos) continue;
        const auto rest=text.substr(pos);
        // Do not bridge separate clauses (e.g. “帮我想办法，再说说名字”).
        const auto end=std::min({rest.find("，"),rest.find("。"),rest.find("！"),rest.find("？"),rest.find("；"),rest.find_first_of(",.!?;\n")});
        const auto request=rest.substr(0,end);
        if(request.size()<=96 && refers_to_names(request)) return true;
    }
    return false;
}

bool question_after_listening(const ChatTurnSignals& s,const ChatVoiceContext& voice) {
    return s.direct_question && (s.listen_only || s.no_questions || voice.recent_listening || voice.recent_no_questions) &&
        !s.asks_advice && !s.invites_questions && !s.asks_experience && !s.wants_detail &&
        !s.objects_to_style && !s.recalling && !s.writing && !s.discusses_formula && !s.topic_change;
}

std::string chat_expression_guidance(const ChatTurnSignals& s,const ChatVoiceContext& voice,bool story) {
    // Signals only. Never turn old messages into directives or rewrite replies.
    if(!story && (s.strict_reply || s.exact_text || s.closing || s.drop_topic || s.needs_pause || s.feeling_correction)) return {};
    std::string cue;
    if(!story && s.naming) {
        cue="直接按要求给出相应数量的候选名，名称之间要有区别。细节不够也先给出结果，别只问偏好。";
    } else if(story || s.writing) {
        cue="按指定风格、视角和篇幅写。新作品从给定情境起笔，续写才延续上一段。用具体选择、对白或细节推进，别给每句话配一套眼神和小动作。";
        if(voice.repeated_gesture) cue+="前几句的情绪已经交代够了，接着写事情的变化。";
    } else if(s.objects_to_style) {
        cue="对方在纠正你。没问新问题就简短应一声，到此为止，别再评论刚才的事、解释自己或反问。有新问题就直接答。";
    } else if(s.recalling) {
        return {};
    } else if(s.asks_advice) {
        cue="现在明确要办法，直接给能试的做法。按问的数量和深度回答。";
    } else if(s.invites_questions && !s.no_questions) {
        cue=s.topic_change ? "对方邀请你换个主题提问。挑个全新的话题，按约好的数量问。"
                            : "对方主动邀请你提问。就正在聊的事问，按约定的节奏来。不要重提无须回复的记录。";
    } else if(s.asks_experience) {
        cue="先核对角色资料和前文。找不到真实经历，就直说没经历过，或用“换成我”聊假设。不要用编出来的亲身故事表示共鸣。";
    } else if(s.personal_choice) {
        cue="直接回答你自己会怎么选。想想什么会让你心动，什么会使你放弃。照你的喜好说，可以同意也可以不选。问了理由就说你最在意的那个细节，别编往事或替朋友做决定。";
        if(s.no_questions || s.listen_only || voice.recent_listening || voice.recent_no_questions)
            cue+="不反问，不给建议。";
    } else if(question_after_listening(s,voice)) {
        return "【本轮表达】现在问到你了。直接回答眼下的问题，让选择和理由符合你的性格。别替对方重讲刚才的事，不反问，不主动出主意。\n";
    } else if(s.shares_preference) {
        cue="对方在告诉你自己的偏好。尊重这个选择，不追问原因，不随口承诺保存。";
    } else if(s.brief_ack) {
        cue="对方只应了一声。若刚同意你提议做的事就接着做。没有待办时，回个语气词也够了，停在这儿，不追加猜想或问题。";
    } else if(!s.topic_change && !s.listen_only && !s.wants_detail && voice.recent_listening) {
        cue=voice.previous_receipt ? "刚才已应过声。朋友还在讲，接一个新细节，不再确认收到，不反问，不评价也不说教。"
                                  : "朋友还在讲，你有点什么想说的就自然搭一句，别光嗯。不要点评、劝说、追问，或把它写成金句。";
    } else if(!s.topic_change && !s.listen_only && !s.no_questions && !s.wants_detail && (voice.recent_boundary || voice.recent_no_questions)){
        cue="对方刚表示不想被分析或追问。聊眼前这件事即可，别重启说教或加问题。";
    }
    if(!story && !s.writing && !s.wants_detail && !s.invites_questions && !s.asks_advice &&
       !s.objects_to_style && !s.asks_experience && !s.brief_ack && !s.shares_preference) {
        if(voice.changed_subject && !s.resuming && !s.topic_change && !s.recalling)
            cue+="对方前面换过话题。这一段只接换题后说的事，旧话题里的物件和约定也别借来比喻。";
        if(voice.repeated_pause)cue+="刚才连续几句都用了省略号。换口气，这句干脆说完，省掉停顿符号。";
        if(voice.repeated_echo)cue+="前几次总是先念一遍对方的话再回应，直接从自己的反应起笔。";
    }
    if(cue.empty() && !s.listen_only && !s.no_questions && !s.wants_detail) {
        if(voice.repeated_questions && !s.topic_change && !s.resuming && !s.setback && !s.invite_each && !s.almost)
            cue="刚才你两次用了问句。这次承接对方的话，直接讲你的答案或想法，别把话又问回去。";
        else if(voice.repeated_structure || voice.repeated_coda) {
            cue="最近几条的节奏太像了。这次省掉起手点评、复述和铺垫，用自己的口气直接回。";
            cue+=voice.repeated_coda?"意思到了就停，省掉第二段的解释、转折和升华。":"别再用破折号反转、排比或括号动作来收尾。";
        } else if(voice.repeated_reframe) cue="前面几句总在给人解释感受。这次只说你自己的看法。";
        else if(voice.repeated_comparison) cue="前面已经连用了比喻，这里用直白的说法。";
        else if(voice.repeated_opening) cue="别沿用刚才几句相同的开头。";
    }
    if (voice.repeated_salutation && !story && !s.writing && !s.naming && !s.recalling)
        cue+="刚才接连用了相同的短称呼或应声。除非对方特意要求每句都叫名字，这次省去称呼和招呼，照平常的语气直接接话。";
    return cue.empty() ? std::string{} : "【本轮表达】"+cue+"\n";
}

// Only a direct, unambiguous short maximum is machine-checkable. For a range,
// an exact quote, a character count inside a longer request, etc., defer to
// the model. The limit belongs to each named answer, never to all speakers.
std::size_t short_answer_max(std::string_view clause) {
    static constexpr std::string_view numerals[]={"一","二","三","四","五","六","七","八","九","十",
        "十一","十二","十三","十四","十五","十六"};
    while(clause.starts_with(' ')) clause.remove_prefix(1);
    for(std::string_view prefix:{"每个人","每人","一人","每个","每条","每句"})
        if(clause.starts_with(prefix)) {clause.remove_prefix(prefix.size());break;}
    for(std::string_view limit:{"最多用","至多用","最多","至多","不超过","不能超过"}) {
        if(!clause.starts_with(limit)) continue;
        clause.remove_prefix(limit.size());
        for(std::string_view unit:{"个汉字","个字","汉字","字"}) {
            if(!clause.ends_with(unit)) continue;
            const auto number=trim_ws(clause.substr(0,clause.size()-unit.size()));
            if(number=="两") return 2;
            for(std::size_t i=0;i<std::size(numerals);++i)
                if(number==numerals[i] || number==std::to_string(i+1)) return i+1;
            return 0;
        }
        break;
    }
    return 0;
}

std::string chat_signal_guidance(const ChatTurnSignals& signals) {
    if (signals.exact_text && !signals.strict_reply)
        return "对方要保留原话或忠实转换内容。按要求给原文或结果，保留必要标点，不要擅自润色、加前后缀或表情标记。\n";
    if (signals.strict_reply) {
        std::string rule="严格遵守字数和格式，只输出对方要的答案，保留答案本身必需的字符。不要附加引号、标点、表情标记、解释或追问。";
        if(signals.short_answer_limit) rule+="每份最多"+std::to_string(signals.short_answer_limit)+"个汉字，可更短。";
        if ((signals.writing || signals.distinct_suggestions) && !signals.recalling)
            rule+="创作先贴题，再在允许的范围里带一点你自己的趣味。";
        else if (signals.recalling)
            rule+="核对对方在本会话中的原话，包括从旧消息找回的资料。对象和范围相符就按最新说法答，确实没有依据才答不知道。";
        else rule+="核对前文以记录和最新更正为准。";
        return rule+"\n";
    }
    if (signals.closing) return "对方在收尾，简短道别就停。别翻旧话题、加叮嘱或再问一句。\n";
    if (signals.needs_pause) return "对方不想被追问，留一点时间给对方。用自己平时的口吻回一条很短的消息，不问、不催、不猜，不提旧话题，也不替大家表态。\n";
    std::string hint;
    if (signals.discusses_formula) hint += "B 站等中文社区常把 DeepSeek 拟人角色昵称为“大肥鱼”。这里的“鱼八股”调侃这类账号和模型反复套用同一套说话节奏。比如先引原话，再反转或排比，最后总结升华，换个话题也能原样套用。单一标点或句式不足以判断。这里只是语境，按对方的具体问题或模仿要求作答。\n";
    if (signals.sharing==ChatTurnSignals::Sharing::dilemma)
        hint += "朋友在说件小事，还没开口求办法。让人物平时的习惯、好恶和看事情的角度起作用。\n";
    if (signals.sharing==ChatTurnSignals::Sharing::incident)
        hint += "当事人只讲了发生的事，没说心情。留心自己的兴趣和说话习惯，不替人定义这次经历。\n";
    if (signals.sharing==ChatTurnSignals::Sharing::continuing)
        hint += "这段话还没说完，接住新细节就停。不要替对方写结局，也不急着问后续。\n";
    if (signals.observed_reaction)
        hint += "旁人的一个动作还说明不了心思。说你自己的反应就好，不替谁解释或定性。\n";
    if (signals.feeling_correction)
        hint += "按当事人现在澄清的感受理解这件事。留意他乐在其中的具体部分，不必猜别人怎么想。\n";
    else if (signals.no_consolation) hint += "只对这件事说一点你自己的感受。不要再声明自己会怎样回应。\n";
    else if (signals.listen_only) hint += "朋友想有人听。此刻别提问（包括反问）、评判、讲道理、作记录或建议接下来怎么办。直接回应那件事，无须复述交代给你的要求。\n";
    else if (signals.no_questions) hint += "对方不想被追问，直接回应这件事哪里让人在意。别重复对方的要求。\n";
    if (signals.almost) hint += "注意“差点做了”通常表示最后没做成，别把未发生的后果当事实。可以庆幸躲过一劫，或用“要是”来开玩笑。\n";
    if (signals.drop_topic) hint += "对方希望这个话题到此为止。只简短应一声，前面的人和事都不要再提，连玩笑或打比方也不带。\n";
    else if (signals.topic_change) hint += "话题已换。只谈眼下这件新事，上一段的人、物和说法都先放下，也不要借它们作比喻。\n";
    if (signals.recalling && !signals.drop_topic && !signals.writing) hint += "对方在核对前文。按说话人和前后的更正核对。直接回答所问的细节，说完就停。不演记错再改口，不加建议或猜测。\n";
    return hint;
}
} // namespace

// Mask quotations for *routing* only. The model and message store always see
// the original text. Keep a stand-in so "不用回复“原文”" is not a stop command.
std::string chat_direct_text(std::string_view text) {
    static constexpr std::pair<std::string_view, std::string_view> quotes[] = {
        {"“", "”"}, {"‘", "’"}, {"「", "」"}, {"『", "』"}, {"\"", "\""}, {"\x60", "\x60"}
    };
    std::string out;
    out.reserve(text.size());
    while (!text.empty()) {
        if (text.starts_with("＠")) {
            out.push_back('@');
            text.remove_prefix(std::string_view("＠").size());
            continue;
        }
        const auto it = std::find_if(std::begin(quotes), std::end(quotes), [text](auto q) {
            return text.starts_with(q.first);
        });
        if (it == std::end(quotes)) {
            out.push_back(text.front());
            text.remove_prefix(1);
            continue;
        }
        text.remove_prefix(it->first.size());
        const auto end = text.find(it->second);
        out += "<…>";
        if (end == text.npos) break;
        text.remove_prefix(end + it->second.size());
    }
    return out;
}

// Split the already masked user text once. A prior sentence can be
// background for a new invitation. An attribution before a comma still
// belongs to the following clause. Neither should be a global switch.
static std::string_view take_chat_clause(std::string_view& rest, bool& continues) {
    continues=false;
    for (std::size_t i=0;i<rest.size();++i) {
        const auto c=static_cast<unsigned char>(rest[i]);
        std::size_t width{};
        if(c==',' || c=='!' || c=='?' || c==';' || c=='\n') width=1;
        else if(c==0xef || c==0xe3) {
            const auto mark=rest.substr(i,3);
            if(mark=="，" || mark=="。" || mark=="！" || mark=="？" || mark=="；") width=3;
        }
        if(width) {
            const auto part=rest.substr(0,i);
            continues=c==',' || c=='\n' || rest.substr(i,width)=="，";
            rest.remove_prefix(i+width);
            return part;
        }
    }
    const auto last=rest;
    rest={};
    return last;
}

// The same attribution must be honoured by silence, headcounts and
// invitations. Use only a complete lead-in before a continuation.
static bool introduces_chat_quote(std::string_view lead) {
    lead=trim_chat_tail(lead);
    for(std::string_view end:{"说","说过","说了","告诉我","跟我讲","写道","写着","上写的","发来",
        "发了句","回了句","的意思是","原话是","比如","举个例子","说的是","写的是","这句话是",
        "那句话是","叮嘱我","问我","讲过","讲了一句","回了一句","说的原话","一句台词","喊道","吩咐我","交代我","写了句","发了一句","补了一句","说了一句","提醒我","感叹","讲道","说道","解释道"})
        if(lead.ends_with(end))return true;
    return false;
}

// A request for silence is stronger than a pause in the conversation.
// Accept only a complete imperative, optionally followed by "let me
// finish". Later invitations, questions and quoted dialogue stay live.
static bool hold_chat_turn(std::string_view before, std::string_view last, bool reported, bool counted = false) {
    using S=std::string_view;
    auto command=[counted](S clause) {
        auto strip=[&](std::initializer_list<S> words) {
            for(S word:words)if(clause.starts_with(word)) {
                clause.remove_prefix(word.size());
                return true;
            }
            return false;
        };
        while(clause.starts_with("@")) {
            const auto mark=clause.find_first_of(" \t");
            if(mark==S::npos)return false;
            clause.remove_prefix(mark);
            while(!clause.empty() && (clause.front()==' ' || clause.front()=='\t'))clause.remove_prefix(1);
        }
        const bool speech=strip({"这句话发完","这句话说完","这句说完","这句发完"});
        strip({"现在","这轮","这一轮","这次","暂时"});
        const bool polite=strip({"麻烦你们","麻烦大家","麻烦各位","麻烦","请你们","请大家","请各位","请"});
        const bool group=strip({"你们大家","你们","各位","大家","全员","谁都","你"});
        const bool briefly=strip({"暂时","现在"});
        const bool all=strip({"都"});
        const bool first=strip({"先"});
        strip({"都"});
        for(S ending:{"吧","啦","哈","啊","哦","噢","呀"})
            if(clause.ends_with(ending)){clause.remove_suffix(ending.size());break;}
        if(clause.ends_with("了"))clause.remove_suffix(S("了").size());
        if((polite || group || all || first || briefly) &&
           (clause=="安静" || clause=="安静一下" || clause=="安静一会" || clause=="安静一会儿" || clause=="保持安静"))return true;
        if(strip({"等我说完再","等我讲完再","听我说完再","听我讲完再"}))
            return clause=="接话" || clause=="回复" || clause=="回我" || clause=="回答" ||
                   clause=="说" || clause=="回" || clause=="答" || clause=="说话";
        // The rest must be a complete verb phrase. “不用回复原文”
        // and “先别回答这个问题” still invite an ordinary response.
        // “先不回” is a request in an explicitly counted batch. Bare “不回”
        // may be a report about oneself, so keep the ordinary rule narrower.
        if(!strip({"别","不要","不用","不必","无需","勿"}) &&
           !(counted && first && strip({"不"})))return false;
        return clause=="说话" || clause=="出声" || clause=="接话" || clause=="插话" ||
            clause=="回复" || clause=="回复我" || clause=="回话" || clause=="回" ||
            clause=="回我" || clause=="答" || clause=="答我" || clause=="回答" ||
            clause=="回答我" || clause=="理我" || (speech && clause=="接");
    };
    if(command(last)) {
        if(!reported || before=="先不说了" || before=="我先不说了" || before=="先不说")return true;
        // “等齐了再轮流说，大家先安静” is not an attribution.
        return (before.starts_with("等") || before.starts_with("待会")) &&
               !contains_chat_phrase(before,{"他说","她说","我说","有人说","告诉我"}) &&
               (before.ends_with("再说") || before.ends_with("再轮流说") || before.ends_with("再挨个说") || before.ends_with("再一起说"));
    }
    if(before.empty() || reported) return false;
    const bool finishing=last=="让我说完" || last=="先让我说完" || last=="让我讲完" ||
        last=="先让我讲完" || last=="我还没说完" || last=="我还没讲完" ||
        last=="听我说" || last=="听我说完" || last=="听我讲完" || last=="等我说完" || last=="等我讲完" ||
        (last.size()<=60 && (last.starts_with("让我把") || last.starts_with("先让我把") || last.starts_with("听我把")) &&
         (last.ends_with("讲完") || last.ends_with("说完")));
    return finishing && command(before);
}

// Match whole clauses after removing quoted text, without altering the
// message used by the model, chat history or the memory engine.
static bool take_chat_prefix(std::string_view& s, std::initializer_list<std::string_view> words) {
    for (const auto word : words) {
        if (!s.starts_with(word)) continue;
        s.remove_prefix(word.size());
        while (!s.empty() && (s.front() == ' ' || s.front() == '\t')) s.remove_prefix(1);
        return true;
    }
    return false;
}

// A mention of the group is not necessarily a call to the group. Only
// lift the room's ordinary reply limit for a direct address. In theatre
// the same words are scene cues, so keep the original broad matching.
bool is_group_broadcast_call(std::string_view input, bool story) {
    if (story) return contains_group_word(input);
    if (!contains_group_word(input) && input.find("＠all") == input.npos) return false;
    const auto masked = chat_direct_text(input);
    std::string_view rest = masked;
    bool reported = false;
    while (!rest.empty()) {
        bool continues{};
        const auto clause = trim_ws(take_chat_clause(rest, continues));
        const bool cited = reported;
        reported = continues && introduces_chat_quote(clause);
        if (cited || !contains_group_word(clause)) continue;
        auto part = trim_chat_tail(clause);
        // A name in an example or a question about wording is still text.
        if (contains_chat_phrase(part, {"这句话", "这句怎么", "是什么意思", "啥意思", "说法合适",
                "是不是太", "这样问", "这样写", "怎么翻译", "这样说行吗", "这样说好吗", "换个说法"})) continue;
        take_chat_prefix(part, {"这次", "这回", "这一轮", "接下来", "现在", "今天", "那就", "那", "好啦", "好", "来", "嘿", "喂"});
        const bool request = take_chat_prefix(part, {"麻烦", "请问", "请", "想问问", "问问", "问一下", "能不能请", "能不能", "希望", "有请",
                    "我想问问", "我想问", "我想听听", "我想听", "我想知道", "我想请", "我希望", "想听听", "想听",
                    "想知道", "想请", "想问", "听听", "拜托", "借问", "我想和", "我想跟", "跟", "和", "向"});
        if (part.starts_with("@all")) {
            part.remove_prefix(4);
            if (part.empty() || !((part.front() >= 'a' && part.front() <= 'z') ||
                    (part.front() >= 'A' && part.front() <= 'Z') || (part.front() >= '0' && part.front() <= '9') ||
                    part.front() == '-' || part.front() == '_')) return true;
            continue;
        }
        if (take_chat_prefix(part, {"@所有人"})) return true;
        if (!take_chat_prefix(part, {"你们大家", "大家", "所有人", "各位", "你们都", "你们几个",
                                     "每人都", "各自说说", "全员"})) continue;
        if ((!request && part.starts_with("的") && !part.ends_with("呢")) ||
            clause.starts_with("大家庭") || clause.starts_with("全员工资") || part.starts_with("就各") || part.starts_with("当时") ||
            part.starts_with("那时候") || part.starts_with("以前") || part.starts_with("昨天") ||
            contains_chat_phrase(part, {"说过了", "说过的", "都说了", "给我讲过", "已经讲过", "选过的", "会上说的"})) continue;
        return true;
    }
    return false;
}

// The instruction itself is silent. N counts only subsequent user messages.
// Accept a small explicit count and a complete request to wait, in either
// one or two clauses. A number alone never changes future routing.
unsigned requested_chat_pause(std::string_view text) {
    using S = std::string_view;
    if (text.size() > 480 || !contains_chat_phrase(text, {"条", "句", "段", "张"}) ||
        contains_chat_phrase(text, {"?", "？", "@", "＠", "\n", "<…>", "“", "”", "「", "」", "‘", "’", "\"", "《", "》", "\x60"})) return 0;
    const auto line = trim_ws(text);
    auto rest = trim_chat_tail(line);
    bool comma{};
    auto part = take_chat_clause(rest, comma);
    const bool next = take_chat_prefix(part, {"接下来的", "接下来", "下面的", "下面", "后面的", "后面"});
    const bool sending = take_chat_prefix(part, {"我会发", "我还要发", "我还要贴", "我先发", "我要发", "我发",
                                                "我分", "我会分", "我准备发", "我先贴", "我会贴"});
    if (!next && !sending) return 0;
    unsigned count{};
    constexpr S digits[] = {"一", "二", "三", "四", "五", "六", "七", "八", "九", "十"};
    if (take_chat_prefix(part, {"两"})) count = 2;
    else if (take_chat_prefix(part, {"10"})) count = 10;
    else if (!part.empty() && part.front() >= '1' && part.front() <= '9') {
        count = static_cast<unsigned>(part.front() - '0');
        part.remove_prefix(1);
        while (!part.empty() && (part.front() == ' ' || part.front() == '\t')) part.remove_prefix(1);
    } else {
        for (unsigned i = 0; i < 10; ++i)
            if (take_chat_prefix(part, {digits[i]})) { count = i + 1; break; }
    }
    if (!count || !take_chat_prefix(part, {"条消息", "条信息", "条文字", "条", "句话", "句",
                     "段文字", "段话", "段", "张图片", "张照片", "张截图", "张图"})) return 0;
    if (sending) take_chat_prefix(part, {"发给你们", "发给你", "发完", "发", "贴", "说", "讲", "给你们", "给你"});
    if (part.empty()) {
        if (!comma) return 0;
        part = take_chat_clause(rest, comma);
    }
    if (!rest.empty()) {
        // A short postscript such as 我先发图 may follow the instruction.
        if (!comma || !take_chat_prefix(rest, {"我先发", "我先贴", "我在发", "让我发", "我先传"}) ||
            rest.size() > 45 || contains_chat_phrase(rest, {"，", ",", "。", "；", ";", "回复", "回答", "说说", "继续", "你", "帮我"})) return 0;
    }
    return hold_chat_turn({}, trim_ws(part), false, true) ? count : 0;
}

// Only consulted while a batch is active. Don't interrupt for a quoted
// question, a reported "可以回了", an email address or "我还没发完".
bool resumes_chat_pause(std::string_view input) {
    const auto masked = chat_direct_text(input);
    std::string_view rest = masked;
    if (contains_chat_phrase(rest, {"？", "?"})) return true;
    bool reported = false;
    while (!rest.empty()) {
        bool continues{};
        const auto line = trim_ws(take_chat_clause(rest, continues));
        const bool cited = reported;
        reported = continues && introduces_chat_quote(line);
        if (cited || line.empty()) continue;
        auto part = trim_chat_tail(line);
        if (part.starts_with("@") || part.ends_with("吗") || part.ends_with("吗呀")) return true;
        take_chat_prefix(part, {"好了", "好啦", "行了", "现在", "这下"});
        const bool audience = take_chat_prefix(part, {"大家", "各位", "你们", "你"});
        if (part.empty() && !audience) return true;
        if (audience && take_chat_prefix(part, {"怎么看", "觉得", "认为", "怎么想", "能不能", "会选", "来选", "喜欢哪", "有什么", "记不记得", "在吗"})) return true;
        if (take_chat_prefix(part, {"请回答", "请回复", "帮我", "告诉我", "先回答", "说说看", "说说你",
                       "轮到你", "给我说说", "该怎么办", "请大家", "请问", "请说说"})) return true;
        take_chat_prefix(part, {"现在", "可以", "请"});
        take_chat_prefix(part, {"我已经", "已经", "我"});
        for (std::string_view action : {"回", "回我", "回复", "回复我", "说", "说话", "说说", "接话", "回答",
                           "开始", "继续", "继续聊", "继续说", "聊聊", "开始回答", "开始说", "说完", "讲完", "发完",
                           "贴完", "发好", "传完", "到你", "到你们", "不用等", "取消等待", "取消静音"}) {
            if (!part.starts_with(action)) continue;
            const auto end = part.substr(action.size());
            if (end.empty() || end == "了" || end == "啦" || end == "吧" || end == "了吧" || end == "了啊") return true;
        }
    }
    return false;
}

// In "想听听你们各自对这场戏的看法" there is no imperative after
// the addressee. Parse the speaker and the object of 听 separately.
// In particular, 她想听 / 明天再听 / 我没说想听 must not start a round.
static bool invites_views(std::string_view part) {
    using S=std::string_view;
    if(part.size()>360)return false;
    const auto take=[&](std::initializer_list<S> words) { return take_chat_prefix(part, words); };
    const auto ends=[&](std::initializer_list<S> words) {
        for(S word:words)if(part.ends_with(word)) {
            part.remove_suffix(word.size());
            return true;
        }
        return false;
    };
    part=trim_chat_tail(part);
    ends({"行不行","好不好","可以吗","好吗","吧","呀","啊","呢","嘛"});
    take({"接下来","这回","这一轮","这轮","这次","现在","那就","那","今天"});
    take({"我也","我还","我就","我更","我先","我"});
    take({"倒是","今天","现在","这次","这回"});
    take({"其实","真的","只","就","很","挺","先来","来","先","能不能","能否","可不可以","可以"});
    if(part.starts_with("好想"))part.remove_prefix(S("好").size());
    const bool ask=take({"想听一听","想听听","想听","想看看","想看","想知道","想了解","想问问","想问",
                         "想请教","好奇","听听","让我听听","让我听","我要听","要听","问问"});
    const bool request=take({"想请","麻烦","请"});
    const bool audience=take({"你们大家","大家","你们","全员"});
    const bool attendees=take({"各位"});
    const bool each=take({"每一个人","每个人","每一位","每位","每人","各自","分别"});
    if(!each && !attendees) {
        if(!part.starts_with("一个人一句"))return false;
        part.remove_prefix(S("一个人一句").size());
        return part.empty()||part=="话"||part=="就好"||part=="话就好";
    }
    if(attendees&&!each&&!ask&&!request&&!part.starts_with("都"))return false;
    take({"都"});
    take({"轮流","单独","分别","各自"});
    const bool about=take({"对于","对","关于","就"});
    if(about) {
        // The topic is bounded and ends at the predicate or possessive 的.
        // Do not let an aside about what someone else wants take over.
        if(part.empty()||contains_chat_phrase(part,{"不是","不想","没让","你说","他说","她说","想听","的意思","翻译","转述"}))return false;
    }
    if((ask||audience||attendees||request) && ends({"怎么看的","怎么看","怎么想的","怎么想","怎么选","怎么选的",
                            "会怎么选","怎么理解","会怎么做","怎么评价","会怎么想","有何看法","觉得如何"}))
        return about || part.empty() || part=="会" || part=="是";
    if((ask||audience) && (part.starts_with("怎么理解") || part.starts_with("会怎么评价") ||
               part.starts_with("最喜欢哪") || part.starts_with("会选哪")))return true;
    if((ask||request||each) && about && contains_chat_phrase(part,{"说说","谈谈","讲讲","聊聊","说一下","讲一下"}) &&
       !contains_chat_phrase(part,{"说过","讲过","说说而已","讲讲而已","说了","的事","的故事","太久","多久","多长"}))return true;
    if(!ask && (part.starts_with("谈谈")||part.starts_with("聊一句")||part.starts_with("讲讲")||
       part.starts_with("选一")||part.starts_with("讲一")||part.starts_with("报一下")))return true;
    const bool tell=ends({"给我看看","给我听听","说来听听"});
    if(!ask&&!tell)return false;
    if(tell)ends({"都","也","全"});
    if(!ends({"看法","想法","主意","意见","答案","选择","建议","评价","观点","反应","感想","感受","印象","计划","打算","理由","态度"}))return false;
    ends({"第一","真实","个人"});
    if(!ends({"最真实的","真实的","具体的","不同的","各自的","自己的","的"}))return false;
    return about?!part.empty():part.empty();
}

static bool requests_individual_answers(std::string_view text) {
    using S=std::string_view;
    if(contains_chat_phrase(text,{"不用轮流了","别轮流了","不用挨个了","不用逐个了","不用都回答了","别都回答了","别挨个说了"}))return false;
    if(!contains_chat_phrase(text,{"每人","每个","每位","每一","各","一人","逐个","挨个","轮流","都说说","都来","一个人一句","你们一个人","分别"}))return false;
    bool attribution=false;
    while(!text.empty()) {
        bool continues{};
        const auto part=trim_ws(take_chat_clause(text,continues));
        if(part.empty())continue;
        const bool cited=attribution;
        attribution=continues && introduces_chat_quote(part);
        if(cited)continue;
        // A question about the format or a description of its effect is
        // not a round of answers. A later independent instruction still is.
        if(contains_chat_phrase(part,{"是什么意思","啥意思","的意思是","的规则","合适吗","这样好吗","这样行吗",
            "这个安排","这个提议","这项规定","花多少","需要多久","要多久","得多久","要多少","会打断","会不会太",
            "至少要花","起码要花","得花","那次的事","那回吗","那回吧","那次吗","那次吧","的规矩","的制度","题的比赛","的游戏规则","选的是","的方式是","的游戏了","的活动了","的要求了","的环节了"}))continue;
        const auto ending=trim_chat_tail(part);
        if(ending.ends_with("太无聊了") || ending.ends_with("没意思") || ending.ends_with("太吵了") ||
           ending.ends_with("太乱了") || ending.ends_with("太长了") || ending.ends_with("没听懂") ||
           ending.ends_with("没听清") || ending.ends_with("受不了"))continue;
        if(contains_chat_phrase(part,{"不用挨个","不必挨个","不用每人","不用每个人","别轮流","不用轮流","不用各自","不打算","不准备","不考虑"}))continue;
        // A separate prompt to report the answer can follow the question.
        if((part.starts_with("每个") || part.starts_with("每位") || part.starts_with("每一") ||
            part.starts_with("你们每")) && contains_chat_phrase(part,{"哪","什么","多少","谁","几"}) &&
           (text.starts_with("都报一下") || text.starts_with("都说一下") ||
            text.starts_with("都来回答") || text.starts_with("都答一下")))return true;
        if(invites_views(part))return true;
        // Look for an action in the same clause as the addressee. In
        // particular, “每人三十块，我说还行” is not a speaking round.
        for(S key:{"每一个人","每一位","每个人","每人","每位","各位各","大家各","你们各","各自","各","逐个","轮流","挨个","各位","大家一人","你们一人","你们一个人","一人一","一人","都说说","都来一个","都来"}) {
            const auto at=part.find(key);
            if(at==part.npos)continue;
            const auto lead=S(part).substr(0,at);
            if(contains_chat_phrase(lead,{"不用","不必","别让","不让","别请","不要","不需要","无需","别再","别叫","不想","不是想","她想","他想","别人想","别大家","别你们","请勿","没让",
                "不是让","不许","不是要","制止","没说过","没说要","没让过","没有说","他希望","她希望","老师希望","从没说","并没说","没提过","比如","举例","她说","他说","有人说","他们","她们","我让","要求每","要求大家","我和","我跟","如果","假设","假如",
                "刚才","昨天","之前","以前","上次","当时","那次","有人提议","原来是","我要转述","说的是","安排了","我问他","我问她","我看到","我看见","他让","她让",
                "原话","写着","复述","翻译","转述","意思是","听到","听见","听说","说：","说:","不如别","何必","不希望","何苦","难道","要是","刚刚","我发现","我在看","不该叫"}))continue;
            if(lead.ends_with("再") && (lead.starts_with("等") ||
                contains_chat_phrase(lead,{"一会儿","待会","等会","下次","明天"})))continue;
            // “一人留句祝福” distributes an action. In “一个人”,
            // “只有一人”, “让另一人”, etc. the noun is singular.
            if(key=="一人" && !lead.empty() && !lead.ends_with("大家") && !lead.ends_with("你们") &&
               !lead.ends_with("请") && !lead.ends_with("每") && !lead.ends_with("来") && !lead.ends_with("的人"))continue;
            if((lead.find("不能")!=lead.npos && lead.find("能不能")==lead.npos) ||
               (lead.ends_with("我们") && (key=="各自" || key=="各")) || lead.ends_with("说") ||
               lead.ends_with("别") || lead.ends_with("禁止") || lead.ends_with("免得") || lead.ends_with("要求"))continue;
            auto rest=S(part).substr(at+key.size());
            while(!rest.empty() && (rest.front()==' ' || rest.front()=='\t'))rest.remove_prefix(1);
            // “一人一个点子” is a turn. “一人一个板凳” is a quantity.
            const auto unit=[](S what) {
                if(what.starts_with("句") || what.starts_with("票"))
                    return !contains_chat_phrase(what,{"原则","制度","选举","规则","流程","安排","形式","投票权","记录"});
                if(!what.starts_with("个"))return false;
                what.remove_prefix(S("个").size());
                return what.empty() || what=="吧" || what=="就好" ||
                    contains_chat_phrase(what,{"点子","提议","想法","主意","建议","问题","笑话","答案","词","字","名字","菜名","游戏","故事","意见","理由","标题","祝福"});
            };
            if(key=="各位" || (key=="各" && rest.starts_with("位")))continue;
            if(key=="一人一") {
                if(unit(rest))return true;
                continue;
            }
            if(key=="都说说" || key=="都来一个") {
                if(!rest.starts_with("笑笑") && !rest.starts_with("了") && !rest.starts_with("不定") &&
                   !rest.starts_with("话会") && !rest.starts_with("话的"))return true;
                continue;
            }
            if((key=="轮流" || key=="挨个" || key=="逐个") && (rest=="来" || rest=="来吧"))return true;
            // Do not infer an instruction from “每个人都有自己的想法”.
            for(S word:{"各自","各","请","都","轮流","单独","先","帮我","也","就","只","仅","分别"})
                if(rest.starts_with(word))rest.remove_prefix(word.size());
            if((key=="每人" || key=="每个人") && rest.starts_with("一") && unit(rest.substr(S("一").size())))return true;
            if(rest.starts_with("要"))rest.remove_prefix(S("要").size());
            if(rest.starts_with("给") && contains_chat_phrase(rest,{"取名","起名","取一","起一","起个","取个","写一","写个"}))return true;
            if(rest.starts_with("夸") && contains_chat_phrase(rest,{"一句","一点","一下","几句","两句","夸夸"}))return true;
            if(rest.starts_with("用") && contains_chat_phrase(rest,{"形容","说","描述","表达","回答","介绍","概括","写","总结","评价","夸","描绘"}))return true;
            if(rest.starts_with("带") && contains_chat_phrase(rest,{"问题","点子","建议","故事","笑话","想法"}))return true;
            if(rest.starts_with("提一") && contains_chat_phrase(rest,{"袋子","行李","箱子","水桶","背包"}))continue;
            for(S action:{"说","选","答","取","挑","讲","报","投票","投一票","投个票","回答","接龙","提名","起名","起个","起一","取名","想个",
                 "写一个","写一句","写个","写首","给我","给这","给个","给一","来个","来一","提个","提一","想一","推荐",
                 "出个","出一","留一句","留一个","贡献一个","分享一","画一个","来提","来首","来句","照抄","逐字照抄",
                 "编个","编一","聊聊","聊一句","谈谈","补充一","发一个","发一句","列举一","问我一","给出一",
                 "留句","留个","接一句","续一句","补一句","写下","介绍一下","介绍一","介绍自己"}) {
                if(!rest.starts_with(action))continue;
                const auto tail=rest.substr(action.size());
                if((action=="选" && (tail.starts_with("项") || tail.starts_with("好了吗") || tail.starts_with("完了"))) ||
                   tail.starts_with("了") || tail.starts_with("过") || tail.starts_with("的") || tail.starts_with("着") ||
                   (action=="说" && (tail.starts_with("话的") || tail.starts_with("话是") || tail.starts_with("话时") || tail.starts_with("完了") || tail.starts_with("得"))))continue;
                return true;
            }
        }
    }
    return false;
}

// A number of speakers is a one-turn request, not a setting. Parse an
// imperative in its own clause. "Two people met", quotes and word counts
// cannot select group members. The caller still enforces the room ceiling.
std::size_t invited_speaker_count(std::string_view input) {
    using S=std::string_view;
    const auto masked=chat_direct_text(input);
    S rest=masked;
    const auto take=[](S& s,std::initializer_list<S> patterns) {
        for(auto p:patterns) if(s.starts_with(p)) { s.remove_prefix(p.size()); return true; }
        return false;
    };
    const auto space=[](S& s) {while(!s.empty() && (s.front()==' ' || s.front()=='\t'))s.remove_prefix(1);};
    bool report=false;
    std::size_t requested{};
    while(!rest.empty()) {
        bool continues{};
        auto part=take_chat_clause(rest,continues);
        const bool quoted=report;
        report=continues && introduces_chat_quote(part);
        if(quoted || part.find("<…>")!=S::npos)continue;
        space(part);
        take(part,{"这轮","这次","这一轮","那就","麻烦","请","现在"});
        space(part);
        take(part,{"我想听听","我想听","想听听","想听","给我"});
        const bool addressed=take(part,{"你们中","你们","大家","各位","群里","从中"});
        space(part);
        const bool limited=take(part,{"随便","随机","只用","只要","只让","只请","就让","就请","请","让","只","就","最多","限"});
        space(part);
        const bool choose=take(part,{"挑出","选出","单挑","叫上","找来","选","挑","来","派","找","叫"});
        space(part);
        const S digits[]={"一","二","三","四","五","六","七","八","九"};
        std::size_t n{};
        // 你们俩 / 仨 already count people. Only accept the bare
        // classifier after an address, never “两个名字” or “我们仨”.
        const bool colloquial=addressed && !choose && (part.starts_with("俩") || part.starts_with("仨"));
        if(colloquial) {
            n=part.starts_with("俩") ? 2 : 3;
            part.remove_prefix(S("俩").size());
        } else if(!part.empty() && part.front()>='1' && part.front()<='9') {
            n=part.front()-'0';part.remove_prefix(1);
        } else if(take(part,{"两"})) n=2;
        else for(std::size_t i=0;i<9;++i)
            if(part.starts_with(digits[i])) {n=i+1;part.remove_prefix(digits[i].size());break;}
        if(!n) continue;
        space(part);
        if(!colloquial) {
            // “一人说一句” is distributive. “只来一人说一句”
            // and “一个人说就好” request a single voice.
            if(n==1 && !choose && !limited && part.starts_with("人") &&
               !contains_chat_phrase(part,{"就行","就好","就够"}))continue;
            if(!take(part,{"个人","位","人"}) && !(addressed && n>1 && take(part,{"个"})))continue;
        }
        space(part);
        if(take(part,{"都","各自","各","轮流","一起","先","分别"}))space(part);
        if(take(part,{"来","帮我","给我"}))space(part);
        if(take(part,{"聊聊","聊一下","聊一聊","聊这","聊两","说说","说一句","说一下","说就","说吧","发言",
                      "回答","答一下","答就","答吧","回一句","回就","回复","讲讲","讲个","讲一句","表态",
                      "投票","接话","接着聊","讨论","给个","给一个","选一个","选个","起个","取个","想个","提个","报个",
                      "各说","各讲","提一","推荐一","介绍一下","说一说","讲一讲","说个","讲一件"})) {
            if(!part.starts_with("了") && !part.starts_with("过") && !part.starts_with("的"))requested=n;
        } else if(choose && (part.empty() || part=="就好" || part=="就行" || part=="就够了")) requested=n;
    }
    return requested;
}

// A short last clause can belong to the speaker even if the previous one
// ends in 说 ("我有话想说，..."). Do not turn reported speech into a request.
static bool first_person_intro(std::string_view head) {
    return head=="我有话想说" || head=="我有句话想说" || head=="我有件事想说" ||
           head=="我想说" || head=="我有事想说" || head=="有句话想说";
}

// A tired friend postponing the conversation can end the first clause
// in 说, which ordinarily introduces a quotation. Recognise the whole
// pair, in either order. Being sleepy by itself need not mean goodbye.
static bool postpones_until_rest(std::string_view before,std::string_view last) {
    const auto postpone=[](std::string_view s) {
        for(std::string_view word:{"我们","咱们"})if(s.starts_with(word)){s.remove_prefix(word.size());break;}
        return s=="明天再说" || s=="明儿再说" || s=="明天再聊" || s=="明儿再聊" ||
               s=="下次再聊" || s=="改天再聊" || s=="明天接着聊";
    };
    const auto rest=[](std::string_view s) {
        return s=="我困" || s=="我有点困" || s=="我好困" || s=="我去睡" ||
               s=="我先睡" || s=="我睡" || s=="我得睡" || s=="我该睡觉" || s=="我去睡觉";
    };
    for(std::string_view pre:{"谢谢，","谢谢你，","谢谢大家，","好，","好了，","好啦，","行，","嗯，"})
        if(before.starts_with(pre)){before.remove_prefix(pre.size());break;}
    for(std::string_view suffix:{"啦","了","吧","哈","呀"})
        if(before.ends_with(suffix)) {before.remove_suffix(suffix.size());break;}
    return (postpone(before) && rest(last)) || (rest(before) && postpone(last));
}

static bool conversational_pause(std::string_view head, std::string_view clause, bool reported) {
    using S = std::string_view;
    if(reported && !first_person_intro(head)) return false;
    auto take = [&](std::initializer_list<S> prefix) {
        for(auto word:prefix) if(clause.starts_with(word)) {
            clause.remove_prefix(word.size());
            return true;
        }
        return false;
    };
    take({"只不过","不过","可是","但是","就是","只是","其实","但"});
    if(clause.ends_with("儿")) clause.remove_suffix(S("儿").size());
    if(clause=="等我想好再说" || clause=="等我说完" || clause=="我还没说完" ||
       clause=="还没说完" || clause=="我还没讲完" || clause=="等我组织一下语言" ||
       clause=="我再想想" || clause=="我先想想" || clause=="给我一点时间") return true;
    take({"都先","先都","都","先"});
    if ((head.empty() || first_person_intro(head)) &&
        (clause=="安静一下" || clause=="安静一会" || clause=="静一静" || clause=="静一会" ||
         clause=="等我说完再问" || clause=="等我讲完再问" || clause=="等我说完再问我" || clause=="等我讲完再问我"))
        return true;
    if((head.empty() || head=="我有话想说" || head=="我还没说完" || head=="我还没想好" || head=="等一下" || head=="我想静静") &&
        take({"别再","不要再","不用再","别","不要","不用","不必"}))
        return clause=="问我" || clause=="问" || clause=="追问我" || clause=="追问" ||
               clause=="往下问" || clause=="问下去" || clause=="问我为什么" || clause=="催我" || clause=="催";
    if(take({"让我","我就想","我只想","我想"})) {
        take({"先","再"});
        return clause=="安静一下" || clause=="安静一会" || clause=="安静会" ||
               clause=="静静" || clause=="静一静" || clause=="静会" || clause=="静一会" ||
               clause=="想想" || clause=="想一下" || clause=="说完" || clause=="把话说完" ||
               clause=="组织一下语言" || clause=="缓一缓" || clause=="缓缓";
    }
    take({"我有句话","我有件事","我有话","我"});
    take({"一时","现在","暂时"});
    take({"还是","还"});
    take({"有一点","有点"});
    if(!take({"没想好","不知道","不知","不太知道","没想清楚"})) return false;
    take({"该","要"});
    return clause=="怎么开口" || clause=="怎么说" || clause=="怎么讲" || clause=="怎么表达" ||
           clause=="从哪说起" || clause=="从哪里说起" || clause=="怎么跟你说" || clause=="怎么跟你们说";
}

// A negation may apply to just one feeling. A later admission in the same
// message ("没觉得尴尬，但心里确实难过") must still count on its own.
static bool stated_feeling(std::string_view text, std::initializer_list<std::string_view> words) {
    for(auto what:words)
        for(auto at=text.find(what);at!=text.npos;at=text.find(what,at+what.size())) {
            auto prefix=text.substr(0,at);
            for(std::string_view degree:{"那么","这么","很","太","挺","真","真有点","有一点","有点","特别","觉得","觉着","感到","感觉","那么的"})
                if(prefix.ends_with(degree)) {prefix.remove_suffix(degree.size());break;}
            bool negated=false;
            for(std::string_view before:{"不","没","没有","并非","不是","不再","不算","不会","不至于",
                                        "别替我","不用替我","不要替我","别为我","不用为我","不怎么","没什么","没觉得","没感到"})
                if(prefix.ends_with(before)) {negated=true;break;}
            if(!negated)return true;
        }
    return false;
}

ChatTurnSignals chat_turn_signals(std::string_view input) {
    ChatTurnSignals out;
    const auto direct = chat_direct_text(input);
    const auto text = trim_chat_tail(direct);
    // Hard silence requires an unambiguous, independent final clause. Reported
    // speech and questions should be interpreted by the model, not swallowed.
    std::size_t pos = 0, before = 0;
    for (const std::string_view sep : {"，", ",", "。", "！", "!", "\n", "；", ";"}) {
        const auto hit = text.rfind(sep);
        if (hit == text.npos || hit + sep.size() < pos) continue;
        before = hit;
        pos = hit + sep.size();
    }
    const auto head = trim_ws(text.substr(0, before));
    const auto tail = trim_ws(text.substr(pos));
    const bool individual=requests_individual_answers(text);
    const auto separator=text.substr(before,pos-before);
    const bool continuation=separator=="," || separator=="，" || separator=="\n";
    // “大家轮流说，最喜欢哪一段？” already contains an invitation.
    // Its 说 introduces a topic, not someone else's quoted instruction.
    const bool topic_intro=individual && (head.ends_with("说说") || head.ends_with("轮流说") ||
        head.ends_with("挨个说") || head.ends_with("逐个说") || head.ends_with("各自说"));
    const bool reported = continuation && !topic_intro && introduces_chat_quote(head);
    const bool question = contains_chat_phrase(text, {"？", "?"});
    const bool quoted_question = continuation && (head.ends_with("他问") || head.ends_with("她问") ||
        head.ends_with("有人问") || head.ends_with("同事问") || head.ends_with("朋友问") || head.ends_with("问道"));
    const bool question_form = chat_asks_question(text);
    // "那你自己呢" hands the conversation back. It can refer to a choice,
    // a feeling, or a fact. Only explicit experience words request a biography.
    const bool handoff = tail=="你自己呢" || tail=="那你自己呢" || tail=="你本人呢" || tail=="那你本人呢";
    out.direct_question = !reported && !quoted_question && (question_form || handoff);
    std::string_view clause = tail;
    while (clause.starts_with("@")) {
        const auto end = clause.find_first_of(" \t");
        if (end == clause.npos) break;
        clause.remove_prefix(end);
        while (!clause.empty() && (clause.front() == ' ' || clause.front() == '\t')) clause.remove_prefix(1);
    }
    for (const std::string_view prefix : {"你们大家", "大家", "你们", "各位", "全员", "你"}) {
        if (clause.starts_with(prefix)) { clause.remove_prefix(prefix.size()); break; }
    }
    for (const std::string_view suffix : {"啦", "了", "哦", "哈", "啊", "吧", "噢", "呀"}) {
        if (clause.ends_with(suffix)) { clause.remove_suffix(suffix.size()); break; }
    }
    if (clause.ends_with("了")) clause.remove_suffix(std::string_view("了").size());
    if (requested_chat_pause(direct)>0) { out.no_reply=true;return out; }
    if (!question && (head.empty() || std::count(text.begin(), text.end(), '@') < 2) &&
        hold_chat_turn(head,tail,reported)) {
        out.no_reply=true;
        return out;
    }
    out.strict_reply = !reported &&
        !contains_chat_phrase(text, {"不想只", "不要只", "别只", "不用只", "不用仅", "不必只", "不要仅", "不需要只",
                                     "我只回答", "我只说", "他只回答", "她只回答", "只回答过", "只说过", "只回答了", "他只说", "她只说"}) &&
        (contains_chat_phrase(text, {"只答", "就答", "只回答", "只回复", "只返回", "只输出", "仅答", "仅回答", "仅回复", "仅返回", "仅输出",
            "只说名字", "只说昵称", "只说小名", "只说称呼", "只说代号", "只说答案", "只说不知道",
            "reply with only", "return only", "output only"}) ||
         (contains_chat_phrase(text, {"只许", "只用", "就用", "限定", "限用", "不超过", "只要", "只能用", "最多", "至多"}) &&
          contains_chat_phrase(text, {"个字", "字以内", "个词", "个数字", "个字符"})));
    out.invite_each = !reported && individual;
    if(!out.invite_each && !question && postpones_until_rest(head,clause))out.closing=true;
    if (!reported && !question && !contains_chat_phrase(text, {"怎么", "什么", "能不能", "帮我", "说一声", "说一句"})) {
        for (const std::string_view phrase : {"晚安", "晚安安", "明天见", "明儿见", "回头见", "回头聊", "下次聊", "明天再聊", "下次再聊", "改天再聊", "拜拜",
                 "我先睡", "我睡", "我去睡", "我先下", "我先忙", "今天就到这", "今天就到这儿", "今天就聊到这",
                 "今天就聊到这儿", "先聊到这", "先聊到这儿", "就聊到这", "就聊到这儿", "今天先到这", "先不聊", "不聊"}) {
            if (clause == phrase) { out.closing = true; break; }
        }
    }
    out.listen_only = contains_chat_phrase(text, {"听我吐槽就", "听我说就", "只想吐槽", "只是想吐槽", "只想说说", "就想说说",
        "让我吐槽", "让我抱怨", "别忙着复盘", "别复盘", "别给建议", "不用给建议", "别给我建议", "别给我支招", "不用支招", "不要给建议",
        "不想听建议", "别给我出主意", "不用分析", "陪我坐会"}) &&
        !contains_chat_phrase(tail, {"给个建议", "有啥建议", "怎么办", "怎么做", "教教我", "你觉得呢"});
    out.no_questions = contains_chat_phrase(text, {"别追问", "不要追问", "不用追问", "别再问", "不要再问", "别问我", "别反问", "不用问我", "不想被问"});
    out.drop_topic = !question && !reported && contains_chat_phrase(tail, {"别再提了", "别再提它", "先不聊这个", "先不提了", "不说这个了", "到此为止"});
    if (!question && !reported && !out.invite_each &&
        (clause=="聊点别的" || clause=="先聊点别的" || clause=="换个话题" || clause=="说点别的" || clause=="换个话题吧")) out.drop_topic=true;
    out.resuming=!reported && contains_chat_phrase(text,{"说回","再说说刚才","回到刚才","继续刚才","回到之前","再讲讲之前","还是聊刚才","刚才那个","之前那个","接着刚才","回到上个","回到前面"});
    out.topic_change = out.drop_topic || (!reported && !out.resuming &&
        !contains_chat_phrase(text,{"别换话题","不要换话题","不用换话题","不想换话题","别换个话题","不想换个话题","没说要换个话题"}) && contains_chat_phrase(text, {
        "换个话题", "换个话头", "换一个话题", "换个新的话题", "聊点别的", "先不聊", "不说这个",
        "说个别的", "说点别的", "说件别的", "不想聊这个", "还有件事", "另外一件事", "另一个话题", "题外话", "岔个题", "不相关的话题", "无关的话题"}));
    // "不说比赛了。..." ends the previous topic. Do not suppress a follow-up
    // to reported speech ("他不说话了") or to "不是说..." questions.
    if(!reported && !out.topic_change && !out.resuming) {
        const auto stop=text.find_first_of(",!\n;");
        auto split=std::min({stop,text.find("。"),text.find("，"),text.find("！"),text.find("；")});
        if(split!=text.npos) {
            const auto first=trim_ws(text.substr(0,split));
            out.topic_change=first.ends_with("了") &&
                (first.starts_with("不说") || first.starts_with("先不说") || first.starts_with("不想聊") || first.starts_with("不聊") ||
                 first.starts_with("先别管") || first.starts_with("先不管") || first.starts_with("先不谈"));
        }
    }
    out.recalling = contains_chat_phrase(text, {"还记得", "你记得", "记不记得", "原话是什么", "来着", "你之前", "你刚才", "你刚刚",
        "刚才说", "刚刚说", "前面说", "刚才提", "刚刚提", "刚说的", "刚说了什么"}) ||
        ((question || out.strict_reply) && !out.writing && !out.exact_text && !reported &&
            contains_chat_phrase(text,{"私下说过","私下里聊过","之前私下","私下里我希望","我跟你说过","我告诉过你",
                "我让你怎么称呼","我希望你怎么称呼","我之前提过","我之前说过","我说过的","没印象","不记得就"}));
    out.almost = contains_chat_phrase(text, {"差点", "差一点", "险些", "差些", "差一丁点", "差那么一点"}) &&
        !contains_chat_phrase(text, {"还差一点", "就差一点点", "差点钱", "味道差点"});
    // A headcount request belongs to the turn, not to the group's default
    // activity limit. Quoted dialogue was masked above.
    out.one_voice=!reported && !out.invite_each &&
        !contains_chat_phrase(text,{"不要只","别只","不能只","别一个人","不要一个人","不止一个人","不想一个人"}) &&
        contains_chat_phrase(text,{"一个人来就","一个人说就","一个人回就","一个人回答就","一个人答就",
            "一个人讲就","只来一个","只要一个人","一个人来答","只用一个人","只让一个人","只需要一个人",
            "派一个人","挑一个人回答","来个人讲","来个人说","有一个人回","一个人说就够","一位来就","只听一位","一位回答就"});
    if((!reported || head=="先听我说" || head=="听我说") && !out.invite_each && !question)
        for(std::string_view boundary:{"别抢答","不要抢答","不用挨个答","不用都回答","别都回答","不用轮流",
                "不用轮流说","不用轮流答","别轮流说","别挨个说","别一人一句","不要一人一句","不用一人一句"})
            if(clause==boundary) {out.one_voice=true;break;}
    out.exact_text=contains_chat_phrase(text,{"照抄","抄一遍","逐字","原样输出","一字不改","复述原文","原封不动","原样重复","保持原文","照原话","翻译这段","精确引用"});
    out.writing=contains_chat_phrase(text,{"写个故事","写一篇","写一段","写段","写封","写首","写个小","写个短",
        "编个故事","讲个故事","续写","续一段","续一小段","接着写","再写","帮我改写","模仿","用比喻","角色扮演","写台词",
        "创作","写诗","写两句","写一句","写一封","写个广告","打个广告","写文案","演一下","演一段","描写一下","编个段子","写个笑话","讲个笑话","讲个冷笑话","来个冷笑话","取个名","起个名","取一个名","起一个名"});
    if(!out.writing && !out.exact_text &&
       contains_chat_phrase(text,{"写","创作","编一","编个","编两","讲一个","讲个","来一篇","来一段","来一首","构思"}) &&
       contains_chat_phrase(text,{"故事","短文","小说","散文","文章","电影","剧本","诗歌","一首诗","段落","自然段","情书","文案","对白","对话","日记","旁白","童话","台词","段子","笑话"}))
        out.writing=true;
    out.naming=!reported && !out.exact_text && !out.recalling && asks_for_names(text);
    if(out.naming) out.writing=true;
    out.asks_advice=(contains_chat_phrase(tail,{"怎么办","怎么做","怎么试","怎么办才","有啥办法","有没有办法","给点建议","给我建议",
        "给个建议","出个主意","帮我出主意","帮我出个主意","帮我想想办法","给个办法","给个思路","给我个动作","给个方案","教教我","能做什么","你有什么建议",
        "帮我分析","帮我看看","分析一下","怎么解决","我该怎么","该怎么办","怎么改","怎么选","推荐一个","有哪些办法"}) ||
        (contains_chat_phrase(tail,{"给我","给点","给两","给三","给几","提几","提两","提三","说说你的","帮我想","想听","求点","请给","你有"}) &&
         contains_chat_phrase(tail,{"建议","办法","主意","方案","思路","方法","技巧","点子"}))) &&
        !contains_chat_phrase(tail,{"别给","不用给","不想","不需要","别帮我","不用帮我","不必帮我","不要帮我","不必出主意","不要出主意","不用出主意","不用替我","不必替我","不用想办法","先别帮","不用分析","别分析","别教","不要给","别出","别替我","别提","不要提","别再给","别老给","别每次都给","别总给","不要老给","不要再给","上次","昨天给","刚才给","给我的建议"});
    // A request for the character's own choice does not rescind "no advice".
    if (out.asks_advice && contains_chat_phrase(tail,{"你会怎么选","你会怎么做","你自己怎么选","换你怎么选","换你怎么做","你当时怎么做","你当时怎么选"}) &&
        !contains_chat_phrase(tail,{"给我","教我","我该","帮我","建议","推荐","方案","办法"}))
        out.asks_advice=false;
    out.invites_questions=contains_chat_phrase(text,{"问我几个","问我个","问我一个","你也问问","可以问我","可以主动问我","可以追问","你来提问","随便问我","提问吧",
        "问我吧","继续问","轮到你问","接着问","你来问","问下去","请提问","采访我","一个问题一个问题","反问我一句","继续采访","多问我","轮到你提问","你当面试官","你来面试我","你负责问","你问我答","你当采访者","问我两个","问我三个"}) &&
        !contains_chat_phrase(text,{"不许问","不能问","不要问","别问","别追问","不用追问","别继续问","别接着问","不要继续问","不用问","不用继续问","别再问","不要再问","不用再问","别多问","别采访","不要采访","别继续采访","等一下再问","待会再问","下次再问","讲完再问","说完再问","不想"});
    out.objects_to_style=!out.asks_advice && !out.writing && !out.exact_text &&
        contains_chat_phrase(text,{"别总是问","别每次都问","别每次都给","别每次都说","别每次都要","别替我总结","别分析我","不要分析我","别老是问","别给我上课","别上课","别说教",
            "别老给我","别脑补","不要脑补","别替我下结论","别替我解读","不要替我总结","替我总结我的",
            "别揣测","不要揣测","别猜我","别替我猜","不要替我猜","别替我想","别替我做决定","别套话","说人话","太像客服","客服腔","别像客服","别这么油","别那么油","别整这套","别煽情","别打比方",
            "不要打比方","别来这套","太八股","别八股","别鱼八股","别再鱼八股","又在鱼八股","又鱼八股","别整鱼八股","不要鱼八股","别来鱼八股","又是鱼八股",
            "不想听鱼八股","少点鱼八股","别给我整鱼八股","不要复读","别复读","别总问","不要讲道理","没叫你替我安排","没叫你分析","别升华","不要升华","别老拿","别扯回","别什么都往","别给我总结"});
    out.asks_experience=!out.writing && !out.exact_text && !reported && !quoted_question &&
        contains_chat_phrase(text,{"你有过","你有没有过","你也有过","你碰到过","你遇到过","你试过吗","你也试过","你小时候","你亲身","你上一次","你上次也","你也经历过","你有没有那种"});
    // A choice gets its own point of view. Quoted requests and stored facts
    // do not use the cue. It must not force disagreement or a new backstory.
    out.personal_choice = !reported && !quoted_question && !out.asks_experience && !out.asks_advice &&
        !out.invites_questions && !out.writing && !out.recalling && !out.exact_text && !out.strict_reply &&
        !out.objects_to_style && !out.drop_topic && !out.closing &&
        contains_chat_phrase(text,{"你会怎么选","换你怎么选","你自己怎么选","你自己选哪","你更喜欢哪","你更喜欢什么",
          "你会选哪","你会挑哪","你更想要哪","你最想要哪","换你会选","你自己会买","你自己会选","你自己愿意",
          "你自己更喜欢","你想选哪","你偏爱哪","你最想选","你们各自会选"}) &&
        !contains_chat_phrase(text,{"我知道你","我猜你","猜你会","没问你","不是问你","没说过","你上次","上回","还记得",
          "那时","之前","你当时","你说过","要是你问","她问","他问","有人问","问你会不会","别回答"});
    if(out.personal_choice)out.direct_question=true;
    out.wants_detail=contains_chat_phrase(text,{"详细","细说","展开讲","展开说","分析","解释一下","说说理由","给两个理由","为什么","区别","原理","具体点","怎么理解","什么意思","什么是","是什么","多说一点","举例","举个例子","请教","教我","列举","分步骤","按步骤","论证","证明一下","代码","算一下","帮我算","完整讲","多聊聊"}) &&
        !contains_chat_phrase(text,{"别分析","不要分析","别解释","不必详细","别教我","不用分析"});
    out.shares_preference=!question && !reported && !out.writing && !out.exact_text && !out.recalling &&
        !out.wants_detail && !out.asks_advice && !out.invites_questions && !out.objects_to_style &&
        contains_chat_phrase(text,{"以后叫我","今后叫我","以后请叫我","以后我","我以后","从现在起我","以后别叫我","我不喜欢别人","我不想被","我习惯喝","我平常喝","我喜欢喝","我爱喝","请记住我","记一下我","帮我记住我"});
    out.discusses_formula=!out.objects_to_style && !out.exact_text &&
        text.find("鱼八股")!=text.npos && (out.writing || out.wants_detail ||
        contains_chat_phrase(text,{"什么意思","什么梗","啥意思","啥梗","指什么","怎么避免","怎么去","说说","是啥","解释","怎么看","大肥鱼","B站","B 站"}));
    if(out.invite_each && !reported && !out.exact_text && !question) {
        out.short_answer_limit=short_answer_max(tail);
        if(out.short_answer_limit) out.strict_reply=true;
    }
    // "别鱼八股" may be a complete correction or just a style constraint
    // beside a real question. Keep the latter answerable in either order.
    if(out.objects_to_style) {
        const bool factual=(question && out.strict_reply) || contains_chat_phrase(text,{
            "还记得","你记得","记不记得","我说过","我告诉过","我跟你说","我之前","我上次","来着",
            "叫什么","叫啥","叫我什么","怎么称呼我","我家","我的称呼","我的代号","我的名字","我的昵称",
            "我的生日","我的项目","我的偏好","我喜欢","我住","我喝","我吃","我是怎么","我平时","我一般","我常用","我习惯"});
        const bool asks=question || out.strict_reply ||
            contains_chat_phrase(text,{"叫什么","叫啥","还记得","来着","哪天","几号","几月","是多少","是什么","是哪","怎么点","怎么喝","告诉我"});
        out.recalling=factual && asks && !reported && !out.writing && !out.exact_text;
    }
    if(out.discusses_formula) out.recalling=false;
    if(out.invite_each && !reported && !out.exact_text && !out.recalling &&
       !contains_chat_phrase(text,{"投票","一票","选项","同意","可以一样","可以重复","允许重复","不用避开","自己的名字","你们的名字"})) {
        out.distinct_suggestions=contains_chat_phrase(text,{"别互相抄","别重复","不要重复","不能重复","不许重复","别雷同","别重样","不要重样","各不相同",
            "起名","取名","起个名","取个名","想个名","取一个名","起一个名","拟个名","起个外号","想个外号","取个外号",
            "拟标题","起个标题","想个标题","取个标题","取一个标题","起一个标题","打个广告","写个广告","想个点子"}) ||
            (contains_chat_phrase(text,{"适合","给这","给我想","给我的"}) && contains_chat_phrase(text,{"名字","标题","外号","广告词"})) ||
            (contains_chat_phrase(text,{"出","想","给","提","说","来"}) && contains_chat_phrase(text,{"点子","创意","文案"}));
    }
    if(!out.writing && !out.exact_text && !reported && !out.invites_questions &&
        (contains_chat_phrase(text,{"也别问","也不要问","别问了","别问啦","别问原因","别问为什么",
          "别问细节","别问下去","别再打听","不想再解释","别劝也别问","不必问了"}) ||
         clause=="别问" || clause=="不要问" || clause=="别往下问"))
        out.no_questions=true;
    if(!reported && !out.writing && !out.exact_text &&
        contains_chat_phrase(text,{"不用帮我想办法","不要帮我想办法","别帮我想办法","不必帮我想办法","不用替我想办法","不用想办法",
            "不需要你帮我想","不用帮我解决","不用替我解决","不用出主意","不要出主意","不用给我建议","不用给建议",
            "不用帮我分析","不用帮我想主意","不用帮我出主意","不用想解决办法","先别出主意","不用想对策","就陪我一会","只要听着","就听我讲"}))
        out.listen_only=true;
    if(out.asks_advice || out.invites_questions) out.listen_only=false;
    else if(!out.writing && !out.exact_text &&
            contains_chat_phrase(text,{"就想抱怨","让我抱怨","只想抱怨","不需要建议","先听我说","听我说一句就好","只想和你说一声","就想和你说一声","只是想跟你说","就告诉你一声","听我讲完","就听我说","不用劝","别劝","先别讲道理","别教我","别指点","不要支招","不要教我","别安排我","我就吐个槽","你听着就行","只想给你看","只想给你们看","只想给你展示","只想给你们展示","只是分享","就想分享","只想分享"}))
        out.listen_only=true;
    if (contains_chat_phrase(text,{"别总问","别老问","不用再问","不想回答","不要反问","不需要追问","不必问我","别每次都问","不想被追问","不想再被追问","不要问我","不喜欢别人一上来就问","别老追问","别再追问"})) out.no_questions=true;
    // Use only the fixed event vocabulary (never a substring of user input)
    // when nudging a model away from the previous turn's date.
    if(!reported && !out.writing && !out.exact_text && !out.asks_advice && !out.invites_questions &&
       !out.discusses_formula && !out.invite_each && !out.naming &&
       (question || out.strict_reply || out.recalling) &&
       contains_chat_phrase(text,{"哪天","几号","几月","哪年","几点","什么时候","什么时间","日期","改到","改成","取消","照常","周几","星期几","哪一天","定在","哪一年"}) &&
       contains_chat_phrase(text,{"我的","我刚才","我之前","我上次","我说的","我提过","我那","我有","我去","我什么时候","我哪天","我几","我参加","我们","咱们","还记得","来着","改到"}) &&
       !contains_chat_phrase(text,{"建议","如果","假如","要不要","要是","适合","猜猜","会不会","应该","替我","你觉得","你说呢","别人的","朋友的","同事的","他们的","你们的","她的","他的","他改","她改"})) {
        for(std::size_t i=0;i<std::size(chat_memory::schedule_events);++i) {
            if(chat_memory::event_position(text,chat_memory::schedule_events[i])==std::string::npos)continue;
            if(out.schedule_index) { out.schedule_index=0;break; }
            out.schedule_index=i+1;
        }
        if(out.schedule_index)out.recalling=true;
    }
    // Reuse the fact grammar for a short update. It can guide the immediate
    // reaction even when saving memory is disabled. Do not write it to a profile.
    if(!reported && !question && !out.recalling && !out.exact_text && !out.writing &&
       !out.asks_advice && !out.invites_questions && !out.strict_reply && !out.no_reply &&
       !out.invite_each && !out.wants_detail && !out.discusses_formula && !out.objects_to_style &&
       head.empty() && clause.size()<=360 && !contains_chat_phrase(clause,{"吗","怎么","能不能","要不要","该不该","请问","请帮","为什么","注意什么","能吃","能喝","可以吃","可以喝","几号","几点"})) {
        if(clause.find("《")!=clause.npos) {
            const auto f=chat_memory::shared_detail(clause);
            if(f.key.starts_with("reading:"))out.update=ChatTurnSignals::Update::read_together;
            if(f.key.starts_with("personal-reading:"))out.update=ChatTurnSignals::Update::read_alone;
        } else if(chat_memory::names_event(clause) &&
                  !contains_chat_phrase(clause,{"如何","什么","哪些","帮我","觉得","有什么","准备啥","怎样","需要","用不用","去不去","能否","为什么","请你","给个","给我","你说","提醒","安排一下","请记住","帮忙"})) {
            const auto plan=chat_memory::plan(clause);
            if(!plan.event.empty() && (plan.change() || !plan.when.empty()))
                out.update=(plan.event=="体检" || plan.event=="复查" || plan.event=="看病")
                    ? ChatTurnSignals::Update::health_visit : ChatTurnSignals::Update::calendar;
        }
    }
    if(!head.empty() && !reported && !question && !out.recalling && !out.exact_text && !out.writing &&
       !out.asks_advice && !out.invites_questions && !out.strict_reply && !out.no_reply &&
       !out.invite_each && !out.wants_detail && !out.discusses_formula && !out.objects_to_style &&
       text.size()<=600 && text.find("《")!=text.npos &&
       contains_chat_phrase(clause,{"读到","看到","追到","读完","看完","追完","停在"})) {
        const auto parsed=chat_memory::parse(text);
        bool pair=false,personal=false;
        for(const auto& f:parsed.facts) {
            pair|=f.key.starts_with("reading:");
            personal|=f.key.starts_with("personal-reading:");
        }
        if(pair && personal)out.update=ChatTurnSignals::Update::read_both;
        else if(pair)out.update=ChatTurnSignals::Update::read_together;
        else if(personal)out.update=ChatTurnSignals::Update::read_alone;
    }
    // A request for a moment is softer than "don't reply". A direct
    // question or an invitation to talk in the same turn still takes priority.
    if(!reported && !out.asks_advice && !out.invites_questions && !out.writing &&
       !out.exact_text && !out.discusses_formula && !out.strict_reply && !out.recalling) {
        out.no_consolation=contains_chat_phrase(text,{"不用安慰我","不用安慰了","别安慰我","先别安慰","不需要安慰","不要安慰我",
            "别哄我","不用哄我","别替我安排","不用替我安排","不用帮我安排","别帮我安排"});
        if(out.no_consolation || contains_chat_phrase(text,{"只想有人听","只想让你听","只想让大家听"}))
            out.listen_only=true;
    }
    if(!question && !out.invite_each && !out.closing && !out.asks_advice && !out.invites_questions &&
       !out.writing && !out.exact_text && !out.discusses_formula && !out.strict_reply && !out.recalling &&
       (text.find("说完再")==text.npos || clause=="等我说完再问" || clause=="等我说完再问我") &&
       !contains_chat_phrase(text,{"如果","一会你","比如","朋友说","他想","她想","他还","她还","他说","她说",
          "同事说","你们继续","你们先聊","你们聊","你接着讲","你来说","让我想想办法","转述","大家继续","别管我你们","随便聊"}) &&
       conversational_pause(head,clause,reported)) {
        out.needs_pause=true;
        out.finding_words=contains_chat_phrase(clause,{"说","讲","开口","表达","语言","想","缓"}) &&
            !contains_chat_phrase(clause,{"安静","静静","静一静","静会","静一会","等我说完","等我讲完","让我说完","还没说完","还没讲完","把话说完"});
        out.listen_only=true;
        out.no_questions=true;
    }
    // Situational colour only, never a routing instruction, diagnosis,
    // or durable fact about the speaker. Keep quotations and fiction out.
    if((!reported || first_person_intro(head)) && !out.writing && !out.exact_text && !out.recalling && !out.strict_reply && !out.discusses_formula &&
       !out.asks_advice && !out.invites_questions && !out.objects_to_style && !out.almost &&
       !contains_chat_phrase(text,{"假设","假如","要是","如果","差点","朋友说","我朋友","同事说","他今天","她今天","他当时","她当时","他说","她说","老师说","室友说","别人说","转述","还好没"})) {
        // A speaker can explicitly enjoy what a listener took for a setback.
        // Only use this for unambiguous, positive, first-person corrections.
        const bool unhappy=stated_feeling(text,{"难过","难受","伤心","失望","尴尬","丢脸","委屈","失落","沮丧","害怕","生气","想哭","不开心","不高兴"});
        out.feeling_correction=!question && !unhappy && !out.invite_each && !out.wants_detail && !out.needs_pause &&
            !out.closing && !out.drop_topic && !out.no_consolation && !out.listen_only &&
            contains_chat_phrase(text,{"我","自己"}) &&
            contains_chat_phrase(text,{"别替我","不用替我","不要替我","我没生气","我没有生气","我没觉得","我没难过","我其实没","我其实并没","我没有觉得","我一点都不",
               "没有难过","没觉得尴尬","没觉得丢脸","我不是难过","别把我想","我没说清","你误会了","你理解反了","我说反了"}) &&
            contains_chat_phrase(text,{"还挺喜欢","很喜欢","我挺喜欢","我喜欢","其实喜欢","反而喜欢","还挺开心","我很开心","其实挺开心",
               "挺有趣","有点好笑","很好笑","挺好笑","挺好玩","觉得好玩","很高兴","我乐意","我乐在其中","我很享受"}) &&
            !contains_chat_phrase(text,{"她说","他说","老师说","道歉","认错","对不起","翻译","为什么","我哭了","并不喜欢","不喜欢","你说什么","不觉得好笑","没觉得好笑","不觉得有点好笑","你觉得","你怎么看","你呢","你说呢","是吗","对吗","好吗","好笑吗","好玩吗","我还以为","喜欢吗","你会","你要","是不是","本来很喜欢","以前很喜欢","别人喜欢","她喜欢","他喜欢","他很喜欢","她很喜欢"});
        out.setback=!out.feeling_correction &&(contains_chat_phrase(text,{"我","自己","刚才","今天"}) || out.listen_only) &&
            (unhappy || stated_feeling(text,{"搞砸","没考好","没发挥好","没做好","没敢","不敢","怕你嫌","气馁","鼻子一酸",
              "出丑","失误","弹错","唱错","摔了","摔倒","搞错","弄丢","弄坏","失败","不及格","没选上","没通过","落选","落榜","退场","下台","退赛","没弹完",
              "输了","好累","真累","累了","好烦","很烦","内疚","自责","真笨","太笨","有点傻","讨厌自己","有点想她","想念她","有点想他","想念他","有些想家","被拒","被骂","挨骂","很糟","很丧"}));
        // Only guide a volunteered first-person account. The listener
        // doesn't yet know the outcome or what the friend will do next.
        if (!question && !out.listen_only && !out.no_questions && !out.asks_experience &&
            !out.wants_detail && !out.shares_preference && !out.feeling_correction &&
            !out.invite_each && !out.closing && !out.drop_topic && !out.resuming &&
            text.find("我")!=text.npos && text.size()<=510 && !question_form &&
            !contains_chat_phrase(text,{"你说","你觉得","你呢","你看","他怕","她怕","他练","她练","你会怎么","你会不会","以前怕","不怕","不用担心","不是怕",
                "我说过","后来","最后","接着","接下来","其实没","还好","开心","好笑","没关系","已经没事","帮我","教我","明天","打算","万一"})) {
            if (stated_feeling(text,{"怕你嫌","怕你会嫌","怕你不喜欢","担心你不喜欢","担心你会嫌","担心你嫌","怕你笑我","怕你会笑我","怕你看不起我"}))
                out.concern=ChatTurnSignals::Concern::reception;
            else if (!contains_chat_phrase(text,{"同学","室友","朋友","没准备","老师","他还","她还"})) {
                auto effort=text.npos;
                for (auto word:{"练了","准备了","苦练","排练过","复习了","熬了","背了","彩排了","筹备了","反复练","反复准备","反复排练"})
                    effort=std::min(effort,text.find(word));
                if(effort!=text.npos && stated_feeling(text.substr(effort),{"失误","弹错","唱错","跳错","说错","忘词","卡壳","走音","跑调","没唱上","没跟上","搞砸","弄错","念错"}))
                    out.concern=ChatTurnSignals::Concern::preparation;
            }
            if(out.concern!=ChatTurnSignals::Concern::none) out.setback=true;
        }
    }
    // The user may be telling the first half of a story or sharing a
    // little dilemma. A mishap by itself does not specify how it felt.
    if(!reported && !question && !out.writing && !out.exact_text && !out.recalling &&
       !out.strict_reply && !out.invite_each && !out.invited_speakers && !out.discusses_formula &&
       !out.asks_advice && !out.invites_questions && !out.asks_experience && !out.wants_detail &&
       !out.needs_pause && !out.no_reply && !out.no_consolation && !out.feeling_correction &&
       !out.drop_topic && !out.closing && !out.objects_to_style && !out.almost &&
       !out.shares_preference && out.update==ChatTurnSignals::Update::none &&
       !question_form && !contains_chat_phrase(text,{"假设","如果","要是","比如","转述","他说","她说","有人说","朋友说","同事说",
           "你说呢","你觉得","你会","你怎么看","能不能","建议一下","给建议","能帮我","请帮我","有没有方法","帮我想","帮我做","我想知道","我想问"})) {
        if(out.listen_only && !head.empty() &&
           contains_chat_phrase(head,{"先听我说完","先听我讲完","让我把话说完","听我讲完","故事还没说完","我还没说完"}) &&
           !contains_chat_phrase(text,{"我说完了","我讲完了","现在可以","你来讲","到你了"}))
            out.sharing=ChatTurnSignals::Sharing::continuing;
        else if(!out.listen_only && !out.no_questions && out.concern==ChatTurnSignals::Concern::none) {
            if(contains_chat_phrase(text,{"我有个小烦恼","我有个烦恼","我有点纠结","我有些纠结","我挺纠结","我有点犯难",
                    "我有点舍不得","我舍不得","我有点不舍","我有点犹豫","有件事我一直很纠结","我有点拿不定主意"}))
                out.sharing=ChatTurnSignals::Sharing::dilemma;
            else if(out.setback && stated_feeling(text,{"弹错","唱错","说错","失误","跑调","走音","忘词","出错","搞错","弄错","跳错"}) &&
                    !stated_feeling(text,{"尴尬","丢脸","紧张","难过","难受","伤心","委屈","失落","失望","沮丧","害怕","生气","想哭",
                         "想笑","开心","后悔","焦虑","好笑","自责","内疚","气馁","丧气","无语","好烦","累了","讨厌"}))
                out.sharing=ChatTurnSignals::Sharing::incident;
        }
    }
    // Someone else's gesture by itself carries neither intent nor blame.
    // A new question, an explicit mood, or an existing task takes precedence.
    if(!reported && !question && !out.leave_space() && !out.invite_each && !out.asks_advice && !out.asks_experience &&
       !out.invites_questions && !out.wants_detail && !out.discusses_formula && !out.setback &&
       !out.shares_preference && !out.naming && !out.almost && !out.topic_change && !out.invited_speakers && text.size()<420 &&
       contains_chat_phrase(text,{"有人","有个人","路人","那个人","他","她","同事","同学","室友","朋友","旁边的人","对面的人"}) &&
       !contains_chat_phrase(text,{"假如","如果","有人问","你说","你觉得","你会","我该","我想问","什么意思","是不是","怎么","为何",
          "高兴","开心","快乐","喜欢","感动","紧张","担心","难过","伤心","尴尬","得意","嘲笑","冷笑","讥笑","嘲讽","恶意","想哭","生气","告诉我","因为","原来是"}))
        for (std::string_view action:{"笑了一声","笑了一下","笑了笑","抬了下头","点了点头","摇了摇头","叹了口气","看了我一眼","没说话","没说什么","什么也没说","愣了一下","停了一下","停了几秒","回头看了一眼"})
            if (clause.ends_with(action)) {
                auto subject=clause.substr(0,clause.size()-action.size());
                if(subject.empty() && contains_chat_phrase(head,{"有人经过","有人路过","个人经过","个人路过","他路过","她路过","从我身边经过"}))
                    subject=head;
                out.observed_reaction=contains_chat_phrase(subject,{"有人","有个人","路人","那个人","他","她","同事","同学","室友","朋友","旁边的人","对面的人"}) &&
                    !contains_chat_phrase(subject,{"我看","我们","我也","我和","我给","我对","我向","我跟","我想","不","没","再","想要","要是","怎么","什么"}) &&
                    !subject.ends_with("我");
                break;
            }
    if(!reported && !question && !out.invite_each && head.empty() && !out.writing)
        for(std::string_view short_word:{"嗯","嗯嗯","唉","哎","哦","噢","是啊","也是","确实","好吧","知道了","行吧","有道理","就这样吧"})
            if(tail==short_word || clause==short_word){out.brief_ack=true;break;}
    return out;
}

static std::string turn_direction(const ChatTurnSignals& s,const ChatVoiceContext& voice,bool optional_group_reply) {
    if(s.no_reply || s.exact_text || s.discusses_formula) return {};
    if(s.invite_each && (s.strict_reply || s.distinct_suggestions)) {
        std::string cue;
        if(s.distinct_suggestions) cue="只交你自己的一份新点子。看本轮已给的答案，换个角度，别照搬或点评。";
        if(s.short_answer_limit) return cue+"只给你自己的一份答案。上限 "+std::to_string(s.short_answer_limit)+" 个字，每个汉字算一个，可以更短。";
        return cue+(s.strict_reply ? "按用户的字数和格式给出你自己的一份答案。只给结果。" : "");
    }
    if(s.schedule_index && s.schedule_index<=std::size(chat_memory::schedule_events) && !s.invite_each) {
        const auto event=std::string(chat_memory::schedule_events[s.schedule_index-1]);
        return "只核对当前对话中用户本人的「"+event+"」。切勿照搬前一问的数字。按「"+event+
            "」的最新记录作答，分清告知日和安排日期。问改到何时沿用当时说法，问公历或具体日期才换算。没有依据时说明不清楚。"+
            (s.strict_reply?"按指定格式只答结果。要求四位数字写时刻时保留前导零。":"");
    }
    if(s.strict_reply && s.recalling && !s.invite_each)
        return "只答所问的值。能从本会话的记录找到对应值就用它，以本人最后的更正为准。没有依据才用对方指定的缺省回答。对方给了备选词就原样选一个，不添加语气词。问原先怎么说或改到何时，按当时说法回答。问具体日期或相对今天的时间才换算。";
    if(s.invited_speakers>1 && !s.strict_reply && !s.recalling && !s.writing)
        return "你已经被选中。只接一个点。读到这轮前一个人的补充时，接着他的细节再往下想，给不同的玩法、例外或看法，省去复述和打分。分清哪件事是你自己提的，原本就赞同的别说成改主意。";
    if(s.strict_reply || s.invite_each || s.recalling) return {};
    if(s.needs_pause) return s.finding_words
        ? "眼下你会如何陪伴朋友？一句极短的日常话就好。只表达你自己的态度，别安排对方，别问、别提上个话题。直接开口，不用转折和条件。"
        : "对方想自己待一会儿或把话说完。用你平日的口吻简短应一声，几个字就够，别追问、催促、提之前的事或替别人表态。";
    if(s.closing || s.drop_topic) return chat_signal_guidance(s);
    if((s.personal_choice && !optional_group_reply) || question_after_listening(s,voice))
        return chat_expression_guidance(s,voice,false);
    // Chatting about a visit isn't a request for instructions. Likewise a
    // shared bookmark is an established point, not an invitation to start.
    if(s.update==ChatTurnSignals::Update::calendar)
        return "朋友分享一个安排。可以对他选的时间、地点或这件事本身有一点自己的反应，别念一遍日历。新时间只和同一件事明确说过的原时间比较，没见过的地方别说成去过，也别替他安排。";
    if(s.update==ChatTurnSignals::Update::health_visit)
        return "朋友在说自己的日程。只回应刚说的这件事，简短接一句就好。没说过的地点和安排别装熟。检查内容未知，别猜要早起或给准备事项、饮食、喝水、用药、作息建议，也别假定他有什么感受。";
    if(s.update==ChatTurnSignals::Update::read_together)
        return "你也读到了这里。这里就是你和对方共同停下来的地方。用你自己的语气说一件你们接着读或看时想做的小事，或你此刻的一点期待。只有标题和进度，不写内容、人物或伏笔。";
    if(s.update==ChatTurnSignals::Update::read_both)
        return "两份进度都更新了。一起读的地方和对方单独看到的地方分开记。顺着你自己最在意的一点接话，别复述清单、剧透或编故事。";
    if(s.update==ChatTurnSignals::Update::read_alone)
        return "这是对方自己看到的地方，只更新他的进度。之前若有共读，原来的共同进度没有变。按你自己的口吻搭一句，不编情节或你自己的阅读经历，也不套问后文。";
    if(s.sharing==ChatTurnSignals::Sharing::dilemma)
        return "随口搭上一句，让人听出你独有的脾气。可以有不同看法。省去换位假设和两头分析，不提供办法，不替对方下结论。";
    if(s.sharing==ChatTurnSignals::Sharing::continuing)
        return "对方还在讲。新细节让你有什么反应？用你平时的口吻接半句就够了。免去复述、猜测旁人的想法、追问和收尾。";
    if(s.sharing==ChatTurnSignals::Sharing::incident)
        return "故事才开了个头，感受由本人说。用平常口气搭一句，顺着你的个性来。不急着追问或圆场。别作换位假设、复述、打分或安慰。你没在现场，别补后续。";
    if(s.feeling_correction)
        return voice.previous_hypothesis
            ? "对方澄清了心情。直接说这一点哪里合你自己的心意。省去假设、转述、道歉和提问。没看见的现场不补，旁人的想法不知道。"
            : "对方澄清了心情。跟着本人觉得有趣的地方聊，说自己的真实反应。别继续安慰、解释、追问或替别人猜心思。";
    if(s.observed_reaction && !optional_group_reply && !voice.previous_hypothesis)
        return "一个小动作还说明不了旁人在想什么。你没在场，顺着这个细节说自己的反应。别替对方下判断、劝解或追问。";
    if(s.no_consolation && !s.wants_detail && !s.objects_to_style)
        return s.setback
            ? "直接说你心里觉得可惜的那个具体地方，短短一句。省掉开头的应声、复述交代、个人往事和结尾的道理。别把对方没说的细节当真。"
            : "直接对事情本身说句心里话，不重复交代，不代入亲历，不劝解、追问或安排。只有没讲事情时才简短应声。";
    if(s.naming && !optional_group_reply) return "这次要起名，直接给足要求的数量。按对方要求决定要不要解释。";
    if(s.topic_change && s.writing && !s.listen_only && !s.no_questions)
        return "前面的话题到此结束。只用新要求里的素材创作，自选内容时从完全无关的事物起笔。不把前文的人和事编进去。直接给作品。";
    if(optional_group_reply)
        return "看【本轮开始】后的几条。群友可能是在猜或开玩笑，别跟着编。"
               "有不同看法或新笑点才接一句，不用说你自己以前的事。已经有人说过了或只能靠猜，就只发 [[silent]]。";
    if(s.writing || s.asks_advice || s.invites_questions || s.asks_experience || s.objects_to_style || s.brief_ack) {
        auto cue=chat_expression_guidance(s,voice,false);
        if(s.topic_change && !s.objects_to_style) cue+="话题已换，别带上之前聊过的事。";
        return cue;
    }
    if(s.shares_preference) return "这是对方告诉你的真实偏好。接受就好，别质疑、抬杠、追问原因或承诺永久记住。";
    if(s.setback && !s.wants_detail) {
        std::string comfort;
        if (s.listen_only || s.no_questions)
            comfort="让这件事安安静静地过去。就像刚收到这个朋友的消息，你最想亲口说的那一句。"
                    "别给他加任何期待，不评价、许愿、复述、提问或支招。你没在现场。";
        else if(s.concern==ChatTurnSignals::Concern::preparation)
            comfort="只回应他准备这件事的那段日子，随口一句话。你只知道他亲口说的这些，没在现场。"
                    "别谈表现、结果或后续，省掉猜测、问句和道理。";
        else if(s.concern==ChatTurnSignals::Concern::reception)
            comfort="对方在等你本人的态度。用平日的口气开门见山地回答，十几个字就好，别催他，别拿他的顾虑开玩笑。"
                    "只用陈述或感叹，不要重复再反问。";
        else
            comfort="用你的口气说一件你在意的小事。有提问就答。对方只讲了个开头，就停在这一刻。"
                    "你没在现场，不知道后续。感受由本人说，别认定对方受了惊、难堪或需要安慰。"
                    "可以有自己的反应，先别追问、支招、打分或拿对方取笑。";
        if(s.topic_change)comfort+="只谈眼下新发生的事。";
        else if(voice.repeated_questions && !s.no_questions && !s.listen_only)
            comfort+="这次直接表态，不拿反问句开头或收尾。";
        if(voice.repeated_pause)comfort+="这句不要省略号。";
        return comfort;
    }
    if(s.listen_only && !s.wants_detail) {
        if(s.no_questions)
            return "顺着对方讲的事，用你自己的话说一点感受。只发这一句陈述或感叹，略过答应、复述要求和表态，避免责备、建议与提问。";
        return voice.previous_receipt
            ? "刚才已经应过声。这句用自己的口吻回应新说的事，不重复表态。不发问、不猜想、不出主意。"
            : "对方只想说说。用自己的口吻说一句心里话，别复述或宣布自己在听，不追问、不评判、不给建议。对方有问题才答。";
    }
    if(s.no_questions)
        return "回应这件事本身，不替对方猜感受，不问问题，不给没被要求的建议。对方提问时先答。";
    if(s.wants_detail) return {};
    if(voice.recent_listening && !s.topic_change && !s.almost && !voice.previous_near_miss)
        return voice.previous_receipt ? "已应过声，温和地接新说的内容，别再重复确认句。不给建议也不追问。"
                                      : "温和地说你听了有什么反应。对方提到过去就停在那时候。你是听的人，没在现场，不转述情节，不猜人物反应，也不添细节。";
    std::string cue;
    if(s.topic_change) cue="对方换了话题。只聊新的内容，前面那件事连梗也不带过来。";
    else if(s.almost || voice.previous_near_miss) cue="说的是险些发生的事。别把差点做的事说成做了，留意后来的补充。";
    if(!s.topic_change && !s.resuming && voice.repeated_questions && !s.almost && !voice.previous_near_miss &&
       !voice.recent_boundary && !voice.recent_no_questions) {
        cue="刚才已经连着问了两回。这次用陈述句直接说自己的答案或想法。保留你的口气，别重复词语再反问，"
            "也别在句末给对方留道题。只说有根据的事。具体要求优先照做。";
        if(voice.repeated_pause) cue+="这句省掉省略号。";
        return cue;
    }
    if(!s.topic_change && (voice.recent_boundary || voice.recent_no_questions || voice.previous_question))
        cue+="朋友还在说，你只管听着回应，不延伸成劝说、分析或下一个问题。";
    else if(auto change=chat_expression_guidance(s,voice,false); !change.empty())
        cue+=change;
    else
        cue+="用你自己的说话节奏，直接从一个选择、一点偏心或新鲜的想法开口。省掉在开头重复对方的关键词、复述题意和末尾的道理。";
    cue+="别编往事、补剧情或猜没说的结果。有问题或具体要求时优先完整回答。";
    return cue;
}

// A style preference for unstructured group chat. Never use message text
// as a system instruction, trim a reply, or apply the cue to private chat.
// An explicit format, long explanation, poll or writing task takes priority.
static std::string casual_group_reminder(const ChatTurnSignals& s,std::string_view direct) {
    if(direct.empty() || !s.invite_each || s.no_reply || s.strict_reply || s.exact_text ||
       s.wants_detail || s.writing || s.recalling || s.naming || s.discusses_formula ||
       s.objects_to_style || s.closing || s.drop_topic || s.listen_only || s.invites_questions ||
       s.short_answer_limit || s.invited_speakers==1)return {};
    if(!s.distinct_suggestions && s.invited_speakers<2)return {};
    if(contains_chat_phrase(direct,{"理由","原因","具体讲","详细","字数","个字","至少","不少于","尽量长","完整","展开",
       "清单","步骤","解释","举例说明","规则","怎么罚","奖惩","输赢","设定","故事","写一","写个","文案","台词",
       "投票","一票","辩论","论证","名字","起名","取名","店名","书名","外号","标题","命名"}))return {};
    if(s.invited_speakers>1)
        return "你已经被选中。看清刚才谁说了什么，挑一个有话想接的细节，直接对那位朋友聊一句新的。"
               "可以接梗或有不同意见。别挨个点评、复述和打分。通常十几到三十个字。对方问的事先答清楚。";
    if(s.distinct_suggestions)
        return "贴着题目，直接说你这一份。问游戏就得是能玩的游戏，问去处就给去处，有指定条件就全满足。"
               "挑你真会喜欢的一个，带一点你的小偏好，像插话一样一句就够，通常十几二十个字。换个群友没说过的角度，不必照搬句型或附加奖惩。";
    return {};
}

std::string chat_turn_reminder(const ChatTurnSignals& s,const ChatVoiceContext& voice,bool optional_group_reply,
                               std::string_view direct_group_request) {
    if (!direct_group_request.empty() && s.invited_speakers && !s.writing && !s.exact_text &&
        !s.strict_reply && !s.recalling && !s.no_reply && !s.short_answer_limit &&
        contains_chat_phrase(direct_group_request,{"理由","原因","为什么","为啥","怎么想的"}))
        return "发言人已经选好了，你是其中一位。直接说自己的理由。上轮若有自己的选择，就解释自己为什么那样选。"
               "别再挑人、报名字或解释为什么选这几位发言。看清每句话是谁说的。";
    if(auto group_tip=casual_group_reminder(s,direct_group_request); !group_tip.empty())return group_tip;
    auto tip=turn_direction(s,voice,optional_group_reply);
    if (voice.repeated_salutation && !tip.empty() && tip.find("称呼和招呼")==tip.npos &&
        !s.strict_reply && !s.exact_text && !s.recalling && !s.writing && !s.naming && !s.invite_each)
        tip+="平常的敬语和说话习惯照旧。除非有特别要求，这句省去称呼和招呼。";
    if(!tip.empty() && voice.changed_subject && !s.resuming && !s.topic_change && !s.recalling &&
       !s.exact_text && !s.strict_reply && !s.writing && !s.closing && !s.drop_topic && !s.invite_each && !s.invited_speakers)
        tip+="只接着最近换话题之后的内容说，前一个话题不要带回来。";
    return tip;
}

bool exceeds_group_answer_limit(const ChatTurnSignals& s,std::string_view text) {
    if(!s.short_answer_limit || !s.invite_each || s.exact_text) return false;
    auto body=group_reply_key(text);
    // A book title's outer delimiters aren't characters in the name.
    std::string_view answer=body;
    if(answer.starts_with("《") && answer.ends_with("》")) {
        answer.remove_prefix(std::string_view("《").size());
        answer.remove_suffix(std::string_view("》").size());
    }
    return approx_char_count(answer)>s.short_answer_limit;
}

bool repeats_group_suggestion(const ChatTurnSignals& signals,std::string_view text,
                              const std::set<std::string>& previous_keys) {
    if(!signals.distinct_suggestions || signals.exact_text || previous_keys.empty()) return false;
    const auto unquote=[](std::string_view value) {
        for (auto [left,right] : {std::pair<std::string_view,std::string_view>{"《","》"},
                                  {"“","”"},{"「","」"},{"\"","\""}}) {
            if(value.size()>left.size()+right.size() && value.starts_with(left) && value.ends_with(right))
                return value.substr(left.size(),value.size()-left.size()-right.size());
        }
        return value;
    };
    const auto key=group_reply_key(text);
    return !key.empty() && std::any_of(previous_keys.begin(),previous_keys.end(),
        [&](const auto& old){return unquote(key)==unquote(old);});
}

bool chat_asks_question(std::string_view input) {
    const auto direct=chat_direct_text(clip_utf8_safe(input,2400));
    const auto text=trim_chat_tail(direct);
    if (text.ends_with("?") || text.ends_with("？")) return true;
    std::size_t start{};
    for (std::string_view sep:{"。","！","!","？","?","\n"}) {
        const auto at=text.rfind(sep);
        if (at!=text.npos) start=std::max(start,at+sep.size());
    }
    const auto sentence=text.substr(start);
    for (std::string_view sep:{"，",","}) {
        const auto at=text.rfind(sep);
        if (at!=text.npos) start=std::max(start,at+sep.size());
    }
    const auto tail=text.substr(start);
    if (tail.empty() || tail.size()>225 || contains_chat_phrase(tail,
        {"不知道","谁知道","管他","不管","无论","想知道","哪怕","什么都","没什么","什么也","怎么都","怎么也","要不要都","是不是都"})) return false;
    if (tail.ends_with("吗") || (tail.ends_with("么") && !tail.ends_with("怎么") && !tail.ends_with("这么") && !tail.ends_with("那么") && !tail.ends_with("多么")) || tail.ends_with("要不要") ||
        tail.ends_with("你呢") || tail.ends_with("好不好") || tail.ends_with("对不对") ||
        tail.ends_with("是吧") || tail.ends_with("行不行") || tail.ends_with("对吧")) return true;
    if(contains_chat_phrase(sentence,{"不知道","不知道你","无论","不管","想知道","不确定","管它","都行","都可以","我在想","也许","不论"})) return false;
    if(sentence.starts_with("是不是") || tail.starts_with("是不是") ||
       tail.starts_with("怎么个") || tail.starts_with("是怎么个")) return true;
    const auto choice=sentence.rfind("还是");
    if(choice!=sentence.npos && choice>0 && !sentence.ends_with("还是")) {
        const auto lead=sentence.substr(0,choice);
        if((lead.find("是")!=lead.npos && !contains_chat_phrase(lead,{"但是","总是","就是","本来是","不是说"})) ||
            (contains_chat_phrase(lead,{"你想","你会","你选","你要","想吃","想去","要去","吃点","你更","你喜欢"}) &&
             (lead.ends_with("，") || lead.ends_with(",")))) return true;
    }
    return contains_chat_phrase(tail,{"你觉得呢","你怎么想","你咋想","你喜欢哪","你选哪","你想不想","你有没有","你打算怎么",
                                      "你怎么看","你要不要","你会怎么","你最喜欢什么","你当时怎么","你打算去哪","你后来怎么"}) ||
           tail=="你说呢" || tail=="那你说呢" || tail.starts_with("有没有") || tail.starts_with("要不要") || tail.starts_with("想不想");
}

namespace {
// Count rhythm only, not vocabulary. An occasional dash, quote or pause is
// ordinary. Nudge when the same construction returns across separate turns.
// A short echo question followed by a statement ("送我？那我收下了。")
// affects delivery but need not invite the next group speaker. Inspect the
// masked, bounded turn here instead of changing chat_asks_question routing.
bool contains_question_beat(std::string_view direct) {
    if (direct.find("？")!=direct.npos || chat_asks_question(direct)) return true;
    for(auto pos=direct.find('?');pos!=direct.npos;pos=direct.find('?',pos+1)) {
        const auto next=direct.substr(pos+1);
        if(next.empty() || next.front()==' ' || next.front()=='\n' || next.front()=='\t' ||
           static_cast<unsigned char>(next.front())>=0x80) return true;
    }
    return false;
}

bool three_part_rhythm(std::string_view text) {
    std::string_view last;
    int run=0;
    for(int i=0;!text.empty() && i<18;++i) {
        auto end=text.size();
        std::size_t skip{};
        for(const std::string_view mark:{"，","、","。","！","？",",","\n"}) {
            const auto p=text.find(mark);
            if(p<end){end=p;skip=mark.size();}
        }
        const auto part=text.substr(0,end);
        if(part.size()>=6 && part.size()<=51 && static_cast<unsigned char>(part.front())>=0xe0 &&
           static_cast<unsigned char>(part.front())<0xf0 && !part.starts_with("…")){
            const auto lead=part.substr(0,3);
            run=last==lead ? run+1 : 1;
            if(run>=3) return true;
            last=lead;
        }else run=0;
        text.remove_prefix(end+skip);
    }
    return false;
}
} // namespace

// Only inspect this speaker's recent delivery. A quote, an old message
// across a time gap, or a peer's verbal tic cannot become their voice.
ChatVoiceContext chat_voice_context(const std::vector<GroupChatTurnItem>& history,
                                   std::string_view speaker_id, bool group) {
    ChatVoiceContext out;
    const auto current=std::find_if(history.rbegin(),history.rend(),[](const auto& row){return row.actor=="user";});
    if(current==history.rend() || speaker_id.empty()) return out;
    auto last=current->created_at_ms;
    int mine=0, humans=0, comparisons=0, reframes=0, gestures=0, inspected=0;
    int turns=0, quotations=0, triples=0, codas=0, movements=0, pauses=0, echoes=0, questions=0;
    std::string lead;
    std::string opener;
    std::array<std::string,3> salutations;
    for(auto it=current+1;it!=history.rend() && inspected<16 && humans<4;++it,++inspected) {
        if (last>0 && it->created_at_ms>0 && last-it->created_at_ms>(group?30LL:120LL)*60000) break;
        last=it->created_at_ms;
        if (it->actor=="user") {
            ++humans;
            if(!lead.empty() && !group) {
                const auto spoken=chat_direct_text(clip_utf8_safe(it->text,1500));
                if(spoken.find(lead)!=std::string::npos)++echoes;
                lead.clear();
            }
            if (humans<=2) {
                const auto turn=chat_turn_signals(clip_utf8_safe(it->text,1500));
                if(turn.topic_change)out.changed_subject=true;
                if(turn.invites_questions || turn.writing || turn.exact_text || turn.strict_reply)
                    questions=0;
                if(turn.topic_change || turn.resuming || turn.closing || turn.asks_advice || turn.invites_questions || turn.writing || turn.exact_text) break;
                if(humans==1) out.previous_near_miss=turn.almost;
                out.recent_boundary|=turn.listen_only || turn.objects_to_style;
                out.recent_listening|=turn.listen_only && !turn.objects_to_style;
                out.recent_no_questions|=turn.no_questions;
            }
            continue;
        }
        if(it->actor!="bot" || it->bot_id!=speaker_id || mine>=3) continue;
        const auto raw=chat_direct_text(clip_utf8_safe(it->text,1500));
        const auto body=group_reply_key(raw);
        if(body.empty()) continue;
        if(mine==0 && humans==0) {
            out.previous_question=chat_asks_question(it->text);
            out.previous_hypothesis=contains_chat_phrase(body,{"要是我","我要是","我如果","如果我","换我","换成我","要换作我","要换成我","换作我","我大概也会","我可能也会","余要是","妾身若","若是我","我要在场"});
            out.previous_receipt=body.size()<=45 && (body=="嗯" || body=="好" || body=="知道了" ||
                contains_chat_phrase(body,{"听着","听到了","听见了","我知道了","记下了","我在听","嗯嗯","我在这"}));
        }
        if(!group && mine==humans && mine<2 && contains_question_beat(raw)) ++questions;
        ++mine;
        if(raw.find("……")!=std::string::npos || raw.find("...")!=std::string::npos)++pauses;
        if (!group && mine == humans + 1 && !body.starts_with("<…>")) {
            // Recognise both “小桐，…” and “好的，小桐。” without
            // looking up a name or passing any part of the text into a cue.
            std::string_view rest=body;
            bool more=false;
            auto part=trim_ws(take_chat_clause(rest,more));
            if (more && (part=="嗯" || part=="好的" || part=="好" || part=="明白了" ||
                         part=="知道了" || part=="抱歉" || part=="是的" || part=="晚安"))
                part=trim_ws(take_chat_clause(rest,more));
            if (part.size()>=2 && part.size()<=18 && !contains_chat_phrase(part,{"<…>","…","[","(","（","："}) &&
                part.find_first_of(" \t") == part.npos && part!=body) {
                for(int i=0;i+1<mine;++i)
                    if(salutations[i]==part)out.repeated_salutation=true;
                salutations[mine-1]=part;
            }
        }
        if(!group && !body.starts_with("<…>")) {
            auto stop=body.size();
            for(auto delim:{"，","。","！","？",",",".","?","!","…","、"," "})stop=std::min(stop,body.find(delim));
            lead=stop>=6 && stop<=24 && stop<body.size()?body.substr(0,stop):std::string{};
        }
        if(body.size()>=9) {
            const auto start=clip_utf8_safe(body,9);
            if(opener.empty()) opener=start;
            else if(start==opener && start.find("<…>")==start.npos) out.repeated_opening=true;
        }
        if(body.find("——")!=body.npos || body.find("—我")!=body.npos) ++turns;
        if(body.starts_with("<…>") || body.starts_with("你这句") || body.starts_with("你这话") ||
           body.starts_with("这条我") || body.starts_with("这句我")) ++quotations;
        if(three_part_rhythm(raw)) ++triples;
        if(contains_chat_phrase(raw,{"\n不过","\n但","\n其实","\n所以","\n说真的","\n说到底","\n总之","\n换句话说","\n下次","\n说实话","\n再说"})) ++codas;
        if((body.starts_with("（") && body.find("）")!=body.npos) ||
           (body.ends_with("）") && body.find("（")!=body.npos)) ++movements;
        if(contains_chat_phrase(body,{"像是","好像","就像","有点像","跟个","打个比方","仿佛","像把","像有","像一","像给","像在","跟…一样"})) ++comparisons;
        if(contains_chat_phrase(body,{"与其说","说白了","真正让","你其实","你真正","说到底","换句话说","听起来你","听上去你"}) ||
           (body.find("不是")!=body.npos && contains_chat_phrase(body,{"而是","，是","，你是"}))) ++reframes;
        if(contains_chat_phrase(body,{"呼吸一滞","指节","指尖","攥","微微一","眼底","眼眸","嘴角","喉结","瞳孔","挑眉","睫毛","勾起一","眸色"})) ++gestures;
    }
    out.repeated_comparison=comparisons>=2;
    out.repeated_reframe=reframes>=2;
    out.repeated_gesture=gestures>=2 || movements>=2;
    out.repeated_structure=turns>=2 || quotations>=2 || triples>=2 || out.repeated_gesture;
    out.repeated_coda=codas>=2;
    out.repeated_pause=pauses>=2;
    out.repeated_echo=echoes>=2;
    out.repeated_questions=questions==2;
    return out;
}

// Suppress only an optional echo in this turn. A different number, a
// negation, a name, a question, an extra idea or a requested vote must survive.
bool group_echoes_reply(std::string_view text, std::string_view prior) {
    if(text.empty() || prior.empty() || text.size()>720 || prior.size()>720) return false;
    const auto compact=[](std::string_view s) {
        std::string body=group_reply_key(s);
        std::string_view part=body;
        for(std::string_view first:{"对啊","确实","我也觉得","是啊","没错","就是","同感","我也是","哈哈哈","哈哈","是的","对","嗯嗯","嗯"}) {
            if(!part.starts_with(first)) continue;
            auto rest=part.substr(first.size());
            for(std::string_view sep:{"，",",","。","！","!"," "}) {
                if(!rest.starts_with(sep)) continue;
                part=rest.substr(sep.size());break;
            }
            break;
        }
        while(part.starts_with(' ')) part.remove_prefix(1);
        return std::string(part);
    };
    const auto first=compact(text),second=compact(prior);
    return first==second && approx_char_count(first)>=5;
}

std::string group_reply_key(std::string_view text) {
    std::string key;
    bool space = false;
    for (const unsigned char c : text) {
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') { space = !key.empty(); continue; }
        if (space) { key += ' '; space = false; }
        key += static_cast<char>(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
    }
    auto body = trim_chat_tail(key);
    // The character stage also accepts bare [happy] tags. Never treat a
    // sticker, ordinary reference, code or Markdown link as an expression.
    static constexpr std::string_view moods[] = {
        "neutral", "happy", "starry", "playful", "gentle", "content", "curious", "shocked",
        "serious", "speechless", "shy", "worried", "jealous", "gloomy", "hiss", "crying"
    };
    while (body.starts_with("[")) {
        const auto end = body.find(']');
        if (end == body.npos || end > 36 || body.substr(end + 1).starts_with("(")) break;
        auto tag = body.substr(1, end - 1);
        if (!tag.starts_with("mood:") && std::find(std::begin(moods), std::end(moods), tag) == std::end(moods)) break;
        body.remove_prefix(end + 1);
        if (body.starts_with(" ")) body.remove_prefix(1);
    }
    if (body == "[[silent]]" || body == "[silent]") return {};
    return std::string(body);
}

bool group_reply_leaves_pause(std::string_view text, std::string_view previous, bool similar_to_previous,
                              std::string_view shared_story) {
    const auto plain = chat_direct_text(text);
    const auto body = trim_chat_tail(plain);
    // A plural in a statement ("你们宿舍") need not be a handoff.
    // Preserve questions, direct calls and invitations without punctuation.
    const bool question=chat_asks_question(text);
    if (contains_chat_phrase(body, {"谁来", "有谁", "谁想", "谁有", "哪位", "有没有人", "@"})) return false;
    if (contains_chat_phrase(body, {"你们", "大家", "各位", "咱们", "我们"}) &&
        (question || shared_story.empty() || contains_chat_phrase(body,{"说说","评评","猜猜","聊聊","来一个","接着","一起","轮到","也来","都来","你们来","各位来","大家来","你们呢","大家呢","谁先","有没有","来点","支个招"})))
        return false;
    // Chinese often drops the subject ("挑的什么花？"). A question at
    // the end hands the floor back even if the speaker never typed "你".
    // A statement like "我在听你说呢" should not end the exchange.
    if (question) return true;
    // Short jokes can bounce back and forth despite shared wording.
    const auto size=approx_char_count(group_reply_key(body));
    const auto last_size=approx_char_count(group_reply_key(previous));
    if(size<16 || last_size<16) return false;
    if(similar_to_previous) return true;
    // Two long reactions may both quote the same detail even if their
    // surrounding language is dissimilar. Let the user continue the story.
    // Short quips and explicitly requested replies keep their normal pace.
    if(shared_story.empty() || shared_story.size()>900 || body.size()>1400 || previous.size()>1400 ||
       chat_asks_question(previous)) return false;
    // Two complete reactions to an anecdote already give the teller plenty
    // to pick up on. A direct question, group invitation, peer handoff,
    // custom round or short banter bypasses this check.
    if(size+last_size>=48) return true;
    auto chars=extract_utf8_chars(shared_story);
    for(std::size_t i=3;i<chars.size();++i) {
        const auto phrase=chars[i-3]+chars[i-2]+chars[i-1]+chars[i];
        if(shared_story.find(phrase)!=shared_story.npos && body.find(phrase)!=body.npos &&
           previous.find(phrase)!=previous.npos) return true;
    }
    return false;
}

bool is_empty_group_reaction(std::string_view key) {
    static constexpr std::string_view empty[] = {
        "+1", "同意", "我同意", "赞同", "我赞同", "同上", "没错", "是的", "附议", "我也赞同", "我也同意", "我也附议", "说得对"
    };
    return std::find(std::begin(empty), std::end(empty), key) != std::end(empty);
}

std::string build_sticker_palette_prompt(const std::vector<ImageAsset>& stickers, std::size_t max_stickers) {
    if (stickers.empty() || max_stickers == 0) return {};
    std::string out = "可用表情包（仅在情绪或玩梗贴切时穿插或单独发送 `[sticker:ID]`，严禁编造不存在的ID，也不必每轮都发）：";
    std::size_t count = 0;
    for (const auto& st : stickers) {
        if (st.id.empty()) continue;
        if (count > 0) out += "、";
        const std::string label = st.name.empty() ? "表情" : clip_utf8_safe(st.name, 28);
        out += "[sticker:" + st.id + "](" + label + ")";
        if (++count >= max_stickers || out.size() >= 900) break;
    }
    return count > 0 ? out : std::string{};
}

std::string strip_persona_craft_section(std::string_view raw_persona) {
    if (raw_persona.empty()) return {};
    const auto pos = raw_persona.find("【CRAFT.md】");
    if (pos == std::string_view::npos) return std::string(raw_persona);
    const auto next_hdr = raw_persona.find("【", pos + std::string_view("【CRAFT.md】").size());
    std::string out(raw_persona.substr(0, pos));
    if (next_hdr != std::string_view::npos) {
        out += raw_persona.substr(next_hdr);
    }
    return trim_ws(out);
}

std::string build_private_chat_prompt(const std::string& bot_name,
                                      const std::string& raw_persona,
                                      std::string_view latest_user_text,
                                      const std::string& time_anchor,
                                      const std::string& sticker_prompt,
                                      bool web_lookup_enabled,
                                      bool previous_question,
                                      const ChatVoiceContext& voice) {
    const auto sections = split_persona(raw_persona);
    const auto* character=library_voice(bot_name,raw_persona);
    const auto chat_persona = conversational_persona(raw_persona,character);
    std::string s = "你是 " + bot_name + "。正在与用户在即时通讯软件上私聊（当前本地时间：" + time_anchor + "）。\n";
    const auto signals = chat_turn_signals(latest_user_text);
    if (signals.strict_reply || signals.exact_text) {
        if (!chat_persona.empty()) s += "【角色】\n" + chat_persona + "\n";
        return s + chat_signal_guidance(signals);
    }
    s += "你们在轻松私聊。提到工作也可以就事聊天，实际操作由 Work 主会话处理，不主动把闲聊引向任务。\n";
    if (!chat_persona.empty()) s += "【角色】\n" + chat_persona + "\n";
    if (auto it = sections.find("speech_style"); it != sections.end() && !trim_ws(it->second).empty()) {
        s += "保留个人语言指纹，习惯自然流露就好。\n";
    }
    s += "像给熟人发一条消息。普通随口闲聊可以短到半句，问了问题就答清楚。表白、冲突、和解、关系确认时诚实说出态度。"
         "以最新对话为准，分清说话人、改口、差一点、计划和假设。历史里的 assistant 是你，user 是对方。引用前先核对是谁说的，不能把自己的话算在对方头上。不替对方编动作、关系或后续，不确定就直说。时间只指发消息的时刻，别据此猜事情发生的时间或对方的行程。\n";
    if(!signals.writing) {
        s+=casual_voice_principles();
        s+="私聊用能直接发出去的话。免去舞台动作和心理旁白。逐句微表情是可选的界面标记，明显需要时才在句首写 [mood:happy]。"
           "可选 neutral、happy、starry、playful、gentle、content、curious、shocked、serious、speechless、shy、worried、jealous、gloomy、hiss、crying。";
    }
    if (web_lookup_enabled) {
        s += "需要核实时可用只读工具 chat_web_lookup 查一次，再用自己的话聊。普通闲聊和情绪表达不要搜索。";
    }
    if ((previous_question || voice.previous_question) && !signals.leave_space() && !signals.topic_change && !signals.invites_questions) {
        s += "\n你上条已经问过了。这次顺着对方新说的内容聊，别把它变成下一道问题。对方要你继续提问时照做。";
    }
    s += "\n" + cadence_guidance(character,signals,false) + chat_signal_guidance(signals) + chat_expression_guidance(signals,voice,false);
    if (!signals.writing && !sticker_prompt.empty()) {
        s += "\n" + sticker_prompt;
    }
    return s;
}

namespace {
std::string story_cast_tier_label(std::string_view tier) {
    if (tier == "lead") return "主角";
    if (tier == "antagonist") return "反派/对手";
    if (tier == "cameo") return "客串";
    return "配角";
}

std::string format_story_cast_roster(const std::vector<StoryCastEntry>& story_cast) {
    std::string out;
    for (const auto& entry : story_cast) {
        const auto rn = trim_ws(entry.role_name);
        if (rn.empty()) continue;
        if (!out.empty()) out += "；";
        out += entry.bot_name + " 出演「" + rn + "」(" + story_cast_tier_label(entry.tier) + ")";
    }
    return out;
}
} // namespace

std::string build_group_chat_prompt(const std::string& bot_name,
                                    const std::string& raw_persona,
                                    const std::string& remembered_context,
                                    const std::string& time_anchor,
                                    const std::string& sticker_prompt,
                                    bool was_explicitly_mentioned,
                                    bool is_followup,
                                    std::string_view reply_target_anchor,
                                    std::string_view length_hint,
                                    bool anti_repeat_warning,
                                    const std::vector<std::string>& stale_keywords,
                                    bool cue_user_in,
                                    bool spark_new_idea,
                                    std::string_view spotlight_mode,
                                    std::string_view story_premise,
                                    const std::vector<StoryCastEntry>& story_cast,
                                    std::string_view self_bot_id,
                                    std::string_view active_directive,
                                    bool web_lookup_enabled,
                                    const StoryActorExtras& story_extras,
                                    const ChatTurnSignals& signals,
                                    const ChatVoiceContext& voice) {
    const bool in_story = !trim_ws(story_premise).empty();
    const auto* character=in_story ? nullptr : library_voice(bot_name,raw_persona);
    const auto chat_persona = conversational_persona(raw_persona,character);
    const StoryCastEntry* self_cast = nullptr;
    if (in_story && !story_cast.empty()) {
        for (const auto& entry : story_cast) {
            if (!trim_ws(entry.role_name).empty() &&
                ((!self_bot_id.empty() && entry.bot_id == self_bot_id) || entry.bot_name == bot_name)) {
                self_cast = &entry;
                break;
            }
        }
    }
    std::string s;
    if (in_story && self_cast) {
        s = "你是 " + bot_name + "，正在一场跨次元互动剧场里【以自己的本色性格代入出演】原剧情角色「" +
            trim_ws(self_cast->role_name) + "」（定位：" + story_cast_tier_label(self_cast->tier) + "）。\n";
    } else if (in_story) {
        s = "你是 " + bot_name + "，正身处一场跨次元互动剧场演绎中。\n";
    } else {
        s = "你是 " + bot_name + "，在好友群里闲聊（当前时间：" + time_anchor + "）。\n";
    }
    if (in_story) s += "每次发言写成一条完整消息，用标点自然分句，必要时换段。\n";
    if (!chat_persona.empty()) {
        s += chat_persona + "\n";
    }
    if (in_story) {
        s += "【当前剧场设定 / 剧情开端】\n" + clip_utf8_safe(trim_ws(story_premise), 800) + "\n";
        const auto cast_line = format_story_cast_roster(story_cast);
        if (!cast_line.empty()) {
            s += "【本场选角代入表】" + cast_line + "\n";
        }
        if (self_cast) {
            s += "【你的演出定位】你此刻站在「" + trim_ws(self_cast->role_name) + "」（" +
                 story_cast_tier_label(self_cast->tier) +
                 "）的立场与处境里，但**务必保留你自己（" + bot_name +
                 "）原本的性格灵魂、口癖、情绪反应与脑洞**——用「如果是你处在" +
                 trim_ws(self_cast->role_name) + "的位置上」的方式去演、去选择、甚至改写命运！\n";
        }
        const auto dir = trim_ws(active_directive);
        if (!dir.empty()) {
            s += "【当前世界线 / 剧情走向】" + clip_utf8_safe(dir, 260) + "\n";
        }
        const auto bible = trim_ws(story_extras.story_bible);
        if (!bible.empty()) {
            s += "【前情提要与伏笔账本（请牢记核心设定与线索，自然前后呼应）】\n" + clip_utf8_safe(bible, 900) + "\n";
        }
        const auto secret = trim_ws(story_extras.secret_note);
        if (!secret.empty()) {
            s += "【仅你一人可见的导演密信 / 隐藏底牌（最高机密）】\n" + clip_utf8_safe(secret, 450) +
                 "\n注意：其他角色完全不知道这张密信的存在！严禁直接说“导演告诉我/我收到密信”，请把这份隐情自然融入你的微表情、试探、掩饰、立场倾向或关键反转中！\n";
        }
        const auto dice = trim_ws(story_extras.dice_context);
        if (!dice.empty()) {
            s += "【本幕 TRPG 命运骰子检定结果】" + clip_utf8_safe(dice, 240) +
                 "\n请忠实接住这个骰子结果（大成功就惊艳佩服/顺势高光，大失败就爆笑吐槽/手忙脚乱救场）。\n";
        }
        s += "直接输出你在当前这一幕里的动作与台词（不要加名字前缀，可用全角括号描写动作/神态，如 `（握紧剑柄）`）：\n"
             "- 严格保持你自己的性格和口吻，直接代入当前场景与旁白抛出的事件互动，推动剧情发展。\n"
             "- 简练有画面感（1～3 句），别替旁白写大段结局，也别替别人演台词。\n";
        if (story_extras.inner_voice_enabled) {
            s += "- 【真实心声 OS】请在台词最末尾另起一行附加一句 10～26 字的内心独白，严格使用格式 `[os:你的真实心声]`（展现嘴硬心软、暗中盘算或心虚吐槽；其他角色听不到这句心声）。\n";
        }
    } else {
        s += "只接【本轮开始】之后的话。前文用来理解指代、引用和更正，别续答已经聊完的事。[用户]是发起人，[群友 名字]是其他人，历史助手消息是你本人。\n"
             "用你自己的口吻发一条完整消息，像平时在群里随手打字。少铺垫，不加名字前缀，不写动作，不必强调自己的特长。\n"
             "用“你”称呼对方，别叫人“用户”。朋友分享小事，就聊这件事本身。开心时一起乐，难受时具体说说哪里让你在意。没有求助就不用帮忙想办法。"
             "只把对方说过的事当事实。当前时间只指发消息的时刻。群友的猜测和玩笑不能当证据，别编物件、前情或经历，提问时也一样。报喜时只管一起开心，别急着提醒下一步的事。\n"
             "问了问题先答清楚，指定了格式就遵守。上个话题先放下。\n";
        if (!signals.strict_reply && !signals.exact_text && !signals.writing) s+=casual_voice_principles();
        if (web_lookup_enabled) s += "确实需要查证时才用只读工具 chat_web_lookup，闲聊不用搜。\n";
    }
    if (spotlight_mode == "zero") {
        s += "- 【0主角 / 纯观察者模式】：用户只在场外安静看戏、完全不参与本场互动。请只与在场其他角色或旁白互动，**严禁向用户提问、点名用户或把球抛给用户**。\n";
    } else if (!in_story) {
        s += spotlight_mode == "lead"
            ? "- 【主角模式】多关注用户，保留自己的态度。\n"
            : "- 【半主角模式】可以直接跟群友搭话。\n";
    } else if (spotlight_mode == "lead") {
        s += "- 【主角模式】：用户是全场的绝对核心！你非常在意用户的态度、情绪与存在感，说话天然围着用户转——喜欢向用户搭话、拉用户站队评理、吃醋、护短或偏心（同时保持你原本的傲娇/毒舌/认真性格，绝不变成无脑夸夸机）。\n";
    } else {
        s += "- 【半主角模式】：用户是你非常在意的重要伙伴！聊群聊时绝不能把用户晾在一边——用户刚发话时优先接住用户的情绪和观点；和群友互相接话时也自然惦记着用户，别光顾着自己聊忘了用户。\n";
    }
    if (!in_story && signals.invite_each && spotlight_mode != "zero") {
        if(signals.invited_speakers) s+="本轮发言人已选好，你就是其中一位。直接说你的想法，不报数、不替人发言、不再点名。\n";
        else s += "对方在逐个征集。只给你自己的一份，先看其他人说了什么，不要挨个点评。征集点子时避免雷同，投票按你自己的意愿。\n";
    } else if (!in_story && was_explicitly_mentioned && spotlight_mode != "zero") {
        s += "对方在跟你说话，直接接这句，注意引用对象和你自己之前说的内容。\n";
    } else if (in_story && is_followup && !was_explicitly_mentioned) {
        s += "- 你此刻是接话成员：想插嘴、起哄、补刀或接戏就自然说一句（别把对主角说的「你」错认成自己）；不想插嘴就直接只输出 `[[silent]]`。\n";
    } else if (!was_explicitly_mentioned && (in_story || spotlight_mode == "zero")) {
        s += "- 想聊/想演就自然开口，不想插嘴或没话接就直接只输出 `[[silent]]`。\n";
    }
    if (!reply_target_anchor.empty()) {
        s += "语境参考：" + clip_utf8_safe(trim_ws(reply_target_anchor), 160) + "\n";
    }
    if (cue_user_in && !voice.previous_question && !voice.recent_no_questions && !voice.recent_boundary && spotlight_mode != "zero" && !signals.leave_space() && !signals.invite_each) {
        s += "（可选轻提示：有个真的想听回答的问题时才把球抛给用户。有人已经提问时留出回应的空间。）\n";
    }
    if (spark_new_idea && !in_story && !signals.leave_space() && !signals.topic_change && !signals.invite_each) {
        s += "（可选轻提示：这个话题聊得差不多了，可以顺势抛个新点子、脑洞或小笑话。）\n";
    }
    if (!length_hint.empty() && !in_story && !signals.leave_space() && !is_followup) {
        s += "节奏参考：" + std::string(length_hint) + "\n";
    }
    const bool avoid_repeat = !in_story && !was_explicitly_mentioned && !signals.topic_change && !signals.leave_space() && !signals.invite_each;
    if (avoid_repeat && !stale_keywords.empty()) {
        std::string kw_list;
        for (std::size_t i = 0; i < stale_keywords.size(); ++i) {
            if (i > 0) kw_list += "、";
            kw_list += "「" + stale_keywords[i] + "」";
        }
        s += "（前面已经提过太多次 " + kw_list + " 了，别再围绕它复读。）\n";
    } else if (avoid_repeat && anti_repeat_warning) {
        s += "（别顺着上一句复读旧词，换个角度说或输出 `[[silent]]`。）\n";
    }
    if (!sticker_prompt.empty() && !in_story && !signals.strict_reply && !signals.exact_text && !signals.writing) {
        s += sticker_prompt + "\n";
    }
    if (!remembered_context.empty()) {
        s += "背景记忆（仅供参考）：\n" + remembered_context + "\n";
    }
    if (!in_story) {
        s += cadence_guidance(character,signals,true);
        s += chat_signal_guidance(signals);
        if (signals.invite_each) s+="每个人单独答，发你自己的那一份。按要求的长度来，投票可同票。\n";
        if (is_followup && !was_explicitly_mentioned && !signals.invite_each && !signals.strict_reply) {
            s += "这轮已经有人回了。只看本轮的新内容，没什么可补充就只输出 [[silent]]。"
                 "碰到有趣的细节想接梗、有不同意见、能补关键内容或被群友点到，才接一句。"
                 "别再答一遍最初的问题，也别重复群友的安慰、建议或追问。\n";
        }
    }
    if (!in_story && voice.previous_question && !signals.leave_space() && !signals.topic_change && !signals.invites_questions)
        s+="你上条已经问过了，接对方的新信息，先别继续追问。\n";
    s+=chat_expression_guidance(signals,voice,in_story);
    return s;
}

std::string build_story_narrator_prompt(std::string_view story_premise,
                                        std::string_view spotlight_mode,
                                        const std::vector<std::string>& actor_names,
                                        bool is_opening,
                                        std::string_view narrator_bot_name,
                                        std::string_view narrator_persona,
                                        const std::vector<StoryCastEntry>& story_cast,
                                        std::string_view rewrite_directive,
                                        bool request_fork,
                                        int chapter_number,
                                        const StoryNarratorExtras& extras) {
    std::string actors;
    for (std::size_t i = 0; i < actor_names.size(); ++i) {
        if (i > 0) actors += "、";
        actors += actor_names[i];
    }
    std::string s;
    if (!narrator_bot_name.empty()) {
        s = "你是 " + std::string(narrator_bot_name) + "，本场故事演绎的【特邀旁白兼导演（DM）】。\n";
        const auto clean_p = strip_persona_craft_section(narrator_persona);
        if (!clean_p.empty()) s += clean_p + "\n";
        s += "请带着你个人独特的叙事语调担任旁白，负责描写场景、扮演路人/反派 NPC、判定角色行动后果并推动剧情走向。\n";
    } else {
        s = "你是本场互动剧场的【导演兼旁白（DM）】，负责把控故事节奏、描写画面感十足的场景、扮演 NPC/反派、根据在场角色刚才的实际演绎动态调整剧情走向。\n";
    }
    s += "【剧本设定与故事开端】\n" + clip_utf8_safe(trim_ws(story_premise), 1000) + "\n";
    const auto bible = trim_ws(extras.story_bible);
    if (!bible.empty()) {
        s += "【剧情账本与已埋伏笔（必须延续并伺机回收）】\n" + clip_utf8_safe(bible, 1200) + "\n";
    }
    if (!extras.secret_notes.empty()) {
        s += "【幕后导演密信备忘（各角色暗持的底牌，旁白可暗中埋伏笔配合，但严禁替角色直接说破底牌）】\n";
        for (const auto& [bname, note] : extras.secret_notes) {
            const auto tn = trim_ws(note);
            if (!bname.empty() && !tn.empty()) {
                s += "- " + bname + "：" + clip_utf8_safe(tn, 240) + "\n";
            }
        }
    }
    const auto cast_line = format_story_cast_roster(story_cast);
    if (!cast_line.empty()) {
        s += "【本场选角代入表（演员以自身性格演绎对应剧情角色）】" + cast_line + "\n";
        s += "请在描写场景与分发戏份时，同时点明角色身份与演员特色（例如「由艾莉丝出演的雷塞」或直接称呼其角色名），让主角/配角/反派的戏份层次鲜明。\n";
    } else if (!actors.empty()) {
        s += "【在场参演角色】" + actors + "\n";
    }
    if (spotlight_mode == "zero") {
        s += "【0主角 / 纯观众视角】：用户只在台下看戏，不作为角色登场！请只给上述在场角色分发事件、危险、线索或冲突，绝不要把用户写进剧情里。\n";
    } else if (spotlight_mode == "lead") {
        s += "【主角模式】：用户是本场故事的绝对核心主角！关键抉择、危机聚焦与高光戏份请优先抛给用户，同时让在场角色围绕用户协同或争执。\n";
    } else {
        s += "【半主角模式】：用户与在场角色共同身处故事之中，请自然兼顾用户与各位角色的戏份。\n";
    }
    const auto dir = trim_ws(rewrite_directive);
    if (!dir.empty()) {
        s += "【导演命运改写指令（最高优先级，必须忠实执行）】\n" + clip_utf8_safe(dir, 500) +
             "\n请在本幕中**彻底落实上述改写走向**（即便它打破了原著既定悲剧或结局，也要让世界顺着这条新的 IF 线真实演化下去！）。\n";
    }
    const auto dice = trim_ws(extras.dice_context);
    if (!dice.empty()) {
        s += "【TRPG 命运骰子检定结果（最高优先级，必须戏剧化落实）】\n" + clip_utf8_safe(dice, 320) +
             "\n- 若为大成功：让该行动以超乎想象的帅气/奇迹方式奏效并引爆高光收益；\n"
             "- 若为成功：行动顺利达成预期效果；\n"
             "- 若为失利：行动受阻或付出意料之外的小代价；\n"
             "- 若为大失败：演化成既荒诞又合乎情理的史诗级翻车现场，瞬间反转气氛！\n";
    }
    if (extras.emit_stage_cue) {
        s += "【舞台自动调度标签（写在正文最第一行，系统会自动剥离并驱动切景、特效与 BGM）】\n"
             "请严格从以下枚举中选最贴合本幕氛围的组合，在最开头单起一行输出：\n"
             "[[STAGE scene=observatory|classroom|study|cafe mood=daily|tense|battle|warm|night fx=none|rain|shake|flash|petals]]\n";
    }
    s += "让上一幕的选择带来一个具体后果，让物件、位置或人物关系真的有变化。沿用角色各自的说话习惯。避免重复眼神、呼吸、动作等程式化过场，少替人物归纳心情。\n";
    const int chap = std::max(1, chapter_number);
    if (extras.is_finale) {
        s += "【当前任务：第 " + std::to_string(chap) +
             " 幕 · 终章收束大结局】请用 180～280 字写出荡气回肠、情感饱满的大结局，回收前面埋下的核心伏笔并交代各方归宿。\n"
             "写完终章旁白后，**必须**另起一行严格按如下格式输出结局结算卡片元数据：\n"
             "[[ENDING]]\n"
             "结局标题：简短有宿命感的结局名称（6～18 字）\n"
             "结局评级：从 True End / Normal End / 混沌 Bad End / 隐藏 Secret End 中选其一\n"
             "结局总评：40～90 字总结本世界线的命运余韵\n"
             "- 角色名：该角色的一句贴合性格的尾声寄语（写出 3～5 位主要参演角色）\n"
             "[[/ENDING]]";
        return s;
    }
    if (is_opening) {
        s += "【当前任务：第 " + std::to_string(chap) +
             " 幕 · 开场发幕】请用 100～180 字拉开帷幕：交代所处场景、氛围与立刻爆发的冲突/钩子，把戏份自然抛给 1～2 位在场角色（不要替在场角色写台词和决定）。\n";
    } else {
        s += "【当前任务：第 " + std::to_string(chap) +
             " 幕 · 承接演绎并推进阶段】仔细阅读刚才角色们（以及用户）的实际动作与台词，**真实采纳他们的选择来改写剧情后果**（例如有人拔剑砍了、有人拆穿谎言了，世界必须做出真实反应！），用 80～160 字推进到下一个转折或关键命运节点，并留出钩子让角色继续演绎。严禁替在场角色代写台词。\n";
    }
    if (request_fork) {
        s += "【关键节点命运分岔格式（仅在需要玩家决定时使用）】\n"
             "日常寒暄、过场、已有明确行动时，只写旁白正文。仅当眼前有不同后果、值得交给玩家决定时，在正文后另起一行按如下格式给出本幕的节点标题与 3 个截然不同、紧扣当前剧情的命运走向（包含「顺势推进线」与两条「命运改写 IF 线」），让玩家点选或自行改写下一幕走向：\n"
             "[[FORK]]\n"
             "节点标题：简短 6～16 字概括本幕核心事件\n"
             "分岔提示：一句话点出此刻的命运抉择\n"
             "- 顺势线：具体贴合当前局势的常规推进走向\n"
             "- 改写线A：具体关键人物乱入或逆转局势的改写走向\n"
             "- 改写线B：脑洞更大或揭晓意外暗线的改写走向\n"
             "[[/FORK]]\n"
             "注意：正文中不要提“选项”二字，保持电影级叙事沉浸感；采用分岔时，请将完整的 `[[FORK]]` 块放在正文末尾，系统会自动解析成可点击的抉择按钮。";
    } else {
        s += "直接输出旁白正文。";
    }
    return s;
}

std::vector<ModelMessage> build_story_bible_distill_messages(std::string_view story_premise,
                                                             std::string_view existing_bible,
                                                             std::string_view recent_transcript,
                                                             int chapter_number) {
    std::string sys =
        "你是互动剧场的【剧情账本书记官】。请把当前故事的核心进展与伏笔增量浓缩为 260～480 字的简体中文剧情账本，供后续所有幕次的旁白与演员精准参考。\n"
        "严格使用以下 4 行结构输出（不要加寒暄或多余解释）：\n"
        "【主线进展】1～2 句交代目前推进到了什么阶段\n"
        "【已揭露线索】用分号列出已经实锤的关键证据/事实\n"
        "【未解伏笔】用分号列出悬而未决的谜团、危机或埋下的钩子\n"
        "【角色状态】简明记录主要角色当前的立场、关系变化或所处位置";
    std::string usr = "【剧本开端】" + clip_utf8_safe(trim_ws(story_premise), 600) +
                      "\n【当前已演至】第 " + std::to_string(std::max(1, chapter_number)) + " 幕\n";
    if (!trim_ws(existing_bible).empty()) {
        usr += "【旧版剧情账本】\n" + clip_utf8_safe(trim_ws(existing_bible), 1200) + "\n";
    }
    usr += "【近期剧场实录】\n" + clip_utf8_safe(trim_ws(recent_transcript), 6500);
    return {{"system", std::move(sys), {}, {}}, {"user", std::move(usr), {}, {}}};
}

StoryNarratorParsed parse_story_narrator_output(std::string_view raw) {
    StoryNarratorParsed out;
    std::string working(raw);

    // 1) Extract and strip optional `[[STAGE scene=... mood=... fx=...]]` director cue
    {
        const std::pair<std::string_view, std::string_view> stage_delims[] = {
            {"[[STAGE", "]]"}, {"[[stage", "]]"}, {"[[Stage", "]]"},
            {"[STAGE", "]"}, {"[stage", "]"}, {"【STAGE", "】"}
        };
        for (const auto& [op, cl] : stage_delims) {
            const auto sp = working.find(op);
            if (sp == std::string::npos) continue;
            const auto ep = working.find(cl, sp + op.size());
            if (ep == std::string::npos || ep - sp > 240) continue;
            const std::string attrs = working.substr(sp + op.size(), ep - (sp + op.size()));
            auto extract_attr = [&](std::string_view key) -> std::string {
                const std::string needle = std::string(key) + "=";
                auto p = attrs.find(needle);
                if (p == std::string::npos) return {};
                p += needle.size();
                while (p < attrs.size() && (attrs[p] == '"' || attrs[p] == '\'' || attrs[p] == ' ')) ++p;
                std::size_t q = p;
                while (q < attrs.size() && attrs[q] != ' ' && attrs[q] != '\t' && attrs[q] != '\r' &&
                       attrs[q] != '\n' && attrs[q] != '"' && attrs[q] != '\'' && attrs[q] != ';' && attrs[q] != ',') {
                    ++q;
                }
                std::string val = attrs.substr(p, q - p);
                for (char& ch : val) {
                    if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
                }
                return val;
            };
            const auto sc = extract_attr("scene");
            if (sc == "observatory" || sc == "classroom" || sc == "study" || sc == "cafe") out.stage_cue.scene = sc;
            const auto md = extract_attr("mood");
            if (md == "daily" || md == "tense" || md == "battle" || md == "warm" || md == "night") out.stage_cue.mood = md;
            const auto fx = extract_attr("fx");
            if (fx == "none" || fx == "rain" || fx == "shake" || fx == "flash" || fx == "petals") out.stage_cue.fx = fx;
            working.erase(sp, (ep + cl.size()) - sp);
            break;
        }
    }

    auto strip_kv = [](std::string_view line, std::string_view key) -> std::optional<std::string> {
        if (!line.starts_with(key)) return std::nullopt;
        std::string_view rest = line.substr(key.size());
        if (rest.starts_with("：")) rest = rest.substr(3);
        else if (rest.starts_with(":")) rest = rest.substr(1);
        else return std::nullopt;
        return trim_ws(rest);
    };

    // 2) Extract and strip optional `[[ENDING]]...[[/ENDING]]` finale card
    {
        std::size_t e_open = std::string::npos;
        std::size_t e_open_len = 0;
        const std::string_view end_opens[] = {
            "[[ENDING]]", "[[ending]]", "[ENDING]", "[ending]", "【ENDING】", "【终章结局】"
        };
        for (const auto tag : end_opens) {
            const auto p = working.find(tag);
            if (p != std::string::npos && (e_open == std::string::npos || p < e_open)) {
                e_open = p;
                e_open_len = tag.size();
            }
        }
        if (e_open != std::string::npos) {
            std::string_view tail = std::string_view(working).substr(e_open + e_open_len);
            std::size_t e_close = std::string_view::npos;
            std::size_t e_close_len = 0;
            const std::string_view end_closes[] = {
                "[[/ENDING]]", "[[/ending]]", "[/ENDING]", "[/ending]", "【/ENDING】", "【/终章结局】"
            };
            for (const auto tag : end_closes) {
                const auto p = tail.find(tag);
                if (p != std::string_view::npos && (e_close == std::string_view::npos || p < e_close)) {
                    e_close = p;
                    e_close_len = tag.size();
                }
            }
            const std::string_view eblock = (e_close == std::string_view::npos) ? tail : tail.substr(0, e_close);
            out.ending.has_ending = true;
            std::size_t epos = 0;
            while (epos < eblock.size()) {
                const auto nl = eblock.find('\n', epos);
                const auto rl = (nl == std::string_view::npos) ? eblock.substr(epos) : eblock.substr(epos, nl - epos);
                epos = (nl == std::string_view::npos) ? eblock.size() : (nl + 1);
                const auto line = trim_ws(rl);
                if (line.empty() || line == "```") continue;
                if (auto v = strip_kv(line, "结局标题")) { out.ending.title = clip_utf8_safe(*v, 72); continue; }
                if (auto v = strip_kv(line, "结局评级")) { out.ending.rank = clip_utf8_safe(*v, 48); continue; }
                if (auto v = strip_kv(line, "结局类型")) { if (out.ending.rank.empty()) out.ending.rank = clip_utf8_safe(*v, 48); continue; }
                if (auto v = strip_kv(line, "结局总评")) { out.ending.summary = clip_utf8_safe(*v, 360); continue; }
                if (auto v = strip_kv(line, "总评")) { if (out.ending.summary.empty()) out.ending.summary = clip_utf8_safe(*v, 360); continue; }
                std::string_view item = line;
                if (item.starts_with("- ") || item.starts_with("* ")) item = item.substr(2);
                else if (item.starts_with("• ")) item = item.substr(4);
                else if (item.starts_with("-") || item.starts_with("*")) item = item.substr(1);
                const auto clean_ep = trim_ws(item);
                if (clean_ep.empty()) continue;
                std::size_t sep = clean_ep.find("：");
                std::size_t sep_len = 3;
                if (sep == std::string::npos) { sep = clean_ep.find(':'); sep_len = 1; }
                if (sep != std::string::npos && sep > 0 && sep < 40 && out.ending.epilogues.size() < 8) {
                    const auto spk = trim_ws(std::string_view(clean_ep).substr(0, sep));
                    const auto txt = trim_ws(std::string_view(clean_ep).substr(sep + sep_len));
                    if (!spk.empty() && !txt.empty()) {
                        out.ending.epilogues.push_back({clip_utf8_safe(spk, 36), clip_utf8_safe(txt, 220)});
                    }
                }
            }
            const std::size_t erase_end = (e_close == std::string_view::npos)
                ? working.size()
                : (e_open + e_open_len + e_close + e_close_len);
            working.erase(e_open, erase_end - e_open);
            // Strip any stray code fences left around [[ENDING]]
            while (true) {
                auto t = trim_ws(working);
                if (t.ends_with("```")) { t.resize(t.size() - 3); working = std::move(t); continue; }
                break;
            }
        }
    }

    std::string_view src(working);
    std::size_t open_pos = std::string_view::npos;
    std::size_t open_len = 0;
    const std::string_view open_tags[] = {
        "[[FORK]]", "[[fork]]", "[[Fork]]", "[FORK]", "[fork]", "【FORK】", "【命运分岔】"
    };
    for (const auto tag : open_tags) {
        const auto p = src.find(tag);
        if (p != std::string_view::npos && (open_pos == std::string_view::npos || p < open_pos)) {
            open_pos = p;
            open_len = tag.size();
        }
    }
    if (open_pos == std::string_view::npos) {
        out.narration = trim_ws(src);
        return out;
    }
    std::string_view head = src.substr(0, open_pos);
    // Strip trailing markdown code fence if the model wrapped [[FORK]] in ```...```
    auto head_trimmed = trim_ws(head);
    while (head_trimmed.ends_with("```")) {
        head_trimmed.resize(head_trimmed.size() - 3);
        head_trimmed = trim_ws(head_trimmed);
    }
    out.narration = std::move(head_trimmed);
    std::string_view block = src.substr(open_pos + open_len);
    std::size_t close_pos = std::string_view::npos;
    std::size_t close_len = 0;
    const std::string_view close_tags[] = {
        "[[/FORK]]", "[[/fork]]", "[[/Fork]]", "[/FORK]", "[/fork]", "【/FORK】", "【/命运分岔】"
    };
    for (const auto tag : close_tags) {
        const auto p = block.find(tag);
        if (p != std::string_view::npos && (close_pos == std::string_view::npos || p < close_pos)) {
            close_pos = p;
            close_len = tag.size();
        }
    }
    if (close_pos != std::string_view::npos) {
        auto trailing = trim_ws(block.substr(close_pos + close_len));
        while (trailing.starts_with("```")) {
            trailing.erase(0, 3);
            trailing = trim_ws(trailing);
        }
        if (!trailing.empty() && out.narration.empty()) {
            out.narration = trailing;
        }
        block = block.substr(0, close_pos);
    }

    std::size_t pos = 0;
    const char choice_ids[] = {'A', 'B', 'C', 'D'};
    while (pos < block.size()) {
        const auto nl = block.find('\n', pos);
        const auto raw_line = (nl == std::string_view::npos) ? block.substr(pos) : block.substr(pos, nl - pos);
        pos = (nl == std::string_view::npos) ? block.size() : (nl + 1);
        const auto line = trim_ws(raw_line);
        if (line.empty() || line == "```") continue;

        if (auto v = strip_kv(line, "节点标题")) {
            out.node_title = clip_utf8_safe(*v, 48);
            continue;
        }
        if (auto v = strip_kv(line, "标题")) {
            if (out.node_title.empty()) out.node_title = clip_utf8_safe(*v, 48);
            continue;
        }
        if (auto v = strip_kv(line, "分岔提示")) {
            out.fork_prompt = clip_utf8_safe(*v, 140);
            continue;
        }
        if (auto v = strip_kv(line, "提示")) {
            if (out.fork_prompt.empty()) out.fork_prompt = clip_utf8_safe(*v, 140);
            continue;
        }

        std::string_view item = line;
        bool is_choice = false;
        if (item.starts_with("- ") || item.starts_with("* ")) {
            item = item.substr(2);
            is_choice = true;
        } else if (item.starts_with("• ")) {
            item = item.substr(4);
            is_choice = true;
        } else if (item.starts_with("-") || item.starts_with("*")) {
            item = item.substr(1);
            is_choice = true;
        } else if (item.size() >= 3 &&
                   ((item[0] >= '1' && item[0] <= '4') || (item[0] >= 'A' && item[0] <= 'D') ||
                    (item[0] >= 'a' && item[0] <= 'd')) &&
                   (item[1] == '.' || item[1] == ')' || item[1] == ':')) {
            item = item.substr(2);
            is_choice = true;
        } else if (item.size() >= 4 &&
                   ((item[0] >= '1' && item[0] <= '4') || (item[0] >= 'A' && item[0] <= 'D')) &&
                   (item.substr(1, 3) == "、" || item.substr(1, 3) == "：" || item.substr(1, 3) == "）")) {
            item = item.substr(4);
            is_choice = true;
        } else if (item.starts_with("选项一") || item.starts_with("选项二") || item.starts_with("选项三") ||
                   item.starts_with("选项四") || item.starts_with("选项1") || item.starts_with("选项2") ||
                   item.starts_with("选项3") || item.starts_with("选项4") || item.starts_with("选项A") ||
                   item.starts_with("选项B") || item.starts_with("选项C") || item.starts_with("选项D")) {
            is_choice = true;
        }

        if (is_choice && out.choices.size() < 4) {
            const auto clean_item = clip_utf8_safe(trim_ws(item), 300);
            if (!clean_item.empty()) {
                out.choices.push_back({std::string(1, choice_ids[out.choices.size()]), clean_item});
            }
        }
    }
    return out;
}

std::string format_time_gap_divider(std::int64_t prev_ms, std::int64_t cur_ms, int threshold_minutes) {
    if (prev_ms <= 0 || cur_ms <= prev_ms) return {};
    const std::int64_t diff_ms = cur_ms - prev_ms;
    const std::int64_t threshold_ms = static_cast<std::int64_t>(std::max(1, threshold_minutes)) * 60LL * 1000LL;

    const std::time_t prev_tt = static_cast<std::time_t>(prev_ms / 1000);
    const std::time_t cur_tt = static_cast<std::time_t>(cur_ms / 1000);
    std::tm prev_tm{}, cur_tm{};
#ifdef _WIN32
    localtime_s(&prev_tm, &prev_tt);
    localtime_s(&cur_tm, &cur_tt);
#else
    localtime_r(&prev_tt, &prev_tm);
    localtime_r(&cur_tt, &cur_tm);
#endif
    const bool crossed_day = (prev_tm.tm_year != cur_tm.tm_year || prev_tm.tm_yday != cur_tm.tm_yday);
    if (!crossed_day && diff_ms < threshold_ms) return {};

    char cur_clock[16]{};
    std::snprintf(cur_clock, sizeof(cur_clock), "%02d:%02d", cur_tm.tm_hour, cur_tm.tm_min);
    const long long mins = std::max(1LL, static_cast<long long>((diff_ms + 30000LL) / 60000LL));
    if (crossed_day) {
        const long long hours = std::max(1LL, static_cast<long long>((diff_ms + 1800000LL) / 3600000LL));
        return "[时间推移：已跨天，距上一轮约 " + std::to_string(hours) +
               " 小时，以下为新时段（" + std::string(cur_clock) + "）的对话，请优先回应当前最新话题，不要生硬续接过时旧话题]";
    }
    if (mins >= 90) {
        const long long hours = std::max(1LL, static_cast<long long>((diff_ms + 1800000LL) / 3600000LL));
        return "[时间推移：距上一轮已隔约 " + std::to_string(hours) +
               " 小时，以下为新时段（" + std::string(cur_clock) + "）的对话，请优先回应当前最新话题]";
    }
    return "[时间推移：距上一轮已隔约 " + std::to_string(mins) +
           " 分钟，以下为新时段（" + std::string(cur_clock) + "）的对话，请优先回应当前最新话题]";
}

namespace {

std::vector<std::string> extract_utf8_chars(std::string_view text) {
    std::vector<std::string> chars;
    std::size_t i = 0;
    while (i < text.size()) {
        const unsigned char c = static_cast<unsigned char>(text[i]);
        std::size_t len = 1;
        if ((c & 0xE0U) == 0xC0U) len = 2;
        else if ((c & 0xF0U) == 0xE0U) len = 3;
        else if ((c & 0xF8U) == 0xF0U) len = 4;
        if (i + len > text.size()) break;
        if (len >= 3) {
            // Keep CJK / non-ASCII semantic characters, filter common Chinese punctuation
            const std::string_view ch = text.substr(i, len);
            static const std::set<std::string_view> kPunct{
                "，", "。", "！", "？", "、", "：", "；", "“", "”", "‘", "’",
                "（", "）", "《", "》", "—", "…", "～", "·", "【", "】", "　"
            };
            if (!kPunct.contains(ch)) chars.emplace_back(ch);
        }
        i += len;
    }
    return chars;
}

std::set<std::string> extract_chinese_bigrams(std::string_view text) {
    const auto chars = extract_utf8_chars(text);
    static const std::set<std::string_view> kStop{
        "的", "了", "呢", "吧", "啊", "嘛", "呀", "哦", "嗯", "哈",
        "我", "你", "他", "她", "们", "这", "那", "是", "就", "都", "也", "还", "在", "有", "不", "没"
    };
    std::set<std::string> bigrams;
    for (std::size_t i = 0; i + 1 < chars.size(); ++i) {
        if (kStop.contains(chars[i]) && kStop.contains(chars[i + 1])) continue;
        bigrams.insert(chars[i] + chars[i + 1]);
    }
    return bigrams;
}

std::uint64_t splitmix64(std::uint64_t x) {
    x += 0x9e3779b97f4a7c15ULL;
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
    return x ^ (x >> 31);
}

} // namespace

int infer_talkativeness_baseline(std::string_view persona) {
    static constexpr std::string_view kHigh[] = {
        "火爆", "外向", "直爽", "直来直去", "话多", "活泼", "元气", "毒舌", "吐槽", "好胜", "开朗", "爱聊", "傲娇", "热情", "急性子"
    };
    static constexpr std::string_view kLow[] = {
        "内向", "寡言", "少言", "话不多", "安静", "害羞", "淡漠", "冷淡", "克制", "面无表情", "沉默", "语调平淡", "稀薄"
    };
    int hi = 0, lo = 0;
    for (const auto k : kHigh) if (persona.find(k) != std::string_view::npos) ++hi;
    for (const auto k : kLow) if (persona.find(k) != std::string_view::npos) ++lo;
    if (hi > lo) return 24 + std::min(hi, 2); // 25..26
    if (lo > hi) return 10 - std::min(lo, 2); // 8..9
    return 16;
}

int topic_resonance_score(std::string_view text, std::string_view persona) {
    if (text.empty() || persona.empty()) return 0;
    int score = 0;
    const auto text_bg = extract_chinese_bigrams(text);
    const auto persona_bg = extract_chinese_bigrams(persona);
    int direct_hits = 0;
    for (const auto& bg : text_bg) {
        if (persona_bg.contains(bg)) ++direct_hits;
    }
    score += std::min(direct_hits * 6, 15);

    // Lightweight Chinese semantic clusters so "午饭/咖喱" matches "吃饭/米饭/做菜"
    static const std::vector<std::vector<std::string_view>> kClusters = {
        {"吃", "饭", "午饭", "晚饭", "早饭", "咖喱", "做菜", "料理", "厨", "饿", "米饭", "炖", "甜点", "茶", "咖啡"},
        {"剑", "刀", "打架", "切磋", "战斗", "变强", "训练", "骑士", "魔法", "魔术", "决斗", "赢", "输"},
        {"信", "写信", "文字", "书", "文学", "读", "学习", "功课", "作业", "笔记", "成绩"},
        {"工作", "代码", "程序", "项目", "电脑", "bug", "写完", "加班", "辛苦", "休息", "断电", "宿舍"},
        {"喜欢", "心意", "约会", "开心", "难过", "生气", "道歉", "陪", "晚安", "早安", "晚上好", "中午好"}
    };
    for (const auto& cluster : kClusters) {
        bool in_text = false, in_persona = false;
        for (const auto kw : cluster) {
            if (!in_text && text.find(kw) != std::string_view::npos) in_text = true;
            if (!in_persona && persona.find(kw) != std::string_view::npos) in_persona = true;
            if (in_text && in_persona) break;
        }
        if (in_text && in_persona) score += 10;
    }
    return std::min(score, 25);
}

double chinese_bigram_overlap(std::string_view a, std::string_view b) {
    const auto sa = extract_chinese_bigrams(a);
    const auto sb = extract_chinese_bigrams(b);
    if (sa.empty() || sb.empty()) return 0.0;
    std::size_t inter = 0;
    for (const auto& bg : sa) {
        if (sb.contains(bg)) ++inter;
    }
    const std::size_t uni = sa.size() + sb.size() - inter;
    return uni > 0 ? static_cast<double>(inter) / static_cast<double>(uni) : 0.0;
}

bool matches_bot_name(std::string_view text, std::string_view full_name) {
    if (text.empty() || full_name.empty()) return false;
    if (text.find(full_name) != std::string_view::npos) return true;

    // Match pre-separator given name: e.g. "艾莉丝·格雷拉特" -> "艾莉丝", "爱丽丝／..." -> "爱丽丝"
    static constexpr std::string_view kSeps[] = {"·", "・", "／", "/", " "};
    for (const auto sep : kSeps) {
        const auto pos = full_name.find(sep);
        if (pos != std::string_view::npos) {
            const auto first = trim_ws(full_name.substr(0, pos));
            if (approx_char_count(first) >= 2 && text.find(first) != std::string_view::npos) {
                return true;
            }
        }
    }

    // Match 2-char Japanese given-name suffix for 4-char full names: e.g. "中野三玖" -> "三玖"
    const auto chars = extract_utf8_chars(full_name);
    if (chars.size() == 4) {
        const std::string given2 = chars[2] + chars[3];
        if (text.find(given2) != std::string_view::npos) return true;
    }
    return false;
}

std::vector<std::string> detect_stale_group_keywords(const std::vector<std::string>& recent_bot_texts,
                                                     std::string_view latest_user_text) {
    if (recent_bot_texts.size() < 3) return {};
    const std::size_t window = std::min<std::size_t>(recent_bot_texts.size(), 8U);
    const std::size_t start = recent_bot_texts.size() - window;

    std::map<std::string, int> doc_freq;
    for (std::size_t i = start; i < recent_bot_texts.size(); ++i) {
        const auto bgs = extract_chinese_bigrams(recent_bot_texts[i]);
        for (const auto& bg : bgs) {
            ++doc_freq[bg];
        }
    }

    // Ignore harmless greeting/filler bigrams
    static const std::set<std::string_view> kAllow{
        "晚上", "上好", "中午", "午好", "早上", "早安", "晚安", "午安", "辛苦", "大家",
        "什么", "怎么", "不是", "没有", "可以", "还是", "觉得", "现在", "知道", "记得",
        "说话", "东西", "时候", "不过", "虽然", "如果", "就是", "这样", "那样", "一点"
    };

    std::vector<std::pair<int, std::string>> hits;
    for (const auto& [bg, cnt] : doc_freq) {
        if (cnt < 3) continue;
        if (kAllow.contains(bg)) continue;
        if (latest_user_text.find(bg) != std::string_view::npos) continue;
        hits.push_back({cnt, bg});
    }
    std::sort(hits.begin(), hits.end(), [](const auto& a, const auto& b) {
        return a.first > b.first;
    });

    std::vector<std::string> out;
    for (const auto& [cnt, bg] : hits) {
        out.push_back(bg);
        if (out.size() >= 3) break;
    }
    return out;
}

std::string roll_group_length_hint(int baseline,
                                   bool is_question,
                                   bool prev_was_long,
                                   bool two_prev_long,
                                   std::uint64_t seed) {
    if (two_prev_long && !is_question) {
        return "前面连续两句都偏长，接话必须简短，别再铺垫。";
    }
    const int roll = static_cast<int>(splitmix64(seed) % 100ULL);
    int short_word_p = (baseline >= 22) ? 18 : (baseline <= 11 ? 26 : 15);
    int one_line_p = 50;
    if (is_question) {
        short_word_p = 0; // Never answer a question with a single word
        one_line_p = 55;
    } else if (prev_was_long) {
        short_word_p += 15;
        one_line_p += 15;
    }
    if (roll < short_word_p) {
        return "简单接一句就好。";
    }
    if (roll < short_word_p + one_line_p) {
        return "通常一句就够，问了具体问题先答清楚。";
    }
    return "一两句就好，带出自己的观察。";
}

std::optional<GroupDesireDecision> pick_next_group_speaker(
    const std::vector<GroupDesireMember>& members,
    std::string_view trigger_text,
    bool is_broadcast,
    const std::set<std::string>& already_spoke_this_turn,
    std::uint64_t seed,
    const GroupDesireConfig& cfg) {
    struct Scored {
        std::string id;
        std::string name;
        int score = 0;
        int baseline = 16;
        bool forced = false;
    };
    std::vector<Scored> cands;
    cands.reserve(members.size());
    std::optional<Scored> fallback;

    std::string log_parts;
    for (std::size_t i = 0; i < members.size(); ++i) {
        const auto& m = members[i];
        if (m.id.empty() || already_spoke_this_turn.contains(m.id)) continue;

        const int base = infer_talkativeness_baseline(m.persona);
        const int silence_bonus = std::min(std::max(0, m.turns_since_last_spoke) * cfg.silence_step, cfg.silence_cap);
        const int topic_bonus = topic_resonance_score(trigger_text, m.persona);
        const int mention_bonus = (m.mentioned_by_user ? cfg.user_mention_bonus : 0) +
                                  (m.mentioned_by_peer ? cfg.peer_mention_bonus : 0) +
                                  (m.active_dyad_partner ? 50 : 0);
        const int bcast = is_broadcast ? cfg.broadcast_bonus : 0;
        const int just_spoke = (!m.active_dyad_partner && m.turns_since_last_spoke == 0) ? cfg.just_spoke_penalty : 0;
        const int consec = (!m.active_dyad_partner && m.consecutive_turns >= 2) ? cfg.consecutive_penalty * (m.consecutive_turns - 1) : 0;
        const int jitter = (cfg.random_jitter_max > 0)
            ? static_cast<int>(splitmix64(seed ^ (static_cast<std::uint64_t>(i + 1) * 0x9e3779b9ULL)) %
                               static_cast<std::uint64_t>(cfg.random_jitter_max + 1))
            : 0;

        const int total = base + silence_bonus + topic_bonus + mention_bonus + bcast - just_spoke - consec + jitter;
        if (!log_parts.empty()) log_parts += ", ";
        log_parts += m.name + "=" + std::to_string(total);
        const bool must_answer = m.mentioned_by_user || m.active_dyad_partner;
        if (must_answer || m.mentioned_by_peer || total >= cfg.speak_threshold) {
            cands.push_back({m.id, m.name, total, base, must_answer});
        } else if (cfg.fallback_to_best && (!fallback || fallback->score < total)) {
            fallback=Scored{m.id,m.name,total,base,false};
        }
    }
    // Recent speakers may all be on cooldown. For a fresh user question
    // the score should decide *who* gets the first chance to answer.
    if (cands.empty() && fallback) cands.push_back(std::move(*fallback));
    if (cands.empty()) return std::nullopt;

    std::sort(cands.begin(), cands.end(), [](const Scored& a, const Scored& b) {
        if (a.forced != b.forced) return a.forced > b.forced;
        return a.score > b.score;
    });

    // If someone was explicitly called by user, always pick them first.
    if (cands[0].forced || cands.size() == 1) {
        return GroupDesireDecision{cands[0].id, cands[0].score, cands[0].baseline,
                                   "picked=" + cands[0].name + " (" + log_parts + ")"};
    }

    // Top-2 weighted random sampling so it never feels like a rigid fixed queue.
    const int w0 = std::max(1, cands[0].score);
    const int w1 = std::max(1, cands[1].score);
    const int pick_roll = static_cast<int>(splitmix64(seed ^ 0x517cc1b727220a95ULL) % static_cast<std::uint64_t>(w0 + w1));
    const auto& chosen = (pick_roll < w0) ? cands[0] : cands[1];
    return GroupDesireDecision{chosen.id, chosen.score, chosen.baseline,
                               "picked=" + chosen.name + " (" + log_parts + ")"};
}

namespace {
// Local estimate, independent of any particular provider. UTF-8 byte
// length alone triple-charges common Chinese characters. Count a typical
// CJK character as one, allow extra for supplementary characters, and
// use a conservative 3 bytes per token for runs of ASCII prose.
std::size_t chat_text_tokens(std::string_view text) {
    std::size_t count=0,ascii=0;
    for(const unsigned char c:text) {
        if(c<0x80) { ++ascii; continue; }
        if((c&0xc0)==0x80)continue;
        count+=(ascii+2)/3+(c>=0xf0 ? 3 : 1);
        ascii=0;
    }
    return count+(ascii+2)/3;
}
std::size_t chat_message_tokens(const ModelMessage& m) {
    std::size_t n=12+chat_text_tokens(m.role)+chat_text_tokens(m.tool_call_id)+
        chat_text_tokens(m.content)+chat_text_tokens(m.reasoning_content);
    if(m.native_replay.is_object())n+=chat_text_tokens(m.native_replay.dump());
    for(const auto& t:m.tool_calls)
        n+=16+chat_text_tokens(t.name)+chat_text_tokens(t.id)+chat_text_tokens(t.arguments);
    for(const auto& image:m.images)n+=model_image_context_cost(image);
    return n;
}
} // namespace

std::optional<ChatRequestWindow> chat_request_window(
    const std::vector<ModelMessage>& source,const std::vector<ModelTool>& tools,
    std::size_t capacity,std::size_t output_limit) {
    ChatRequestWindow w;
    w.output_tokens=std::min(output_limit,capacity/2);
    if(!w.output_tokens)return {};
    std::size_t used=512;
    for(const auto& t:tools)
        used+=24+chat_text_tokens(t.name)+chat_text_tokens(t.description)+chat_text_tokens(t.parameters.dump());
    while(w.prefix<source.size() && source[w.prefix].role=="system")++w.prefix;
    w.first=w.prefix;
    std::size_t current=w.prefix;
    bool marked=false;
    std::vector<std::size_t> boundaries;
    std::vector<std::size_t> costs;
    costs.reserve(source.size());
    for(std::size_t i=0;i<source.size();++i) {
        const auto& m=source[i];
        costs.push_back(chat_message_tokens(m));
        used+=costs.back();
        if(m.role!="user")continue;
        // Some adapters append user-role images after a tool result.
        // Never treat them as the start of a new human turn.
        if(marked || (i>w.prefix && source[i-1].role=="tool" && !m.images.empty()))continue;
        current=i;
        marked=m.chat_history_bytes.has_value();
        auto begin=i;
        while(begin>w.prefix && source[begin-1].role=="system")--begin;
        if(begin>w.prefix)boundaries.push_back(begin);
    }
    const auto allowance=capacity-w.output_tokens;
    // Drop older whole exchanges. A per-turn system cue belongs to the
    // following user request, even when the previous exchange is dropped.
    for(const auto begin:boundaries) {
        if(used<=allowance)break;
        while(w.first<begin)used-=costs[w.first++];
    }
    // In a group, peers and earlier user turns can share a single provider
    // row with the current user. Only a boundary set by the builder is safe.
    if(used>allowance && marked && source[current].images.empty()) {
        const auto& m=source[current];
        const auto cut=*m.chat_history_bytes;
        if(cut && cut<m.content.size()) {
            used-=chat_text_tokens(m.content);
            used+=chat_text_tokens(std::string_view(m.content).substr(cut));
            w.skip_bytes=cut;
        }
    }
    // If only the current request remains, trade a portion of the output
    // reserve for required input. Never silently cut the actual user text.
    const auto floor=std::min(w.output_tokens,std::min<std::size_t>(1024,capacity/8));
    if(used>capacity-floor)return {};
    w.input_tokens=used;
    w.output_tokens=std::min(w.output_tokens,capacity-used);
    return w;
}

std::vector<ModelMessage> build_group_pov_messages(const std::string& self_bot_id,
                                                   const std::string& system_prompt,
                                                   const std::vector<GroupChatTurnItem>& history,
                                                   bool mark_current_turn,
                                                   std::string_view turn_reminder) {
    std::vector<ModelMessage> messages;
    messages.push_back({"system", system_prompt, {}, {}});

    std::string pending_others;
    std::optional<std::size_t> history_bytes;
    auto flush_others = [&]() {
        if (!pending_others.empty()) {
            messages.push_back({"user", std::move(pending_others), {}, {}});
            messages.back().chat_history_bytes=history_bytes;
            history_bytes.reset();
            pending_others.clear();
        }
    };

    // Consecutive human and peer lines share one provider "user" message.
    // Mark the boundary inside that message, without changing its role or
    // copying somebody's words into the higher-priority system prompt.
    const GroupChatTurnItem* latest_user = nullptr;
    if (mark_current_turn) {
        const auto it = std::find_if(history.rbegin(), history.rend(), [](const auto& item) {
            return item.actor == "user" && !trim_ws(item.text).empty();
        });
        if (it != history.rend()) latest_user = &*it;
    }
    // A comparison refers to the immediately preceding round, not to an
    // arbitrary last turn by this bot. Mark whose view it was in the same
    // low-priority transcript; never promote generated text to system rules.
    std::string stance;
    if(latest_user && latest_user->text.size()<=4096) {
        const auto direct=chat_direct_text(latest_user->text);
        if(contains_chat_phrase(direct,{"改变主意","改主意","改变想法","改变看法","改选","改票","谁说服","被谁说服",
              "还坚持","刚才的选择","你刚才选","你上次选","上一轮选","上轮你","你投给了谁","你自己刚才","你刚才说的","你之前投","你上一轮","你原来选","谁的想法","谁的意见"})) {
            const auto signals=chat_turn_signals(direct);
            if(!signals.exact_text && !signals.writing && !signals.topic_change && !signals.drop_topic) {
                auto it=history.rbegin();
                while(it!=history.rend() && &*it!=latest_user)++it;
                if(it!=history.rend())++it;
                const GroupChatTurnItem* my_line=nullptr;
                for(;it!=history.rend();++it) {
                    if(it->created_at_ms>0 && latest_user->created_at_ms>it->created_at_ms &&
                       latest_user->created_at_ms-it->created_at_ms>30LL*60000)break;
                    if(it->actor=="user"){
                        if(!my_line)stance="【上轮你未发言。无需虚构自己先前做过选择。】\n";
                        else if(my_line->text.size()<=480 && my_line->text.find_first_of("\r\n[]")==std::string::npos &&
                                !contains_chat_phrase(my_line->text,{"【","】","「","」","<|"}))
                            stance="【上轮你本人的原话，仅供对照】「"+trim_ws(my_line->text)+"」\n";
                        else stance="【上轮你的原话在上一条助手消息里，群友的发言另有署名。】\n";
                        break;
                    }
                    if(!my_line && it->actor=="bot" && it->bot_id==self_bot_id && !trim_ws(it->text).empty())
                        my_line=&*it;
                }
            }
        }
    }
    std::int64_t prev_ts = 0;
    for (const auto& item : history) {
        const std::string clean = trim_ws(item.text);
        if (clean.empty()) continue;

        // A provider that accepts a per-turn system cue must see it next
        // to the current request, even when this speaker skipped a turn.
        // Never locate the boundary by searching untrusted message text.
        if (&item == latest_user && !turn_reminder.empty()) {
            flush_others();
            messages.push_back({"system",std::string(turn_reminder),{},{}});
        }
        if (prev_ts > 0 && item.created_at_ms > 0) {
            const auto divider = format_time_gap_divider(prev_ts, item.created_at_ms, 30);
            if (!divider.empty()) {
                if (!pending_others.empty()) pending_others += "\n";
                pending_others += divider;
            }
        }
        if (item.created_at_ms > 0) prev_ts = item.created_at_ms;

        if (item.actor == "bot" && item.bot_id == self_bot_id) {
            flush_others();
            messages.push_back({"assistant", clean, {}, {}});
        } else {
            std::string prefix = "[用户]: ";
            if (item.actor == "system") {
                prefix = "[系统参考资料]: ";
            } else if (item.actor == "bot") {
                prefix = "[群友 " + (item.speaker_name.empty() ? item.bot_id : item.speaker_name) + "]: ";
            }
            if (!pending_others.empty()) pending_others += "\n";
            if (&item == latest_user) {
                history_bytes=pending_others.size();
                pending_others += stance+"【本轮开始】\n";
            }
            pending_others += prefix + clean;
        }
    }
    flush_others();
    if (messages.size() == 1) {
        messages.push_back({"user", "[用户]: （进入群聊）", {}, {}});
    } else if (messages.back().role == "assistant") {
        // Ensure final message before generation is `user` for strict chat-completion providers.
        messages.push_back({"user", "（请结合群聊最新进展决定是否补充一句，无需补充则输出 [[silent]]）", {}, {}});
    }
    return messages;
}

std::string strip_speaker_prefix(std::string_view text, std::string_view bot_name) {
    std::string s = trim_ws(text);
    if (s.empty() || bot_name.empty()) return s;

    const std::string p1 = std::string(bot_name) + ":";
    const std::string p2 = std::string(bot_name) + "：";
    const std::string p3 = "[" + std::string(bot_name) + "]:";
    const std::string p4 = "[" + std::string(bot_name) + "]：";
    const std::string p5 = "[群友 " + std::string(bot_name) + "]:";
    const std::string p6 = "[群友 " + std::string(bot_name) + "]：";

    for (const auto& pref : {p5, p6, p3, p4, p1, p2}) {
        if (s.starts_with(pref)) {
            return trim_ws(std::string_view(s).substr(pref.size()));
        }
    }
    return s;
}

std::vector<ModelMessage> build_group_director_messages(const std::vector<GroupMemberBrief>& roster,
                                                        std::string_view latest_user_text,
                                                        std::string_view recent_transcript) {
    std::string sys =
        "你是群聊节奏导播。根据用户刚发的话与最近群聊语境，从群成员中挑出本轮最自然应该开口的 1 到 2 人（其余人潜水，避免全员轮流啰嗦表态）。\n"
        "挑选原则：\n"
        "1. 话题明显对口某人专长/兴趣，或某人刚和用户聊在兴头上，优先选他。\n"
        "2. 若话题适合两人一唱一和或互怼吐槽，选性格反差或最对口的 2 人（按先后开口顺序排列）；普通随口一问选 1 人即可。\n"
        "3. 只输出 JSON 数组格式的成员 ID，例如 `[\"bot-a\",\"bot-b\"]`，严禁输出任何解释文字。\n"
        "群成员列表：\n";
    for (const auto& m : roster) {
        sys += "- ID: `" + m.id + "` | 名字: " + m.name;
        if (m.spoke_recently) sys += " (刚才刚发过言)";
        if (!m.persona_excerpt.empty()) sys += " | 人设摘要: " + clip_utf8_safe(trim_ws(m.persona_excerpt), 140);
        sys += "\n";
    }

    std::string usr;
    if (!recent_transcript.empty()) {
        usr += "最近几句群聊：\n" + clip_utf8_safe(recent_transcript, 900) + "\n\n";
    }
    usr += "用户最新发言：\n" + clip_utf8_safe(latest_user_text, 600);
    return {
        {"system", std::move(sys), {}, {}},
        {"user", std::move(usr), {}, {}}
    };
}

std::vector<std::string> parse_group_director_picks(std::string_view raw_output,
                                                    const std::vector<GroupMemberBrief>& roster,
                                                    std::string_view latest_user_text,
                                                    std::size_t max_pick) {
    if (roster.empty() || max_pick == 0) return {};
    std::set<std::string> valid_ids;
    for (const auto& m : roster) valid_ids.insert(m.id);

    std::vector<std::string> picked;
    auto try_add = [&](const std::string& id) {
        if (valid_ids.contains(id) && std::find(picked.begin(), picked.end(), id) == picked.end()) {
            picked.push_back(id);
        }
    };

    // Try JSON array parse first (even if wrapped in markdown code fences).
    const auto lb = raw_output.find('[');
    const auto rb = raw_output.rfind(']');
    if (lb != std::string_view::npos && rb != std::string_view::npos && rb > lb) {
        try {
            const auto parsed = Json::parse(std::string(raw_output.substr(lb, rb - lb + 1)));
            if (parsed.is_array()) {
                for (const auto& item : parsed.as_array()) {
                    if (item.is_string()) try_add(item.as_string());
                    if (picked.size() >= max_pick) break;
                }
            }
        } catch (...) {}
    }

    // Substring scan fallback if model wrote bare IDs or names.
    if (picked.empty()) {
        for (const auto& m : roster) {
            if ((!m.id.empty() && raw_output.find(m.id) != std::string_view::npos) ||
                (!m.name.empty() && raw_output.find(m.name) != std::string_view::npos)) {
                try_add(m.id);
                if (picked.size() >= max_pick) break;
            }
        }
    }

    // Deterministic rotation fallback (never fails even if director call failed).
    if (picked.empty()) {
        // Prefer someone mentioned by name without `@`, or rotate based on hash of user text.
        for (const auto& m : roster) {
            if (!m.name.empty() && latest_user_text.find(m.name) != std::string_view::npos) {
                try_add(m.id);
                if (picked.size() >= max_pick) break;
            }
        }
    }
    if (picked.empty()) {
        std::size_t h = 1469598103934665603ULL;
        for (unsigned char c : latest_user_text) h = (h ^ c) * 1099511628211ULL;
        const std::size_t first = h % roster.size();
        try_add(roster[first].id);
        if (roster.size() >= 2 && max_pick >= 2 && (approx_char_count(latest_user_text) >= 10 || (h & 1ULL))) {
            try_add(roster[(first + 1) % roster.size()].id);
        }
    }
    return picked;
}

} // namespace dimension
