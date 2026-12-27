static const Json& bundled_ratkin_benchmark() {
    static const Json board = O{
        {"scores", parse_livebench_scores(Json::parse(ratkin_assets::categories), std::string(ratkin_assets::table))},
        {"release", "2026-06-25"},
        {"source", "https://github.com/LiveBench/LiveBench.github.io/blob/main/public/table_2026_06_25.csv"},
        {"status", "bundled"}
    };
    return board;
}

static bool ratkin_has_word(std::string_view text, std::string_view word);

static std::string ratkin_coding_language(std::string_view task) {
    std::string match;
    static constexpr std::pair<std::string_view,std::string_view> aliases[] = {
        {"javascript","javascript"},{"js","javascript"},{"jsx","javascript"},{"mjs","javascript"},{"cjs","javascript"},
        {"typescript","typescript"},{"ts","typescript"},{"tsx","typescript"},{"mts","typescript"},{"cts","typescript"},
        {"python","python"},{"py","python"},{"pyw","python"}
    };
    for (const auto& [alias, language] : aliases) {
        if (!ratkin_has_word(task, alias)) continue;
        if (!match.empty() && match != language) return {};
        match = language;
    }
    return match;
}

static std::string infer_ratkin_data_task(std::string_view task) {
    const auto contains = [task](std::initializer_list<std::string_view> phrases) {
        return std::any_of(phrases.begin(), phrases.end(), [task](auto phrase) { return task.find(phrase) != task.npos; });
    };
    if (contains({"合并表格", "连接表格", "join the tables", "join two tables"})) return "tablejoin";
    if (!contains({"转换", "转成", "转为", "convert", "reformat"})) return {};
    if (!contains({"表格", "数据表"}) && !ratkin_has_word(task, "table") &&
        !ratkin_has_word(task, "csv") && !ratkin_has_word(task, "tsv")) return {};
    const std::initializer_list<std::string_view> formats{"csv", "tsv", "json", "html", "markdown"};
    const auto matches = std::count_if(formats.begin(), formats.end(),
        [task](auto format) { return ratkin_has_word(task, format); });
    if (matches >= 2) return "tablereformat";
    return {};
}

static std::string infer_ratkin_benchmark(std::string_view specialty, std::string_view task) {
    const auto contains = [task](std::initializer_list<std::string_view> phrases) {
        return std::any_of(phrases.begin(), phrases.end(), [task](auto phrase) { return task.find(phrase) != task.npos; });
    };
    if (specialty == "frontend") {
        const auto language = ratkin_coding_language(task);
        const bool web_code = language == "typescript" || language == "javascript";
        return web_code && contains({"实现", "修复", "重构", "测试", "implement", "fix", "refactor", "test"})
            ? "Agentic Coding" : "";
    }
    if (specialty == "backend" || specialty == "debugging" || specialty == "testing" || specialty == "review")
        return ratkin_coding_language(task).empty() ? "" : "Agentic Coding";
    if (specialty == "planning") return "Reasoning";

    const bool generic = specialty.empty() || specialty == "routine";
    if (generic && contains({"证明命题", "证明定理", "解方程", "求积分", "prove the theorem", "prove the proposition", "solve the equation"}))
        return "Mathematics";
    if ((generic || specialty == "data") && (!infer_ratkin_data_task(task).empty() ||
        contains({"分析表格", "数据透视", "analyze the dataset", "pivot table"})))
        return "Data Analysis";
    if (generic && contains({"实现算法", "实现函数", "编写函数", "implement a function", "implement the algorithm"}))
        return "Coding";
    if ((generic || specialty == "writing") && contains({"按指定格式", "严格按格式", "按模板改写", "follow the specified format", "rewrite using the template"}))
        return "IF";
    if ((generic || specialty == "writing") && contains({"梳理叙事顺序", "重排段落", "理解文本含义", "reorder the paragraphs", "reconstruct the narrative"}))
        return "Language";
    return {};
}

static bool ratkin_has_word(std::string_view text, std::string_view word) {
    const auto word_char = [](char c) {
        return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_';
    };
    for (auto pos = text.find(word); pos != text.npos; pos = text.find(word, pos + word.size())) {
        if ((pos == 0 || !word_char(text[pos - 1])) &&
            (pos + word.size() == text.size() || !word_char(text[pos + word.size()]))) return true;
    }
    return false;
}

