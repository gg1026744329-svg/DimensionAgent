// Delegation changes session state and hence is never generally read-only.
// Only consider the narrow text-answer exception after the native tools have
// returned project versions and the coordinator received every reader's turn.
struct DelegatedReads {
    bool valid=false;
    std::map<std::string,int> turns;
};
static bool project_reader(const Receipt& r) {
    const auto& files=r.execution.file_proofs;
    if (r.state!="finished" || r.execution.error || !r.execution.artifacts.empty() ||
        !files.is_object() || files.as_object().empty()) return false;
    return std::all_of(files.as_object().begin(),files.as_object().end(),[](const auto& file) {
        const auto& p=file.second;
        return bool_field(p,"reviewCandidate") && string_field(p,"scope")=="project" &&
            (bool_field(p,"sourceInput") || bool_field(p,"tableInput")) &&
            !string_field(p,"relative").empty() && string_field(p,"sha256").size()==64;
    });
}
static DelegatedReads delegated_reads(const Run& run) {
    DelegatedReads reads;
    for (const auto& r:run.receipts) {
        if (r.attempt<=run.previous_delivery_attempt || r.read_only || r.call.name=="task_finish") continue;
        const auto& e=r.execution;
        if (e.error && e.metadata.find("nextSkillRead")) continue;
        if (r.attempt!=run.attempt || r.state!="finished" || e.error || !e.artifacts.empty()) return {};
        if (r.call.name=="subagent") {
            if (!bool_field(e.metadata,"readOnlyDelegation") || !project_reader(r)) return {};
            reads.valid=true;
            continue;
        }
        if (r.call.name!="Ratkin" && r.call.name!="swarm") return {};
        const auto action=string_field(e.metadata,"action");
        if (action=="add") {
            const auto* workers=e.metadata.find("readOnlyWorkers");
            if (!workers || !workers->is_array() || workers->as_array().empty() || !project_reader(r) ||
                workers->as_array().size()!=number_field(e.metadata,"activatedMembers")) return {};
            for (const auto& id:workers->as_array())
                if (!id.is_string() || !reads.turns.try_emplace(id.as_string(),0).second) return {};
            reads.valid=true;
        } else if (action=="post" && number_field(e.metadata,"activatedMembers") && !reads.turns.empty()) {
            // Only a new roster snapshot may clear the barrier. The host
            // checks each resulting turn against live state again at finish.
            for (auto& [id,n]:reads.turns) n=0;
        } else if (action=="wait" || action=="status") {
            const auto* reviewed=e.metadata.find("reviewedReaders");
            const auto* seen=e.metadata.find("memberTurns");
            if (!seen || !seen->is_object()) continue;
            for (const auto& [id,turn]:seen->as_object()) {
                if (!reads.turns.contains(id) || !turn.is_number()) return {};
                const auto n=number_field(*seen,id);
                if (!n || n>2147483647) return {};
                // In particular, a newly queued turn cannot be covered by
                // a status snapshot of the previously completed one.
                reads.turns[id]=reviewed && number_field(*reviewed,id)==n ? static_cast<int>(n) : 0;
            }
        } else if (action!="guide") return {};
    }
    for (const auto& [id,n]:reads.turns) if (!n) return {};
    return reads;
}
// Missing a wait is recoverable. Ask for the still unseen handoff once
// before pausing, without ever redispatching the original work.
static bool missing_reader_turn(const Run& run) {
    for (auto i=run.receipts.rbegin();i!=run.receipts.rend() && i->attempt==run.attempt;++i) {
        if (i->call.name!="Ratkin" && i->call.name!="swarm") continue;
        const auto& meta=i->execution.metadata;
        if (i->state!="finished" || i->execution.error) continue;
        if (meta.find("memberTurns")) return false;
        if (string_field(meta,"action")=="add") return meta.find("readOnlyWorkers")!=nullptr;
    }
    return false;
}
