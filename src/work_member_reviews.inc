    // Only the live attempt has a roster. For interrupted attempts, reconstruct
    // references to the same rows exposed by Ratkin history, never the member's
    // prose, tool output or filenames. This index lives for one execution phase.
    struct PriorMemberReviews {
        using Key = std::pair<std::string,std::uint64_t>;
        struct Row { std::uint64_t seq; bool settled; };
        std::map<Key,Row> pending;
        std::size_t receipts_read = 0;

        auto lookup(const Json& row) const {
            const auto found = pending.find({string_field(row,"agent_id"),number_field(row,"turn")});
            if (found != pending.end() && found->second.seq == number_field(row,"seq")) return found;
            return pending.end();
        }

        void annotate(ToolExecution& result) const {
            if (pending.empty()) return;
            // A missing live target was rejected before waiting. Do not
            // suggest querying an uncertain action or retrying a stale ID.
            const auto action = string_field(result.metadata,"action");
            if (action=="wait" || action=="status") {
                if (!result.error || bool_field(result.metadata,"no_side_effects"))
                    result.metadata["recovery"]=hint();
                return;
            }
            if (result.error) return;
            for (const auto& row : array_field(result.metadata,"memberHistory")) {
                if (lookup(row) == pending.end()) continue;
                result.metadata["recovery"]="已取回旧轮次记录。旧成员已离线，无需再查在线名单、等待或重新派工。"
                    "待验收由你负责。按原始资料核实结论，先确认已有操作的实际结果，再补做缺失工作。";
                break;
            }
        }

        // Advance at the start of a model turn. A history result in the same
        // assistant batch as task_finish has not reached the model yet.
        void acknowledge(const Run& run) {
            while (!pending.empty() && receipts_read < run.receipts.size()) {
                const auto& r = run.receipts[receipts_read++];
                if (r.attempt <= run.previous_delivery_attempt || r.state != "finished" || r.execution.error ||
                    (r.call.name != "Ratkin" && r.call.name != "swarm")) continue;
                const auto& meta = r.execution.metadata;
                // A page cut short by through_seq may describe an earlier step
                // of the very same turn. Only an exact event covers that row.
                if (meta.find("memberHistory")) {
                    for (const auto& row : array_field(meta,"memberHistory"))
                        if (const auto found = lookup(row); found != pending.end()) pending.erase(found);
                    continue;
                }
                // Live snapshots and older clients store the last settled turn.
                if (const auto* turns = meta.find("memberTurns"); turns && turns->is_object()) {
                    for (const auto& entry : turns->as_object()) {
                        const auto& id = entry.first;
                        const auto found = pending.find({id,number_field(*turns,id)});
                        if (found != pending.end() && found->second.settled) pending.erase(found);
                    }
                }
            }
        }

        std::string hint() const {
            if (pending.empty()) return {};
            return "续做时有 " + std::to_string(pending.size()) + " 条鼠族记录还没查阅。先调用 Ratkin(action='history', handoff_seq=" +
                std::to_string(pending.begin()->second.seq) +
                ")。旧成员已离线，无需等待或重新派工。核对结论和当前文件，未完成的调用先检查实际结果，只补做缺失工作。";
        }

        ToolExecution reject() const {
            const auto& [key,row] = *pending.begin();
            Json::Array refs{Json::Object{{"agent_id",key.first},{"turn",double(key.second)},
                {"handoff_seq",double(row.seq)},{"reason",row.settled ? "unread_handoff" : "unfinished_turn"}}};
            return {"pending_member_review: " + hint(),true,Json::Object{{"no_side_effects",true},
                {"pendingMembers",std::move(refs)},{"reviewHistory",true}}};
        }
    };

    PriorMemberReviews restore_member_reviews(const Run& run) const {
        std::set<std::pair<std::uint64_t,std::string>> assignments;
        std::uint64_t end = 0;
        std::string id;
        std::stop_token stop;
        {
            std::unique_lock guard(mutex_);
            for (const auto& r : run.receipts) {
                if (r.attempt <= run.previous_delivery_attempt || r.attempt >= run.attempt ||
                    (r.call.name != "Ratkin" && r.call.name != "swarm")) continue;
                const auto action = lowercase_task_text(string_field(r.execution.metadata,"action"));
                constexpr std::string_view space = " \t\r\n";
                const auto start = action.find_first_not_of(space);
                if (start != action.npos && action.substr(start,action.find_last_not_of(space)-start+1) != "add") continue;
                // A crash can precede the add receipt even though the worker
                // has already started. Keep those dispatches in scope as well.
                if (r.state != "finished" || !bool_field(r.execution.metadata,"no_side_effects"))
                    assignments.emplace(r.attempt,r.call.id);
            }
            if (assignments.empty()) return {};
            end = run.sequence;
            id = run.id;
            stop = run.lifecycle.get_token();
        }
        PriorMemberReviews reviews;
        std::uint64_t cursor = 0;
        while (cursor < end && !stop.stop_requested()) {
            const auto page = events(id,cursor,128,std::chrono::milliseconds{0},stop);
            const auto before = cursor;
            for (const auto& event : page.at("events").as_array()) {
                cursor = number_field(event,"seq");
                if (cursor > end) break;
                if (string_field(event,"type") != "subagent" || string_field(event,"runId") != id) continue;
                const auto* data = event.find("data");
                if (!data || string_field(*data,"source") != "builtin" || string_field(*data,"kind") != "swarm" ||
                    string_field(*data,"runId") != id ||
                    !assignments.contains({number_field(event,"attempt"),string_field(*data,"parentCallId")})) continue;
                const auto member = string_field(*data,"agentId");
                if (member.empty() || member.size()>160 || member != string_field(*data,"subagentId")) continue;
                const auto phase = string_field(*data,"phase");
                if (phase == "closed" && string_field(*data,"status") == "killed") {
                    std::erase_if(reviews.pending,[&](const auto& entry){ return entry.first.first == member; });
                    continue;
                }
                const auto* h = data->find("handoff");
                const bool settled = h && h->is_object();
                if (!settled && phase != "started" && phase != "input" && phase != "step" && phase != "model_reassigned") continue;
                const auto turn = settled ? number_field(*h,"turn") : number_field(*data,"turnCount");
                if (!turn || turn > 2147483647) continue;
                reviews.pending[{member,turn}] = {cursor,settled};
            }
            if (cursor <= before) throw std::runtime_error("无法完整读取此前的鼠族交接记录。");
        }
        return reviews;
    }