static std::string infer_ratkin_benchmark_task(std::string_view category, std::string_view task) {
    if (category == "Agentic Coding") return ratkin_coding_language(task);
    if (category == "Data Analysis") return infer_ratkin_data_task(task);
    return {};
}

// Capture eligible routes once, before creating any worktree or member thread.
Json Application::Impl::ratkin_eligible_routes(const RunExecutionContext& ctx, const Json& settings) {
    const auto* pool = settings.find("pool");
    if (!pool || !pool->is_array() || pool->as_array().empty())
        throw ApiError(409, "鼠族允许模型池为空，请在模型设置中勾选可自动派工的模型。");

    const auto providers = provider_map();
    const bool can_use_cli = !sandbox_cli_required(ctx);
    A eligible;
    for (const auto& row : pool->as_array()) {
        if (flag(row,"manualOnly") || str(row,"model").empty()) continue;
        if (row.find("engineId")) {
            if (!can_use_cli) continue;
            const auto installed = cached_cli_harnesses(false);
            if (std::none_of(installed.begin(), installed.end(), [&](const auto& h){return h.installed && h.id==str(row,"engineId");})) continue;
        } else {
            const auto* provider = providers.find(str(row,"providerId"));
            if (!provider || str(obj(*provider,"entry"),"baseUrl").empty()) continue;
        }
        eligible.push_back(row);
    }
    if (eligible.empty()) throw ApiError(409,"鼠族允许池里没有适用于此工作环境的自动派工模型，请检查模型设置。");
    // Keep a sole route available for an explicit retry after account changes.
    if (!ctx.run_id.empty() && std::any_of(eligible.begin(),eligible.end(),
            [](const Json& row){return str(row,"engineId")!="antigravity";})) {
        bool cooling;
        {
            std::lock_guard guard(ratkin_denial_mu);
            const auto it=ratkin_agy_denials.find({ctx.run_id,ctx.attempt});
            cooling=it!=ratkin_agy_denials.end() && std::chrono::steady_clock::now()<it->second;
        }
        if (cooling && std::erase_if(eligible,[](const Json& row){return str(row,"engineId")=="antigravity";}))
            for(auto& row:eligible) row["skippedEngine"]="antigravity";
    }
    return eligible;
}

