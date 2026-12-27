#pragma once

#include <array>
#include <charconv>
#include <string>
#include <string_view>
#include "dimension/json.hpp"

namespace dimension {
// Some programs exit zero even with no executed tests. Require the complete
// runner summary in runner order and a reconciled count. Individual skip
// markers, unrelated diagnostics and incomplete output are not a verdict.
struct TestRunSummary {
    using View=std::string_view;
    unsigned reports=0;
    bool ran=false,failed=false;
    static bool count(View text,unsigned& out) {
        if(text.empty() || text.size()>9)return false;
        const auto end=text.data()+text.size();
        const auto result=std::from_chars(text.data(),end,out);
        return result.ec==std::errc{} && result.ptr==end;
    }
    static bool duration(View s) {
        if(!s.ends_with('s'))return false;
        s.remove_suffix(1);
        const auto dot=s.find('.');
        return !s.empty() && dot!=0 && dot!=s.size()-1 && s.find_first_not_of("0123456789.")==View::npos &&
            (dot==View::npos || s.find('.',dot+1)==View::npos);
    }
    // Match only complete, reconciled unittest output. An isolated "OK",
    // "skipped" or "Ran N tests" in the program's own log has no meaning.
    struct Unittest {
        unsigned total=0;
        bool separator=false,waiting=false;
        void line(View s,TestRunSummary& out) {
            if(waiting && s.empty())return;
            if(waiting) {
                waiting=false;
                unsigned skipped=0;
                constexpr View label="OK (skipped=";
                if(s=="OK" || (s.starts_with(label) && s.ends_with(')') &&
                   count(s.substr(label.size(),s.size()-label.size()-1),skipped) && skipped<=total)) {
                    ++out.reports;
                    out.ran|=total>skipped;
                } else if(s.starts_with("FAILED (") && s.ends_with(')'))out.failed=true;
            }
            if(separator && s.starts_with("Ran ")) {
                auto rest=s.substr(4);
                const auto n=rest.find(' ');
                if(n!=View::npos && count(rest.substr(0,n),total)) {
                    rest.remove_prefix(n);
                    const View marker=total==1?" test in ":" tests in ";
                    waiting=rest.starts_with(marker) && duration(rest.substr(marker.size()));
                }
            }
            separator=s.size()==70 && s.find_first_not_of('-')==View::npos;
        }
    };
    // pytest -q reports a single final aggregate, unlike individual SKIP lines.
    static bool skipped_pytest(View line) {
        const auto start=line.find_first_not_of("= ");
        if(start==View::npos)return false;
        line=line.substr(start,line.find_last_not_of("= ")-start+1);
        const auto split=line.find(" in ");
        if(split==View::npos || !duration(line.substr(split+4)))return false;
        auto part=line.substr(0,split);
        bool skipped=false;
        while(!part.empty()) {
            const auto comma=part.find(", ");
            const auto field=part.substr(0,comma);
            const auto n=field.find(' ');
            unsigned amount=0;
            if(n==View::npos || !count(field.substr(0,n),amount) || !amount)return false;
            const auto name=field.substr(n+1);
            if(name=="skipped")skipped=true;
            else if(name!="warning" && name!="warnings" && name!="deselected")return false;
            if(comma==View::npos)break;
            part.remove_prefix(comma+2);
        }
        return skipped;
    }
    void scan(View text) {
        Unittest unittest;
        static constexpr std::array<View,7> keys{"tests ","suites ","pass ","fail ","cancelled ","skipped ","todo "};
        std::array<unsigned,7> numbers{};
        size_t index=0;
        View marker;
        while(!text.empty()) {
            const auto n=text.find('\n');
            auto line=text.substr(0,n);
            text=n==text.npos?View{}:text.substr(n+1);
            if(line.ends_with('\r'))line.remove_suffix(1);
            unittest.line(line,*this);
            if(line.find(" skipped")!=View::npos && skipped_pytest(line))++reports;
            const View prefix=line.starts_with("# ")?"# ":line.starts_with("ℹ ")?"ℹ ":"";
            if(prefix.empty()){index=0;continue;}
            line.remove_prefix(prefix.size());
            if(line.starts_with(keys[0])){index=0;marker=prefix;}
            if(marker!=prefix || !line.starts_with(keys[index]) || !count(line.substr(keys[index].size()),numbers[index])) {
                index=0;continue;
            }
            if(++index!=keys.size())continue;
            index=0;
            const auto [total,suites,pass,fail,cancelled,skipped,todo]=numbers;
            if(total!=static_cast<unsigned long long>(pass)+fail+cancelled+skipped+todo)continue;
            ++reports;
            ran|=pass>0;
            failed|=fail>0 || cancelled>0;
        }
    }
    explicit TestRunSummary(const Json& output) {
        for(const auto* key:{"stdout","stderr","output"}) {
            if(const auto* field=output.find(key);field && field->is_string())scan(field->as_string());
        }
    }
    bool invalid() const {return failed || (reports && !ran);}
    bool reject(Json::Object& result) const {
        if (!invalid())return false;
        if(result.contains("ok"))result["ok"]=false;
        result["emptySuite"]=!ran && !failed;
        result["failureSummary"]=reason();
        return true;
    }
    std::string reason() const {
        return failed ? "测试汇总仍有失败或取消的用例。请查明原因并复测。" :
            "命令退出码为 0，但测试汇总没有任何通过的用例。请核实测试入口和跳过条件，再运行实际测试。";
    }
};
} // namespace dimension
