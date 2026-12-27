#pragma once
#include "work_check_identity.hpp"
#include <charconv>
#include <initializer_list>
#include <utility>

// Identify narrow, explicit requests and positive claims in native Work.
// This is only a consistency check. No inferred intent is run as a command.
// User turns are separate from tool results, agent prose and imported files.
namespace dimension::check_requirements {
using View=std::string_view;
inline bool any(View s,std::initializer_list<View> phrases) {
    for(auto phrase:phrases)if(s.find(phrase)!=View::npos)return true;
    return false;
}
inline bool word(View s,View token) {
    constexpr View chars="0123456789abcdefghijklmnopqrstuvwxyz_-./\\";
    for(auto i=s.find(token);i!=View::npos;i=s.find(token,i+token.size())) {
        if(i>0 && chars.find(s[i-1])!=View::npos)continue;
        const auto j=i+token.size();
        if(j==s.size() || chars.find(s[j])==View::npos ||
            (s[j]=='.' && (j+1==s.size() || s[j+1]==' ')))return true;
    }
    return false;
}
// A runner may split discovery across Python roots or Windows argv batches.
// Only its structured group ids can be combined, never arbitrary prefixes.
struct Group {
    View family;
    unsigned index=0,total=0;
    static Group parse(View id) {
        for(View family:{"unittest","node-test"}) {
            if(!id.starts_with(family))continue;
            auto part=id.substr(family.size());
            if(!part.starts_with('-'))return {};
            const auto sep=part.find("-of-");
            if(sep==View::npos || sep<2)return {};
            const auto number=[](View s,unsigned& n) {
                if(s.empty() || s.front()=='0' || s.size()>8)return false;
                const auto end=s.data()+s.size();
                const auto result=std::from_chars(s.data(),end,n);
                return result.ec==std::errc{} && result.ptr==end;
            };
            Group g{family};
            if(number(part.substr(1,sep-1),g.index) && number(part.substr(sep+4),g.total) &&
                    g.index<=g.total && g.total>=2)return g;
        }
        return {};
    }
};
inline View canonical(View id) {
    const auto g=Group::parse(id);
    return g.total?g.family:id;
}
inline bool suite(View id) {
    return id=="test" || id=="pytest" || id=="jest" || id=="ctest" || id=="cargo-test" || id=="go-test" ||
           id=="unittest" || id=="node-test" || Group::parse(id).total!=0;
}
struct Item {
    std::string id,dir;
    bool matches(View key,View where) const {
        if (id=="tests"?!suite(key):id!=canonical(key))return false;
        if (dir.empty()) return true;
        return dir.size()==where.size() && std::equal(dir.begin(),dir.end(),where.begin(),[](char a,char b){
            return a==(b>='A' && b<='Z'?char(b+'a'-'A'):b);
        });
    }
};
inline std::string path_token(View s) {
    constexpr View allowed="0123456789abcdefghijklmnopqrstuvwxyz_./-\\";
    if(s.size()>1 && s.ends_with('.'))s.remove_suffix(1);
    if(s.empty() || s.find_first_not_of(allowed)!=View::npos || s.size()>160 ||
        s.starts_with('/') || s.starts_with('\\') || s.find("..")!=View::npos)return {};
    return check_identity::directory(std::string(s));
}
// A timing after "passed in" never scopes the proof to a subproject.
// Keep explicit directory= and "foo directory" valid, even for numeric names.
inline bool non_directory(View token) {
    if (token.size()>1 && token.ends_with('.'))token.remove_suffix(1);
    if (token.empty())return true;
    for(View word:{"the","this","a","both","all","parallel","current","order","project","npm","test","lint",
                   "ci","sequence","isolation","total","under","about","less","just","around","approximately",
                   "seconds","milliseconds","minutes","package.json","readme.md"})if(token==word)return true;
    // "Fix it in src/main.cpp and run tests" names the source, not
    // the working directory. Dotted directories can be named explicitly.
    const auto leaf=token.substr(token.find_last_of("/\\")+1);
    const auto dot=leaf.find_last_of('.');
    if(dot!=View::npos && dot>0 && dot+1<leaf.size())return true;
    const auto n=token.find_first_not_of("0123456789.");
    if(n==0 || token=="." || token=="./")return false;
    if(n==View::npos)return true;
    const auto unit=token.substr(n);
    for(View name:{"s","ms","us","sec","secs","min","mins","h","m","seconds","second","minutes","minute"})
        if(unit==name)return true;
    return false;
}
inline std::string location(View s) {
    if(any(s,{"根目录","project root","repo root"}))return ".";
    constexpr View chars="0123456789abcdefghijklmnopqrstuvwxyz_./-\\";
    for(View suffix:{"目录"," 文件夹"," directory"}) {
        auto end=s.find(suffix);
        if(end==s.npos)continue;
        while(end>0 && s[end-1]==' ')--end;
        if(!end)continue;
        const auto start=s.find_last_not_of(chars,end-1)+1;
        const auto token=s.substr(start,end-start);
        if(token!="the" && token!="this" && token!="current" && token!="same" && !token.empty())
            return path_token(token);
    }
    for(View key:{"directory=","cwd=","workdir="," in ","在"}) {
        for(auto pos=s.find(key);pos!=s.npos;pos=s.find(key,pos+key.size())) {
            auto i=s.find_first_not_of(" ",pos+key.size());
            if(i==s.npos)continue;
            auto n=s.find_first_not_of(chars,i);
            auto token=s.substr(i,n-i);
            if((key==" in " || key=="在") && non_directory(token))continue;
            if(key=="在") {
                // Bind a bare path only to an adjacent check verb. A remote
                // verb in the rest of the sentence can refer to another task.
                if(n==s.npos)continue;
                auto rest=s.substr(n);
                const auto trim=[&] {rest.remove_prefix(std::min(rest.size(),rest.find_first_not_of(" \t")));};
                trim();
                for(View link:{"里面","中","里","下"})if(rest.starts_with(link)){rest.remove_prefix(link.size());break;}
                trim();
                for(View prefix:{"实际","先","再","重新"})if(rest.starts_with(prefix)){rest.remove_prefix(prefix.size());break;}
                trim();
                if(!rest.starts_with("运行") && !rest.starts_with("执行") && !rest.starts_with("跑") &&
                    !rest.starts_with("重跑"))continue;
            }
            if(auto path=path_token(token);!path.empty())return path;
        }
    }
    return {};
}
inline std::vector<std::string> names(View s) {
    std::vector<std::string> out;
    if(word(s,"go test"))out.emplace_back("go-test");
    else if(word(s,"cargo test"))out.emplace_back("cargo-test");
    else if(word(s,"node --test"))out.emplace_back("node-test");
    else if(word(s,"test"))out.emplace_back("test");
    for(View key:{"pytest","unittest","jest","ctest","lint","typecheck","node-test","go-test","cargo-test"})
        if(word(s,key))out.emplace_back(key);
    if(word(s,"cargo check"))out.emplace_back("cargo-check");
    if(word(s,"go vet"))out.emplace_back("go-vet");
    // In English, check, build and verify are often verbs rather than scripts.
    for(std::string key:{"check","build","verify"})
        if(word(s,key) && (any(s,{"run "+key,"id="+key,"项目的 "+key,"项目 "+key,key+" 脚本",key+" 命令",
            "和 "+key,"、"+key,"执行 "+key,"跑 "+key,"and "+key}) || (key=="build" && word(s,"build passed"))))
            out.push_back(key);
    if(any(s,{"类型检查","类型检测"}) && !word(s,"typecheck"))out.emplace_back("typecheck");
    if(any(s,{"项目测试","单元测试","全量测试","测试全部","测试全","运行测试","执行测试","跑测试","测试通过",
              "测试已通过","测试都通过","测试均通过","测试也通过","项目的测试","所有测试","跑完测试","个测试","项测试",
              "不测试","不用测试","不要测试","无需测试","测试未执行","测试没跑","测试无法","测试未跑", "测试不用","测试先不","测试暂不","测试取消",
              "任何测试","这些测试","全部测试","测试不要","测试别","测试不跑","测试跑","测试都跑","测试也跑","测试全跑",
              "一遍测试","一下测试","一次测试","跳过测试","跳过了测试","测试成功","测试全部成功","测试均成功","测试都成功"}) ||
       word(s,"tests") || s=="测试") {
        if(std::none_of(out.begin(),out.end(),[](const auto& id){return suite(id);}))out.emplace_back("tests");
    }
    return out;
}
inline bool require_instead_of_skip(View s) {
    return any(s,{"不要跳过","别跳过","禁止跳过","不能跳过","不可跳过","不许跳过",
                  "do not skip","don't skip","never skip","must not skip"});
}
inline bool negation(View s) {
    if(require_instead_of_skip(s))return false;
    return any(s,{"禁止运行","禁止执行","禁止跑","不许运行","不许执行","不许跑","不能运行","不能执行",
       "不得运行","不得执行","不必运行","不必执行","不执行","不运行","不要运行","不用运行","别运行","不用执行","不要执行","别执行","别跑","不要跑","不用跑","不跑","跳过",
       "不需要跑","不要测试","不测试","无需测试","无需运行","不需要运行","不需要执行","无需执行","无需跑","取消","暂不","先不","不用测","不必跑",
        "do not run","don't run","don't execute","do not execute","no need to run","without running","skip ","cancel ",
       "never run","never execute","must not run","must not execute","do not perform","don't perform"});
}
inline bool intent(View s) {
    if(require_instead_of_skip(s))return true;
    return any(s,{"执行","运行","跑通","跑一下","跑一次","跑完","跑项目","跑测试","跑一遍","跑 ","复测","重跑",
       "跑起来","确保通过","通过再交付","通过后提交","run ","run:","execute ","rerun ","make sure ","must pass","check that "});
}
inline bool historical(View s) {
    return any(s,{"原文","旧日志","日志里","日志中","原封不动","示例","例子","上次","之前","此前","昨天","过去",
       "文档中","文档里","历史","记载","假设","例如","举例","翻译","字样","解释一下","如何运行","怎么运行","如何执行","怎么执行","解释这段","日志：",
       "quoted","example:","yesterday","previously","earlier ","last run","how to run","documentation says","log says","translate "});
}
inline bool passed(View s) {
    if(negation(s) || any(s,{"没有","未通过","没通过","未运行","未实际","没有跑","未执行","无法","失败","部分通过",
       "尚未","未能","未跑","待确认","请执行","请运行","建议","可运行","再运行","待通过","通过后","通过时",
       "not ","didn't ","no test","failed","couldn't ","will ","should ","would ","expected ","if ","recommend ","please run"}))return false;
    return any(s,{"通过","全绿","已成功","全部成功","测试成功","已跑通","已运行","已执行","✅","✔","✓"," passed","passed "," succeeded","successful"," pass."," passing"});
}

// Preserve list syntax and code-formatted command names, but ignore code
// fences, quoted examples, questions and reported text from earlier turns.
template<class F> inline void clauses(std::string text,F apply) {
    if(text.size()>131072)return;
    bool fence=false,quote=false;
    std::string row;
    const auto flush=[&](bool question=false) {
        const auto first=row.find_first_not_of(" \t");
        if(!question && first!=row.npos && row[first]!='>' && row.size()-first<=2048) {
            View s=View(row).substr(first,row.find_last_not_of(" \t")-first+1);
            if(!historical(s))apply(s);
        }
        row.clear();
    };
    View tail=text;
    while(!tail.empty()) {
        if(tail.starts_with("\x60\x60\x60")){flush();fence=!fence;tail.remove_prefix(3);continue;}
        if(fence){tail.remove_prefix(1);continue;}
        if(tail.starts_with("“") || tail.starts_with("「") || tail.starts_with("『")){
            quote=true;tail.remove_prefix(3);continue;
        }
        if(tail.starts_with("”") || tail.starts_with("」") || tail.starts_with("』")){
            quote=false;tail.remove_prefix(3);continue;
        }
        if(tail.front()=='"'){quote=!quote;tail.remove_prefix(1);continue;}
        if(View("\r\n;!?").find(tail.front())!=View::npos || tail.starts_with(". ") ||
           tail.starts_with("。") || tail.starts_with("！") || tail.starts_with("？") || tail.starts_with("；")){
            flush(tail.front()=='?' || tail.starts_with("？"));quote=false;
            tail.remove_prefix(static_cast<unsigned char>(tail.front())<128?1:3);continue;
        }
        if(tail.starts_with("但") || tail.starts_with("而是") || tail.starts_with(" but ") || tail.starts_with(" BUT "))flush();
        auto ch=tail.front();tail.remove_prefix(1);
        if(!quote)row+=(ch=='\x60' || ch=='*')?' ':ch>='A' && ch<='Z'?char(ch+'a'-'A'):ch;
    }
    flush();
}
struct Rules {
    std::vector<Item> requested,waived,claims;
    bool reports_block=false;
    static void add(std::vector<Item>& to,const Item& item) {
        if(to.size()>=64)return;
        for(const auto& old:to)if(old.id==item.id && old.dir==item.dir)return;
        to.push_back(item);
    }
    static bool covers(const Item& old,const Item& item) {
        return (old.dir.empty() || item.dir.empty() || old.dir==item.dir) &&
               (old.id==item.id || (item.id=="tests" && suite(old.id)) || (old.id=="tests" && suite(item.id)));
    }
    void user(std::string text) {
        clauses(std::move(text),[&](View line) {
            // A negative instruction in one clause does not cancel checks
            // explicitly requested in another. Include comma-delimited lists.
            // Conditional suggestions and requests for instructions must
            // never become permission or an obligation to run commands.
            if(any(line,{"等我","待我","等确认","先问我","任选"," 或 ","是否需要","如何","只给出","测试的命令","测试的说明",
                         "测试说明","测试方式","怎么跑","if possible","if available"," or ","how do i ","explain ",
                         "command to run","i will run","i'll run","after my approval","wait for "}))return;
            bool previous=false,skip=false;
            auto dir=location(line);
            while(!line.empty()) {
                size_t n=0;
                while(n<line.size() && line[n]!=',' && !line.substr(n).starts_with("，"))++n;
                auto part=line.substr(0,n);
                part.remove_prefix(std::min(part.size(),part.find_first_not_of(" \t")));
                const bool cancel=negation(part);
                // A command in usage instructions is a subject, not a
                // request. A separate explicit action still takes effect.
                const bool instructions=any(part,{"测试的步骤","测试步骤","运行哪些","执行哪些","需要执行什么","应该运行什么",
                    "哪些测试要","需要跑哪些","命令是什么","instructions for","to the instructions","to the readme",
                    "how can i ","what should i run","which tests","show me the command","document the command"});
                if(!cancel && instructions)previous=false;
                const bool action=!instructions && intent(part);
                const auto mentioned=instructions && !cancel?std::vector<std::string>{}:names(part);
                if(cancel || action){previous=true;skip=cancel;}
                else if(previous) {
                    // Only inherit the verb for a list of names. A later
                    // observation about test does not withdraw it with lint.
                    auto head=part;
                    if(head.starts_with("and "))head.remove_prefix(4);
                    const auto space=head.find_first_of(" \t");
                    previous=!mentioned.empty() && !names(head.substr(0,space)).empty();
                    if(head.starts_with("build") || head.starts_with("verify") || head.starts_with("check"))
                        previous=!mentioned.empty();
                }
                if(previous && !any(part,{"让用户","你可以","我来跑","我自己","是否","可选","optional ","if available","if possible","如果有","有条件","如有","可以不"})) {
                    const auto scope=location(part);
                    for(const auto& id:mentioned) {
                        Item item{id,scope.empty()?dir:scope};
                        auto& active=skip?waived:requested;
                        auto& remove=skip?requested:waived;
                        std::erase_if(remove,[&](const Item& old){return covers(old,item);});
                        add(active,item);
                    }
                }
                if(n==line.size())break;
                line.remove_prefix(n+(line[n]==','?1:3));
            }
        });
    }
    void summary(std::string text) {
        clauses(std::move(text),[&](View line) {
            if(any(line,{"失败","无法","未完成","未通过","未执行","未能","未运行","没跑","受阻","权限不足",
                         "没有运行","没有执行","failed","unable to","not run","not executed","could not","blocked","did not run"}))
                reports_block=true;
            if(passed(line)) {
                for(const auto& id:names(line))add(claims,{id,location(line)});
            } else {
                // “test passed, lint not run” describes two different results.
                while(!line.empty()) {
                    size_t n=0;
                    while(n<line.size() && line[n]!=',' && !line.substr(n).starts_with("，"))++n;
                    const auto part=line.substr(0,n);
                    if(passed(part))for(const auto& id:names(part))add(claims,{id,location(part)});
                    if(n==line.size())break;
                    line.remove_prefix(n+(line[n]==','?1:3));
                }
            }
        });
    }
    bool cancelled(View id,View dir) const {
        for(const auto& item:waived)if(item.matches(id,dir))return true;
        return false;
    }
};
} // namespace dimension::check_requirements
