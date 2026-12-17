    // Messages block order is significant. Validate the complete transaction
    // including message_stop before handing even one tool to the executor.
    const ModelConfig* messages_config_ = nullptr;
    bool messages_started_ = false, messages_stopped_ = false;
    int open_index_ = -1, next_index_ = 0;
    int miss_tokens_ = 0, creation_tokens_ = 0;
    std::string open_type_, open_signature_, initial_input_;
    std::size_t start_bytes_ = 0;
    Json::Array layout_;

    void messages_usage(const Json& value) {
        const auto* u=value.find("usage");
        if (!u || u->is_null()) return;
        if (!u->is_object()) fail("Invalid DeepSeek usage");
        const auto update=[&](const char* key,int& count) {
            if (const auto* n=u->find(key);n && !n->is_null()) count=nonnegative_integer(*n);
        };
        update("input_tokens",miss_tokens_);
        update("cache_creation_input_tokens",creation_tokens_);
        update("output_tokens",reply_.output_tokens);
        if (auto thinking=reported_thinking_tokens(*u)) reply_.thinking_tokens=thinking;
        if (const auto* hit=u->find("cache_read_input_tokens");hit && !hit->is_null())
            reply_.cached_input_tokens=nonnegative_integer(*hit);
        const auto count=static_cast<std::int64_t>(miss_tokens_)+creation_tokens_+reply_.cached_input_tokens.value_or(0);
        if (count>(std::numeric_limits<int>::max)()) fail("DeepSeek token count overflow");
        reply_.input_tokens=static_cast<int>(count);
    }

    void open_block(int index,const Json& block) {
        if (open_index_!=-1 || index!=next_index_ || !block.is_object() || next_index_>=512)
            fail("Invalid DeepSeek block order");
        open_index_=index;
        open_type_=string_member(block,"type");
        if (open_type_=="thinking") {
            start_bytes_=reply_.reasoning_content.size();
            emit("thinking",string_member(block,"thinking"));
            append_tool(open_signature_,string_member(block,"signature"));
        } else if (open_type_=="text") {
            start_bytes_=reply_.text.size();
            emit("text",string_member(block,"text"));
        } else if (open_type_=="tool_use") {
            if (calls_.size()>=tool_limit) fail("Too many DeepSeek tool calls");
            auto& c=calls_[index];
            append_tool(c.id,string_member(block,"id"));
            append_tool(c.name,string_member(block,"name"));
            const auto* input=block.find("input");
            if (input && !input->is_object()) fail("Invalid initial DeepSeek tool input");
            initial_input_=input?input->dump():"{}";
        } else fail("Unsupported DeepSeek content block");
    }

    void block_delta(const Json& d) {
        const auto& type=string_member(d,"type");
        if (open_type_=="thinking" && type=="thinking_delta") emit("thinking",d.at("thinking").as_string());
        else if (open_type_=="thinking" && type=="signature_delta") append_tool(open_signature_,d.at("signature").as_string());
        else if (open_type_=="text" && type=="text_delta") emit("text",d.at("text").as_string());
        else if (open_type_=="tool_use" && type=="input_json_delta") {
            if (initial_input_!="{}") fail("Ambiguous DeepSeek tool input");
            append_tool(calls_.at(open_index_).arguments,d.at("partial_json").as_string());
        } else fail("Inconsistent DeepSeek content delta");
    }

    void close_block() {
        Json::Object descriptor{{"type",open_type_}};
        if (open_type_=="tool_use") {
            auto& c=calls_.at(open_index_);
            if (c.arguments.empty()) append_tool(c.arguments,initial_input_);
            initial_input_.clear();
        } else {
            const auto bytes=open_type_=="thinking"?reply_.reasoning_content.size():reply_.text.size();
            descriptor.emplace("bytes",static_cast<double>(bytes-start_bytes_));
            if (!open_signature_.empty()) descriptor.emplace("signature",std::move(open_signature_));
            open_signature_.clear();
        }
        layout_.emplace_back(std::move(descriptor));
        ++next_index_;
        open_index_=-1;
        open_type_.clear();
    }

    void messages_finish_reason(const Json& delta) {
        const auto& reason=string_member(delta,"stop_reason");
        if (reason.empty()) return;
        if (reason=="max_tokens") throw ModelError(ModelFailure::OutputLimit,"Model output token limit reached");
        if (open_index_!=-1 || messages_stopped_ ||
            (reason!="tool_use" && reason!="end_turn" && reason!="stop_sequence"))
            fail("Unfinished DeepSeek message");
        if ((reason=="tool_use")!=!calls_.empty())
            throw ModelError(ModelFailure::InvalidToolCall,"Inconsistent DeepSeek tool stop reason");
        messages_stopped_=true;
    }

    void messages_complete() {
        if (!messages_started_ || !messages_stopped_ || open_index_!=-1 || !next_index_) {
            reject_unfinished_tools();
            fail("Incomplete DeepSeek message");
        }
        reply_.native_replay=Json::Object{{"provider",messages_config_->provider_id},{"model",messages_config_->model},
                                           {"origin",deepseek_origin(*messages_config_)},{"blocks",std::move(layout_)}};
        seen_=terminal_=done_=true;
    }

    void messages_event(const Json& packet, std::string_view event_name, bool stream) {
        const auto& type=string_member(packet,"type");
        if (!event_name.empty() && event_name!="message" && type!=event_name) fail("Mismatched DeepSeek event type");
        if (type=="error") provider_error(packet,"DeepSeek returned a stream error");
        if (!stream || type=="message_start") {
            const auto& m=stream?packet.at("message"):packet;
            if (messages_started_ || string_member(m,"type")!="message" || string_member(m,"role")!="assistant")
                fail("Invalid DeepSeek message start");
            messages_started_=true;
            messages_usage(m);
            const auto& parts=m.at("content").as_array();
            if (stream && !parts.empty()) fail("Initial DeepSeek stream content must be empty");
            if (stream) return;
            for (const auto& part:parts) {open_block(next_index_,part);close_block();}
            messages_finish_reason(m);
            messages_complete();
            return;
        }
        if (type=="ping") return;
        if (!messages_started_) fail("Missing DeepSeek message start");
        if (type=="message_delta") {
            messages_usage(packet);
            messages_finish_reason(packet.at("delta"));
            return;
        }
        if (type=="message_stop") { messages_complete(); return; }
        if (messages_stopped_) fail("Unexpected DeepSeek content after stop reason");
        const int index=nonnegative_integer(packet.at("index"));
        if (type=="content_block_start") open_block(index,packet.at("content_block"));
        else {
            if (open_index_!=index) fail("Invalid DeepSeek block index");
            if (type=="content_block_delta") block_delta(packet.at("delta"));
            else if (type=="content_block_stop") close_block();
            else fail("Unknown DeepSeek event");
        }
    }
