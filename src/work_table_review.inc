// Only use files which the executor has actually read. Never open a path
// supplied by the generated report, or treat a citation as authorization.
// Versions and byte ranges come only from the local reader. Keep partial
// observations separate from whole-file receipts and from export evidence.
struct SourceCoverage {
    std::string hash;
    std::size_t revision=0;
    std::uint64_t prefix=0;
    bool broad=false, automatic=false;
    std::map<std::uint64_t,std::uint64_t> ranges;
    void observe(const Json& proof,std::size_t index) {
        const auto sha=string_field(proof,"sha256");
        if (!hash.empty() && sha!=hash) {
            ranges.clear();
            prefix=0;
            revision=index;
        }
        hash=sha;
        broad|=!bool_field(proof,"targeted");
        automatic|=bool_field(proof,"autoPaged");
        const auto total=number_field(proof,"bytes");
        const auto begin=number_field(proof,"startByte");
        const auto end=number_field(proof,"endByteExclusive",total);
        if (begin>=end || end>total || prefix>=end) return;
        auto& highest=ranges[begin];
        highest=std::max(highest,end);
        const bool incomplete=prefix<total;
        while (!ranges.empty() && ranges.begin()->first<=prefix) {
            prefix=std::max(prefix,ranges.begin()->second);
            ranges.erase(ranges.begin());
        }
        if (revision && incomplete && prefix==total) revision=index;
    }
};
using SourceHistory = std::map<std::string,SourceCoverage>;
using TableReads = std::map<std::string, const ToolExecution*>;
static TableReads source_reads(const Run& run,SourceHistory* history=nullptr,bool tables_only=false,
                               bool calculating=false,bool answering=false) {
    TableReads inputs;
    std::set<std::string> produced;
    const auto team_tool=[](const Receipt& r) {
        return r.call.name=="Ratkin" || r.call.name=="swarm" ||
            (r.call.name=="subagent" && bool_field(r.execution.metadata,"readOnlyDelegation") && project_reader(r));
    };
    const bool delegated=std::any_of(run.receipts.begin(),run.receipts.end(),[&](const auto& r){
        return r.attempt>run.previous_delivery_attempt && team_tool(r) &&
            (r.execution.file_proofs.is_object() || (r.state=="finished" && !r.execution.error &&
                (string_field(r.execution.metadata,"action")=="add" || r.execution.metadata.find("memberTurns"))));
    });
    for (std::size_t i=0;i<run.receipts.size();++i) {
        const auto& r=run.receipts[i];
        if (r.attempt<=run.previous_delivery_attempt || !r.execution.file_proofs.is_object())continue;
        // The worker may already have read the input when the client is
        // interrupted during dispatch. Keep the host's observation in that case.
        const bool member=team_tool(r);
        if (!member && (r.state!="finished" || r.execution.error))continue;
        const bool read=r.call.name=="read_file" || member;
        if (!read && (r.read_only || r.call.name=="task_finish" ||
                      bool_field(r.execution.metadata,"reusedWriteReceipt"))) continue;
        for (const auto& [path,proof]:r.execution.file_proofs.as_object()) {
            if (!answering && bool_field(proof,"answerOnly")) continue;
            // A numeric report can be prepared without a delegated reviewer.
            // Check the inputs of that delivery before checking its formulas.
            if (bool_field(proof,"reviewCandidate") && !delegated && !calculating)continue;
            if (!read) {
                if (r.call.name!="write_file" && r.call.name!="edit_file" && r.call.name!="apply_patch")continue;
                // Do not start treating our own report as its source when
                // read back, including after a process restart.
                inputs.erase(path);
                if (history) history->erase(path);
                produced.insert(path);
                continue;
            }
            if (produced.contains(path) || (!bool_field(proof,"tableInput") &&
                (tables_only || !bool_field(proof,"sourceInput")))) continue;
            // Use a member observation only for inputs the lead hasn't
            // reviewed. An old handoff is never a substitute for a new read.
            if (member && (!bool_field(proof,"reviewCandidate") || inputs.contains(path)))continue;
            if (history) (*history)[path].observe(proof,i+1);
            const auto prev=inputs.find(path);
            if (prev!=inputs.end() && prev->second->metadata.find("rowIndexIfHeader") &&
                string_field(prev->second->metadata,"sha256")==string_field(proof,"sha256")) continue;
            inputs[path]=&r.execution;
        }
    }
    return inputs;
}

