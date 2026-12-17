namespace {
// A verified write is distinct from the acceptance of the resulting project.
// This projection never reads a file, opens a workspace or consults model text.
struct NativeWrite {
    std::string scope,path,file_key,sha;
    double bytes=-1;
    unsigned slot=0;
};
bool safe_write_name(const std::string& s) {
    if(s.empty() || s.size()>1024 || s.front()=='/' || s.back()=='/' ||
       s.find_first_of(":*?<>\"|")!=s.npos || s.find("//")!=s.npos ||
       std::any_of(s.begin(),s.end(),[](unsigned char c){return c<32 || c==127;}))return false;
    const auto p=path8(s);
    if(p.has_root_path())return false;
    for(const auto& part:p){
        const auto& str=part.native();
        if(str.empty() || str.back()==L'.' || str.back()==L' ')return false;
    }
    return true;
}
std::vector<NativeWrite> native_writes(const Json& e,bool member) {
    std::vector<NativeWrite> out;
    const auto type=str(e,"type");
    if(type!="tool_result" && !(member && type=="subagent"))return out;
    const auto& data=e.at("data");
    auto valid_sha=[](const std::string& s){
        return s.size()==64 && s.find_first_not_of("0123456789abcdef")==std::string::npos;
    };
    auto bytes=[](const Json& proof) {
        const auto n=num(proof,"bytes",-1);
        return n>=0 && n<=1048576 && std::floor(n)==n?n:-1.;
    };
    if(member){
        // The caller has validated the worker, step, shared project and proof
        // with AdvisorChecks::member_project_write. Re-bind file_id on access.
        const auto& step=data.at("step");
        const auto& proof=step.at("file_proof");
        auto path=str(step,"target");
        std::replace(path.begin(),path.end(),'\\','/');
        const auto key=ascii_lower(str(proof,"file_id")),sha=ascii_lower(str(proof,"sha256"));
        if(safe_write_name(path) && valid_sha(key) && valid_sha(sha))
            out.push_back({"project",path,key,sha,bytes(proof),1});
        return out;
    }
    const auto* call=data.find("call");
    const auto* op=data.find("execution");
    if(!call || !op || str(*call,"id").empty())return out;
    const auto name=str(*call,"name");
    const bool patch=name=="apply_patch";
    if(!patch && name!="write_file" && name!="edit_file")return out;
    const auto* proofs=op->find("fileProofs");
    const auto* meta=op->find("metadata");
    const auto* saved=op->find("artifacts");
    if(!proofs || !proofs->is_object() || !meta || !saved || !saved->is_array() ||
       !op->find("error") || !op->at("error").is_bool() || (!patch && flag(*op,"error")))return out;
    // A partially failed patch only records the files read back before it stopped.
    const auto* rows=meta->find("files");
    if(patch && (!rows || !rows->is_array()))return out;
    const auto count=patch?rows->as_array().size():std::size_t{1};
    if(count>16 || count!=proofs->as_object().size() || count!=saved->as_array().size())return out;
    for (std::size_t i=0;i<count;++i) {
        const auto& row=patch?rows->as_array()[i]:*meta;
        auto path=str(row,"path");
        std::replace(path.begin(),path.end(),'\\','/');
        const auto scope=str(row,"scope");
        if (!safe_write_name(path) || (scope!="project" && scope!="task"))continue;
        const auto& target=saved->as_array()[i];
        if(!target.is_string())continue;
        const auto& full=target.as_string();
        const auto* proof=proofs->find(full);
        if(!proof || str(*proof,"scope")!=scope)continue;
        const auto root=path8(str(*proof,"root"));
        const auto sha=ascii_lower(str(*proof,"sha256"));
        if(!root.is_absolute() || !valid_sha(sha) || sha!=ascii_lower(str(row,"sha256")) ||
           utf8((root/path8(path)).make_preferred())!=full)continue;
        out.push_back({scope,path,digest(full),sha,bytes(*proof),static_cast<unsigned>(i+1)});
    }
    return out;
}
void project_write_names(Json::Object& dest,const Json& e,bool member=false) {
    try {
        Json::Array names;
        for(const auto& entry:native_writes(e,member))
            names.emplace_back(Json::Object{{"path",entry.path},{"scope",entry.scope},{"file",double(entry.slot)}});
        if(names.empty())return;
        dest["writeFiles"]=std::move(names);
        dest["sourceAttempt"]=num(e,"attempt");
        dest["runId"]=str(e,"runId");
    } catch (const std::exception&) {} // A legacy record must not interrupt playback.
}
} // namespace

