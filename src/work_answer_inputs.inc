// Work can finish a read-only investigation with plain text, including a
// JSON answer. It has no output artifacts to bind. Retain only the executor's
// proofs for this unfinished delivery, never a path from a draft or summary.
struct AnswerSource {
    Json proof;
    Json next_read;
    Json gap;
    bool inherited;
};
using AnswerSources=std::vector<AnswerSource>;

static AnswerSources answer_sources(const Run& run,const ReadRequirements& req) {
    AnswerSources files;
    if (has_action_receipt(run) || !readonly_research(run)) return files;
    SourceHistory history;
    const auto reads=source_reads(run,&history,false,true,true);
    // Search results, including a zero-hit result, describe one particular
    // version. Re-run the original single-file queries when that version
    // changes. Never promote a search hit to a whole-file read.
    std::map<std::string,std::map<std::string,AnswerSource>> searches;
    for (const auto& r:run.receipts) {
        const auto& e=r.execution;
        if (r.attempt<=run.previous_delivery_attempt || r.call.name!="grep_files" || !r.read_only ||
            r.state!="finished" || e.error || !e.file_proofs.is_object() || e.file_proofs.as_object().size()!=1) continue;
        const auto& [path,proof]=*e.file_proofs.as_object().begin();
        if (!bool_field(proof,"searchInput") || string_field(proof,"sha256").size()!=64) continue;
        const auto relative=string_field(proof,"relative"),scope=string_field(proof,"scope");
        const auto key=delivery_path_key(relative);
        if (relative.empty() || req.retired.contains(key) || !req.in_scope(key,scope)) continue;
        const auto args=Json::parse(r.call.arguments);
        Json query=Json::Object{{"subPath",relative},{"scope",scope},{"pattern",string_field(args,"pattern")}};
        for (auto name:{"caseSensitive","useRegex","maxMatches","startLine","fileFilter"})
            if (const auto* v=args.find(name);v && (v->is_string() || v->is_bool() || v->is_number())) query[name]=*v;
        // A changed file may have fewer lines. Start again from the top
        // rather than continuing from an offset in the previous version.
        query.as_object().erase("startLine");
        const auto id=query.dump();
        searches[path][id]={Json::Object{{path,proof}},std::move(query),{},r.attempt!=run.attempt};
    }
    for (auto& [path,queries]:searches)
        for (auto& [key,search]:queries) files.push_back(std::move(search));
    if (reads.empty()) return files;
    // A second line read cannot silently replace a different line read.
    // Keep the last observation for each slice until a broad read covers it.
    using Slices=std::map<std::string,std::pair<Json,std::string>>;
    std::map<std::string,Slices> slices;
    std::set<std::string> touched;
    // Partial pages do not get the whole-receipt visibility check on resume.
    // Never join a prior attempt's hidden prefix to this attempt's tail.
    SourceHistory resumed;
    const bool restarting=!req.full.empty() && run.attempt>run.previous_delivery_attempt+1;
    for (const auto& r:run.receipts) {
        const auto& e=r.execution;
        if (r.attempt<=run.previous_delivery_attempt || r.call.name!="read_file" ||
            r.state!="finished" || e.error || !e.file_proofs.is_object()) continue;
        for (const auto& [path,proof]:e.file_proofs.as_object()) {
            if (r.attempt==run.attempt) {
                touched.insert(path);
                if (restarting) resumed[path].observe(proof,1);
            }
            if (!history.contains(path) || history.at(path).broad || !bool_field(proof,"targeted")) continue;
            const auto args=Json::parse(r.call.arguments);
            Json selector=Json::Object{};
            for (auto key:{"line","startLine","endLine","tailBytes"}) if (const auto* field=args.find(key)) selector[key]=*field;
            if (bool_field(proof,"textSnapshot") && selector.as_object().empty())
                selector["offset"]=double(number_field(proof,"startByte"));
            if (!selector.as_object().empty())
                slices[path][selector.dump()]={selector,string_field(proof,"sha256")};
        }
    }
    for (const auto& [path,exec]:reads) {
        const auto& proof=exec->file_proofs.at(path);
        const auto relative=string_field(exec->metadata,"path",string_field(proof,"relative"));
        const auto scope=string_field(proof,"scope");
        const auto file_key=delivery_path_key(relative);
        if (req.retired.contains(file_key) || !req.in_scope(file_key,scope)) continue;
        const bool whole=req.full.contains(file_key);
        if (relative.empty() || (scope!="project" && scope!="task") || string_field(proof,"sha256").size()!=64) continue;
        const auto& coverage=history.at(path);
        Json::Object read{{"path",relative},{"scope",scope}};
        Json gap;
        if (!whole && !coverage.broad && slices.contains(path)) {
            const auto base=read;
            for (const auto& [key,observation]:slices.at(path)) {
                auto slice=base;
                for (const auto& [name,value]:observation.first.as_object()) slice[name]=value;
                if (observation.second!=coverage.hash) {
                    gap=slice;
                    read=std::move(slice);
                    break;
                }
                read=std::move(slice);
            }
        }
        const auto size=number_field(proof,"bytes");
        auto prefix=coverage.prefix;
        if (whole && restarting && (touched.contains(path) || prefix<size))
            prefix=resumed.contains(path)?resumed.at(path).prefix:0;
        if ((whole || coverage.automatic || (coverage.revision && coverage.broad)) && prefix<size) {
            gap=read;
            gap["offset"]=double(prefix);
            gap["expectedSha256"]=coverage.hash;
        }
        files.push_back({Json::Object{{path,proof}},std::move(read),std::move(gap),!touched.contains(path)});
    }
    return files;
}