// Only fresh, content-bearing checks of the selected bytes count. An
// existence-only probe or a check of an older revision cannot clear review.
static Json::Array unreviewed_outputs(const Run& run,std::size_t revision,
        const Json::Object& outputs,const std::set<std::string>& selected) {
    auto pending=selected;
    for (auto i=revision;i<run.receipts.size() && !pending.empty();++i) {
        const auto& r=run.receipts[i];
        const auto& e=r.execution;
        if (r.state!="finished" || e.error || !e.file_proofs.is_object() || bool_field(e.metadata,"reusedWriteReceipt")) continue;
        const auto& name=r.call.name;
        if (name=="read_file" ? !bool_field(e.metadata,"wholeFile") :
            name=="verify_file" ? !e.verification.starts_with("Exact UTF-8 content verified:") :
            name!="write_file" && name!="edit_file" && name!="apply_patch" && name!="browser_preview") continue;
        for (const auto& [path,proof]:e.file_proofs.as_object()) {
            const auto selected_proof=outputs.find(path);
            if (selected_proof==outputs.end() || !pending.contains(path)) continue;
            const auto sha=string_field(proof,"sha256");
            if (sha.size()==64 && sha==string_field(selected_proof->second,"sha256") &&
                string_field(proof,"scope")==string_field(selected_proof->second,"scope") &&
                string_field(proof,"root")==string_field(selected_proof->second,"root")) pending.erase(path);
        }
    }
    if (pending.empty()) return {};
    Json::Array files;
    for (const auto& file:pending) {
        auto target=outputs.find(file);
        if (target==outputs.end()) continue;
        auto root=string_field(target->second,"root");
        if (!root.empty() && !root.ends_with('/') && !root.ends_with('\\')) root+='\\';
        if (root.empty() || !file.starts_with(root)) continue;
        files.emplace_back(Json::Object{{"scope",string_field(target->second,"scope")},{"path",file.substr(root.size())}});
        if (files.size()==8) break;
    }
    return files;
}

// A plausible amount may be wrong in both the summary and the file. Check
// explicit arithmetic locally, never invent a business rule or edit the answer.
// A quotation can intentionally contain an error, so allow confirmation after
// a content review. Bound the number of distinct warnings across restarts.
static void review_arithmetic(const Run& run,ToolExecution& delivery) {
    const auto& outputs=delivery.file_proofs.as_object();
    const std::set<std::string> selected(delivery.artifacts.begin(),delivery.artifacts.end());
    if(selected.empty() || outputs.empty())return;
    std::size_t previous=0;
    std::set<std::string> warnings;
    for(std::size_t i=run.receipts.size();i>0;--i){
        const auto& r=run.receipts[i-1];
        if(r.attempt<=run.previous_delivery_attempt)break;
        if(r.state!="finished" || r.call.name!="task_finish" || !r.execution.error)continue;
        const auto equation=string_field(r.execution.metadata,"arithmeticEquation");
        if(equation.empty())continue;
        if(!previous)previous=i;
        warnings.insert(equation);
        if(warnings.size()>=2)break;
    }
    if(previous){
        auto pending=unreviewed_outputs(run,previous,outputs,selected);
        if(!pending.empty()){
            delivery={"arithmetic_review: 发现算式不符后，仍有成果没有核对内容。请重新读回相关文件并修正错误，不能只改总结。",
                true,Json::Object{{"no_side_effects",true},{"reviewOutputs",std::move(pending)}}};
            return;
        }
    }
    if(warnings.size()>=2)return;
    const auto issue=arithmetic_review::check(delivery.result);
    if(!issue||warnings.contains(issue->equation))return;
    delivery={"arithmetic_review: 总结中的「"+issue->equation+"」按加减法计算，左侧为 "+issue->computed+
        "。按原始数据独立复算，并核对文件和总结中的相关数值。若是引用原文的错例，读回确认后可以保留。",
        true,Json::Object{{"no_side_effects",true},{"arithmeticEquation",issue->equation},{"computed",issue->computed}}};
}

