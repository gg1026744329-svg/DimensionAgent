#pragma once
// A terminal receipt is evidence only for a command we can identify.
// These helpers never evaluate shell syntax or authorize an operation.
#include <algorithm>
#include <string>
#include <string_view>
#include <vector>
#include "dimension/json.hpp"

namespace dimension::check_identity {
using View=std::string_view;
inline bool package(View id) {
    return id=="test" || id=="lint" || id=="typecheck" || id=="check" || id=="build" || id=="verify";
}
inline std::string field(const Json& value,const char* key) {
    const auto* v=value.find(key);
    return v && v->is_string()?v->as_string():std::string{};
}
inline std::string directory(std::string path) {
    std::replace(path.begin(),path.end(),'\\','/');
    while(path.starts_with("./"))path.erase(0,2);
    while(path.ends_with('/'))path.pop_back();
    return path.empty()?".":path;
}
inline std::string cwd(View tool,const Json& args) {
    return directory(field(args,tool=="exec_command"?"workdir":tool=="work_project_checks"?"directory":"cwd"));
}
inline std::string literal_command(View tool,const Json& args) {
    std::string cmd;
    constexpr View allowed="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_./-";
    if(tool=="sandbox_exec") {
        const auto* list=args.find("argv");
        if (!list || !list->is_array() || list->as_array().size()>12) return {};
        for(const auto& part:list->as_array()) {
            if (!part.is_string() || part.as_string().empty() || part.as_string().find_first_not_of(allowed)!=View::npos) return {};
            if(!cmd.empty())cmd+=' ';
            cmd+=part.as_string();
        }
    } else if(tool=="host_exec" || tool=="exec_command") {
        const auto raw=field(args,tool=="exec_command"?"cmd":"command");
        if(raw.size()>512)return {};
        for(size_t start=0;start<raw.size();) {
            const auto first=raw.find_first_not_of(" \t",start);
            if(first==View::npos)break;
            const auto stop=raw.find_first_of(" \t",first);
            auto word=View(raw).substr(first,stop-first);
            if(word.find_first_not_of(allowed)!=View::npos)return {};
            if(!cmd.empty())cmd+=' ';
            cmd+=word;
            start=stop;
        }
    }
    return cmd;
}
inline std::string script(View cmd) {
    for(View prefix:{"npm ","npm.cmd ","pnpm ","pnpm.cmd ","yarn ","yarn.cmd ","bun "}) {
        if(!cmd.starts_with(prefix))continue;
        cmd.remove_prefix(prefix.size());
        if(cmd.starts_with("run "))cmd.remove_prefix(4);
        else if((prefix.starts_with("npm") || prefix.starts_with("bun")) && cmd!="test")return {};
        return package(cmd)?std::string(cmd):std::string{};
    }
    if(cmd=="node --test")return "node-test";
    if(cmd=="cargo test")return "cargo-test";
    if(cmd=="cargo check")return "cargo-check";
    if(cmd=="go test ./...")return "go-test";
    if(cmd=="go vet ./...")return "go-vet";
    for(View prefix:{"python -m ","python3 -m ","py -m "})
        if(cmd.starts_with(prefix)){cmd.remove_prefix(prefix.size());break;}
    if(cmd=="pytest" || cmd=="pytest -q" || cmd=="pytest -v")return "pytest";
    if(cmd=="unittest" || cmd=="unittest discover" || cmd=="unittest -v")return "unittest";
    return {};
}
// A direct node entry matches a package script only if it is the whole
// script, uniquely named, with no pre/post steps being silently omitted.
inline bool standalone(View cmd) {
    return cmd.starts_with("node ") && cmd.size()<=512 && !cmd.starts_with("node -") && cmd.find("..")==View::npos;
}
inline std::string declared(const Json& pkg,View cmd) {
    const auto* scripts=pkg.find("scripts");
    if(!scripts || !scripts->is_object() || !standalone(cmd))return {};
    std::string found;
    for(const auto& [id,body]:scripts->as_object()) {
        if(!package(id) || !body.is_string() || body.as_string()!=cmd)continue;
        if(!found.empty() || scripts->find("pre"+id) || scripts->find("post"+id))return {};
        found=id;
    }
    return found;
}
} // namespace dimension::check_identity
