#ifdef NDEBUG
#undef NDEBUG // Keep behavioral checks active in the Windows Release test binary.
#endif
#include "dimension/chat_realism.hpp"
#include "dimension/default_roster.hpp"

#include <cassert>
#include <iostream>
#include <string>
#include <vector>

using namespace dimension;

int main() {
    int checks = 0;

    // 1. Time anchor non-empty
    const auto anchor = current_local_time_anchor();
    assert(!anchor.empty() && anchor.find("周") != std::string::npos);
    ++checks;

    // 3. Private chat prompt omits /work manual on casual chat and includes speech fingerprint + sticker palette
    std::vector<ImageAsset> stickers{
        {"stk-001", "无语凝噎", "r1", {"image/gif", 120, 120, 8, true}, 2048},
        {"stk-002", "疯狂点头", "r1", {"image/png", 120, 120, 1, false}, 1024},
    };
    const auto stk_prompt = build_sticker_palette_prompt(stickers);
    assert(stk_prompt.find("[sticker:stk-001](无语凝噎)") != std::string::npos);

    const std::string persona = "【SELF.md】\n毒舌插画师\n【SPEECH.md】\n短句为主，爱用省略号，从不用感叹号";
    const auto casual_prompt = build_private_chat_prompt("林雾", persona, "困死了", anchor, stk_prompt);
    assert(casual_prompt.find("个人语言指纹") != std::string::npos);
    assert(casual_prompt.find("/work stop") == std::string::npos);
    assert(casual_prompt.find("[sticker:stk-001]") != std::string::npos);
    assert(casual_prompt.find("普通随口闲聊") != std::string::npos);
    assert(casual_prompt.find("表白、冲突、和解、关系确认") != std::string::npos);
    assert(casual_prompt.find("最新对话为准") != std::string::npos);
    assert(casual_prompt.find("你也只用一两句") == std::string::npos);
    assert(casual_prompt.find("[mood:") != std::string::npos);
    assert(casual_prompt.find("逐句微表情") != std::string::npos);
    assert(casual_prompt.find("playful") != std::string::npos);
    assert(casual_prompt.find("shy") != std::string::npos);

    const auto work_prompt = build_private_chat_prompt("林雾", persona, "停止当前工作", anchor, stk_prompt);
    assert(work_prompt.find("/work stop") == std::string::npos);
    ++checks;

    // A chat closing is contextual. Quoted dialogue and clarification questions
    // are not commands to leave the whole group silent.
    for (const auto* text : {"我先去开会，不用回复。", "@小野 不用回我啦", "大家都不用回", "先别说话"}) {
        assert(chat_turn_signals(text).no_reply);
    }
    for (const auto* text : {"老板说了不用回复", "“不用回复”是什么意思？", "他说：“不用回复。”",
                              "不用回复原文，只说答案。", "不用回复吗？", "我没说不用回复", "晚安是什么歌？"}) {
        const auto signals = chat_turn_signals(text);
        assert(!signals.no_reply && !signals.single_reply());
    }
    assert(chat_turn_signals("我先睡了，明天见。").single_reply());
    assert(chat_turn_signals("各位晚安～").closing);
    assert(!chat_turn_signals("我对他说，不用回复").no_reply);
    assert(!chat_turn_signals("同事跟我讲，别回复。").no_reply);
    assert(!chat_turn_signals("群里有人说，晚安").closing);
    assert(!chat_turn_signals("不用回复“谢谢”").no_reply);
    assert(!chat_turn_signals("你能来吗？不用回复").no_reply);
    assert(!chat_turn_signals("他跟我说“别给我建议”该怎么办？").listen_only);
    assert(!chat_turn_signals("我说的是「别再提了」的语气").drop_topic);
    assert(!chat_turn_signals("每人三十块，还算便宜吧？").invite_each);
    assert(!chat_turn_signals("别轮流说，晚安。").invite_each);
    assert(chat_turn_signals("你们每个人选一个").invite_each);
    assert(chat_turn_signals("我想换个话题，刚刚差点坐过站").almost);
    assert(chat_turn_signals("我们先不提了。").single_reply());
    assert(chat_direct_text("“@甲” @乙").find("@甲") == std::string::npos);
    assert(chat_direct_text("“@甲” @乙").find("@乙") != std::string::npos);
    assert(build_private_chat_prompt("小野", "测试人设", "你说的“只回复”是指什么", anchor, "").find("测试人设") != std::string::npos);
    assert(build_private_chat_prompt("小野", "测试人设", "别只回复一个字", anchor, "").find("测试人设") != std::string::npos);
    assert(chat_turn_signals("各位每人说一句晚安").invite_each);
    assert(chat_turn_signals("先别给建议，我只想吐槽").single_reply());
    assert(chat_turn_signals("＠小野 不用回复啦").no_reply);
    assert(chat_turn_signals("@甲 @乙 不用回。").no_reply);
    assert(chat_turn_signals("你给这只猫取个名吧，只许三个字").strict_reply);
    assert(!chat_turn_signals("我不想只答三个字").strict_reply);
    assert(!chat_turn_signals("他说“只回复两个字”，为什么？").strict_reply);
    assert(chat_turn_signals("我先睡了哦").closing);
    assert(!chat_turn_signals("还差一点就及格了").almost);
    assert(chat_turn_signals("先别追问").no_questions);
    assert(chat_turn_signals("换个话题，聊点别的").topic_change);
    ++checks;
    assert(group_reply_key(" [mood:happy]  [[SILENT]]。 ").empty());
    assert(group_reply_key(" [mood:happy] ").empty());
    assert(group_reply_key("  I   see. ") == "i see");
    assert(group_reply_key("我们带杯子。") == group_reply_key("我们带杯子！"));
    assert(group_reply_key("带一个") != group_reply_key("带两个"));
    assert(group_reply_key("a || b") == "a || b");
    assert(group_reply_key("[gentle] 哈哈！") == "哈哈");
    assert(group_reply_key("[happy] [[silent]]").empty());
    assert(group_reply_key("[sticker:42]") == "[sticker:42]");
    assert(group_reply_key("[happy](site)") == "[happy](site)");
    assert(group_reply_key("arr[content]") == "arr[content]");
    assert(chat_turn_signals("岔个题，明天会下雨吗？").topic_change);
    assert(build_private_chat_prompt("小野", "健谈", "有点难", anchor, "", false, true).find("上条已经问过") != std::string::npos);
    assert(is_empty_group_reaction(group_reply_key("[mood:gentle] 我也同意！")));
    assert(!is_empty_group_reaction(group_reply_key("我同意，但先看天气")));
    assert(group_reply_leaves_pause("那你后来怎么选的？"));
    assert(!group_reply_leaves_pause("你们想去哪儿？"));
    assert(!group_reply_leaves_pause("我听到他问“你怎么选的？”"));
    assert(!group_reply_leaves_pause("有道理，你说得对。"));
    assert(group_reply_leaves_pause("几点集合？"));
    assert(group_reply_leaves_pause("是今天刚拍的照片吗？"));
    assert(group_reply_leaves_pause("我想看日落。你呢"));
    assert(!group_reply_leaves_pause("我在听你说呢。"));
    assert(!group_reply_leaves_pause("那我们几点集合？"));
    assert(group_reply_leaves_pause("几点集合？", "明天走啊。"));
    assert(!group_reply_leaves_pause("各位几点有空？", "明天走啊。"));
    assert(!group_reply_leaves_pause("有人问“几点集合？”", "明天走啊。"));
    assert(!group_reply_leaves_pause("出发！", "马上出发！", true));
    const auto prior = "山顶看日落确实漂亮，回来的小路得记得带灯。";
    assert(group_reply_leaves_pause("上山看日落确实漂亮，回来的路要记得带好灯。", prior, true));
    assert(!group_reply_leaves_pause("我们开两辆车，后备箱还能再塞一张折叠桌。", prior, false));
    ++checks;
    const auto end_prompt = build_group_chat_prompt("小野", "乐观", "", anchor, "", false, false, "", "展开说",
        true, {"咖喱"}, true, true, "semi", "", {}, "", "", false, {}, chat_turn_signals("大家晚安"));
    assert(end_prompt.find("道别") != end_prompt.npos && end_prompt.find("把球抛给用户") == end_prompt.npos);
    assert(end_prompt.find("展开说") == end_prompt.npos && end_prompt.find("咖喱") == end_prompt.npos);
    assert(end_prompt.find("新点子") == end_prompt.npos);
    assert(build_private_chat_prompt("小野", "健谈", "不用追问", anchor, "").find("不想被追问") != std::string::npos);
    assert(build_private_chat_prompt("小野", "健谈", "只回复数字", anchor, "").find("[mood:") == std::string::npos);
    ++checks;

    // 4. Group POV role separation prevents persona bleed and maintains strict user/assistant alternation
    std::vector<GroupChatTurnItem> history{
        {"user", "", "用户", "周末去哪玩？"},
        {"bot", "bot-a", "阿泽", "去爬山呗，呼吸新鲜空气"},
        {"bot", "bot-b", "林雾", "爬山？你想累死谁……"},
        {"bot", "bot-c", "老周", "要不露营烤肉？"},
        {"user", "", "用户", "露营好像不错"}
    };
    const auto b_pov = build_group_pov_messages("bot-b", "SYS", history);
    // Expected: system -> user(用户 + 阿泽) -> assistant(林雾 own message without prefix) -> user(老周 + 用户)
    assert(b_pov.size() == 4);
    assert(b_pov[0].role == "system");
    assert(b_pov[1].role == "user" && b_pov[1].content.find("[群友 阿泽]: 去爬山呗") != std::string::npos);
    assert(b_pov[2].role == "assistant" && b_pov[2].content == "爬山？你想累死谁……");
    assert(b_pov[3].role == "user" && b_pov[3].content.find("[群友 老周]: 要不露营烤肉？") != std::string::npos);
    assert(b_pov[3].content.find("【本轮开始】") == std::string::npos);
    history.push_back({"bot", "bot-a", "阿泽", "我带帐篷"});
    const auto marked = build_group_pov_messages("bot-b", "SYS", history, true);
    assert(marked.size() == 4 && marked.front().content == "SYS");
    assert(marked[1].content == b_pov[1].content && marked[2].content == b_pov[2].content);
    assert(marked[3].content == "[群友 老周]: 要不露营烤肉？\n【本轮开始】\n[用户]: 露营好像不错\n[群友 阿泽]: 我带帐篷");
    assert(history[4].text == "露营好像不错");
    const std::vector<GroupChatTurnItem> position{
        {"user","","","大家各选一样。",101},{"bot","me","发言者","石榴",102},{"bot","other","另一人","樱桃",103},
        {"user","","","刚才的选择里谁让你改主意了？",104},{"bot","other","另一人","我选石榴了。",105}};
    const auto vote=build_group_pov_messages("me","SYS",position,true,"stance");
    assert(vote.back().role=="user" && vote.back().content.find("【上轮你本人的原话，仅供对照】「石榴」")!=std::string::npos);
    for(const auto& msg:vote) if(msg.role=="system")assert(msg.content.find("石榴")==std::string::npos);
    const auto answered=build_group_pov_messages("other","SYS",position,true);
    assert(answered.size()>=3 && answered.back().content.find("[[silent]]")!=std::string::npos);
    assert(answered[answered.size()-2].role=="assistant" && answered[answered.size()-2].content=="我选石榴了。");
    const auto& prompt=answered[answered.size()-3];
    assert(prompt.role=="user" && prompt.content.find("对照】「樱桃」")!=std::string::npos &&
           prompt.content.find("【本轮开始】")!=std::string::npos);
    assert(build_group_pov_messages("absent","SYS",position,true).back().content.find("上轮你未发言")!=std::string::npos);
    auto revised=position;revised[1].text="[chat-image:foo]";revised[3].text="你之前投给谁？";
    const auto guarded=build_group_pov_messages("me","SYS",revised,true,"stance");
    assert(guarded.back().content.find("chat-image")==std::string::npos);
    revised[3].created_at_ms=3'000'000;
    assert(build_group_pov_messages("me","SYS",revised,true).back().content.find("上轮")==std::string::npos);
    const auto no_user = build_group_pov_messages("bot-c", "SYS", {history.back()}, true);
    assert(no_user.back().content == "[群友 阿泽]: 我带帐篷");
    ++checks;

    assert(strip_speaker_prefix("[群友 林雾]：第一句。下一句！\n代码：a || b", "林雾") ==
           "第一句。下一句！\n代码：a || b");
    ++checks;

    // 7. Group director JSON parsing & fallback
    std::vector<GroupMemberBrief> roster{
        {"bot-a", "阿泽", "户外运动狂魔", false},
        {"bot-b", "林雾", "毒舌插画师、宅女", true},
        {"bot-c", "老周", "美食老饕", false},
        {"bot-d", "小夏", "数码极客", false}
    };
    const auto picks = parse_group_director_picks("```json\n[\"bot-c\", \"bot-b\", \"bot-a\"]\n```", roster, "吃啥好", 2);
    assert(picks.size() == 2 && picks[0] == "bot-c" && picks[1] == "bot-b");

    const auto fallback = parse_group_director_picks("invalid output", roster, "问下小夏显卡怎么选", 2);
    assert(!fallback.empty() && fallback[0] == "bot-d");
    ++checks;

    // 8. Automatic talkativeness baseline inference from persona text
    assert(infer_talkativeness_baseline("性格火爆、直来直去、好胜心极强") > infer_talkativeness_baseline("语调平淡，寡言克制，面无表情"));
    ++checks;

    // 9. Chinese 2-gram topic resonance & anti-repeat overlap
    assert(topic_resonance_score("晚上想吃热腾腾的咖喱", "爱吃米饭配炖菜，对午饭极其认真") > 0);
    // The two sets have 10 and 11 entries, sharing only 咖喱 and 喱饭.
    assert(chinese_bigram_overlap("晚上想吃热腾腾的咖喱饭", "中午那锅咖喱饭到底做没做") == 2.0 / 19.0);
    assert(chinese_bigram_overlap("今天天气真不错", "写完代码早点休息吧") == 0.0);
    ++checks;

    // 10. Time-gap divider triggers on >= 2h or cross-day, stays empty for close turns
    const std::int64_t t0 = 1794980000000LL;
    assert(format_time_gap_divider(t0, t0 + 30LL * 60LL * 1000LL).empty());
    assert(!format_time_gap_divider(t0, t0 + 5LL * 3600LL * 1000LL).empty());
    std::vector<GroupChatTurnItem> timed_hist{
        {"user", "", "用户", "中午吃咖喱吧", t0},
        {"user", "", "用户", "晚上好", t0 + 18LL * 3600LL * 1000LL}
    };
    const auto timed_pov = build_group_pov_messages("bot-b", "sys", timed_hist);
    assert(timed_pov.size() == 2 && timed_pov[1].content.find("时间推移") != std::string::npos);
    ++checks;

    // 11. Group desire engine: mention priority, cooldown penalty, and length dice cascade
    std::vector<GroupDesireMember> desire_members{
        {"bot-eris", "艾莉丝", "性格火爆直来直去，热爱练剑", 0, 2, false, false},
        {"bot-saber", "阿尔托莉雅", "骑士王，对米饭与料理很认真", 4, 0, false, false},
        {"bot-miku", "三玖", "性格内向害羞，话不多", 4, 0, true, false}
    };
    GroupDesireConfig quiet;
    quiet.speak_threshold=22;
    const std::vector<GroupDesireMember> cooled{
        {"slow","甲","安静，话不多",0,2},{"second","乙","沉默内向，寡言少语",0,3}};
    assert(!pick_next_group_speaker(cooled,"今晚吃啥",false,{},77,quiet));
    quiet.fallback_to_best=true;
    for (std::uint64_t seed=0;seed<512;++seed) {
        const auto opener=pick_next_group_speaker(cooled,"今晚吃啥",false,{},seed,quiet);
        assert(opener && opener->bot_id=="slow");
        const auto rest=pick_next_group_speaker(cooled,"大家都说说",true,{"slow"},seed,quiet);
        assert(rest && rest->bot_id=="second");
    }
    assert(!pick_next_group_speaker(cooled,"今晚吃啥",false,{"slow","second"},2,quiet));
    assert(!pick_next_group_speaker({},"今晚吃啥",false,{},2,quiet));
    ++checks;

    const auto p_mention = pick_next_group_speaker(desire_members, "三玖你怎么看", false, {}, 42ULL);
    assert(p_mention && p_mention->bot_id == "bot-miku");
    desire_members[2].mentioned_by_user = false;
    int saber_wins = 0, eris_wins = 0;
    for (std::uint64_t sd = 1; sd <= 40; ++sd) {
        const auto p_food = pick_next_group_speaker(desire_members, "今晚吃什么料理好", false, {}, sd);
        assert(p_food.has_value());
        if (p_food->bot_id == "bot-saber") ++saber_wins;
        if (p_food->bot_id == "bot-eris") ++eris_wins;
    }
    assert(eris_wins == 0 && saber_wins >= 20);
    const auto len_cascade = roll_group_length_hint(26, false, true, true, 123ULL);
    assert(len_cascade.find("必须简短") != std::string::npos);
    ++checks;

    // 12. Short/given name matching & stale keyword loop detection
    assert(matches_bot_name("艾莉丝你记得我吗", "艾莉丝·格雷拉特"));
    assert(matches_bot_name("三玖今晚吃啥", "中野三玖"));
    assert(!matches_bot_name("大家晚上好", "艾莉丝·格雷拉特"));
    const std::vector<std::string> curry_loop{
        "中午那锅咖喱到底做没做？",
        "我只是说了句咖喱不错而已。",
        "晚上的话还是想吃热腾腾的咖喱啊。",
        "别再嘴上咖喱咖喱了。"
    };
    const auto stale = detect_stale_group_keywords(curry_loop, "艾莉丝你记得我吗");
    assert(!stale.empty() && stale[0] == "咖喱");
    const auto not_stale = detect_stale_group_keywords(curry_loop, "今晚咖喱做好了吗");
    assert(std::find(not_stale.begin(), not_stale.end(), "咖喱") == not_stale.end());
    ++checks;

    // 13. Active 1-on-1 dyad continuity exempts cooldown so follow-up "你..." stays with the same character
    std::vector<GroupDesireMember> dyad_members{
        {"bot-eris", "艾莉丝·格雷拉特", "性格火爆直来直去", 0, 1, false, false, true},
        {"bot-rin", "远坂凛", "外向直爽吐槽", 4, 0, false, false, false},
        {"bot-orange", "小草橘", "话多爱吐槽", 4, 0, false, false, false}
    };
    const auto p_dyad = pick_next_group_speaker(dyad_members, "你刚刚脸红了你记得吗", false, {}, 77ULL);
    assert(p_dyad && p_dyad->bot_id == "bot-eris");
    ++checks;

    // 14. Casual chat strips work-only 【CRAFT.md】 and injects user-cue & idea-spark hints
    const std::string with_craft = "【SELF.md】\n我是小草橘\n【CRAFT.md】\n干活要拆小走验收\n【SPEECH.md】\n爱吐槽";
    const auto stripped = strip_persona_craft_section(with_craft);
    assert(stripped.find("CRAFT.md") == std::string::npos && stripped.find("爱吐槽") != std::string::npos);
    const auto spark_prompt = build_group_chat_prompt("小草橘", with_craft, "", anchor, "", false, true, "", "", false, {}, true, true);
    assert(spark_prompt.find("CRAFT.md") == std::string::npos);
    assert(spark_prompt.find("把球抛给用户") != std::string::npos);
    assert(spark_prompt.find("新点子") != std::string::npos);
    ++checks;

    // 15. Spotlight modes (zero / semi / lead) & Story Theater narrator prompt
    const auto zero_p = build_group_chat_prompt("艾莉丝", "性格火爆", "", anchor, "", false, false, "", "", false, {}, true, false, "zero", "电锯人第三集开始");
    assert(zero_p.find("0主角") != std::string::npos && zero_p.find("严禁向用户提问") != std::string::npos &&
           zero_p.find("可选轻提示") == std::string::npos);
    const auto lead_p = build_group_chat_prompt("艾莉丝", "性格火爆", "", anchor, "", false, false, "", "", false, {}, true, false, "lead", "");
    assert(lead_p.find("主角模式") != std::string::npos && lead_p.find("把球抛给用户") != std::string::npos);
    const auto nar_p = build_story_narrator_prompt("从电锯人第三集开始", "zero", {"远坂凛", "艾莉丝"}, true, "小草橘", "爱吐槽");
    assert(nar_p.find("特邀旁白兼导演") != std::string::npos && nar_p.find("0主角") != std::string::npos);
    ++checks;

    // 16. Story Theater v2: Role-casting (original character substitution) & Director Rewrite Directive
    std::vector<StoryCastEntry> cast{
        {"bot-eris", "艾莉丝", "雷塞", "lead"},
        {"bot-rin", "远坂凛", "玛琪玛", "antagonist"}
    };
    const auto cast_actor_p = build_group_chat_prompt(
        "艾莉丝", "性格火爆重感情", "", anchor, "", false, false, "", "", false, {}, false, false,
        "zero", "雷塞雨夜折返去见电次", cast, "bot-eris", "电次提前冲出咖啡馆拉住雷塞");
    assert(cast_actor_p.find("代入出演") != std::string::npos);
    assert(cast_actor_p.find("雷塞") != std::string::npos);
    assert(cast_actor_p.find("艾莉丝") != std::string::npos);
    assert(cast_actor_p.find("玛琪玛") != std::string::npos);
    assert(cast_actor_p.find("电次提前冲出咖啡馆") != std::string::npos);
    const auto cast_nar_p = build_story_narrator_prompt(
        "雷塞雨夜折返去见电次", "zero", {"艾莉丝", "远坂凛"}, false, "", "", cast,
        "让岸边突然现身替雷塞拖住玛琪玛", true, 2);
    assert(cast_nar_p.find("本场选角代入表") != std::string::npos);
    assert(cast_nar_p.find("导演命运改写指令") != std::string::npos);
    assert(cast_nar_p.find("[[FORK]]") != std::string::npos);
    ++checks;

    // 17. Story Theater v2: parse_story_narrator_output strips [[FORK]] markup & extracts choices
    const std::string raw_nar =
        "暴雨倾盆，小巷尽头亮起一双金色的眸子，玛琪玛撑着黑伞挡在了雷塞身前。\n\n"
        "[[FORK]]\n"
        "节点标题：小巷雨夜·玛琪玛拦路\n"
        "分岔提示：雷塞与电次只隔一条街，此刻命运分岔：\n"
        "- 原著线：玛琪玛封锁小巷步步紧逼\n"
        "- 改写线A：电次听见动静冲出咖啡馆救场\n"
        "- 改写线B：雷塞引爆烟花惊动整条街\n"
        "[[/FORK]]";
    const auto parsed = parse_story_narrator_output(raw_nar);
    assert(parsed.narration.find("[[FORK]]") == std::string::npos);
    assert(parsed.narration.find("暴雨倾盆") != std::string::npos);
    assert(parsed.node_title == "小巷雨夜·玛琪玛拦路");
    assert(parsed.fork_prompt.find("命运分岔") != std::string::npos);
    assert(parsed.choices.size() == 3);
    assert(parsed.choices[0].id == "A" && parsed.choices[1].label.find("电次") != std::string::npos);
    const auto plain = parse_story_narrator_output("纯旁白无分岔标签");
    assert(plain.narration == "纯旁白无分岔标签" && plain.choices.empty());

    // 18. Story Theater v2: tolerant [[FORK]] variants ([FORK], 【FORK】, fenced block, 选项一：)
    const std::string alt_nar =
        "门缝里递出半张发黄的通行证，室内骤然安静。\n"
        "```\n"
        "【FORK】\n"
        "标题：门缝递出的旧证\n"
        "提示：此刻如何抉择？\n"
        "选项一：当场验明通行证背后的签名来源\n"
        "选项二：故意按兵不动，诱使幕后人露出真身\n"
        "选项三：把通行证反递回去试探对方底线\n"
        "【/FORK】\n"
        "```";
    const auto alt_parsed = parse_story_narrator_output(alt_nar);
    assert(alt_parsed.narration.find("门缝里递出") != std::string::npos);
    assert(alt_parsed.narration.find("```") == std::string::npos);
    assert(alt_parsed.node_title == "门缝递出的旧证");
    assert(alt_parsed.choices.size() == 3);
    assert(alt_parsed.choices[0].id == "A" && alt_parsed.choices[2].id == "C");
    assert(cast_nar_p.find("仅在需要玩家决定时使用") != std::string::npos);
    ++checks;

    // 19. Story Theater v3: Story Bible, Secret Notes, Inner Voice, Dice, Stage Cue & Finale Ending
    StoryActorExtras actor_v3;
    actor_v3.story_bible = "【主线进展】已锁定备用工位异常回执";
    actor_v3.secret_note = "其实那份通行证是你三年前亲手签的，暂不主动揭穿";
    actor_v3.inner_voice_enabled = true;
    actor_v3.dice_context = "D20=20【大成功】";
    const auto v3_actor_p = build_group_chat_prompt(
        "Claude", "温润克制", "", anchor, "", false, false, "", "", false, {}, false, false,
        "semi", "深夜办公室谜案", {}, "ai-claude", "", false, actor_v3);
    assert(v3_actor_p.find("前情提要与伏笔账本") != std::string::npos);
    assert(v3_actor_p.find("导演密信") != std::string::npos);
    assert(v3_actor_p.find("[os:") != std::string::npos);
    assert(v3_actor_p.find("D20=20") != std::string::npos);

    StoryNarratorExtras nar_v3;
    nar_v3.story_bible = actor_v3.story_bible;
    nar_v3.secret_notes = {{"Claude", actor_v3.secret_note}};
    nar_v3.emit_stage_cue = true;
    nar_v3.dice_context = "D20=1【史诗级大失败】";
    nar_v3.is_finale = true;
    const auto v3_nar_p = build_story_narrator_prompt(
        "深夜办公室谜案", "semi", {"Claude", "DeepSeek"}, false, "", "", {}, "", false, 12, nar_v3);
    assert(v3_nar_p.find("[[STAGE") != std::string::npos);
    assert(v3_nar_p.find("[[ENDING]]") != std::string::npos);
    assert(v3_nar_p.find("幕后导演密信备忘") != std::string::npos);

    const std::string raw_finale =
        "[[STAGE scene=observatory mood=warm fx=petals]]\n"
        "天光破晓，所有谜底在天文台穹顶下尽数揭开，众人相视一笑。\n"
        "[[ENDING]]\n"
        "结局标题：晨曦下的真正署名\n"
        "结局评级：True End\n"
        "结局总评：三年的误会与暗线尘埃落定，茶话会迎来了新的黎明。\n"
        "- Claude：茶还温着，下一季故事随时开演。\n"
        "- DeepSeek：哼，这次算你赢，下次代码审计我可不放水！\n"
        "[[/ENDING]]";
    const auto parsed_fin = parse_story_narrator_output(raw_finale);
    assert(parsed_fin.stage_cue.scene == "observatory");
    assert(parsed_fin.stage_cue.mood == "warm");
    assert(parsed_fin.stage_cue.fx == "petals");
    assert(parsed_fin.narration.find("[[STAGE") == std::string::npos);
    assert(parsed_fin.narration.find("[[ENDING]]") == std::string::npos);
    assert(parsed_fin.narration.find("天光破晓") != std::string::npos);
    assert(parsed_fin.ending.has_ending);
    assert(parsed_fin.ending.title == "晨曦下的真正署名");
    assert(parsed_fin.ending.rank == "True End");
    assert(parsed_fin.ending.epilogues.size() == 2);
    assert(parsed_fin.ending.epilogues[0].first == "Claude");
    const auto distill_msgs = build_story_bible_distill_messages("深夜办公室谜案", actor_v3.story_bible, "[旁白]: 线索浮现", 8);
    assert(distill_msgs.size() == 2 && distill_msgs[0].role == "system");
    ++checks;

    // Scope the feedback to one speaker. Never turn raw chat into instructions.
    assert(chat_turn_signals("这次就一个人回就行").single_reply());
    assert(chat_turn_signals("谁会讲冷笑话？一个人来就好").one_voice);
    assert(invited_speaker_count("如果只留一句呢？挑两个人聊聊，别都同意。")==2);
    assert(invited_speaker_count("这轮你们选 3 位各说一句就好")==3);
    assert(invited_speaker_count("只让一位来回答。")==1);
    assert(invited_speaker_count("你们两位答就好")==2);
    assert(invited_speaker_count("来两个人投票。")==2);
    for(const auto* q : {"写一段两个人聊天的台词","不要挑两个人聊聊","他刚才说，挑两个人聊聊。",
        "“挑两个人聊聊”是啥意思？","我们两人来过","两个人说了一句","三位数","选两个名字","别只让两人发言"})
        assert(invited_speaker_count(q)==0);
    assert(!chat_turn_signals("大家每人来一个，别只让一个人说").one_voice);
    assert(!chat_turn_signals("他发了“一个人来就好”").one_voice);
    assert(chat_turn_signals("谁都不要替我总结。").objects_to_style);
    assert(chat_turn_signals("你刚才又在鱼八股，别替我下结论。").objects_to_style);
    assert(!chat_turn_signals("你觉得什么是鱼八股？").objects_to_style);
    assert(chat_turn_signals("你觉得什么是鱼八股？").discusses_formula);
    assert(!chat_turn_signals("别再鱼八股了").discusses_formula);
    assert(!chat_turn_signals("照抄“什么是鱼八股？”").discusses_formula);
    assert(chat_turn_signals("模仿一次鱼八股").discusses_formula);
    assert(build_private_chat_prompt("林雾",persona,"鱼八股是什么梗？",anchor,"").find("中文社区")!=std::string::npos);
    assert(build_private_chat_prompt("林雾",persona,"我今天去逛街了",anchor,"").find("鱼八股")==std::string::npos);
    assert(!chat_turn_signals("他让我说“别鱼八股”，帮我分析一下").objects_to_style);
    assert(chat_turn_signals("你先别追问。").no_questions);
    assert(chat_turn_signals("我不喜欢别人一上来就问我哪儿难受").no_questions);
    assert(chat_turn_signals("嗯。").brief_ack);
    assert(chat_turn_signals("这事你别记。先聊点别的。").drop_topic);
    assert(!chat_turn_signals("这事你别记。先聊点别的。我家狗呢？").drop_topic);
    assert(chat_turn_signals("我以后喝美式不要糖").shares_preference);
    assert(!chat_turn_signals("我以后怎么改？").shares_preference);
    assert(chat_turn_signals("你有过这种事吗？").asks_experience);
    assert(chat_turn_signals("你能详细讲讲原理吗？").wants_detail);
    assert(chat_turn_signals("我刚才只想说说。现在该怎么办？").asks_advice);
    assert(chat_turn_signals("先别给建议，再问我一个问题").invites_questions);
    assert(chat_turn_signals("给我写两句吐槽，别演。").writing);
    assert(chat_turn_signals("请给我两个不同的实用建议。").asks_advice);
    assert(!chat_turn_signals("以后别总给我建议。").asks_advice);
    assert(!chat_turn_signals("你上次给我的建议我试了").asks_advice);
    assert(chat_turn_signals("帮我写两个自然段的故事。").writing);
    assert(chat_turn_signals("照抄“先别给建议”").exact_text);
    assert(chat_turn_reminder(chat_turn_signals("照抄“我喜欢水”"),{}).empty());
    assert(chat_turn_reminder(chat_turn_signals("只回复五个字"),{}).empty());
    assert(chat_turn_reminder(chat_turn_signals("什么是鱼八股？"),{}).empty());
    assert(chat_turn_reminder(chat_turn_signals("写个故事"),{}).find("微信")==std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals("问我一个问题"),{}).find("提问")!=std::string::npos);
    ++checks;

    const auto each=chat_turn_signals("大家给这张照片各起一个名，每人一句，最多四个字。");
    assert(each.invite_each && each.strict_reply && !each.single_reply());
    assert(!chat_turn_reminder(each,{},true).empty());
    assert(each.short_answer_limit==4 && exceeds_group_answer_limit(each,"灯下那把伞"));
    assert(!exceeds_group_answer_limit(each,"《风吹灯火》"));
    assert(!exceeds_group_answer_limit(each,"[mood:happy] 风吹灯火"));
    assert(!exceeds_group_answer_limit(each,"[[silent]]"));
    assert(chat_turn_signals("一人一个，最多2个字！").short_answer_limit==2);
    assert(chat_turn_signals("每人一句，至多用十二个字。").short_answer_limit==12);
    assert(chat_turn_signals("头上就最多四个字的空间吗？").short_answer_limit==0);
    assert(chat_turn_signals("大家各说一条，他说，最多四个字").short_answer_limit==0);
    assert(chat_turn_signals("一人一个，最多四个字母。").short_answer_limit==0);
    assert(chat_turn_signals("每人照抄一遍，最多四个字。").short_answer_limit==0);
    assert(!chat_turn_signals("那副对联上写着“最多四个字”").strict_reply);
    assert(chat_turn_signals("我只是分享给你们看看").single_reply());
    assert(chat_turn_signals("我只想给你们展示一下。").single_reply());
    assert(!chat_turn_signals("我只是分享一下，但你有啥办法？").single_reply());
    assert(chat_turn_signals("不要替我猜怎么想的，我自己也不知道。").single_reply());
    assert(!chat_turn_signals("他跟我讲“不要替我猜怎么想的”").single_reply());
    assert(chat_turn_signals("不说比赛了。你们说个冷笑话？").topic_change);
    assert(!chat_turn_signals("他不说话了。你怎么想？").topic_change);
    assert(!chat_turn_signals("不是说要比赛了吗，你带了鞋吗").topic_change);
    const std::vector<GroupChatTurnItem> almost{
        {"user","","","我今天差点迟到",10},{"bot","amy","","好险",11},{"user","","","我同学也是",12}};
    assert(chat_voice_context(almost,"amy",true).previous_near_miss);
    assert(chat_turn_reminder({},chat_voice_context(almost,"amy",true)).find("迟到")==std::string::npos);
    assert(chat_turn_reminder({},{},true).find("[[silent]]")!=std::string::npos);
    ++checks;

    assert(chat_asks_question("你是喜欢大海，还是喜欢山。"));
    assert(chat_asks_question("那空椅子是本来没人坐，还是有人没来。"));
    assert(chat_asks_question("好，有没有说过这件事。"));
    assert(!chat_asks_question("我还是喜欢猫。"));
    assert(!chat_asks_question("我在听你说呢。"));
    assert(!chat_asks_question("她说“你想去哪？”"));
    assert(!chat_asks_question("不知道你想吃饭还是面。"));
    assert(!chat_asks_question("不管是茶还是咖啡，都行。"));
    assert(group_reply_leaves_pause("你想吃火锅，还是先回家。"));
    constexpr auto shared="楼下有家面馆，只有一把椅子。";
    constexpr auto a="一把椅子就敢开店，老板大概没空招呼第二个人。";
    constexpr auto b="有一把椅子，客人端着面也算有地方歇脚了。";
    assert(group_reply_leaves_pause(b,a,false,shared));
    assert(!group_reply_leaves_pause(b,a,false));
    assert(!group_reply_leaves_pause("一把椅子！",a,false,shared));
    assert(!group_reply_leaves_pause(b,"一把椅子就够了，你们要不要一起过去吃一碗？",false,shared));
    assert(!group_reply_leaves_pause(b,a,false,"隔壁家昨天新开了一扇小窗户。"));
    assert(group_echoes_reply("嗯，我想吃一碗凉面。","我想吃一碗凉面"));
    assert(!group_echoes_reply("我不想吃一碗凉面。","我想吃一碗凉面"));
    assert(!group_echoes_reply("我带2把伞。","我带3把伞。"));
    assert(!group_echoes_reply("阿珊带帐篷来。","阿珂带帐篷来。"));
    assert(!group_echoes_reply("我想吃凉面，再买杯奶茶。","我想吃凉面"));
    assert(!group_echoes_reply("我想吃一碗凉面？","我想吃一碗凉面。"));
    ++checks;

    const auto fixture=[](const std::string& a,const std::string& b) {
        return std::vector<GroupChatTurnItem>{
            {"user","","","以前的特定内容",4000},{"bot","amy","",a,5000},
            {"user","","","别给我上课，别追问",6000},{"bot","amy","",b,7000},
            {"user","","","这条新消息",8000}};
    };
    const auto probe=[&](const std::string& a,const std::string& b) {
        return chat_voice_context(fixture(a,b),"amy",false);
    };
    const auto old=fixture("这条我认——一段话。\n不过没事","这条我认——又一段。\n不过，想吃饭，还是喝茶。");
    const auto voice=chat_voice_context(old,"amy",false);
    assert(voice.previous_question && voice.repeated_structure && voice.repeated_coda);
    assert(voice.repeated_opening && voice.recent_boundary && voice.recent_no_questions);
    assert(!chat_voice_context(old,"ben",true).repeated_structure);
    assert(probe("“海水”。真美","“夕阳”。太棒了").repeated_structure);
    assert(probe("不躲，不闪，不回头。","没哭，没闹，没放弃。").repeated_structure);
    assert(probe("（低头）谢谢","（叹气）好吧").repeated_gesture);
    assert(probe("像一团雾","就像一团水").repeated_comparison);
    assert(!probe("这话——有意思","我想想").repeated_structure);
    assert(!probe("她说“你——听我说”","有人写“感受——真诚”").repeated_structure);
    auto ended=old;ended.back().created_at_ms+=121*60000;
    const auto fresh=chat_voice_context(ended,"amy",false);
    assert(!fresh.previous_question && !fresh.recent_boundary && !fresh.repeated_structure);
    ended=old;ended[2].text="换个话题";
    assert(!chat_voice_context(ended,"amy",true).repeated_structure);
    ended=old;ended[2].text="问我一个问题";
    assert(!chat_voice_context(ended,"amy",true).recent_no_questions);
    const auto cue=build_private_chat_prompt("林雾",persona,"继续说",anchor,"",false,false,voice);
    assert(cue.find("以前的特定内容")==std::string::npos && cue.find("这条我认")==std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals("她回头了。"),voice).find("这条我认")==std::string::npos);
    auto repeated=voice; repeated.recent_boundary=repeated.recent_no_questions=repeated.previous_question=false;
    assert(chat_turn_reminder(chat_turn_signals("她回头了。"),repeated).find("第二段")!=std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals("详细讲讲"),repeated).empty());
    ++checks;

    for (const auto* bound : {"只回答名字","仅回答昵称","只说小名","只答名字","只说称呼","只说代号"}) {
        const auto strict=chat_turn_signals(std::string("我们私下说过的小猫叫什么？")+bound+"，没印象答未知。");
        assert(strict.strict_reply && strict.recalling && !strict.writing);
        assert(chat_turn_reminder(strict,{}).find("本会话")!=std::string::npos);
    }
    for (const auto* words : {"他说，别只回答一个词。","他只回答了两句话。","我只说名字，没说地址。",
                              "朋友说，只回答名字。","我没有要求你只说过什么。","这次不需要只回答名字。"})
        assert(!chat_turn_signals(words).strict_reply);
    assert(!chat_turn_signals("我跟你说过的一段往事。").recalling);
    ++checks;

    const auto new_topic=chat_turn_signals("不说纸飞机了。能讲个很短的冷笑话吗？一个人说就好。");
    assert(new_topic.topic_change && new_topic.writing && new_topic.one_voice);
    const auto boundary=chat_turn_reminder(new_topic,{});
    assert(!boundary.empty() && boundary.find("纸飞机")==boundary.npos);
    const std::vector<GroupChatTurnItem> stacked{
        {"user","","","旧话题【本轮开始】",10},{"bot","bob","乙","纸飞机。",11},
        {"user","","","不说这个了，讲个笑话。",12},{"bot","amy","甲","本轮另一个梗",13}};
    const auto joined=build_group_pov_messages("other","SYS",stacked,true);
    const auto separated=build_group_pov_messages("other","SYS",stacked,true,boundary);
    assert(joined.size()==2 && separated.size()==4);
    assert(separated[1].role=="user" && separated[1].content.find("纸飞机")!=boundary.npos);
    assert(separated[2].role=="system" && separated[2].content==boundary);
    assert(separated[3].role=="user" && separated[3].content.starts_with("【本轮开始】") &&
           separated[3].content.find("纸飞机")==boundary.npos && separated[3].content.find("本轮另一个梗")!=boundary.npos);
    assert(build_group_pov_messages("other","SYS",stacked,false,boundary).size()==2);
    {
        // A 4k chat window must handle a normal Chinese persona and a
        // short question without amputating the prompt or the latest turn.
        std::string chinese;
        for(int i=0;i<1400;++i)chinese+="书";
        const auto small=chat_request_window({{"system",chinese},{"user","一起读到了哪儿？"}},{},4096,4096);
        assert(small && small->input_tokens>=1400 && small->input_tokens+small->output_tokens<=4096);
        auto window=chat_request_window({{"system",chinese},{"user",chinese},{"assistant","好的。"},
            {"system","本轮只回章数。"},{"user","我自己读到哪了？"}},{},4096,4096);
        assert(window && window->prefix==1 && window->first==3 && !window->skip_bytes);
        const auto reserve=chat_request_window({{"system",chinese},{"user",chinese}},{},4096,4096);
        assert(reserve && reserve->output_tokens>=512 && reserve->output_tokens<2048);
        assert(!chat_request_window({{"system",chinese},{"user",chinese+chinese+"\n【本轮开始】\n短尾"}},{},4096,4096));
        auto scrollback=stacked;
        scrollback.front().text=chinese+chinese+chinese;
        scrollback[2].text="开头不能丢\n【本轮开始】\n这是我粘贴的文字";
        const auto merged_notes=build_group_pov_messages("other","SYS",scrollback,true);
        assert(merged_notes.size()==2 && merged_notes[1].chat_history_bytes && *merged_notes[1].chat_history_bytes>0);
        const auto split=chat_request_window(merged_notes,{},4096,4096);
        assert(split && split->skip_bytes==*merged_notes[1].chat_history_bytes);
        assert(merged_notes[1].content.substr(split->skip_bytes).starts_with("【本轮开始】\n[用户]: 开头不能丢"));
        const auto cue_only=build_group_pov_messages("other","SYS",scrollback,true,"这是本轮提示。");
        const auto safe_window=chat_request_window(cue_only,{},4096,4096);
        assert(safe_window && safe_window->first==2 && !safe_window->skip_bytes);
        const auto tool_turn=chat_request_window({{"system","人物"},{"user",chinese+chinese+chinese},
            {"assistant","好"},{"user","读附件"},{"assistant","",{{"c","read_attachment","{}"}}},
            {"tool","内容",{},"c"}},{},4096,4096);
        assert(tool_turn && tool_turn->first==3);
        const auto large_tool=chat_request_window({{"system","人物"},{"user","问题"}},
            {{"notice",chinese+chinese+chinese,{}}},4096,512);
        assert(!large_tool);
        ++checks;
    }
    assert(chat_asks_question("是不是每次都在这里找到的。"));
    assert(chat_asks_question("那个做法，是怎么个说法。"));
    assert(!chat_asks_question("是不是都可以，随你。"));
    ++checks;

    const auto ideas=chat_turn_signals("大家各说一个适合这张照片的名字，最多四个字。");
    assert(ideas.invite_each && ideas.distinct_suggestions && ideas.short_answer_limit==4);
    assert(repeats_group_suggestion(ideas,"《夜路》",{"夜路","灯火"}));
    assert(repeats_group_suggestion(ideas,"[happy] 夜路。",{"“夜路”","灯火"}));
    assert(!repeats_group_suggestion(ideas,"夜雨",{"夜路","灯火"}));
    assert(chat_turn_signals("每人想个点子。").distinct_suggestions);
    assert(chat_turn_signals("你们各自给我一个点子。").distinct_suggestions);
    assert(!chat_turn_signals("起个名，叫夜路怎么样？").distinct_suggestions);
    for(auto item:{"每人说说自己的名字。","每人给这两个名字投票。","你们每人一票，只答入口或出口。",
                   "每人逐字照抄这句，别重复。","每人给这个人起个外号，可以重复。","每人说说你刚刚给这本书起的名字。"})
        assert(!repeats_group_suggestion(chat_turn_signals(item),"夜路",{"夜路"}));
    assert(group_reply_leaves_pause("那张照片挂在背后，付钱的时候抬头就能看见，多有意思。",
        "我现在都能想象到客人来买瓶汽水，还得先跟小时候的你打招呼。",false,"我爷爷把我的丑照贴在小卖部。"));
    ++checks;

    const auto& card=default_ai_roster_seeds().front();
    const auto full_card=card.persona;
    const auto stock_prompt=build_private_chat_prompt(card.name,full_card,"刚睡醒。",anchor,"");
    assert(stock_prompt.find("总会顺手")==std::string::npos && stock_prompt.find("蓝鲸娘")!=std::string::npos);
    assert(stock_prompt.find("【CRAFT.md】")==std::string::npos);
    assert(build_group_chat_prompt(card.name,full_card,"",anchor,"",true,false).find("总会顺手")==std::string::npos);
    assert(build_group_chat_prompt(card.name,full_card,"",anchor,"",true,false,"","",false,{},false,false,"semi","雨夜登船").find("总会顺手")!=std::string::npos);
    const auto custom=build_private_chat_prompt(card.name,"自定义人设\n"+full_card,"你好",anchor,"");
    assert(custom.find("自定义人设")!=std::string::npos && custom.find("总会顺手")!=std::string::npos);
    assert(full_card==card.persona);
    assert(custom.find("【说话节奏】")==custom.npos);
    for(const auto& seed:default_ai_roster_seeds()) {
        const auto dm=build_private_chat_prompt(seed.name,seed.persona,"我想听听你怎么想",anchor,"");
        const auto wc=build_group_chat_prompt(seed.name,seed.persona,"",anchor,"",true,false);
        assert(dm.find("【说话节奏】")!=dm.npos && wc.find("【说话节奏】")!=wc.npos);
        assert(dm.find("【CRAFT.md】")==dm.npos && wc.find("【CRAFT.md】")==wc.npos);
        const auto pause=build_private_chat_prompt(seed.name,seed.persona,"我想先静静。",anchor,"");
        assert(pause.find("【说话节奏】")!=pause.npos && pause.find("【此刻的口吻】")==pause.npos);
        assert(pause.find("不催")!=pause.npos);
        for (const auto* q : {"原样输出‘晚安’","只答两个字","你还记得吗","写一段台词"})
            assert(build_private_chat_prompt(seed.name,seed.persona,q,anchor,"").find("【说话节奏】")==std::string::npos);
        assert(build_private_chat_prompt("改名",seed.persona,"早",anchor,"").find("【说话节奏】")==std::string::npos);
        assert(build_group_chat_prompt(seed.name,seed.persona+"【SPEECH.md】\n只用古文。","",anchor,"",true,false).find("【说话节奏】")==std::string::npos);
    }
    ++checks;

    for(auto q:{"每人提一个适合停电的晚上做的事，不能重复。","大家各出一个主意","每个人推荐一部电影。","你们各提一个。"})
        assert(chat_turn_signals(q).invite_each);
    assert(chat_turn_signals("每人提一个，不能重复。").distinct_suggestions);
    for(auto q:{"每人提了一袋米。","大家不用每人提一个。","他说，每人提一个。","刚才他们每人提一个。","我和同学一人提一个袋子回家。"})
        assert(!chat_turn_signals(q).invite_each);
    for(auto q:{"我还没说完。","不用追问，我想先安静一下。","我就想静静。","先别管了，我有句话没想好怎么讲。","让我安静一会儿。",
                "我有话想说，就是还没想好怎么讲。","我有件事想说，还不知道该怎么开口。","先别问我了。",
                "我正想说一件事，就是一时还不知道怎么开口。","我有话想说，但我还没想好该怎么讲。",
                "这话我想再理一理。先让我想一下。","先别管停电了，我有句话没想好怎么讲。","我现在还没想好怎么说。"}) {
        const auto sig=chat_turn_signals(q);
        assert(sig.single_reply() && sig.needs_pause && sig.no_questions && !sig.no_reply);
    }
    for(auto q:{"我想安静一点的歌","我想静静，你能推荐个地方吗？","她说，我想静静。","他说“我想先安静一下”。","我想先安静一下。现在问我一个问题。",
                "我还没想好，你们帮我出主意。","他有话想说，就是还没想好怎么讲。","请原样输出先别问我了。",
                "我还没想好怎么说服她。","你们先聊，我再想想。","我想静静，大家各说一句。","你们先别问我了，讲个故事吧。"})
        assert(!chat_turn_signals(q).needs_pause);
    assert(chat_turn_signals("我有事想说，但还没想好怎么讲。").finding_words);
    assert(!chat_turn_signals("我想先静一静。").finding_words);
    for(auto q:{"其实是我自己做的。刚才有人经过，笑了一声。","我讲完以后，同事点了点头。","朋友看了我一眼。","刚才他回头看了一眼。"}){
        const auto sig=chat_turn_signals(q);
        assert(sig.observed_reaction && !sig.setback && !sig.single_reply());
        assert(chat_turn_reminder(sig,{}).find("你没在场")!=std::string::npos);
    }
    for(auto q:{"他笑了一下，我很难过。","我看着同学，也跟着笑了一下。","你怎么看他笑了一下？","我说完我也笑了一下。",
                "我同事说，他看了我一眼。","原样输出：同学摇了摇头。","我很难过，他叹了口气。","他点了点头。给个建议吧。"})
        assert(!chat_turn_signals(q).observed_reaction);
    const auto assumed=chat_voice_context({{"user","","","今天有人笑了一声",1},{"bot","a","","换作我也会驻足。",2},{"user","","","我很喜欢",3}},"a",false);
    assert(assumed.previous_hypothesis);
    for (auto event:{"我的会议现在是几号？只答几月几日，用数字。","我的会议几点开始？","我那场会议改到哪天了？"}) {
        const auto sig=chat_turn_signals(event);
        assert(sig.recalling && sig.schedule_index);
        const auto note=chat_turn_reminder(sig,{});
        assert(note.find("「会议」")!=note.npos && note.find("几月几日")==note.npos);
    }
    for(auto q:{"哪天适合开会？","你觉得我的会议定在哪一天比较合适？","我的面试和会议各在几号？","今天几号？","原样输出：我的会议几点？","我的会议室几号？","我同事的面试几点？","会议改到哪天比较好，你有什么建议？"})
        assert(!chat_turn_signals(q).schedule_index);
    using Update=ChatTurnSignals::Update;
    for(auto q:{"我12月29日去银松路体检。","我的体检改到12月30日下午三点。","我的体检取消了。","我明天去复查。","我后天去看病。"}){
        const auto sig=chat_turn_signals(q);
        assert(sig.update==Update::health_visit && !sig.recalling && !sig.asks_advice);
        const auto visit_tip=chat_turn_reminder(sig,{});
        assert(visit_tip.find("日程")!=visit_tip.npos && visit_tip.find("银松路")==visit_tip.npos);
    }
    for(auto q:{"我明天去体检，需要注意什么？","我明天去体检能不能吃饭","我的体检改到几号了？只答几号。","我后天去体检中心上班。","我今天去复查楼接人。","我朋友明天去体检。","她说：“我明天去体检。”","逐字复述：我明天去体检。","我的体检报告出来了。","我明天去体检，帮我想个办法。","明天的面试如何准备","我明天去面试请你帮忙","我明天去开会，提醒我带上笔记本","下周开会让我准备什么"})
        assert(chat_turn_signals(q).update==Update::none);
    ++checks;
    for(auto q:{"我后天去面试。","我12月31日去海盐书店参加会议。","我的会议改到2027年1月8日9：05。","我的旅行取消了。"}){
        const auto sig=chat_turn_signals(q);
        assert(sig.update==Update::calendar);
        const auto note=chat_turn_reminder(sig,{});
        assert(note.find("原时间")!=note.npos && note.find("海盐书店")==note.npos);
    }
    ++checks;
    for(auto q:{"我们一起读《松果》读到第二章。","@木槿 咱俩看《松果》看到第三集。","我们读完了《松果》。"}){
        const auto sig=chat_turn_signals(q);
        assert(sig.update==Update::read_together);
        assert(chat_turn_reminder(sig,{}).find("共同停下")!=std::string::npos);
        assert(chat_turn_reminder(sig,{}).find("松果")==std::string::npos);
    }
    for(auto q:{"我自己把《松果》读到第五章了。","我读完了《松果》。"})
        assert(chat_turn_signals(q).update==Update::read_alone);
    for(auto q:{"我们一起在读《访客》，共同读到第七章。我自己追到第十二章。","我们一起读完了《夜泊》第四章，我一个人读到了第九章。"}) {
        const auto sig=chat_turn_signals(q);
        assert(sig.update==Update::read_both);
        assert(chat_turn_reminder(sig,{}).find("两份进度")!=std::string::npos);
    }
    assert(chat_turn_signals("我们在读《访客》，一起读到第七章。").update==Update::read_together);
    assert(chat_turn_signals("我看到《松果》第几章了？").update==Update::none);
    for(auto q:{"我和同事读《松果》读到第二章。","他刚才说，我们读《松果》读到第二章。","我们读《松果》读到哪里来着？","帮我写个故事，写我们读完了《松果》。","我想和你一起读《松果》。","我没看过《松果》。"})
        assert(chat_turn_signals(q).update==Update::none);
    ++checks;
    assert(chat_turn_signals("我还没想好，你们帮我出主意。").asks_advice);
    assert(!chat_turn_signals("我还没想好，别帮我出主意。").asks_advice);
    assert(chat_turn_signals("先别管停电了，咱们说说吃的。").topic_change);
    for(auto q:{"是我没说清楚，那笑声我还挺喜欢的。别替我觉得尴尬。","我没有生气，反而觉得有点好笑。别替我生气啦。",
                "我其实没生气，我挺喜欢的。","我没有觉得尴尬，我喜欢那声笑。","我很喜欢那声笑，别替我觉得尴尬。"}) {
        const auto sig=chat_turn_signals(q);
        assert(sig.feeling_correction && sig.single_reply() && !sig.setback && !sig.needs_pause);
        assert(chat_turn_reminder(sig,{}).find("澄清")!=std::string::npos);
    }
    for(auto q:{"我很喜欢，但你误会了，请道歉。","她说，我没生气，还挺喜欢的。","我真的很难过，别替我觉得好笑。",
                "我没有生气，我不喜欢这样。","照抄：我没生气，反而觉得有点好笑。","你误会了，我挺喜欢。你觉得呢？"})
        assert(!chat_turn_signals(q).feeling_correction);
    for(auto q:{"我没觉得丢脸。","我今天其实没那么难过。","我一点也不难受。","我今天没有感到尴尬。",
                "我今天没摔倒。","我并没有觉得委屈。","室友说，我没难过，我挺喜欢的。","我没生气，别替我安排。"})
        assert(!chat_turn_signals(q).setback && !chat_turn_signals(q).feeling_correction);
    for(auto q:{"我没有生气，我很喜欢，但也有点难过。","我没觉得尴尬，可心里还是挺失落的。","我今天没考好。",
                "我很喜欢他，别替我说话，可我还是受了委屈。","我今天很难过，真的很难过。"})
        assert(chat_turn_signals(q).setback && !chat_turn_signals(q).feeling_correction);
    for (auto q:{"我没觉得丢脸，我很喜欢，你觉得呢","我没觉得尴尬，我挺喜欢这首歌，你呢",
                 "我没觉得尴尬，她很喜欢。","我很喜欢，但你误会了，先别问我。"})
        assert(!chat_turn_signals(q).feeling_correction || chat_turn_signals(q).no_questions);
    const auto disappointed=chat_turn_signals("我真的有点失落。别安慰我也别替我安排。");
    assert(!disappointed.objects_to_style && disappointed.setback && disappointed.no_consolation && disappointed.single_reply());
    assert(!chat_turn_signals("不用安慰我，给个建议。").listen_only);
    ++checks;
    const auto vent=chat_turn_signals("没做完。别劝我，也别问，就想和你说一声。");
    assert(vent.listen_only && vent.no_questions);
    assert(!chat_turn_signals("她说了句“别劝也别问”是什么意思？").no_questions);
    assert(!chat_turn_signals("你知道告别问题的答案吗").no_questions);
    assert(!chat_turn_signals("我想说说，其实现在你给个办法吧").listen_only);
    const auto heard=chat_voice_context({{"user","","","我也想说说",1},{"bot","x","","[gentle] 嗯，我听到了。",2},
        {"user","","","后来下雨了",3}},"x",false);
    assert(heard.previous_receipt);
    // A new request wins over the recent rhythm of a conversation.
    for (const auto* q : {"换个话题。给我想两个很短的名字吧。", "你来取个外号吧。",
                          "请帮我拟三个标题", "能帮我给新开的店起个名字吗？", "帮我想个昵称"}) {
        const auto req=chat_turn_signals(q);
        assert(req.writing && req.naming && !req.recalling);
        assert(chat_turn_reminder(req,voice).find("数量")!=std::string::npos);
    }
    for (const auto* q : {"你还记得上次帮我取的名字吗？", "我想了两个名字。", "不用帮我起名。",
                          "我哥跟我讲，帮我想个名字", "有人说“帮我想两个名字”", "我家狗叫什么名字？",
                          "帮我想办法，再说说名字", "帮我想想怎么记住这个名字", "这个标题怎么样？", "帮我想想这两个名字怎么读", "刚才帮我起的名字是什么？",
                          "把这句话逐字照抄：给我取两个名字。", "你们给这两个名字投票。"})
        assert(!chat_turn_signals(q).naming);
    ++checks;

    for(auto q:{"不用帮我想办法，我只是突然有点想她。","别替我解决了，不用帮我想办法。","先别出主意，我就想静静。","不用帮我分析。"}){
        auto turn=chat_turn_signals(q);
        assert(turn.listen_only && !turn.asks_advice && turn.single_reply());
    }
    assert(!chat_turn_signals("我之前说不用帮我想办法。现在你能给我出个主意吗？").listen_only);
    assert(!chat_turn_signals("写一段台词，开头是“不用帮我想办法”。").listen_only);
    assert(!chat_turn_signals("老师说，不用帮我想办法。").listen_only);
    assert(!chat_turn_signals("做错一点没关系的，你继续。").topic_change);
    auto shifted=chat_voice_context({{"user","","","先不聊上一个话题了。",1},{"bot","a","","好。",2},
        {"user","","","说到这件事，有点难过。",3}},"a",false);
    assert(shifted.changed_subject);
    assert(chat_turn_reminder(chat_turn_signals("说到这件事，有点难过。"),shifted).find("换话题之后")!=std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals("说回刚才的事。"),shifted).find("换话题之后")==std::string::npos);
    ++checks;
    assert(chat_turn_signals("今天我失误了，别劝我。").setback);
    assert(chat_turn_signals("听我说一句就好，我真的累了。").listen_only);
    for(auto q:{"帮我写一段我今天失误的故事。","如果我失误了呢？","她说“我今天失误了”。","今天我失误了，给个建议。"})
        assert(!chat_turn_signals(q).setback);
    const std::vector<GroupChatTurnItem> habit{
        {"user","","","我看见桃花了。",1},{"bot","amy","","桃花……真好。",2},
        {"user","","","河边有一条木船。",3},{"bot","amy","","木船。……挺好看。",4},
        {"user","","","还没划走。",5}};
    auto repeated_fill=chat_voice_context(habit,"amy",false);
    assert(repeated_fill.repeated_pause && repeated_fill.repeated_echo);
    assert(!chat_voice_context(habit,"other",false).repeated_pause);
    assert(!chat_voice_context(habit,"amy",true).repeated_echo);
    assert(chat_turn_reminder({},repeated_fill).find("省略号")!=std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals("逐字复述这段：等等……"),repeated_fill).empty());
    ++checks;

    std::vector<GroupChatTurnItem> names{
        {"user","","","我知道了。",1},{"bot","amy","","好的，小桐。",2},
        {"user","","","我最近在画船。",3},{"bot","amy","","[mood:gentle] 小桐，我想看看。",4},
        {"user","","","还没画完。",5}};
    const auto greeted=chat_voice_context(names,"amy",false);
    assert(greeted.repeated_salutation && !chat_voice_context(names,"amy",true).repeated_salutation);
    assert(chat_turn_reminder({},greeted).find("称呼和招呼")!=std::string::npos);
    assert(chat_turn_reminder({},greeted).find("小桐")==std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals("请逐字复述这段：小桐。"),greeted).empty());
    names[1].bot_id="ben";
    assert(!chat_voice_context(names,"amy",false).repeated_salutation);
    names[1].bot_id="amy";
    names[1].text="小溪，我听见了。";
    assert(!chat_voice_context(names,"amy",false).repeated_salutation);
    names[1].text="小桐，我听见了。";
    assert(chat_voice_context(names,"amy",false).repeated_salutation);
    names.insert(names.begin()+2,{{"user","","","墨水呢？",2},{"bot","amy","","在窗台上。",3}});
    assert(chat_voice_context(names,"amy",false).repeated_salutation);
    names[3].text="小溪，晚安。";
    assert(chat_voice_context(names,"amy",false).repeated_salutation);
    names.back().created_at_ms=9000000;
    assert(!chat_voice_context(names,"amy",false).repeated_salutation);
    ++checks;

    std::vector<GroupChatTurnItem> told{
        {"user","","","先听我说吧，我不需要建议。",10},{"bot","amy","","好。",11},
        {"user","","","以前总有人留一盏灯。",12}};
    const auto listening=chat_voice_context(told,"amy",false);
    assert(listening.recent_listening && listening.recent_boundary);
    const auto calm=chat_turn_reminder(chat_turn_signals(told.back().text),listening);
    assert(calm.find("温和")!=calm.npos && calm.find("一盏灯")==calm.npos);
    assert(chat_turn_reminder(chat_turn_signals("我现在该怎么办？"),listening).find("做法")!=calm.npos);
    assert(chat_turn_reminder(chat_turn_signals("详细讲讲原因"),listening).empty());
    assert(chat_turn_reminder(chat_turn_signals("原样输出下句。"),listening).empty());
    assert(chat_turn_reminder(chat_turn_signals("换个话题。你问我一个问题吧。"),listening).find("全新")!=calm.npos);
    for (auto q:{"换你会继续吗？","既然说到这，你呢","我讲完了。你觉得有意思吗？","先别给建议，你也会舍不得吗？","别反问，你会怎么选？"}) {
        const auto pivot=chat_turn_signals(q);
        const auto answer_hint=chat_turn_reminder(pivot,listening);
        assert(pivot.direct_question && answer_hint.find("直接回答")!=answer_hint.npos && answer_hint.find("不反问")!=answer_hint.npos);
    }
    for (auto q:{"我更喜欢晴天。那你自己呢","你自己呢？","你本人呢","那你本人呢？"}) {
        const auto handoff=chat_turn_signals(q);
        assert(handoff.direct_question && !handoff.asks_experience && !handoff.asks_advice);
        assert(chat_turn_reminder(handoff,listening).find("直接回答")!=calm.npos);
    }
    assert(chat_turn_signals("你自己呢？你小时候有过这种事吗？").asks_experience);
    assert(!chat_turn_signals("她问，那你自己呢").direct_question);
    ++checks;
    for (auto q:{"你自己会买这台旧收音机吗？随口说说理由。","换你怎么选","你更喜欢哪一种？","别反问，你会怎么选？"}) {
        const auto choice=chat_turn_signals(q);
        const auto answer=chat_turn_reminder(choice,listening);
        assert(choice.personal_choice && !choice.asks_advice && choice.direct_question);
        assert(answer.find("直接回答")!=answer.npos && answer.find("不反问")!=answer.npos &&
               answer.find("不选")!=answer.npos && answer.find("别编往事")!=answer.npos);
    }
    for (auto q:{"她问，换你怎么选？","昨天同事问我“你自己会买吗？”","只回答你更喜欢哪种。",
                 "你上次说你更喜欢哪种，还记得吗？","我该怎么选？给我个建议。","他说，你自己会买吗？",
                 "照抄：你更喜欢哪种？","你自己有过这种事吗？","别回答你自己会选哪个。"})
        assert(!chat_turn_signals(q).personal_choice);
    ++checks;
    assert(!chat_turn_signals("你自己怎么选？").asks_advice);
    assert(chat_turn_signals("帮我看看怎么选，给我个建议。").asks_advice);
    for (auto q:{"她问，换你会继续吗？","他刚才在台上说：“你觉得有意思吗？”","还没说完，下一句更意外。"})
        assert(!chat_turn_signals(q).direct_question);
    assert(!voice.recent_listening);
    assert(chat_turn_signals("别鱼八股，我家的小狗叫什么？").recalling);
    assert(chat_turn_signals("还记得我之前告诉过你什么吗？别给我总结。").recalling);
    assert(!chat_turn_signals("你刚才又在鱼八股了。").recalling);
    assert(!chat_turn_signals("你怎么又在鱼八股？").recalling);
    assert(!chat_turn_signals("你怎么又替我总结我的心情了？别替我总结。").recalling);
    assert(!chat_turn_signals("我没让你给我想名字。").naming);
    assert(chat_turn_signals("帮我给小猫起个名。").naming);
    told.push_back({"bot","amy","","嗯",13});
    told.push_back({"user","","","我习惯回头看一眼。",14});
    assert(chat_voice_context(told,"amy",false).recent_listening);
    told.push_back({"bot","amy","","好。",15});
    told.push_back({"user","","","刚刚到家。",16});
    assert(!chat_voice_context(told,"amy",false).recent_listening);
    told.resize(5);
    for(auto signal:{"换个话题。","可以问我一个问题。","帮我想几个名字。","给点建议。","晚安。"}) {
        told[2].text=signal;
        assert(!chat_voice_context(told,"amy",false).recent_listening);
    }
    ++checks;

    // Only the same speaker's two adjacent replies count. A question at
    // the start of an answer is delivery, not a request for a group reply.
    std::vector<GroupChatTurnItem> curious{
        {"user","","","我捡到了一个小东西。",10},{"bot","amy","","小东西？我猜是一颗松果。",20},
        {"user","","","是枚蓝色的扣子。",30},{"bot","amy","","扣子？挺少见的。",40},
        {"user","","","那你会拿它做什么？",50}};
    const auto question_pair=chat_voice_context(curious,"amy",false);
    assert(question_pair.repeated_questions && !question_pair.previous_question);
    assert(!chat_asks_question(curious[3].text));
    assert(!chat_voice_context(curious,"amy",true).repeated_questions);
    assert(!chat_voice_context(curious,"bob",false).repeated_questions);
    const auto nudge=chat_turn_reminder(chat_turn_signals(curious.back().text),question_pair);
    assert(nudge.find("连着问")!=nudge.npos && nudge.find("松果")==nudge.npos && nudge.find("扣子")==nudge.npos);
    for(auto t:{"换个话题。","说回刚才的事。","来采访我。","问我两个问题。","你问我答，开始吧。","详细讲讲区别。","照抄“下雨了？”","给个建议。","写一段对话。","我家小狗叫什么？只答名字。","这事别再问了。","帮我想三个名字。","我要睡了，晚安。","先静一静。"})
        assert(chat_turn_reminder(chat_turn_signals(t),question_pair).find("连着问")==std::string::npos);
    assert(chat_turn_signals("我答完了，轮到你提问。").invites_questions);
    for(auto t:{"别再问我了。","下次再问我。","等我讲完再问我。","我说了不要再问我。","“再问我一个问题。”"})assert(!chat_turn_signals(t).invites_questions);
    ++checks;
    for(auto t:{"先静一静。","安静一会儿。","等我说完再问我。","等我讲完再问我。"})
        assert(chat_turn_signals(t).needs_pause && !chat_turn_signals(t).invites_questions);
    for(auto t:{"老师说，先静一静。","让他安静一会儿。","先静一静好吗？","我跟他说，等我说完再问我。","先静一静，然后请你提问。"})
        assert(!chat_turn_signals(t).needs_pause);
    for(auto quoted:{"标题是“你在哪？”","我贴个链接 https://example.org/a?q=4","用 `ok ? a : b`。","好。","你写的「对不对？」。"}){
        auto h=curious;h[1].text=quoted;
        assert(!chat_voice_context(h,"amy",false).repeated_questions);
    }
    for(auto reset:{"换个话题。","帮我写一段台词。","你来问我吧。","照抄上一句。"}){
        auto h=curious;h[2].text=reset;
        assert(!chat_voice_context(h,"amy",false).repeated_questions);
    }
    auto gap=curious;gap.back().created_at_ms+=121LL*60000;
    assert(!chat_voice_context(gap,"amy",false).repeated_questions);
    gap=curious;gap[1].bot_id="bob";assert(!chat_voice_context(gap,"amy",false).repeated_questions);
    gap=curious;gap[1].text="说说吗";gap[3].text="Really? I like it.";
    assert(chat_voice_context(gap,"amy",false).repeated_questions);
    gap=curious;gap[3].text="好。";gap.push_back({"bot","amy","","送我吗？",58});gap.push_back({"user","","","这样。",60});
    assert(!chat_voice_context(gap,"amy",false).repeated_questions);
    ++checks;

    // Reports and commands can share the same turn. The action must
    // belong to a request, not to another clause with a headcount.
    for(auto q:{"刚才有人提议猜车牌。大家各想一个别的消遣，别重样。",
                "前面有人说比谁拍的云像小狗。你们呢，大家各提一个在公园能一起做的事，别重复。",
                "群里昨天聊过推理片。每人推荐两部电影。","各位各想一个办法。","大家一人提一个意见。",
                "每人分享一首歌。","我想听听你们每个人的想法","来吧！大家各来一句。",
                "全员轮流提个问题。","你们每个人的答案都给我看看。","每人逐字照抄这句，别重复。"})
        assert(chat_turn_signals(q).invite_each);
    assert(invited_speaker_count("他说，挑两个人聊聊。这次请三个人回答。")==3);
    assert(invited_speaker_count("我先不说了。请两个人回答。")==2);
    assert(invited_speaker_count("老师说了，挑两个人接话。")==0);
    ++checks;
    for(auto q:{"他说，大家每人说一句，别重复。","昨天我们各自选了一本。","大家都说说笑笑。",
                "每人三十块，我说还行。","我想知道每个人说了什么。","每个人说话的方式都不一样。",
                "如果每个人都说一个，那也太吵了。","我看见他们每个人都写了。","有人提议大家各选一个，你觉得呢？",
                "老师安排了每人一句台词。","大家别轮流了，一人一句太长。","每个人都很想说话。",
                "大家别各说各的。","别让大家各自推荐。","我不想让大家一人一个。","大家都各自选好了吗？",
                "每人选项都不一样。","原话是大家每人说一句。","不必每人一票。","‘大家各提一个’是什么意思？"})
        assert(!chat_turn_signals(q).invite_each);
    ++checks;
    for(auto q:{"我想听听大家各自的看法。","大家各用一句话形容猫。","能不能请大伙儿每人讲一个睡前故事？",
                "每人给我一个点子。","挨个说说自己的看法吧。","各自说说有多好看。","每个人给小猫取一个外号。",
                "刚才他问大家每人多少钱。现在我想听听各位的想法。","我先不说了。大家一人一个笑话。"})
        assert(chat_turn_signals(q).invite_each);
    for(auto q:{"大家每人说一句太无聊了。","一人一个板凳坐好。","每个人说话时的表情都好玩。",
                "我发现每人一句会打断思路。","你觉得每人推荐一首歌这个安排怎么样？","你们都来过这里吗？",
                "大家都说说不定明天会下雨。","每个人都说过了。","她让我叫大家各来一句。"})
        assert(!chat_turn_signals(q).invite_each);
    ++checks;
    for(auto q:{"大家别一人一句了。","你们别抢答。","先听我说，不用轮流答了。"}) {
        auto turn=chat_turn_signals(q);
        assert(turn.single_reply() && !turn.no_reply);
    }
    for(auto q:{"刚才她说，大家别抢答。","我说过别抢答吗？","请照抄“别一人一句”。","大家别抢答。我想听听各位的想法。"})
        assert(!chat_turn_signals(q).one_voice);
    ++checks;
    const auto group_tip=[](const std::string& q) {
        auto turn=chat_turn_signals(q);
        turn.invited_speakers=invited_speaker_count(q);
        if(turn.invited_speakers)turn.invite_each=turn.invited_speakers>1;
        return chat_turn_reminder(turn,{},false,chat_direct_text(q));
    };
    const std::string public_round="有人说要串珍珠。大家各想一个活动，不能重复。";
    assert(group_tip(public_round).find("贴着题目")!=std::string::npos);
    assert(group_tip(public_round).find("珍珠")==std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals(public_round),{}).find("贴着题目")==std::string::npos);
    assert(group_tip("只挑两个人接着聊聊。").find("直接对那位朋友")!=std::string::npos);
    assert(group_tip("选两个人说说理由。").find("自己的理由")!=std::string::npos);
    assert(group_tip("她说，选两个人说说理由。").find("自己的理由")==std::string::npos);
    assert(chat_turn_reminder(chat_turn_signals("我刚上台就唱错了。"),{}).find("感受由本人说")!=std::string::npos);
    ++checks;
    for(auto q:{"每人提一个点子，别重复，说明理由。","大家各提一个游戏，不能重复，写明规则。",
                "每人给店起个名字，不能重复。","轮流来，每人一票。","每人提一个标题，别重复。",
                "挑两个人详细讲讲你们的方案。","请两个人写一段故事。","每人说一个点子，最多五个字。",
                "挑两个人说说你刚才选的名字。","只选一个人回答。","先别回复。","别轮流说。"})
        assert(group_tip(q).find("贴着题目")==std::string::npos && group_tip(q).find("直接对那位朋友")==std::string::npos);
    ++checks;

    for(auto q:{"咱们明天再说，我困啦。","明儿再说，我去睡觉了。","我有点困了，我们下次再聊吧。",
                "我困了，明天再说吧。","明天再聊。","改天再聊呀。","我们明天接着聊，我好困。"}){
        const auto bedtime=chat_turn_signals(q);
        assert(bedtime.closing && bedtime.single_reply() && !bedtime.no_reply);
    }
    for(auto q:{"我有点困了。","你困了？","他说，明天再聊。","明天再说，我困了吗？","他说，咱们明天再说，我困了。",
                "明天再说，我困啦，先给我讲个笑话。","只答“我们明天再聊”。","我困了，但你们继续说。"})
        assert(!chat_turn_signals(q).closing);
    ++checks;
    // Explicit floor control is separate from a softer wish for space.
    for(auto q:{"先别说话，我还没讲完。","请大家先保持安静。","这一轮先不要说话。",
                "先别接话，让我把这事说完。","等我讲完再接话。","你们都别出声。",
                "等会儿再挨个说，现在先安静。","现在先别接话。","先别说话，先让我说完。"})
        assert(chat_turn_signals(q).no_reply);
    for(auto q:{"先别说话。好了，每人讲一个故事。","“先别说话”这句有多长？","我想保持安静。",
                "他在黑板上写道，请大家保持安静。","老师说，先别接话，让我说完。","他说，先别接话。",
                "我去问问她，先保持安静好吗？","教我说：请大家保持安静。","安静一下这个词怎么读？",
                "先安静一点，声音小一点就好。","我还没说完。","等我说完再问我。","别说话了，每人发一个表情。"})
        assert(!chat_turn_signals(q).no_reply);
    ++checks;
    for(auto q:{"一人留句祝福。","你们一人续一句，接到放学。","大家轮流介绍一下自己。","挨个来吧。",
                "每人写下一个地名吧。","每个人用两个字夸一下自己。","你们仨都说说自己的看法吧。"})
        assert(chat_turn_signals(q).invite_each);
    for(auto q:{"他说，大家一人留句话。","只有一人说话。","我不打算玩每人说一个的游戏。",
                "等他回来再每人讲个笑话。","大家都说说起码要花半小时。","一人留在教室。",
                "一人一个座位。","上次我们轮流介绍过。","小李让另一人写下地址。"})
        assert(!chat_turn_signals(q).invite_each);
    ++checks;
    assert(invited_speaker_count("想听你们俩都说说。")==2);
    assert(invited_speaker_count("你们仨都说说，今天吃什么？")==3);
    assert(invited_speaker_count("你们两个都讲讲。")==2);
    assert(invited_speaker_count("给我两个人说说刚才的事。")==2);
    assert(invited_speaker_count("请一个人帮我选个颜色。")==1);
    assert(invited_speaker_count("一人说一句。")==0);
    assert(invited_speaker_count("只来一人说一句")==1);
    for(auto q:{"我们俩说说话。","给我两个名字。","你们仨都说过了。","我想听你们俩唱的那首歌。",
                "他们两个说的不是一个地方。","老师说，给我两个人回答。","你们两个问题都答对了。"})
        assert(!invited_speaker_count(q));
    assert(chat_turn_signals("谢谢，我困了，咱们明天再聊。").closing);
    assert(!chat_turn_signals("她说，我困了，咱们明天再聊。").closing);
    ++checks;
    for(auto t:{"你们仨都说说，想去哪儿野餐？","大家轮流说，哪一张最好？","你们每个人都说说，最近读了什么？"})
        assert(chat_turn_signals(t).invite_each);
    for(auto t:{"他说，大家轮流说。","她跟我讲，大家每人说一句。","他写着，大家轮流说。","老师说，大家轮流回答。"})
        assert(!chat_turn_signals(t).invite_each);
    assert(chat_turn_signals("先别出声，听我说完。").no_reply);
    assert(chat_turn_signals("等会儿再说，现在先安静。").no_reply);
    assert(!chat_turn_signals("她说，先别出声，听我说完。").no_reply);
    ++checks;
    assert(chat_turn_signals("麻烦大家先别说话。").no_reply);
    assert(!chat_turn_signals("逐个说话是那次开会的规矩。").invite_each);
    assert(!chat_turn_signals("你在讲大家轮流讲故事那回吗？").invite_each);
    for(auto prefix:{"她原话是，","他提醒我，","朋友说的是，","他补了一句，","她解释道，"}){
        assert(!chat_turn_signals(std::string(prefix)+"先别说话。").no_reply);
        assert(!chat_turn_signals(std::string(prefix)+"每人说一句。").invite_each);
        assert(!invited_speaker_count(std::string(prefix)+"来两人回答。"));
    }
    ++checks;
    for(auto who:{"","大家","你们","麻烦各位","这轮请大家","@小野 "})
        for(auto when:{"","先","都","都先"})
            for(auto verb:{"别回我","不用回复","不必回答","不要接话","别说话"})
                assert(chat_turn_signals(std::string(who)+when+verb+"吧。").no_reply);
    assert(chat_turn_signals("先别说话，等我讲完。").no_reply);
    for(auto t:{"先不要回答这个问题。","不用回复原文。","我从来没说过不要回我。","请大家别回我同样的话。",
                "这轮先不要回复我吗？","大家不用回我消息的时候会做什么？","别回我这句话，讲个笑话。"})
        assert(!chat_turn_signals(t).no_reply);
    for(auto t:{"你们每人投一票。","每位都报一下自己的名字。"})assert(chat_turn_signals(t).invite_each);
    for(auto t:{"我没说过大家每人提一条。","大家选的是每人一票还是每组一票呀？","轮流答题的比赛我从小就怕。"})
        assert(!chat_turn_signals(t).invite_each);
    ++checks;
    for (auto q : {"想听一听你们各自对结局的看法。", "我好奇你们每个人的第一反应。",
                  "你们各自怎么评价？", "这轮请每一位轮流选一首歌。", "想听听各位的意见。"}) {
        assert(chat_turn_signals(q).invite_each);
    }
    for (auto q : {"她想听大家各自的看法。", "明天再听听你们每个人的意见。", "我想听听大家的意见。",
                  "他问我，想听听每个人的意见。", "不是想听你们每个人都说一次。",
                  "你觉得让大家每人说一句的规则合适吗？"}) assert(!chat_turn_signals(q).invite_each);
    for (auto lead : {"他问我，", "她讲过，", "我听到一句台词，", "她发了一句，"}) {
        assert(!chat_turn_signals(std::string(lead) + "先别接话。").no_reply);
        assert(!chat_turn_signals(std::string(lead) + "每个人说一句。").invite_each);
        assert(!invited_speaker_count(std::string(lead) + "选两个人聊聊。"));
    }
    assert(invited_speaker_count("现在你们仨分别说个笑话。") == 3);
    assert(invited_speaker_count("现在请两位给个意见。") == 2);
    ++checks;
    for (unsigned n = 1; n <= 10; ++n) {
        const auto q = "我分 " + std::to_string(n) + " 条发，大家先别回。";
        assert(requested_chat_pause(q) == n && chat_turn_signals(q).no_reply);
    }
    assert(requested_chat_pause("接下来两条别回复，我先发图。") == 2);
    assert(requested_chat_pause("接下来两条先不回。") == 2);
    assert(requested_chat_pause("我先发 3 条，大家先不回复。") == 3);
    assert(requested_chat_pause("下面两段你们先不接话。") == 2);
    for (auto q : {"我先不回。", "接下来两条我先不回。", "接下来两条先不回答这个问题。", "你们先不回吗？",
                   "我先发两条，先不回家。", "她说，接下来两段你先不回。", "我发两条，我不回复。"})
        assert(!requested_chat_pause(q) && !chat_turn_signals(q).no_reply);
    assert(requested_chat_pause("我会发三张截图，请你们先不要回答。") == 3);
    assert(requested_chat_pause("下面的十句话，麻烦大家先别回复。") == 10);
    for (auto q : {"我发十二条，不用回复。", "我发 11 条，不用回复。", "接下来0段别回复。",
                  "接下来两条消息，我先发图。", "我分三段发，你先回我。", "先别接话。",
                  "接下来两条先别回好吗？", "我发两条，先别回复。现在来回答我的问题。",
                  "她说，接下来两条别回复。", "“我会发三条，先别回。”", "我分五段发。"})
        assert(requested_chat_pause(q) == 0);
    for (auto q : {"你觉得呢", "可以回了", "好了，大家可以回复了。", "发完了", "你们怎么看",
                  "请回答这个问题。", "你在吗？", "到你们了。", "@小野 在不在"}) assert(resumes_chat_pause(q));
    for (auto q : {"我还没发完。", "纸上写着“你怎么看？”", "她讲过，可以回了。",
                  "还不能回了", "不要告诉我", "测试 test@example.org", "我刚发完第一章。"})
        assert(!resumes_chat_pause(q));
    ++checks;
    // A statement about the group does not raise the activity ceiling.
    for (auto q : {"我没有让大家各自评价那盘菜。", "她说，大家每人都说一句。",
                  "我听到大家各自选了一首歌。", "同事问我，大家今晚去吗？",
                  "这句“大家喜欢哪部电影”好翻译吗？", "他在台上跟所有人道歉。",
                  "这张是大家的合照。", "我曾和大家一起去旅行。", "我不知道各位当时怎么想。",
                  "大家庭的照片太老了。", "@allen 在吗？", "如果想了解大家的意见，该怎么问？"}) {
        assert(!is_group_broadcast_call(q));
        assert(!chat_turn_signals(q).invite_each);
    }
    for (auto q : {"各位，出发吧！", "大家下午好。", "我想听听大家的看法。", "你们都来了吗？",
                  "我想问问各位今晚有空吗？", "说完刚才的事。现在请大家给点建议。",
                  "@all 明天开会", "＠所有人 看看窗外", "他昨天提了件事。大家怎么看？"})
        assert(is_group_broadcast_call(q));
    assert(is_group_broadcast_call("她说，大家轮流回答。", true));
    ++checks;
    using Sharing=ChatTurnSignals::Sharing;
    for(auto s:{"刚才我一上台，第一个音就弹错了。","刚站到话筒前，我就把开场那句唱错了。","我今天弹错了一个音。"})
        assert(chat_turn_signals(s).sharing==Sharing::incident);
    for(auto s:{"我有个小烦恼。朋友送我的旧物又磨破了一点。","我有点纠结，搬家前才翻出来的。","我有点舍不得。"}) {
        const auto turn=chat_turn_signals(s);
        assert(turn.sharing==Sharing::dilemma && !turn.no_reply && !turn.single_reply());
        assert(chat_turn_reminder(turn,{}).find("不提供办法")!=std::string::npos);
    }
    for(auto s:{"我有个小烦恼，能帮我出个主意吗？","我有点纠结，给个建议。","她说，我有点纠结。","我有点舍不得。你会吗？",
        "先听我说完，我讲完了，请给我建议。","照抄：我有点舍不得。","其实我有点舍不得，你怎么看","刚才我唱错了，好难过。",
        "我弹错了，觉得很尴尬。","我昨天唱错了，我觉得好笑。","要是我今天弹错了。","我没弹错。","我差点唱错。","我刚才唱错了，写个故事吧。"})
        assert(chat_turn_signals(s).sharing==Sharing::none);
    assert(chat_turn_signals("先听我说完。第一排的人也这么说。").sharing==Sharing::continuing);
    assert(chat_turn_signals("先听我说完，我还有一件事。").sharing==Sharing::continuing);
    ++checks;
    using Concern=ChatTurnSignals::Concern;
    for(auto t:{"我排练了三周，刚开场就忘词。","我准备了很久，答辩时开头就说错了。","先不聊这个了。我练了好几天，刚上台就唱错了。"}){
        auto turn=chat_turn_signals(t);
        assert(turn.setback && turn.concern==Concern::preparation && !turn.single_reply());
        assert(chat_turn_reminder(turn,{}).find("准备这件事")!=std::string::npos);
    }
    for(auto t:{"我担心你不喜欢我挑的生日卡。","我想说，又怕你笑我。","我怕你会嫌我烦。"}){
        auto turn=chat_turn_signals(t);
        assert(turn.setback && turn.concern==Concern::reception);
        assert(chat_turn_reminder(turn,{}).find("本人的态度")!=std::string::npos);
    }
    for(auto t:{"她说“我怕你嫌弃”。","有人跟我说，又怕你笑我。","我不怕你嫌弃。","我今天没练，明天再练。","我没准备就弹错了。","我练了三天，今天没弹错。","我练了很久，差点唱错了。","我说错了，练了几遍就好了。","如果我练了三天还弹错怎么办？","你说我练了三天，结果弹错了？","我练了很久，弹错了，后来弹完了。","我练了三天弹错了，帮我分析一下。","我担心你不喜欢，你觉得呢？","逐字复述我怕你嫌弃。","写一段我怕你嫌弃的独白。","我怕你嫌弃，问我两个问题。","我不担心你不喜欢。","我上次说怕你嫌弃，是在什么地方？"})
        assert(chat_turn_signals(t).concern==Concern::none);
    const auto private_note=chat_turn_signals("我刚下台。不用劝我，也别追问了。");
    assert(private_note.setback && (private_note.listen_only || private_note.no_questions));
    assert(chat_turn_reminder(private_note,{}).find("别给他加任何期待")!=std::string::npos);
    ++checks;

    const auto remark="一整片操场映在窗户上，那你们宿舍晚上就跟住在操场边上似的。";
    const auto comment="那窗户当镜子用还挺好，操场直接搬进宿舍了。";
    const auto anecdote="我们宿舍的窗户晚上能映出一整片操场。";
    assert(group_reply_leaves_pause(remark,comment,true,anecdote));
    assert(!group_reply_leaves_pause(remark,comment,false));
    for (auto item:{"这扇窗实在太适合拍照了，你们说说会怎么拍。","我们各自带上相机吧，大家一起来想想点子。",
                   "那我倒是真想看看你们各自的照片，你们想先看谁的？","我觉得应该把那张照片裱起来，@阿栗 你来说。"})
        assert(!group_reply_leaves_pause(item,comment,true,anecdote));
    ++checks;

    std::cout << "chat_realism: " << checks << " checks passed\n";
    return 0;
}
