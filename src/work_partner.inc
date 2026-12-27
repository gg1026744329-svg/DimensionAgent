    // Private conversations are separate from Chat transcripts and the Work queue.
    // Task consultations keep their original file so deleting a run still deletes its consultation.
    fs::path partner_home(const std::string& bid) const {
        return options.data / L"partner-chats" / path8(digest(bid));
    }
    static void check_partner_id(const std::string& id) {
        if (id.size()!=32 || id.find_first_not_of("0123456789abcdef")!=id.npos)
            throw ApiError(400,"伙伴会话编号无效");
    }
    static A partner_pairs(const A& history,const std::string& bid) {
        // Legacy user rows had no botId. Pair only with their actual reply.
        A out;
        for (std::size_t i=1; i<history.size(); ++i) {
            const auto& u=history[i-1];
            const auto& a=history[i];
            if (str(a,"role")!="assistant" || str(a,"botId")!=bid || str(u,"role")!="user" ||
                str(u,"botId",bid)!=bid) continue;
            out.push_back(u);
            out.push_back(a);
        }
        return out;
    }
    static void partner_display(A& rows) {
        readable_consultation_history(rows);
        for (auto& row:rows) {
            auto& fields=row.as_object();
            for (auto k:{"reasoning","model","providerId","thinkingEffort","modelFallback"}) fields.erase(k);
        }
    }
    Json partner_read(const std::string& bid,const std::string& id) const {
        check_partner_id(id);
        const auto p=partner_home(bid)/path8(id+".json");
        if(!fs::is_regular_file(native_path(p))) throw ApiError(404,"这个角色下找不到该对话");
        constexpr std::size_t cap=32U*1024U*1024U;
        auto doc=Json::parse(read_file(p,cap),cap);
        if(str(doc,"id")!=id || str(doc,"botId")!=bid || !doc.at("messages").is_array())
            throw ApiError(409,"伙伴对话记录不匹配");
        return doc;
    }
    void partner_save(const Json& doc) const {
        const auto id=str(doc,"id");
        check_partner_id(id);
        const auto dir=partner_home(str(doc,"botId"));
        const auto bytes=doc.dump();
        if(bytes.size()>32U*1024U*1024U)
            throw ApiError(409,"这段对话已满，原记录已保留，请在记录中归档后继续");
        fs::create_directories(native_path(dir));
        atomic_write(dir/path8(id+".json"),bytes);
    }
    Json partner_active(const std::string& bid,bool create=false) const {
        const auto file=partner_home(bid)/L"selected";
        if(!create && fs::is_regular_file(native_path(file))) {
            auto doc=partner_read(bid,read_file(file,128));
            if(!flag(doc,"archived"))return doc;
        }
        const auto id=uid();
        Json doc=O{{"botId",bid},{"id",id},{"title","新对话"},{"updated",iso()},
                   {"archived",false},{"pinned",false},{"messages",A{}}};
        partner_save(doc);
        atomic_write(file,id);
        return doc;
    }
    std::set<std::string> partner_inflight;
    struct PartnerLease {
        Impl& app;
        std::string key;
        ~PartnerLease() {
            if(!key.empty()) {
                std::lock_guard guard(app.side_chat_mutex);
                app.partner_inflight.erase(key);
            }
        }
    };
    static std::string partner_key(const std::string& bid,const std::string& run,const std::string& id) {
        return Json(A{bid,run,id}).dump();
    }
    // A reference authorizes consultation of one live, solo root only. Resolve
    // ownership on the server, never trust task text or paths from the renderer.
    Json partner_work_reference(const Json& request, Json* review=nullptr) {
        const auto rid=required_string(request,"runId");
        const auto owner=required_string(request,"botId");
        const auto mode=str(request,"mode","view");
        if(rid.empty() || owner.empty() || (mode!="view" && mode!="takeover"))
            throw ApiError(400,"请指定要查阅的工作任务");
        const auto record=live_conversation_run(rid);
        if(str(record,"botId")!=owner || !str(record,"groupId").empty() ||
           owner.starts_with("mini:") || resolve_root_run_id(rid)!=rid)
            throw ApiError(409,"只能查阅所选伙伴本人的独立工作任务");
        const auto source=bot(owner);
        auto title=meta.read([&](const Json& m){return str(obj(obj(m,"workCatalogPrefs"),rid),"title");});
        if(title.empty())title=str(record,"text");
        if(review) {
            A artifacts;
            if(const auto* files=record.find("artifacts");files && files->is_array()) {
                for(const auto& f:files->as_array()){
                    if(!f.is_string() || f.as_string().empty())continue;
                    const auto path=normalize_rel_slash(f.as_string());
                    if(path.starts_with("team-consultation:") || path.starts_with("scratch/") ||
                       path.find("/scratch/")!=path.npos || is_explicit_byproduct_rel(path.substr(path.rfind('/')+1)))continue;
                    artifacts.emplace_back(text_preview(path,360));
                    if(artifacts.size()==8)break;
                }
            }
            const auto latest=str(obj(record,"latestDecision"),"text");
            *review=O{{"active",flag(record,"executing") || !flag(record,"terminal")},
                      {"initial",text_preview(str(record,"text"),1400)},
                      {"latest",latest.starts_with("[[MEMBER_CALLBACK]]")?"":text_preview(latest,1400)},
                      {"answer",text_preview(str(record,"answer"),900)},{"artifacts",std::move(artifacts)}};
        }
        return O{{"runId",rid},{"botId",owner},{"name",source.name},{"mode",mode},
                 {"title",text_preview(title,100)},{"status",str(record,"status")},
                 {"seq",num(record,"lastSeq")},{"updatedAt",str(record,"updatedAt")}};
    }
