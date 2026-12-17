// DeepSeek Messages on the direct Work transport. Keep typed tool history and
// later system updates in sequence, so adding a receipt preserves the prefix.
std::string deepseek_effort(std::string_view level) {
    if (level=="max") return "max";
    if (level=="low") return "low";
    if (level=="high" || level=="medium" || level=="xhigh" || level.empty()) return "high";
    fail("Unknown DeepSeek reasoning effort");
}

// Do not persist the endpoint or include credentials in a replay identifier.
std::string deepseek_origin(const ModelConfig& config) {
    return source_data_digest(Json(Json::Array{config.protocol,config.provider_id,config.base_url,config.model}).dump());
}

Json::Object deepseek_request(const ModelConfig& config, const std::vector<ModelMessage>& history,
                              const std::vector<ModelTool>& tools, std::stop_token stop, Clock::time_point deadline) {
    using Arr = Json::Array;
    using Obj = Json::Object;
    const bool thinking=config.thinking_enabled.value_or(true);
    const bool replay=thinking && config.preserve_reasoning_content;
    const auto origin=deepseek_origin(config);
    const auto text=[](const std::string& s) {return Json(Obj{{"type","text"},{"text",s}});};
    std::string system;
    Arr messages, updates;
    std::set<std::string> pending;
    auto flush_updates=[&] {
        if (updates.empty()) return;
        // A repair can follow an assistant text reply without tool results.
        // Flash accepts system updates only after a user or tool result.
        // Keep feedback in place, explicitly distinct from user authority.
        if (!messages.empty() && messages.back().at("role").as_string()=="assistant") {
            updates.insert(updates.begin(),text("[Runtime feedback, no change in user authorization]"));
            messages.emplace_back(Obj{{"role","user"},{"content",std::move(updates)}});
        } else messages.emplace_back(Obj{{"role","system"},{"content",std::move(updates)}});
        updates.clear();
    };
    for (const auto& m : history) {
        check_active(stop,deadline);
        if (m.role=="system" || m.role=="developer") {
            if (m.content.empty()) continue;
            if (deepseek_flash_model(config.model) && !messages.empty()) updates.push_back(text(m.content));
            else {
                if (!system.empty()) system+="\n\n";
                system+=m.content;
            }
            continue;
        }
        const bool assistant=m.role=="assistant";
        const std::string role=assistant?"assistant":"user";
        Arr blocks;
        if (assistant) {
            if (!pending.empty()) fail("Missing DeepSeek tool results before another assistant turn");
            flush_updates();
            std::size_t next_call=0;
            const auto tool_block=[&] {
                if (next_call>=m.tool_calls.size()) fail("Mismatched DeepSeek tool history");
                const auto& c=m.tool_calls[next_call++];
                if (!pending.insert(c.id).second) fail("Duplicate DeepSeek tool call ID in history");
                auto input=Json::parse(c.arguments,config.payload_limits.text_request_bytes);
                if (!input.is_object()) fail("Invalid DeepSeek tool arguments in history");
                blocks.emplace_back(Obj{{"type","tool_use"},{"name",c.name},{"id",c.id},{"input",std::move(input)}});
            };
            const auto& state=m.native_replay;
            const auto* layout=state.find("blocks");
            const auto match=[&](const char* key,const std::string& value) {
                const auto* item=state.find(key);
                return item && item->is_string() && item->as_string()==value;
            };
            if (layout && layout->is_array() && match("model",config.model) && match("provider",config.provider_id) &&
                match("origin",origin)) {
                // Lengths keep the persistent record small even for very long
                // reasoning streams. Never send a signature to a different route.
                std::size_t pos=0,thought=0;
                for (const auto& b:layout->as_array()) {
                    const auto& type=b.at("type").as_string();
                    if (type=="tool_use") { tool_block(); continue; }
                    if (type!="thinking" && type!="text") fail("Invalid DeepSeek replay block");
                    const bool is_thought=type=="thinking";
                    const auto& source=is_thought?m.reasoning_content:m.content;
                    auto& offset=is_thought?thought:pos;
                    const double count=b.at("bytes").as_number();
                    if (count<0 || count>source.size()-offset || std::floor(count)!=count)
                        fail("Invalid DeepSeek replay length");
                    const auto length=static_cast<std::size_t>(count);
                    if (is_thought && replay) {
                        Obj item{{"type","thinking"},{"thinking",source.substr(offset,length)}};
                        if (const auto* signature=b.find("signature"); signature && signature->is_string())
                            item.emplace("signature",signature->as_string());
                        blocks.emplace_back(std::move(item));
                    } else if (!is_thought && length) blocks.push_back(text(source.substr(offset,length)));
                    offset+=length;
                }
                if (pos!=m.content.size() || thought!=m.reasoning_content.size() || next_call!=m.tool_calls.size())
                    fail("Incomplete DeepSeek replay layout");
            } else {
                if (replay && !state.is_object() && !m.reasoning_content.empty())
                    blocks.emplace_back(Obj{{"type","thinking"},{"thinking",m.reasoning_content}});
                if (!m.content.empty()) blocks.push_back(text(m.content));
                while (next_call<m.tool_calls.size()) tool_block();
            }
        } else if (m.role=="tool") {
            if (!pending.erase(m.tool_call_id)) fail("Unpaired DeepSeek tool result");
            Obj item{{"type","tool_result"},{"tool_use_id",m.tool_call_id},{"content",Arr{text(m.content)}}};
            if (!m.content.empty() && m.content.front()=='{') {
                try {
                    const auto receipt=Json::parse(m.content);
                    if (const auto* error=receipt.find("error");error && error->is_bool()) item.emplace("is_error",error->as_bool());
                } catch (const std::runtime_error&) { /* Plain-text tool output. */ }
            }
            blocks.emplace_back(std::move(item));
        } else {
            if (!m.content.empty()) blocks.push_back(text(m.content));
            for (const auto& image:m.images)
                blocks.emplace_back(Obj{{"type","image"},{"source",Obj{{"type","base64"},
                    {"media_type",image.mime_type},{"data",image.base64_data}}}});
        }
        if (blocks.empty()) continue;
        if (messages.empty() || messages.back().at("role").as_string()!=role)
            messages.emplace_back(Obj{{"role",role},{"content",Arr{}}});
        auto& parts=messages.back().at("content").as_array();
        for (auto& block : blocks) parts.push_back(std::move(block));
    }
    if (!pending.empty()) fail("Unresolved DeepSeek tool calls in history");
    flush_updates();
    for (auto& m:messages) {
        if (m.at("role").as_string()!="user") continue;
        auto& parts=m.at("content").as_array();
        std::stable_partition(parts.begin(),parts.end(),[](const Json& b){return b.at("type").as_string()=="tool_result";});
    }
    Obj body{{"model",config.model},{"messages",std::move(messages)},{"stream",true},{"max_tokens",config.max_output_tokens},
             {"thinking",Obj{{"type",thinking?"enabled":"disabled"}}}};
    if (thinking) body.emplace("output_config",Obj{{"effort",deepseek_effort(config.reasoning_effort)}});
    if (config.temperature) body.emplace("temperature",*config.temperature);
    if (!system.empty()) body.emplace("system",std::move(system));
    if (!tools.empty()) {
        Arr defs;
        for (const auto& t:tools) defs.emplace_back(Obj{{"name",t.name},{"description",t.description},{"input_schema",t.parameters}});
        std::stable_sort(defs.begin(),defs.end(),[](const Json& a,const Json& b){
            return a.at("name").as_string()<b.at("name").as_string();
        });
        body.emplace("tools",std::move(defs));
    }
    return body;
}
