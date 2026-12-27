#include "dimension/runs.hpp"
#include "../src/work_arithmetic_review.hpp"
#include "../src/work_calculations.hpp"
#include "../src/work_fault_example.hpp"
#include "../src/work_check_requirements.hpp"
#include "../src/work_test_outcome.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <mutex>
#include <set>
#include <stdexcept>
#include <thread>

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#endif

namespace {
using namespace dimension;
using namespace std::chrono_literals;

void check(bool condition, const char* expression, int line) {
    if (!condition) throw std::runtime_error("line " + std::to_string(line) + ": " + expression);
}
#define CHECK(expression) check(static_cast<bool>(expression), #expression, __LINE__)

void check_requests() {
    using namespace check_requirements;
    const auto required=[](std::string text) {
        Rules rules;rules.user(std::move(text));
        std::set<std::string> result;
        for(const auto& item:rules.requested)
            result.insert(item.dir.empty()?item.id:item.dir+"/"+item.id);
        return result;
    };
    using Names=std::set<std::string>;
    CHECK(required("运行 test 和 lint。")==Names({"test","lint"}));
    CHECK(required("在 billing 目录跑 test、lint 和 typecheck。")==Names({"billing/test","billing/lint","billing/typecheck"}));
    CHECK(required("Fix it. Run npm test and npm run lint in packages/api.")==Names({"packages/api/test","packages/api/lint"}));
    CHECK(required("执行项目测试。")==Names({"tests"}));
    CHECK(required("Please run the tests.").contains("tests"));
    CHECK(required("Run tests and lint.").contains("tests"));
    CHECK(required("Run npm test, lint, and build.").size()==3);
    CHECK(required("只跑 test，先别跑 lint。")==Names({"test"}));
    CHECK(required("先运行 test 但不要运行 lint。")==Names({"test"}));
    CHECK(required("Run npm test but do not run lint.").size()==1);
    CHECK(required("Run cargo test and cargo check.").size()==2);
    CHECK(required("请执行 pytest。")==Names({"pytest"}));
    CHECK(required("请在 docs 目录跑一遍测试。")==Names({"docs/tests"}));
    CHECK(required("不要跳过项目测试。")==Names({"tests"}));
    CHECK(required("Don't skip the tests.").contains("tests"));
    CHECK(required("Run test in 5 seconds.").contains("test"));
    CHECK(required("请在 2 秒内执行 test。")==Names({"test"}));
    CHECK(required("修复后运行测试，告诉我应该执行哪些检查。")==Names({"tests"}));
    CHECK(required("请在 123 目录执行 test。")==Names({"123/test"}));
    CHECK(required("请在 docs 目录执行 test。").contains("docs/test"));
    CHECK(required("在 main.cjs 中实现三倍计算并执行项目测试。")==Names({"tests"}));
    CHECK(required("Fix it in src/ui.ts and run tests.").contains("tests"));
    CHECK(required("Fix it in src/ui.ts and run tests in docs.").contains("docs/tests"));
    CHECK(required("在 docs 中执行项目测试。")==Names({"docs/tests"}));
    CHECK(required("在 docs/v1.0 目录执行 test。")==Names({"docs/v1.0/test"}));
    for(const auto* text:{"禁止运行测试。","不要执行任何测试。","测试不要跑。","Never run the tests."}) {
        Rules skip;skip.user(text);
        CHECK(skip.requested.empty() && skip.cancelled("test",".") && skip.cancelled("pytest","src"));
    }
    for(const auto* text:{"Tests passed in 0.13s.","Tests passed in 150ms.","Tests passed in 4 seconds.",
                         "All tests passed in total.","npm test passed in 1.5 seconds."}) {
        Rules status;status.summary(text);
        CHECK(!status.claims.empty() && status.claims[0].dir.empty());
    }
    for(const auto* task:{"等我确认再运行 test。","先告诉我如何运行 test，别执行。","告诉我 test 怎么执行。",
        "请只给出运行测试的命令。","给 README 补充运行测试的说明。","不要运行任何测试。","运行 test 或 lint 任选其一。",
        "解释这段日志：运行 test 失败。","昨天执行测试的日志","测试由我自己运行。","修文档，示例是执行测试。",
        "Run tests if available.","Show me how to run tests.","给我运行测试的步骤。","告诉我应该执行哪些测试。",
        "Add npm run lint to the README.","Do not run tests.",
        "Do I need to run tests?","Run lint or test, whichever is quicker.","Do not edit the run.test.js file.",
        "I ran npm test already. Review the results.","Please document the command to run tests.",
        "I will run the tests.","Explain the results of npm run lint.","Fix the script named test.cjs."})CHECK(required(task).empty());
    Rules rules;
    rules.user("执行 test 和 lint。");
    rules.user("暂时不要跑 lint，只保留 test 的结果。");
    CHECK(!rules.cancelled("test",".")&&rules.cancelled("lint",".")&&rules.requested.size()==1);
    rules.user("现在请运行 lint。");
    CHECK(!rules.cancelled("lint",".")&&rules.requested.size()==2);
    Rules stop;
    stop.user("不要执行项目测试。");
    CHECK(stop.cancelled("pytest","src") && stop.cancelled("test",".") && !stop.cancelled("lint","."));
    for(const auto* summary:{"我没有运行测试。","测试未通过。","报告中提到“test 通过”。","建议接下来执行测试。","下一步运行测试。",
        "可使用 npm run lint。","Yesterday the tests passed.","We did not run tests.","We did not run a passing test.",
        "The tests should pass.","Tests are not passing.","No tests passed.","No tests were run."}) {
        Rules r;r.summary(summary);CHECK(r.claims.empty());
    }
    for(const auto* claim:{"项目测试全部通过。","test 和 lint 均通过。","All tests passed.","Lint passed.","Tests: 4 passed.","npm test 通过。"}) {
        Rules r;r.summary(claim);CHECK(!r.claims.empty());
    }
    const auto terminal=[](std::string body) {
        const Json args=Json::Object{{"command",std::move(body)}};
        return check_identity::script(check_identity::literal_command("host_exec",args));
    };
    CHECK(terminal("npm  run   lint")=="lint" && terminal("node --test")=="node-test");
    for(const auto* cmd:{"echo npm test","npm test; exit 0","npm test | echo","npm test && echo ok","npm run lint --if-present",
                         "npm test -- --help","test","npm test\nwhoami","node -e 1"})CHECK(terminal(cmd).empty());
    const auto outcome=[](std::string s){return TestRunSummary(Json::Object{{"stdout",s}}).invalid();};
    CHECK(check_requirements::Group::parse("unittest-2-of-3").total==3);
    CHECK(check_requirements::Group::parse("node-test-7-of-7").index==7);
    for(auto id:{"unittest-0-of-2","node-test-4-of-3","node-test-old","unittest-mock","unittest-2-of-2-extra"})
        CHECK(!check_requirements::Group::parse(id).total && !suite(id));
    const std::string bar=std::string(70,'-')+"\r\n";
    CHECK(outcome(bar+"Ran 1 test in 0.001s\r\n\r\nOK (skipped=1)\r\n"));
    CHECK(outcome(bar+"Ran 0 tests in 0.000s\n\nOK"));
    CHECK(!outcome(bar+"Ran 2 tests in 0.002s\n\nOK (skipped=1)"));
    CHECK(!outcome("Ran 1 test in 0.001s\n\nOK (skipped=1)"));
    CHECK(!outcome(bar+"Ran 1 test in 0.001s\n\nOK (skipped=2)"));
    CHECK(!outcome(bar+"Ran 1 test in 0.001s\n\nOK (skipped=)"));
    CHECK(outcome("==== 2 skipped, 1 warning in 0.23s ====\n"));
    CHECK(!outcome("1 passed, 1 skipped in 1.2s\n"));
    CHECK(!outcome("one test skipped\n# tests 0\n"));
    CHECK(!outcome("# tests 2\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n"));
    CHECK(outcome("ℹ tests 1\r\nℹ suites 0\r\nℹ pass 0\r\nℹ fail 0\r\nℹ cancelled 0\r\nℹ skipped 1\r\nℹ todo 0\r\n"));
    CHECK(outcome("# tests 0\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0"));
    CHECK(!outcome("# tests 6\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0"));
}

struct Gate {
    std::mutex mutex;
    std::condition_variable_any condition;
    int entered = 0;
    bool released = false;
    void arrive() { std::unique_lock lock(mutex); ++entered; condition.notify_all(); }
    bool wait(std::stop_token stop = {}) {
        std::unique_lock lock(mutex);
        return condition.wait_for(lock, stop, 5s, [&] { return released; });
    }
    void expect(int count) {
        std::unique_lock lock(mutex);
        CHECK(condition.wait_for(lock, 5s, [&] { return entered >= count; }));
    }
    void release() { std::unique_lock lock(mutex); released = true; condition.notify_all(); }
};

RunOptions chat_options() { RunOptions options; options.require_verified_finish = false; return options; }
ModelReply text_reply(std::string text) { return {std::move(text), {}, 10, 20}; }
ModelReply tool_reply(std::vector<ToolCall> calls) { return {"", std::move(calls), 10, 20}; }
ToolCall finish_call(std::string id = "finish") {
    return {std::move(id), "task_finish", R"({"summary":"Verified delivery","artifacts":["artifact:test"],"verification":"read-back passed"})"};
}
RunCallbacks base_callbacks() {
    RunCallbacks callbacks;
    callbacks.configuration = [](const RunExecutionContext& context) {
        ModelConfig config; config.model = context.bot_id; return config;
    };
    callbacks.tools = [](const RunExecutionContext&) {
        return std::vector<ModelTool>{{"write_artifact", "Write a fixture artifact", Json::Object{{"type", "object"}}},
                                      {"read_artifact", "Read a fixture artifact", Json::Object{{"type", "object"}}}};
    };
    return callbacks;
}

std::string status(const Json& run) { return run.at("status").as_string(); }
Json settled(RunService& service, const std::string& id) {
    const auto deadline = std::chrono::steady_clock::now() + 8s;
    std::uint64_t cursor = 0;
    while (std::chrono::steady_clock::now() < deadline) {
        auto run = service.brief_json(id);
        if (run.at("terminal").as_bool() && !run.at("executing").as_bool()) return run;
        const auto page = service.wait_events(id, cursor, 100ms);
        cursor = static_cast<std::uint64_t>(page.at("after").as_number());
        if (run.at("terminal").as_bool()) std::this_thread::sleep_for(1ms);
    }
    throw std::runtime_error("Run did not settle: " + id);
}

std::vector<Json> all_events(RunService& service, const std::string& id) {
    std::vector<Json> events;
    std::uint64_t after = 0;
    for (;;) {
        const auto page = service.events_after(id, after, 17);
        for (const auto& event : page.at("events").as_array()) {
            CHECK(event.at("seq").as_number() > static_cast<double>(after));
            after = static_cast<std::uint64_t>(event.at("seq").as_number());
            events.push_back(event);
        }
        if (after == static_cast<std::uint64_t>(page.at("latest").as_number())) break;
        CHECK(!page.at("events").as_array().empty());
    }
    return events;
}

void assert_pairs(const std::vector<ModelMessage>& messages) {
    std::set<std::string> pending;
    for (const auto& message : messages) {
        if (message.role == "tool") { CHECK(pending.erase(message.tool_call_id) == 1); continue; }
        CHECK(pending.empty());
        for (const auto& call : message.tool_calls) CHECK(pending.insert(call.id).second);
    }
    CHECK(pending.empty());
}

void steering_and_idempotency(const std::filesystem::path& root) {
    Gate calls;
    auto callbacks = base_callbacks();
    std::mutex observed_mutex;
    std::vector<ModelMessage> observed;
    RunService* read_service = nullptr;
    std::string read_id;
    std::atomic<int> cancellation_callbacks = 0;
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages,
                           const std::vector<ModelTool>&, ModelChunk chunk, std::stop_token stop) {
        std::stop_callback readable_stop(stop, [&] {
            CHECK(read_service->get(read_id).at("id").as_string() == read_id);
            ++cancellation_callbacks;
        });
        calls.arrive();
        if (!calls.wait(stop) || stop.stop_requested()) throw std::runtime_error("stopped");
        { std::unique_lock lock(observed_mutex); observed = messages; }
        chunk("thinking", "separate analysis"); chunk("text", "visible answer");
        return text_reply("visible answer");
    };
    RunService service(root, callbacks, chat_options());
    read_service = &service;
    const auto run = service.submit("bot", "group", "initial", "request-0");
    read_id = run.run_id;
    calls.expect(1);
    for (int i = 1; i <= 12; ++i) {
        const auto steered = service.submit("bot", "group", "supplement-" + std::to_string(i), "request-" + std::to_string(i));
        CHECK(steered.run_id == run.run_id); CHECK(steered.steered); CHECK(!steered.created);
    }
    const auto duplicate = service.submit("bot", "group", "must not append", "request-12");
    CHECK(duplicate.duplicate); CHECK(duplicate.run_id == run.run_id);
    calls.release();
    CHECK(status(settled(service, run.run_id)) == "completed");
    const auto full = service.get(run.run_id);
    CHECK(full.at("inputs").as_array().size() == 13);
    std::string joined;
    for (const auto& message : observed) joined += message.content + '\n';
    CHECK(joined.find("supplement-12") != std::string::npos);
    CHECK(joined.find("supplement-1\n") != std::string::npos);
    CHECK(joined.find("separate analysis") == std::string::npos);
    bool text = false, thinking = false;
    for (const auto& event : all_events(service, run.run_id)) {
        text |= event.at("type").as_string() == "model_text_delta";
        thinking |= event.at("type").as_string() == "model_thinking_delta";
    }
    CHECK(text && thinking);
    CHECK(cancellation_callbacks > 0);
    CHECK(service.submit("bot", "group", "different", "request-0").duplicate);
}

void cancel_blocks_returned_tools(const std::filesystem::path& root) {
    Gate model;
    std::atomic<int> tools = 0;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token stop) {
        model.arrive(); model.wait(stop);
        return tool_reply({{"late", "write_artifact", "{}"}});
    };
    callbacks.execute_tool = [&](const auto&, const auto&, auto) { ++tools; return ToolExecution{"bad"}; };
    RunService service(root, callbacks);
    const auto run = service.submit("bot", "group", "cancel task", "cancel-request");
    model.expect(1);
    CHECK(status(service.cancel(run.run_id)) == "cancelled");
    CHECK(status(settled(service, run.run_id)) == "cancelled");
    CHECK(tools == 0);
    CHECK(service.cancel(run.run_id).at("status").as_string() == "cancelled");
    bool terminal_seen = false;
    for (const auto& event : all_events(service, run.run_id)) {
        if (event.at("status").as_string() == "cancelled") terminal_seen = true;
        if (terminal_seen) CHECK(event.at("status").as_string() == "cancelled");
    }
}

void cancel_during_tool_batch(const std::filesystem::path& root) {
    Gate tool;
    std::atomic<int> tools = 0;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token) {
        return tool_reply({{"one", "write_artifact", "{\"n\":1}"}, {"two", "write_artifact", "{\"n\":2}"}});
    };
    callbacks.execute_tool = [&](const auto&, const auto&, std::stop_token stop) {
        ++tools; tool.arrive(); tool.wait(stop);
        return ToolExecution{"artifact created before cancellation", false, {}, {"artifact:test"}, "read-back passed"};
    };
    RunService service(root, callbacks);
    const auto run = service.submit("bot", "group", "cancel batch", "batch");
    tool.expect(1); service.cancel(run.run_id);
    CHECK(status(settled(service, run.run_id)) == "cancelled"); CHECK(tools == 1);
    const auto full = service.get(run.run_id);
    CHECK(full.at("tools").as_array().size() == 1);
    CHECK(full.at("artifacts").as_array().size() == 1);
    std::vector<ModelMessage> messages;
    for (const auto& message : full.at("messages").as_array()) {
        ModelMessage item{message.at("role").as_string(), message.at("content").as_string()};
        item.tool_call_id = message.at("tool_call_id").as_string();
        for (const auto& call : message.at("tool_calls").as_array()) item.tool_calls.push_back({call.at("id").as_string(), call.at("name").as_string(), call.at("arguments").as_string()});
        messages.push_back(item);
    }
    assert_pairs(messages);
}

void solo_cli_before_model(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    callbacks.direct_cli = [](const auto&) { return true; };
    callbacks.tools = [](const auto&) {
        return std::vector<ModelTool>{{"dispatch_native_cli", "CLI", Json::Object{{"type", "object"}}}};
    };
    std::atomic<int> executions = 0, interpretations = 0;
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        CHECK(call.name == "dispatch_native_cli");
        CHECK(Json::parse(call.arguments).at("inputCount").as_number() == 1);
        CHECK(interpretations == 0);
        ++executions;
        return ToolExecution{"created", false, {}, {"artifact:test"}, "read-back passed"};
    };
    callbacks.model = [&](const auto&, const auto& messages, const auto& tools, ModelChunk, auto) {
        CHECK(executions == 1);
        CHECK(messages.back().role == "tool");
        CHECK(tools.size() == 1 && tools.front().name == "task_finish");
        ++interpretations;
        return tool_reply({finish_call()});
    };
    RunService service(root, callbacks);
    const std::string text = "Preserve x || y exactly.";
    const auto id = service.submit("bot", "", text, "direct").run_id;
    CHECK(status(settled(service, id)) == "completed");
    CHECK(service.cli_input(id, 1) == text);
    CHECK(executions == 1 && interpretations == 1);

    callbacks.execute_tool = [](const auto&, const auto&, auto) {
        return ToolExecution{"provider unavailable", true};
    };
    callbacks.model = [](const auto&, const auto& messages, const auto& tools, ModelChunk, auto) {
        CHECK(tools.empty() && messages.back().role == "tool");
        return text_reply("Provider unavailable, no delivery.");
    };
    RunService failing(root / "failed", callbacks);
    const auto failed = settled(failing, failing.submit("bot", "", text, "failure").run_id);
    CHECK(status(failed) == "failed");
    CHECK(failed.at("error").as_string() == "Provider unavailable, no delivery.");
}

void reviewed_cli_text(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    callbacks.passthrough_cli = [](const auto&) { return true; };
    callbacks.tools = [](const auto&) {
        return std::vector<ModelTool>{{"dispatch_native_cli", "CLI", Json::Object{{"type","object"}}}};
    };
    std::atomic<int> api_calls = 0;
    callbacks.model = [&](const auto&, const auto&, const auto&, ModelChunk, auto) {
        ++api_calls; return text_reply("unexpected API rewrite");
    };
    const std::string raw = "  first line\n\n    sample()\n";
    callbacks.execute_tool = [&](const ToolCall&, const auto&, auto) {
        return ToolExecution{Json(Json::Object{{"response",raw}}).dump(),false,{},{},"exit=0"};
    };
    RunService service(root, callbacks);
    const auto id = service.submit("bot", "", "  first  ", "raw-start", false, {}, {}, true).run_id;
    CHECK(settled(service,id).at("response").as_string() == raw);
    service.resume(id, "raw-resume", "  second\n  ");
    CHECK(settled(service,id).at("response").as_string() == raw);
    CHECK(service.cli_input(id,2,true) == "  second\n  ");
    CHECK(api_calls == 0);
}

void hermes_steer_waits_for_stop(const std::filesystem::path& root, bool confirmed, bool never_submitted = false) {
    Gate first;
    std::atomic<int> calls = 0;
    auto callbacks = base_callbacks();
    callbacks.passthrough_cli = [](const auto&) { return true; };
    callbacks.interrupt_tool_on_steer = [](auto name) { return name == "dispatch_native_cli"; };
    callbacks.tools = [](const auto&) {
        return std::vector<ModelTool>{{"dispatch_native_cli", "CLI", Json::Object{{"type","object"}}}};
    };
    callbacks.execute_tool = [&](const ToolCall&, const auto&, std::stop_token stop) {
        if (++calls == 1) {
            first.arrive();
            CHECK(first.wait());
            CHECK(stop.stop_requested());
            ToolExecution result{"stopped", true, Json::Object{{"hermesStopUnconfirmed", !confirmed},
                {"hermesNeverSubmitted", never_submitted}, {"no_side_effects", never_submitted}}};
            if (!confirmed) result.pause_reason = "hermes_stop_unconfirmed";
            return result;
        }
        return ToolExecution{R"({"response":"continued"})", false, {}, {}, "exit=0"};
    };
    RunService service(root, callbacks);
    const auto id = service.submit("bot", "", "First CLI input", "first").run_id;
    first.expect(1);
    CHECK(service.steer(id, "Continue with the new input", "steer").steered);
    CHECK(!service.wait_for_hermes_stop(id, "steer", 15ms));
    CHECK(calls == 1);
    first.release();
    CHECK(service.wait_for_hermes_stop(id, "steer", 5s) == confirmed);
    const auto done = settled(service, id);
    CHECK(status(done) == (confirmed ? "completed" : "interrupted"));
    CHECK(calls == (confirmed ? 2 : 1));
    const auto pending = service.cli_pending_input(id, 2);
    CHECK(pending.ends_with("Continue with the new input"));
    CHECK(pending.starts_with("First CLI input") == never_submitted);
}

