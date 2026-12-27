#pragma once
#include "dimension/json.hpp"
#include <algorithm>
#include <charconv>
#include <cmath>
#include <map>
#include <set>
#include <stdexcept>
#include <string_view>

namespace dimension::document_review {
using View=std::string_view;

inline View trim(View s) {
    const auto start=s.find_first_not_of(" \t");
    if (start==s.npos) return {};
    return s.substr(start,s.find_last_not_of(" \t")-start+1);
}

// Only return short, structured identifiers to the model. No free text,
// untrusted formulae or suggestions from the documents enter a receipt.
inline bool identifier(View s) {
    return !s.empty() && s.size()<=32 &&
        s.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")==s.npos;
}
inline bool label(View s) {
    return s.size()>=2 && s.size()<=12 && ((s.front()>='A' && s.front()<='Z') || s.front()=='#') &&
        s[1]!='0' && s.find_first_not_of("0123456789",1)==s.npos;
}
inline const Json* first(const Json& obj,std::initializer_list<View> fields) {
    for (View field:fields) if (auto* v=obj.find(field)) return v;
    return nullptr;
}

struct Index {
    struct Entry { int side=0; View id; };
    std::map<View,Entry> refs;
    std::set<View> ids;
    bool build(const Json& root) {
        unsigned groups=0;
        for (const auto& [group,rows]:root.as_object()) {
            const int side=group=="accepted" || group=="rows" || group=="included" || group=="selected" ||
                group=="计入" ? 1 : group=="issues" || group=="rejected" || group=="excluded" ||
                group=="排除" || group=="异常" ? 2 : 0;
            if (!side) continue;
            if ((groups&side) || !rows.is_array()) return false;
            groups|=side;
            for (const auto& row:rows.as_array()) {
                auto* key=first(row,{"id","key","编号","标识"});
                auto* sources=first(row,{"sources","refs","citations","sourceRows","引用","来源","出处"});
                if (!key || !key->is_string() || !sources || !sources->is_array()) return false;
                const auto& id=key->as_string();
                ids.insert(id);
                for (const auto& v:sources->as_array()) {
                    if (!v.is_string() || !label(v.as_string())) continue;
                    auto& entry=refs[v.as_string()];
                    if (!entry.side) entry.id=id;
                    else if (entry.id!=id) entry.id={};
                    entry.side|=side;
                }
            }
        }
        return groups==3 && !refs.empty();
    }