// An input was revised after earlier work. A new existence-only check on
// an unchanged report does not show the model read or reconsidered it.
static std::optional<ToolExecution> check_source_revisions(const Run& run,const TableReads& inputs,
        const SourceHistory& history,const Json::Object& outputs,const std::set<std::string>& selected) {
    std::size_t revision=0;
    std::string changed;
    for (const auto& [path,source]:history) {
        if (selected.contains(path)) continue;
        const auto& read=*inputs.at(path);
        const auto& proof=read.file_proofs.at(path);
        const auto relative=string_field(read.metadata,"path",string_field(proof,"relative"));
        const auto name=short_text(relative,256);
        if ((source.automatic || (source.revision && source.broad)) && source.prefix<number_field(proof,"bytes")) {
            Json::Object next{{"scope",string_field(proof,"scope")},{"path",relative},
                              {"offset",double(source.prefix)},{"expectedSha256",source.hash}};
            const std::string prefix=!source.revision ? "incomplete_source_read: 「" :
                bool_field(proof,"tableInput") ? "stale_table_input: 来源表「" : "stale_source_input: 参考材料「";
            return ToolExecution{prefix+name+"」当前版本尚未连续读完。不要混用不同版本，请从缺口继续 read_file，复算后再提交。",
                true,Json::Object{{"no_side_effects",true},{"nextSourceRead",std::move(next)}}};
        }
        if (source.revision>revision) { revision=source.revision; changed=name; }
    }
    if (!revision) return {};
    // A new version read inside the current batch has not yet reached the
    // lead. Even an exact verification in that batch can compare old values.
    const auto pending_turn=std::find_if(run.messages.rbegin(),run.messages.rend(),
        [](const auto& m){return m.role=="assistant";});
    if(pending_turn!=run.messages.rend() && std::any_of(pending_turn->tool_calls.begin(),pending_turn->tool_calls.end(),
        [&](const auto& call){return call.id==run.receipts[revision-1].call.id;}))
        return ToolExecution{"stale_source_review: 「"+changed+"」本批刚读到新版本。请先按新内容复核现有结果，修正后再用新的调用编号交付。",
            true,Json::Object{{"no_side_effects",true},{"reviewOutputs",Json::Array{}},{"newSourceInBatch",true}}};
    if (selected.empty()) return {};
    auto files=unreviewed_outputs(run,revision,outputs,selected);
    if (files.empty()) return {};
    return ToolExecution{"stale_source_review: 「"+changed+"」已更新。仍有成果沿用更新前的凭据。按新材料复算，修正受影响的文件；结果若不变也请完整读回核对。仅确认文件存在无法复核内容。",
        true,Json::Object{{"no_side_effects",true},{"reviewOutputs",std::move(files)}}};
}

// This is a consistency hint, never a semantic verdict. User-defined labels,
// joins across tables and indirect citations can all be legitimate.
struct TableLabelIndex {
    using Locations=std::map<std::string,std::vector<std::string>,std::less<>>;
    std::map<char,Locations> tables;
    std::set<char> ambiguous;
    std::map<std::string,std::vector<std::string>> records;
    std::map<char,std::set<std::string>> used;
    std::set<std::string> report_keys;
    std::map<char,std::set<std::string>> anchored;