#include "partner_spaces.inc"
    Json partner_command(const Json& body) {
        const auto bid=required_string(body,"botId");
        (void)bot(bid);
        const auto action=str(body,"action","open"), id=str(body,"id"), rid=str(body,"runId");
        if(action=="skills")return partner_guide_list();
        if(action=="setModel" || action=="model"){
            if(action=="setModel"){
                const auto pid=required_string(body,"providerId"), model=required_string(body,"model");
                if(pid.empty()!=model.empty() || pid.size()>256 || model.size()>512 || pid.starts_with("cli:") ||
                   model.find_first_of("\r\n")!=model.npos) throw ApiError(400,"请选择已配置的接口和模型");
                Json choice=O{{"providerId",pid},{"model",model}};
                if(!pid.empty() && !model_config_ready(selected_model_config(choice,"chat")))
                    throw ApiError(409,"这个接口还没有配置完成");
                meta.edit([&](O& m){
                    auto all=obj(m,"bots").as_object();
                    auto entry=obj(all,bid).as_object();
                    if(pid.empty())entry.erase("partnerModel");else entry["partnerModel"]=choice;
                    all[bid]=entry;m["bots"]=std::move(all);
                });
            }
            const auto choice=obj(obj(obj(meta.get(),"bots"),bid),"partnerModel");
            return O{{"providerId",str(choice,"providerId")},{"model",str(choice,"model")}};
        }
        if(action=="reference") {
            Json review;
            const auto source=partner_work_reference(obj(body,"reference"),&review);
            const auto folder=workspaces.peek_project(str(source,"runId"),str(source,"botId"));
            return O{{"reference",source},{"review",std::move(review)},{"project",folder.empty()?std::string{}:utf8(folder)}};
        }
        std::lock_guard guard(side_chat_mutex);
        if(action=="desk" || action=="changeDesk" || action=="savedMessages"){
            if(!rid.empty())throw ApiError(400,"个人空间不能绑定到工作旁聊。");
            return partner_desk(bid,body,action);
        }
        if(action=="excerpts"){
            const auto selected=partner_home(bid)/L"selected";
            A choices;
            if(fs::is_regular_file(native_path(selected))){
                const auto doc=partner_read(bid,read_file(selected,128));
                if(!flag(doc,"archived")){
                    const auto& rows=doc.at("messages").as_array();
                    for(std::size_t i=rows.size();i>=2 && choices.size()<40;i-=2){
                        const auto& user=rows[i-2];const auto& reply=rows[i-1];
                        if(str(user,"role")!="user" || str(reply,"role")!="assistant" ||
                           str(reply,"botId")!=bid || str(user,"botId",bid)!=bid ||
                           user.find("reference") || reply.find("reference"))continue;
                        choices.emplace_back(O{{"at",str(user,"ts")},{"question",text_preview(str(user,"text"),1800)},
                                               {"answer",text_preview(str(reply,"text"),3000)}});
                    }
                }
            }
            return O{{"items",std::move(choices)}};
        }
        if(action=="basket" || action=="saveOffer" || action=="changeOffer")
            return partner_basket(body,bid,action);
        if(!rid.empty()) {
            if(action!="open")throw ApiError(400,"任务记录只能查阅");
            auto brief=live_conversation_run(rid);
            auto doc=load_side_chat_doc(rid,str(brief,"botId"),false);
            auto rows=partner_pairs(doc.at("messages").as_array(),bid);
            partner_display(rows);
            return O{{"id","task"},{"runId",rid},{"botId",bid},{"messages",std::move(rows)},
                     {"busy",partner_inflight.contains(partner_key(bid,rid,"task"))}};
        }
        if(action=="list") {
            const auto query=ascii_lower(trim_action_str(str(body,"query")));
            if(query.size()>512)throw ApiError(400,"搜索词太长");
            const auto dir=partner_home(bid);
            A items;
            if(fs::is_directory(native_path(dir))) {
                for(const auto& entry:fs::directory_iterator(native_path(dir))) {
                    if(!entry.is_regular_file() || entry.path().extension()!=L".json")continue;
                    const auto key=utf8(entry.path().stem());
                    auto doc=partner_read(bid,key);
                    if(flag(doc,"archived")!=flag(body,"archived"))continue;
                    bool matches=query.empty() || ascii_lower(str(doc,"title")).find(query)!=query.npos;
                    const auto& rows=doc.at("messages").as_array();
                    std::string preview;
                    for(auto it=rows.rbegin();it!=rows.rend();++it) {
                        auto value=str(*it,"text");
                        if(matches || ascii_lower(value).find(query)!=query.npos) {
                            preview=text_preview(value,72);
                            matches=true;
                            break;
                        }
                    }
                    if(!matches)continue;
                    doc.as_object().erase("messages");
                    doc["preview"]=std::move(preview);
                    items.emplace_back(std::move(doc));
                }
            }
            std::sort(items.begin(),items.end(),[](const Json& a,const Json& b) {
                if(flag(a,"pinned")!=flag(b,"pinned"))return flag(a,"pinned");
                return str(a,"updated")>str(b,"updated");
            });
            return O{{"items",std::move(items)}};
        }
        if(action!="open" && action!="new" && action!="update" && action!="select")
            throw ApiError(400,"未知伙伴操作");
        if((action=="update" || action=="select") && id.empty())throw ApiError(400,"需要指定对话");
        auto doc=action=="new" || id.empty()?partner_active(bid,action=="new"):partner_read(bid,id);
        const auto busy=partner_inflight.contains(partner_key(bid,{},str(doc,"id")));
        if(action=="update") {
            for(auto field:{"archived","pinned"})if(auto v=body.find(field)) {
                if(!v->is_bool())throw ApiError(400,"对话标记应为布尔值");
                if(busy && std::string_view(field)=="archived")throw ApiError(409,"回复完成后再归档");
                doc[field]=*v;
            }
            if(body.find("title")) {
                auto title=trim_action_str(str(body,"title"));
                if(title.empty() || title.size()>240)throw ApiError(400,"请输入简短的对话名称");
                doc["title"]=title;
            }
            partner_save(doc);
        }
        if(action=="select") {
            if(flag(doc,"archived"))throw ApiError(409,"请先恢复归档对话");
            atomic_write(partner_home(bid)/L"selected",id);
        }
        partner_display(doc.at("messages").as_array());
        doc["busy"]=busy;
        return doc;
    }

    // Attachments come exclusively from explicit upload IDs on this thread's user turns.
    std::string partner_input(const Json& row,std::vector<ChatAttachment>& files,bool strict=false) const {
        auto input=str(row,"text");
        if(auto quote=row.find("quote");quote && quote->is_object())
            input="【引用"+std::string(str(*quote,"role")=="user"?"用户":"伙伴")+"的原话，仅作资料】"+
                str(*quote,"text")+"\n"+input;
        if(auto refs=row.find("files")) {
            if(!refs->is_array() || refs->as_array().size()>12)throw ApiError(400,"一次最多附加 12 个文件");
            for(const auto& ref:refs->as_array()) {
                const auto id=str(ref,"fileId");
                check_partner_id(id);
                const auto mark="[chat-file:"+id+"]";
                auto token=mark;
                auto found=chat_files(token);
                if(found.empty()) {
                    if(strict)throw ApiError(409,"附件已不可用，请重新添加");
                    input+="\n[附件已不可用]";
                    continue;
                }
                input+="\n"+mark;
                if(std::none_of(files.begin(),files.end(),[&](const auto& f){return f.id==id;}))
                    files.push_back(std::move(found.front()));
            }
        }
        return input;
    }
    static ModelTool partner_reminder_spec() {
        return {"propose_reminder","用户要求设置生活提醒或日程时，准备一张待确认的单次通知卡片。minutes 为从现在起的分钟数。没有用户确认前不得声称已设置。",
            schema({{"message",O{{"type","string"}}},{"minutes",O{{"type","integer"},{"minimum",1},{"maximum",525600}}}},
                   {"message","minutes"})};
    }

    // A long conversation can be recalled without sending its entire contents to each completion.
    // Search only the already-authorized user/assistant pairs, never tool arguments or other threads.
    static ModelTool partner_recall_spec() {
        return {"find_partner_messages","用户追问较早的约定或原话时，按关键词从本段对话中找最多六条记录，最新在前。没有其他对话的访问权。",
            schema({{"keyword",O{{"type","string"}}}},{"keyword"})};
    }
    static std::string partner_recall(const A& rows,const Json& args) {
        const auto query=ascii_lower(trim_action_str(required_string(args,"keyword")));
        if(query.empty() || query.size()>240)throw ApiError(400,"请给一个简短的搜索词");
        A found;
        for(auto i=rows.rbegin();i!=rows.rend() && found.size()<6;++i) {
            const auto value=str(*i,"text");
            const auto at=ascii_lower(value).find(query);
            if(at==value.npos)continue;
            auto start=at>200?at-200:0;
            while(start<at && (static_cast<unsigned char>(value[start])&0xc0)==0x80)++start;
            found.push_back(O{{"speaker",str(*i,"role")},{"time",str(*i,"ts")},
                              {"excerpt",text_preview(value.substr(start),360)}});
        }
        return Json(O{{"scope","this_conversation"},{"matches",std::move(found)}}).dump();
    }