static Json select_ratkin_route(const Json& args, const std::string& task, const Json& settings,
                                const A& eligible, const Json& board, A* comparison = nullptr) {
    const auto text = ascii_lower(task);
    auto specialty = str(args, "specialty");
    const std::set<std::string> specialties{"planning","frontend","backend","debugging","review","testing","data","writing","research","routine"};
    if (!specialty.empty() && !specialties.contains(specialty)) throw ApiError(400,"未知的鼠族任务专长");
    if (specialty.empty()) {
        const std::pair<const char*, const char*> hints[] = {
            {"审查","review"},{"review","review"},{"排错","debugging"},{"debug","debugging"},{"debugging","debugging"},
            {"测试","testing"},{"test","testing"},{"tests","testing"},{"testing","testing"},
            {"前端","frontend"},{"界面","frontend"},{"frontend","frontend"},
            {"后端","backend"},{"backend","backend"},{"架构","planning"},{"规划","planning"},{"plan","planning"},{"planning","planning"},
            {"表格","data"},{"撰写","writing"},{"改写","writing"},{"调研","research"},{"research","research"}
        };
        for (const auto& [word, value] : hints) {
            const bool match = static_cast<unsigned char>(*word) >= 128 ? text.find(word) != text.npos : ratkin_has_word(text, word);
            if (match) { specialty = value; break; }
        }
    }
    // Keep explicit specialties and domain hints ahead of generic repair verbs.
    if (specialty.empty() && !ratkin_coding_language(text).empty() &&
        (text.find("修复") != text.npos || text.find("修正") != text.npos ||
         ratkin_has_word(text,"fix") || ratkin_has_word(text,"repair")))
        specialty = "debugging";
    auto category = str(args, "benchmarkCategory");
    auto benchmark_task = str(args, "benchmarkTask");
    const bool benchmark_disabled = category == "none";
    if (!benchmark_task.empty()) {
        const auto parent = ratkin_benchmark_task_category(benchmark_task);
        if (parent.empty())
            throw ApiError(400,"benchmarkTask 无效。请用 guide 查看可用分项，或省略评测字段自动选型。");
        if (!category.empty() && category != parent)
            throw ApiError(400,"鼠族评测分项与评测分类不一致。benchmarkTask=" + benchmark_task +
                " 自动对应 " + std::string(parent) + "，请省略 benchmarkCategory。若需保留分类，请删除 benchmarkTask。");
        category = parent;
    }
    if (category.empty()) category = infer_ratkin_benchmark(specialty, text);
    const std::set<std::string> categories{"Coding","Agentic Coding","Reasoning","Data Analysis","Mathematics","Language","IF"};
    if (benchmark_disabled) category.clear();
    if (!category.empty() && !categories.contains(category)) throw ApiError(400,"未知的鼠族任务评测分类");
    if (benchmark_task.empty()) benchmark_task = infer_ratkin_benchmark_task(category, text);

    const auto preference = str(settings,"routingPreference","balanced");
    const auto matches_specialty = [&](const Json& row) {
        const auto* tags = row.find("specialties");
        return tags && tags->is_array() && std::any_of(tags->as_array().begin(), tags->as_array().end(),
            [&](const auto& tag){return tag.is_string() && tag.as_string()==specialty;});
    };
    const auto cost_rank = [](const Json& row) {
        const auto cost = str(row,"costTier");
        return cost=="low"?3:cost=="standard"?2:cost=="high"?1:0;
    };
    const auto priority = [&](const Json& row) {
        return std::pair(matches_specialty(row), preference=="economy" ? cost_rank(row) : 0);
    };
    const auto* scores = board.find("scores");
    const auto benchmark_id = [](const Json& row) { return str(row,"benchmarkModel",str(row,"model")); };
    const auto score_for = [&](const Json& row, const std::string& key) -> const Json* {
        const auto* model_scores = scores && !key.empty() ? scores->find(benchmark_id(row)) : nullptr;
        return model_scores ? model_scores->find(key) : nullptr;
    };
    const auto top_priority = priority(*std::max_element(eligible.begin(), eligible.end(),
        [&](const Json& a, const Json& b) { return priority(a) < priority(b); }));
    const auto measured_models = [&](const std::string& key) {
        std::set<std::string> measured;
        for (const auto& row : eligible)
            if (priority(row) == top_priority && score_for(row, key)) measured.insert(benchmark_id(row));
        return measured.size();
    };
    const auto task_models = measured_models(benchmark_task);
    const bool use_task = task_models >= 2;
    const auto& score_key = use_task ? benchmark_task : category;
    const auto compared_models = use_task ? task_models : measured_models(category);
    const auto candidate_routes = std::count_if(eligible.begin(), eligible.end(),
        [&](const Json& row) { return priority(row) == top_priority; });
    const auto rank = [&](const Json& row) {
        const auto* score = compared_models >= 2 ? score_for(row, score_key) : nullptr;
        return std::tuple(priority(row), score ? num(*score,"score",-1) : -1, preference=="balanced" ? cost_rank(row) : 0);
    };
    const auto& winner = *std::max_element(eligible.begin(), eligible.end(),
        [&](const Json& a, const Json& b) { return rank(a) < rank(b); });
    if (comparison) {
        // Explain the first differing component of the same tuple used for dispatch.
        const auto best = rank(winner);
        for (const auto& row : eligible) {
            const auto current = rank(row);
            const auto reason = &row == &winner ? "selected" :
                std::get<0>(current).first != std::get<0>(best).first ? "specialty" :
                std::get<0>(current).second != std::get<0>(best).second ? "cost" :
                std::get<1>(current) != std::get<1>(best) ? (std::get<1>(current) < 0 ? "unmeasured" : "score") :
                std::get<2>(current) != std::get<2>(best) ? "cost" : "order";
            Json info = O{{"engineId",str(row,"engineId")},{"providerId",str(row,"providerId")},
                          {"model",str(row,"model")},{"reason",reason}};
            if (priority(row) == top_priority && std::get<1>(current) >= 0) {
                info["score"] = std::get<1>(current);
                info["benchmarkModel"] = benchmark_id(row);
            }
            comparison->push_back(std::move(info));
        }
    }
    Json selected = winner;
    if (const auto* tools = args.find("requiredTools")) selected["requiredTools"] = *tools;
    selected["specialty"] = specialty;
    selected["specialtyMatched"] = matches_specialty(winner);
    selected["benchmarkCategory"] = category;
    if (benchmark_disabled) selected["benchmarkDisabled"] = true;
    selected["routingPreference"] = preference;
    if (!category.empty()) {
        selected["benchmarkApplied"] = compared_models >= 2;
        selected["benchmarkComparedModels"] = static_cast<int>(compared_models);
        selected["benchmarkCandidateRoutes"] = static_cast<int>(candidate_routes);
    }
    if (!benchmark_task.empty()) {
        selected["requestedBenchmarkTask"] = benchmark_task;
        if (use_task) selected["benchmarkTask"] = benchmark_task;
    }
    if (const auto* score = score_for(winner, score_key)) {
        selected["benchmark"] = *score;
        selected["benchmarkModel"] = benchmark_id(winner);
        selected["benchmarkRelease"] = str(board,"release");
        selected["benchmarkStatus"] = str(board,"status");
        selected["benchmarkSource"] = str(board,"source");
    }
    return selected;
}