    // Parse a whole explicit list before inferring anything. A shared lookup
    // row, a business id or an unknown token cannot establish a conflict.
    void list(View text,int side,int line,Json::Array& found) const {
        Json::Array conflicts;
        while (!text.empty()) {
            text=trim(text);
            const auto end=text.find_first_not_of("#ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
            auto token=text.substr(0,end);
            if (!label(token)) return;
            auto pos=refs.find(token);
            if (pos==refs.end() || ids.contains(token)) return;
            const auto& entry=pos->second;
            if (!(entry.side&side) && found.size()+conflicts.size()<6) {
                Json::Object item{{"line",line},{"source",std::string(token)},
                    {"inText",side==1?"计入":"排除"},{"inData",side==1?"排除":"计入"}};
                if (identifier(entry.id)) item["id"]=std::string(entry.id);
                conflicts.emplace_back(std::move(item));
            }
            if (end==text.npos) break;
            text=trim(text.substr(end));
            if (text.starts_with("、") || text.starts_with("，")) text.remove_prefix(3);
            else if (text.starts_with(',')) text.remove_prefix(1);
            else return;
            if (text.empty()) return;
        }
        for (auto& item:conflicts) found.emplace_back(std::move(item));
    }
};

inline int direction(View field) {
    for (View name:{"计入","已计入","计入批次","计入来源","计入记录","计入扣减","纳入","Included rows","Accepted rows"})
        if (field==name) return 1;
    for (View name:{"排除","已排除","排除批次","排除来源","排除记录","不计入","未计入","Excluded rows","Rejected rows"})
        if (field==name) return 2;
    return 0;
}

inline void inspect_line(const Json& data,const Index& index,View text,int line,Json::Array& found) {
    if (text.starts_with("- ") || text.starts_with("* ")) text=trim(text.substr(2));
    const auto colon=std::min(text.find(':'),text.find("："));
    if (colon!=text.npos) {
        const auto key=trim(text.substr(0,colon));
        const auto value=trim(text.substr(colon+(text[colon]==':'?1:3)));
        if (const int side=direction(key)) index.list(value,side,line,found);
        // Require an exact key and an unqualified, exact integer. Skip units,
        // ranges, approximate values, conversions and floating-point totals.
        else if (identifier(key) && !value.empty() && value.size()<=17) {
            const auto* expected=data.find(key);
            long long n{};
            const auto [ptr,ec]=std::from_chars(value.data(),value.data()+value.size(),n);
            if (expected && expected->is_number() && ec==std::errc{} && ptr==value.data()+value.size() &&
                std::abs(expected->as_number())<9007199254740992.0 && std::trunc(expected->as_number())==expected->as_number() &&
                std::abs(static_cast<double>(n))<9007199254740992.0 && static_cast<double>(n)!=expected->as_number())
                found.emplace_back(Json::Object{{"line",line},{"field",std::string(key)},
                    {"inText",static_cast<double>(n)},{"inData",*expected}});
        }
    }
    // A counted clause, e.g. "3 条计入（A2、A4、A9）". Check the complete
    // predicate, including negation, rather than substring matching.
    for (std::size_t start=0;found.size()<6;) {
        const auto open=std::min(text.find('(',start),text.find("（",start));
        if (open==text.npos) break;
        const bool wide=text[open]!='(';
        start=open+(wide?3:1);
        auto prefix=trim(text.substr(0,open));
        const auto unit=prefix.rfind("条");
        if (unit==prefix.npos) continue;
        const int side=direction(trim(prefix.substr(unit+3)));
        if (!side) continue;
        prefix=trim(prefix.substr(0,unit));
        const auto before=prefix.find_last_not_of("0123456789");
        if (before+1==prefix.size()) continue;
        if (before!=prefix.npos) {
            const auto lead=trim(prefix.substr(0,before+1));
            if (!lead.ends_with("：") && !lead.ends_with(':') && !lead.ends_with("，") && !lead.ends_with("；")) continue;
        }
        const auto close=text.find(wide?"）":")",start);
        if (close==text.npos) break;
        index.list(text.substr(start,close-start),side,line,found);
        start=close+(wide?3:1);
    }
}

inline Json::Array compare(View json,View text) {
    Json::Array found;
    if (json.empty() || text.empty() || json.size()>262144 || text.size()>262144) return found;
    if (json.starts_with("\xef\xbb\xbf")) json.remove_prefix(3);
    if (text.starts_with("\xef\xbb\xbf")) text.remove_prefix(3);
    Json data;
    try { data=Json::parse(json); } catch (const std::runtime_error&) { return found; }
    Index index;
    if (!data.is_object() || !index.build(data)) return found;
    int line=0;
    View fence;
    bool example=false;
    while (!text.empty() && found.size()<6) {
        ++line;
        const auto end=text.find_first_of("\r\n");
        const auto raw=text.substr(0,end);
        if (end==text.npos) text={};
        else text.remove_prefix(end+1+(text[end]=='\r' && end+1<text.size() && text[end+1]=='\n'));
        auto s=trim(raw);
        if (!fence.empty()) {
            if (s.starts_with(fence) && s.find_first_not_of(fence.front())==s.npos) fence={};
            continue;
        }
        if (s.starts_with("\x60\x60\x60") || s.starts_with("~~~")) {
            fence=s.substr(0,s.find_first_not_of(s.front()));
            continue;
        }
        if (s.starts_with('#')) {
            example=false;
            for (View word:{"示例","旧稿","草稿","历史","示意","举例","Example","Previous","Draft"})
                if (s.find(word)!=s.npos) example=true;
        }
        if (example || s.empty() || s.size()>4096 || raw.starts_with("    ") || raw.starts_with('\t') ||
            s.starts_with('>') || s.starts_with('<') || s.find('\x60')!=s.npos) continue;
        inspect_line(data,index,s,line,found);
    }
    return found;
}
} // namespace dimension::document_review