    void add(std::string_view rows, char separator) {
        if (rows.empty() || rows.size()>1024) return;
        const char prefix=rows.front();
        auto [it,unique]=tables.try_emplace(prefix);
        if (!unique) { ambiguous.insert(prefix); return; }
        while (!rows.empty()) {
            auto end=rows.find('\n');
            auto line=rows.substr(0,end);
            const auto split=line.find(" | ");
            if (split==line.npos || split<2 || line.front()!=prefix) { ambiguous.insert(prefix); return; }
            const std::string label(line.substr(0,split));
            auto cells=line.substr(split+3);
            for (;;) {
                const auto stop=cells.find(separator);
                const auto value=cells.substr(0,stop);
                records[label].emplace_back(value);
                if (!value.empty() && value.size()<=64) {
                    auto& matches=it->second[std::string(value)];
                    if (matches.empty() || matches.back()!=label) matches.push_back(label);
                }
                if (stop==cells.npos) break;
                cells.remove_prefix(stop+1);
            }
            if (end==rows.npos) break;
            rows.remove_prefix(end+1);
        }
    }
    void inspect(const Json& node,Json::Array& items) {
        if (items.size()>=8) return;
        if (node.is_array()) {
            for (const auto& value:node.as_array()) inspect(value,items);
            return;
        }
        if (!node.is_object()) return;
        const Json* key=nullptr;
        for (const auto* field:{"id","key","编号","标识"}) {
            if (const auto* k=node.find(field); k && k->is_string()) { key=k; break; }
        }
        for (const auto& [name,value]:node.as_object()) {
            if (!key || (name!="sources" && name!="refs" && name!="citations" &&
                         name!="sourceRows" && name!="来源" && name!="引用" && name!="出处")) {
                inspect(value,items);
                continue;
            }
            if (!value.is_array() || key->as_string().empty() || key->as_string().size()>64) continue;
            if (!value.as_array().empty()) report_keys.insert(key->as_string());
            for (const auto& ref:value.as_array()) {
                if (items.size()>=8) return;
                if (!ref.is_string()) continue;
                const auto& label=ref.as_string();
                if (label.size()<2 || label.size()>9 || label.find_first_not_of("0123456789",1)!=label.npos) continue;
                const auto table=tables.find(label.front());
                if (table==tables.end() || ambiguous.contains(label.front())) continue;
                const auto matches=table->second.find(key->as_string());
                if (matches==table->second.end()) continue;
                const auto& rows=matches->second;
                if (std::find(rows.begin(),rows.end(),label)!=rows.end()) {
                    used[label.front()].insert(label);
                    if (records.at(label).front()==key->as_string()) anchored[label.front()].insert(key->as_string());
                    continue;
                }
                Json::Array candidates;
                for (const auto& row:rows) {
                    if (candidates.size()==6) break;
                    candidates.emplace_back(row);
                }
                Json::Object item{{"key",*key},{"cited",label},{"matchingRows",std::move(candidates)}};
                // An id that looks like a row number may identify a different
                // physical row. Only suggest the first exact first-cell match
                // among rows independently linked to this report key.
                for (const auto& row:rows) if (records.at(row).front()==label) {
                    item["firstRowWithThisId"]=row;
                    break;
                }
                items.emplace_back(std::move(item));
            }
        }
    }

    // When two complementary lists account for nearly every distinct
    // first-column id, one missing id is worth checking. Avoid guessing
    // about filtered subsets, secondary joins, aliases or shared prefixes.
    void missing_key(const Json& root,Json::Array& items) const {
        if (!items.empty() || !ambiguous.empty() || report_keys.size()<4 || !root.is_object()) return;
        document_review::Index index;
        if (!index.build(root) || index.ids.size()!=report_keys.size()) return;
        for (const auto& [prefix,labels]:used) {
            std::set<std::string> covered;
            for (const auto& label:labels) {
                const auto& id=records.at(label).front();
                if (!report_keys.contains(id) || !index.ids.contains(id)) continue;
                covered.insert(id);
            }
            if (covered.size()<4 || covered.size()+1<report_keys.size()) continue;
            std::map<std::string,Json::Array> missing;
            for (const auto& [label,row]:records) {
                if (label.front()!=prefix || report_keys.contains(row.front())) continue;
                if (!document_review::identifier(row.front()) || !document_review::label(label)) return;
                auto& possible=missing[row.front()];
                if (missing.size()>1) return;
                if (possible.size()<6) possible.emplace_back(label);
            }
            if (missing.size()!=1) continue;
            items.emplace_back(Json::Object{{"uncitedKey",missing.begin()->first},
                {"matchingRows",std::move(missing.begin()->second)},
                {"check","这组首列编号中只有此项未出现在任一清单。回查各版本与筛选规则，若遗漏，补齐明细并独立重算合计、同步更新报告。"}});
            return;
        }
    }