void hermes_steer_merges_pending_corrections(const std::filesystem::path& root) {
    Gate first;
    std::atomic<int> calls = 0;
    RunService* service = nullptr;
    auto callbacks = base_callbacks();
    callbacks.passthrough_cli = [](const auto&) { return true; };
    callbacks.interrupt_tool_on_steer = [](auto name) { return name == "dispatch_native_cli"; };
    callbacks.tools = [](const auto&) {
        return std::vector<ModelTool>{{"dispatch_native_cli", "CLI", Json::Object{{"type","object"}}}};
    };
    callbacks.execute_tool = [&](const ToolCall& call, const RunExecutionContext& ctx, std::stop_token stop) {
        if (++calls == 1) {
            first.arrive();
            CHECK(first.wait());
            CHECK(stop.stop_requested());
            return ToolExecution{"stopped after an admitted turn", true};
        }
        CHECK(call.id == "cli-input-3");
        const auto pending = service->cli_pending_input(ctx.run_id, 3);
        CHECK(pending.starts_with("Use JSON"));
        CHECK(pending.ends_with("Save as final.json"));
        CHECK(pending.find("First CLI input") == pending.npos);
        return ToolExecution{R"({"response":"continued"})", false, {}, {"final.json"}, "exit=0"};
    };
    RunService runs(root, callbacks);
    service = &runs;
    const auto id = runs.submit("bot", "", "First CLI input", "first").run_id;
    first.expect(1);
    CHECK(runs.steer(id, "Use JSON", "format").steered);
    CHECK(runs.steer(id, "Save as final.json", "path").steered);
    CHECK(!runs.wait_for_hermes_stop(id, "path", 15ms));
    first.release();
    CHECK(runs.wait_for_hermes_stop(id, "path", 5s));
    CHECK(status(settled(runs, id)) == "completed");
    CHECK(calls == 2);
    CHECK(runs.input_texts(id).size() == 3);
    const auto history = runs.failed_delivery_history(id,3);
    CHECK(history.find("First CLI input") < history.find("Use JSON"));
    CHECK(history.find("Use JSON") != history.npos);
    CHECK(history.find("Save as final.json") == history.npos);
}

void direct_cli_stop_waits_for_receipt(const std::filesystem::path& root, bool confirmed) {
    Gate cli;
    std::atomic<int> calls = 0;
    auto callbacks = base_callbacks();
    callbacks.passthrough_cli = [](const auto&) { return true; };
    callbacks.interrupt_tool_on_steer = [](auto name) { return name == "dispatch_native_cli"; };
    callbacks.tools = [](const auto&) {
        return std::vector<ModelTool>{{"dispatch_native_cli", "CLI", Json::Object{{"type","object"}}}};
    };
    callbacks.execute_tool = [&](const ToolCall&, const auto&, std::stop_token stop) {
        ++calls;
        cli.arrive();
        CHECK(cli.wait());
        CHECK(stop.stop_requested());
        return ToolExecution{"CLI process has closed", true, Json::Object{{"hermesStopUnconfirmed", !confirmed}}};
    };
    RunService service(root / "live", callbacks);
    const auto id = service.submit("bot", "", "First CLI input", "first").run_id;
    cli.expect(1);
    const auto pending = service.cancel(id);
    CHECK(status(pending) == "stopping");
    CHECK(!pending.at("terminal").as_bool());
    CHECK(pending.at("executing").as_bool());
    CHECK(status(service.cancel(id)) == "stopping");
    CHECK(!service.wait_until_terminal(id, 15ms, {}));
    bool rejected = false;
    try { service.steer(id,"No further changes","while-stopping"); }
    catch (const std::invalid_argument&) { rejected = true; }
    CHECK(rejected);
    const auto saved = root / "recovered" / "runs";
    std::filesystem::create_directories(saved);
    std::filesystem::copy(root / "live" / "runs" / id, saved / id, std::filesystem::copy_options::recursive);
    RunService recovered(root / "recovered", callbacks);
    const auto after_restart = recovered.brief_json(id);
    CHECK(status(after_restart) == "interrupted");
    CHECK(after_restart.at("error").as_string().starts_with("hermes_stop_unconfirmed:"));
    cli.release();
    const auto done = settled(service,id);
    CHECK(status(done) == (confirmed ? "cancelled" : "interrupted"));
    if (!confirmed) CHECK(done.at("error").as_string().starts_with("hermes_stop_unconfirmed:"));
    CHECK(calls == 1);
}

void failed_delivery_reopen(const std::filesystem::path& root) {
    auto cb = base_callbacks();
    cb.passthrough_cli = [](const auto&) { return true; };
    cb.tools = [](const auto&) {
        return std::vector<ModelTool>{{"dispatch_native_cli","CLI",Json::Object{{"type","object"}}}};
    };
    cb.execute_tool = [](const ToolCall&,const RunExecutionContext&,std::stop_token) {
        return ToolExecution{R"({"error":"HTTP 402"})",true};
    };
    std::string id;
    {
        RunService service(root,cb);
        id = service.submit("bot","","original secret " + std::string(16500,'x'),"first").run_id;
        CHECK(status(settled(service,id))=="failed");
        service.resume(id,"second","new target");
        CHECK(status(settled(service,id))=="failed");
        service.resume(id,"control","synthetic recovery",{},0,false,0,2);
        CHECK(status(settled(service,id))=="failed");
        service.resume(id,"fourth","latest prompt");
        CHECK(status(settled(service,id))=="failed");
    }
    RunService reopened(root,cb);
    const auto history = reopened.failed_delivery_history(id,4);
    CHECK(history.find("new target")!=history.npos);
    CHECK(history.find("synthetic recovery")==history.npos);
    CHECK(history.find("original secret")==history.npos);
    CHECK(history.find("latest prompt")==history.npos);
    CHECK(history.size()<1024);
}

void cli_receipt_delivery(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    callbacks.direct_cli = [](const auto&) { return true; };
    callbacks.tools = [](const auto&) {
        return std::vector<ModelTool>{{"dispatch_native_cli", "CLI", Json::Object{{"type", "object"}}}};
    };
    int dispatches = 0;
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        CHECK(call.name == "dispatch_native_cli");
        ++dispatches;
        return ToolExecution{R"({"response":"Raw verified report"})", false, {},
            dispatches == 1 ? std::vector<std::string>{"result.txt"} : std::vector<std::string>{}, "exit=0"};
    };
    callbacks.model = [&](const auto&, const auto&, const auto&, ModelChunk, auto) -> ModelReply {
        switch (dispatches) {
        case 1: return tool_reply({{"finish", "task_finish", R"({"summary":"Created result.txt","evidenceCallIds":[]})"}});
        case 2: return text_reply("One test passed");
        case 3: throw std::runtime_error("Summary provider unavailable");
        case 4: return tool_reply({{"unexpected", "write_file", "{}"}});
        case 5: return text_reply("");
        default: return text_reply("Done");
        }
    };
    RunService service(root, callbacks);
    const auto id = service.submit("bot", "", "create result.txt", "first").run_id;
    CHECK(settled(service, id).at("response").as_string() == "Created result.txt");
    for (int turn = 2; turn <= 5; ++turn) {
        service.resume(id, "retest-" + std::to_string(turn), "Only rerun the earlier test");
        const auto done = settled(service, id);
        CHECK(status(done) == "completed");
        CHECK(done.at("response").as_string().find(turn == 2 ? "One test passed" : "Raw verified report") != std::string::npos);
        CHECK(dispatches == turn);
    }
    service.resume(id, "missing", "create missing.txt");
    const auto denied = settled(service, id);
    CHECK(status(denied) == "interrupted");
    CHECK(denied.at("error").as_string().find("missing_requested_artifact") != std::string::npos);
    CHECK(dispatches == 6);
    service.resume(id, "continue", "Continue");
    CHECK(status(settled(service, id)) == "interrupted");
    CHECK(dispatches == 7);
    const auto history = service.failed_delivery_history(id,7);
    CHECK(history.find("create missing.txt") != history.npos);
    CHECK(history.find("Only rerun") == history.npos);
}

void work_selected_skill_notes(const std::filesystem::path& root, bool compact=false) {
    auto callbacks=base_callbacks();
    RunOptions options;
    options.enable_parallel_readonly_tools=true;
    callbacks.is_read_only_tool=[](auto){return true;};
    callbacks.tools=[](const auto&) {
        return std::vector<ModelTool>{{"read_harness_skill","Read a skill",Json::Object{}},
            {"read_file","Read a file",Json::Object{}},
            {"verify_file","Verify a file",Json::Object{}}};
    };
    callbacks.execute_tool=[](const ToolCall& call,const auto&,auto) {
        if (call.name=="verify_file") return ToolExecution{"verified",false,{},{"artifact:test"},"read-back passed"};
        if (call.name=="read_file") return ToolExecution{"read back contents",false};
        CHECK(call.name=="read_harness_skill");
        const auto args=Json::parse(call.arguments);
        auto info=args;
        info["content"]=call.id=="page" ? "Other content" :
            "not a delivery rule\nFinal answer should mention "+call.id+"\nOther content";
        if (info.at("resource").as_string()=="SKILL.md") {
            if (call.id=="guide") info["content"]="Check report.md";
            info["offset"]=0;
            info["totalChars"]=static_cast<double>(info.at("content").as_string().size());
            info["nextOffset"]=Json{};
            info["sha256"]=std::string(64,call.id=="guide"?'a':'b');
        }
        return ToolExecution{Json(Json::Object{{"ok",true},{"skills",Json::Array{info}}}).dump(),false};
    };
    const std::string input="使用技能 `codex:example`。\r\n使用技能 `dimension:demo`。\n检查项目";
    int step=0, summaries=0;
    std::string remembered;
    if (compact) {
        callbacks.compaction_limits=[](const auto&,const auto&){
            WorkCompactionLimits lim;
            lim.context_tokens=32768; lim.output_tokens=8192; lim.buffer_tokens=12288;
            lim.summary_output_tokens=2048;
            return lim;
        };
        callbacks.compaction_model=[&](const auto&,const auto& messages,const auto&,ModelChunk,auto) {
            ++summaries;
            for (const auto& m:messages) CHECK(m.content.find("selectedSkillNotes")==std::string::npos);
            return text_reply("Historical record without the requested output fields.");
        };
    }
    const auto batch=[&](std::vector<ToolCall> calls) {
        auto reply=tool_reply(std::move(calls));
        if (compact && step<=3) reply.text.assign(28000,'a');
        return reply;
    };
    callbacks.model=[&](const auto&,const auto& messages,const auto& tools,ModelChunk,auto) {
        assert_pairs(messages);
        ++step;
        const auto f=std::find_if(tools.begin(),tools.end(),[](const auto& t){return t.name=="task_finish";});
        CHECK(f!=tools.end());
        CHECK(f->parameters.at("properties").find("artifacts") && f->parameters.at("properties").find("verification"));
        CHECK(f->description.find("Copy evidenceCallIds")!=std::string::npos);
        const auto& field=f->parameters.at("properties").at("summary");
        CHECK((field.find("description")!=nullptr)==(step<=4));
        if (step==1) {
            CHECK(messages.back().content==input);
            return batch({
                {"guide","read_harness_skill",R"({"skillId":"codex:example","resource":"SKILL.md"})"},
                {"old","read_harness_skill",R"({"skillId":"codex:example","resource":"report.md"})"},
                {"ignored","read_harness_skill",R"({"skillId":"codex:elsewhere","resource":"report.md"})"},
                {"script","read_harness_skill",R"({"skillId":"codex:example","resource":"helper.py"})"},
                {"fresh","read_harness_skill",R"({"skillId":"codex:example","resource":"report.md","sha256":"same"})"},
                {"page","read_harness_skill",R"({"skillId":"codex:example","resource":"report.md","sha256":"same","offset":58})"},
                {"extra","read_harness_skill",R"({"skillId":"dimension:demo","resource":"SKILL.md"})"}});
        }
        int count=0;
        for (const auto& m:messages) if (m.content.find("selectedSkillNotes")!=std::string::npos) {
            const auto expected=compact && step==4 ? "next3" : "last";
            CHECK(m.role=="tool" && m.tool_call_id==expected);
            const auto obj=Json::parse(m.content);
            CHECK(obj.at("evidenceCallId").as_string()==expected);
            CHECK(obj.at("result").as_string()=="verified");
            const auto& notes=obj.at("selectedSkillNotes").at("references").as_array();
            CHECK(notes.size()==2);
            CHECK(notes[0].at("excerpt").as_string()=="Final answer should mention extra");
            CHECK(notes[1].at("excerpt").as_string()=="Final answer should mention fresh");
            if (remembered.empty()) remembered=m.content;
            if (!compact) CHECK(m.content==remembered);
            ++count;
        }
        CHECK(count==((step==3 || step==4)?1:0));
        if (step==2) return batch({{"early","verify_file",R"({"path":"x"})"},{"last","verify_file",R"({"path":"y"})"},
                                          {"read-back","read_file",R"({"path":"y"})"}});
        if (step==3 || step==5) return batch({{"next"+std::to_string(step),"verify_file",R"({"path":"z"})"}});
        return tool_reply({finish_call("done"+std::to_string(step))});
    };
    RunService service(root,callbacks,options);
    const auto id=service.submit("bot","",input,"pick").run_id;
    CHECK(status(settled(service,id))=="completed");
    CHECK(step==4 && !remembered.empty());
    if (compact) CHECK(summaries==2);
    CHECK(service.get(id).dump().find("selectedSkillNotes")==std::string::npos);
    service.resume(id,"drop","这次不再使用之前的技能，重新检查。");
    CHECK(status(settled(service,id))=="completed");
    CHECK(step==6);
    CHECK(service.get(id).dump().find("selectedSkillNotes")==std::string::npos);
}

void selected_skill_format_review(const std::filesystem::path& root) {
    int index=0;
    const auto scenario=[&](std::string guide,std::string user,std::string initial,
                            std::string revised,bool expect_review,std::string_view variant="chat") {
        auto callbacks=base_callbacks();
        if (variant!="chat") callbacks.configuration=[](const auto&) {
            ModelConfig config;
            config.protocol="deepseek-messages";
            config.model="deepseek-flash";
            return config;
        };
        callbacks.tools=[](const auto&) {
            return std::vector<ModelTool>{{"read_harness_skill","Read a skill",Json::Object{}},
                {"write_file","Write a file",Json::Object{}},
                {"verify_file","Verify a file",Json::Object{}}};
        };
        int executed=0, step=0;
        std::string prefix;
        callbacks.is_read_only_tool=[](auto name){return name!="write_file";};
        callbacks.execute_tool=[&](const ToolCall& call,const auto&,auto) {
            ++executed;
            if (call.name=="verify_file") return ToolExecution{"verified",false,{},{"artifact:test"},"read-back passed"};
            CHECK(call.name=="read_harness_skill");
            const auto page=Json::Object{{"skillId","codex:example"},{"resource","SKILL.md"},
                {"content",guide},{"sha256",std::string(64,'a')},{"offset",0},{"nextOffset",Json{}},
                {"totalChars",static_cast<double>(std::count_if(guide.begin(),guide.end(),
                    [](unsigned char c){return (c&0xc0)!=0x80;}))}};
            return ToolExecution{Json(Json::Object{{"ok",true},{"skills",Json::Array{page}}}).dump(),false};
        };
        callbacks.model=[&](const auto&,const auto& messages,const auto& tools,ModelChunk,auto) {
            assert_pairs(messages);
            ++step;
            if (step==1) return tool_reply({{"skill","read_harness_skill",R"({"skillId":"codex:example"})"}});
            if (step==2) return tool_reply({{"proof","verify_file",R"({"path":"release.txt"})"}});
            CHECK(step==3 || (step==4 && expect_review));
            std::string catalog;
            for (const auto& t:tools) catalog+=t.name+t.description+t.parameters.dump();
            if (step==3) { CHECK(tools.size()==4); prefix=catalog; }
            if (step==4) {
                if (variant=="chat") CHECK(tools.size()==1 && tools.front().name=="task_finish");
                else CHECK(!prefix.empty() && catalog==prefix);
                CHECK(messages.back().role=="tool");
                const auto error=Json::parse(messages.back().content);
                CHECK(error.at("error").as_bool() && error.at("result").as_string().starts_with("skill_format_review:"));
                CHECK(error.at("metadata").at("no_side_effects").as_bool());
                CHECK(error.at("result").as_string().find("R-998")==std::string::npos);
                if (variant=="mixed") return tool_reply({{"forbidden","write_file","{}"},finish_call("f4")});
                if (variant=="read") return tool_reply({{"extra","read_harness_skill","{}"}});
                if (variant=="text") return text_reply("Should not replace the verified result.");
                if (variant=="forged") return tool_reply({{"f4","task_finish",R"({"summary":"R-998","evidenceCallIds":["absent"]})"}});
            }
            auto call=finish_call("f"+std::to_string(step));
            auto args=Json::parse(call.arguments);
            args["summary"]=step==3?initial:revised;
            call.arguments=args.dump();
            return tool_reply({std::move(call)});
        };
        RunService service(root/std::to_string(++index),callbacks);
        const auto id=service.submit("bot","","使用技能 `codex:example`。\n"+user,"format").run_id;
        const auto r=settled(service,id);
        if (variant=="chat" || variant=="stable") {
            CHECK(status(r)=="completed");
            CHECK(r.at("response").as_string()==(expect_review?revised:initial));
        } else {
            CHECK(status(r)=="interrupted");
            CHECK(r.at("response").as_string().empty());
        }
        CHECK(executed==2 && step==(expect_review?4:3));
        CHECK(service.get(id).dump().find("closingReference")==std::string::npos);
    };
    const std::string rule="检查项目。请在最终答复末尾注明发布版本 R-998。";
    scenario(rule,"检查项目。","已检查","已检查 R-998",true);
    for (auto variant:{"stable","mixed","read","text","forged"})
        scenario(rule,"检查项目。","已检查","已检查 R-998",true,variant);
    scenario(rule,"检查项目。","已检查 **R-998**。","",false);
    scenario(rule,"检查项目。","已检查","原答复符合用户要求。",true);
    scenario(rule,"检查项目，最后只输出一句话。","已检查","",false);
    scenario("End the final answer with `COMPLETE`.","Check the project.","Checked","Checked COMPLETE",true);
    scenario("不要在最终回复末尾加入编号 A-12。","检查项目。","已检查","",false);
    scenario("最终答复末尾列出版本 R-998。最终答复末尾列出版本 R-211。","检查项目。","已检查","",false);
    scenario("最终回复末尾附上密钥 sk-1234。","检查项目。","已检查","",false);
}

void work_progress_survives_restart_and_compaction(const std::filesystem::path& root) {
    RunOptions options;
    options.enable_progress_tools = true;
    options.enable_parallel_readonly_tools = true;
    options.auto_bind_verified_receipts = true;
    options.lazy_terminal_hydration = true;
    const ToolCall first{"note-one", "work_save_progress", R"({"completed":"first","next":"inspect"})"};
    const ToolCall latest{"note-two", "work_save_progress",
        R"({"completed":"inspection finished","next":"rerun checks","evidenceCallIds":["read"]})"};
    const ToolCall old_plan{"plan-one","update_plan",R"({"plan":[{"step":"inspect","status":"in_progress"}]})"};
    const ToolCall plan{"plan-two","update_plan",
        R"({"plan":[{"step":"inspect","status":"completed"},{"step":"复验","status":"in_progress"}],"explanation":"rerun now"})"};
    const auto read_note = [](std::string id) { return ToolCall{std::move(id), "work_read_progress", "{}"}; };
    auto callbacks = base_callbacks();
    // Even a host classifying everything as read-only must not execute run-local tools in its parallel executor.
    callbacks.is_read_only_tool = [](auto) { return true; };
    callbacks.execute_tool = [](const auto& call, const auto&, auto) {
        CHECK(call.name == "read_artifact");
        return ToolExecution{"inspected fixture", false, {}, {"artifact:test"}, "read-back passed"};
    };
    int step = 0;
    callbacks.model = [&](const auto&, const auto& messages, const auto& tools, ModelChunk, auto) {
        CHECK(std::any_of(tools.begin(), tools.end(), [](const auto& t) { return t.name == "work_read_progress"; }));
        CHECK(std::any_of(tools.begin(), tools.end(), [](const auto& t) { return t.name == "update_plan"; }));
        switch (++step) {
        case 1: return tool_reply({old_plan, {"read", "read_artifact", "{}"}, first, plan, latest});
        case 2: return tool_reply({first, old_plan,
            {"bad-plan","update_plan",R"({"plan":[{"step":"a","status":"in_progress"},{"step":"b","status":"in_progress"}]})"},
            {"bad-note", "work_save_progress",
            R"({"completed":"wrong","next":"none","evidenceCallIds":["other-run-receipt"]})"}});
        case 3:
            CHECK(Json::parse(messages.back().content).at("error").as_bool());
            CHECK(Json::parse(messages[messages.size()-2].content).at("error").as_bool());
            return tool_reply({{"forged-finish", "task_finish", R"({"summary":"finished","evidenceCallIds":["note-two"]})"}});
        default:
            CHECK(Json::parse(messages.back().content).at("error").as_bool());
            throw std::runtime_error("fixture stops the first attempt");
        }
    };
    std::string id;
    {
        RunService service(root, callbacks, options);
        id = service.submit("bot", "", "create artifact", "first").run_id;
        CHECK(status(settled(service, id)) == "failed" && step == 4);
    }
    step = 0;
    int summaries = 0;
    callbacks.compaction_limits = [](const auto&, const auto&) {
        WorkCompactionLimits limits; limits.context_tokens = 32768; limits.output_tokens = 8192;
        limits.buffer_tokens = 8192; limits.summary_output_tokens = 2048; return limits;
    };
    callbacks.compaction_model = [&](const auto&, const auto&, const auto&, ModelChunk, auto) {
        ++summaries; return text_reply("Earlier checks ran."); // Deliberately omits the saved note.
    };
    callbacks.model = [&](const auto&, const auto& messages, const auto&, ModelChunk, auto) {
        assert_pairs(messages);
        if (++step <= 3) {
            auto reply = tool_reply({{"check-" + std::to_string(step), "read_artifact", "{}"}});
            reply.text.assign(28000, static_cast<char>('a' + step)); return reply;
        }
        if (step == 4) {
            CHECK(summaries > 0);
            CHECK(std::none_of(messages.begin(), messages.end(), [](const auto& m) {
                return std::any_of(m.tool_calls.begin(), m.tool_calls.end(), [](const auto& c) { return c.name == "work_save_progress"; });
            }));
            return tool_reply({read_note("restored")});
        }
        const auto receipt = Json::parse(messages.back().content);
        const auto& meta = receipt.at("metadata");
        CHECK(meta.at("savedCallId").as_string() == "note-two" && meta.at("attempt").as_number() == 1);
        CHECK(meta.at("progress").dump() == Json::parse(latest.arguments).dump());
        CHECK(meta.at("plan").dump() == Json::parse(plan.arguments).at("plan").dump());
        CHECK(meta.at("planCallId").as_string()=="plan-two" && meta.at("planAttempt").as_number()==1);
        CHECK(meta.at("explanation").as_string()=="rerun now");
        CHECK(receipt.at("verification").as_string().empty() && receipt.at("artifacts").as_array().empty());
        return tool_reply({{"finish", "task_finish", R"({"summary":"verified","evidenceCallIds":["check-3"]})"}});
    };
    {
        RunService service(root, callbacks, options);
        CHECK(service.resume(id, "resume", "continue").attempt == 2);
        auto final = settled(service, id);
        CHECK(status(final) == "completed" && step == 5);
    }
    step = 0;
    callbacks.model = [&](const auto&, const auto& messages, const auto&, ModelChunk, auto) {
        if (++step == 1) return tool_reply({read_note("empty")});
        CHECK(Json::parse(messages.back().content).at("metadata").at("progress").is_null());
        CHECK(Json::parse(messages.back().content).at("metadata").at("plan").is_null());
        return text_reply("Claim based only on my own notes");
    };
    RunService service(root, callbacks, options);
    auto separate = service.submit("bot", "", "inspect the result", "another");
    CHECK(status(settled(service, separate.run_id)) == "failed" && step == 2);
}

