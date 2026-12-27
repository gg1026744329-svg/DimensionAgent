// Work owns discovery. The provider can defer delivery of a schema but never
// supplies tool definitions, changes permissions or decides what is executable.
struct WorkToolCatalog {
    std::vector<ModelTool> all;
    size_t inspected=0;
    bool selective=false;

    WorkToolCatalog(std::vector<ModelTool>& visible,const ModelConfig& cfg,bool enabled) {
        if(!enabled)return;
        auto more=std::find_if(visible.begin(),visible.end(),[](const auto& t){return t.name=="work_more_tools";});
        if(more==visible.end())return;
        std::set<std::string> pending;
        for(auto& t:visible) {
            if(is_progress_tool(t.name))t.defer_for_first_turn=true;
            if(t.defer_for_first_turn)pending.insert(t.name);
        }
        if(pending.empty())return;
        selective=cfg.deepseek_deferred_tools && cfg.protocol=="deepseek-messages" && deepseek_flash_model(cfg.model);
        if(selective) {
            Json::Array names;
            for(const auto& n:pending)names.emplace_back(n);
            more->description="按需加载工具。已知用途时在 names 中列出所需工具名，可分批补充。省略 names 可展开全部。不会执行工具、改变权限或解除用户限制。";
            more->parameters=Json::Object{{"type","object"},{"additionalProperties",false},{"properties",Json::Object{
                {"names",Json::Object{{"type","array"},{"minItems",1},{"maxItems",double(names.size())},
                 {"items",Json::Object{{"type","string"},{"enum",std::move(names)}}}}}}}};
        }
        all=visible;
        std::erase_if(visible,[](const auto& t){return t.defer_for_first_turn;});
    }
    // Track successful discovery receipts, never names found in file contents,
    // assistant prose, an incomplete call or a failed batch. Replays are idempotent.
    void refresh(const Run& run,bool force,std::vector<ModelTool>& visible) {
        if(all.empty())return;
        bool changed=false;
        for(;!force && inspected<run.receipts.size();++inspected) {
            const auto& r=run.receipts[inspected];
            if(r.call.name!="work_more_tools" || r.state!="finished" || r.execution.error)continue;
            if(!selective){force=true;break;}
            const auto* listed=r.execution.metadata.find("loadedTools");
            if(listed && !listed->is_array())continue;
            for(auto& t:all) {
                if(!t.defer_for_first_turn || !t.activate_after.empty())continue;
                if(listed && std::none_of(listed->as_array().begin(),listed->as_array().end(),
                    [&](const Json& n){return n.is_string() && n.as_string()==t.name;}))continue;
                t.activate_after=r.call.id;
                changed=true;
            }
        }
        if(force || (changed && std::none_of(all.begin(),all.end(),
                [](const auto& t){return t.defer_for_first_turn && t.activate_after.empty();}))) {
            visible=std::move(all);
            all.clear();
        }else if(changed) {
            visible.clear();
            for(const auto& t:all)if(!t.defer_for_first_turn || !t.activate_after.empty())visible.push_back(t);
        }
    }
};
