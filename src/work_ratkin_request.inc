// Delivery-local, host-owned routing. Do not match user quotations, tool replies,
// memory, generated summaries or an earlier completed delivery. Continue controls
// and unrelated amendments keep the current request. A correction supersedes it.
struct WorkRatkinRequest {
    using Mode=ratkin_intent::Mode;
    Mode mode=Mode::ordinary;
    std::size_t seen_inputs=0, request=0, inspected=0;
    bool started=false, reminded=false;
    std::string blocked;
    std::vector<ModelTool> filtered;

    void update(const Run& run) {
        seen_inputs=std::max(seen_inputs,run.delivery_first_input);
        while (seen_inputs<run.inputs.size()) {
            const auto& input=run.inputs[seen_inputs++];
            if (input.context.is_null() && run.context_requests.contains(input.request)) continue;
            const auto choice=ratkin_intent::classify(input.text);
            if (choice==Mode::ordinary) continue;
            request=seen_inputs;
            mode=choice;
            started=reminded=false;
            blocked.clear();
        }
        // Account only for actual work started for this instruction. A new
        // call id replaying an older tool result does not reassign a member.
        while (inspected<run.receipts.size()) {
            const auto& r=run.receipts[inspected++];
            if (mode!=Mode::delegate || r.attempt<=run.previous_delivery_attempt ||
                (r.call.name!="Ratkin" && r.call.name!="swarm")) continue;
            const auto& meta=r.execution.metadata;
            if (number_field(meta,"ratkinRequest")!=request) continue;
            if (r.state=="finished" && !r.execution.error && number_field(meta,"activatedMembers")>0)
                started=true;
            else if (r.execution.error && bool_field(meta,"admissionRejected"))
                blocked=short_text(r.execution.result,420);
        }
    }
    bool missing() const { return mode==Mode::delegate && !started; }
    bool local() const { return mode==Mode::local || mode==Mode::open; }
    std::string hint() const {
        if (local()) return "本轮不新派工。主会话处理，如有原有交接可只读核对。";
        if (mode!=Mode::delegate) return {};
        if (started) return "鼠族已接到本次分工，勿重复指派。等待最新交接，核对来源、未完成项与实际产物，由主会话整合验收。";
        if (!blocked.empty()) return "上次派工被拒绝，未启动成员。根据实际原因修正或如实说明限制，不能绕过允许池或声称已派工。";
        return "用户明确要求使用子智能体。按用户指定人数和分工使用 Ratkin，单人也一样。"
               "用 add 从允许池按专长派工，本轮在队的成员可用 post 点名唤醒。已交付或中断的旧成员需先查 history。只读复核用 role=explorer。"
               "查看名单、预览和留言不等于派工。拿到交接后由主会话核验。";
    }
    const std::vector<ModelTool>& project(const std::vector<ModelTool>& offered) {
        if (mode==Mode::ordinary || std::none_of(offered.begin(),offered.end(),
            [](const auto& tool){return tool.name=="subagent";})) return offered;
        filtered.clear();
        for (const auto& t:offered) if (t.name!="subagent") filtered.push_back(t);
        return filtered;
    }
    std::optional<work_arguments::Rejection> validate(const std::vector<ToolCall>& batch) const {
        if (mode==Mode::ordinary) return {};
        for (std::size_t i=0;i<batch.size();++i) {
            const auto& c=batch[i];
            if (c.name=="subagent")
                return work_arguments::Rejection{i,c.name,"route","delegation_route: 本批未执行。"+hint()};
            if (local() && (c.name=="Ratkin" || c.name=="swarm")) {
                std::string action;
                try { action=lowercase_task_text(string_field(Json::parse(c.arguments),"action")); }
                catch (...) {}
                if (action!="guide" && action!="status" && action!="history" && action!="wait")
                    return work_arguments::Rejection{i,c.name,"action","delegation_disabled: 本批未执行。"+hint()};
            }
        }
        return {};
    }
    std::string reason() const {
        return blocked.empty()?"本次未收到鼠族实际派工的回执，不能将任务标记为分工完成。":"鼠族尚未派工。"+blocked;
    }
};