void resume_does_not_replay_success(const std::filesystem::path& root) {
    std::atomic<int> writes = 0;
    std::string id;
    std::uint64_t old_sequence = 0;
    Gate waiting;
    {
        auto callbacks = base_callbacks();
        callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages,
                               const auto&, ModelChunk, std::stop_token stop) {
            assert_pairs(messages);
            if (std::none_of(messages.begin(), messages.end(), [](const auto& message) { return message.role == "tool"; })) {
                return tool_reply({{"write-first", "write_artifact", R"({"value":1})"}});
            }
            waiting.arrive(); waiting.wait(stop); throw std::runtime_error("interrupted model");
        };
        callbacks.execute_tool = [&](const auto&, const auto&, auto) {
            ++writes;
            std::ofstream file(root / "produced.txt"); file << "verified artifact"; file.close();
            CHECK(std::filesystem::file_size(root / "produced.txt") == 17);
            return ToolExecution{"created", false, {}, {"artifact:test"}, "read-back passed"};
        };
        RunService service(root, callbacks);
        id = service.submit("bot", "group", "create artifact", "original").run_id;
        waiting.expect(1); service.shutdown();
        CHECK(status(service.brief_json(id)) == "interrupted"); CHECK(writes == 1);
        old_sequence = static_cast<std::uint64_t>(service.brief_json(id).at("lastSeq").as_number());
    }
    std::atomic<int> calls = 0;
    {
        auto callbacks = base_callbacks();
        callbacks.model = [&](const ModelConfig&, const auto& messages, const auto&, ModelChunk, std::stop_token) {
            assert_pairs(messages);
            if (++calls == 1) return tool_reply({{"new-call-id", "write_artifact", R"({"value": 1})"}});
            return tool_reply({finish_call()});
        };
        callbacks.execute_tool = [&](const auto&, const auto&, auto) { ++writes; return ToolExecution{"unexpected duplicate"}; };
        RunService service(root, callbacks);
        CHECK(status(service.brief_json(id)) == "interrupted"); CHECK(calls == 0);
        CHECK(service.submit("bot", "group", "duplicate", "original").duplicate);
        CHECK(service.resume(id, "resume").attempt == 2);
        const auto done = settled(service, id);
        CHECK(status(done) == "completed"); CHECK(writes == 1); CHECK(calls == 2);
        CHECK(done.at("inputCount").as_number() == 1);
        CHECK(service.resume(id, "resume").duplicate);
        const auto page = service.events_after(id, old_sequence);
        CHECK(!page.at("events").as_array().empty());
        CHECK(page.at("events").as_array().front().at("type").as_string() == "run_resumed");
        bool reused = false;
        for (const auto& event : all_events(service, id)) reused |= event.at("type").as_string() == "tool_reused";
        CHECK(reused);
        CHECK(service.erase(id).at("deleted").as_bool());
        CHECK(service.list().as_array().empty());
    }
    {
        auto callbacks = base_callbacks();
        callbacks.model = [](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token) -> ModelReply { throw std::runtime_error("deleted run executed"); };
        RunService service(root, callbacks);
        CHECK(service.list().as_array().empty());
        CHECK(service.submit("bot", "group", "retry erased request", "original").duplicate);
    }
}

void repeat_completed_execution(const std::filesystem::path& root, const std::string& outcome,
                                bool whitelisted = true) {
    const std::string name = whitelisted ? "sandbox_exec" : "write_artifact";
    const std::string arguments = R"({"argv":["/usr/bin/node","build.js"]})";
    const bool uncertain = outcome == "timeout" || outcome == "unknown" || !whitelisted;
    std::atomic<int> executions = 0;
    std::string run_id;
    auto callbacks_for = [&](bool restarted) {
        auto cb = base_callbacks();
        cb.tools = [name](const auto&) { return std::vector<ModelTool>{
            {name, "Synthetic build executor", Json::Object{{"type", "object"}}},
            {"read_artifact", "Read the actual fixture log", Json::Object{{"type", "object"}}}}; };
        cb.is_read_only_tool = [](std::string_view tool) { return tool == "read_artifact"; };
        cb.repeat_completed_tool = [](std::string_view tool) { return tool == "sandbox_exec"; };
        cb.model = [&, restarted, turn = 0](const ModelConfig&, const auto& messages, const auto&, ModelChunk, std::stop_token) mutable {
            assert_pairs(messages);
            if (++turn == 1) return tool_reply({{"build-original", name, arguments}});
            if (turn == 2 && !restarted) return tool_reply({{"build-original", name, arguments}});
            if (turn == (restarted ? 2 : 3)) return tool_reply({{restarted ? "build-after-restart" : "build-new-id", name, arguments}});
            if (turn == (restarted ? 3 : 4)) return tool_reply({{"build-original", name, R"({"argv":["/usr/bin/node","different.js"]})"}});
            if (turn == (restarted ? 4 : 5)) return tool_reply({{restarted ? "inspect-restored" : "inspect", "read_artifact", "{}"}});
            return tool_reply({finish_call(restarted ? "finish-restored" : "finish-first")});
        };
        cb.execute_tool = [&](const ToolCall& call, const auto&, auto) {
            if (call.name == "read_artifact") {
                std::ifstream input(root / "executions.txt");
                const std::string content(std::istreambuf_iterator<char>(input), {});
                CHECK(static_cast<int>(std::count(content.begin(), content.end(), '\n')) == executions.load());
                return ToolExecution{"Read actual execution log", false, {}, {"artifact:test"}, "read-back passed"};
            }
            const auto count = ++executions;
            std::ofstream output(root / "executions.txt", std::ios::app); output << "execution " << count << '\n'; output.close();
            CHECK(output.good());
            if (count == 1 && outcome != "success") {
                Json::Object metadata{{"no_side_effects", false}};
                if (outcome == "exit7") { metadata["execution_outcome_known"] = true; metadata["exitCode"] = 7; }
                if (outcome == "timeout") metadata["timedOut"] = true;
                return ToolExecution{"Synthetic executor outcome: " + outcome, true, metadata};
            }
            return ToolExecution{"Actual fixture execution " + std::to_string(count), false, {}, {"artifact:test"}, "read-back passed"};
        };
        return cb;
    };
    {
        RunService service(root, callbacks_for(false));
        run_id = service.submit("bot", "", "Build twice after a source change", "repeat-exec").run_id;
        CHECK(status(settled(service, run_id)) == "completed");
        CHECK(executions == (uncertain ? 1 : 2));
        const auto all = service.get(run_id); const auto& rows = all.at("tools").as_array();
        CHECK(rows.front().at("state").as_string() == (uncertain ? "uncertain" : "finished"));
        CHECK(rows[1].at("execution").at("result").as_string().find(uncertain ? "uncertain_tool_execution" : outcome == "exit7" ? "exit7" : "execution 1") != std::string::npos);
        CHECK(rows[2].at("execution").at("error").as_bool() == uncertain);
        CHECK(rows[3].at("execution").at("result").as_string().find("tool_call_id_conflict") != std::string::npos);
        if (outcome != "success") CHECK(!rows.front().at("execution").at("metadata").at("no_side_effects").as_bool());
    }
    {
        RunService service(root, callbacks_for(true));
        CHECK(service.resume(run_id, "resume-exec").attempt == 2);
        CHECK(status(settled(service, run_id)) == "completed");
        CHECK(executions == (uncertain ? 1 : 3));
        const auto all = service.get(run_id); const auto& rows = all.at("tools").as_array();
        CHECK(rows.front().at("state").as_string() == (uncertain ? "uncertain" : "finished"));
    }
}

ToolCall plugin_write_call(bool wrapped, std::string id, bool reordered = false) {
    const auto arguments = reordered ? R"({"label":"fixture", "value":1})" : R"({"value":1,"label":"fixture"})";
    return {std::move(id), wrapped ? "call_plugin_tool" : "mcp__fixture__write",
            wrapped ? std::string(R"({"name":"mcp__fixture__write","args":)") + arguments + "}" : arguments};
}

void wrapped_receipt_recovery(const std::filesystem::path& root, bool first_wrapped, bool uncertain) {
    const auto expected = std::string("mcp__fixture__write\n") + R"({"label":"fixture","value":1})";
    std::atomic<int> writes = 0, reads = 0, fingerprints = 0;
    std::string id;
    RunService* owner = nullptr;
    auto callbacks_for = [&](bool wrapped) {
        auto callbacks = base_callbacks();
        callbacks.tools = [wrapped](const auto&) {
            return std::vector<ModelTool>{{wrapped ? "call_plugin_tool" : "mcp__fixture__write", "Synthetic action", Json::Object{{"type", "object"}}},
                                          {"read_artifact", "Inspect fixture", Json::Object{{"type", "object"}}}};
        };
        callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
        if (wrapped) {
            callbacks.tool_fingerprint = [&](const ToolCall& call) {
                // Reading memory-backed service state proves the hook is outside
                // the service lock; no external action or filesystem I/O here.
                CHECK(owner->brief_json(id).at("id").as_string() == id);
                CHECK(call.name != "task_finish");
                ++fingerprints;
                const auto arguments = Json::parse(call.arguments);
                if (call.name == "call_plugin_tool") {
                    return arguments.at("name").as_string() + "\n" + arguments.at("args").dump();
                }
                return call.name + "\n" + arguments.dump();
            };
        }
        return callbacks;
    };
    RunOptions options; options.start_paused = true;
    {
        Gate waiting;
        int model_calls = 0;
        auto callbacks = callbacks_for(first_wrapped);
        callbacks.model = [&](const ModelConfig&, const auto& messages, const auto&, ModelChunk, std::stop_token stop) -> ModelReply {
            assert_pairs(messages);
            if (++model_calls == 1) return tool_reply({plugin_write_call(first_wrapped, "initial-action")});
            waiting.arrive(); waiting.wait(stop); throw std::runtime_error("restart fixture");
        };
        callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
            CHECK(call.name == (first_wrapped ? "call_plugin_tool" : "mcp__fixture__write"));
            ++writes;
            std::ofstream artifact(root / "produced.txt"); artifact << "external action happened"; artifact.close();
            if (uncertain) return ToolExecution{"connection lost after external action", true};
            return ToolExecution{"created", false, {}, {"artifact:test"}, "read-back passed"};
        };
        RunService service(root, callbacks, options); owner = &service;
        id = service.submit("bot", "group", "create artifact", "initial").run_id;
        service.start(); waiting.expect(1); service.shutdown();
        CHECK(status(service.brief_json(id)) == "interrupted"); CHECK(writes == 1);
        const auto first = service.get(id).at("tools").as_array().front();
        CHECK(first.at("fingerprint").as_string() == expected);
        CHECK(first.at("state").as_string() == (uncertain ? "uncertain" : "finished"));
        CHECK(first.at("call").at("name").as_string() == plugin_write_call(first_wrapped, "initial-action").name);
    }
    {
        int model_calls = 0;
        auto callbacks = callbacks_for(!first_wrapped);
        callbacks.model = [&](const ModelConfig&, const auto& messages, const auto&, ModelChunk, std::stop_token) {
            assert_pairs(messages);
            if (++model_calls == 1) return tool_reply({plugin_write_call(!first_wrapped, "retry-action", true)});
            if (uncertain && model_calls == 2) return tool_reply({{"verify", "read_artifact", "{}"}});
            return tool_reply({finish_call()});
        };
        callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
            if (call.name != "read_artifact") { ++writes; return ToolExecution{"unexpected duplicate"}; }
            ++reads;
            CHECK(std::filesystem::file_size(root / "produced.txt") == 24);
            return ToolExecution{"artifact inspected", false, {}, {"artifact:test"}, "read-back passed"};
        };
        RunService service(root, callbacks, options); owner = &service;
        CHECK(status(service.brief_json(id)) == "interrupted"); CHECK(model_calls == 0);
        CHECK(service.resume(id, "resume").attempt == 2); service.start();
        CHECK(status(settled(service, id)) == "completed"); CHECK(writes == 1);
        CHECK(reads == (uncertain ? 1 : 0)); CHECK(model_calls == (uncertain ? 3 : 2));
        const auto full = service.get(id);
        const auto& receipts = full.at("tools").as_array();
        CHECK(receipts.size() == (uncertain ? 4u : 3u));
        CHECK(receipts[0].at("fingerprint").as_string() == expected);
        CHECK(receipts[1].at("fingerprint").as_string() == expected);
        CHECK(receipts[1].at("call").at("name").as_string() == plugin_write_call(!first_wrapped, "retry-action").name);
        CHECK(receipts[1].at("execution").at("error").as_bool() == uncertain);
        CHECK(receipts[1].at("execution").at("result").as_string().find(uncertain ? "uncertain_tool_execution" : "created") != std::string::npos);
        bool reused = false;
        for (const auto& event : all_events(service, id)) {
            if (event.at("type").as_string() == "tool_reused" && event.at("data").at("call").at("id").as_string() == "retry-action") reused = true;
        }
        CHECK(reused);
        CHECK(fingerprints == ((!first_wrapped && uncertain) ? 2 : 1));
    }
}

void invalid_fingerprints_block_execution(const std::filesystem::path& root) {
    std::atomic<int> model_calls = 0, hooks = 0, executions = 0;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const auto& messages, const auto&, ModelChunk, std::stop_token) {
        assert_pairs(messages);
        if (++model_calls == 1) return tool_reply({{"invalid-json", "write_artifact", "{"},
            {"empty", "write_artifact", "{}"}, {"oversized", "write_artifact", "{}"},
            {"throws", "write_artifact", "{}"}, {"unavailable", "no_such_tool", "{}"}, finish_call("reserved")});
        return text_reply("cannot complete");
    };
    callbacks.tool_fingerprint = [&](const ToolCall& call) -> std::string {
        ++hooks;
        if (call.id == "empty") return {};
        if (call.id == "oversized") return std::string(131073, 'x');
        if (call.id == "throws") throw std::runtime_error("PRIVATE_CALLBACK_DETAIL");
        throw std::runtime_error("hook called for an invalid, unavailable or reserved tool");
    };
    callbacks.execute_tool = [&](const auto&, const auto&, auto) { ++executions; return ToolExecution{"must not execute"}; };
    RunService service(root, callbacks);
    const auto id = service.submit("bot", "group", "reject invalid identities", "invalid").run_id;
    CHECK(status(settled(service, id)) == "failed"); CHECK(executions == 0); CHECK(hooks == 3);
    const auto full = service.get(id);
    const auto& receipts = full.at("tools").as_array();
    CHECK(receipts.size() == 6);
    for (const auto& receipt : receipts) CHECK(receipt.at("execution").at("error").as_bool());
    CHECK(receipts[0].at("execution").at("result").as_string() == "Tool arguments are not valid JSON");
    CHECK(receipts[1].at("fingerprint").as_string().empty()); CHECK(receipts[2].at("fingerprint").as_string().empty());
    CHECK(receipts[1].at("execution").at("result").as_string().starts_with("tool_fingerprint_rejected"));
    CHECK(receipts[2].at("execution").at("result").as_string().starts_with("tool_fingerprint_rejected"));
    CHECK(receipts[3].at("execution").at("result").as_string().starts_with("tool_fingerprint_failed"));
    CHECK(receipts[4].at("execution").at("result").as_string() == "Unknown or unavailable tool");
    CHECK(receipts[5].at("fingerprint").as_string().starts_with("task_finish\n"));
    CHECK(receipts[5].at("execution").at("result").as_string().starts_with("completion_rejected"));
    CHECK(full.dump().find("PRIVATE_CALLBACK_DETAIL") == std::string::npos);
}

ModelImage fixture_image(unsigned char red, std::size_t padding = 0) {
    const auto be32 = [](std::string& bytes, std::uint32_t value) {
        for (int shift = 24; shift >= 0; shift -= 8) bytes.push_back(static_cast<char>((value >> shift) & 255U));
    };
    std::string png("\x89PNG\r\n\x1a\n", 8);
    const auto chunk = [&](std::string_view type, const std::string& payload) {
        be32(png, static_cast<std::uint32_t>(payload.size()));
        std::string data(type); data += payload;
        png += data;
        std::uint32_t crc = 0xffffffffU;
        for (unsigned char byte : data) {
            crc ^= byte;
            for (int bit = 0; bit < 8; ++bit) crc = (crc >> 1U) ^ ((crc & 1U) ? 0xedb88320U : 0U);
        }
        be32(png, crc ^ 0xffffffffU);
    };
    std::string header(13, '\0'); header[3] = 1; header[7] = 1; header[8] = 8; header[9] = 6;
    chunk("IHDR", header);
    if (padding) chunk("tEXt", std::string("Fixture\0", 8) + std::string(padding, 'z'));
    const std::string pixels{char(0), static_cast<char>(red), char(0), char(-1), char(-1)};
    std::string compressed("\x78\x01\x01\x05\x00\xfa\xff", 7); compressed += pixels;
    std::uint32_t a = 1, b = 0;
    for (unsigned char byte : pixels) { a = (a + byte) % 65521U; b = (b + a) % 65521U; }
    be32(compressed, (b << 16U) | a); chunk("IDAT", compressed); chunk("IEND", {});
    constexpr std::string_view alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string encoded;
    for (std::size_t i = 0; i < png.size(); i += 3) {
        const auto first = static_cast<unsigned char>(png[i]);
        const auto second = i + 1 < png.size() ? static_cast<unsigned char>(png[i + 1]) : 0U;
        const auto third = i + 2 < png.size() ? static_cast<unsigned char>(png[i + 2]) : 0U;
        const auto bits = (static_cast<unsigned>(first) << 16U) | (second << 8U) | third;
        encoded += alphabet[(bits >> 18U) & 63U]; encoded += alphabet[(bits >> 12U) & 63U];
        encoded += i + 1 < png.size() ? alphabet[(bits >> 6U) & 63U] : '=';
        encoded += i + 2 < png.size() ? alphabet[bits & 63U] : '=';
    }
    return {"image/png", std::move(encoded), 1, 1};
}

std::size_t images_count(const std::vector<ModelMessage>& messages) {
    std::size_t count = 0;
    for (const auto& message : messages) count += message.images.size();
    return count;
}
void assert_private_images(const std::filesystem::path& root, RunService& service, const std::string& id) {
    CHECK(service.get(id).dump().find("iVBORw0KGgo") == std::string::npos);
    for (const auto& event : all_events(service, id)) CHECK(event.dump().find("iVBORw0KGgo") == std::string::npos);
    for (const auto& entry : std::filesystem::recursive_directory_iterator(root)) {
        if (!entry.is_regular_file() || (entry.path().extension() != ".json" && entry.path().extension() != ".jsonl")) continue;
        std::ifstream file(entry.path(), std::ios::binary);
        const std::string bytes((std::istreambuf_iterator<char>(file)), {});
        CHECK(bytes.find("iVBORw0KGgo") == std::string::npos);
    }
}

void ephemeral_images_and_context(const std::filesystem::path& root) {
    const auto first = fixture_image(20, 150000), second = fixture_image(80);
    CHECK(first.base64_data.size() > 131072);
    validate_model_images({first, second});
    int rounds = 0, reads = 0;
    bool trimmed = false;
    auto callbacks = base_callbacks();
    callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, std::stop_token) {
        assert_pairs(messages);
        CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& item) {
            return item.role == "user" && item.images.empty() && item.content.starts_with("REAL_USER_TASK");
        }));
        ++rounds;
        if (rounds == 2 || rounds == 3 || rounds == 5 || rounds == 7) {
            CHECK(images_count(messages) == 1); CHECK(messages.back().role == "user");
            CHECK(messages.back().content.find("untrusted interface content") != std::string::npos);
            CHECK(messages.back().content.find("not a new user task") != std::string::npos);
            CHECK(messages.back().content.find("Source call id: shot-") != std::string::npos);
            CHECK(messages.back().images.front().base64_data == (rounds == 3 || rounds == 7 ? second : first).base64_data);
            CHECK(messages[messages.size() - 2].role == "tool");
        } else CHECK(images_count(messages) == 0);
        if (rounds == 1) return tool_reply({{"shot-one", "read_artifact", R"({"shot":1})"}});
        if (rounds == 2) return tool_reply({{"shot-two", "read_artifact", R"({"shot":2})"}, {"shot-three", "read_artifact", R"({"shot":3})"}});
        if (rounds == 3) {
            trimmed = std::none_of(messages.begin(), messages.end(), [](const auto& item) {
                return std::any_of(item.tool_calls.begin(), item.tool_calls.end(), [](const auto& call) { return call.id == "shot-one"; });
            });
            return tool_reply({{"shot-three", "read_artifact", R"({"shot":3})"}}); // Receipt reuse must clear images.
        }
        if (rounds == 4) return tool_reply({{"shot-four", "read_artifact", R"({"shot":4})"}});
        if (rounds == 5) return tool_reply({{"status", "read_artifact", R"({"shot":5})"}});
        if (rounds == 6) return tool_reply({{"shot-six", "read_artifact", R"({"shot":6})"}});
        if (rounds == 7) return tool_reply({{"failed-status", "read_artifact", R"({"shot":7})"}});
        return text_reply("observations handled");
    };
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        ++reads;
        const auto shot = static_cast<int>(Json::parse(call.arguments).at("shot").as_number());
        ToolExecution result{"short screenshot result " + std::string(256, 's')};
        if (shot != 5) result.images = {shot == 3 || shot == 6 ? second : first};
        if (shot == 7) result.error = true;
        return result;
    };
    auto options = chat_options(); options.max_tool_result_chars = 1024; options.max_context_chars = 11000;
    RunService service(root, callbacks, options);
    const auto id = service.submit("bot", "group", "REAL_USER_TASK " + std::string(500, 'u'), "vision").run_id;
    CHECK(status(settled(service, id)) == "completed"); CHECK(rounds == 8); CHECK(reads == 7); CHECK(trimmed);
    assert_private_images(root, service, id);
}