    // Also inspect the reverse join. Only suggest an uncited row when
    // its first field is new, a second field links it to a report key and
    // a non-key field has the same value in every cited record of its table.
    // This is a review opportunity, not a decision about business rules.
    void coverage(Json::Array& items) const {
        if (tables.size()<2 || report_keys.size()<3 || !ambiguous.empty() || !items.empty()) return;
        std::set<std::string> leading;
        for (const auto& [label,row]:records) leading.insert(row.front());
        for (const auto& [prefix,cited]:used) {
            if (cited.size()<3) continue;
            const auto& sample=records.at(*cited.begin());
            std::set<std::string> seen;
            std::vector<bool> constant(sample.size(),true);
            for (const auto& label:cited) {
                const auto& cells=records.at(label);
                if (cells.size()!=sample.size()) return;
                seen.insert(cells.front());
                for (std::size_t k=1;k<sample.size();++k)
                    if (cells[k].empty() || cells[k]!=sample[k]) constant[k]=false;
            }
            for (const auto& [label,row]:records) {
                if (label.front()!=prefix || row.size()!=sample.size() ||
                    row.front().empty() || row.front().size()>64 || seen.contains(row.front())) continue;
                bool compatible=true;
                std::string link;
                for (std::size_t k=1;k<row.size();++k) {
                    if (constant[k] && row[k]!=sample[k]) compatible=false;
                    if (!constant[k] && report_keys.contains(row[k])) link=row[k];
                }
                if (!compatible || link.empty() ||
                    std::find(constant.begin()+1,constant.end(),true)==constant.end()) continue;
                items.emplace_back(Json::Object{{"key",link},{"uncitedRow",label},{"firstCell",row.front()},
                    {"check","此行可关联该编号，且与已引用记录有相同字段值。请判断是否漏计或有排除依据。"}});
                if (items.size()>=4) return;
            }
        }
        // A row may legitimately use a foreign key. Ask about that only
        // when almost all other keys coincide with a first-column value.
        std::vector<std::string> unmatched;
        for (const auto& key:report_keys) if (!leading.contains(key)) unmatched.push_back(key);
        if (unmatched.size()!=1 || report_keys.size()<5) return;
        const auto& key=unmatched.front();
        const std::vector<std::string>* match=nullptr;
        for (const auto& [label,row]:records) {
            if (std::find(row.begin()+1,row.end(),key)==row.end()) continue;
            if (match) return;
            match=&row;
        }
        if (match && !match->front().empty() && match->front().size()<=64)
            items.emplace_back(Json::Object{{"key",key},{"firstCell",match->front()},
                {"check","此编号只在非首列出现。核对是否按规则使用了关联编号而非该记录自身的编号。"}});
    }
};