// Compare only a proven operation against its originally bound workspace.
// Never execute, restore or promote the write to an accepted delivery.
Json Application::Impl::prior_write_states(const std::string& run_id,const Json& snapshot,
                                           std::uint64_t exact,const std::string& filter,bool compare_live,unsigned slot) {
    const auto current=num(snapshot,"attempt");
    const auto latest=static_cast<std::uint64_t>(num(snapshot,"lastSeq",num(snapshot,"sequence")));
    if (exact>latest) throw ApiError(404,"这条写入记录不在当前任务中。");
    const auto end=exact ? exact : latest;
    const auto start=slot && exact ? end-1 : (end>1024 ? end-1024 : 0);
    const bool stopped=stopped_write_attempt(str(snapshot,"status"));
    A files,interrupted;
    auto result=[&](bool more) {
        O response{{"files",std::move(files)},{"limited",more},{"throughSeq",double(end)}};
        if(!interrupted.empty())response["interruptedFiles"]=std::move(interrupted);
        return response;
    };
    if ((current<2 && !stopped) || end==0) return result(false);
    const RunExecutionContext ctx{run_id,str(snapshot,"botId"),str(snapshot,"groupId"),1};
    const auto project=workspaces.peek_project(run_id,ctx.bot_id);
    const auto task=effective_task_workspace(ctx);
    struct Start {std::string tool,path,checksum; double bytes=-1;};
    using Key=std::pair<unsigned,std::string>;
    std::map<Key,Start> pending;
    struct Write {
        unsigned attempt;
        std::uint64_t seq;
        std::string scope,path,checksum;
        double bytes;
        unsigned slot=0;
        bool member=false;
    };
    std::vector<Write> writes;
    auto collect=[&](const Json& event) {
        const auto type=str(event,"type");
        if (str(event,"runId")!=run_id) return;
        const auto attempt=static_cast<unsigned>(num(event,"attempt"));
        if (!attempt || attempt>current || (attempt==current && !stopped)) return;
        const auto& data=event.at("data");
        const auto seq=static_cast<std::uint64_t>(num(event,"seq"));
        if(type!="cli_stream_event"){
            if(exact && seq!=exact)return;
            const bool member=AdvisorChecks::member_project_write(event);
            for(const auto& item:native_writes(event,member)){
                if((slot && item.slot!=slot) || (!filter.empty() && ascii_lower(item.path).find(filter)==item.path.npos))continue;
                const auto& root=item.scope=="project"?project:task;
                if(root.empty() || !root.is_absolute() || digest(utf8((root/path8(item.path)).make_preferred()))!=item.file_key)continue;
                writes.push_back({attempt,seq,item.scope,item.path,item.sha,item.bytes,item.slot,member});
            }
            return;
        }
        if(slot)return;
        const auto kind=str(data,"kind"),id=str(data,"toolCallId"),name=str(data,"toolName");
        if (id.empty() || !str(data,"subagentId").empty() || !str(data,"parentToolCallId").empty()) return;
        const Key key{attempt,id};
        if (kind=="tool_start") {
            pending.erase(key);
            if (name!="write_file" && name!="patch") return;
            const auto args=Json::parse(str(data,"args"));
            Start input{name,str(args,"path"),{}};
            if (input.path.empty() || input.path.size()>2048 || input.path.find('\0')!=input.path.npos) return;
            if (name=="write_file") {
                const auto* content=args.find("content");
                if (!content || !content->is_string()) return;
                input.bytes=double(content->as_string().size());
                input.checksum=digest(content->as_string());
            }
            pending.emplace(key,std::move(input));
            return;
        }
        if (kind!="tool_end") return;
        auto item=pending.extract(key);
        if (item.empty() || item.mapped().tool!=name || (exact && seq!=exact) ||
            flag(data,"isError",true) || num(data,"exitCode")!=0) return;
        auto& input=item.mapped();
        const auto receipt=Json::parse(str(data,"output"));
        const auto path=str(receipt,"resolved_path");
        const auto* modified=receipt.find("files_modified");
        if (path.empty() || path.find('\0')!=path.npos || receipt.find("error") ||
            !modified || !modified->is_array() || modified->as_array().size()!=1 ||
            !modified->as_array()[0].is_string() || modified->as_array()[0].as_string()!=path) return;
        if (name=="write_file") {
            if (!flag(receipt,"verified") || num(receipt,"bytes_written",-1)!=input.bytes) return;
        } else {
            const auto* list=receipt.find("file_write_receipts");
            if (!flag(receipt,"success") || !list || !list->is_array() || list->as_array().size()!=1) return;
            const auto& row=list->as_array()[0];
            if (!row.is_array() || row.as_array().size()!=3 || !row.as_array()[0].is_string() ||
                row.as_array()[0].as_string()!=path || !row.as_array()[2].is_string()) return;
            input.checksum=row.as_array()[2].as_string();
            if (input.checksum.size()!=64 || input.checksum.find_first_not_of("0123456789abcdef")!=std::string::npos) return;
        }
        const auto absolute=path8(path);
        const auto original=path8(input.path);
        if (!absolute.is_absolute() || absolute.lexically_normal()!=absolute) return;
        for (const auto* root:{&project,&task}) {
            if (root->empty() || !root->is_absolute()) continue;
            const auto rel=absolute.lexically_relative(*root);
            if (rel.empty() || rel.has_root_path() || *rel.begin()==L".." || rel==L".") continue;
            const auto claimed=original.is_absolute() ? original : *root/original;
            if (claimed.lexically_normal()!=absolute) continue;
            const auto target=normalize_rel_slash(utf8(rel));
            if (target.size()>1024 || (!filter.empty() && ascii_lower(target).find(filter)==target.npos)) return;
            writes.push_back({attempt,seq,root==&project?"project":"task",target,input.checksum,input.bytes});
            return;
        }
    };
    for (auto cursor=start;cursor<end;) {
        const auto page=work->events_after(run_id,cursor,std::min<std::uint64_t>(128,end-cursor));
        const auto before=cursor;
        for (const auto& event:page.at("events").as_array()) {
            const auto next=static_cast<std::uint64_t>(num(event,"seq"));
            if (next<=cursor || next>end) break;
            cursor=next;
            try { collect(event); }
            catch (const std::exception&) {} // A truncated/legacy event cannot establish a version.
        }
        if (cursor==before) throw ApiError(409,"暂时无法读取这段写入记录。");
    }
    bool limited=!exact && start!=0;
    size_t budget=8U*1024U*1024U;
    std::set<std::pair<std::string,std::string>> seen,seen_stopped;
    for (auto it=writes.rbegin();it!=writes.rend();++it) {
        const bool latest_stopped=!exact && it->attempt==current;
        if (!(latest_stopped?seen_stopped:seen).emplace(it->scope,ascii_lower(it->path)).second) continue;
        auto& list=latest_stopped?interrupted:files;
        if (list.size()>=(exact?16u:12u)) {limited=true;continue;}
        O item{{"attempt",double(it->attempt)},{"seq",double(it->seq)},{"scope",it->scope},{"path",it->path}};
        if(it->slot)item["file"]=double(it->slot);
        if(it->member)item["source"]="ratkin";
        if (it->bytes>=0) item["recordedBytes"]=it->bytes;
        std::string state="not_checked";
        if (compare_live) {
            state="unavailable";
            try {
                const auto file=confined(it->scope=="project"?project:task,it->path);
                std::error_code ec;
                if (fs::is_regular_file(native_path(file),ec)) {
                    const auto size=fs::file_size(native_path(file),ec);
                    if (!ec) {
                        item["currentBytes"]=double(size);
                        if (it->bytes>=0 && double(size)!=it->bytes) {
                            state="changed";
                            // Size alone never proves an append. Use the recorded byte count,
                            // not a decoded character count. No inference for hash-only patches.
                            if (it->bytes>0 && double(size)>it->bytes && size<=delivery_digest_file_limit && size<=budget) {
                                budget-=static_cast<size_t>(size);
                                auto bytes=read_file(file,delivery_digest_file_limit);
                                if (bytes.size()==size) {
                                    bytes.resize(static_cast<size_t>(it->bytes));
                                    const bool retained=digest(bytes)==it->checksum;
                                    item["originalPrefixUnchanged"]=retained;
                                    if (retained) {
                                        const auto extra=size-bytes.size();
                                        item["appendedBytes"]=double(extra);
                                        item["conclusion"]="原写入的 "+std::to_string(bytes.size())+" 字节完整保留，末尾多了 "+
                                            std::to_string(extra)+" 字节。只核对了当时的写入，不能证明当前版本通过验收。";
                                    } else item["conclusion"]="文件变长了，原有部分也有变化。需要重新核对。";
                                }
                            }
                        } else if (size>delivery_digest_file_limit || size>budget) state="unknown";
                        else state=compare_delivery_version(file,size,O{{"bytes",it->bytes},{"sha256",it->checksum}},budget).state;
                    }
                }
            } catch (const std::exception&) {}
        }
        item["writeVersion"]=state;
        list.emplace_back(std::move(item));
    }
    return result(limited);
}