// Only a member explicitly tasked with a visual tool needs this
// preference. Keep specialty, benchmark and cost ordering within the best
// available capability; the caller has already excluded manual-only routes.
Json Application::Impl::ratkin_tool_route(const Json& args,const std::string& task,const Json& settings,
                                         const A& eligible,const Json& board) {
    const auto* tools=args.find("requiredTools");
    const auto image=[](const Json& name){
        return name.is_string() && (name.as_string()=="view_image" || name.as_string()=="read_attachment");
    };
    if(!tools || !tools->is_array() || !std::any_of(tools->as_array().begin(),tools->as_array().end(),image))
        return select_ratkin_route(args,task,settings,eligible,board);
    A candidates;
    auto best=WorkVision::text;
    for(const auto& row:eligible) {
        const auto capability=route_vision(row.find("engineId")?"":str(row,"providerId"),str(row,"model"));
        if(capability<best)continue;
        if(capability>best) {candidates.clear();best=capability;}
        candidates.push_back(row);
    }
    auto selected=select_ratkin_route(args,task,settings,candidates,board);
    selected["visualInput"]=best==WorkVision::images?"supported":best==WorkVision::text?"metadata_only":"unknown";
    return selected;
}

static Json ratkin_retry_profile(const Json& original) {
    Json profile = O{{"specialty", str(original,"specialty")},
        {"benchmarkCategory", flag(original,"benchmarkDisabled") ? "none" : str(original,"benchmarkCategory")},
        {"benchmarkTask", str(original,"requestedBenchmarkTask")}};
    if (const auto* tools = original.find("requiredTools")) profile["requiredTools"] = *tools;
    return profile;
}

Json Application::Impl::ratkin_route_after_wait(const RunExecutionContext& ctx, const Json& original, bool leader) {
    {
        std::lock_guard guard(ratkin_denial_mu);
        const auto it=ratkin_agy_denials.find({ctx.run_id,ctx.attempt});
        if (it==ratkin_agy_denials.end() || it->second<=std::chrono::steady_clock::now()) return {};
    }
    const auto settings=obj(meta.get(),"workModels");
    auto eligible=ratkin_eligible_routes(ctx,settings);
    const auto& routes=eligible.as_array();
    if (routes.empty() || str(routes.front(),"skippedEngine")!="antigravity") {
        // A fresh request may retry the sole provider after the account changes.
        // Peers already waiting for this rejection should never replay it.
        if (!leader) throw ApiError(409,"本批已有成员确认 Antigravity 当前地区不可用，未重复请求。请在鼠族允许池启用其他自动派工模型，或恢复线路后重试。");
        return {};
    }
    const auto refreshed = options.provider_file.empty() ? work_benchmark.cached() : Json{};
    const auto& board = refreshed.find("scores") ? refreshed : bundled_ratkin_benchmark();
    const auto profile=ratkin_retry_profile(original);
    return ratkin_tool_route(profile,"",settings,routes,board);
}

