// Included by runs.cpp in its private namespace. Only numeric reply metadata
// goes into this bounded history. Never store prompts, endpoints or credentials.
struct NativeReplyUsage {
    static constexpr std::size_t limit = 64;
    static constexpr int compacted=1, gateway_retry=2, vision_fallback=4, changed_model=8, format_retry=16, blocked=32;
    int number,attempt,input,cached,output,thinking,ms,images,flags;

    Json display() const {
        return Json::Object{{"number",number},{"attempt",attempt},{"ms",ms},{"images",images},
            {"input",input>0?Json(input):Json()},{"output",output>0?Json(output):Json()},
            {"cached",cached>=0?Json(cached):Json()},{"thinking",thinking>=0?Json(thinking):Json()},
            {"compacted",bool(flags&compacted)},{"gatewayRetry",bool(flags&gateway_retry)},
            {"visionFallback",bool(flags&vision_fallback)},{"changedModel",bool(flags&changed_model)},
            {"formatRetry",bool(flags&format_retry)},{"blocked",bool(flags&blocked)}};
    }
    static Json store(const std::vector<NativeReplyUsage>& samples) {
        Json::Array result;
        for (const auto& s:samples)
            result.emplace_back(Json::Array{s.number,s.attempt,s.input,s.cached,s.output,s.thinking,s.ms,s.images,s.flags});
        return result;
    }
    static std::vector<NativeReplyUsage> restore(const Json& doc,const Json& totals,unsigned attempt) {
        const auto* rows=doc.find("nativeReplyMetrics");
        if (!rows || !rows->is_array() || rows->as_array().size()>limit || !totals.is_object()) return {};
        const auto n=number_field(totals,"requests");
        std::vector<NativeReplyUsage> result;
        for (const auto& row:rows->as_array()) {
            if (!row.is_array() || row.as_array().size()!=9) return {};
            int cols[9],i=0;
            for (const auto& value:row.as_array()) {
                if (!value.is_number() || !(value.as_number()>=-1 && value.as_number()<=2147483647) ||
                    static_cast<int>(value.as_number())!=value.as_number()) return {};
                cols[i++]=static_cast<int>(value.as_number());
            }
            const NativeReplyUsage s{cols[0],cols[1],cols[2],cols[3],cols[4],cols[5],cols[6],cols[7],cols[8]};
            if (s.number<1 || static_cast<unsigned>(s.number)>n || s.attempt<1 || static_cast<unsigned>(s.attempt)>attempt ||
                s.input<0 || s.output<0 || s.cached>s.input || s.thinking>s.output ||
                (!s.input && s.cached>=0) || (!s.output && s.thinking>=0) ||
                s.ms<0 || s.images<0 || static_cast<std::size_t>(s.images)>model_image_count_limit ||
                s.flags<0 || s.flags>63 || ((s.flags&vision_fallback) && s.images) ||
                (!result.empty() && (s.number<=result.back().number || s.attempt<result.back().attempt))) return {};
            result.push_back(s);
        }
        return result;
    }
};
