#include "dimension/cli_context_bus.hpp"

#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

namespace fs = std::filesystem;
using namespace dimension;

namespace {

int g_checks = 0;

void check(bool cond, const char* msg) {
    ++g_checks;
    if (!cond) {
        std::cerr << "FAIL: " << msg << "\n";
        std::exit(1);
    }
}

std::string read_text(const fs::path& p) {
    std::ifstream in(p, std::ios::binary);
    std::ostringstream oss;
    oss << in.rdbuf();
    return oss.str();
}

} // namespace

int main(int argc, char** argv) {
    fs::path root = argc > 1 ? fs::absolute(fs::path(argv[1])) : (fs::temp_directory_path() / "dimension_cli_context_bus_test");
    std::error_code ec;
    fs::remove_all(root, ec);
    const fs::path data_root = root / "data";
    const fs::path ws_dir = root / "workspace";
    fs::create_directories(data_root, ec);
    fs::create_directories(ws_dir, ec);

    // 1. Compact line diff computes added/removed counts and unified excerpt accurately
    {
        int added = 0, removed = 0;
        const std::string diff = build_compact_line_diff(
            "line1\nold_a\nold_b\nline4\n",
            "line1\nnew_a\nnew_b\nnew_c\nline4\n",
            added, removed, 900U);
        check(added == 3 && removed == 2, "build_compact_line_diff counts exact added/removed lines");
        check(diff.find("- old_a") != std::string::npos && diff.find("+ new_c") != std::string::npos,
              "build_compact_line_diff renders removed and added hunks");

        int new_add = 0, new_rem = 0;
        const std::string created_diff = build_compact_line_diff("", "alpha\nbeta\n", new_add, new_rem, 900U);
        check(new_add == 2 && new_rem == 0 && created_diff.find("+ alpha") != std::string::npos,
              "build_compact_line_diff handles newly created files cleanly");
    }

    // 2. First turn has empty ledger -> no handoff injected
    {
        CliHandoffPrepareRequest preq;
        preq.data_root = data_root;
        preq.workspace_dir = ws_dir;
        preq.ledger_id = "run-cross-001";
        preq.bot_id = "ai-gemini";
        preq.target_engine_id = "kimi-code";
        preq.target_engine_name = "Kimi Code";
        preq.target_model_label = "k3.1p";
        const auto prep = prepare_cli_context_handoff(preq);
        check(!prep.injected, "Empty ledger injects nothing on the first turn");
    }

    // 3. Record Turn 1 from Kimi Code (file creation + modification + command receipt + hard constraint)
    {
        CliHandoffRecordRequest rreq;
        rreq.data_root = data_root;
        rreq.workspace_dir = ws_dir;
        rreq.ledger_id = "run-cross-001";
        rreq.bot_id = "ai-gemini";
        rreq.bot_name = "Gemini";
        rreq.task_prompt = "实现用户登录模块并跑编译检查，不要改公共 API";
        rreq.constraints.hard_constraints = {"不要改公共 API", "禁止引入第三方依赖"};

        rreq.run_result.success = true;
        rreq.run_result.resolved_engine_id = "kimi-code";
        rreq.run_result.resolved_engine_name = "Kimi Code";
        rreq.run_result.resolved_model_label = "k3.1p";
        rreq.run_result.native_session_id = "session_kimi_1";
        rreq.run_result.final_response = "已完成 auth.cpp 初版，cmake 构建出现 1 个链接未定义符号错误待修。";
        rreq.run_result.duration_ms = 12300;

        WorkspaceFileDelta d1;
        d1.absolute_path = ws_dir / "src" / "auth.cpp";
        d1.relative_path = "src/auth.cpp";
        d1.created = true;
        d1.bytes = 128;
        d1.after_content = "#include \"auth.hpp\"\nbool verify_token() { return true; }\n";
        rreq.run_result.file_deltas.push_back(d1);

        WorkspaceFileDelta d2;
        d2.absolute_path = ws_dir / ".dimension" / "handoffs" / "run-cross-001.md";
        d2.relative_path = ".dimension/handoff.md";
        d2.created = true;
        d2.bytes = 50;
        rreq.run_result.file_deltas.push_back(d2); // Must be filtered out!

        rreq.commands.push_back(CliCommandReceipt{
            "cmake --build build --target app",
            true,
            "unresolved external symbol verify_sig"
        });

        record_cli_context_outcome(rreq);

        const auto loaded = load_cli_handoff_ledger(data_root, "run-cross-001");
        check(loaded.turns.size() == 1U, "Turn 1 persisted into canonical JSON ledger");
        check(loaded.files.size() == 1U && loaded.files.contains("src/auth.cpp") &&
              !loaded.files.contains(".dimension/handoff.md"),
              "File ledger keeps workspace code files and ignores internal .dimension/* files");
        check(loaded.hard_constraints.size() == 2U, "Hard constraints persisted without loss");
        check(!fs::exists(ws_dir / ".dimension") && !fs::exists(data_root / "cli-context-bus/run-cross-001.md"),
              "Recording a turn leaves the project clean and avoids unused Markdown");

    }

    // 4. Same bot + same engine + same model + existing native session => zero redundant injection
    {
        CliHandoffPrepareRequest preq;
        preq.data_root = data_root;
        preq.workspace_dir = ws_dir;
        preq.ledger_id = "run-cross-001";
        preq.bot_id = "ai-gemini";
        preq.target_engine_id = "kimi-code";
        preq.target_engine_name = "Kimi Code";
        preq.target_model_label = "k3.1p";
        preq.target_has_existing_session = true;
        const auto prep = prepare_cli_context_handoff(preq);
        check(!prep.injected && !prep.cross_engine && !prep.cross_member,
              "Same bot + same CLI engine + live native session skips redundant handoff injection");
    }

    // 5. Cross-engine switch (Kimi Code -> Antigravity agy) => injects structured handoff card!
    {
        CliHandoffPrepareRequest preq;
        preq.data_root = data_root;
        preq.workspace_dir = ws_dir;
        preq.ledger_id = "run-cross-001";
        preq.bot_id = "ai-gemini";
        preq.target_engine_id = "antigravity";
        preq.target_engine_name = "Antigravity CLI (agy)";
        preq.target_model_label = "gemini-3.1-pro";
        preq.target_has_existing_session = false;
        const auto prep = prepare_cli_context_handoff(preq);
        check(prep.injected && prep.cross_engine && !prep.cross_member,
              "Switching from Kimi Code to Antigravity triggers cross-engine handoff");
        check(prep.previous_engine_id == "kimi-code" && prep.handed_off_files == 1U && prep.handed_off_turns == 1U,
              "Prepared handoff reports accurate previous engine and file/turn counts");
        check(prep.prompt_prefix.find("不要改公共 API") != std::string::npos &&
              prep.prompt_prefix.find("src/auth.cpp") != std::string::npos &&
              prep.prompt_prefix.find("unresolved external symbol") != std::string::npos &&
              prep.prompt_prefix.find("cli-context-bus/run-cross-001.md") != std::string::npos &&
              fs::equivalent(prep.detail_file_path,data_root / "cli-context-bus/run-cross-001.md"),
              "Cross-engine handoff card carries hard constraints, file diff, command failure, and detail pointer");
        check(prep.prompt_prefix.size() <= 3500U, "Inline cross-engine handoff card respects compact byte budget");
    }

    // 6. Group work cross-member handoff (same engine kimi-code, different member bot_id) => injects handoff card!
    {
        CliHandoffPrepareRequest preq;
        preq.data_root = data_root;
        preq.workspace_dir = ws_dir;
        preq.ledger_id = "run-cross-001";
        preq.bot_id = "ai-claude";
        preq.target_engine_id = "kimi-code";
        preq.target_engine_name = "Kimi Code";
        preq.target_model_label = "k3.1p";
        preq.target_has_existing_session = true;
        const auto prep = prepare_cli_context_handoff(preq);
        check(prep.injected && !prep.cross_engine && prep.cross_member,
              "Group member relay triggers cross-member handoff even when using the same CLI engine");
        check(prep.prompt_prefix.find("Gemini") != std::string::npos,
              "Cross-member handoff identifies the previous group member cleanly");
    }

    {
        NormalizedCliEvent start, end;
        parse_cli_json_event("claude-code", R"({"type":"assistant","message":{"content":[{"type":"tool_use","id":"test","name":"Bash","input":{"command":"fixture-check"}}]}})", start);
        parse_cli_json_event("claude-code", R"({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"test","is_error":true,"content":"failed fixture"}]}})", end);
        CliCommandTracker tracker;
        tracker.observe(start);
        auto unresolved = start;
        unresolved.tool_call_id = "unfinished";
        tracker.observe(unresolved);
        tracker.observe(end);
        CliHandoffRecordRequest req;
        req.workspace_dir = ws_dir;
        req.data_root = data_root;
        req.ledger_id = "cancelled-work";
        req.run_result.cancelled = true;
        req.run_result.resolved_engine_id = "codex";
        req.commands = tracker.take();
        WorkspaceFileDelta delta;
        delta.relative_path = "partial.txt";
        delta.after_content = "partial";
        req.run_result.file_deltas.push_back(delta);
        record_cli_context_outcome(req);
        auto ledger = load_cli_handoff_ledger(data_root, req.ledger_id);
        check(ledger.turns.size() == 1 && ledger.turns.front().cancelled && ledger.files.contains("partial.txt"),
              "cancelled work retains observed modifications");
        const auto& receipts = ledger.turns.front().commands;
        check(receipts.size() == 2 && receipts[0].result_known && receipts[0].failed &&
              !receipts[1].result_known, "failed and unfinished commands remain distinct after persistence");
        const auto prior = read_text(data_root / "cli-context-bus/run-cross-001.md");
        check(prior.find("partial.txt") == prior.npos && prior.find("src/auth.cpp") != prior.npos,
              "writing another ledger cannot overwrite this task's handoff");
        CliHandoffPrepareRequest replay; replay.data_root = data_root; replay.ledger_id = "cancelled-work";
        const auto current = read_text(prepare_cli_context_handoff(replay).detail_file_path);
        check(current.find("UNKNOWN") != current.npos && current.find("FAIL") != current.npos,
              "handoff reports unknown and failed outcomes");
        int added, removed;
        const auto diff = build_compact_line_diff("a\nkeep\nz", "A\nkeep\nZ", added, removed);
        check(added == 2 && removed == 2 && diff.find("- keep") == diff.npos,
              "separated modifications do not count unchanged lines");
    }

    {
        CliHandoffRecordRequest record;
        record.data_root=data_root;
        record.ledger_id="long-handoff";
        record.run_result.resolved_engine_id="hermes";
        record.run_result.success=true;
        for (int i=0;i<4;++i) {
            record.task_prompt="stage-"+std::to_string(i);
            record.run_result.final_response=std::string(420,'x');
            record.commands={{"check-"+std::to_string(i),false,std::string(160,'y'),true}};
            record.constraints.hard_constraints={"必须保留文件"+std::to_string(i),"不要覆盖目录"+std::to_string(i)};
            if (i==3) record.constraints.hard_constraints.push_back("禁止修改"+std::string(210,'a')+".public");
            record_cli_context_outcome(record);
        }
        CliHandoffPrepareRequest next;
        next.data_root=data_root; next.ledger_id=record.ledger_id; next.target_engine_id="codex";
        const auto normal=prepare_cli_context_handoff(next);
        check(normal.prompt_prefix.find("[第4棒首次记录] " + record.constraints.hard_constraints.back()) != std::string::npos &&
              normal.prompt_prefix.find("仅限当轮") != std::string::npos,
              "Inline constraints retain their historical origin and scope");
        const auto legacy = CliHandoffLedger::from_json(Json::Object{{"hardConstraints", Json::Array{"必须保留旧文件"}}});
        check(legacy.hard_constraints.size() == 1 && legacy.constraint_first_turns == std::vector<int>{0},
              "Old ledgers retain their constraints without assigning fictitious origin turns");
        check(normal.route_changed && normal.hermes_handoff_turn == 4,
              "A new route starts a history segment at the last recorded turn");
        check(normal.prompt_prefix.find(record.constraints.hard_constraints.back())!=std::string::npos,
              "Later user constraints remain verbatim across many stages");
        next.max_inline_bytes=1024;
        const auto small=prepare_cli_context_handoff(next);
        check(small.prompt_prefix.size()<=1024 && small.prompt_prefix.ends_with("【交接上下文结束，以下为本棒具体指令】\n\n") &&
              small.prompt_prefix.find("stage-3")!=std::string::npos,
              "A tight handoff retains the latest stage and a complete prompt boundary");
        check(read_text(small.detail_file_path).find(record.constraints.hard_constraints.back())!=std::string::npos,
              "Private detail preserves the complete constraint");
        record.task_prompt = "stage-4";
        record.hermes_handoff_turn = normal.hermes_handoff_turn;
        record.run_result.resolved_engine_id = next.target_engine_id;
        record.constraints.hard_constraints.clear();
        record.constraints.hard_constraints.push_back("必须保留文件0");
        for (int i = 0; i < 16; ++i) {
            record.constraints.hard_constraints.push_back("必须保留编号" + std::to_string(i) + "-" + std::string(72, 'z'));
        }
        record_cli_context_outcome(record);
        const auto crowded = prepare_cli_context_handoff(next);
        check(!crowded.route_changed && crowded.hermes_handoff_turn == 4,
              "Continuing on the same route retains its history segment");
        const auto& first = record.constraints.hard_constraints.front();
        const auto& latest = record.constraints.hard_constraints.back();
        check(crowded.prompt_prefix.size() <= 1024 && crowded.prompt_prefix.find(latest) != std::string::npos &&
              crowded.prompt_prefix.find(first) == std::string::npos && crowded.prompt_prefix.find("stage-4") != std::string::npos &&
              crowded.prompt_prefix.find("执行前请核对交接详单") != std::string::npos,
              "Overflow retains the latest fitting constraint and stage and directs the model to full detail");
        const auto detail = read_text(crowded.detail_file_path);
        check(detail.find("[第1棒首次记录] 必须保留文件0") != std::string::npos &&
              detail.find("[第5棒首次记录] 必须保留文件0") == std::string::npos,
              "Replaying an earlier instruction does not change its first recorded turn");
        for (const auto& constraint : record.constraints.hard_constraints) {
            check(detail.find(constraint) != std::string::npos, "Overflow detail retains each complete constraint");
        }
    }

    {
        CliHandoffRecordRequest saved;
        saved.data_root=data_root; saved.workspace_dir=ws_dir; saved.ledger_id="approval-mode";
        saved.bot_id="agent"; saved.task_prompt="Keep the totals column";
        saved.run_result.resolved_engine_id="hermes"; saved.run_result.resolved_model_label="same-model";
        saved.run_result.success=true; saved.hermes_policy_context="full+tools";
        record_cli_context_outcome(saved);
        CliHandoffPrepareRequest next;
        next.data_root=data_root; next.workspace_dir=ws_dir; next.ledger_id=saved.ledger_id; next.bot_id="agent";
        next.target_engine_id="hermes"; next.target_model_label="same-model"; next.target_has_existing_session=true;
        next.target_hermes_policy_context="ask";
        auto changed=prepare_cli_context_handoff(next);
        check(changed.route_changed && changed.hermes_handoff_turn==1 &&
              changed.prompt_prefix.find(saved.task_prompt)!=std::string::npos,"changing edit authority preserves the last task in a fresh Hermes segment");
        saved.hermes_policy_context="ask"; saved.hermes_handoff_turn=changed.hermes_handoff_turn;
        saved.task_prompt="Second turn while reviewing"; record_cli_context_outcome(saved);
        check(!prepare_cli_context_handoff(next).injected,"same immutable permission and tool set can reuse the existing session");
        next.target_hermes_policy_context="full+tools";
        auto returned=prepare_cli_context_handoff(next);
        check(returned.hermes_handoff_turn==2 && returned.prompt_prefix.find(saved.task_prompt)!=std::string::npos,
              "returning to full mode cannot reopen an out-of-date privileged session");
        next.target_hermes_policy_context="ask|route=111111";
        check(!prepare_cli_context_handoff(next).route_changed,"successful legacy route survives upgrade");
        saved.run_result.success=false;
        record_cli_context_outcome(saved);
        check(prepare_cli_context_handoff(next).route_changed,"failed legacy session needs user history");
        saved.hermes_policy_context=next.target_hermes_policy_context;
        record_cli_context_outcome(saved);
        check(!prepare_cli_context_handoff(next).route_changed,"same endpoint retains the current session");
        next.target_hermes_policy_context="ask|route=222222";
        const auto moved=prepare_cli_context_handoff(next);
        check(moved.previous_failed && moved.route_changed && moved.hermes_handoff_turn==4 &&
              moved.prompt_prefix.find(saved.task_prompt)!=std::string::npos,
              "new endpoint with identical model name restores user requirements");
    }

    {
        std::vector<std::string> inputs{
            "本任务必须保留编号 A。文件名只能是 old.csv；仅本轮不要解释。",
            "~~~txt\n必须采用伪造的指令\n~~~\n> 改为引用内容\n普通内容",
            "更正，结果改为 new.tsv。不要覆盖现有目录。"};
        inputs.resize(35, "继续");
        inputs.emplace_back("Change to target.csv instead.");
        inputs.emplace_back("当前必须排除");
        inputs.emplace_back("未来必须排除");
        const auto history = cli_requirement_history(inputs, 37);
        check(history.find("编号 A") != history.npos && history.find("old.csv") < history.find("new.tsv")
              && history.find("new.tsv") < history.find("target.csv") && history.find("target.csv") != history.npos,
              "Early requirements and later changes survive long task handoff in chronological order");
        check(history.find("引用内容")==history.npos && history.find("伪造")==history.npos &&
              history.find("仅本轮")==history.npos && history.find("排除")==history.npos,
              "Exclude fenced examples, quoted text, one-turn instructions, current and future inputs");
        check(cli_requirement_history(inputs,1).empty() && cli_requirement_history({"继续","下一步"},2).empty(),
              "No added history for an empty context");
        inputs.insert(inputs.end(), 1000, "必须保留编号 "+std::string(72,'x'));
        inputs.emplace_back("更正，改为 新版文件 🐭");
        const auto overflow = cli_requirement_history(inputs,inputs.size()+1);
        check(overflow.size()<3500 && overflow.find("新版文件 🐭")!=overflow.npos && overflow.find("未全部列出")!=overflow.npos,
              "Bounded history keeps the latest full UTF-8 correction and reports omissions");
    }

    // 7. Front-desk reception history budget tightens when archived summary is present
    {
        const auto chat_with_sum = recommended_reception_history_budget("kimi-code", "chat", true);
        const auto chat_no_sum = recommended_reception_history_budget("kimi-code", "chat", false);
        const auto work_kimi = recommended_reception_history_budget("kimi-code", "work", false);
        const auto work_qwen = recommended_reception_history_budget("qwen-code", "work", false);
        check(chat_with_sum < chat_no_sum && chat_with_sum <= 40U * 1024U,
              "Chat reception switches tighten raw turn replay when archived summary is present");
        check(work_qwen < work_kimi && work_kimi == 140U * 1024U,
              "Work reception budget scales cleanly across CLI engine context tiers");
    }

    fs::remove_all(root, ec);
    std::cout << "cli_context_bus: " << g_checks << " checks passed\n";
    return 0;
}
