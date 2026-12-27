// Application::Impl. The built-in API uses the same project check engine as
// Hermes, without starting a CLI session or handing it provider credentials.
struct SavedProjectProbe {
    std::string run, ref;
    unsigned attempt;
    Json script;
};
std::mutex project_probe_mutex;
std::vector<SavedProjectProbe> project_probes;

bool native_checks_available() const {
    if (!plugins_available()) return false;
    const auto runtime = options.plugin_host.parent_path();
    return fs::is_regular_file(runtime / L"builtin-project-checks.mjs") &&
           fs::is_regular_file(runtime / L"hermes-project-checks.mjs");
}
static ModelTool project_check_tool(bool allow_probe) {
    const Json text = O{{"type","string"}};
    const auto number = [](int lo, int hi) -> Json {
        return O{{"type","integer"},{"minimum",lo},{"maximum",hi}};
    };
    O props{{"id",text},{"directory",text},{"instructionRevision",text},{"timeoutSeconds",number(1,270)},
        {"logId",text},{"keyword",text},{"stream",O{{"type","string"},{"enum",A{"stdout","stderr"}}}},
        {"line",O{{"type","integer"},{"minimum",1}}},{"limit",number(1,40)},
        {"stdio",schema({
            {"script",text},{"steps",O{{"type","array"},{"maxItems",12},
                {"items",schema({{"input",text},{"inputHex",text},{"expectStdout",text}},{"expectStdout"})}}},
            {"finalInput",text},{"finalInputHex",text},{"finalStdout",text},
            {"expectedExitCode",number(0,255)},{"expectedStderr",text}
        },{"script","steps"})}};
    std::string desc = "检查绑定项目，directory 为项目相对目录。省略 id 列出检查，传已有 id（如 test）实跑并解析失败、空测、跳过。"
        "失败修好或写入后用原 id 和目录复测。仅传 logId 配合 keyword 或 line 回查日志。"
        "id=stdio 测 Node/Python 入口，stdio.script 和 steps 必填，每步 input 或 inputHex 和 expectStdout。"
        "只测 EOF 时 steps=[]，用 finalInput 和 finalStdout。错误场景填写 expectedExitCode 和 expectedStderr。";
    if (allow_probe) {
        props["probe"] = schema({{"language",O{{"type","string"},{"enum",A{"node","python"}}}},
            {"source",text},{"ref",text},{"oldText",text},{"newText",text},
            {"changes",O{{"type","array"},{"minItems",1},{"maxItems",8},
                {"items",schema({{"oldText",text},{"newText",text}},{"oldText","newText"})}}}}, {});
        desc += " id=probe 时传 probe.language 和 probe.source（≤32 KiB）直接从 stdin 运行补充断言。"
            "失败须抛错。复测用 probe.ref=返回的 probeRef，可加 oldText/newText 修订唯一片段。";
    }
    return {"work_project_checks",std::move(desc),schema(std::move(props),{})};
}