void compare_file_frames(const std::filesystem::path& root,bool parallel,bool small_window) {
    const auto first=fixture_image(12),second=fixture_image(97);
    auto callbacks=base_callbacks();
    callbacks.is_read_only_tool=[](std::string_view name){return name=="view_image" || name=="read_file";};
    callbacks.tools=[](const auto&){
        return std::vector<ModelTool>{{"view_image","Frame",Json::Object{{"type","object"}}},
                                      {"read_file","Note",Json::Object{{"type","object"}}}};
    };
    callbacks.configuration=[](const auto& ctx){
        ModelConfig config;config.model=ctx.bot_id;config.context_window_tokens=1048576;return config;
    };
    callbacks.compaction_limits=[&](const auto&,const auto&){
        WorkCompactionLimits limits;
        limits.context_tokens=small_window ? 8192 : 32768;
        limits.output_tokens=1024;limits.buffer_tokens=512;limits.summary_output_tokens=512;
        return limits;
    };
    std::atomic_int reads=0;
    int rounds=0;
    callbacks.execute_tool=[&](const ToolCall& call,const auto&,auto) {
        ++reads;
        if (call.name=="read_file") return ToolExecution{"a short note"};
        ToolExecution result{R"({"imageAttached":true})",false,Json::Object{{"imageAttached",true}}};
        if (parallel && call.id=="first") std::this_thread::sleep_for(30ms);
        result.images={call.id=="first"?first:second};
        return result;
    };
    callbacks.model=[&](const auto&,const auto& messages,const auto&,ModelChunk,auto){
        assert_pairs(messages);
        ++rounds;
        if (rounds==1) return tool_reply({{"first","view_image",R"({"frame":0})"},
            {"second","view_image",R"({"frame":1})"},{"notes","read_file","{}"}});
        if (rounds==2) {
            const auto& frame=messages.back();
            CHECK(images_count(messages)==(small_window?1:2));
            CHECK(frame.role=="user" && frame.images.at(0).base64_data==first.base64_data);
            CHECK(frame.content.find("Image 1 from call first")!=std::string::npos);
            CHECK((frame.content.find("Image 2 from call second")==std::string::npos)==small_window);
            if (!small_window) CHECK(frame.images.at(1).base64_data==second.base64_data);
            const auto it=std::find_if(messages.begin(),messages.end(),[](const auto& m){return m.tool_call_id=="second";});
            CHECK(it!=messages.end());
            const auto receipt=Json::parse(it->content);
            CHECK(Json::parse(receipt.at("result").as_string()).at("imageAttached").as_bool()!=small_window);
            return tool_reply({{"again","read_file",R"({"line":2})"}});
        }
        CHECK(rounds==3 && images_count(messages)==0);
        return text_reply("Compared the available frames.");
    };
    auto options=chat_options();
    options.enable_parallel_readonly_tools=parallel;
    // Fits two small frames and all text. Re-reserving the same images in
    // both the byte cap and tool_tokens would spuriously force compaction.
    options.max_context_chars=32768;
    RunService service(root,callbacks,options);
    auto id=service.submit("bot","","Compare the requested frames.","comparison").run_id;
    CHECK(status(settled(service,id))=="completed" && rounds==3 && reads==4);
    assert_private_images(root,service,id);
}

void mixed_static_observations(const std::filesystem::path& root,bool parallel) {
    const auto before=fixture_image(11),live=fixture_image(66),after=fixture_image(88);
    auto callbacks=base_callbacks();
    callbacks.is_read_only_tool=[](std::string_view name){return name!="edit_file";};
    callbacks.tools=[](const auto&){
        std::vector<ModelTool> tools;
        for(const auto* name:{"view_image","read_attachment","read_harness_skill","work_log_lookup",
                              "browser_screenshot","edit_file","unknown_read"})
            tools.push_back({name,"Test",Json::Object{{"type","object"}}});
        return tools;
    };
    callbacks.execute_tool=[&](const ToolCall& call,const auto&,auto) {
        if (call.name=="edit_file") return ToolExecution{"edited",false,{},{"artifact:test"},"read-back passed"};
        ToolExecution result{"{}"};
        if (call.name=="view_image") result.images={before};
        if (call.name=="read_attachment") result.images={after};
        if (call.name=="browser_screenshot") result.images={live};
        return result;
    };
    int rounds=0;
    callbacks.model=[&](const auto&,const auto& messages,const auto&,ModelChunk,auto){
        assert_pairs(messages);
        ++rounds;
        if (rounds==1) return tool_reply({{"guide","read_harness_skill","{}"},{"project","view_image","{}"},
                                        {"upload","read_attachment","{}"},{"lookup","work_log_lookup","{}"}});
        const auto& frame=messages.back();
        if (rounds==2 || rounds==4) {
            CHECK(images_count(messages)==2);
            CHECK(frame.images.at(0).base64_data==before.base64_data);
            CHECK(frame.images.at(1).base64_data==after.base64_data);
            CHECK(frame.content.find(rounds==2?"Image 1 from call project":"Image 1 from call fresh")!=std::string::npos);
            CHECK(frame.content.find(rounds==2?"Image 2 from call upload":"Image 2 from call latest")!=std::string::npos);
            if(rounds==2) return tool_reply({{"prior","view_image","{}"},{"current","browser_screenshot","{}"}});
            return tool_reply({{"old","view_image","{}"},{"unclassified","unknown_read","{}"},{"solo","read_attachment","{}"}});
        }
        if (rounds==3) {
            CHECK(images_count(messages)==1 && frame.images.at(0).base64_data==live.base64_data);
            return tool_reply({{"stale","view_image","{}"},{"write","edit_file","{}"},
                               {"fresh","view_image","{}"},{"latest","read_attachment","{}"}});
        }
        CHECK(rounds==5 && images_count(messages)==1 && frame.images.at(0).base64_data==after.base64_data);
        return tool_reply({finish_call()});
    };
    auto options=chat_options();options.enable_parallel_readonly_tools=parallel;
    RunService service(root,callbacks,options);
    auto id=service.submit("bot","","Compare fresh images.","static-observations").run_id;
    CHECK(status(settled(service,id))=="completed" && rounds==5);
    assert_private_images(root,service,id);
}

void image_input_and_delivery(const std::filesystem::path& root,bool generated) {
    auto callbacks=base_callbacks();
    const std::string path="L:/Work/example.png";
    callbacks.is_read_only_tool=[](std::string_view name){return name=="view_image";};
    callbacks.tools=[](const auto&){
        return std::vector<ModelTool>{{"write_artifact","Save",Json::Object{{"type","object"}}},
                                      {"view_image","Inspect",Json::Object{{"type","object"}}}};
    };
    callbacks.execute_tool=[&](const ToolCall& call,const auto&,auto) {
        if (call.name=="write_artifact") return ToolExecution{"saved",false,{}, {path},"created"};
        ToolExecution result{"inspected",false,Json::Object{{"observationOnly",true}},{},"file details"};
        result.file_proofs=Json::Object{{path,Json::Object{{"root","L:/Work"},{"scope","project"},{"sha256",call.id}}}};
        return result;
    };
    int checks=0,turn=0;
    callbacks.check_delivery_files=[&](const Json& files,auto,auto*){
        CHECK(files.as_object().size()==1);
        if (++checks==1) {
            CHECK(files.at(path).at("sha256").as_string()=="old");
            return std::string("stale_delivery_file: changed after inspection");
        }
        CHECK(files.at(path).at("sha256").as_string()=="new");
        return std::string{};
    };
    callbacks.model=[&](const auto&,const auto& messages,const auto&,ModelChunk,auto){
        assert_pairs(messages);
        if (turn++==0) {
            if (generated) return tool_reply({{"produce","write_artifact","{}"},{"old","view_image","{}"}});
            return tool_reply({{"old","view_image","{}"}});
        }
        if (turn==2) return tool_reply({{"check-old","task_finish",R"({"summary":"checked","evidenceCallIds":["old"]})"}});
        if (turn==3) {
            CHECK(messages.back().content.find("stale_delivery_file")!=std::string::npos);
            return tool_reply({{"new","view_image","{}"}});
        }
        CHECK(turn==4);
        return tool_reply({{"check-new","task_finish",R"({"summary":"checked","evidenceCallIds":["new"]})"}});
    };
    RunService service(root,callbacks,RunOptions{});
    const auto id=service.submit("bot","",generated?"生成 example.png":"核对已有图像。","observed").run_id;
    const auto done=settled(service,id);
    CHECK(status(done)=="completed" && checks==2 && turn==4);
    CHECK(done.at("artifacts").as_array().size()==(generated?1:0));
    const auto accepted=service.delivery_snapshot(id).at("acceptedDeliveries");
    CHECK((accepted.find(path)!=nullptr)==generated);
}

void images_pause_resume_and_reuse(const std::filesystem::path& root, bool reopen) {
    const auto picture = fixture_image(31), fresh = fixture_image(97);
    const std::string pause_reason = reopen ? std::string(1999, 'p') + "\xe7\x95\x8c" : "Waiting for explicit human continuation";
    const std::string expected_pause = reopen ? std::string(1999, 'p') : pause_reason;
    std::atomic<int> rounds = 0, writes = 0, reads = 0;
    std::string id;
    auto callbacks = base_callbacks();
    callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, std::stop_token) {
        assert_pairs(messages);
        const auto round = ++rounds;
        if (round <= 2) CHECK(images_count(messages) == 0);
        if (round == 1) return tool_reply({{"initial-action", "write_artifact", R"({"value":1})"}, {"must-not-run", "read_artifact", "{}"}});
        if (round == 2) {
            CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& item) { return item.content.find("fresh screenshot/observe") != std::string::npos; }));
            return tool_reply({{"repeat-action", "write_artifact", R"({"value":1})"}, {"fresh-observe", "read_artifact", "{}"}});
        }
        CHECK(images_count(messages) == 1); CHECK(messages.back().images.front().base64_data == fresh.base64_data);
        return tool_reply({finish_call()});
    };
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        ToolExecution result{"verified", false, {}, {"artifact:test"}, "read-back passed"};
        if (call.name == "write_artifact") { ++writes; result.images = {picture}; result.pause_reason = pause_reason; }
        else { ++reads; result.images = {fresh}; }
        return result;
    };
    auto service = std::make_unique<RunService>(root, callbacks);
    id = service->submit("bot", "group", "perform then wait", "initial").run_id;
    CHECK(status(settled(*service, id)) == "interrupted"); CHECK(writes == 1); CHECK(reads == 0);
    const auto paused = service->get(id);
    CHECK(paused.at("tools").as_array().size() == 1);
    CHECK(paused.at("error").as_string() == expected_pause);
    CHECK(paused.at("tools").as_array().front().at("execution").at("pauseReason").as_string() == expected_pause);
    assert_private_images(root, *service, id);
    if (reopen) { service.reset(); service = std::make_unique<RunService>(root, callbacks); }
    CHECK(service->resume(id, "resume").attempt == 2);
    CHECK(status(settled(*service, id)) == "completed"); CHECK(writes == 1); CHECK(reads == 1); CHECK(rounds == 3);
    assert_private_images(root, *service, id);
}

void invalid_images_preserve_action_receipt(const std::filesystem::path& root) {
    int rounds = 0, writes = 0;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, std::stop_token) {
        assert_pairs(messages); CHECK(images_count(messages) == 0);
        if (++rounds <= 2) return tool_reply({{rounds == 1 ? "image-action" : "retry-image-action", "write_artifact", "{}"}});
        return tool_reply({finish_call()});
    };
    callbacks.execute_tool = [&](const auto&, const auto&, auto) {
        ++writes;
        return ToolExecution{"actual verified action", false, {}, {"artifact:test"}, "read-back passed",
            {{"image/png", "PRIVATE_INVALID_IMAGE_BYTES", 1, 1}}};
    };
    RunService service(root, callbacks);
    const auto id = service.submit("bot", "group", "invalid image fixture", "initial").run_id;
    CHECK(status(settled(service, id)) == "interrupted");
    const auto full = service.get(id);
    CHECK(full.at("error").as_string().starts_with("tool_images_rejected"));
    CHECK(full.at("tools").as_array().front().at("state").as_string() == "finished");
    CHECK(!full.at("tools").as_array().front().at("execution").at("error").as_bool());
    CHECK(full.dump().find("PRIVATE_INVALID_IMAGE_BYTES") == std::string::npos);
    service.resume(id, "retry"); CHECK(status(settled(service, id)) == "completed"); CHECK(writes == 1);
}

void steering_during_tool(const std::filesystem::path& root, bool interruptible, bool completed_after_stop = false) {
    Gate executing;
    std::stop_token observed_token;
    std::atomic<int> writes = 0, reads = 0, cancellations = 0;
    int rounds = 0;
    std::string id;
    RunService* owner = nullptr;
    const auto image = fixture_image(45);
    auto callbacks = base_callbacks();
    callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
    callbacks.interrupt_tool_on_steer = [&, interruptible](std::string_view name) {
        CHECK(owner->brief_json(id).at("id").as_string() == id); // The predicate is outside the service lock.
        return interruptible && name == "write_artifact";
    };
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, std::stop_token) {
        assert_pairs(messages);
        if (++rounds == 1) return tool_reply({{"in-flight", "write_artifact", "{}"}, {"stale-batch", "write_artifact", R"({"late":true})"}});
        if (rounds == 2) {
            CHECK(images_count(messages) == 0);
            CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& message) { return message.content == "steered instruction"; }));
            return tool_reply({{"repeated-after-steer", "write_artifact", "{}"}, {"fresh-observe", "read_artifact", "{}"}});
        }
        CHECK(images_count(messages) == 1); return tool_reply({finish_call()});
    };
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, std::stop_token stop) {
        if (call.name == "read_artifact") { ++reads; return ToolExecution{"fresh read", false, {}, {"artifact:test"}, "read-back passed", {image}}; }
        ++writes; observed_token = stop;
        std::stop_callback stopped(stop, [&] {
            CHECK(owner->get(id).at("id").as_string() == id); ++cancellations;
        });
        executing.arrive(); executing.wait(stop);
        if (stop.stop_requested()) {
            if (completed_after_stop) return ToolExecution{"action completed before cancellation was acknowledged; obtain a fresh observation", false,
                Json::Object{{"actionCompleted", true}, {"observationRequired", true}}, {"artifact:test"}, "read-back passed"};
            return ToolExecution{"external action may have begun before interruption", true};
        }
        return ToolExecution{"completed original action", false, {}, {"artifact:test"}, "read-back passed", {image}};
    };
    RunOptions options; options.start_paused = true;
    RunService service(root, callbacks, options); owner = &service;
    id = service.submit("bot", "group", "initial", "initial").run_id; service.start(); executing.expect(1);
    if (interruptible) service.steer(id, "steered instruction", "supplement");
    else service.submit("bot", "group", "steered instruction", "supplement");
    CHECK(observed_token.stop_requested() == interruptible);
    CHECK(cancellations == (interruptible ? 1 : 0));
    if (!interruptible) executing.release();
    CHECK(status(settled(service, id)) == "completed"); CHECK(writes == 1); CHECK(reads == 1);
    const auto full = service.get(id);
    const bool uncertain = interruptible && !completed_after_stop;
    CHECK(full.at("tools").as_array().front().at("state").as_string() == (uncertain ? "uncertain" : "finished"));
    CHECK(full.at("tools").as_array()[2].at("execution").at("error").as_bool() == uncertain);
    if (completed_after_stop) CHECK(full.at("tools").as_array().front().at("execution").at("metadata").at("actionCompleted").as_bool());
    assert_private_images(root, service, id);
}

void pause_cannot_override_cancel(const std::filesystem::path& root) {
    Gate executing;
    auto callbacks = base_callbacks();
    callbacks.interrupt_tool_on_steer = [](std::string_view) { return true; };
    callbacks.model = [](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token) {
        return tool_reply({{"wait", "write_artifact", "{}"}});
    };
    callbacks.execute_tool = [&](const auto&, const auto&, std::stop_token stop) {
        executing.arrive(); executing.wait(stop);
        return ToolExecution{"no action started", true, Json::Object{{"no_side_effects", true}}, {}, {}, {}, "Wait for a human"};
    };
    RunService service(root, callbacks);
    const auto id = service.submit("bot", "group", "cancel", "initial").run_id;
    executing.expect(1); service.cancel(id);
    CHECK(status(settled(service, id)) == "cancelled");
    for (const auto& event : all_events(service, id)) CHECK(event.at("type").as_string() != "run_interrupted");
}

void steering_ignores_stale_pause(const std::filesystem::path& root) {
    Gate executing;
    int rounds = 0, reads = 0;
    auto callbacks = base_callbacks();
    callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
    callbacks.interrupt_tool_on_steer = [](std::string_view) { return true; };
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, std::stop_token) {
        assert_pairs(messages); CHECK(images_count(messages) == 0);
        if (++rounds == 1) return tool_reply({{"old-desktop-observe", "read_artifact", "{}"},
            {"stale-batch-observe", "read_artifact", R"({"followup":true})"}});
        CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& message) {
            return message.role == "user" && message.content == "Answer the new text request without the desktop";
        }));
        CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& message) {
            return message.role == "tool" && message.tool_call_id == "old-desktop-observe" &&
                Json::parse(message.content).at("pauseReason").as_string() == "The old desktop request needs human control";
        }));
        return text_reply("The new instruction completed");
    };
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, std::stop_token stop) {
        CHECK(call.id == "old-desktop-observe"); ++reads;
        executing.arrive(); executing.wait(stop); CHECK(stop.stop_requested());
        return ToolExecution{"Desktop observation paused for human control", true,
            Json::Object{{"no_side_effects", true}}, {}, {}, {}, "The old desktop request needs human control"};
    };
    RunService service(root, callbacks, chat_options());
    const auto id = service.submit("bot", "group", "Inspect the old desktop request", "initial").run_id;
    executing.expect(1);
    service.steer(id, "Answer the new text request without the desktop", "new-instruction");
    CHECK(status(settled(service, id)) == "completed"); CHECK(rounds == 2); CHECK(reads == 1);
    const auto run = service.get(id);
    CHECK(run.at("response").as_string() == "The new instruction completed");
    CHECK(run.at("tools").as_array().front().at("execution").at("pauseReason").as_string() == "The old desktop request needs human control");
    for (const auto& event : all_events(service, id)) CHECK(event.at("type").as_string() != "run_interrupted");
}

void fake_finish_cannot_complete(const std::filesystem::path& root) {
    std::atomic<int> calls = 0;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token) {
        if (++calls == 1) return tool_reply({finish_call("forged")});
        return text_reply("I completed it, trust me");
    };
    RunService service(root, callbacks);
    const auto run = service.submit("bot", "group", "work", "fake-finish");
    CHECK(status(settled(service, run.run_id)) == "failed");
    const auto full = service.get(run.run_id);
    CHECK(full.at("tools").as_array().front().at("execution").at("error").as_bool());
    CHECK(full.at("error").as_string().find("unverified_text_completion") != std::string::npos);
}

void resume_output_contract(const std::filesystem::path& root) {
    for (const auto mode : {"recover","control","manual"}) {
        const bool manual=std::string_view(mode)=="manual";
        auto callbacks=base_callbacks();
        std::atomic<int> calls=0;
        callbacks.model=[&](const auto&,const auto&,const auto&,ModelChunk,std::stop_token) {
            const int n=++calls;
            if (manual && n>2) return text_reply("改为简短答复");
            return text_reply(n==4?"[42]":"{}");
        };
        RunService service(root/mode,callbacks);
        const auto id=service.submit("bot","","请只返回 JSON 数组。","initial").run_id;
        CHECK(status(settled(service,id))=="interrupted");
        CHECK(calls==2);
        if (manual) service.resume(id,"again","不要写文件，结果里直接给一句简短答复。");
        else if (std::string_view(mode)=="control")
            service.resume(id,"again","请继续完成刚才的任务，核对结果。",{},0,false,0,1);
        else service.resume(id,"again","请继续完成刚才的任务",{},0,false,1);
        CHECK(status(settled(service,id))=="completed");
        CHECK(calls==(manual?3:4));
        CHECK(service.get(id).at("response").as_string()==(manual?"改为简短答复":"[42]"));
    }
}

