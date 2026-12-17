#pragma once
#include "dimension/json.hpp"
#include <algorithm>
#include <cmath>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

namespace dimension {
// Project the batch onto individual read-only cards. task_index is the position
// in the original request, not the position in the result array.
class HermesDelegation {
    using O=Json::Object;
    struct Member { std::string id, goal; bool settled=false; };
    struct Batch { std::map<int,Member> members; bool closed=false; };
    std::map<std::string,Batch> batches;
    using Events=std::vector<O>;
    static std::string field(const Json& j,std::string_view k) {
        auto* v=j.find(k); return v&&v->is_string()?v->as_string():"";
    }
    static std::string preview(const std::string& s,std::size_t n) {
        if(s.size()<=n)return s;
        while(n&&(static_cast<unsigned char>(s[n])&0xc0)==0x80)--n;
        return s.substr(0,n)+"…";
    }
    static bool flag(const Json& j,std::string_view k,bool wanted) {
        auto* v=j.find(k);return v&&v->is_bool()&&v->as_bool()==wanted;
    }
    static int index(const Json& row) {
        auto* v=row.find("task_index");if(!v||!v->is_number())return -1;
        double n=v->as_number();return (n>=0&&n<1024&&std::floor(n)==n)?static_cast<int>(n):-1;
    }
    static O event(const Member& m,const char* phase,const char* status) {
        return {{"agentId",m.id},{"subagentId",m.id},{"role",preview(m.goal,110)},{"interactive",false},
                {"phase",phase},{"status",status}};
    }
    static Member& add(Batch& b,const std::string& key,int i,std::string goal,Events& out) {
        if(goal.empty())goal=i<0?"Hermes 委派":"Hermes 子任务 "+std::to_string(i+1);
        auto [it,created]=b.members.try_emplace(i,Member{key+":"+std::to_string(i),preview(goal,4000)});
        if(created){auto e=event(it->second,"started","running");e["prompt"]=it->second.goal;out.push_back(std::move(e));}
        return it->second;
    }
    static void finish(Member& m,const char* phase,const char* status,std::string summary,std::string diagnostic,Events& out,const Json& row={}) {
        if(m.settled)return;
        m.settled=true;
        const auto* trace=row.find("tool_trace");
        if(trace&&trace->is_array()){
            const auto& items=trace->as_array();
            const auto first=items.size()>12?items.size()-12:0;
            for(auto j=first;j<items.size();++j){
                const auto& t=items[j];auto name=field(t,"tool"),state=field(t,"status");
                if(name.empty()||(state!="ok"&&state!="error"&&state!="failed"))continue;
                std::string target;auto* data=t.find("input_summary");auto* targets=data?data->find("targets"):nullptr;
                if(targets)for(auto k:{"path","file_path","directory","url"})if(!(target=field(*targets,k)).empty())break;
                auto e=event(m,"step","running");
                e["step"]=O{{"id",m.id+"#"+std::to_string(j)},{"kind","tool_end"},{"toolName",name},{"verb",name},
                    {"target",preview(target,180)},{"status",state=="ok"?"completed":"failed"},{"isError",state!="ok"}};
                out.push_back(std::move(e));
            }
        }
        auto e=event(m,phase,status);e["text"]=preview(summary,24000);e["error"]=preview(diagnostic,4000);
        if(trace&&trace->is_array())e["toolCount"]=static_cast<double>(trace->as_array().size());
        if(auto* d=row.find("duration_seconds");d&&d->is_number()&&d->as_number()>0&&d->as_number()<1e9)e["durationMs"]=d->as_number()*1000;
        auto model=field(row,"model");if(!model.empty())e["model"]=model;
        out.push_back(std::move(e));
    }
public:
    void start(const std::string& key,const Json& args,Events& out){
        auto& b=batches[key];if(b.closed)return;
        const auto* tasks=args.find("tasks");
        if(tasks&&tasks->is_array()){
            int i=0;for(const auto& t:tasks->as_array()){if(i>=1024)break;add(b,key,i++,field(t,"goal"),out);}
        }else if(auto goal=field(args,"goal");!goal.empty())add(b,key,0,goal,out);
    }
    void end(const std::string& key,const std::string& raw,bool toolError,Events& out){
        auto& b=batches[key];if(b.closed)return;b.closed=true;
        Json payload;try{payload=Json::parse(raw);}catch(const std::runtime_error&){}
        auto* results=payload.find("results");
        const bool declared=!b.members.empty();
        if(results&&results->is_array()){
            std::map<int,int> counts;
            for(const auto& row:results->as_array())++counts[index(row)];
            for(const auto& row:results->as_array()){
                const int i=index(row);
                if(i<0||counts[i]!=1||(declared&&!b.members.contains(i)))continue;
                auto& m=add(b,key,i,"",out);
                auto summary=field(row,"summary"),error=field(row,"error"),st=field(row,"status"),reason=field(row,"exit_reason");
                if(st=="interrupted"||st=="cancelled"||reason=="interrupted")
                    finish(m,"failed","cancelled",summary,error.empty()?"Hermes 报告子任务已中断。":error,out,row);
                else if(st=="failed"||st=="error"||st=="timeout"||reason=="error"||!error.empty())
                    finish(m,"failed","errored",summary==error?"":summary,error.empty()?(summary.empty()?"Hermes 报告子任务失败。":summary):error,out,row);
                else if(reason=="max_iterations"||flag(row,"truncated",true))
                    finish(m,"settled","incomplete",summary,"子任务已用完本轮预算，保留了已有结果。",out,row);
                else if(flag(row,"schema_valid",false))
                    finish(m,"settled","needs_review",summary,"返回内容未通过本次要求的格式校验。",out,row);
                else if(st=="completed"&&(reason.empty()||reason=="completed")&&summary.find_first_not_of(" \r\n\t")!=std::string::npos&&summary!="(empty)")
                    finish(m,"completed","completed",summary,"",out,row);
                else finish(m,"settled","unconfirmed",summary,"未收到可确认完成的成员回执。",out,row);
            }
        }
        auto diagnostic=field(payload,"error");
        if(diagnostic.empty()&&toolError&&!raw.empty()&&!payload.is_object())diagnostic=preview(raw,1600);
        if(b.members.empty())add(b,key,-1,"",out);
        for(auto& [_,m]:b.members)if(!m.settled){
            if(toolError||!diagnostic.empty())finish(m,"failed","errored","",diagnostic.empty()?"Hermes 未能执行这次委派。":diagnostic,out);
            else finish(m,"settled","unconfirmed","","缺少与该子任务对应的有效回执。",out);
        }
    }
    void close(bool cancelled,Events& out){
        for(auto& [_,b]:batches){
            for(auto& [i,m]:b.members)if(!m.settled)
                finish(m,cancelled?"failed":"settled",cancelled?"cancelled":"unconfirmed","",
                    cancelled?"主任务已取消，未收到该子任务的最终回执。":"主会话已结束，未收到该子任务的最终回执。",out);
            b.closed=true;
        }
    }
};
}
