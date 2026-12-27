// Application::Impl. Each command belongs to one project, actor and attempt.
// Only the host's terminal result can create verification evidence.
struct WorkCommand {
    std::string id, run, bot, call;
    unsigned attempt;
    fs::path project, cwd;
    std::shared_ptr<HostCommandSession> session;
    bool test_summary=false;
};
std::mutex command_mutex;
std::map<std::string,std::shared_ptr<WorkCommand>> commands;

static void append_command_specs(std::vector<ModelTool>& v) {
    const Json text=O{{"type","string"}}, yesno=O{{"type","boolean"}};
    const Json wait=O{{"type","integer"},{"minimum",0},{"maximum",30000}};
    v.push_back({"exec_command",
        "Windows 项目内静默运行较长或需要输入的命令。cmd 为脚本正文，workdir 为项目相对目录。默认 PowerShell。默认等 1 秒，单次轮询最多 30 秒。running=true 时用 write_stdin 读取后续，勿重复启动。需要输入时启动时设 interactive=true（管道，无终端模拟）。常规可重复验收用 host_exec 或 work_project_checks。",
        schema({{"cmd",text},{"workdir",text},{"instructionRevision",text},{"interactive",yesno},
                {"shell",O{{"type","string"},{"enum",A{"powershell","cmd"}}}},{"yield_time_ms",wait},
                {"timeoutSeconds",O{{"type","integer"},{"minimum",1},{"maximum",600}}}},{"cmd"})});
    v.push_back({"write_stdin",
        "继续处理本次任务的命令会话。传 session_id，省略或留空 chars 只取新增输出。输入按原样写入，换行需显式给出。eof=true 关闭输入，terminate=true 终止进程树。running=false 后按退出和错误判断结果，长日志用 logCallId 回查。不要输入密钥。",
        schema({{"session_id",text},{"chars",text},{"eof",yesno},{"terminate",yesno},
                {"instructionRevision",text},{"yield_time_ms",wait}},{"session_id"})});
}
void stop_work_commands(const std::string& id) {
    std::vector<std::shared_ptr<WorkCommand>> retired;
    {
        std::lock_guard lock(command_mutex);
        for(auto it=commands.begin();it!=commands.end();) {
            if(!id.empty()&&it->second->run!=id){++it;continue;}
            it->second->session->request_stop();
            retired.emplace_back(std::move(it->second));
            it=commands.erase(it);
        }
    }
    // Run notifications hold the service lock. Never join a child there.
    if(!retired.empty()&&!id.empty()){
        std::lock_guard guard(delegation_mutex);
        launch_followup_locked([pending=std::move(retired)](std::stop_token)mutable{pending.clear();});
    }
}
static ToolExecution command_refused(std::string why) {
    return {std::move(why),true,O{{"no_side_effects",true}}};
}
ToolExecution work_command(const RunExecutionContext& ctx,const ToolCall& call,const Json& args,
                           const fs::path& project,std::stop_token stop,HostExecRequest* initial=nullptr,bool test_summary=false) {
    const auto ms=num(args,"yield_time_ms",1000);
    const auto chars=str(args,"chars");
    const bool eof=flag(args,"eof"), terminate=flag(args,"terminate");
    if(ms<0||ms>30000||ms!=std::floor(ms)||chars.size()>65536||(terminate&&(!chars.empty()||eof)))
        return command_refused("yield_time_ms 须为 0 至 30000 的整数，输入至多 64 KiB，终止时不要同时发送输入。");
    if(initial && (!chars.empty()||eof||terminate||initial->command.empty()||initial->command.size()>32768))
        return command_refused("exec_command 需要 1 至 32768 字节的 cmd。输入请在启动后用 write_stdin。");
    std::shared_ptr<WorkCommand> current;
    {
        std::lock_guard lock(command_mutex);
        if(stopping.load()||stop.stop_requested())return command_refused("命令会话已取消。");
        // An unread result still occupies a slot. Never drain a process,
        // write input, or disclose another attempt's IDs to recover a slot.
        const auto owned=[&](const WorkCommand& item) {
            return item.run==ctx.run_id && item.bot==ctx.bot_id &&
                   item.attempt==ctx.attempt && item.project==project;
        };
        const auto unavailable=[&](std::string reason) {
            A pending;
            for(const auto& [id,item]:commands) {
                if(!owned(*item))continue;
                pending.emplace_back(O{{"session_id",id},{"logCallId",item->call},
                    {"state",item->session->finished()?"ready":"running"}});
            }
            if(!pending.empty())reason+=" 见 pendingCommands。逐个用 write_stdin 只传 session_id，优先取 ready 项，核对退出状态。";
            else if(initial)reason+=" 本任务没有可回收的会话，请稍后重试。";
            return ToolExecution{std::move(reason),true,O{{"no_side_effects",true},
                {initial?"commandNotStarted":"commandSessionUnavailable",true},{"pendingCommands",std::move(pending)}}};
        };
        if(initial){
            const auto count=std::count_if(commands.begin(),commands.end(),[&](const auto& x){return x.second->run==ctx.run_id;});
            if(count>=4||commands.size()>=16)
                return unavailable("命令会话已满。本次命令未启动。");
            const auto id="cmd-"+digest(Json(A{ctx.run_id,static_cast<double>(ctx.attempt),call.id}).dump()).substr(0,24);
            if(commands.contains(id))return unavailable("这个调用已经启动，未重复启动。");
            current=std::make_shared<WorkCommand>(WorkCommand{id,ctx.run_id,ctx.bot_id,call.id,ctx.attempt,
                project,initial->cwd,std::make_shared<HostCommandSession>(std::move(*initial),flag(args,"interactive")),test_summary});
            commands.emplace(id,current);
        } else {
            const auto it=commands.find(str(args,"session_id"));
            if(it==commands.end()||!owned(*it->second))
                return unavailable("当前项目和本轮任务中没有该命令会话。未写入任何输入，请核对原调用回执。");
            current=it->second;
        }
    }
    if(!initial&&!terminate&&(!chars.empty()||eof)){
        if(auto review=review_directory(ctx,project,current->cwd,true,args))return *review;
    }
    if(terminate)current->session->request_stop();
    Json page;
    try {
        page=current->session->next(chars,eof,terminate?2000:static_cast<int>(ms),stop);
    }catch(const std::exception& ex) {
        return command_refused(ex.what());
    }
    if(stop.stop_requested())current->session->request_stop();
    const bool running=flag(page,"running");
    if(running && ms==30000)
        page["next"]="单次等待上限为 30 秒，命令仍在运行。仅用 session_id 继续 write_stdin，不要重发命令或输入。";
    page["session_id"]=current->id;
    page["logCallId"]=current->call;
    ToolExecution result;
    if(!running) {
        {
            std::lock_guard lock(command_mutex);
            commands.erase(current->id);
        }
        const auto transcript=current->session->final_log();
        try {
            const auto log=confined(workspaces.task(ctx.run_id),"host-exec/"+digest(current->call)+".json");
            atomic_write(log,transcript.dump());
        }catch(...) {
            page["logUnavailable"]=true;
        }
        result.error=!flag(page,"ok");
        if (!result.error && current->test_summary)result.error=TestRunSummary(transcript).reject(page.as_object());
        if(!result.error)result.verification="Windows 命令会话已退出，退出码 0，调用 "+current->call;
    }
    result.result=page.dump();
    result.metadata=O{{"commandSession",current->id},{"commandRunning",running},{"logCallId",current->call},
        {"execution_outcome_known",!running},{"no_side_effects",false}};
    return result;
}
