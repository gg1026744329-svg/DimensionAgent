#pragma once
// Declarative, self-contained HTML output for Work. No evaluation, file
// access, network dependencies, or unescaped markup from the model.
#include "dimension/json.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <locale>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace dimension::work_report {
using Object=Json::Object;
using Array=Json::Array;
using Amount=std::int64_t;
struct Rendered { std::string html; Json summary; };

inline Json schema() {
    const Json text=Object{{"type","string"}};
    const auto list=[](const Json& item,int count) {
        return Object{{"type","array"},{"items",item},{"minItems",1},{"maxItems",count}};
    };
    const auto record=[](Object fields,Array fields_required) {
        return Object{{"type","object"},{"properties",std::move(fields)},{"required",std::move(fields_required)},{"additionalProperties",false}};
    };
    const auto choice=[](Array values){return Object{{"type","string"},{"enum",std::move(values)}};};
    const Json boolean=Object{{"type","boolean"}};
    const auto values=list(Object{{"type","number"},{"minimum",-1000000000},{"maximum",1000000000}},5);
    const auto row=record({{"label",text},{"values",values}},{"label","values"});
    const auto rate=record({{"label",text},{"numerator",text},{"denominator",text},
        {"digits",Object{{"type","integer"},{"minimum",0},{"maximum",2}}}},{"label","numerator","denominator"});
    return record({{"title",text},{"subtitle",text},{"category",text},{"columns",list(text,5)},
        {"rows",list(row,80)},{"totals",boolean},{"combine",boolean},{"ratio",rate},
        {"sort",choice({"input","desc","asc"})},{"highlight",text},
        {"source",text},{"note",text},{"insight",text},{"theme",choice({"pine","ocean","clay"})},
        {"language",choice({"zh","en"})}},{"title","category","columns","rows"});
}

inline std::string escape(std::string_view s) {
    std::string out;
    for(char c:s){
        switch(c){
        case '&': out+="&amp;";break;
        case '<': out+="&lt;";break;
        case '>': out+="&gt;";break;
        case '"': out+="&quot;";break;
        case '\'':out+="&#39;";break;
        default:out+=c;
        }
    }
    return out;
}
[[noreturn]] inline void invalid(const std::string& field,const char* why) {
    throw std::invalid_argument("report."+field+" "+why);
}
inline void keys(const Json& item,const std::string& prefix,std::initializer_list<std::string_view> allowed) {
    if(!item.is_object())invalid(prefix,"需要对象");
    for(auto& [key,value]:item.as_object())
        if(std::find(allowed.begin(),allowed.end(),key)==allowed.end())
            invalid(prefix,"含有未支持的字段，请按工具定义检查，或改用 content 写自定义页面");
}
inline std::string field(const Json& obj,const char* name,std::size_t limit,bool required=false) {
    const auto* x=obj.find(name);
    if(!x&&!required)return {};
    if(!x||!x->is_string()||x->as_string().size()>limit)invalid(name,"需要长度合适的纯文本");
    const auto& s=x->as_string();
    if((required&&s.find_first_not_of(" \t\r\n")==s.npos)||s.find('\0')!=s.npos)invalid(name,"需要非空纯文本");
    return s;
}
inline bool option(const Json& obj,const char* key){
    const auto* x=obj.find(key);
    if(x&&!x->is_bool())invalid(key,"需要布尔值");
    return x&&x->as_bool();
}
inline const Array& list(const Json& obj,const char* key,std::size_t limit){
    const auto* x=obj.find(key);
    if(!x||!x->is_array()||x->as_array().empty()||x->as_array().size()>limit)invalid(key,"数组为空或超过数量上限");
    return x->as_array();
}

