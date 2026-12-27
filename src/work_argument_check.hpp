#pragma once

#include "dimension/runs.hpp"
#include <algorithm>
#include <cmath>
#include <optional>
#include <string_view>
#include <utility>

namespace dimension::work_arguments {

// Only validate native tools with a closed parameter list. Optional fields
// matter: ignoring a bad "expected" silently downgrades an exact comparison.
struct Issue {
    std::string field, reason;
};

inline std::string field_label(std::string_view key) {
    // Never quote parameter values, arbitrary text or control characters
    // from a malformed key in a diagnostic.
    if (key.empty() || key.size()>48 || key.find_first_not_of(
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")!=key.npos) return "<unknown>";
    return std::string(key);
}

inline std::string_view type_of(const Json& spec) {
    const auto* type=spec.find("type");
    return type && type->is_string() ? std::string_view(type->as_string()) : std::string_view{};
}

inline bool matches(const Json& v,std::string_view type) {
    if (type=="string") return v.is_string();
    if (type=="boolean") return v.is_bool();
    if (type=="object") return v.is_object();
    if (type=="array") return v.is_array();
    if (type=="number") return v.is_number();
    if (type=="integer") return v.is_number() && std::floor(v.as_number())==v.as_number();
    return true;
}

// Use only the subset declared by the selected native tools. Tool-specific
// semantics, path resolution and permissions stay with their executors.
inline std::optional<Issue> inspect(const Json& args,const Json& schema,std::string_view tool,
                                    const std::string& prefix={}) {
    const auto* props=schema.find("properties");
    if (!args.is_object()) return Issue{prefix.empty()?"arguments":prefix,"需要 JSON 对象"};
    if (!props || !props->is_object()) return {};
    const auto path=[&](std::string_view key){return (prefix.empty()?"":prefix+".")+field_label(key);};
    for (const auto& [key,value]:args.as_object()) {
        const Json* spec=props->find(key);
        // Accept only aliases the native executor already understands. Do
        // not rewrite the model's arguments or guess a missing destination.
        if (!spec && tool=="Ratkin" && prefix.empty()) {
            if (key=="mode" || key=="agent_type") spec=props->find("role");
            if (key=="prompt") spec=props->find("brief");
            if (key=="id") spec=props->find("agent_id");
            if (key=="nickname") spec=props->find("name");
            if (key=="timeoutMs") spec=props->find("timeout_ms");
            if (key=="modelTier") spec=props->find("model_tier");
            if (key=="forkContext") spec=props->find("fork_context");
        }
        if (!spec) {
            const auto* extra=schema.find("additionalProperties");
            if (extra && extra->is_bool() && !extra->as_bool()) return Issue{path(key),"不支持此字段"};
            continue;
        }
        if (!matches(value,type_of(*spec)))
            return Issue{path(key),"需要 "+std::string(type_of(*spec))+" 类型"};
        const auto bounds=[&](double n,const char* min_key,const char* max_key) -> std::optional<Issue> {
            if (const auto* min=spec->find(min_key);min && min->is_number() && n<min->as_number())
                return Issue{path(key),std::string(min_key)+"="+min->dump()};
            if (const auto* max=spec->find(max_key);max && max->is_number() && n>max->as_number())
                return Issue{path(key),std::string(max_key)+"="+max->dump()};
            return {};
        };
        if (value.is_number()) {
            if (auto e=bounds(value.as_number(),"minimum","maximum")) return e;
        } else if (value.is_array()) {
            if (auto e=bounds(double(value.as_array().size()),"minItems","maxItems")) return e;
        } else if (value.is_string() && (spec->find("minLength") || spec->find("maxLength"))) {
            const auto& s=value.as_string();
            const auto length=std::count_if(s.begin(),s.end(),[](unsigned char c){return (c&0xc0)!=0x80;});
            if (auto e=bounds(double(length),"minLength","maxLength")) return e;
        }
        if (const auto* choices=spec->find("enum"); choices && choices->is_array() && value.is_string()) {
            auto s=value.as_string();
            if (tool=="Ratkin" && (key=="action" || key=="role" || key=="mode" || key=="agent_type" ||
                                    key=="model_tier" || key=="modelTier" || key=="workspace")) {
                const auto first=s.find_first_not_of(" \r\n\t");
                if(first!=s.npos)s=s.substr(first,s.find_last_not_of(" \r\n\t")-first+1);
                for (auto& c:s) if(c>='A'&&c<='Z')c+='a'-'A';
                if (s=="research" && (key=="mode" || key=="agent_type" || key=="role")) continue;
            }
            if (std::none_of(choices->as_array().begin(),choices->as_array().end(),
                    [&](const Json& option){return option.is_string() && option.as_string()==s;}))
                return Issue{path(key),"允许值为 "+choices->dump()};
        }
        const auto* items=spec->find("items");
        if (!items || !value.is_array()) continue;
        std::size_t i=0;
        for (const auto& item:value.as_array()) {
            const auto sub=path(key)+"["+std::to_string(i++)+"]";
            if (key=="tasks" && item.is_object()) {
                if (const auto* options=items->find("anyOf");options && options->is_array())
                    for (const auto& option:options->as_array())
                        if (type_of(option)=="object")
                            if (auto error=inspect(item,option,tool,sub)) return error;
            } else if (key=="tasks" ? !item.is_string() : !matches(item,type_of(*items)))
                return Issue{sub,key=="tasks"?"需要任务文字或含 task 的对象":"数组元素类型错误"};
            else if (tool=="work_more_tools" && key=="names") {
                const auto* choices=items->find("enum");
                if(!choices || !choices->is_array() || std::none_of(choices->as_array().begin(),choices->as_array().end(),
                    [&](const Json& name){return name.is_string() && name.as_string()==item.as_string();}))
                    return Issue{sub,"请从当前 names 的可选工具中选择"};
            } else if (tool=="browser_preview" && item.is_object()) {
                if(auto error=inspect(item,*items,tool,sub))return error;
            }
        }
    }
    if (const auto* required=schema.find("required");required && required->is_array())
        for (const auto& key:required->as_array())
            if (key.is_string() && !args.find(key.as_string())) return Issue{path(key.as_string()),"缺少必填字段"};
    // The union schema lists fields for several actions. Do not accept a
    // message on a read-only lookup or silently send it to another action.
    if (tool=="Ratkin" && prefix.empty()) {
        const auto* a=args.find("action");
        if (a && a->is_string()) {
            auto action=a->as_string();
            action.erase(0,action.find_first_not_of(" \r\n\t"));
            if(!action.empty())action.erase(action.find_last_not_of(" \r\n\t")+1);
            for(auto& ch:action)if(ch>='A'&&ch<='Z')ch+='a'-'A';
            if(action=="guide" && args.as_object().size()>1) {
                const auto& fields=args.as_object();
                const auto key=args.find("message")?std::string("message"):
                    std::find_if(fields.begin(),fields.end(),[](const auto& field){return field.first!="action";})->first;
                return Issue{path(key),"不适用于 guide。查派工说明仅传 action=guide；等现有成员用 action=wait、until=handoff。没有发出留言或唤醒成员"};
            }
            if(action=="history" && (args.find("names")||args.find("name")))
                return Issue{args.find("names")?"names":"name","按成员查交接用 action=history 和 agent_id，按单条查用 handoff_seq。昵称不能限定历史范围，本批没有读取记录"};
            if ((action=="wait"||action=="history"||action=="status") && args.find("message"))
                return Issue{"message","查询不会发送留言。请去掉 message，按用户授权选择查询或另行 post"};
        }
    }
    return {};
}

inline std::string suggestion(std::string_view tool) {
    if (tool=="exec_command") return R"(例如 {"cmd":"Get-Location","workdir":".","yield_time_ms":1000}。命令只填 cmd，目录只填 workdir。)";
    if (tool=="write_stdin") return R"(取回结果只需 {"session_id":"原命令会话编号"}。不要重发命令或先前输入。)";
    if (tool=="work_more_tools") return "只传需要补充的工具名数组 names，或传空对象 {} 查看全部可用工具。";
    if (tool=="browser_preview") return R"(单文件交互示例 {"scope":"project","path":"index.html","singleFile":true,"steps":[{"click":"#show","expect":[{"target":"#total","text":"9"}]}]}。)";
    if (tool=="read_document")return R"(例如 {"scope":"project","path":"report.xlsx","action":"info"}。按目录选择页码或工作表。)";
    if (tool=="read_harness_skill") return "传 skillId，正文续读另传 offset 和 sha256，目录翻页直接传 nextResourcePage 的值，不要包在同名字段里。";
    if (tool=="verify_file") return R"(精确核验请传完整的预期原文字符串，例如 {"scope":"project","path":"a.txt","expected":"OK"}。)";
    if (tool=="edit_file") return R"(局部修改示例 {"scope":"project","path":"a.txt","target":"旧文","replacement":"新文"}。整篇改写用 write_file。)";
    if (tool=="write_file") return R"(写入全文用 content 字符串。先确认原文件，局部修改用 edit_file。)";
    if (tool=="apply_patch") return "用 scope 指定 project 或 task，用 patch 提供完整补丁。";
    if (tool=="Ratkin") return "本批未派工。核对 action 对应的字段。分片用 tasks，每项可传任务文字或含 task 的对象。";
    return R"(读取示例 {"scope":"project","path":"a.txt"}。按行读取用 line。)";
}

struct Rejection {
    std::size_t index;
    std::string tool, field, detail;
    ToolExecution receipt(std::size_t position) const {
        const auto reason=position==index ? detail : "本批未执行。请先修正第 "+std::to_string(index+1)+" 个调用的 "+tool+"."+field+"。";
        return {reason,true,Json::Object{{"no_side_effects",true},{"batchRejected",true},
            {"skippedForSibling",position!=index},{"invalidCall",double(index+1)},{"invalidTool",tool},{"field",field}}};
    }
};

// Normalize only the native session schema, after provider history has been
// saved and before fingerprinting, authorization and dispatch. Never rewrite
// a script, infer a directory, or change the lifetime of the process.
inline std::optional<Issue> normalize_session(Json& args,const Json& schema,std::string_view tool,bool& changed) {
    const auto* props=schema.find("properties");
    if(!props || !args.is_object() || !props->find("yield_time_ms"))return {};
    if(tool=="exec_command" && props->find("cmd") && props->find("workdir")) {
        for(const auto& [alias,key]:{std::pair{"command","cmd"},std::pair{"cwd","workdir"}}) {
            if(!args.find(alias) || props->find(alias))continue;
            if(args.find(key))return Issue{alias,std::string("不能与 ")+key+" 同时传入"};
            auto field=args.as_object().extract(alias);
            field.key()=key;
            args.as_object().insert(std::move(field));
            changed=true;
        }
    }
    const auto* ms=args.find("yield_time_ms");
    const auto* max_ms=props->at("yield_time_ms").find("maximum");
    if(ms && max_ms && max_ms->is_number() && max_ms->as_number()==30000 &&
       matches(*ms,"integer") && ms->as_number()>30000) {
        args["yield_time_ms"]=30000;
        changed=true;
    }
    return {};
}

inline std::optional<Rejection> preflight(std::vector<ToolCall>& calls,const std::vector<ModelTool>& tools) {
    for(std::size_t i=0;i<calls.size();++i) {
        auto& call=calls[i];
        const auto& name=call.name;
        if (name!="write_file" && name!="edit_file" && name!="apply_patch" && name!="read_file" &&
            name!="exec_command" && name!="write_stdin" && name!="verify_file" && name!="Ratkin" &&
            name!="browser_preview" && name!="read_document" && name!="read_harness_skill" && name!="work_more_tools") continue;
        const auto found=std::find_if(tools.begin(),tools.end(),[&](const auto& t){return t.name==name;});
        if(found==tools.end())continue;
        const auto* extra=found->parameters.find("additionalProperties");
        if (!extra || !extra->is_bool() || extra->as_bool()) continue;
        std::optional<Issue> issue;
        try {
            auto args=Json::parse(call.arguments);
            bool changed=false;
            if(name=="exec_command" || name=="write_stdin")
                issue=normalize_session(args,found->parameters,name,changed);
            if(!issue)issue=inspect(args,found->parameters,name);
            if(!issue && changed)call.arguments=args.dump();
        }
        catch(const std::runtime_error&) { issue=Issue{"arguments","需要完整 JSON 对象"}; }
        if(issue) return Rejection{i,name,issue->field,"invalid_tool_arguments: "+name+" 参数 "+issue->field+
            " "+issue->reason+"。本批调用均未执行。"+suggestion(name)};
    }
    return {};
}
} // namespace dimension::work_arguments
