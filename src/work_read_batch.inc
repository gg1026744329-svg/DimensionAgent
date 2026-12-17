// Part of RunService::Impl. Batch only consecutive native file lookups that
// the host classified as read-only. Navigation, model delegation, observations,
// approvals and writes retain their individual commit boundaries.
static bool batchable_file_read(std::string_view name) {
    return name=="read_file" || name=="list_files" || name=="grep_files" || name=="verify_file";
}
static Json read_event_data(bool starting,Json call,Json execution={}) {
    if (starting) return Json::Object{{"call",std::move(call)},{"reused",false},{"willExecute",true}};
    return Json::Object{{"call",std::move(call)},{"execution",std::move(execution)}};
}
void commit_file_reads(Run& run,bool starting,std::size_t first,std::size_t count) {
    // This function runs under mutex_, before dispatch or after the workers
    // have joined. The caller closes a group at every journal segment boundary.
    const auto type=starting?"tool_started":"tool_result";
    if (!count || count>16 || count>events_per_segment-run.sequence%events_per_segment ||
        first>run.receipts.size() || count>run.receipts.size()-first)
        throw std::logic_error("Invalid read event batch");
    const auto data=[&](const Receipt& r) {
        return read_event_data(starting,call_json(r.call),starting?Json():execution_json(r.execution));
    };
    if (count==1) { emit(run,type,data(run.receipts[first])); return; }
    Json::Array events;
    events.reserve(count);
    const auto time=stamp();
    std::string lines;
    for (std::size_t i=0;i<count;++i) {
        const auto& r=run.receipts[first+i];
        if (!r.read_only || !batchable_file_read(r.call.name) || r.attempt!=run.attempt ||
            r.state!=(starting?"started":"finished")) throw std::logic_error("Unbatchable read receipt");
        events.emplace_back(Json::Object{{"seq",static_cast<double>(run.sequence+i+1)},{"runId",run.id},
            {"attempt",static_cast<int>(run.attempt)},{"type",type},{"status",run.status},
            {"time",time},{"data",data(r)}});
        lines+=events.back().dump()+'\n';
    }
    run.sequence+=count;
    run.updated=time;
    run.last_event=events.back();
    save(run,true,Json::Object{{"firstReceipt",static_cast<double>(first)},{"count",static_cast<int>(count)}});
    durable_write(segment_path(run,run.sequence),lines,true);
    for (const auto& event:events) notify_event(run,event);
    changed_.notify_all();
}

// Rebuild a missing journal tail from the exact committed receipt range.
// Never re-run a tool. An unrelated gap, stale range or inconsistent final
// event is a hard storage error, as it is for an individual commit.
static std::string missing_event_lines(const Run& run,const Json& snapshot,std::uint64_t last) {
    const auto& event=run.last_event;
    if (number_field(event,"seq")!=run.sequence) throw std::runtime_error("Missing final event commit record");
    if (last+1==run.sequence) return event.dump()+'\n';
    const auto* range=snapshot.find("fileReadBatch");
    const auto* items=snapshot.find("tools");
    const auto n=range?number_field(*range,"count"):0;
    const auto first=range?number_field(*range,"firstReceipt",UINT64_MAX):UINT64_MAX;
    const auto type=string_field(event,"type");
    const bool starting=type=="tool_started";
    if (n<2 || n>16 || n>run.sequence || last<run.sequence-n || n>1+(run.sequence-1)%events_per_segment ||
        !items || !items->is_array() || first>items->as_array().size() || n>items->as_array().size()-first ||
        (!starting && type!="tool_result") || string_field(event,"runId")!=run.id ||
        number_field(event,"attempt")!=run.attempt || string_field(event,"time")!=run.updated ||
        string_field(event,"status")!="running" || run.status!="running" || run.deleted)
        throw std::runtime_error("Missing committed run event history; refusing to discard records");
    std::string lines;
    for (std::uint64_t i=0;i<n;++i) {
        const auto& r=items->as_array()[static_cast<std::size_t>(first+i)];
        if (!bool_field(r,"readOnly") || number_field(r,"attempt")!=run.attempt ||
            string_field(r,"state")!=(starting?"started":"finished") ||
            !batchable_file_read(string_field(r.at("call"),"name")))
            throw std::runtime_error("Invalid read batch receipt");
        const auto seq=run.sequence-n+i+1;
        if (seq<=last) continue;
        auto restored=event;
        restored["seq"]=static_cast<double>(seq);
        restored["data"]=read_event_data(starting,r.at("call"),starting?Json():r.at("execution"));
        const auto encoded=restored.dump();
        if (seq==run.sequence && encoded!=event.dump()) throw std::runtime_error("Read batch commit mismatch");
        lines+=encoded+'\n';
    }
    return lines;
}