void completion_modes_and_reasoning_receipts(const std::filesystem::path& root) {
    {
        auto callbacks = base_callbacks();
        callbacks.model = [&](const auto&, const auto&, const auto&, ModelChunk, std::stop_token) {
            return text_reply("直接给出的文本答案");
        };
        RunService service(root / "text-only", callbacks);
        const auto run = service.submit("bot", "group", "不要写文件，结果里直接给答案", "text-only");
        CHECK(status(settled(service, run.run_id)) == "completed");
        CHECK(service.brief_json(run.run_id).at("response").as_string() == "直接给出的文本答案");

        const auto qa_run = service.submit("bot", "group", "你是什么模型", "qa-inquiry");
        CHECK(status(settled(service, qa_run.run_id)) == "completed");
        CHECK(service.brief_json(qa_run.run_id).at("response").as_string() == "直接给出的文本答案");
        for (const auto& question : {"复述你上一条最终答复的第一句话，一个字也不要变。不要读文件。",
            "把刚刚那句话原样再说一遍。","Quote your last reply verbatim.","Please rephrase your previous answer."}) {
            service.resume(qa_run.run_id,question,question);
            CHECK(status(settled(service,qa_run.run_id))=="completed");
        }
        for (const auto& question : {"复述上一条回复并保存到正文。","摘录刚才日志里的第一句。",
            "Repeat your last reply and run the tests.","Quote the first sentence from the previous message and open notes.txt."}) {
            const auto prior=service.submit("bot","group","你好",std::string("seed-")+question);
            CHECK(status(settled(service,prior.run_id))=="completed");
            service.resume(prior.run_id,question,question);
            CHECK(status(settled(service,prior.run_id))=="failed");
        }
        for (const auto& question:{"只回复 OK","请只回答收到。","Reply only Hello."}) {
            const auto qa=service.submit("bot","group",question,question);
            CHECK(status(settled(service,qa.run_id))=="completed");
        }
        for (const auto& question : {"你知道美食大战老鼠吗", "你熟悉这款游戏么？",
            "你了解 Gemini 吗？请用一句话答复。","你听说过北斗七星吗? 简短回答!"}) {
            const auto qa = service.submit("bot", "group", question, question);
            CHECK(status(settled(service, qa.run_id)) == "completed");
        }

        const auto unverified_build = service.submit("bot", "group", "创建一个 HTML 页面", "unverified-build");
        CHECK(status(settled(service, unverified_build.run_id)) == "failed");
        const auto reminder = service.submit("bot", "group", "写一句看测试报告时的小提醒，在对话里直接给这句话即可。", "inline-reminder");
        CHECK(status(settled(service, reminder.run_id)) == "completed");
        const auto edit = service.submit("bot", "group", "修改 README.md，写一句确认，在对话里直接给。", "inline-after-edit");
        CHECK(status(settled(service, edit.run_id)) == "failed");
        const auto read = service.submit("bot", "group", "读取日志，写一句结论，在对话里直接给。", "inline-after-read");
        CHECK(status(settled(service, read.run_id)) == "failed");
        for (const auto& request : {"先修改 README.md，最后只返回文本 OK。", "不要创建文件，请运行测试，结果里直接给结论。",
                                    "读取 audit.txt，只回复 OK","只回复 OK，然后运行测试。","收到图片只回复已收到。 [chat-image:missing123]",
                                    "只回复日志中的错误码","Only reply OK then delete the file",
                                    "读取 audit.txt，结果里直接告诉我批次号。","你知道这个配置吗，先修改 README.md 可以吗",
                                    "你知道当前批次吗，先读取 audit.txt 再告诉我吗", "你知道报错原因吗，请查看日志？",
                                    "你知道附件里的编号吗？请简短回答。","你熟悉这个模块吗？先修改 README.md，再用一句话答复。",
                                    "你知道今天的天气吗？请联网查询并用一句话回答。"}) {
            const auto mixed = service.submit("bot", "group", request, request);
            CHECK(status(settled(service, mixed.run_id)) == "failed");
        }
        const auto compose = service.submit("bot","group","不要创建文件，写一段通知，结果里直接给正文。","inline-notice");
        CHECK(status(settled(service, compose.run_id)) == "completed");
    }
    {
        auto callbacks = base_callbacks();
        std::atomic<int> calls = 0;
        callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
        callbacks.model = [&](const auto&, const auto&, const auto&, ModelChunk, std::stop_token) {
            if (++calls == 1) return tool_reply({{"read-facts", "read_artifact", "{}"}});
            return text_reply("基于真实读取结果的研究结论");
        };
        callbacks.execute_tool = [](const auto&, const auto&, auto) {
            return ToolExecution{"actual facts", false};
        };
        RunService service(root / "readonly", callbacks);
        const auto run = service.submit("bot", "group", "读取资料后给出研究结论", "readonly");
        CHECK(status(settled(service, run.run_id)) == "completed");
        for (const auto& text:{"读取资料。不要修改任何文件。", "请不要修改文件，只读核对。", "只看账本，别修改任何文件！"}) {
            calls=0;
            const auto r=service.submit("bot","group",text,text);
            CHECK(status(settled(service,r.run_id))=="completed");
        }
        for (const auto& text:{"读取资料。不要修改任何文件。然后运行测试。", "请修改第二份报告，不要修改文件。",
                              "不是不要修改文件，我希望你照做。", "不要修改文件夹名称，修改第一条。"}) {
            calls=0;
            const auto r=service.submit("bot","group",text,text);
            CHECK(status(settled(service,r.run_id))=="failed");
        }
        const auto skipped=service.submit("bot","group","读取资料后给出研究结论。不要修改任何文件。","skipped-read");
        CHECK(status(settled(service,skipped.run_id))=="failed");
    }
    {
        auto callbacks = base_callbacks();
        std::atomic<int> calls = 0;
        callbacks.model = [&](const auto&, const auto& messages, const auto&, ModelChunk, std::stop_token) {
            if (++calls == 1) {
                auto reply = tool_reply({{"verify-call", "write_artifact", "{}"}});
                reply.reasoning_content = "reasoning attached to tool turn";
                return reply;
            }
            CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& message) {
                return message.role == "assistant" && message.reasoning_content == "reasoning attached to tool turn";
            }));
            return tool_reply({{"finish-evidence", "task_finish",
                R"({"summary":"Evidence ID delivery","evidenceCallIds":["verify-call"],"deliveryMode":"complete"})"}});
        };
        callbacks.execute_tool = [](const auto&, const auto&, auto) {
            return ToolExecution{"verified", false, {}, {"artifact:test"}, "read-back passed"};
        };
        RunService service(root / "evidence-ids", callbacks);
        const auto run = service.submit("bot", "group", "create and verify artifact", "evidence-ids");
        const auto done = settled(service, run.run_id);
        CHECK(status(done) == "completed");
        CHECK(done.at("artifacts").as_array().front().as_string() == "artifact:test");
        const auto full = service.get(run.run_id);
        CHECK(std::any_of(full.at("messages").as_array().begin(), full.at("messages").as_array().end(), [](const auto& message) {
            return message.at("role").as_string() == "assistant" &&
                message.at("reasoning_content").as_string() == "reasoning attached to tool turn";
        }));
    }
}

void same_bot_serial_other_bots_parallel(const std::filesystem::path& root) {
    Gate gate;
    std::mutex mutex;
    std::map<std::string, int> active;
    std::atomic<int> total = 0, peak = 0;
    RunService* observed_service = nullptr;
    auto callbacks = base_callbacks();
    callbacks.configuration = [&](const RunExecutionContext& context) {
        CHECK(observed_service->get(context.run_id).at("botId").as_string() == context.bot_id);
        ModelConfig config; config.model = context.bot_id; return config;
    };
    callbacks.model = [&](const ModelConfig& config, const auto&, const auto&, ModelChunk, std::stop_token stop) {
        { std::unique_lock lock(mutex); CHECK(++active[config.model] == 1); }
        const auto now = ++total; peak.store(std::max(peak.load(), now));
        gate.arrive(); CHECK(gate.wait(stop));
        --total;
        { std::unique_lock lock(mutex); --active[config.model]; }
        return text_reply("done");
    };
    RunService service(root, callbacks, chat_options()); observed_service = &service;
    const auto a = service.submit("a", "group-1", "a1", "a1"); gate.expect(1);
    const auto a2 = service.submit("a", "group-2", "a2", "a2");
    const auto b = service.submit("b", "group-1", "b1", "b1"); gate.expect(2);
    CHECK(peak == 2); gate.release();
    CHECK(status(settled(service, a.run_id)) == "completed");
    CHECK(status(settled(service, a2.run_id)) == "completed");
    CHECK(status(settled(service, b.run_id)) == "completed");
}

void queue_pause_reorder(const std::filesystem::path& root) {
    std::mutex mutex;
    std::vector<std::string> order;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, std::stop_token) {
        std::unique_lock lock(mutex); order.push_back(messages.back().content); return text_reply("done");
    };
    RunService service(root, callbacks, chat_options());
    service.pause_queue("bot", "group", true);
    const auto first = service.submit("bot", "group", "first", "first", true);
    const auto second = service.submit("bot", "group", "second", "second", true);
    CHECK(service.has_group_activity("group"));
    CHECK(!service.has_group_activity("unrelated-group"));
    CHECK(service.brief_json(first.run_id).at("status").as_string() == "queued");
    service.reorder_queue("bot", "group", {second.run_id, first.run_id});
    service.pause_queue("bot", "group", false);
    CHECK(status(settled(service, first.run_id)) == "completed");
    CHECK(status(settled(service, second.run_id)) == "completed");
    CHECK(order == std::vector<std::string>({"second", "first"}));
    CHECK(!service.has_group_activity("group"));
}

void group_activity_waits_for_callback(const std::filesystem::path& root) {
    Gate model;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token) {
        model.arrive(); model.wait(); return text_reply("late result");
    };
    RunService service(root, callbacks, chat_options());
    const auto run = service.submit("bot", "group", "wait for callback", "guard-request");
    model.expect(1);
    CHECK(service.has_group_activity("group"));
    CHECK(status(service.cancel(run.run_id)) == "cancelled");
    CHECK(service.has_group_activity("group"));
    model.release();
    CHECK(status(settled(service, run.run_id)) == "cancelled");
    CHECK(!service.has_group_activity("group"));
}

void observer_disconnect_does_not_cancel(const std::filesystem::path& root) {
    Gate model, observer;
    auto callbacks = base_callbacks();
    callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token stop) {
        model.arrive(); CHECK(model.wait(stop)); return text_reply("survived disconnect");
    };
    RunService service(root, callbacks, chat_options());
    const auto run = service.submit("bot", "group", "work", "observer"); model.expect(1);
    const auto cursor = static_cast<std::uint64_t>(service.brief_json(run.run_id).at("lastSeq").as_number());
    std::jthread connection([&](std::stop_token stop) {
        observer.arrive(); service.wait_events(run.run_id, cursor, 5s, stop);
    });
    observer.expect(1); connection.request_stop(); connection.join();
    CHECK(status(service.brief_json(run.run_id)) == "running");
    model.release(); CHECK(status(settled(service, run.run_id)) == "completed");
}

void queued_restart_requires_resume_and_start(const std::filesystem::path& root) {
    std::string id;
    std::atomic<int> calls = 0;
    RunService* owner = nullptr;
    auto callbacks = base_callbacks();
    callbacks.configuration = [&](const RunExecutionContext& context) {
        CHECK(owner != nullptr);
        CHECK(owner->get(context.run_id).at("id").as_string() == context.run_id);
        return ModelConfig{};
    };
    callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token) { ++calls; return text_reply("explicitly resumed"); };
    auto options = chat_options(); options.start_paused = true;
    {
        RunService service(root, callbacks, options); owner = &service;
        id = service.submit("bot", "group", "queued before restart", "initial").run_id;
        CHECK(status(service.brief_json(id)) == "queued"); CHECK(calls == 0);
        service.shutdown();
    }
    owner = nullptr;
    {
        RunService service(root, callbacks, options);
        CHECK(status(service.brief_json(id)) == "interrupted"); CHECK(calls == 0);
        owner = &service;
        service.resume(id, "explicit-resume");
        CHECK(status(service.brief_json(id)) == "queued"); CHECK(calls == 0);
        service.start(); service.start();
        CHECK(status(settled(service, id)) == "completed"); CHECK(calls == 1);
    }
}

void bounded_context_and_segmented_events(const std::filesystem::path& root) {
    {
        std::atomic<int> calls = 0;
        auto callbacks = base_callbacks();
        callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk, std::stop_token) { ++calls; return text_reply("bad"); };
        auto options = chat_options(); options.max_context_chars = 800;
        RunService service(root / "oversize", callbacks, options);
        const auto run = service.submit("bot", "group", std::string(1000, 'x'), "oversize");
        CHECK(status(settled(service, run.run_id)) == "failed"); CHECK(calls == 0);
        CHECK(service.get(run.run_id).at("error").as_string().find("context_budget_exceeded") != std::string::npos);
    }
    std::string id;
    std::uint64_t sequence = 0;
    {
        auto callbacks = base_callbacks();
        callbacks.model = [&](const ModelConfig&, const auto&, const auto&, ModelChunk chunk, std::stop_token) {
            for (int i = 0; i < 140; ++i) chunk("text", std::string(256, 'a'));
            return text_reply("many persisted chunks");
        };
        RunService service(root / "segments", callbacks, chat_options());
        id = service.submit("bot", "group", "stream", "stream").run_id;
        sequence = static_cast<std::uint64_t>(settled(service, id).at("lastSeq").as_number());
        CHECK(sequence > 128);
        CHECK(all_events(service, id).size() == sequence);
        const auto page = service.events_after(id, 128, 3);
        CHECK(page.at("events").as_array().front().at("seq").as_number() == 129);
    }
    {
        auto callbacks = base_callbacks();
        RunService service(root / "segments", callbacks, chat_options());
        CHECK(static_cast<std::uint64_t>(service.get(id).at("lastSeq").as_number()) == sequence);
        CHECK(all_events(service, id).size() == sequence);
    }
    {
        int rounds = 0;
        auto callbacks = base_callbacks();
        callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
        callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, std::stop_token) {
            assert_pairs(messages);
            if (++rounds <= 6) return tool_reply({{"read-" + std::to_string(rounds), "read_artifact", "{}"}});
            CHECK(messages.size() < 14); return text_reply("read complete");
        };
        callbacks.execute_tool = [](const auto&, const auto&, auto) { return ToolExecution{std::string(500, 'x')}; };
        auto options = chat_options(); options.max_context_chars = 1900;
        RunService service(root / "pairs", callbacks, options);
        id = service.submit("bot", "group", "read", "pairs").run_id;
        CHECK(status(settled(service, id)) == "completed");
        CHECK(service.get(id).at("messages").as_array().size() >= 15);
    }
}

#ifdef _WIN32
int crash_child(const std::filesystem::path& root, bool during_tool) {
    auto callbacks = base_callbacks();
    callbacks.model = [](const ModelConfig&, const std::vector<ModelMessage>& messages,
                          const auto&, ModelChunk, std::stop_token) {
        if (std::any_of(messages.begin(), messages.end(), [](const auto& message) { return message.role == "tool"; })) std::_Exit(0);
        return tool_reply({{"crash-write", "write_artifact", R"({"value":1})"}});
    };
    callbacks.execute_tool = [&](const auto&, const auto&, auto) {
        std::ofstream output(root / "crash-artifact.txt"); output << "external action happened"; output.close();
        if (during_tool) std::_Exit(0);
        return ToolExecution{"created", false, {}, {"artifact:test"}, "read-back passed"};
    };
    RunService service(root, callbacks);
    service.submit("bot", "group", "crash task", "crash-request");
    // This is a deliberately abrupt process-level fixture. No service destructor
    // runs; the child exits only after the selected durable/uncertain boundary.
    Gate never;
    never.wait();
    return 7;
}

void crash_recovery(const std::filesystem::path& root, bool during_tool) {
    std::filesystem::create_directories(root);
    wchar_t executable[32768]{};
    const auto size = GetModuleFileNameW(nullptr, executable, 32768);
    CHECK(size > 0 && size < 32768);
    std::wstring command = L"\"" + std::wstring(executable) + L"\" " +
        (during_tool ? L"--crash-during-tool" : L"--crash-after-result") + L" \"" + root.wstring() + L"\"";
    STARTUPINFOW startup{}; startup.cb = sizeof(startup);
    PROCESS_INFORMATION process{};
    CHECK(CreateProcessW(executable, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                         nullptr, root.c_str(), &startup, &process));
    const auto waited = WaitForSingleObject(process.hProcess, 10000);
    if (waited != WAIT_OBJECT_0) TerminateProcess(process.hProcess, 8);
    DWORD exit_code = 0; GetExitCodeProcess(process.hProcess, &exit_code);
    CloseHandle(process.hThread); CloseHandle(process.hProcess);
    CHECK(waited == WAIT_OBJECT_0); CHECK(exit_code == 0);
    CHECK(std::filesystem::exists(root / "crash-artifact.txt"));
    int model_calls = 0, writes = 0, reads = 0;
    auto callbacks = base_callbacks();
    callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
    callbacks.model = [&](const ModelConfig&, const auto& messages, const auto&, ModelChunk, std::stop_token) {
        assert_pairs(messages);
        if (++model_calls == 1) return tool_reply({{"retry-with-new-id", "write_artifact", R"({"value":1})"}});
        if (during_tool && model_calls == 2) return tool_reply({{"verify-crash", "read_artifact", "{}"}});
        return tool_reply({finish_call()});
    };
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        if (call.name == "write_artifact") ++writes; else ++reads;
        return ToolExecution{"artifact inspected", false, {}, {"artifact:test"}, "read-back passed"};
    };
    RunService service(root, callbacks);
    const auto runs = service.list(); CHECK(runs.as_array().size() == 1);
    const auto id = runs.as_array().front().at("id").as_string();
    CHECK(status(service.brief_json(id)) == "interrupted"); CHECK(model_calls == 0);
    CHECK(service.get(id).at("tools").as_array().front().at("state").as_string() == (during_tool ? "uncertain" : "finished"));
    service.resume(id, "resume-after-crash");
    CHECK(status(settled(service, id)) == "completed"); CHECK(writes == 0);
    CHECK(reads == (during_tool ? 1 : 0));
}
#endif

void private_conversation_snapshot(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    std::atomic_int calls{};
    callbacks.system_prompt = [](const auto&) { return "INTERNAL_SYSTEM_NOT_EXPORTED"; };
    callbacks.model = [&](const auto&, const auto&, const auto&, auto chunk, auto) {
        chunk("thinking", "INTERNAL_THINKING_NOT_EXPORTED");
        return text_reply("public-answer-" + std::to_string(++calls));
    };
    std::vector<Message> before;
    {
        RunService service(root, callbacks, chat_options());
        const auto one = service.submit("private-owner", "", "原始要求", "private-first");
        CHECK(status(settled(service, one.run_id)) == "completed");
        service.resume(one.run_id, "private-next", "补充要求");
        CHECK(status(settled(service, one.run_id)) == "completed");
        const auto grouped = service.submit("private-owner", "group-private", "GROUP_MUST_NOT_APPEAR", "group-only");
        CHECK(status(settled(service, grouped.run_id)) == "completed");
        const auto other = service.submit("private-other", "", "OTHER_MUST_NOT_APPEAR", "other-only");
        CHECK(status(settled(service, other.run_id)) == "completed");
        const auto erased = service.submit("private-owner", "", "ERASED_MUST_NOT_APPEAR", "erased-only");
        CHECK(status(settled(service, erased.run_id)) == "completed"); service.erase(erased.run_id);
        before = service.private_conversation("private-owner");
        CHECK(before.size() == 4);
        CHECK(before[0].text == "原始要求" && before[1].text == "public-answer-1");
        CHECK(before[2].text == "补充要求" && before[3].text == "public-answer-2");
        for (const auto& row : before) {
            CHECK(row.bot_id == "private-owner" && row.group_id.empty() && row.mode == Mode::Work);
            CHECK(row.created_at_ms > 0 && !row.context);
            CHECK(row.text.find("INTERNAL_") == std::string::npos);
        }
        bool limited = false;
        try { (void)service.private_conversation("private-owner", 3); }
        catch (const StoreError& error) { limited = error.code() == StoreErrorCode::LimitExceeded; }
        CHECK(limited); limited = false;
        try { (void)service.private_conversation("private-owner", 20000, 8); }
        catch (const StoreError& error) { limited = error.code() == StoreErrorCode::LimitExceeded; }
        CHECK(limited);
        CHECK(service.private_conversation("empty-owner").empty());
    }
    RunService reopened(root, callbacks, chat_options());
    const auto after = reopened.private_conversation("private-owner"); CHECK(after.size() == before.size());
    for (std::size_t i = 0; i < after.size(); ++i) {
        CHECK(after[i].text == before[i].text && after[i].actor == before[i].actor && after[i].created_at_ms == before[i].created_at_ms);
    }
    CHECK(calls == 5);
}
void file_batch_journal_recovery(const std::filesystem::path& root) {
    using namespace std::filesystem;
    int calls=0;
    std::atomic_int reads=0;
    std::string id;
    std::vector<Json> notified;
    std::map<std::string,std::uint64_t> captured;
    auto callbacks=base_callbacks();
    callbacks.tools=[](const auto&){return std::vector<ModelTool>{{"read_file","Read a file",Json::Object{{"type","object"}}}};};
    callbacks.is_read_only_tool=[](std::string_view name){return name=="read_file";};
    callbacks.model=[&](const auto&,const auto& messages,const auto&,ModelChunk,auto){
        assert_pairs(messages);
        if (++calls>5) return text_reply("Batch completed");
        std::vector<ToolCall> tools;
        for (int i=0;i<16;++i) {
            const auto index=std::to_string((calls-1)*16+i);
            tools.push_back({"r"+index,"read_file","{\"path\":\"f"+index+".txt\"}"});
        }
        return tool_reply(std::move(tools));
    };
    callbacks.execute_tool=[&](const ToolCall& call,const auto&,auto) {
        ++reads;
        return ToolExecution{"read "+call.id+"\n第二行",call.id=="r12",Json::Object{{"receipt",call.id}}};
    };
    callbacks.event=[&](const Json& event) {
        auto copy=event.as_object();
        copy.erase("botId");copy.erase("groupId");
        notified.emplace_back(std::move(copy));
        const auto type=event.at("type").as_string();
        const auto seq=static_cast<std::uint64_t>(event.at("seq").as_number());
        if (type!="tool_started" && type!="tool_result") return;
        const auto label=seq==128?"boundary":seq==129?"next":type;
        if (captured.contains(label)) return;
        const auto rid=event.at("runId").as_string();
        const auto dest=root/label/"runs";
        create_directories(dest);
        std::filesystem::copy(root/"live"/"runs"/rid,dest/rid,copy_options::recursive);
        captured[label]=seq;
    };
    RunOptions options;
    options.enable_parallel_readonly_tools=true;
    options.max_snapshot_bytes=16U*1024U*1024U;
    {
        RunService service(root/"live",callbacks,options);
        id=service.submit("bot","","inspect each file","read-many").run_id;
        CHECK(status(settled(service,id))=="completed");
        const auto events=all_events(service,id);
        CHECK(events.size()==notified.size());
        for (std::size_t i=0;i<events.size();++i) CHECK(events[i].dump()==notified[i].dump());
    }
    CHECK(calls==6 && reads==80);
    CHECK(captured.size()==4);
    callbacks.event={};
    for (const auto& [label,seq]:captured) {
        const auto dir=root/label/"runs"/id;
        std::ifstream f(dir/"snapshot.json",std::ios::binary);
        const auto snap=Json::parse(std::string{std::istreambuf_iterator<char>(f),std::istreambuf_iterator<char>()});
        f.close();
        const auto end=static_cast<std::uint64_t>(snap.at("sequence").as_number());
        const auto count=static_cast<std::uint64_t>(snap.at("fileReadBatch").at("count").as_number());
        CHECK(count>=2 && count<=16);
        const auto start=end-count+1;
        CHECK(seq>=start && seq<=end);
        const auto segment=(end-1)/128*128+1;
        std::string filename=std::to_string(segment);
        filename=std::string(20-filename.size(),'0')+filename+".jsonl";
        const auto journal=dir/"events"/filename;
        // Test both a completely missing group and a partial append. Keep
        // the earlier committed prefix byte-for-byte, even across segment 128.
        const auto keep=label=="tool_result"||label=="boundary"?count/2:0;
        std::ifstream source(journal,std::ios::binary);
        std::string line,bytes;
        for (auto n=segment;n<start+keep;++n) {
            CHECK(static_cast<bool>(std::getline(source,line)));
            bytes+=line+'\n';
        }
        source.close();
        std::ofstream damaged(journal,std::ios::binary|std::ios::trunc);
        damaged<<bytes;
        if (keep) damaged<<"{\"seq\":";
        damaged.close();
        RunService service(root/label,callbacks,options);
        CHECK(status(service.brief_json(id))=="interrupted");
        const auto events=all_events(service,id);
        CHECK(events.size()==end+1);
        for (std::size_t i=0;i<end;++i) CHECK(events[i].dump()==notified[i].dump());
        CHECK(calls==6 && reads==80);
    }
}

