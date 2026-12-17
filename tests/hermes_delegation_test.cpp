#include "dimension/hermes_delegation.hpp"
#include <iostream>
#include <stdexcept>

using dimension::Json;
using dimension::HermesDelegation;
using E=std::vector<Json::Object>;
using O=Json::Object;
using A=Json::Array;
#define REQUIRE(x) do {if(!(x)) throw std::runtime_error("line "+std::to_string(__LINE__)+": "+#x);} while(false)
static int checks=0;
static void pass(const char* name){++checks;std::cout<<"PASS "<<name<<'\n';}
static Json spec(){return O{{"tasks",A{O{{"goal","first"}},O{{"goal","second"}}}}};}
static Json row(int i,std::string summary){return O{{"task_index",i},{"status","completed"},{"summary",summary},{"exit_reason","completed"}};}
static std::string pack(A results){return Json(O{{"results",results}}).dump();}
static std::string s(const O& o,const char* key){return o.at(key).as_string();}
int main(){
    HermesDelegation h;E e;
    h.start("a",spec(),e);REQUIRE(e.size()==2);REQUIRE(e[0].at("interactive").as_bool()==false);h.start("a",spec(),e);REQUIRE(e.size()==2);e.clear();
    Json fail=O{{"task_index",1},{"status","failed"},{"exit_reason","error"},{"error","missing dependency"},{"summary","partial diagnostic"}};
    Json good=row(0,"individual summary");good["tool_trace"]=A{O{{"tool","read_file"},{"status","ok"},{"input_summary",O{{"targets",O{{"path","source.txt"}}}}}}};
    good["model"]="worker-test";good["duration_seconds"]=1.25;
    h.end("a",pack({fail,good}),false,e);
    REQUIRE(e.size()==3);REQUIRE(s(e[0],"role")=="second"&&s(e[0],"error")=="missing dependency"&&s(e[0],"text")=="partial diagnostic");
    REQUIRE(s(e[1],"phase")=="step"&&e[1].at("step").at("target").as_string()=="source.txt");
    REQUIRE(s(e[2],"role")=="first"&&s(e[2],"text")=="individual summary"&&e[2].at("durationMs").as_number()==1250);
    REQUIRE(s(e[2],"model")=="worker-test");h.end("a",pack({good}),false,e);h.close(false,e);REQUIRE(e.size()==3);pass("reordered results, tool receipt, partial failure, replay");
    e.clear();h.start("b",spec(),e);e.clear();h.end("b",pack({row(1,"reported")}),false,e);
    REQUIRE(e.size()==2&&s(e[0],"role")=="second"&&s(e[0],"phase")=="completed"&&s(e[1],"role")=="first"&&s(e[1],"status")=="unconfirmed");pass("missing receipt stays unconfirmed");
    e.clear();h.start("c",spec(),e);e.clear();auto fractional=row(1,"bogus");fractional["task_index"]=1.3;h.end("c",pack({row(0,"first report"),row(0,"conflicting report"),fractional,row(88,"wrong recipient")}),false,e);
    REQUIRE(e.size()==2&&s(e[0],"status")=="unconfirmed"&&s(e[1],"status")=="unconfirmed");pass("ambiguous or invalid indexes never credited");
    e.clear();h.start("d",spec(),e);e.clear();auto truncated=row(1,"saved work");truncated["truncated"]=true;auto invalid=row(0,"not JSON");invalid["schema_valid"]=false;
    h.end("d",pack({truncated,invalid}),false,e);REQUIRE(e.size()==2&&s(e[0],"status")=="incomplete"&&s(e[0],"text")=="saved work"&&s(e[1],"status")=="needs_review"&&s(e[1],"text")=="not JSON");pass("budget and schema failures retain output");
    e.clear();h.start("e",spec(),e);e.clear();h.end("e","incomplete JSON",false,e);REQUIRE(e.size()==2&&s(e[0],"status")=="unconfirmed"&&s(e[1],"phase")=="settled");pass("malformed result never turns green");
    e.clear();h.start("f",spec(),e);e.clear();h.end("f",R"({"error":"invalid task"})",true,e);REQUIRE(e.size()==2&&s(e[0],"error")=="invalid task"&&s(e[1],"phase")=="failed");pass("failed batch reports reason without leaking sibling text");
    e.clear();h.start("g",spec(),e);e.clear();h.close(false,e);REQUIRE(e.size()==2&&s(e[0],"status")=="unconfirmed");pass("successful process exit does not prove child completion");
    e.clear();h.start("i",O{{"goal","legacy task"}},e);e.clear();h.close(true,e);REQUIRE(e.size()==1&&s(e[0],"status")=="cancelled");pass("interrupted process closes open child");
    e.clear();h.end("orphan",pack({row(3,"late result")}),false,e);REQUIRE(e.size()==2&&s(e[0],"phase")=="started"&&s(e[1],"text")=="late result");pass("result without start creates a matching readonly card");
    e.clear();h.start("empty",spec(),e);e.clear();auto interrupted=row(1,"partial work");interrupted["status"]="interrupted";h.end("empty",pack({row(0,"   "),interrupted}),false,e);
    REQUIRE(s(e[0],"status")=="unconfirmed"&&s(e[1],"status")=="cancelled"&&s(e[1],"text")=="partial work");pass("empty completion and interrupted result");
    std::cout<<"PASSED "<<checks<<" groups\n";
}
