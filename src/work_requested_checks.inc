// In RunService::Impl. Only the host can set projectCheckId,
// terminalCheckId and commandSession. A listing, exploratory probe,
// echoed shell text and model-authored verification are not test results.
struct RequestedChecks {
    using Item=check_requirements::Item;
    using Key=std::pair<std::string,std::string>;
    struct Evidence {
        const Receipt* start=nullptr;
        const Receipt* exit=nullptr;
        size_t generation=0;
    };
    check_requirements::Rules rules;
    std::map<Key,Evidence> latest;
    std::map<std::string,Key> sessions;
    std::set<std::string> paths;
    std::vector<Key> unavailable;
    bool project=false;

    RequestedChecks(const Run& run,bool enabled,const std::string& summary) {
        if(!enabled)return;
        for(auto i=run.delivery_first_input;i<run.inputs.size();++i) {
            const auto& input=run.inputs[i];
            if(i!=run.delivery_first_input && input.context.is_null() && run.context_requests.contains(input.request))continue;
            rules.user(input.text);
        }
        rules.summary(summary);
    }
    // A pure "run the checks" request may have no file receipt at all.
    // Supply the same actionable feedback before generic finish validation.
    // Do not consult stale/in-flight output or repeat a completed action.
    static std::optional<ToolExecution> without_evidence(const Run& run,const std::string& summary) {
        for (auto it=run.receipts.rbegin();it!=run.receipts.rend() && it->attempt==run.attempt;++it) {
            if (it->call.name=="task_finish")continue;
            if (it->state!="finished" && !it->read_only)return {};
            if (!it->execution.error && !it->execution.verification.empty())return {};
            if (bool_field(it->execution.metadata,"commandRunning"))return {};
        }
        RequestedChecks review(run,true,summary);
        if (review.rules.requested.empty())return {};
        for (const auto& step:run.receipts)
            if (step.attempt>run.previous_delivery_attempt)review.observe(step,0);
        PendingInputChecks unused;
        auto gap=review.review(0,unused);
        if (!gap || !gap->metadata.find("missingProjectChecks"))return {};
        return gap;
    }
    bool waived(const Receipt& r) const {
        if(bool_field(r.execution.metadata,"checkSkippedByUser"))return true;
        if(rules.waived.empty())return false;
        const auto& meta=r.execution.metadata;
        auto id=string_field(meta,r.call.name=="work_project_checks"?"projectCheckId":"terminalCheckId");
        return !id.empty() && rules.cancelled(id,check_identity::directory(string_field(meta,"directory")));
    }
    void observe(const Receipt& r,size_t generation) {
        if(rules.requested.empty() && rules.claims.empty())return;
        const auto& meta=r.execution.metadata;
        const auto& tool=r.call.name;
        if(tool=="write_file" || tool=="edit_file" || tool=="apply_patch" || tool=="verify_file") {
            if(r.state!="finished" || r.execution.error || !r.execution.file_proofs.is_object())return;
            for(const auto& [path,proof]:r.execution.file_proofs.as_object()) {
                if(string_field(proof,"scope")!="project")continue;
                project=true;
                if(tool=="verify_file")continue;
                auto root=delivery_path_key(string_field(proof,"root"));
                if(!root.ends_with('/'))root+='/';
                const auto file=delivery_path_key(path);
                if(file.starts_with(root))paths.insert(file.substr(root.size()));
            }
            return;
        }
        if(tool=="write_stdin") {
            const auto it=sessions.find(string_field(meta,"commandSession"));
            if(it!=sessions.end() && !bool_field(meta,"commandRunning")) {
                auto& proof=latest.at(it->second);
                // A late reply to an older session cannot close a newer one.
                if(proof.start->attempt==r.attempt && proof.start->call.id==string_field(meta,"logCallId"))
                    proof.exit=&r;
                sessions.erase(it);
            }
            return;
        }
        if(tool!="work_project_checks" && tool!="host_exec" && tool!="sandbox_exec" && tool!="exec_command")return;
        project=true;
        if(bool_field(meta,"reusedCommandReceipt") || bool_field(meta,"skippedForSibling"))return;
        const auto id=string_field(meta,tool=="work_project_checks"?"projectCheckId":"terminalCheckId");
        if(id.empty()) {
            if(tool=="work_project_checks" && r.execution.error) {
                try {
                    const auto args=Json::parse(r.call.arguments);
                    const auto name=string_field(args,"id");
                    if(!name.empty() && name!="probe" && name!="stdio")
                        unavailable.emplace_back(name,check_identity::cwd(tool,args));
                } catch(const std::exception&) { /* Malformed calls identify no check. */ }
            }
            return;
        }
        const Key key{id,check_identity::directory(string_field(meta,"directory"))};
        const auto session=string_field(meta,"commandSession");
        const auto pending=tool=="exec_command" && !session.empty() && bool_field(meta,"commandRunning");
        if(pending)sessions[session]=key;
        latest[key]={&r,pending?nullptr:&r,generation};
    }
    static bool passed(const Evidence& e) {
        return e.exit && e.exit->state=="finished" && !e.exit->execution.error &&
            !e.exit->execution.verification.empty() && !bool_field(e.exit->execution.metadata,"reusedCommandReceipt");
    }
    bool covers(const Item& item,const Key& key) const {
        if(!item.matches(key.first,key.second))return false;
        // If no directory was specified, a test in an unrelated child
        // project cannot certify edits made at the root or in a sibling.
        if(!item.dir.empty() || key.second=="." || paths.empty())return true;
        const auto prefix=delivery_path_key(key.second)+"/";
        if(std::any_of(paths.begin(),paths.end(),[&](const auto& path){return path.starts_with(prefix);}))return true;
        // A test in a subdirectory may import the edited code from the
        // parent or read one of this task's observed project inputs there.
        // The host marked only files it had already snapshotted. The usual
        // finish checks must still revalidate every one of these digests.
        const auto it=latest.find(key);
        if(it==latest.end())return false;
        const auto& inputs=it->second.start->execution.check_inputs;
        if(!inputs.is_object())return false;
        for(const auto& [path,proof]:inputs.as_object()) {
            if(!bool_field(proof,"runnerReference") || !bool_field(proof,"checkInput") ||
                string_field(proof,"sha256").size()!=64)continue;
            auto root=delivery_path_key(string_field(proof,"root"));
            if(!root.ends_with('/'))root+='/';
            const auto file=delivery_path_key(path);
            if(!file.starts_with(root))continue;
            const auto name=file.substr(root.size());
            if(paths.contains(name))return true;
            if(!bool_field(proof,"textSnapshot"))continue;
            const auto parent=name.substr(0,name.find_last_of('/')+1);
            for(const auto& edit:paths)
                if(edit.substr(0,edit.find_last_of('/')+1)==parent)return true;
        }
        return false;
    }
    static Json describe(const Item& item) {
        Json::Object out{{"id",item.id=="tests"?"test":item.id}};
        if(item.id=="tests")out["testSuite"]=true;
        if(!item.dir.empty())out["directory"]=item.dir;
        return out;
    }
    std::optional<ToolExecution> review(size_t generation, PendingInputChecks& inputs) const {
        if(rules.requested.empty() && (rules.claims.empty() || !project))return {};
        std::set<const Receipt*> bound;
        using check_requirements::Group;
        // Use only verified receipts in this generation and directory. A
        // complete top-level invocation is sufficient by itself. When the
        // model ran individual groups, ask only for a missing group.
        std::map<Key,std::set<unsigned>> groups;
        const auto group_key=[](const Group& g,const std::string& dir) {
            return Key{std::string(g.family)+"/"+std::to_string(g.total),dir};
        };
        for(const auto& [key,e]:latest) {
            if(!passed(e) || e.generation!=generation)continue;
            const auto group=Group::parse(key.first);
            if(group.total)groups[group_key(group,key.second)].insert(group.index);
        }
        auto absent=[&](const Item& item,Item* next=nullptr) {
            for(const auto& [key,e]:latest) {
                if(!covers(item,key) || !passed(e) || e.generation!=generation)continue;
                const auto group=Group::parse(key.first);
                if(group.total) {
                    const auto& done=groups.at(group_key(group,key.second));
                    if(done.size()!=group.total) {
                        if(next && next->id.empty()) {
                            unsigned n=1;
                            for(auto index:done) {
                                if(index!=n)break;
                                ++n;
                            }
                            *next={std::string(group.family)+"-"+std::to_string(n)+"-of-"+std::to_string(group.total),key.second};
                        }
                        continue;
                    }
                }
                const auto& start=*e.start;
                // A native check or an explicitly marked command already
                // has its own acceptance and input freshness validation.
                if(start.call.name!="work_project_checks" && start.execution.check_inputs.is_object() &&
                   !bool_field(Json::parse(start.call.arguments),"acceptanceCheck") && bound.insert(&start).second) {
                    ToolExecution stale{"unresolved_acceptance_check: 运行 "+key.first+
                        " 后项目文件已变化。请核对最新文件，在原目录重新执行受影响的检查，不要覆盖并发修改。",
                        true,Json::Object{{"no_side_effects",true},{"pendingAcceptance",
                            Json::Object{{"tool",start.call.name},{"callId",start.call.id},{"id",key.first},{"directory",key.second}}}}};
                    inputs.emplace_back(start.execution.check_inputs,std::move(stale));
                }
                return false;
            }
            return true;
        };
        Json::Array missing,claims;
        bool blocked=false;
        for(const auto& item:rules.requested) {
            Item next;
            if(!absent(item,&next))continue;
            missing.emplace_back(describe(next.id.empty()?item:next));
            for(const auto& check:unavailable)blocked|=covers(item,check);
        }
        for(const auto& item:rules.claims)if(absent(item))claims.emplace_back(describe(item));
        if(!missing.empty()) {
            Json::Object meta{{"no_side_effects",true},{"missingProjectChecks",missing}};
            std::string reason="unresolved_acceptance_check: 下列项目检查尚无当前版本的成功回执。"+Json(missing).dump()+
                "。核对项目目录，按用户要求补验。可用 work_project_checks 先列出检查，再按已有 id 执行。"
                "testSuite 表示项目测试，使用项目实际提供的测试入口。已经通过的无需重跑。"
                "若权限或环境不允许，说明缺项和原因，不要声称已通过。";
            if(blocked && rules.reports_block && claims.empty())meta["checksUnavailable"]=true;
            return ToolExecution{std::move(reason),true,std::move(meta)};
        }
        if(!claims.empty())return ToolExecution{
            "unresolved_acceptance_check: 报告中的检查缺少对应的成功回执。"+Json(claims).dump()+
            "。仅更正报告，准确说明实际执行的检查、结果和未验证事项。不要补做用户未要求的操作。",
            true,Json::Object{{"no_side_effects",true},{"reviewOnly",true},{"unsupportedCheckClaims",std::move(claims)}}};
        return {};
    }
};