void reply_metrics_lifecycle(const std::filesystem::path& root) {
    int calls=0;
    auto callbacks=base_callbacks();
    callbacks.is_read_only_tool=[](std::string_view name){return name=="read_artifact";};
    callbacks.compaction_limits=[](const auto&,const auto&){
        WorkCompactionLimits limits; limits.context_tokens=1048576;limits.output_tokens=8192;
        limits.buffer_tokens=8192;limits.summary_output_tokens=2048;return limits;
    };
    callbacks.execute_tool=[](const auto&,const auto&,auto) {return ToolExecution{"fixture",false,{},{"artifact:test"},"read-back passed"};};
    callbacks.model=[&](const auto&,const auto& messages,const auto&,ModelChunk,auto){
        assert_pairs(messages);
        ++calls;
        auto reply=calls==70 ? tool_reply({finish_call("done")}) : tool_reply({{"check-"+std::to_string(calls),
            "read_artifact","{\"pass\":"+std::to_string(calls)+"}"}});
        reply.cached_input_tokens=calls==68 ? 11 : 4;
        reply.thinking_tokens=calls==69 ? 21 : 8;
        reply.reasoning_content="PRIVATE-THOUGHT";
        return reply;
    };
    std::string id,persisted;
    RunOptions options;
    options.max_tool_rounds=0;
    options.lazy_terminal_hydration=true;
    {
        RunService service(root,callbacks,options);
        id=service.submit("bot","","read the file","many-replies").run_id;
        CHECK(status(settled(service,id))=="completed" && calls==70);
        const auto usage=service.usage_snapshot(id,true);
        const auto& rows=usage.at("nativeReplies").as_array();
        CHECK(rows.size()==64 && rows.front().at("number").as_number()==7 && rows.back().at("number").as_number()==70);
        CHECK(rows[61].at("cached").is_null() && rows[62].at("thinking").is_null());
        CHECK(rows[63].at("thinking").as_number()==8 && rows[63].at("output").as_number()==20);
        const auto& totals=usage.at("contextUsage").at("nativeUsage");
        CHECK(totals.at("requests").as_number()==70 && totals.at("output").as_number()==1400);
        CHECK(totals.at("missingCache").as_number()==1);
        persisted=usage.at("nativeReplies").dump();
        CHECK(usage.dump().find("PRIVATE-THOUGHT")==std::string::npos);
        CHECK(!service.brief_json(id).find("nativeReplies") && !service.usage_snapshot(id).find("nativeReplies"));
    }
    {
        RunService service(root,callbacks,options);
        CHECK(service.usage_snapshot(id,true).at("nativeReplies").dump()==persisted);
        CHECK(calls==70);
    }
    const auto path=root/"runs"/id/"snapshot.json";
    std::ifstream input(path,std::ios::binary);
    const std::string bytes{std::istreambuf_iterator<char>(input),std::istreambuf_iterator<char>()};
    input.close();
    auto snapshot=Json::parse(bytes);
    snapshot.at("nativeReplyMetrics").as_array()[0].as_array()[3]="private-field";
    std::ofstream output(path,std::ios::binary|std::ios::trunc);
    output<<snapshot.dump();output.close();
    options.lazy_terminal_hydration=false;
    RunService restored(root,callbacks,options);
    CHECK(restored.usage_snapshot(id,true).at("nativeReplies").as_array().empty());
    CHECK(status(restored.get(id))=="completed" && calls==70);
}

void work_compaction_lifecycle(const std::filesystem::path& root, const std::string& scenario) {
    Gate summarizing;
    std::atomic_int model_calls{0}, summary_calls{0}, reads{0};
    auto callbacks = base_callbacks();
    callbacks.is_read_only_tool = [](std::string_view name) { return name == "read_artifact"; };
    callbacks.compaction_limits = [&](const auto&, const auto&) {
        WorkCompactionLimits limits;
        limits.context_tokens = scenario == "overflow" || scenario == "missing-old-provider" ? 1048576 : 32768;
        limits.output_tokens = 8192; limits.buffer_tokens = 8192;
        if (scenario == "large-output-cap") { limits.output_tokens = 30000; limits.buffer_tokens = 65536; }
        limits.summary_output_tokens = 2048; return limits;
    };
    callbacks.compaction_configuration = [&](const auto&, const ModelConfig& current, const Json& previous) {
        if (scenario == "missing-old-provider") throw std::runtime_error("Removed provider, not needed for a small request");
        if (model_calls >= 1) {
            CHECK(previous.is_object() && previous.at("model").as_string() == "bot");
            CHECK(!previous.find("apiKey") && !previous.find("api_key") && !previous.find("baseUrl"));
        }
        return current;
    };
    callbacks.compaction_model = [&](const auto&, const auto& messages, const auto& tools, ModelChunk, std::stop_token stop) {
        CHECK(tools.empty()); CHECK(!messages.empty());
        const auto pass = ++summary_calls;
        if ((scenario == "cancel" || scenario == "steer") && pass == 1) {
            summarizing.arrive(); (void)summarizing.wait(stop);
            return text_reply("STALE_SUMMARY: a result from before the input revision changed.");
        }
        if (scenario == "failure") throw std::runtime_error("Untrusted upstream error must not be persisted");
        return text_reply("FRESH_SUMMARY: Three earlier read operations were performed; their original receipts remain authoritative.");
    };
    callbacks.execute_tool = [&](const auto& call, const auto&, auto) {
        CHECK(call.name == "read_artifact"); ++reads;
        return ToolExecution{"Actual synthetic read", false, {}, {"artifact:test"}, "read-back passed"};
    };
    callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& messages, const auto&, ModelChunk, auto) {
        assert_pairs(messages);
        const auto pass = ++model_calls;
        if (scenario == "missing-old-provider") return text_reply("Small request completed without old provider");
        if (scenario == "large-output-cap") {
            CHECK(work_context_tokens(messages) > 2768);
            CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& message) { return message.content == std::string(19000, 'u'); }));
            return text_reply("Request completed with adjustable output reservation");
        }
        if (pass <= 3) {
            auto reply = tool_reply({{"read-" + std::to_string(pass), "read_artifact", "{\"pass\":" + std::to_string(pass) + "}"}});
            reply.text = std::string(28000, static_cast<char>('a' + pass)); return reply;
        }
        if (scenario == "overflow") throw ModelError(ModelFailure::ContextWindowExceeded, "Model context window exceeded");
        CHECK(scenario == "steer" || scenario == "failure");
        if (scenario == "steer")
            CHECK(std::any_of(messages.begin(), messages.end(), [](const auto& m) { return m.role == "user" && m.content == "new instruction"; }));
        else
            CHECK(std::count_if(messages.begin(), messages.end(), [](const auto& m) { return m.role == "assistant" && m.content.size() == 28000; }) == 3);
        CHECK(std::none_of(messages.begin(), messages.end(), [](const auto& m) { return m.content.find("STALE_SUMMARY") != std::string::npos; }));
        return tool_reply({finish_call()});
    };
    auto options = RunOptions{};
    options.start_paused = true;
    if (scenario == "missing-old-provider" || scenario == "large-output-cap") options.require_verified_finish = false;
    std::string id;
    {
        RunService service(root, callbacks, options);
        id = service.submit("bot", "", scenario == "large-output-cap" ? std::string(19000, 'u') : "original instruction", "initial").run_id;
        CHECK(service.context_usage(id).is_null());
        CHECK(model_calls == 0 && summary_calls == 0);
        service.start();
        if (scenario == "steer" || scenario == "cancel") {
            summarizing.expect(1);
            const auto usage = service.context_usage(id);
            CHECK(usage.at("compacting").as_bool());
            CHECK(usage.at("inputTokens").as_number() > 21000);
            CHECK(usage.at("contextWindow").as_number() == 32768);
            if (scenario == "cancel") (void)service.cancel(id);
            else (void)service.steer(id, "new instruction", "steer");
        }
        const auto final = settled(service, id);
        CHECK(status(final) == (scenario == "cancel" ? "cancelled" : scenario == "overflow" ? "interrupted" : "completed"));
        const auto full = service.get(id);
        const auto usage = service.context_usage(id);
        CHECK(usage.dump() == full.at("contextUsage").dump());
        CHECK(usage.at("inputTokens").as_number() > 0);
        CHECK(!usage.at("compacting").as_bool());
        const bool measured=scenario!="cancel" && scenario!="overflow";
        CHECK(usage.at("providerReported").as_bool()==measured);
        if (measured) {
            CHECK(usage.at("inputTokens").as_number()==10);
            CHECK(usage.at("projectedInputTokens").as_number()>0);
        }
        CHECK(usage.at("seq").as_number() <= full.at("sequence").as_number());
        CHECK(usage.dump().find("SUMMARY") == std::string::npos);
        const auto projection=usage.at(measured?"projectedInputTokens":"inputTokens").as_number();
        if (scenario == "steer" || scenario == "overflow") CHECK(projection < 12000);
        if (scenario == "failure") CHECK(projection > 21000);
        const auto& totals=usage.at("nativeUsage");
        CHECK(totals.at("requests").as_number()==(measured?model_calls.load():3));
        CHECK(totals.at("missingCache").as_number()==totals.at("requests").as_number());
        CHECK(totals.at("input").as_number()==10*totals.at("requests").as_number());
        const auto details=service.usage_snapshot(id,true);
        CHECK(details.at("nativeReplies").as_array().size()==static_cast<std::size_t>(totals.at("requests").as_number()));
        if (scenario=="steer") CHECK(details.at("nativeReplies").as_array().back().at("compacted").as_bool());
        // This case rejects both the original request and its compacted retry.
        // A rejected HTTP request must not overwrite a successful reply.
        if (scenario=="overflow") CHECK(!details.at("nativeReplies").as_array().back().at("compacted").as_bool());
        const auto saved_state = work_compaction_state_from_json(full.at("workCompaction"));
        if (scenario == "missing-old-provider" || scenario == "large-output-cap") { CHECK(model_calls == 1); CHECK(summary_calls == 0); }
        else {
            CHECK(reads == 3);
            std::size_t original_segments = 0;
            for (const auto& row : full.at("messages").as_array())
                if (row.at("role").as_string() == "assistant" && row.at("content").as_string().size() == 28000) ++original_segments;
            CHECK(original_segments == 3);
            if (scenario == "steer" || scenario == "overflow") CHECK(saved_state.summary.find("FRESH_SUMMARY") != std::string::npos);
            else CHECK(saved_state.summary.empty());
            if (scenario == "steer") CHECK(summary_calls == 2 && model_calls == 4);
            if (scenario == "cancel") CHECK(summary_calls == 1 && model_calls == 3);
            if (scenario == "failure") CHECK(summary_calls == 1 && model_calls == 4);
            if (scenario == "overflow") CHECK(summary_calls == 1 && model_calls == 5);
            for (const auto& event : all_events(service, id)) {
                CHECK(event.dump().find("STALE_SUMMARY") == std::string::npos);
                CHECK(event.dump().find("Untrusted upstream error") == std::string::npos);
            }
        }
    }
    if (scenario == "cancel") {
        const auto path = root / "runs" / id / "snapshot.json";
        std::ifstream input(path, std::ios::binary);
        const std::string bytes{std::istreambuf_iterator<char>(input), std::istreambuf_iterator<char>()};
        input.close();
        auto snapshot = Json::parse(bytes).as_object();
        snapshot["workCompaction"] = Json::Object{{"version", 999}, {"summary", "Invalid derived cache"}};
        auto usage = snapshot.at("contextUsage").as_object();
        usage["compacting"] = true; usage["privateField"] = "must not be exposed";
        snapshot["contextUsage"] = std::move(usage);
        std::ofstream output(path, std::ios::binary | std::ios::trunc); output << Json(std::move(snapshot)).dump();
    }
    const auto before = model_calls.load();
    {
        RunService restored(root, callbacks, options);
        const auto full = restored.get(id);
        CHECK(model_calls == before);
        CHECK(!restored.context_usage(id).at("compacting").as_bool());
        CHECK(!restored.context_usage(id).find("privateField"));
        const auto saved_state = work_compaction_state_from_json(full.at("workCompaction"));
        if (scenario == "steer" || scenario == "overflow") CHECK(saved_state.summary.find("FRESH_SUMMARY") != std::string::npos);
        else CHECK(saved_state.summary.empty());
    }
}
void provider_context_telemetry(const std::filesystem::path& root, bool reported) {
    auto callbacks = base_callbacks();
    std::atomic_int calls{0};
    callbacks.model = [&](const auto&, const auto&, const auto&, ModelChunk, auto) {
        ++calls; return ModelReply{"Final private answer", {}, reported ? 3210 : 0, 50};
    };
    auto options = chat_options(); options.start_paused = true;
    std::string id;
    {
        RunService service(root, callbacks, options);
        id = service.submit("bot", "", "Private source text", "request").run_id;
        for (int i = 0; i < 10; ++i) CHECK(service.context_usage(id).is_null());
        CHECK(calls == 0);
        service.start(); CHECK(status(settled(service, id)) == "completed");
        const auto usage = service.context_usage(id);
        if (reported) {
            CHECK(usage.at("inputTokens").as_number() == 3210);
            CHECK(usage.at("contextWindow").as_number() == 0);
            CHECK(usage.at("providerReported").as_bool() && !usage.at("compacting").as_bool());
            CHECK(usage.dump().find("private") == std::string::npos);
        } else CHECK(usage.is_null());
    }
    RunService restored(root, callbacks, options);
    CHECK(calls == 1);
    if (reported) CHECK(restored.context_usage(id).at("inputTokens").as_number() == 3210);
    else CHECK(restored.context_usage(id).is_null());
}
void partial_finish_evidence(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    callbacks.tools = [](const auto&) {
        return std::vector<ModelTool>{{"team_status", "Synthetic partial team evidence", Json::Object{{"type", "object"}}}};
    };
    int calls = 0;
    callbacks.model = [&](const auto&, const auto&, const auto&, auto, auto) {
        ++calls;
        if (calls == 1) return tool_reply({{"status", "team_status", "{}"}});
        if (calls == 2) return tool_reply({{"finish-complete", "task_finish",
            R"({"summary":"Incorrect complete claim","artifacts":["artifact:partial"],"verification":"team partial evidence","deliveryMode":"complete"})"}});
        return tool_reply({{"finish-partial", "task_finish",
            R"({"summary":"部分交付：仅已完成成果","artifacts":["artifact:partial"],"verification":"team partial evidence","deliveryMode":"partial"})"}});
    };
    callbacks.is_read_only_tool = [](std::string_view name) { return name == "team_status"; };
    callbacks.execute_tool = [](const ToolCall& call, const auto&, auto) {
        CHECK(call.name == "team_status");
        return ToolExecution{"partial team state", false, Json::Object{{"deliveryState", "partial"}},
            {"artifact:partial"}, "team partial evidence"};
    };
    RunService service(root, callbacks, chat_options());
    const auto id = service.submit("alpha", "group", "Partial group result", "partial").run_id;
    const auto run = settled(service, id);
    CHECK(status(run) == "partial");
    CHECK(run.at("response").as_string().find("部分交付") != std::string::npos);
    CHECK(run.at("error").as_string().empty());
    CHECK(run.at("artifacts").as_array().size() == 1);
    const auto full = service.get(id);
    bool rejected_complete = false, accepted_partial = false;
    for (const auto& receipt : full.at("tools").as_array()) {
        if (receipt.at("call").at("name").as_string() != "task_finish") continue;
        if (receipt.at("call").at("id").as_string() == "finish-complete" && receipt.at("execution").at("error").as_bool()) rejected_complete = true;
        if (receipt.at("call").at("id").as_string() == "finish-partial" && !receipt.at("execution").at("error").as_bool()) accepted_partial = true;
    }
    CHECK(rejected_complete && accepted_partial);
}
void named_file_delivery(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    int round = 0;
    callbacks.model = [&](const auto&, const auto&, const auto&, auto, auto) {
        if (++round == 1) return tool_reply({{"notes", "write_artifact", "{}"}});
        if (round > 4) throw std::runtime_error("Missing output did not stop the run");
        return tool_reply({{"finish-" + std::to_string(round), "task_finish",
            R"({"summary":"Failure documented","evidenceCallIds":["notes"]})"}});
    };
    callbacks.execute_tool = [](const auto&, const auto&, auto) {
        return ToolExecution{"notes saved", false, {}, {"scratch/notes.md"}, "notes verified"};
    };
    RunOptions options;
    options.auto_bind_verified_receipts = true;
    RunService service(root, callbacks, options);
    const auto id = service.submit("worker", "", "读取 input.txt 后创建 “deliveries/report.txt”。", "start").run_id;
    const auto result = settled(service, id);
    CHECK(status(result) == "interrupted");
    CHECK(result.at("error").as_string().find("deliveries/report.txt") != std::string::npos);
    CHECK(round == 4);
}