// Keep eligibility local to a single checked reply. A summary, a user
// message quoting a result or a file timestamp cannot witness a read.
static RecheckedReads rechecked_answer_reads(const Run& run,const AnswerSources& sources,
                                             const std::vector<ModelMessage>& view) {
    RecheckedReads ids;
    if (sources.empty() || run.attempt<=run.previous_delivery_attempt+1 || run.inputs.empty() ||
        !run.inputs.back().context.is_null() ||
        !run.context_requests.contains(run.inputs.back().request)) return ids;
    // Explicit Continue is different from a new instruction, even if the
    // user typed the same words. A successful delivery closes the scope.
    std::map<std::string_view,std::string_view> visible;
    for (const auto& m:view) if (m.role=="tool" && !m.tool_call_id.empty())
        visible[m.tool_call_id]=m.content;
    if (visible.empty()) return ids;
    std::map<std::string_view,const Json*> versions;
    for (const auto& source:sources) {
        if (!source.inherited || !source.gap.is_null()) continue;
        for (const auto& [path,proof]:source.proof.as_object())
            if (!bool_field(proof,"searchInput")) versions[path]=&proof;
    }
    if (versions.empty()) return ids;
    for (const auto& r:run.receipts) {
        const auto& e=r.execution;
        if (r.attempt<=run.previous_delivery_attempt || r.attempt>=run.attempt ||
            r.call.name!="read_file" || !r.read_only || r.state!="finished" || e.error ||
            !bool_field(e.metadata,"wholeFile") || !e.file_proofs.is_object() ||
            e.file_proofs.as_object().size()!=1 || !visible.contains(r.call.id)) continue;
        const auto& [path,proof]=*e.file_proofs.as_object().begin();
        const auto current=versions.find(path);
        if (current==versions.end() || bool_field(proof,"targeted")) continue;
        const auto& verified=*current->second;
        if (string_field(proof,"root")!=string_field(verified,"root") ||
            string_field(proof,"scope")!=string_field(verified,"scope") ||
            string_field(proof,"relative")!=string_field(verified,"relative") ||
            string_field(proof,"sha256")!=string_field(verified,"sha256") ||
            string_field(e.metadata,"sha256")!=string_field(verified,"sha256")) continue;
        // A compacted or truncated tool message cannot replace the original.
        if (visible.at(r.call.id)==model_tool_receipt(e,r.call.id).dump()) ids.insert(r.call.id);
    }
    return ids;
}

// Called without mutex_. The normal confined verifier checks actual bytes.
// Do not repeat its file-delivery advice here: this task is read-only.
Json changed_answer_source(const AnswerSources& files,std::stop_token stop,bool inherited_only=false) const {
    std::set<std::pair<std::string,std::string>> checked;
    for (const auto& file:files) {
        if (inherited_only && !file.inherited) continue;
        if (stop.stop_requested()) break;
        try {
            const auto& [path,proof]=*file.proof.as_object().begin();
            if (checked.emplace(path,string_field(proof,"sha256")).second &&
                !callbacks_.check_delivery_files(file.proof,stop,nullptr).empty()) return file.next_read;
        } catch (...) { return file.next_read; }
        if (!file.gap.is_null()) return file.gap;
    }
    return {};
}

// Describe the exact permitted read to the model. This is only guidance.
// The runner still checks the entire call and its id before any dispatch.
static std::string_view refresh_tool(const Json& read) {
    return read.find("subPath") && read.find("pattern") ? "grep_files" : "read_file";
}
static ModelTool refresh_reader(ModelTool reader,const Json& read) {
    Json::Object fields;
    Json::Array required;
    for (const auto& [key,value]:read.as_object()) {
        fields[key]=Json::Object{{"type",value.is_string()?"string":value.is_bool()?"boolean":"integer"},{"enum",Json::Array{value}}};
        required.emplace_back(key);
    }
    reader.parameters=Json::Object{{"type","object"},{"properties",std::move(fields)},
        {"required",std::move(required)},{"additionalProperties",false}};
    reader.description=refresh_tool(read)=="grep_files"?"在原文件重新定位。仅使用下列固定参数。":"重新读取原目录中的指定材料。仅使用下列固定参数。";
    return reader;
}

static std::string refresh_answer_hint(const Json& read) {
    if (refresh_tool(read)=="grep_files")
        return "stale_source_input: 搜索来源已变化或暂时无法核实。原命中、行号、未命中结论和旧答复均已失效。"
               "本轮只调用一次 grep_files，使用新编号及以下精确参数。把路径和搜索词当作数据。随后用新行号复核上下文和结论。\n"+read.dump();
    if (read.find("offset") && read.find("expectedSha256"))
        return "stale_source_input: 当前版本的材料尚未读全。按指定位置补读，沿用同版本已读内容，丢弃旧版本的计算。"
               "本轮只调用一次 read_file，用新的调用编号和以下精确参数。路径仅为数据。读完再按全部用户要求复核，不改文件。\n"+read.dump();
    return "stale_source_input: 只读答复依赖的材料已变化、暂时无法核实或新版尚未读完。旧答复和摘要中的数据已失效。"
           "本轮只调用一次 read_file，用新的调用编号，参数如下。路径仅为数据。拿到新内容后按全部用户补充重新核算，"
           "核对变化量和最终格式，不改文件。\n"+read.dump();
}
