        // A single script may test several independent inputs in the same batch.
        // Fingerprints stay local to an attempt. No test input or expected output
        // is copied to the advisor summary or to the archived renderer records.
        struct PlanKeys { std::string scope, input, expected, binding; };
        struct PriorPlan { std::string input, expected; std::uint64_t seq; };
        std::map<std::string,std::vector<PriorPlan>> failed_plans;

        static std::string stdio_binding(const Json& plan) {
            const auto file=str(plan,"script");
            const double code=num(plan,"expectedExitCode",plan.find("expectedExitCode")?-1:0);
            if (file.empty() || file.size()>2048 || file[0]=='/' || file[0]=='\\' ||
                file.find(':')!=file.npos || code<0 || code>255 || code!=int(code)) return {};
            const auto script=normalize_rel_slash(file);
            return script.empty()?std::string{}:digest(Json(A{script,code}).dump());
        }
        static PlanKeys plan_keys(const Json& args, const Json& d, double attempt) {
            const auto& spec=args.at("stdio");
            const auto binding=stdio_binding(spec);
            if (binding.empty() || !spec.at("steps").is_array() || spec.at("steps").as_array().size()>12) return {};
            auto valid_input=[](const Json& step,const char* plain,const char* hex,bool required) {
                const auto* raw=step.find(plain);
                const auto* encoded=step.find(hex);
                if (raw) return raw->is_string() && !encoded;
                if (!encoded) return !required;
                return encoded->is_string() && encoded->as_string().size()%2==0 &&
                    encoded->as_string().find_first_not_of("0123456789abcdefABCDEF")==std::string::npos;
            };
            if (!valid_input(spec,"finalInput","finalInputHex",false)) return {};
            for (auto name:{"finalStdout","expectedStderr"})
                if (const auto* value=spec.find(name); value && !value->is_string()) return {};
            for (const auto& step:spec.at("steps").as_array())
                if (!valid_input(step,"input","inputHex",true) || !step.at("expectStdout").is_string()) return {};
            auto outer=args.as_object();
            auto plan=spec.as_object();
            O input, expected;
            auto move_fields=[](O& from,O& to,std::initializer_list<const char*> names) {
                for (auto name:names) if (auto field=from.extract(name); !field.empty()) to.insert(std::move(field));
            };
            move_fields(plan,input,{"finalInput","finalInputHex"});
            move_fields(plan,expected,{"finalStdout","expectedStderr","expectedExitCode"});
            A rest, sent, wanted;
            if (auto steps=plan.find("steps"); steps!=plan.end()) {
                for (const auto& step:steps->second.as_array()) {
                    auto fields=step.as_object();
                    O chunk, output;
                    move_fields(fields,chunk,{"input","inputHex"});
                    move_fields(fields,output,{"expectStdout"});
                    rest.emplace_back(std::move(fields));
                    sent.emplace_back(std::move(chunk));
                    wanted.emplace_back(std::move(output));
                }
                steps->second=std::move(rest);
            }
            input["steps"]=std::move(sent);
            expected["steps"]=std::move(wanted);
            outer["stdio"]=std::move(plan);
            return {digest(Json(A{attempt,str(d,"toolName"),str(d,"sessionId"),str(d,"subagentId"),
                        str(d,"parentToolCallId"),std::move(outer)}).dump()),
                    digest(Json(std::move(input)).dump()),digest(Json(std::move(expected)).dump()),binding};
        }
        static bool stdio_contradiction(const Json& payload) {
            return flag(payload,"passed") && (str(payload,"status")!="passed" ||
                num(payload,"exitCode",-1)!=num(payload,"expectedExitCode",0) || !str(payload,"exitSignal").empty());
        }
        static std::string stdio_environment(const Json& payload) {
            const auto dir=str(payload,"directory"), interpreter=str(payload,"interpreter");
            if (dir.empty() || (interpreter!="node" && interpreter!="python") ||
                !payload.find("expectedExitCode") || !payload.at("passed").is_bool() ||
                str(payload,"status").empty() || stdio_contradiction(payload) ||
                (!flag(payload,"passed") && str(payload,"status")=="passed")) return {};
            return digest(Json(A{dir,interpreter}).dump());
        }

        // Emit a scoped equality test for the overview, never a free-standing
        // hash of a potentially short/private input. Both edges must agree.
        static void project_stdio(O& out,const Json& event) {
            const auto& d=event.at("data");
            const auto name=str(d,"toolName");
            if (name!="work_project_checks" && !name.ends_with("__work_project_checks")) return;
            const auto kind=str(d,"kind");
            if (kind!="tool_start" && kind!="tool_end") return;
            try {
                static const auto salt=uid();
                const auto attempt=num(event,"attempt",1);
                const auto actor=digest(Json(A{salt,str(event,"runId"),attempt,name,str(d,"sessionId"),
                    str(d,"subagentId"),str(d,"parentToolCallId"),str(d,"toolCallId")}).dump());
                if (kind=="tool_start") {
                    if (!out.contains("checkRequestKey")) return;
                    const auto args=Json::parse(str(d,"args"));
                    if (str(args,"id")!="stdio") return;
                    const auto keys=plan_keys(args,d,attempt);
                    if (keys.binding.empty()) return;
                    out["stdioEvidence"]=O{{"binding",digest(actor+keys.binding)},
                        {"input",digest(salt+str(event,"runId")+keys.scope+keys.input)}};
                } else {
                    const auto raw=str(d,"output");
                    if (flag(d,"isError",true) || raw.size()>65536) return;
                    const auto envelope=Json::parse(raw);
                    if (envelope.find("error")) return;
                    const auto payload=Json::parse(str(envelope,"result"));
                    if (str(payload,"id")!="stdio") return;
                    const auto binding=stdio_binding(payload), env=stdio_environment(payload);
                    if (binding.empty() || env.empty()) return;
                    out["stdioEvidence"]=O{{"binding",digest(actor+binding)},{"environment",digest(salt+env)}};
                }
            } catch (const std::exception&) {} // No comparison for an incomplete record.
        }

        void observe_plan(const PlanKeys& plan, std::uint64_t started, std::uint64_t ended,
                          const std::string& status, bool clean, O& item) {
            if (plan.scope.empty()) return;
            if (status=="failed") {
                auto& prior=failed_plans[plan.scope];
                if (prior.size()>=64) prior.erase(prior.begin());
                prior.push_back({plan.input,plan.expected,ended});
                return;
            }
            auto it=failed_plans.find(plan.scope);
            if (status!="passed" || !clean || it==failed_plans.end()) return;
            auto& prior=it->second;
            // An exact repeat settles that request only, even if a different
            // failure for this script completed more recently.
            if (item.contains("recheckOfSeq")) {
                std::erase_if(prior,[&](const PriorPlan& p) {
                    return p.seq<started && p.input==plan.input && p.expected==plan.expected;
                });
            } else {
                // Prefer the same input. A different input is comparable only
                // when the matching expectation (or the only case) is unique.
                auto best=prior.end();
                int rank=0;
                bool ambiguous=false;
                for (auto at=prior.begin();at!=prior.end() && at->seq<started;++at) {
                    const int weight=at->input==plan.input?3:at->expected==plan.expected?2:1;
                    if (weight<rank) continue;
                    if (weight>rank) ambiguous=false;
                    else if (weight<3 && (at->input!=best->input || at->expected!=best->expected)) ambiguous=true;
                    best=at;rank=weight;
                }
                if (best!=prior.end() && !ambiguous) {
                    const bool input=best->input!=plan.input, expected=best->expected!=plan.expected;
                    if (input || expected) {
                        item["comparedWithSeq"]=double(best->seq);
                        item["changedArgs"]=input ? (expected ? "both" : "input") : "expected";
                        prior.erase(best);
                    }
                }
            }
            if (prior.empty()) failed_plans.erase(it);
        }