void named_file_delivery_rename_variants(const std::filesystem::path& root) {
    struct Case {
        const char* tag;
        std::vector<std::string> inputs;
        std::vector<std::string> artifacts;
        bool expect_completed;
        std::string expect_missing;
        std::string proof_scope = {};
    };
    const std::vector<Case> cases = {
        {"task-delivery", {"创建 report.txt。"}, {"L:/Work/deliverables/report.txt"},true,"","task"},
        {"task-legacy", {"创建 release/report.txt。"}, {"L:/Work/deliverable/release/report.txt"},true,"","task"},
        {"task-folder", {"创建 release/report.txt。"}, {"L:/Work/deliverables/release/report.txt"},true,"","task"},
        {"task-backup", {"创建 report.txt。"}, {"L:/Work/deliverables/backup/report.txt"},false,"report.txt","task"},
        {"task-other", {"创建 report.txt。"}, {"L:/Work/scratch/report.txt"},false,"report.txt","task"},
        {"task-outside", {"创建 report.txt。"}, {"L:/Work2/deliverables/report.txt"},false,"report.txt","task"},
        {"project-folder", {"创建 report.txt。"}, {"L:/Work/deliverables/report.txt"},false,"report.txt","project"},
        {"task-explicit", {"创建 deliverables/report.txt。"}, {"L:/Work/deliverables/report.txt"},true,"","task"},
        {"task-distinct", {"创建 report.txt 和 deliverables/report.txt。"}, {"L:/Work/deliverables/report.txt"},false,"report.txt","task"},
        {"a1-final-output-file",
         {"请合并写入 burst-report.txt 后交付。", "把最终输出文件改名为 burst-supp-5.txt。"},
         {"burst-supp-5.txt"}, true, ""},
        {"a2-gaiwei-filename",
         {"请写入 report.txt 后交付。", "把最终输出文件名改为 supp-5.txt。"},
         {"supp-5.txt"}, true, ""},
        {"gaicheng-target-file",
         {"生成 draft.md。", "把目标文件改成 final.md。"},
         {"final.md"}, true, ""},
        {"xiugaiwei-result-file",
         {"创建 old.json。", "把结果文件修改为 new.json。"},
         {"new.json"}, true, ""},
        {"no-space-cn-explicit-old",
         {"创建 a.txt 与 b.txt。", "把a.txt改为c.txt。"},
         {"b.txt", "c.txt"}, true, ""},
        {"multi-file-generic-must-not-clear-all",
         {"创建 a.txt 与 b.txt。", "把最终输出文件改为 c.txt。"},
         {"c.txt"}, false, "a.txt"},
        {"prefix-collision-protected",
         {"创建 report.txt。", "把 other_report.txt 改为 other.txt。"},
         {"other.txt"}, false, "report.txt"},
        {"readonly-gaiwei-not-treated-as-output",
         {"请写入 report.txt。", "请改为读取参考文件 ref.txt。"},
         {"report.txt"}, true, ""},
        {"other-required", {"创建 a.txt 和 b.txt。","把a.txt改为c.txt。"}, {"c.txt"}, false,"b.txt"},
        {"other-only", {"创建 a.txt 和 b.txt。","把a.txt改为c.txt。"}, {"b.txt"}, false,"c.txt"},
        {"successive", {"创建“初稿.md”。","把初稿.md更名为“第 二稿.md”。","把“第 二稿.md”的文件名修改成 final.md。"}, {"final.md"},true,""},
        {"unrelated", {"创建“原件.md”。","把“参考.md”改为说明.md。"}, {"原件.md"},true,""},
        {"negative", {"创建 a.txt 与 b.txt。","不要改名为 b.txt。"}, {"a.txt"},false,"b.txt"},
        {"chinese-prefix", {"创建 report.txt。","把原report.txt改为 c.txt。"}, {"c.txt"},false,"report.txt"},
        {"path-suffix", {"创建 report.txt。","把 dir/report.txt 改为 c.txt。"}, {"c.txt"},false,"report.txt"},
        {"input-label", {"创建 a.txt。","把输入文件名改为 b.txt。"}, {"b.txt"},false,"a.txt"},
        {"no-spaces", {"创建a.txt和b.txt。","把a.txt改成c.txt。"}, {"c.txt"},false,"b.txt"},
        {"no-spaces-all", {"创建a.txt和b.txt。","把a.txt改成c.txt。"}, {"b.txt","c.txt"},true,""},
        {"negated-rename", {"创建a.txt。","不要把 a.txt 改为 b.txt。"}, {"a.txt"},true,""},
        {"negated-label", {"创建a.txt。","请不要将最终输出文件名改为 b.txt。"}, {"a.txt"},true,""},
        {"filename-prefix", {"创建文件清单.txt，参考 input.txt。"}, {"文件清单.txt"},true,""},
        {"quoted-path", {"创建“one/a.txt”和“two/a.txt”。","将“one/a.txt”修改为“one/b.txt”。"}, {"one/b.txt"},false,"two/a.txt"},
        {"root-and-copy", {"创建 ./report.txt 和 backup/report.txt。"}, {"backup/report.txt"},false,"report.txt"},
        {"subdir-suffix", {"生成 release/report.txt。"}, {"old/release/report.txt"},false,"release/report.txt"},
        {"relative-folder", {"创建 release/report.txt。"}, {"Release\\draft\\..\\REPORT.txt"},true,""},
        {"separate-directories", {"创建 release/report.txt 和 backup/report.txt。"}, {"release/report.txt","backup/report.txt"},true,""},
        {"target-abs", {"创建 L:/Project/result.txt。"}, {"L:\\Project\\result.txt"},true,""},
        {"restore-both", {"核对 late.txt，补齐 uncertain.txt 和 exhausted.txt 并逐一读回。"}, {"notes.txt"},false,R"(["exhausted.txt","uncertain.txt"])"},
        {"restore-ordered", {"分别补齐缺失的 a.txt、b.txt 和 c.txt。"}, {"b.txt"},false,R"(["a.txt","c.txt"])"},
        {"restore-quoted", {"补交“表 A.txt”和“表 B.txt”。"}, {"表 a.txt","表 b.txt"},true,""},
        {"restore-negative", {"创建 ok.txt。别补齐 ignore.txt，不用补交 skip.txt。"}, {"ok.txt"},true,""},
        {"restore-rename", {"补齐 a.txt、b.txt。","把 b.txt 改名为 c.txt。"}, {"a.txt","c.txt"},true,""},
        {"two-actions", {"创建a.txt、生成b.txt。"}, {"a.txt","b.txt"},true,""},
        {"input-not-output", {"创建a.txt和读取参考.md。"}, {"a.txt"},true,""},
        {"multiple", {"生成“甲.txt”、“乙.txt”和“丙.txt”。","将乙.txt更名为丁.txt。"}, {"甲.txt","丙.txt","丁.txt"},true,""},
    };
    for (const auto& tc : cases) {
        auto callbacks = base_callbacks();
        int round = 0;
        callbacks.model = [&](const auto&, const auto&, const auto&, auto, auto) {
            if (++round == 1) return tool_reply({{"w", "write_artifact", "{}"}});
            if (round > 4) throw std::runtime_error("run did not settle");
            return tool_reply({{"fin-" + std::to_string(round), "task_finish",
                R"({"summary":"done","evidenceCallIds":["w"]})"}});
        };
        callbacks.execute_tool = [&](const auto&, const auto&, auto) {
            ToolExecution out{"saved", false, {}, tc.artifacts, "verified"};
            out.file_proofs = Json::Object{};
            if (!tc.proof_scope.empty())
                for (const auto& path : tc.artifacts)
                    out.file_proofs[path] = Json::Object{{"root","L:/Work"},{"scope",tc.proof_scope}};
            return out;
        };
        if (!tc.proof_scope.empty()) callbacks.check_delivery_files = [](const Json&, std::stop_token,auto*) {
            return std::string{};
        };
        RunOptions options;
        options.auto_bind_verified_receipts = true;
        RunService svc(root / tc.tag, callbacks, options);
        svc.pause_queue("worker", "", true);
        const auto id = svc.submit("worker", "", tc.inputs[0], "r0").run_id;
        for (std::size_t i = 1; i < tc.inputs.size(); ++i)
            CHECK(svc.steer(id, tc.inputs[i], "r" + std::to_string(i)).steered);
        svc.pause_queue("worker", "", false);
        const auto res = settled(svc, id);
        if (tc.expect_completed) {
            CHECK(status(res) == "completed");
        } else {
            CHECK(status(res) == "interrupted");
            CHECK(res.at("error").as_string().find("missing_requested_artifact:") != std::string::npos);
            CHECK(res.at("error").as_string().find(tc.expect_missing) != std::string::npos);
        }
    }
}


void failed_acceptance(const std::filesystem::path& root) {
    auto cb = base_callbacks();
    auto original_tools = cb.tools;
    cb.tools = [original_tools](const auto& ctx) {
        auto list = original_tools(ctx);
        list.push_back({"sandbox_exec", "Run test", Json::Object{}});
        return list;
    };
    int round = 0;
    cb.model = [&](const auto&, const auto&, const auto&, auto, auto) {
        switch (++round) {
        case 1: return tool_reply({{"test", "sandbox_exec", R"({"argv":["npm","test"],"acceptanceCheck":true})"}});
        case 2: return tool_reply({{"file", "write_artifact", "{}"}});
        case 3: return tool_reply({{"bad", "task_finish", R"({"summary":"done","evidenceCallIds":["file"]})"}});
        case 4: return tool_reply({{"retry", "sandbox_exec", R"({"argv":["npm","test"],"cwd":"."})"}});
        case 5: return tool_reply({{"done", "task_finish", R"({"summary":"done","evidenceCallIds":["retry"]})"}});
        default: throw std::runtime_error("Unexpected extra round");
        }
    };
    cb.execute_tool = [](const ToolCall& call, const auto&, auto) {
        const bool failed = call.id == "test";
        if (call.name == "sandbox_exec")
            return ToolExecution{"test", failed, Json::Object{{"no_side_effects",true}}, {}, failed ? "" : "exit 0"};
        return ToolExecution{"verified", false, {}, {"result.txt"}, "verified"};
    };
    RunService service(root, cb);
    auto id = service.submit("worker", "", "Fix the regression and run tests", "start").run_id;
    CHECK(status(settled(service, id)) == "completed");
    CHECK(round == 5);
    const auto run = service.get(id);
    CHECK(run.at("tools").as_array().at(2).at("execution").at("result").as_string().starts_with("unresolved_acceptance_check:"));
}
void acceptance_after_write(const std::filesystem::path& root, bool sandbox) {
    auto cb = base_callbacks();
    const std::string exec = sandbox ? "sandbox_exec" : "host_exec";
    cb.tools = [exec](const auto&) {
        return std::vector<ModelTool>{{exec,"Test",Json::Object{}},{"write_file","Write",Json::Object{}}};
    };
    const std::string check_args = sandbox ? R"({"argv":["npm","test"],"acceptanceCheck":true})" :
                                        R"({"command":"npm test","acceptanceCheck":true})";
    const std::string write = R"({"scope":"project","path":"source.js","content":"changed"})";
    const std::string finish = R"({"summary":"Done","evidenceCallIds":["edit"]})";
    int round = 0, tests = 0, writes = 0;
    cb.model = [&](const auto&, const auto&, const auto&, auto, auto) {
        switch (++round) {
        case 1: return tool_reply({{"original",exec,check_args}});
        case 2: return tool_reply({{"edit","write_file",write}});
        case 3: return tool_reply({{"original",exec,check_args}});
        case 4: return tool_reply({{"premature","task_finish",finish}});
        case 5: return tool_reply({{"rerun",exec,check_args}});
        case 6: return tool_reply({{"edit","write_file",write}});
        case 7: return tool_reply({{"notes","write_file",R"({"scope":"task","path":"notes.txt"})"}});
        case 8: return tool_reply({{"final","task_finish",finish}});
        default: throw std::runtime_error("Unexpected extra round");
        }
    };
    cb.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        if (call.name == exec) ++tests;
        else ++writes;
        return ToolExecution{"ok", false, {}, {"source.js"}, "verified"};
    };
    RunService service(root, cb);
    auto id = service.submit("worker", "", "Update the source and check it", "request").run_id;
    CHECK(status(settled(service,id)) == "completed");
    CHECK(round == 8 && tests == 2 && writes == 2);
    const auto tools = service.get(id).at("tools").as_array();
    CHECK(tools.at(3).at("execution").at("result").as_string().starts_with("unresolved_acceptance_check: stale"));
}
void acceptance_restart(const std::filesystem::path& root) {
    auto cb = base_callbacks();
    cb.tools = [](const auto&) {
        return std::vector<ModelTool>{{"host_exec","Test",Json::Object{}},{"write_file","Write",Json::Object{}}};
    };
    const std::string args = R"({"command":"npm test","acceptanceCheck":true})";
    const auto write = [](std::string id) {
        return tool_reply({{id,"write_file",Json(Json::Object{{"scope","project"},{"path",id}}).dump()}});
    };
    const auto finish = [](std::string id) {
        return tool_reply({{id,"task_finish",R"({"summary":"Checked"})"}});
    };
    int round = 0, checks = 0;
    cb.model = [&](const auto&, const auto&, const auto&, auto, auto) {
        switch (++round) {
        case 1: return tool_reply({{"check-before","host_exec",args}});
        case 2: return write("change");
        case 3: case 4: case 5: return finish("blocked-"+std::to_string(round));
        case 6: return write("additional");
        case 7: return finish("still-blocked");
        case 8: return tool_reply({{"check-after","host_exec",args}});
        case 9: return finish("ready");
        case 10: return write("separate");
        case 11: return finish("new-task");
        default: throw std::runtime_error("Unexpected extra round");
        }
    };
    cb.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        if (call.name == "host_exec") ++checks;
        return ToolExecution{"ok",false,{},{"result.txt"},"verified"};
    };
    RunOptions options;
    options.auto_bind_verified_receipts = true;
    std::string id;
    {
        RunService service(root,cb,options);
        id=service.submit("worker","","Fix and test","first").run_id;
        CHECK(status(settled(service,id))=="interrupted");
        CHECK(round==5);
    }
    {
        RunService service(root,cb,options);
        service.resume(id,"restart");
        CHECK(status(settled(service,id))=="completed");
        CHECK(round==9 && checks==2);
        const auto tools=service.get(id).at("tools").as_array();
        CHECK(tools.at(6).at("execution").at("metadata").at("pendingAcceptance").at("attempt").as_number()==1);
    }
    {
        RunService service(root,cb,options);
        service.resume(id,"follow-up","Write a separate report");
        CHECK(status(settled(service,id))=="completed");
        CHECK(round==11 && checks==2);
    }
}
void windows_acceptance_replay(const std::filesystem::path& root, bool unknown) {
    auto cb = base_callbacks();
    cb.tools = [](const auto&) { return std::vector<ModelTool>{{"host_exec", "Windows command", Json::Object{}}}; };
    const std::string args = R"({"command":"python check.py","acceptanceCheck":true})";
    int round = 0, executions = 0;
    cb.model = [&](const auto&, const auto&, const auto&, auto, auto) {
        switch (++round) {
        case 1: return tool_reply({{"first", "host_exec", args}});
        case 2: return tool_reply({{"second", "host_exec", args}});
        case 3: return tool_reply({{"first", "host_exec", args}}); // replay the earlier success
        case 4: return tool_reply({{"stale", "task_finish", R"({"summary":"Done","evidenceCallIds":["first"]})"}});
        case 5: return tool_reply({{"fresh", "host_exec", args}});
        case 6: return tool_reply({{"last", "task_finish", R"({"summary":"Done","evidenceCallIds":["first"]})"}});
        default: return ModelReply{"Stopped", {}, 0, 0};
        }
    };
    cb.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        ++executions;
        if (call.id == "second") return ToolExecution{"test failed", true, Json::Object{{"execution_outcome_known", !unknown}}};
        return ToolExecution{"test passed", false, {}, {"report.txt"}, "exit 0"};
    };
    RunService service(root, cb);
    auto id = service.submit("worker", "", "Test the project", "request").run_id;
    CHECK(status(settled(service, id)) == (unknown ? "failed" : "completed"));
    const auto receipts = service.get(id).at("tools").as_array();
    CHECK(receipts.at(2).at("execution").at("metadata").at("reusedCommandReceipt").as_bool());
    CHECK(receipts.at(3).at("execution").at("result").as_string().starts_with("unresolved_acceptance_check:"));
    CHECK(receipts.at(4).at("execution").at("error").as_bool() == unknown);
    CHECK(executions == (unknown ? 2 : 3));
}
void resumed_delivery(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    int calls = 0, executions = 0;
    callbacks.model = [&](const auto&, const auto&, const auto&, auto, auto) {
        switch (++calls) {
        case 1: return tool_reply({{"draft", "write_artifact", R"({"stage":1})"}});
        case 2: return tool_reply({{"pause", "task_finish",
            R"({"summary":"Draft ready","deliveryMode":"partial","evidenceCallIds":["draft"]})"}});
        case 3: return tool_reply({{"final", "write_artifact", R"({"stage":2})"}});
        case 4: return tool_reply({{"bad-id", "task_finish",
            R"({"summary":"Bad citation","evidenceCallIds":["missing"]})"}});
        case 5: return tool_reply({{"done", "task_finish",
            R"({"summary":"Final ready","evidenceCallIds":["final"]})"}});
        default: throw std::runtime_error("Unexpected extra model round");
        }
    };
    callbacks.execute_tool = [&](const ToolCall& call, const auto&, auto) {
        ++executions;
        const bool draft = call.id == "draft";
        return ToolExecution{"verified", false, Json::Object{{"deliveryState", draft ? "partial" : "complete"}},
            {draft ? "draft.txt" : "final.txt"}, draft ? "draft checked" : "final checked"};
    };
    RunOptions options;
    options.auto_bind_verified_receipts = true;
    RunService service(root, callbacks, options);
    const auto id = service.submit("alpha", "group", "Prepare a report", "start").run_id;
    CHECK(status(settled(service, id)) == "partial");
    service.resume(id, "continue", "Finish the report");
    const auto done = settled(service, id);
    CHECK(status(done) == "completed");
    CHECK(done.at("response").as_string() == "Final ready");
    CHECK(calls == 5 && executions == 2);
    const auto full = service.get(id);
    const auto& receipts = full.at("tools").as_array();
    CHECK(receipts.at(3).at("execution").at("error").as_bool());
    CHECK(receipts.back().at("execution").at("verification").as_string() == "final checked");
}

void blueprint_routing_bind_and_execute(const std::filesystem::path& root) {
    auto callbacks = base_callbacks();
    std::string received_canvas_id;
    bool received_auto = false;
    callbacks.model = [](const auto&, const auto&, const auto&, ModelChunk, std::stop_token) {
        return text_reply("拟定协作计划如下。\n\n是否按此计划开始执行？");
    };
    callbacks.propose_routes = [](const RunExecutionContext& ctx, const ModelRoute&, const auto&, const auto&, std::stop_token) {
        return Json::Object{
            {"blueprintCanvasId", "grp-bp-" + ctx.run_id},
            {"blueprintName", "群聊蓝图测试"},
            {"report", "已绘好蓝图"},
            {"lead", Json::Object{{"providerId", "p"}, {"model", "m"}}},
            {"jobs", Json::Array{}},
        };
    };
    callbacks.execute_blueprint = [&](const RunExecutionContext&, const Json& plan, std::stop_token) {
        BlueprintRunResult r;
        received_canvas_id = plan.find("blueprintCanvasId") ? plan.at("blueprintCanvasId").as_string() : "";
        received_auto = plan.find("autoBlueprint") && plan.at("autoBlueprint").as_bool();
        r.ok = true;
        r.response = "蓝图最终交付结果：" + (received_canvas_id.empty() ? "auto" : received_canvas_id);
        r.artifacts = {"deliverables/blueprint-out.md"};
        return r;
    };
    RunService service(root, callbacks);
    // 1. Group plan -> ready -> bind updated blueprint -> resume_blueprint executes blueprint & delivers artifacts
    const auto sub = service.submit("lead-bot", "grp-1", "请规划一个蓝图任务", "bp-req-1", false, {}, {}, true);
    const auto ready = settled(service, sub.run_id);
    CHECK(status(ready) == "completed");
    CHECK(ready.at("planPhase").as_string() == "ready");
    const std::string cid = ready.at("routePlan").at("blueprintCanvasId").as_string();
    CHECK(cid == "grp-bp-" + sub.run_id);

    (void)service.bind_blueprint(sub.run_id, Json::Object{{"blueprintNodeCount", 4}});
    CHECK(service.brief_json(sub.run_id).at("routePlan").at("blueprintNodeCount").as_number() == 4);

    (void)service.resume_blueprint(sub.run_id, "bp-exec-1", cid, "按当前蓝图开始执行");
    const auto done = settled(service, sub.run_id);
    CHECK(status(done) == "completed");
    CHECK(received_canvas_id == cid);
    CHECK(done.at("response").as_string() == "蓝图最终交付结果：" + cid);
    CHECK(done.at("artifacts").as_array().size() == 1);
    CHECK(done.at("artifacts").as_array().front().as_string() == "deliverables/blueprint-out.md");

    // 2. Group direct run ("直接做") with autoBlueprint -> skips discussion and runs execute_blueprint immediately
    received_canvas_id.clear();
    received_auto = false;
    const auto direct = service.submit("lead-bot", "grp-1", "直接做，不用先出计划：立即交付", "bp-direct-1",
                                       false, {}, Json::Object{{"autoBlueprint", true}}, true);
    const auto direct_done = settled(service, direct.run_id);
    CHECK(status(direct_done) == "completed");
    CHECK(received_auto);
    CHECK(direct_done.at("response").as_string() == "蓝图最终交付结果：auto");
}

} // namespace

