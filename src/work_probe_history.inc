        // Receipt links are local to this run/attempt. Only event numbers leave
        // this object. A reference to a script is not a certificate for the code.
        struct ProbeRequest {
            std::string language, directory, ref, source_hash;
            std::string change;
            bool edit=false;
        };
        // Compare the validated replacement strings, not the pass/fail text.
        // Report only an edit direction. Never infer test coverage or intent.
        static std::string probe_change(const Json& change) {
            const auto old=str(change,"oldText"), next=str(change,"newText");
            auto inserted=[](const std::string& longer,const std::string& shorter) {
                if (longer.size()<=shorter.size()) return false;
                size_t pos=0;
                while (pos<shorter.size() && longer[pos]==shorter[pos]) ++pos;
                while (pos && pos<shorter.size() && (static_cast<unsigned char>(shorter[pos])&0xc0)==0x80) --pos;
                return longer.compare(pos+longer.size()-shorter.size(),std::string::npos,shorter,pos)==0;
            };
            if (inserted(old,next)) return "removedText";
            if (inserted(next,old)) return "addedText";
            return "replacedText";
        }
        static bool probe_token(const std::string& s) {
            return s.size()==16 && s.find_first_not_of("0123456789abcdef")==s.npos;
        }
        static ProbeRequest probe_request(const Json& args) {
            const auto& p=args.at("probe");
            if (!p.is_object()) return {};
            ProbeRequest q{str(p,"language"),str(args,"directory"),str(p,"ref")};
            if ((args.find("directory") && q.directory.empty()) ||
                (p.find("language") && q.language!="node" && q.language!="python")) return {};
            for (const auto& [k,v]:p.as_object())
                if (k!="source" && k!="language" && k!="ref" && k!="oldText" && k!="newText" && k!="changes") return {};
            if (!p.find("ref")) {
                const auto source=str(p,"source");
                if (q.language.empty() || source.empty() || source.size()>32768 || source.find('\0')!=source.npos ||
                    p.find("oldText") || p.find("newText") || p.find("changes")) return {};
                q.source_hash=digest(source);
            } else {
                if (!probe_token(q.ref) || p.find("source")) return {};
                auto replacement=[](const Json& change) {
                    const auto* value=change.find("newText");
                    const auto old=str(change,"oldText");
                    return value && value->is_string() && !old.empty() && old!=value->as_string();
                };
                if (const auto* changes=p.find("changes")) {
                    if (p.find("oldText") || p.find("newText") || !changes->is_array() ||
                        changes->as_array().empty() || changes->as_array().size()>8) return {};
                    for (const auto& change:changes->as_array())
                        if (!change.is_object() || change.as_object().size()!=2 || !replacement(change)) return {};
                    q.change=changes->as_array().size()==1 ? probe_change(changes->as_array().front()) : "multipleEdits";
                    q.edit=true;
                } else if (p.find("oldText") || p.find("newText")) {
                    if (!replacement(p)) return {};
                    q.change=probe_change(p);
                    q.edit=true;
                }
            }
            return q;
        }
        struct ProbeRun { std::uint64_t seq; std::string source_hash; bool failed; };
        std::map<std::pair<std::string,std::string>,ProbeRun> probe_versions;
        std::map<std::string,ProbeRun> last_script;
        bool has_probe_links=false;
        bool link_probe(const ProbeRequest& q,const ConsultationEntry& row,const Json& d,
                        std::uint64_t start_seq,const Json& payload,O& item) {
            if (q.ref.empty() && q.source_hash.empty()) return false;
            const auto language=str(payload,"language"), directory=str(payload,"directory");
            const auto ref=str(payload,"probeRef");
            const bool ok=flag(payload,"passed");
            if (!payload.at("passed").is_bool() || str(payload,"status")!=(ok?"passed":"failed") ||
                (language!="node" && language!="python") || directory.empty() ||
                (!q.language.empty() && q.language!=language) || (!q.directory.empty() && q.directory!=directory) ||
                (payload.find("probeRef") && !probe_token(ref)) ||
                (q.edit ? str(payload,"revisedFrom")!=q.ref || ref.empty() || ref==q.ref : payload.find("revisedFrom")!=nullptr)) return false;
            const auto scope=digest(Json(A{double(row.attempt),row.tool,row.session,str(d,"subagentId"),
                str(d,"parentToolCallId"),directory,language}).dump());
            const auto version=std::make_pair(scope,ref);
            // New immutable versions cannot reuse an issued ID. Do not join
            // overlapping requests, even if a later one finished first.
            if (!ref.empty() && (q.ref.empty() || q.edit) && probe_versions.contains(version)) return false;
            ProbeRun run{row.seq,q.source_hash,!ok};
            auto mark=[&](const char* key,std::uint64_t seq) {
                item[key]=double(seq);
                has_probe_links=true;
            };
            if (!q.ref.empty()) {
                if (!q.edit && ref!=q.ref) return false;
                const auto previous=probe_versions.find({scope,q.ref});
                if (previous==probe_versions.end() || previous->second.seq>=start_seq) return false;
                mark(q.edit?"revisedFromSeq":"reranSeq",previous->second.seq);
                if (!q.edit) run.source_hash=previous->second.source_hash;
                else {
                    item["scriptEdit"]=q.change;
                    item["editArgsSeq"]=double(start_seq);
                }
            } else if (const auto prev=last_script.find(scope);
                       prev!=last_script.end() && prev->second.seq<start_seq && !prev->second.source_hash.empty()) {
                if (q.source_hash==prev->second.source_hash) mark("sameScriptAsSeq",prev->second.seq);
                else if (prev->second.failed) mark("scriptDiffersFromSeq",prev->second.seq);
            }
            last_script[scope]=run;
            if (!ref.empty()) probe_versions[version]=std::move(run);
            return true;
        }
