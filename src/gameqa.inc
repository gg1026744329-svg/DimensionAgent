    // Requests are serialized only for the short JSONL exchange. Inference never
    // holds this mutex, so a disconnected model cannot block a local stop.
    struct GameQaInbox {
        std::mutex mu;
        std::condition_variable changed;
        Json reply;
        int waiting=0;
        bool exited=false;
    };
    std::mutex qa_mu;
    std::shared_ptr<GameQaInbox> qa_inbox;
    std::unique_ptr<JsonProcessSession> qa_process;
    int qa_seq=0;

    Json gameqa_rpc(Json input) {
        std::lock_guard lock(qa_mu);
        if (!qa_process || !qa_process->running()) {
            qa_process.reset();
            wchar_t exe[32768]{};
            auto n=GetModuleFileNameW(nullptr,exe,32768);
            if(!n||n>=32768)throw ApiError(503,"找不到客户端目录");
            const auto capture=fs::path(exe).parent_path()/L"Dimension-gameqa.exe";
            const auto script=options.plugin_host.parent_path()/L"gameqa.mjs";
            if(!fs::is_regular_file(script)||!fs::is_regular_file(capture))
                throw ApiError(503,"游戏测试组件不完整，请检查安装目录");
            const auto root=fs::absolute(options.data/L"gameqa");
            fs::create_directories(root);
            if(GetFileAttributesW(root.c_str())&FILE_ATTRIBUTE_REPARSE_POINT)throw ApiError(403,"证据目录不可用");
            qa_inbox=std::make_shared<GameQaInbox>();
            qa_process=std::make_unique<JsonProcessSession>(options.node,
                std::vector<std::wstring>{script.wstring(),capture.wstring()},root,[box=qa_inbox](const Json& msg){
                    std::lock_guard guard(box->mu);
                    if(str(msg,"event")=="exit")box->exited=true;
                    else if(num(msg,"id",-1)==box->waiting)box->reply=msg;
                    box->changed.notify_all();
                });
        }
        auto& box=*qa_inbox;
        std::unique_lock guard(box.mu);
        input["id"]=box.waiting=++qa_seq;
        box.reply=Json{};
        if(box.exited||!qa_process->send(input))throw ApiError(503,"游戏测试服务不可用，请刷新状态");
        if(!box.changed.wait_for(guard,std::chrono::seconds(10),[&]{return box.exited||!box.reply.is_null();})||
            box.reply.is_null())throw ApiError(503,"游戏测试未返回回执，请先刷新核对状态");
        if(!str(box.reply,"error").empty())throw ApiError(409,str(box.reply,"error"));
        return box.reply.at("result");
    }

    static bool gameqa_deepseek(const ModelConfig& cfg,const std::string& model){
        auto url=cfg.base_url;
        while(url.ends_with('/'))url.pop_back();
        return cfg.model==model&&cfg.protocol!="cli-reception"&&
            (url=="https://api.deepseek.com"||url=="https://api.deepseek.com/v1"||
             url=="https://api.deepseek.com/chat/completions"||url=="https://api.deepseek.com/v1/chat/completions"||
             url=="https://api.deepseek.com/anthropic"||url=="https://api.deepseek.com/anthropic/v1");
    }
    Json gameqa_routes(){
        A rows;
        try{
            const auto choices=ratkin_eligible_routes(RunExecutionContext{},obj(meta.get(),"workModels"));
            for(const auto& row:choices.as_array()){
                auto model=str(row,"model"), engine=str(row,"engineId");
                if(engine=="codex"&&model=="gpt-6.3-astra")rows.push_back(row);
                if(!engine.empty()||(model!="deepseek-flash"&&model!="deepseek-v4-flash"&&model!="deepseek-v4-pro"&&model!="deepseek-chat"))continue;
                try{
                    auto cfg=ratkin_model(RunExecutionContext{},row);
                    if(gameqa_deepseek(cfg,model))rows.push_back(row);
                }catch(...){}
            }
        }catch(...){}
        return rows;
    }

    HttpResponse gameqa_api(const Json& input){
        const auto op=str(input,"op");
        if(op=="routes"||op=="analyze"){
            auto routes=gameqa_routes();
            A choices;
            Json selected;
            for(const auto& row:routes.as_array()){
                const auto key=str(row,"engineId","api")+"/"+str(row,"providerId")+"/"+str(row,"model");
                choices.push_back(O{{"route",key},{"model",str(row,"model")}});
                if(key==str(input,"route"))selected=row;
            }
            if(op=="routes")return json(O{{"routes",choices}});
            if(selected.is_null())throw ApiError(409,"线路不在当前鼠族允许池或尚未就绪，已保留本地证据");
            auto cfg=ratkin_model(RunExecutionContext{},selected);
            const bool cli=str(selected,"engineId")=="codex";
            if(!cli&&!gameqa_deepseek(cfg,str(selected,"model")))throw ApiError(409,"DeepSeek 官方线路已变更");
            if(cli && (cfg.cli_engine_id!="codex"||cfg.cli_native_model!="gpt-6.3-astra"))
                throw ApiError(409,"无法确认 Astra 线路");
            Json request=input;
            request["op"]="reserve";
            auto task=gameqa_rpc(request);
            Json done=O{{"op","finish"},{"sid",str(task,"sid")},{"ticket",str(task,"ticket")}};
            try{
                cfg.max_output_tokens=1700;
                cfg.timeout_ms=90000;
                std::vector<ModelMessage> messages{
                    {"system","你是游戏 QA 专项分析员。只处理提供的数据，不调用工具，不读取其他内容。用中文分列观察、可能原因、反例、复现步骤、用例预期与清理。没有图像和源码，禁止声称看过，缺项写待补证。"},
                    {"user",task.at("facts").dump()}};
                auto reply=cli?call_cli_as_work_lead(cfg,messages,{},options.data/L"qa-inference",options.data.parent_path(),
                    {},{},options.wsl,options.sandbox_distribution,configured_cli_execution_policy()):
                    call_model(cfg,messages,{},{},{});
                done["text"]=reply.text;
                if(reply.input_tokens>0)done["input"]=reply.input_tokens;
                if(reply.output_tokens>0)done["output"]=reply.output_tokens;
                if(reply.cached_input_tokens)done["cached"]=*reply.cached_input_tokens;
            }catch(...){done["text"]="";}
            return json(gameqa_rpc(done));
        }
        if(op=="media"){
            const auto file=str(input,"file"),sid=str(input,"sid");
            if(sid.size()!=36||sid.find_first_not_of("0123456789abcdef-")!=sid.npos||
               !file.starts_with("frame-")||file.size()<11||file.size()>32||
               !(file.ends_with(".mp4")||file.ends_with(".png"))||
               file.substr(6,file.size()-10).find_first_not_of("0123456789")!=file.npos)
                throw ApiError(400,"无效片段");
            const auto folder=fs::absolute(options.data/L"gameqa"/path8(sid)),f=folder/path8(file);
            for(auto& p:{folder.parent_path(),folder,f})
                if(GetFileAttributesW(p.c_str())&FILE_ATTRIBUTE_REPARSE_POINT)throw ApiError(404,"未找到该片段");
            gameqa_rpc(input);
            return HttpResponse{200,{{"Content-Type",file.ends_with(".mp4")?"video/mp4":"image/png"},
                {"Cache-Control","no-store"},{"X-Content-Type-Options","nosniff"}},read_file(f,40*1024*1024)};
        }
        if(op=="reserve"||op=="finish")throw ApiError(403,"无效操作");
        return json(gameqa_rpc(input));
    }