// Fixed point with four decimal places. Limits keep the largest sum
// (80 * 1e9 * 1e4) and percentage numerator (* 10000) within int64.
inline Amount scaled(const Json& x,std::size_t index) {
    if(x.is_number() && std::isfinite(x.as_number())&&std::abs(x.as_number())<=1.e9){
        const auto n=std::llround(x.as_number()*10000.);
        if(static_cast<double>(n)/10000.==x.as_number())return n;
    }
    invalid("rows["+std::to_string(index)+"].values","仅支持绝对值不超过十亿、至多四位小数的数字，不接受空值、单位或百分号");
}
inline std::string decimal(Amount n,unsigned digits,bool trim) {
    std::string s=std::to_string(n<0?-n:n);
    if(digits){
        if(s.size()<=digits)s.insert(0,digits+1-s.size(),'0');
        s.insert(s.size()-digits,1,'.');
        if(trim){
            while(s.back()=='0')s.pop_back();
            if(s.back()=='.')s.pop_back();
        }
    }
    return n<0?"-"+s:s;
}
inline std::string percent(Amount num,Amount den,int digits) {
    if(!den)return "—";
    const auto product=std::abs(num)*(digits==2?10000:digits==1?1000:100);
    const auto rounded=(product+std::abs(den)/2)/std::abs(den);
    return decimal((num<0)!=(den<0)?-rounded:rounded,digits,false)+"%";
}
inline std::string position(Amount q,Amount span) {
    std::ostringstream s;s.imbue(std::locale::classic());
    s<<std::fixed<<std::setprecision(6)<<(span?100.*static_cast<double>(q)/static_cast<double>(span):0.)<<"%";
    return s.str();
}
inline std::size_t label_width(std::string_view s){
    std::size_t n=0;
    for(unsigned char c:s)if(c<128)++n;else if(c>=192)n+=2;
    return n;
}
// Keep bare filenames and prose untouched. A heading followed by a colon
// is redundant only if the template already supplies that heading.
inline std::string without_heading(std::string text,std::initializer_list<std::string_view> headings) {
    for(auto h:headings){
        if(!text.starts_with(h))continue;
        auto pos=text.find_first_not_of(" \t",h.size());
        if(pos==text.npos)continue;
        if(text[pos]==':')++pos;
        else if(text.compare(pos,3,"：")==0)pos+=3;
        else continue;
        pos=text.find_first_not_of(" \t\r\n",pos);
        if(pos!=text.npos)return text.substr(pos);
    }
    return text;
}