static bool table_suffix(std::string_view path,std::string_view suffix) {
    if (path.size()<suffix.size()) return false;
    path.remove_prefix(path.size()-suffix.size());
    for (std::size_t i=0;i<suffix.size();++i) {
        char c=path[i];
        if (c>='A' && c<='Z') c=static_cast<char>(c-'A'+'a');
        if (c!=suffix[i]) return false;
    }
    return true;
}
void note_table_references(const Run& run,const ToolCall& call,ToolExecution& result) const {
    if (result.error || (call.name!="write_file" && call.name!="read_file") ||
        !bool_field(result.metadata,"wholeFile")) return;
    const auto path=string_field(result.metadata,"path");
    if (!table_suffix(path,".json")) return;
    // Never change a successful tool to an error because of optional feedback.
    try {
        const auto inputs=source_reads(run,nullptr,true);
        if (inputs.empty() || inputs.size()>16) return;
        if (call.name=="read_file") {
            // Do not interpret an existing JSON input as an authored report.
            const auto scope=string_field(result.metadata,"scope");
            if (std::none_of(run.receipts.begin(),run.receipts.end(),[&](const auto& r) {
                return r.attempt==run.attempt && r.state=="finished" && !r.execution.error &&
                    (r.call.name=="write_file" || r.call.name=="edit_file") &&
                    string_field(r.execution.metadata,"path")==path &&
                    string_field(r.execution.metadata,"scope")==scope;
            })) return;
        }
        TableLabelIndex labels;
        for (const auto& [file,read]:inputs) {
            const auto index=string_field(read->metadata,"rowIndexIfHeader");
            if (index.empty()) continue;
            labels.add(index,table_suffix(file,".tsv")?'\t':',');
        }
        if (labels.tables.empty()) return;
        auto text=call.name=="write_file"?string_field(Json::parse(call.arguments),"content"):result.result;
        if (text.starts_with("\xef\xbb\xbf")) text.erase(0,3);
        Json::Array items;
        const auto data=Json::parse(text,65536);
        labels.inspect(data,items);
        labels.missing_key(data,items);
        labels.coverage(items);
        if (items.empty()) return;
        result.metadata["rowReferenceReview"]=Json::Object{
            {"advisory",true},{"items",std::move(items)},
            {"note","按用户口径核查引用。cited 是原引用，matchingRows 是候选位置，firstRowWithThisId 是首列等于该引用的首个匹配位置。按行引用时用左侧位置，不能照抄首列。uncitedRow 指可能漏掉的关联行。首列不一定是主键。"}};
        if (model_tool_receipt(result,call.id).dump().size()>options_.max_tool_result_chars)
            result.metadata.as_object().erase("rowReferenceReview");
    } catch (const std::runtime_error&) {
        // Arbitrary JSON-shaped documents need not parse as structured data.
    }
}

// A positional reference can be verified only when the user or a read
// source defines that convention. Keep indirect joins and ambiguous table
// prefixes advisory. Inspect the same bytes as the delivery hash even after
// an edit or restart, without relying on a hint on an older receipt.
static void review_row_positions(const Run& run, const RunCallbacks::VerifiedText& texts, ToolExecution& delivery) {
    if (texts.empty() || delivery.error || string_field(delivery.metadata,"deliveryMode")!="complete") return;
    const auto convention=[](std::string_view s) {
        for (auto token:{"按行引用来源","按行号引用","按原始行号","表头后第","表头后的第","first data row","row numbers after the header"})
            if (s.find(token)!=s.npos) return true;
        return false;
    };
    const auto inputs=source_reads(run);
    if (inputs.empty() || inputs.size()>16) return;
    bool positional=!run.inputs.empty() && convention(task_input(run).text);
    TableLabelIndex index;
    for (const auto& [path,input]:inputs) {
        auto rows=string_field(input->metadata,"rowIndexIfHeader");
        if (!rows.empty()) index.add(rows,table_suffix(path,".tsv")?'\t':',');
        else if ((table_suffix(path,".md") || table_suffix(path,".txt")) &&
                 bool_field(input->metadata,"wholeFile") && convention(input->result)) positional=true;
    }
    if (!positional || index.records.empty()) return;
    std::string_view data,report;
    for (const auto& [file,bytes]:texts) {
        if (table_suffix(file,".json")) data=bytes;
        else if (table_suffix(file,".md") || table_suffix(file,".txt")) report=bytes;
    }
    if (data.starts_with("\xef\xbb\xbf")) data.remove_prefix(3);
    if (data.empty() || data.size()>65536) return;
    Json root;
    try { root=Json::parse(data,65536); } catch(const std::runtime_error&) { return; }
    Json::Array issues;
    index.inspect(root,issues);
    // A report can be repaired in JSON while a Markdown source column
    // still cites the old position. Only inspect a leading, explicit label.
    std::size_t source_col=0;
    int line=0;
    while (!report.empty() && issues.size()<16) {
        ++line;
        auto end=report.find('\n');
        auto row=document_review::trim(report.substr(0,end));
        report=end==report.npos?std::string_view{}:report.substr(end+1);
        if (!row.starts_with('|')) {source_col=0; continue;}
        row.remove_prefix(1);
        const auto split=row.find('|');
        if (split==row.npos) continue;
        const auto id=document_review::trim(row.substr(0,split));
        row.remove_prefix(split+1);
        for (std::size_t col=1;!row.empty();++col) {
            auto stop=row.find('|');
            const auto cell=document_review::trim(row.substr(0,stop));
            if (cell=="来源" || cell=="来源行" || cell=="Sources" || cell=="sources") source_col=col;
            else if (col==source_col && index.report_keys.contains(std::string(id))) {
                const auto label=std::string(cell.substr(0,cell.find_first_not_of("0123456789",1)));
                if (document_review::label(label) && index.records.contains(label) && index.records.at(label).front()!=id &&
                    (cell.size()==label.size() || static_cast<unsigned char>(cell[label.size()])>=128 ||
                     std::string_view(" ,;/").find(cell[label.size()])!=cell.npos))
                    issues.emplace_back(Json::Object{{"key",std::string(id)},{"cited",std::string(label)},{"reportLine",line}});
            }
            if (stop==row.npos) break;
            row.remove_prefix(stop+1);
        }
    }
    Json::Array conflicts;
    for (const auto& item:issues) {
        auto key=string_field(item,"key"),cited=string_field(item,"cited");
        if (!document_review::identifier(key) || !document_review::label(cited) ||
            index.ambiguous.contains(cited.front()) || !index.records.contains(cited)) continue;
        const auto& actual=index.records.at(cited);
        if (actual.empty() || !document_review::identifier(actual.front()) ||
            !index.report_keys.contains(actual.front()) || std::find(actual.begin(),actual.end(),key)!=actual.end()) continue;
        const auto& table=index.tables.at(cited.front());
        if (!table.contains(key) || table.contains(cited)) continue;
        const auto& matches=table.at(key);
        if (matches.size()!=1 || index.records.at(matches.front()).front()!=key) continue;
        if (index.anchored[cited.front()].size()<3) continue;
        Json::Object detail{{"key",key},{"cited",cited},{"rowBelongsTo",actual.front()},{"matchingRow",matches.front()}};
        if (const auto* n=item.find("reportLine")) detail.emplace("reportLine",*n);
        conflicts.emplace_back(std::move(detail));
    }
    if (conflicts.empty()) return;
    delivery={"source_row_conflict: 引用与原表行号冲突。cited 这一行的首列是 rowBelongsTo，key 所在的唯一一行是 matchingRow。"
        "按表头后第 1 条数据算第 1 行。回看原表，修正明细和相关报告中的来源，读回修改后的文件再提交。reportLine 为文字报告行号。\n"+
        Json(std::move(conflicts)).dump(),true,Json::Object{{"no_side_effects",true},{"reviewTableSources",true},{"sourceRowConflict",true}}};
}