ToolExecution run_native_check(const Json& request, const RunExecutionContext& ctx, std::stop_token stop) {
    if (!native_checks_available() || !run_uses_windows_native(ctx))
        return {"内置项目检查组件不可用，请用 host_exec 运行项目声明的测试。",true,O{{"no_side_effects",true}}};
    const bool allow_probe = work_tool_policy(ctx).mode == ApprovalMode::Full;
    const auto id = str(request,"id");
    const auto probe = obj(request,"probe");
    const auto requested = str(probe,"ref");
    if (!allow_probe && (id=="probe" || request.find("probe")))
        return {"临时断言只在完全访问可用，当前可按审批设置运行已有项目检查。",true,O{{"no_side_effects",true}}};
    const auto root = project_for(ctx);
    Json saved;
    if (id=="probe" && !requested.empty()) {
        std::lock_guard lock(project_probe_mutex);
        for (const auto& item : project_probes)
            if (item.run==ctx.run_id && item.attempt==ctx.attempt && item.ref==requested) saved=item.script;
    }
    auto args = request.as_object();
    args.erase("instructionRevision");
    const auto dir = str(request,"directory",str(saved,"directory","."));
    fs::path cwd = root;
    if (!dir.empty() && dir!="." && dir!="./") {
        try { cwd=confined(root,dir,true); }
        catch (const std::exception&) {
            return {"directory 只接受当前项目的相对目录，根目录用 . 。没有执行检查。",true,O{{"no_side_effects",true}}};
        }
    }
    if (!id.empty()) {
        if (auto review=review_directory(ctx,root,cwd,true,request)) return *review;
    }
    const auto run_path = confined(options.data / L"work-runs" / L"runs",ctx.run_id);
    const auto logs = confined(run_path,"project-check-logs");
    const auto runner = options.plugin_host.parent_path() / L"builtin-project-checks.mjs";
    O input{{"workspace",utf8(root)},{"args",std::move(args)},{"probeEnabled",allow_probe},{"logDir",utf8(logs)}};
    if (!saved.is_null()) input["previous"]=std::move(saved);
    // Preserve toolchain locations. Never copy the API process environment.
    ProcessEnvironment env;
    for (const auto key : {L"USERPROFILE",L"HOME",L"APPDATA",L"LOCALAPPDATA",L"ProgramFiles",
                            L"ProgramData",L"CARGO_HOME",L"RUSTUP_HOME",L"GOPATH",L"GOROOT",L"JAVA_HOME",L"SystemDrive"}) {
        const auto size=GetEnvironmentVariableW(key,nullptr,0);
        if (size <= 1 || size > 4096) continue;
        std::wstring value(size,L'\0');
        const auto n=GetEnvironmentVariableW(key,value.data(),size);
        if (n && n<size) { value.resize(n); env.emplace(key,std::move(value)); }
    }
    const int seconds=static_cast<int>(std::clamp(num(request,"timeoutSeconds",id=="stdio"?5:120),1.0,270.0));
    Json response;
    try {
        response=run_json_worker(options.node,{runner.wstring()},run_path,std::move(input),stop,
                                 std::chrono::seconds(seconds+12),env);
    } catch (const ProcessError& err) {
        const bool not_started=err.code()==ProcessErrorCode::InvalidArgument || err.code()==ProcessErrorCode::Launch;
        return {std::string("项目检查进程未返回可核对的结果：")+err.what(),true,
            O{{"no_side_effects",not_started},{"execution_outcome_known",not_started}}};
    }
    if (response.find("error"))
        return {str(response,"error"),true,O{{"no_side_effects",id.empty()},{"execution_outcome_known",true}}};
    auto receipt = obj(response,"receipt");
    const auto ref = str(receipt,"probeRef");
    if (allow_probe && id=="probe" && !ref.empty() && response.find("saved")) {
        std::lock_guard lock(project_probe_mutex);
        std::erase_if(project_probes,[&](const auto& item){
            return item.run==ctx.run_id && (item.attempt!=ctx.attempt || item.ref==ref);
        });
        const auto same = [&](const auto& item){return item.run==ctx.run_id;};
        if (std::count_if(project_probes.begin(),project_probes.end(),same)>=16)
            project_probes.erase(std::find_if(project_probes.begin(),project_probes.end(),same));
        if (project_probes.size()>=128) project_probes.erase(project_probes.begin());
        project_probes.push_back({ctx.run_id,ref,ctx.attempt,obj(response,"saved")});
    }
    // Prefer the worker's aggregate across the entire stream over an
    // excerpt that may contain only the final, skipped group.
    if (id=="test" && flag(receipt,"passed") && !receipt.find("summaryCount") &&
        TestRunSummary(receipt).reject(receipt.as_object())) {
        receipt["passed"]=false;
        receipt["status"]="failed";
    }
    const auto status=str(receipt,"status");
    const bool executed=!id.empty() && status!="not_started";
    const bool passed=executed && flag(receipt,"passed") && status=="passed" && str(receipt,"id")==id;
    ToolExecution result;
    result.result=receipt.dump();
    result.error=(!id.empty() && !passed) || receipt.find("error");
    result.metadata=O{{"no_side_effects",!executed},{"execution_outcome_known",status!="timed_out" && status!="cancelled"}};
    if (executed && id!="probe" && id!="stdio") {
        result.metadata["projectCheckId"]=id;
        result.metadata["directory"]=str(receipt,"directory",dir);
    }
    if (passed) result.verification="项目检查 "+id+" 通过（"+str(receipt,"directory",dir)+"，实际退出码 "+
        std::to_string(static_cast<int>(num(receipt,"exitCode")))+"）";
    return result;
}