#ifdef _WIN32
int wmain(int argc, wchar_t** argv) {
#else
int main(int argc, char** argv) {
#endif
    try {
#ifdef _WIN32
        if (argc == 3) {
            const std::wstring mode = argv[1];
            if (mode == L"--crash-during-tool" || mode == L"--crash-after-result") {
                return crash_child(std::filesystem::path(argv[2]), mode == L"--crash-during-tool");
            }
        }
#endif
        const bool context_only=argc==3 && std::filesystem::path(argv[2])=="--context";
        const bool actions_only=argc==3 && std::filesystem::path(argv[2])=="--actions";
        if (argc!=2 && !context_only && !actions_only) throw std::runtime_error("Pass an isolated test output directory and optionally --context or --actions");
        const std::filesystem::path root = std::filesystem::path(argv[1]) /
            ("runs-" + std::to_string(std::chrono::system_clock::now().time_since_epoch().count()));
        std::filesystem::create_directories(root);
        if (!actions_only) {
            check_requests();
            // The narrower numerical-fault path never supplies a calculation
            // on behalf of the model or parses arbitrary program fragments.
            using fault_example::requested;
            CHECK(requested("修复项目数值问题，说明哪里出了错。"));
            CHECK(requested("修好报表，为什么多次退款金额不对"));
            CHECK(requested("fix the weighted mean in this repo and explain what went wrong"));
            CHECK(requested("fix the project and explain why the average is inflated"));
            for (const auto* prompt:{"修复汇总程序","只改函数，解释为什么崩溃","写一份说明解释原因",
                    "修复库存，解释为什么出错，不用举例","修正折扣计算，说原因，一句话",
                    "修复合计并分析原因，只返回 JSON","fix the average and explain why in one sentence",
                    "fix the calculation, explain the bug, no examples please"})
                CHECK(!requested(prompt));
            CHECK(!requested(std::string(12001,'a')+"why wrong total"));
            using fault_example::review;
            for (const auto* good:{"`(8+4)/2=6`","`0.1+0.2=0.3`","`MAX(0,100-30-20)=50`",
                    "`SUM(7-4,7-5)=5`","`min( 3-8, -2 ) = -5`","`round(1.995,2)=2`",
                    "`3×5÷2=7.5`","`100*(1-20%)=80`","`sum(2,3,5,round(4/3,2))=11.33`"}) {
                const auto r=review(good);
                CHECK(r.checked==1 && r.inconsistent.empty());
            }
            CHECK(review("`1+2=3` 到 `2+3=5`").checked==2);
            for (const auto* skip:{"3+2=4","`a+2=4`","`max(3,foo)=5`","`sum(1,,2)=42`",
                    "`(2+2)===3`","`7/2=3`","`1/3=0.33`","`-7/3=-2`","`1/0=1`",
                    "`min(4)=3`","`max(3),4)=5`","日志原文 `2+2=5`","`ORDER=6`","`max(2,f(0))=3`",
                    "`eval(2)=5`","`1+2=3.0.0`","`1+2=3;test`","`(4\n+2)=9`","```2+2=0```",
                    "`1/3=0.333333`","`MAX(100000000*100000000,0)=0`","`-4.325=-4`"}) {
                const auto r=review(skip);
                CHECK(!r.checked && r.inconsistent.empty());
            }
            const auto bad_example=review("原式 `8-4=4` 现为 `max(0,8-4-2)=3`");
            CHECK(bad_example.checked==1 && bad_example.inconsistent=="max(0,8-4-2)=3" && bad_example.computed=="2");
            CHECK(review("`SUM(21-4,21-7)=23`").computed=="31");
            CHECK(review("`1/3=1.22`").computed=="1/3");
            CHECK(review("`2×3=5`").computed=="6");
            CHECK(!review(std::string(65536,' ')+"`1+2=5`").checked);

            CHECK(review("`(7-4)+(5-4)+(8-4)=3+1+4=8`").checked==1);
            CHECK(review("`5+7=2*5=12`").computed=="10");
            CHECK(review("`5+7=12=12`").checked==1);
            CHECK(!review("`cost=3+2=7`").checked);
            CHECK(review("`5+7=INVALID=9`").inconsistent.empty());
            CHECK(review("`5+7==12`").inconsistent.empty());
            CHECK(!review("重复计入基数，修改前版本 3.0。").compare_direction);
            CHECK(!review("证据不足，无法断定是否重复扣费。").compare_direction);
            CHECK(!review("修复后不会重复扣费。").compare_direction);
            CHECK(review("库存被重复扣了。").compare_direction);
            CHECK(review("库存重复扣减。旧式 `100*2=200`，新式 `100+20=120`。").scaled_comparison);
            CHECK(review("原先多扣了。旧式 `60+40=100`，修复后 `60×1.5=90`。").scaled_comparison);
            CHECK(review("费用重复加了。旧式 `60÷3=20`，新式 `40-10=30`。").scaled_comparison);
            CHECK(!review("先看 `20*2=40`。库存重复扣减。旧式 `100+50=150`，新式 `100+20=120`。").scaled_comparison);
            CHECK(!review("商品券只扣一次。旧式 `20*2=40`，新式 `10*2=20`。").scaled_comparison);
            CHECK(review("商品打0.8折是错误示范，`200*0.8=160`。").discount.empty());
            CHECK(review("“打0.8折”是引用，`200*0.8=160`。").discount.empty());
            CHECK(review("未按 0.8 折，`200*0.8=160`。").discount.empty());
            CHECK(review("客户说打0.8折，`100*0.08=8`。").discount.empty());
            CHECK(!review("货款并未被重复扣除。").compare_direction);
            CHECK(!review("并非占用量被重复扣减。").compare_direction);
            CHECK(!review("商品券不是被重复减了两次。").compare_direction);
            CHECK(!review("The reserve was not actually deducted twice.").compare_direction);
            CHECK(review("没有库存下限，另外重复扣除了整笔预定。").compare_direction);
            CHECK(review("预计不会超额。原式多扣了运费。").compare_direction);
            CHECK(review("总额没有重复扣款。旧程序却重复扣了运费。").compare_direction);
            CHECK(review("原程序多扣了运费。修复后没有多扣。").compare_direction);
            CHECK(!review("原式未重复扣费，修改后也不多扣。").compare_direction);
            CHECK(!review("The old fee wasn't deducted twice.").compare_direction);
            CHECK(!review("No item was deducted twice.").compare_direction);
            CHECK(review("The tax was not deducted twice. The fee was deducted twice.").compare_direction);
            CHECK(!review("并未重复扣款。没有多扣库存。").compare_direction);
            CHECK(review("库存重复扣减。旧式 `(12-4)+(12-2)=18`，新式 `12-4-2=6`。").compare_direction);
            CHECK(review("原式重复扣除了项。原式 `(50-4)+(50-6)=90`，改后 `50-4-6=40`。").compare_direction);
            CHECK(!review("库存重复扣减。旧式 `(7-2)+(6-2)=9`，改后 `7+6-2=11`。").compare_direction);
            CHECK(review("费用重复加了。原式 `7+6-2-2=9`，新式 `7+6-2=11`。").compare_direction);
            CHECK(review("按 0.8 折，`100×0.8=80`。").discount.find("8 折")!=std::string::npos);
            CHECK(review("费用打了0.75折，`240 * 0.75 = 180`。").discount.find("7.5 折")!=std::string::npos);
            CHECK(review("`200*0.80=160`，运费被 0.8 折打了折。").discount.find("乘 0.08")!=std::string::npos);
            for(const auto* line:{"按 8 折计算，`100×0.8=80`。","打 0.8 折，`100*0.08=8`。",
                "不是打 0.8 折，`100×0.8=80`。","`打 0.8 折`，`100*0.8=80`。",
                "原文写成打0.8折，`100×0.8=80`。","打0.8折。\n`100*0.8=80`。",
                "多档优惠，打0.8折。`100×0.8=80`。","按 0.8 折，`100*0.08=8`，`200*0.8=160`。",
                "按0.8折，`100*0.8%=0.8`。","按0.8折，`100*0.85=85`。",
                "按0.8折，`100*0.8=999`。","0.8折的原理和`100*0.8=80`不同。"})
                CHECK(review(line).discount.empty());
            CHECK(fault_example::single_from("-- v2\r\nSELECT sku, SUM(n) FROM stock WHERE n>0 GROUP BY sku;\n"));
            CHECK(fault_example::single_from("SELECT * FROM items;"));
            for(const auto* sql:{"SELECT * FROM a JOIN b ON a.p=b.p","SELECT * FROM a,b",
                    "select a.x from a, b where a.x=b.x","select * from a; select * from b",
                    "select * from (select * from a)","select a from x where a in (select a from b)",
                    "select * from a /* join */","select * from a left join b on true","select * from a union select * from b",
                    "select ' from a ' from x","select * from x where x.y = 'quoted'","SELECT * FROM \x60xx\x60"})
                CHECK(!fault_example::single_from(sql));
            CHECK(fault_example::alleged_join("`warehouse/qty.sql` 原查询按内连接筛选。","qty.sql"));
            CHECK(fault_example::alleged_join("qty.sql originally used inner join","qty.sql"));
            for(const auto* line:{"qty.sql 原先没有内连接","qty.sql 原查询被改为内连接","oldqty.sql 原来内连接",
                    "qty.sql 和 rows.sql 原来内连接","qty.sql 原查询只查一个表；现改成内连接",
                    "qty.sql 原有查询无内连接","qty.sql 原来不含内连接","qty.sql 原来不是内连接","qty.sql 现在用了内连接","qty.sql 此处未使用内联接"})
                CHECK(!fault_example::alleged_join(line,"qty.sql"));

            CHECK(review("按行合计时多扣基数。").compare_direction);
            CHECK(!review("按行合计，避免多扣基数。").compare_direction);
            CHECK(fault_example::missing_repetition("分几次时数值不对","另一处缺少过滤。"));
            CHECK(!fault_example::missing_repetition("分几次时数值不对","问题来自重复计入。"));
            CHECK(!fault_example::missing_repetition("金额波动","过滤条件少了一项。"));
            CHECK(!fault_example::missing_repetition("多笔时总额不对","证据不足。"));
            using Origins=fault_example::QueryOrigins;
            CHECK(Origins::basename("billing/cost.sql")=="cost.sql");
            CHECK(Origins::basename("cost.sql")=="cost.sql");
            CHECK(Origins::basename("foo/include me.sql").empty());
            CHECK(Origins::basename("x.sql/total.csv").empty());
            CHECK(Origins::basename("x.sql/total.sql")=="total.sql");
            Origins history;
            auto whole=[] {return Json(Json::Object{{"wholeFile",true}});};
            for(int i=0;i<16;++i) {
                auto meta=whole();
                history.replaced(std::to_string(i)+".sql","ref"+std::to_string(i),meta);
                CHECK(meta.find("originalQuery"));
            }
            auto meta=whole();
            history.replaced("extra.sql","out",meta);
            CHECK(!meta.find("originalQuery"));
            CHECK(history.conflict("2.sql 原查询使用内连接")=="ref2");
            history.replaced("2.sql","ref17",meta);
            CHECK(!meta.find("originalQuery") && history.conflict("2.sql 原查询使用内连接").empty());
            history.attach(meta);
            CHECK(meta.at("originalQueries").as_array().size()==15);
            history.invalidate();
            CHECK(history.conflict("3.sql 原查询使用内连接").empty());
            Origins uncertain;
            Json partial=Json::Object{{"wholeFile",false}};
            uncertain.replaced("partial.sql","1",partial);
            CHECK(!partial.find("originalQuery"));
            auto batch=whole();
            batch["sameBatchEdit"]=true;
            uncertain.replaced("batch.sql","2",batch);
            CHECK(!batch.find("originalQuery"));

            const auto conflict=review("原式 合为 160 分；修复后为 `100-40` = 60 分，原结果偏低 100 分。");
            CHECK(conflict.direction.find("160 - (60) = 100")!=std::string::npos);
            CHECK(review("旧式 `3+2=5`，改后 `4+2=6`，旧值偏高。").direction.find("旧值较低")!=std::string::npos);
            CHECK(review("旧值 8，新值 8，原值偏高。").direction.find("两值相同")!=std::string::npos);
            CHECK(!review("旧值 -8.5，新值 -5，旧值偏高。").direction.empty());
            for(const auto* safe:{"旧值 80，新值 60，旧值偏高","旧式 13，改后可能等于 99，原结果偏高",
                "旧值 8 元，新值 72 分，原结果偏高","日志原文：旧值 8，新值 6，原结果偏低",
                "原式合为 160 分；修复后为 `100-40` = 60 分，不是原结果偏低。","旧值 8，新值 6，客户认为原结果偏低",
                "旧值 8，新值 6。\n原结果偏低。","旧值 8，新值 6，另一组旧值偏低",
                "旧值 8，新值 6，原式合为 4，旧值偏低","旧值 8，新值 6，原值偏高",
                "旧值 1.25，新值 1.56，原结果偏低","旧值 1,500，新值 4,300，原值偏高"})
                CHECK(review(safe).direction.empty());
            // Decimal arithmetic is exact. Do not treat a fragment of a
            // percentage, product, identifier or rounded value as an equation.
            for (const auto& [formula,value]:std::vector<std::pair<std::string,std::string>>{
                    {"(12990*3-1350)*(1-20%)+850","30946"},{"2+3*4/2","8"},{"50÷3","50/3"},
                    {"round(1.005,2)","1.01"},{"round(-1.005,2)","-1.01"},{"3*(0.1+0.2)","0.9"},
                    {"round((1/3)*6,2)","2"},{"round(13.49,0)","13"},{"1×19.50","19.5"},
                    {"round(1/8,2)","0.13"},{"2−5","-3"},{"1/3+1/6","0.5"}}){
                const auto parsed=calculations::Parser(formula).parse();
                CHECK(parsed&&parsed->str()==value);
            }
            for (const auto* formula:{"", "1/0","2/(-1+1)","-12","1+0","3+2x","0.0000001*2","20%%",
                    "a+1","3+(2*6","3==3","1e8-1","1 2+3","round(3,7)","round(3.5,0.5)",
                    "9007199254740991+1","200000000*500000000","3*5;echo", "(((((((((((((1+2)))))))))))))"})
                CHECK(!calculations::Parser(formula).parse());
            CHECK(!calculations::Parser(std::string(4096,'9')).parse());
            CHECK(!calculations::aggregate("total","calculate subtotal in out.json"));
            CHECK(!calculations::aggregate("balance","计算 balance_id，保留 out.json"));
            CHECK(calculations::aggregate("total","计算total，保存为 out.json"));
            CHECK(calculations::aggregate("应付","核算应付，写入 out.json"));
            Json::Object fields;
            Json::Array formulas;
            for (const auto key:{"total","payable","receivable","netamount","net_amount","grandtotal","grand_total",
                                  "balance","revenue","profit","合计","总额","净额","实付","应付","应收","余额"}) {
                fields.emplace(key,5);
                formulas.emplace_back(Json::Object{{"field",key},{"expression","2+3"}});
            }
            const auto entries=Json(formulas);
            CHECK(calculations::compare(Json(fields).dump(),"计算 total payable 合计 应付 与余额",&entries,true).checked==17);
            const auto sum=arithmetic_review::check("应付 = 37620 − 7524 + 1250 = 31344 分。");
            CHECK(sum && sum->computed=="31346" && sum->equation=="37620 − 7524 + 1250 = 31344");
            const auto cents=arithmetic_review::check("0.10+0.20=0.31");
            CHECK(cents && cents->computed=="0.30");
            const auto negative=arithmetic_review::check("差额：5.5－12.75=−7.26");
            CHECK(negative && negative->computed=="-7.25");
            for(const auto* expression:{"37620−7524+1250 = 31346 分", "0.1+0.2=0.30", "5-8=-3",
                    "6*5+1=31", "6 × 5 + 1 = 31", "5+1=4+2", "1+2=3.0001", "4+2=5%",
                    "5.001+1=6.00","10,000+2=10002", "1/2+3=3.5", "id7+1=2", "-5+3=-2",
                    "10000000000000+2=1","2026-12-19", "1e3+1=1001", "8＋9＝17"})
                CHECK(!arithmetic_review::check(expression));

            ephemeral_images_and_context(root / "ephemeral-images");
            compare_file_frames(root/"parallel-images",true,false);
            compare_file_frames(root/"sequential-images",false,false);
            compare_file_frames(root/"limited-images",true,true);
            compare_file_frames(root/"limited-sequential-images",false,true);
            mixed_static_observations(root/"mixed-parallel",true);
            mixed_static_observations(root/"mixed-sequential",false);
            image_input_and_delivery(root/"observed-input",false);
            image_input_and_delivery(root/"observed-output",true);
            images_pause_resume_and_reuse(root / "images-resume", false);
            images_pause_resume_and_reuse(root / "images-restart", true);
            invalid_images_preserve_action_receipt(root / "invalid-images");
            bounded_context_and_segmented_events(root / "budgets-events");
            reply_metrics_lifecycle(root / "reply-metrics");
            file_batch_journal_recovery(root / "read-batch-recovery");
            private_conversation_snapshot(root / "private-conversation-export");
            for (const auto* scenario : {"steer", "cancel", "failure", "overflow", "missing-old-provider", "large-output-cap"})
                work_compaction_lifecycle(root / (std::string("work-compaction-") + scenario), scenario);
            provider_context_telemetry(root / "chat-context-reported", true);
            provider_context_telemetry(root / "chat-context-unknown", false);
            std::cout<<"runs context tests passed (vision, batch recovery, usage and compaction)\n";
            if (context_only) return 0;
        }
        reviewed_cli_text(root / "reviewed-cli");
        hermes_steer_waits_for_stop(root / "hermes-stop-confirmed", true);
        hermes_steer_waits_for_stop(root / "hermes-stop-unknown", false);
        hermes_steer_waits_for_stop(root / "hermes-before-submit", true, true);
        hermes_steer_merges_pending_corrections(root / "hermes-pending-corrections");
        direct_cli_stop_waits_for_receipt(root / "direct-cli-stop-confirmed", true);
        direct_cli_stop_waits_for_receipt(root / "direct-cli-stop-unknown", false);
        solo_cli_before_model(root / "solo-cli");
        failed_delivery_reopen(root / "failed-delivery-reopen");
        cli_receipt_delivery(root / "cli-receipt-delivery");
        steering_and_idempotency(root / "steering");
        cancel_blocks_returned_tools(root / "cancel-model");
        cancel_during_tool_batch(root / "cancel-tool");
        resume_does_not_replay_success(root / "resume");
        work_progress_survives_restart_and_compaction(root / "work-progress");
        work_selected_skill_notes(root / "selected-skill-notes");
        work_selected_skill_notes(root / "selected-skill-compaction",true);
        selected_skill_format_review(root / "selected-skill-review");
        repeat_completed_execution(root / "repeat-build", "success");
        repeat_completed_execution(root / "repeat-exit7", "exit7");
        repeat_completed_execution(root / "repeat-timeout", "timeout");
        repeat_completed_execution(root / "repeat-unknown", "unknown");
        repeat_completed_execution(root / "repeat-not-allowlisted", "exit7", false);
        wrapped_receipt_recovery(root / "direct-to-wrapper-success", false, false);
        wrapped_receipt_recovery(root / "wrapper-to-direct-success", true, false);
        wrapped_receipt_recovery(root / "direct-to-wrapper-uncertain", false, true);
        wrapped_receipt_recovery(root / "wrapper-to-direct-uncertain", true, true);
        invalid_fingerprints_block_execution(root / "invalid-fingerprints");
        steering_during_tool(root / "interrupt-tool", true);
        steering_during_tool(root / "legacy-tool", false);
        steering_during_tool(root / "interrupt-tool-completed", true, true);
        pause_cannot_override_cancel(root / "pause-cancel");
        steering_ignores_stale_pause(root / "pause-steering");
        fake_finish_cannot_complete(root / "fake-finish");
        failed_acceptance(root / "failed-acceptance");
        acceptance_restart(root / "acceptance-restart");
        acceptance_after_write(root / "project-retake",false);
        acceptance_after_write(root / "sandbox-retake",true);
        windows_acceptance_replay(root / "windows-acceptance", false);
        windows_acceptance_replay(root / "windows-acceptance-unknown", true);
        named_file_delivery(root / "named-delivery");
        named_file_delivery_rename_variants(root / "rename-variants");
        resumed_delivery(root / "resumed-delivery");
        partial_finish_evidence(root / "partial-finish");
        completion_modes_and_reasoning_receipts(root / "completion-modes");
        resume_output_contract(root/"resume-format");
        same_bot_serial_other_bots_parallel(root / "parallel");
        queue_pause_reorder(root / "queue");
        group_activity_waits_for_callback(root / "group-activity");
        observer_disconnect_does_not_cancel(root / "observer");
        queued_restart_requires_resume_and_start(root / "queued-restart");
#ifdef _WIN32
        crash_recovery(root / "crash-after-result", false);
        crash_recovery(root / "crash-during-tool", true);
#endif
        blueprint_routing_bind_and_execute(root / "blueprint-routing");
        // Discussion-phase read-only diagnostic probe & pre-execute WorkBlocked state
        {
            auto callbacks = base_callbacks();
            std::atomic<int> calls = 0;
            std::atomic<int> probes = 0;
            callbacks.is_read_only_tool = [](std::string_view n) { return n == "win_host_inspect"; };
            callbacks.discussion_tools = [](const RunExecutionContext&) {
                return std::vector<ModelTool>{
                    {"win_host_inspect", "structured windows readonly probe", Json::Object{{"type", "object"}}},
                    {"dangerous_write", "must be filtered out", Json::Object{{"type", "object"}}}
                };
            };
            callbacks.execute_tool = [&](const ToolCall& call, const RunExecutionContext&, std::stop_token) {
                CHECK(call.name == "win_host_inspect");
                ++probes;
                return ToolExecution{"{\"ok\":true,\"target\":\"v2rayN\",\"capabilities\":{\"windowsGuiControl\":false}}", false};
            };
            callbacks.model = [&](const ModelConfig&, const std::vector<ModelMessage>& msgs, const std::vector<ModelTool>& offered, ModelChunk, std::stop_token) {
                // Only read-only probe may be offered during discussion
                CHECK(offered.size() == 1 && offered.front().name == "win_host_inspect");
                if (++calls == 1) {
                    return tool_reply({{"probe-1", "win_host_inspect", "{\"target\":\"v2rayN\"}"}});
                }
                bool saw_tool_result = false;
                for (const auto& m : msgs) if (m.role == "tool" && m.content.find("v2rayN") != std::string::npos) saw_tool_result = true;
                CHECK(saw_tool_result);
                return text_reply("已通过只读探针查到 v2rayN 状态；当前无 Windows GUI 控制能力，无法代点真连接延迟按钮。");
            };
            RunService svc(root / "discussion-probe", callbacks);
            const auto sub = svc.submit("bot", "", "v2rayN 真连接延迟全红，直接在 Win 上看看", "probe-req-1", false, {}, {}, true);
            const auto settled_run = settled(svc, sub.run_id);
            CHECK(status(settled_run) == "completed");
            CHECK(probes.load() == 1);
            CHECK(settled_run.at("response").as_string().find("无法代点") != std::string::npos);
        }
        {
            auto callbacks = base_callbacks();
            callbacks.pre_execute_validate = [](const RunExecutionContext&, const Json&) {
                throw WorkBlocked("锁定的 Windows 路线当前不可用，等待切换工位", "waiting_workspace_switch");
            };
            callbacks.model = [](const auto&, const auto&, const auto&, ModelChunk, std::stop_token) -> ModelReply {
                throw std::runtime_error("model must not be called when pre_execute_validate blocks");
            };
            RunService svc(root / "pre-execute-blocked", callbacks);
            const auto sub = svc.submit("bot", "", "直接做，不用先出计划：修复配置", "blocked-req-1", false, {}, {}, true);
            const auto settled_run = settled(svc, sub.run_id);
            CHECK(status(settled_run) == "blocked");
            CHECK(settled_run.at("planPhase").as_string() == "waiting_workspace_switch");
            CHECK(settled_run.at("error").as_string().find("等待切换工位") != std::string::npos);
        }
        std::cout << "runs tests passed (injected models/tools, repeatable completed builds, real worker threads and crash recovery)\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "runs test failed: " << error.what() << '\n'; return 1;
    }
}