// Give an unresolved hint one dedicated review turn. Never reject a second
// submission for a heuristic, even when a custom citation convention happens
// to look like our row labels. A changed/omitted artifact is not the one
// which triggered this observation, and the table may have been reread.
void review_table_delivery(const Run& run,ToolExecution& delivery) const {
    if (delivery.error || !delivery.file_proofs.is_object() || delivery.file_proofs.as_object().empty() ||
        string_field(delivery.metadata,"deliveryMode")=="partial") return;
    for (auto it=run.receipts.rbegin();it!=run.receipts.rend() && it->attempt==run.attempt;++it)
        if (it->call.name=="task_finish" && bool_field(it->execution.metadata,"reviewTableSources")) return;
    for (auto it=run.receipts.rbegin();it!=run.receipts.rend() && it->attempt==run.attempt;++it) {
        const auto& r=*it;
        if (r.state!="finished" || r.execution.error ||
            (r.call.name!="write_file" && r.call.name!="read_file") ||
            !r.execution.metadata.find("rowReferenceReview")) continue;
        const auto sha=string_field(r.execution.metadata,"sha256");
        if (sha.size()!=64) continue;
        const auto& files=delivery.file_proofs.as_object();
        const auto output=std::find_if(files.begin(),files.end(),[&](const auto& entry){
            return string_field(entry.second,"sha256")==sha &&
                string_field(entry.second,"scope")==string_field(r.execution.metadata,"scope") &&
                delivery_path_key(entry.first)==delivery_path_key(string_field(entry.second,"root")+"/"+string_field(r.execution.metadata,"path"));
        });
        if (output==files.end()) continue;
        auto current=r.execution;
        current.metadata.as_object().erase("rowReferenceReview");
        note_table_references(run,r.call,current);
        const auto* review=current.metadata.find("rowReferenceReview");
        if (!review) continue;
        delivery={"table_reference_review: 提交前复核 "+short_text(string_field(current.metadata,"path"),192)+
            " 的来源和完整性。逐项核对 key 在表中的位置，检查漏项或错引，必要时重算合计、修正关联文档并重新核验。"
            "若有 firstRowWithThisId，说明 cited 匹配首列业务值，按位置引用时须核对左侧行标签并改正错引，不能只在总结中解释。"
            "若用户要求业务编号或间接关联，核实无误即可用新调用 ID 原样提交。候选行不代表结论。\n"+
            review->at("items").dump(),true,Json::Object{{"no_side_effects",true},{"reviewTableSources",true}}};
        return;
    }
}

