// Included in RunService::Impl. Only compare explicit structured values with
// one line reference in the same sentence. No file reads or fuzzy matching.
static void review_log_citation(const Run& run, const PendingInputChecks& checked, ToolExecution& delivery) {
    if (checked.empty() || delivery.result.size()>65536 ||
        delivery.result.find('=')==std::string::npos ||
        string_field(delivery.metadata,"deliveryMode")!="complete") return;
    using View=std::string_view;
    // Keep only unambiguous key=value tokens. Identifiers and numbers must
    // match in full (status=ok is not status=okay, and n=3 is not n=30).
    const auto fields=[](View s) {
        constexpr View chars="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789.-";
        std::map<View,View> out;
        for (auto pos=s.find('=');pos!=s.npos;pos=s.find('=',pos+1)) {
            if (!pos) continue;
            auto left=s.find_last_not_of(chars,pos-1)+1;
            auto right=std::min(s.find_first_not_of(chars,pos+1),s.size());
            if (left==pos || right==pos+1 || right-left>128) continue;
            auto key=s.substr(left,pos-left),value=s.substr(pos+1,right-pos-1);
            if (value.ends_with('.')) value.remove_suffix(1);
            if (value.empty() || (key.front()>='0' && key.front()<='9')) continue;
            const auto [it,inserted]=out.emplace(key,value);
            if (!inserted && it->second!=value) it->second={};
        }
        return out;
    };
    struct Claim { int line; View sentence; };
    std::vector<Claim> claims;
    View remaining=delivery.result;
    while (!remaining.empty()) {
        std::size_t n=0,skip=0;
        for (;n<remaining.size();++n) {
            const auto tail=remaining.substr(n);
            for (View end:{"。","；","！","？","\n","; ",". "})
                if (tail.starts_with(end)) {skip=end.size();break;}
            if (skip) break;
        }
        const auto sentence=remaining.substr(0,n);
        remaining.remove_prefix(n+skip);
        if (sentence.size()>640 || sentence.find('=')==sentence.npos) continue;
        int cited=0;
        for (View mark:{"第","line ","Line "}) {
            for (auto i=sentence.find(mark);i!=sentence.npos;i=sentence.find(mark,i+mark.size())) {
                if (mark!="第" && i && ((sentence[i-1]>='a' && sentence[i-1]<='z') ||
                    (sentence[i-1]>='A' && sentence[i-1]<='Z'))) continue;
                auto rest=sentence.substr(i+mark.size());
                while (rest.starts_with(' ')) rest.remove_prefix(1);
                int line=0;
                auto parsed=std::from_chars(rest.data(),rest.data()+rest.size(),line);
                if (parsed.ec!=std::errc{} || line<=0) continue;
                rest.remove_prefix(parsed.ptr-rest.data());
                while (rest.starts_with(' ')) rest.remove_prefix(1);
                if ((mark=="第" && !rest.starts_with("行")) || rest.starts_with('-')) continue;
                cited=cited?-1:line;
            }
        }
        if (cited>0 && fields(sentence).size()>=2) claims.push_back({cited,sentence});
        if (claims.size()>16) return;
    }
    if (claims.empty()) return;
    // A nearby line is positive evidence only for that exact path and
    // version. Never infer a mismatch from missing search results.
    std::string path,hash;
    for (const auto& entry:checked) for (const auto& [file,proof]:entry.first.as_object()) {
        if (!bool_field(proof,"textSnapshot") || !bool_field(proof,"checkInput") ||
            string_field(proof,"scope")!="project") continue;
        const auto root=delivery_path_key(string_field(proof,"root"))+"/";
        const auto key=delivery_path_key(file);
        if (!key.starts_with(root) || !key.ends_with(".log")) continue;
        const auto rel=key.substr(root.size()),sha=string_field(proof,"sha256");
        if (sha.size()!=64 || (!path.empty() && (path!=rel || hash!=sha))) return;
        path=rel;hash=sha;
    }
    if (path.empty()) return;
    for (auto it=run.receipts.rbegin();it!=run.receipts.rend() && it->attempt>run.previous_delivery_attempt;++it) {
        const auto& e=it->execution;
        if (it->state!="finished" || e.error || it->call.name!="grep_files" ||
            string_field(e.metadata,"sha256")!=hash || string_field(e.metadata,"scope")!="project" ||
            delivery_path_key(string_field(e.metadata,"path"))!=path) continue;
        Json search;
        try { search=Json::parse(e.result); } catch (const std::exception&) { return; }
        const auto* hits=search.find("matches");
        if (!hits || !hits->is_array() || string_field(search,"sha256")!=hash) return;
        for (const auto& claim:claims) {
            const auto facts=fields(claim.sentence);
            const auto agrees=[&](const Json& row) {
                const auto* text=row.find("text");
                if (!text || !text->is_string()) return false;
                auto actual=fields(text->as_string());
                int count=0;
                for (const auto& [key,value]:facts) {
                    const auto found=actual.find(key);
                    if (found==actual.end() || value.empty()) continue;
                    if (found->second!=value) return false;
                    ++count;
                }
                return count>=2;
            };
            int match=0;
            for (const auto& hit:hits->as_array()) {
                if (!agrees(hit)) continue;
                const int line=static_cast<int>(number_field(hit,"line"));
                if (match || line<=0 || claim.line==line) {match=0;break;}
                const auto* around=hit.find("nearby");
                if (!around || !around->is_array() || !std::any_of(around->as_array().begin(),around->as_array().end(),
                    [&](const auto& row) {
                        const auto* text=row.find("text");
                        return number_field(row,"line")==claim.line && text && text->is_string() &&
                            text->as_string().size()<=240 && !agrees(row);
                    })) {match=0;break;}
                match=line;
            }
            if (!match) continue;
            delivery={"log_citation_review: 答复中的字段与日志搜索命中行一致，但所引的邻行不符。"
                "请按同版本搜索回执核对引文。只修正答复，用新的调用编号提交 task_finish，已有测试和文件核验仍然有效。"+
                Json(Json::Object{{"citedLine",claim.line},{"matchedLine",match},{"searchCallId",it->call.id}}).dump(),
                true,Json::Object{{"no_side_effects",true},{"reviewLogCitation",true}}};
            return;
        }
        return; // Only the latest search in the verified snapshot is used.
    }
}