Json Application::Impl::ratkin_replacement_route(const RunExecutionContext& ctx, const Json& original,
                                                const ModelError& failure) {
    const auto status = failure.http_status();
    const bool rejected = failure.kind() == ModelFailure::Http &&
        (status == 401 || status == 402 || status == 403 || status == 404 || status == 429);
    const bool denied = failure.submission() == ModelSubmission::CliEligibilityDenied &&
        str(original, "engineId") == "antigravity";
    if (denied && !ctx.run_id.empty()) {
        std::lock_guard guard(ratkin_denial_mu);
        const auto now=std::chrono::steady_clock::now();
        std::erase_if(ratkin_agy_denials,[&](const auto& entry){return entry.second<=now;});
        ratkin_agy_denials[{ctx.run_id,ctx.attempt}]=now+std::chrono::minutes(2);
    }
    if (!denied && !rejected && failure.submission() != ModelSubmission::NotSent) return {};

    const auto settings = obj(meta.get(), "workModels");
    Json eligible;
    try { eligible = ratkin_eligible_routes(ctx, settings); }
    catch (const ApiError&) { return {}; }
    A history;
    if (const auto* prior=original.find("fallbackHistory"); prior && prior->is_array())
        history=prior->as_array();
    // Limit the first admission to three distinct routes even if the pool
    // changes during discovery. Never re-enter a rejected credential.
    if (history.size()>=2) return {};
    Json failed=O{{"providerId",str(original,"providerId")},{"model",str(original,"model")},
        {"reason",denied?"cli_eligibility":rejected?"http_rejection":"not_sent"},{"httpStatus",status}};
    if (denied) failed["engineId"]=str(original,"engineId");
    history.push_back(failed);
    auto& routes = eligible.as_array();
    std::erase_if(routes, [&](const Json& row) {
        return (row.find("engineId") && (!denied || str(row,"engineId") == str(original,"engineId"))) ||
            std::any_of(history.begin(),history.end(),[&](const Json& prior) {
                return pool_key(row)==pool_key(prior) ||
                    ((num(prior,"httpStatus")==401 || num(prior,"httpStatus")==402) && str(row,"providerId")==str(prior,"providerId")) ||
                    (prior.find("engineId") && str(row,"engineId")==str(prior,"engineId"));
            });
    });
    if (routes.empty()) return {};

    const auto refreshed = options.provider_file.empty() ? work_benchmark.cached() : Json{};
    const auto& board = refreshed.find("scores") ? refreshed : bundled_ratkin_benchmark();
    const auto profile=ratkin_retry_profile(original);
    auto route = ratkin_tool_route(profile,"",settings,routes,board);
    if (denied) route.as_object().erase("skippedEngine");
    route["fallbackFrom"]=failed;
    route["fallbackHistory"]=std::move(history);
    return route;
}

ModelConfig Application::Impl::ratkin_model(const RunExecutionContext& ctx, const Json& chosen) {
    const auto settings = obj(meta.get(),"workModels");
    const auto* pool = settings.find("pool");
    if (!pool || !pool->is_array() || std::none_of(pool->as_array().begin(),pool->as_array().end(),[&](const Json& row){
            return !flag(row,"manualOnly") && pool_key(row)==pool_key(chosen);
        })) throw ApiError(409,"此成员的模型已移出鼠族允许池或设为手动专用。请按当前模型池重新派工。");
    if (chosen.find("engineId")) {
        if (sandbox_cli_required(ctx)) throw ApiError(409,"当前工作环境不支持该鼠族 CLI 路线。");
        auto cli = chosen;
        cli["cliProvider"] = str(chosen,"providerId");
        cli["cliNativeModel"] = str(chosen,"model");
        return cli_selection_to_config(cli,"work");
    }
    auto config = work_model_configuration(str(chosen,"providerId"),str(chosen,"model"));
    if (!model_config_ready(config)) throw ApiError(409,"鼠族所选模型的 API 尚未就绪。");
    return config;
}