struct DocumentReview {
    std::string data,report,pair;
    RunCallbacks::VerifiedText text;
    Json::Array findings;
};

static DocumentReview select_documents(const ToolExecution& delivery) {
    if (delivery.artifacts.empty() || delivery.artifacts.size()>2 || string_field(delivery.metadata,"deliveryMode")=="partial") return {};
    const auto& proofs=delivery.file_proofs.as_object();
    if (std::none_of(proofs.begin(),proofs.end(),[](const auto& e){return bool_field(e.second,"tableInput");})) return {};
    DocumentReview doc;
    for (const auto& path:delivery.artifacts) {
        if (!proofs.contains(path)) return {};
        const auto& proof=proofs.at(path);
        if (bool_field(proof,"sourceInput") || bool_field(proof,"tableInput") ||
            bool_field(proof,"checkInput") || string_field(proof,"sha256").size()!=64) return {};
        if (table_suffix(path,".json")) doc.data=path;
        else if (table_suffix(path,".md") || table_suffix(path,".txt")) doc.report=path;
    }
    if (delivery.artifacts.size()==1 && !doc.data.empty()) {
        doc.text.emplace(doc.data,"");
        return doc;
    }
    if (doc.data.empty() || doc.report.empty()) return {};
    const auto& a=proofs.at(doc.data);
    const auto& b=proofs.at(doc.report);
    if (string_field(a,"root")!=string_field(b,"root") || string_field(a,"scope")!=string_field(b,"scope")) return {};
    doc.pair=string_field(a,"sha256")+string_field(b,"sha256");
    doc.text.emplace(doc.data,"");
    doc.text.emplace(doc.report,"");
    return doc;
}

// A heuristic gets one review for this pair, at most two for this delivery
// across restarts. A user-defined interpretation can be confirmed unchanged.
static void review_documents(const Run& run,const DocumentReview& doc,ToolExecution& result) {
    int count=0;
    for (auto it=run.receipts.rbegin();it!=run.receipts.rend() && it->attempt>run.previous_delivery_attempt;++it) {
        if (it->call.name!="task_finish" || it->state!="finished" || !it->execution.error) continue;
        const auto prior=string_field(it->execution.metadata,"reviewDocumentPair");
        if (!prior.empty() && (prior==doc.pair || ++count>=2)) return;
    }
    const auto relative=[&](const std::string& path) {
        auto root=string_field(result.file_proofs.at(path),"root");
        return short_text(path.starts_with(root) && path.size()>root.size()?path.substr(root.size()+1):"",180);
    };
    const auto info=Json(Json::Object{{"report",relative(doc.report)},{"data",relative(doc.data)},
        {"items",doc.findings}}).dump();
    result={"document_consistency_review: 文字报告与结构化明细可能矛盾。line 是报告行号，inText 与 inData 是两份文件的归类或数值。"
        "依据用户规则和原始材料判断哪一份有误，同步修正相关数字与说明，读回核验后再交付。若口径确实不同，核对后可用新调用 ID 原样提交。\n"+info,
        true,Json::Object{{"no_side_effects",true},{"reviewDocumentPair",doc.pair}}};
}