struct Entry {std::string name;std::vector<Amount> numbers;};
inline Rendered render(const Json& spec) {
    keys(spec,"",{"title","category","columns","rows","ratio","totals","combine","sort","theme","language","subtitle","source","note","insight","highlight"});
    const auto title=field(spec,"title",240,true),category=field(spec,"category",80,true);
    const auto subtitle=field(spec,"subtitle",640);
    auto insight=without_heading(field(spec,"insight",1800),{"关键发现","Key finding"});
    const auto note=without_heading(field(spec,"note",3000),{"统计口径","口径","Method"});
    const auto source=without_heading(field(spec,"source",800),{"数据来源","来源","Source"});
    const auto highlight=field(spec,"highlight",120),sort=field(spec,"sort",12),lang=field(spec,"language",8);
    const bool combine=option(spec,"combine"),totals=option(spec,"totals"),en=lang=="en";
    if(!lang.empty()&&!en&&lang!="zh")invalid("language","请使用 zh 或 en");
    const auto theme=field(spec,"theme",10);
    if(!theme.empty()&&theme!="pine"&&theme!="ocean"&&theme!="clay")invalid("theme","请使用 pine、ocean 或 clay");
    std::vector<std::string> columns;
    std::set<std::string> names{category};
    for(const auto& x:list(spec,"columns",5)){
        if(!x.is_string()||x.as_string().size()>80||x.as_string().find_first_not_of(" \t\n\r")==std::string::npos||
           x.as_string().find('\0')!=std::string::npos||!names.emplace(x.as_string()).second)
            invalid("columns","需要 1 至 5 个不重复的短列名，不能与分类名相同");
        columns.push_back(x.as_string());
    }
    const auto count=columns.size();
    const auto* ratio=spec.find("ratio");
    std::size_t num=0,den=0;
    int digits=1;
    if(ratio){
        keys(*ratio,"ratio",{"label","numerator","denominator","digits"});
        const auto find_column=[&](const char* key){
            auto name=field(*ratio,key,80,true);
            auto it=std::find(columns.begin(),columns.end(),name);
            if(it==columns.end())invalid("ratio."+std::string(key),"必须是 columns 里的列名");
            return static_cast<std::size_t>(it-columns.begin());
        };
        num=find_column("numerator");den=find_column("denominator");
        if(num==den)invalid("ratio","分子和分母应为不同列");
        if(const auto* p=ratio->find("digits")){
            if(!p->is_number()||(p->as_number()!=0&&p->as_number()!=1&&p->as_number()!=2))invalid("ratio.digits","仅支持 0、1 或 2");
            digits=static_cast<int>(p->as_number());
        }
        auto name=field(*ratio,"label",80,true);
        if(!names.emplace(name).second)invalid("ratio.label","不能与其他列名重复");
        columns.push_back(name);
    }
    const auto& rows=list(spec,"rows",80);
    std::vector<Entry> data;
    std::map<std::string,std::size_t> by_label;
    std::vector<Amount> sum(count);
    for(std::size_t i=0;i<rows.size();++i){
        const auto& row=rows[i];
        keys(row,"rows["+std::to_string(i)+"]",{"label","values"});
        const auto name=field(row,"label",120,true);
        if(name.find_first_of("\t\n\r")!=name.npos||name.front()==' '||name.back()==' ')invalid("rows.label","请移除换行和首尾空格");
        const auto& values=list(row,"values",5);
        if(values.size()!=count)invalid("rows["+std::to_string(i)+"].values","每行的数字个数必须等于 columns 长度，计算百分比列由本地添加");
        auto [it,first]=by_label.emplace(name,data.size());
        if(first)data.push_back({name,std::vector<Amount>(count)});
        else if(!combine)invalid("rows.label","存在同名行，若应按分类求和请传 combine=true，否则使用不同的标签");
        for(std::size_t j=0;j<count;++j){
            const auto n=scaled(values[j],i);
            data[it->second].numbers[j]+=n;
            sum[j]+=n;
        }
    }
    if(!highlight.empty()&&!by_label.contains(highlight))invalid("highlight","须匹配一条原始 label");
    if(sort=="desc"||sort=="asc"){
        std::stable_sort(data.begin(),data.end(),[&](const Entry& a,const Entry& b){
            return sort=="desc"?a.numbers[0]>b.numbers[0]:a.numbers[0]<b.numbers[0];
        });
    }else if(!sort.empty()&&sort!="input")invalid("sort","请使用 input、desc 或 asc");
    auto formatted=[&](const std::vector<Amount>& values,std::size_t j){
        return j<count?decimal(values[j],4,true):percent(values[num],values[den],digits);
    };
    Amount low=0,high=0;
    std::size_t width=0;
    Array series;
    for(const auto& row:data){
        low=std::min(low,row.numbers.front());high=std::max(high,row.numbers.front());
        width=std::max(width,label_width(row.name)+formatted(row.numbers,0).size());
        if(ratio&&data.size()<=16)series.emplace_back(percent(row.numbers[num],row.numbers[den],digits));
    }
    const auto span=high-low;
    auto tr=[&](const char* zh,const char* english){return std::string(en?english:zh);};
    // A selected row can be interpreted without a second, hand-calculated
    // copy of the aggregates. Rank by value, independent of display order.
    const bool derived=insight.empty()&&!highlight.empty();
    if(derived){
        const auto& focus=*std::find_if(data.begin(),data.end(),[&](const auto& r){return r.name==highlight;});
        const auto value=focus.numbers.front();
        std::size_t rank=1,ties=0;
        for(const auto& r:data){
            if(r.numbers.front()>value)++rank;
            if(r.numbers.front()==value)++ties;
        }
        const auto n=std::to_string(data.size()),pos=std::to_string(rank);
        const auto amount=formatted(focus.numbers,0);
        if(en){
            insight=highlight+" recorded "+amount+" for "+columns.front();
            if(data.size()>1)insight+=(ties>1?", tied for rank ":", ranked ")+pos+" of "+n+" from highest to lowest";
        }else{
            insight=highlight+"的"+columns.front()+"为 "+amount;
            if(data.size()>1)insight+="，按"+columns.front()+"从高到低"+(ties>1?"并列":"")+"排第 "+pos+"（共 "+n+" 项）";
        }
        if(ratio){
            const auto metric=formatted(focus.numbers,count);
            if(!focus.numbers[den])
                insight+=tr("，因","; ")+columns[den]+tr("为零，"," is zero, so ")+columns.back()+tr("不适用"," is undefined");
            else insight+=tr("，","; ")+columns.back()+tr("为 "," is ")+metric;
            if(totals&&sum[den])insight+=tr("（整体 "," (overall ")+formatted(sum,count)+tr("）",")");
        }else if(count>1){
            insight+=tr("，","; ")+columns[1]+tr("为 "," is ")+formatted(focus.numbers,1);
        }
        insight+=tr("。",".");
    }
    std::string html="<!doctype html><html lang=\""+tr("zh-CN","en")+R"R("><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>)R"+escape(title)+R"R(</title>
<style>
*{box-sizing:border-box}
body{--paper:#f6f5ef;--panel:#fffefa;--ink:#162e29;--muted:#536460;--hero:#0a4039;--accent:#147765;--bright:#a7e6ca;--tint:#e5f4ed;--rule:#dce4de;--bar:#207563;--track:#e7ede9;--highlight:#b34c1c;--hot:#fff0de;
margin:0;background:var(--paper);color:var(--ink);font:15px/1.6 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ocean{--paper:#eff3f9;--ink:#142342;--hero:#152e5d;--accent:#2952aa;--bright:#b3dfff;--tint:#eaf1ff;--rule:#dfe6f2;--bar:#365ebe;--panel:white;--track:#edf0f6;--muted:#4d5e79}
.clay{--paper:#f6f0e8;--hero:#602d25;--ink:#38241c;--accent:#983724;--bright:#ffd1a6;--tint:#fae5d9;--rule:#ebdfd6;--bar:#ab4b33;--track:#f1e9e1;--muted:#705f55;--highlight:#05675f;--hot:#e2f3ef}
main{width:min(1080px,94%);margin:clamp(12px,4vw,52px) auto 48px}
header,section{border-radius:20px;background:var(--panel);border:1px solid var(--rule);margin-bottom:18px;overflow:hidden}
header{background:var(--hero);color:white;padding:clamp(21px,4vw,48px);position:relative;border:none;isolation:isolate}
header:after{content:"";width:390px;aspect-ratio:1;position:absolute;right:-108px;top:-210px;border-radius:50%;border:1px solid var(--bright);box-shadow:0 0 0 32px var(--hero),0 0 0 33px var(--bright),0 0 0 68px var(--hero),0 0 0 69px var(--bright),0 0 0 112px var(--hero),0 0 0 113px var(--bright);opacity:.19;z-index:-1}
h1,h2,h3,p,dl,dd{margin:0}
.kicker{font-size:12px;letter-spacing:.14em;font-weight:650;display:flex;gap:10px;align-items:center;color:var(--bright)}
.mark{height:12px;width:22px;transform:skew(-22deg);background:linear-gradient(to right,currentColor 36%,transparent 36% 48%,currentColor 48% 72%,transparent 72% 84%,currentColor 84%)}
h1{font-size:clamp(29px,5vw,56px);line-height:1.17;letter-spacing:-.025em;margin-top:16px;text-wrap:balance}
.lede{margin-top:12px;color:#fff;opacity:.87;max-width:68ch}
dl{border-top:1px solid #ffffff40;margin-top:26px;padding-top:22px;display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr))}
dt{color:#ffffffce;font-size:14px}dd{font-size:clamp(26px,3.4vw,44px);font-weight:650;letter-spacing:-.025em;line-height:1.2;margin-top:5px}
.ratio{color:var(--bright)}
.insight{border-left:4px solid var(--highlight);background:var(--hot);padding:18px clamp(16px,3vw,34px);border-radius:0 12px 12px 0;margin-bottom:18px}
h3{color:var(--highlight);font-size:13px;letter-spacing:.1em;margin-bottom:4px}
section{padding:clamp(18px,3.3vw,38px);box-shadow:0 5px 22px #152f2204}
h2{font-size:22px;font-weight:650;letter-spacing:-.02em;line-height:1.35;margin-bottom:19px}
h2 span{color:var(--accent);font-size:13px;letter-spacing:.08em;vertical-align:middle;display:inline-block;margin-right:12px;border-bottom:2px solid currentColor}
.chart{color:var(--bar)}
svg{display:block;overflow:hidden;font:600 15px "Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-variant-numeric:tabular-nums}
text{fill:var(--ink)}.value{font-weight:700;fill:currentColor}
.track{fill:var(--track)}.bar{fill:currentColor}.focus{color:var(--highlight)}.focus text{fill:currentColor}
.scroll{overflow-x:auto;scrollbar-width:thin}
table{border-collapse:collapse;width:100%;font-size:15px;line-height:1.45;white-space:nowrap}
th,td{text-align:right;padding:15px 12px;border-bottom:1px solid var(--rule)}
th{font-weight:600}th:first-child{text-align:left;padding-left:6px}
td:last-child,th:last-child{padding-right:6px}
thead{color:var(--muted);font-size:13px}thead th{padding-top:0}
tbody tr:hover,tfoot{background:var(--tint)}tfoot{font-weight:700}tfoot>*:last-child>*{border:0}
tbody tr.focus{background:var(--hot);font-weight:650}
footer{color:var(--muted);padding:6px 6px 0;font-size:14px}footer p{margin:5px 0}footer b{color:var(--ink);margin-right:.75em}
@media(max-width:660px){
header:after{opacity:.08;right:-240px}
main{width:calc(100% - 24px)}header,section{border-radius:15px;margin-bottom:12px}
section{padding:19px 14px}h2{font-size:19px;margin-bottom:16px}
dl{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 9px;margin-top:18px;padding-top:16px}dl>div:last-child:nth-child(odd){grid-column:1/-1}
dt{font-size:13px}dd{font-size:clamp(23px,6vw,30px)}.insight{font-size:14px;margin-bottom:12px}
th,td{padding:13px 5px}table,thead{font-size:13px}
th:first-child{padding-left:3px;white-space:normal;min-width:5.2em}
td:last-child,th:last-child{padding-right:3px}
thead th{white-space:normal;min-width:3.4em}
}
@media print{body{background:white;print-color-adjust:exact}main{width:100%;margin:0}header,svg,tr,.insight{break-inside:avoid}section,.scroll{overflow:visible;box-shadow:none}thead{display:table-header-group}tfoot{display:table-row-group}table{font-size:11px}td,th{padding:6px}}
</style></head><body class=")R"+theme+R"R("><main><header><p class="kicker"><i class="mark"></i>)R"+
        tr("数据简报","DATA BRIEF")+"</p><h1>"+escape(title)+"</h1>";
    if(!subtitle.empty())html+="<p class=\"lede\">"+escape(subtitle)+"</p>";
    Object summary{{"rows",static_cast<int>(data.size())},{"inputRows",static_cast<int>(rows.size())},{"chart",columns.front()}};
    if(derived)summary["finding"]=insight;
    if(totals){
        Object figures;
        html+="<dl>";
        for(std::size_t j=0;j<columns.size();++j){
            auto v=formatted(sum,j);
            figures[columns[j]]=v;
            const auto prefix=j==count?tr("整体","Overall "):tr("总","Total ");
            html+="<div><dt>"+(columns[j].starts_with(prefix)?"":prefix)+escape(columns[j])+"</dt><dd"+
                std::string(j==count?" class=\"ratio\"":"")+">"+v+"</dd></div>";
        }
        html+="</dl>";
        summary["totals"]=std::move(figures);
    }
    html+="</header>";
    if(!insight.empty())html+="<aside class=\"insight\"><h3>"+tr("关键发现","Key finding")+"</h3><p>"+escape(insight)+"</p></aside>";
    html+="<section><h2><span>01</span>"+escape(columns.front())+" · "+escape(category)+"</h2><div class=\"scroll chart\">";
    // Percentages are in CSS viewport coordinates; glyphs stay at 15px
    // regardless of orientation. Keep long names on a scrollable chart.
    const auto minimum=std::max<std::size_t>(228,width*10+26);
    for(const auto& row:data){
        const auto n=row.numbers.front();
        const auto val=(low<0&&n>0?"+":"")+formatted(row.numbers,0),name=escape(row.name);
        html+="<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100%\" height=\"60\" style=\"min-width:"+
            std::to_string(minimum)+"px\" role=\"img\" aria-label=\""+name+" "+val+"\""+
            (highlight==row.name?" class=\"focus\"":"")+"><text x=\"0\" y=\"20\">"+name+
            "</text><text class=\"value\" x=\"100%\" y=\"20\" text-anchor=\"end\">"+val+
            "</text><rect class=\"track\" y=\"31\" width=\"100%\" height=\"13\" rx=\"5\"/>";
        if(n)html+="<rect class=\"bar\" y=\"31\" x=\""+position(std::min(n,Amount{})-low,span)+
            "\" width=\""+position(std::abs(n),span)+"\" height=\"13\" rx=\"5\"/>";
        if(low<0){
            const auto zero=position(-low,span);
            html+="<line x1=\""+zero+"\" x2=\""+zero+"\" y1=\"28\" y2=\"47\" stroke=\"var(--ink)\"/>";
        }
        html+="</svg>";
    }
    html+="</div></section><section><h2><span>02</span>"+tr("数据明细","Details")+
          "</h2><div class=\"scroll\"><table><thead><tr><th scope=\"col\">"+escape(category)+"</th>";
    for(const auto& col:columns)html+="<th scope=\"col\">"+escape(col)+"</th>";
    html+="</tr></thead><tbody>";
    const auto append_row=[&](const std::string& name,const auto& amounts,bool marked){
        html+=std::string(marked?"<tr class=\"focus\">":"<tr>")+"<th scope=\"row\">"+escape(name)+"</th>";
        for(std::size_t j=0;j<columns.size();++j)html+="<td>"+formatted(amounts,j)+"</td>";
        html+="</tr>";
    };
    for(const auto& row:data)append_row(row.name,row.numbers,highlight==row.name);
    html+="</tbody>";
    if(totals){
        html+="<tfoot>";append_row(tr("合计","Total"),sum,false);html+="</tfoot>";
    }
    html+="</table></div></section><footer>";
    if(!source.empty())html+="<p><b>"+tr("数据来源","Source")+"</b>"+escape(source)+"</p>";
    if(!note.empty())html+="<p><b>"+tr("统计口径","Method")+"</b>"+escape(note)+"</p>";
    if(ratio){
        html+="<p><b>"+escape(columns.back())+"</b>"+escape(columns[num])+" ÷ "+escape(columns[den])+
            tr("，分母为零时显示 —。",". A zero denominator is shown as —.")+
            (totals?tr("合计按总量相除。"," Totals use the ratio of sums."):"")+"</p>";
        if(!series.empty())summary["percentagesInOrder"]=std::move(series);
    }
    html+="</footer></main></body></html>\n";
    return {std::move(html),std::move(summary)};
}
} // namespace dimension::work_report
