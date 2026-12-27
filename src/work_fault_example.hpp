#pragma once
#include "work_calculations.hpp"
#include <algorithm>
#include <initializer_list>
#include <iterator>
#include <map>
#include <optional>
#include <utility>
#include <string>
#include <string_view>

namespace dimension::fault_example {

// A small hint for local, numerical bug explanations. Do not change the
// delivery contract, general conversation, skill requests or short answers.
inline bool requested(std::string_view task) {
    if(task.empty() || task.size()>12000)return false;
    const auto has=[&](std::initializer_list<std::string_view> words) {
        return std::any_of(words.begin(),words.end(),[&](auto s){return task.find(s)!=task.npos;});
    };
    if(has({"一句","只回","只返回","只输出","只给","只需","简短回答","精简回复","简单回答","直接返回","不要解释","不需要算例","不要列算式","不用算式","不要算式","无需解释","不解释","不用解释",
            "别解释","不用举例","不要举例","不要算例","不要给例子","不要展开","不用展开","固定格式","仅返回",
            "json 格式","仅输出","仅回复","只说","不要示例","不用算例",
            "不举例","不要用算式","原样返回","省略示例","不需要例子","不要数字","别举例","不要例子","不要附例",
            "一行回答","不需要解释","不需要举例","只讲原因","不要打比方","only return","return only","output only","no explanation",
            "no example","no math","skip examples","do not include examples","one line","one sentence",
            "do not explain","without example","exactly as"}))return false;
    return has({"哪里出了错","哪里出错","错在哪","哪儿出了错","哪里错","为什么","原因","怎么错","根因",
                "如何算错","举例说明","what went wrong","why ","root cause","explain the bug"}) &&
           has({"金额","数值","计算","合计","总额","差额","计费","折扣","平均值","求和","均价","费用",
                "税额","汇总","库存","单价","计数","百分比","总价","总数","均值","算错","数量","误差","取整",
                "amount","calculation","overcount","undercount","discount","price","arithmetic",
                "incorrect total","wrong total","weighted mean","average","total is","quantity","rounding"});
}

inline constexpr auto guidance=
    "先按用户指定的格式和语言回答。说明数值故障时，用一个最小例子讲清出错方向。"
    "优先用现有小样。代入同一组输入，旧式 `数字算式=结果`，改后 `数字算式=结果`。每个等式用反引号包住，单位写在外面。"
    "用差额判断旧结果偏高或偏低。点明哪一项被加了几次、哪一项被扣了几次，避免含糊的说法。逐个文件对照改动前的原文。先解释用户点名的症状，再简述其他问题。"
    "推演与实际运行的检查分开写。用户限制格式、算式不合适或缺乏证据时，直接如实说明，勿编造。";

inline std::string_view trim(std::string_view s) {
    const auto i=s.find_first_not_of(" \t");
    if(i==s.npos)return {};
    return s.substr(i,s.find_last_not_of(" \t")-i+1);
}

// The general calculation tool deliberately has a narrower grammar. Keep
// these common outer aggregations local to explanatory examples. Each operand
// is still parsed by the existing exact, operation-limited decimal parser.
inline std::optional<calculations::Number> evaluate(std::string_view expr) {
    using namespace calculations;
    expr=trim(expr);
    if(expr.size()<6 || expr[3]!='(' || !expr.ends_with(')'))return Parser(expr).parse();
    auto name=std::string(expr.substr(0,3));
    for(char& c:name)if(c>='A'&&c<='Z')c+=('a'-'A');
    if(name!="min" && name!="max" && name!="sum")return Parser(expr).parse();
    const auto args=expr.substr(4,expr.size()-5);
    std::optional<Number> value;
    int depth=0, count=0;
    std::size_t begin=0;
    try {
        for(std::size_t i=0;i<=args.size();++i) {
            if(i<args.size()) {
                if(args[i]=='(')++depth;
                if(args[i]==')' && --depth<0)return {};
                if(depth || args[i]!=',')continue;
            }
            if(++count>12 || depth)return {};
            const auto n=Parser(args.substr(begin,i-begin)).parse(false);
            if(!n)return {};
            if(!value)value=n;
            else if(name=="sum")value=*value+*n;
            else {
                const auto difference=(*n+(-*value)).top;
                if(name=="min"?difference<0:difference>0)value=n;
            }
            begin=i+1;
        }
        return count>=2?value:std::nullopt;
    }catch(const Invalid&){return {};}
}

// A decimal result may have been rounded, or an example may describe
// integer division. Avoid claiming it was verified or rejecting it.
inline bool rounding_ambiguous(calculations::Number left,calculations::Number right,std::string_view written) {
    using namespace calculations;
    if(left.bottom==1)return false;
    const auto dot=written.find('.');
    auto places=dot==written.npos?0u:static_cast<unsigned>(written.size()-dot-1);
    Int scale=1;
    while(places--)scale*=10;
    try {
        const auto delta=(left+(-right))*Number(scale);
        return magnitude(delta.top)<delta.bottom;
    }catch(const Invalid&){return true;}
}

// Only a single, unambiguous SELECT. This is not a SQL interpreter. Keep
// quoted SQL, nested queries, implicit joins and unfamiliar syntax out of
// the check. Do not send file text, identifiers or literals in the hint.
inline bool single_from(std::string_view sql) {
    if(sql.empty() || sql.size()>4096)return false;
    if(sql.starts_with("\xef\xbb\xbf"))sql.remove_prefix(3);
    for(;;) {
        const auto pos=sql.find_first_not_of(" \t\r\n");
        if(pos==sql.npos)return false;
        sql.remove_prefix(pos);
        if(!sql.starts_with("--"))break;
        const auto end=sql.find('\n');
        if(end==sql.npos)return false;
        sql.remove_prefix(end+1);
    }
    sql=sql.substr(0,sql.find_last_not_of(" \r\n\t")+1);
    if(sql.ends_with(';'))sql.remove_suffix(1);
    if(sql.find_first_of("\"'[]`;\\")!=sql.npos || sql.find("--")!=sql.npos ||
       sql.find("/*")!=sql.npos || sql.find("//")!=sql.npos)return false;
    std::string flat;
    for(unsigned char c:sql) {
        if(c==' '||c=='\r'||c=='\t'||c=='\n'){
            if(!flat.empty()&&flat.back()!=' ')flat+=' ';
        }else if(c>='A'&&c<='Z')flat+=char(c+'a'-'A');
        else if(c<32||c>=127)return false;
        else flat+=char(c);
    }
    if(!flat.starts_with("select ") || flat.find("select",6)!=flat.npos ||
       flat.find("join")!=flat.npos || flat.find("union")!=flat.npos ||
       flat.find("intersect")!=flat.npos || flat.find("except")!=flat.npos)return false;
    const auto from=flat.find(" from ");
    if(from==flat.npos || flat.find(" from ",from+1)!=flat.npos)return false;
    auto tail=std::string_view(flat).substr(from+6);
    if(tail.find(',')!=tail.npos)return false;
    const auto id=tail.substr(0,tail.find(' '));
    if(id.empty()||id.find_first_not_of("abcdefghijklmnopqrstuvwxyz_0123456789")!=id.npos)return false;
    tail.remove_prefix(id.size());
    return trim(tail).empty() || tail.starts_with(" where ") || tail.starts_with(" group by ") ||
        tail.starts_with(" order by ") || tail.starts_with(" limit ") || tail.starts_with(" having ");
}

// Only an affirmative statement about the old version in a line that
// names one file. Suggestions, negations and descriptions of the new
// query do not imply a claim about the previous version.
inline bool alleged_join(std::string_view answer,std::string_view file) {
    if(file.empty()||file.size()>160||!file.ends_with(".sql")||answer.size()>65536)return false;
    while(!answer.empty()) {
        const auto n=answer.find('\n');
        auto line=answer.substr(0,n);
        answer.remove_prefix(n==answer.npos?answer.size():n+1);
        const auto at=line.find(file);
        if(at==line.npos || at>100 || line.size()>3000 || line.find(".sql")!=line.rfind(".sql"))continue;
        if(at) {
            const auto prev=line[at-1];
            if((prev>='a'&&prev<='z')||(prev>='0'&&prev<='9')||prev=='_'||prev=='-'||prev=='.')continue;
        }
        line.remove_prefix(at+file.size());
        const auto op=std::min({line.find("inner join"),line.find("内连接"),line.find("内联接")});
        if(op==line.npos||op>120)continue;
        const auto prior=line.substr(0,op);
        const auto has=[&](std::initializer_list<std::string_view> words) {
            return std::any_of(words.begin(),words.end(),[&](auto word){return prior.find(word)!=prior.npos;});
        };
        if(has({"原查询","原先","原来","原本","原始","旧查询","旧版","原实现","旧实现","原有","原语句","原代码",
                "原逻辑","旧逻辑","previously","originally","original query","old query"}) &&
           !has({"。","；",";","?","？","没有","无","并非","不","未","避免","若","如果","建议","改成","改用","改为","现在","现用","修复后",
                 "新增","当作","相当于","等价","类似","without","not ","no ","never","rather than","instead","new ","after","now "}))return true;
    }
    return false;
}


// Bind a short, unquoted file to the complete, version-matched read used
// for its first successful replacement in this attempt. Avoid carrying
// ambiguous names across patches, repeated edits or concurrent input.
class QueryOrigins {
    std::map<std::string,std::string> sources;
    bool active=true;
public:
    static std::string basename(std::string_view path) {
        if(!path.ends_with(".sql"))return {};
        const auto sep=path.rfind('/');
        if(sep!=path.npos)path.remove_prefix(sep+1);
        if(path.size()<=4 || path.size()>120 ||
           path.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_-.")!=path.npos)return {};
        return std::string(path);
    }
    void invalidate() { sources.clear();active=false; }
    void replaced(const std::string& file,const std::string& read,Json& meta) {
        if(!active || file.empty())return;
        if(auto old=sources.find(file);old!=sources.end()) {
            old->second.clear();
            return;
        }
        if(sources.size()>=16 || !meta.is_object())return;
        const auto whole=meta.find("wholeFile");
        const bool use=whole && whole->is_bool() && whole->as_bool() && !meta.find("sameBatchEdit") && !read.empty();
        sources.emplace(file,use?read:std::string{});
        if(use)meta["originalQuery"]=Json::Object{{"readCallId",read},{"singleFrom",true},{"hasJoin",false}};
    }
    std::string conflict(std::string_view answer) const {
        for(const auto& [name,id]:sources)
            if(!id.empty() && alleged_join(answer,name))return id;
        return {};
    }
    void attach(Json& meta) const {
        Json::Array facts;
        for(const auto& [name,id]:sources)
            if(!id.empty())facts.emplace_back(Json::Object{{"file",name},{"readCallId",id},{"singleFrom",true},{"hasJoin",false}});
        if(!facts.empty())meta["originalQueries"]=std::move(facts);
    }
};

// In questions about repeated events it is possible to fix a file while
// explaining only a different symptom. Ask for the missing comparison once,
// leaving explicit uncertainty and self-contained explanations alone.
inline bool missing_repetition(std::string_view task,std::string_view answer) {
    if(answer.empty() || answer.size()>65536)return false;
    const auto mentions=[](std::string_view s,std::initializer_list<std::string_view> words) {
        return std::any_of(words.begin(),words.end(),[&](auto w){return s.find(w)!=s.npos;});
    };
    return mentions(task,{"分几次","分多次","分成几次","多次","多笔","不止一次",
                          "multiple times","more than once","repeatedly"}) &&
        !mentions(answer,{"几次","多次","多笔","重复","一次","两次","两笔","多条","两条","次数","每次","多算",
                         "少算","计入","多计","少计","放大","高估","低估","逐次","每笔",
                         "无法","不确定","证据不足","缺乏","不清楚","未能","不明确","没有证据","未确认",
                         "repeat","multiple","twice","per row","once","each ","insufficient","unclear","unknown","cannot"});
}


// A narrowly scoped consistency check on the user's *reported numbers*.
// It does not infer what operations should have been in the program. Only
// compare explicitly labelled old/new results in one clause, in like units.
inline std::string direction_conflict(std::string_view text) {
    using namespace std::string_view_literals;
    using namespace calculations;
    const auto strip_end=[](std::string_view& part,std::initializer_list<std::string_view> words) {
        part=trim(part);
        for(auto word:words)if(part.ends_with(word)) {
            part=trim(part.substr(0,part.size()-word.size()));
            return word;
        }
        return std::string_view{};
    };
    const auto value=[&](std::string_view part,std::string_view& unit)->std::optional<Number> {
        if(strip_end(part,{"，","；","。",",",";"}).empty())return {};
        unit=strip_end(part,{"分钟","小时","元","分","件","次","条","个","秒","天","%"});
        strip_end(part,{"\x60"});
        const auto pos=part.find_last_not_of("0123456789.-");
        if(pos==part.npos || pos+1>=part.size())return {};
        const auto literal=part.substr(pos+1);
        part=trim(part.substr(0,pos+1));
        if(strip_end(part,{"=","合为","合计","得到","算得","旧值","新值","原值","原结果","旧结果","新结果"}).empty() ||
           part.ends_with("=") || part.ends_with("!") || part.ends_with("~"))return {};
        return Parser(literal).parse(false);
    };
    while(!text.empty()) {
        const auto n=text.find('\n');
        const auto line=text.substr(0,n);
        text.remove_prefix(n==text.npos?text.size():n+1);
        if(line.size()>3000)continue;
        for(auto label:{"原结果偏低"sv,"旧结果偏低"sv,"原值偏低"sv,"旧值偏低"sv,
                        "原结果偏高"sv,"旧结果偏高"sv,"原值偏高"sv,"旧值偏高"sv}) {
            const auto end=line.find(label);
            if(end==line.npos)continue;
            auto pair=line.substr(0,end);
            if(pair.size()>600)pair.remove_prefix(pair.size()-600);
            const auto latest=[](std::string_view s,std::initializer_list<std::string_view> terms) {
                std::size_t best=s.npos;
                for(auto marker:terms) {
                    const auto at=s.rfind(marker);
                    if(at!=s.npos && (best==s.npos || at>best))best=at;
                }
                return best;
            };
            if(latest(pair,{"原文","日志","误写","错误示例","例外","错误地","反例","不成立","错误说法","大约","约等","近似","舍入"})!=pair.npos)continue;
            const auto after=latest(pair,{"新式","改后","修复后","新值","新结果"});
            if(after==pair.npos)continue;
            const auto before=latest(pair.substr(0,after),{"原式","旧式","原值","旧值","原结果","旧结果"});
            if(before==pair.npos || latest(pair.substr(after),{"原式","旧式","旧值","原值"})!=pair.npos)continue;
            std::string_view u,v;
            const auto a=value(pair.substr(before,after-before),u),b=value(pair.substr(after),v);
            if(!a||!b||u!=v)continue;
            try {
                const auto d=*a+(-*b);
                if(label.ends_with("偏低") ? d.top>=0 : d.top<=0)
                    return a->str()+" - ("+b->str()+") = "+d.str()+
                        (d.top>0?"，旧值较高":d.top<0?"，旧值较低":"，两值相同");
            }catch(const Invalid&){}
        }
    }
    return {};
}


// A price multiplier and a Chinese 折 label use different scales.
// Only question an affirmative label that repeats the very same
// sub-unit factor in a verified equality on this line. It may be a
// separate rate, so this is one clarification, never a hard rejection.
inline std::string discount_note(std::string_view line, std::size_t begin, std::size_t end_equation) {
    using namespace calculations;
    if(line.size()>2600 || line.find("折")==line.npos)return {};
    for(auto word:{"不是","并非","不等","未按","未打","并未","不会","没有","不打","不按","别打","而非","误写","写成","误称","不能","不应","错误","区别","不要",
                   "原话","原文","引文","日志","反例","另有","另一个","不同","多档","阶梯","叠加","分别打"})
        if(line.find(word)!=line.npos)return {};
    std::optional<Number> label;
    for(auto pos=line.find("折");pos!=line.npos;pos=line.find("折",pos+1)) {
        const auto lead=trim(line.substr(0,pos));
        if(lead.empty() || lead.back()<'0' || lead.back()>'9')continue;
        const auto start=lead.find_last_not_of("0123456789.");
        if(start==lead.npos)continue;
        const auto digits=lead.substr(start+1);
        const auto before=trim(lead.substr(0,start+1));
        if(!digits.starts_with("0.") || !(before.ends_with("打") || before.ends_with("打了") ||
           before.ends_with("按") || before.ends_with("被") || before.ends_with("享") ||
           before.ends_with("折扣为")))continue;
        const auto quoted=[&](std::string_view open,std::string_view close){
            const auto at=before.rfind(open);
            return at!=before.npos && before.find(close,at+open.size())==before.npos;
        };
        if(quoted("“","”") || quoted("‘","’") || std::count(before.begin(),before.end(),'"')%2 ||
           std::count(before.begin(),before.end(),'`')%2)continue;
        const auto value=Parser(digits).parse(false);
        if(!value || value->top<=0 || (label && *value!=*label))return {};
        label=value;
    }
    if(!label)return {};
    // A different decimal multiplier could describe an independent
    // product or tier. Do not guess which factor the label refers to.
    bool paired=false;
    for(auto rest=line;!rest.empty();) {
        const auto at=std::min(rest.find('*'),rest.find("×"));
        if(at==rest.npos)break;
        rest.remove_prefix(at);
        rest.remove_prefix(rest.starts_with("*")?1:2);
        rest=trim(rest);
        if(!rest.starts_with("0."))continue;
        const auto end=rest.find_first_not_of("0123456789.");
        const auto value=Parser(rest.substr(0,end)).parse(false);
        if(!value || *value!=*label)return {};
        if(end!=rest.npos) {
            auto tail=trim(rest.substr(end));
            if(tail.starts_with("%") || tail.starts_with("％"))return {};
        }
        const auto pos=static_cast<std::size_t>(rest.data()-line.data());
        if(pos>=begin && pos<end_equation)paired=true;
    }
    if(!paired)return {};
    const auto k=label->str();
    return "请核对同一行的折扣单位：乘 "+k+" 相当于 "+(*label*Number(10)).str()+
           " 折，而 "+k+" 折相当于乘 "+(*label*Number(1,10)).str()+
           "。核实对应的商品和规则，只更正有冲突的表述。";
}

// Only check explicit single-line equalities. Do not reinterpret code,
// intentional miscalculations, rounded output or numerical log excerpts.
struct Review {
    unsigned checked=0;
    std::string inconsistent, computed, direction, discount;
    bool compare_direction=false, scaled_comparison=false;
};
inline Review review(std::string_view text) {
    Review result;
    if(text.size()>65536 || text.find("```")!=text.npos || text.find("~~~")!=text.npos)return result;
    result.direction=direction_conflict(text);
    const auto source=text;
    std::optional<calculations::Number> first;
    bool first_scaled=false;
    // No automatic rephrasing for a neutral description such as counting
    // the same item twice. Ask once only about a specific signed operation
    // that is unexplained or appears to conflict with an old/new pair.
    const auto has=[&](std::initializer_list<std::string_view> words){
        return std::any_of(words.begin(),words.end(),[&](auto w){return text.find(w)!=text.npos;});
    };
    // Check local negation for each occurrence. A denial describing
    // one field (or the fix) says nothing about a different clause.
    const auto asserted=[&](std::initializer_list<std::string_view> terms) {
        for(auto word:terms) {
            for(auto pos=text.find(word);pos!=text.npos;pos=text.find(word,pos+word.size())) {
                auto lead=text.substr(0,pos);
                if(lead.size()>48)lead.remove_prefix(lead.size()-48);
                for(std::string_view sep:{"。","，","；","！","？",",",";",".","!","?","\n"}) {
                    const auto cut=lead.rfind(sep);
                    if(cut!=lead.npos)lead.remove_prefix(cut+sep.size());
                }
                constexpr std::string_view negatives[]={"并非","而非","并未","没有","不是","不再","未被","未曾",
                    "不应","不会","避免","防止","否认","不代表","误称","cannot","not ","never ","n't ","No "," no "};
                if(lead.ends_with("未") || lead.ends_with("不") ||
                   std::any_of(std::begin(negatives),std::end(negatives),
                       [&](auto term){return lead.find(term)!=lead.npos;}))continue;
                return true;
            }
        }
        return false;
    };
    const bool deduction=asserted({"重复扣","重复减","多扣","多减了","扣了两次","减了两次","deducted twice","subtracted twice"});
    const bool addition=asserted({"重复加上","重复加了","重复加算","多加了","多加一次","加了两次","added twice"});
    const bool explicit_sign=deduction!=addition && !has({"不足以","无法核实","证据不足","无法断定","不确定",
        "无法确认","不能确认","日志原文","错误示例","unknown","insufficient"});
    const bool worked=has({"例如","举例","示例","推演","假设","算例","为例","例：","例子","for example","e.g."}) &&
        text.find_first_of("0123456789")!=text.npos;
    while(!text.empty()&&result.checked<12) {
        const auto start=text.find('`');
        if(start==text.npos)break;
        auto prefix=text.substr(0,start);
        if(prefix.size()>64)prefix.remove_prefix(prefix.size()-64);
        text.remove_prefix(start+1);
        const auto end=text.find('`');
        if(end==text.npos)break;
        const auto eq=text.substr(0,end);
        text.remove_prefix(end+1);
        if(eq.empty()||eq.size()>192||eq.find_first_of("\r\n")!=eq.npos)continue;
        const auto mark=eq.rfind('=');
        if(mark==eq.npos)continue;
        constexpr std::string_view quoted[]={"原文","日志","输出为","误写","误算成","错误示范","错误示例","错例",
            "错把","错误地","错误等式","不成立","反例是","approx","rounding","log says","incorrectly","incorrect equation"};
        const auto mentions=[&](std::string_view word){return prefix.find(word)!=prefix.npos;};
        if(std::any_of(std::begin(quoted),std::end(quoted),mentions))continue;
        const auto raw=trim(eq.substr(mark+1));
        const auto digits=raw.substr(raw.starts_with('-')?1:0);
        if(digits.empty()||digits.find_first_not_of("0123456789.")!=digits.npos)continue;
        const auto rhs=calculations::Parser(raw).parse(false);
        if(!rhs)continue;
        // A worked example may include intermediate equalities. Check each
        // link, never just the last number. Ignore a mixed code/units chain.
        auto expressions=eq.substr(0,mark);
        std::optional<calculations::Number> mismatch;
        bool valid=true;
        unsigned links=0;
        for(;;) {
            const auto next=expressions.find('=');
            const auto part=trim(expressions.substr(0,next));
            if(part.empty() || ++links>6) { valid=false;break; }
            auto value=evaluate(part);
            if(!value && links>1 && part.find_first_not_of("-0123456789.")==part.npos)
                value=calculations::Parser(part).parse(false);
            if(!value) { valid=false;break; }
            if(*value!=*rhs && !mismatch) {
                if(rounding_ambiguous(*value,*rhs,raw)) { valid=false;break; }
                mismatch=value;
            }
            if(next==expressions.npos)break;
            expressions.remove_prefix(next+1);
        }
        if(!valid)continue;
        if(mismatch) {
            result.inconsistent=std::string(eq);
            result.computed=mismatch->str();
            break;
        }
        ++result.checked;
        if(result.discount.empty() && (eq.find('*')!=eq.npos || eq.find("×")!=eq.npos)) {
            const auto offset=static_cast<std::size_t>(eq.data()-source.data());
            const auto begin=source.rfind('\n',offset);
            const auto line=source.substr(begin==source.npos?0:begin+1);
            const auto at=static_cast<std::size_t>(eq.data()-line.data());
            result.discount=discount_note(line.substr(0,line.find('\n')),at,at+mark);
        }
        if(!explicit_sign)continue;
        const auto label=[&](std::initializer_list<std::string_view> terms){
            return std::any_of(terms.begin(),terms.end(),mentions);
        };
        // Only a pair of labelled, checked equations can select
        // the alternative wording. A different line's arithmetic
        // cannot turn a plain sign comparison into a scaled one.
        const auto terms=eq.substr(0,mark);
        const bool scaled=terms.find_first_of("*/%")!=terms.npos || terms.find("×")!=terms.npos ||
            terms.find("÷")!=terms.npos || terms.find("％")!=terms.npos;
        if(label({"新式","修复后","改后","正确","新配置","after","fixed"})) {
            if(first && first->top>=0 && rhs->top>=0) {
                try {
                    const auto delta=(*first+(-*rhs)).top;
                    if(deduction?delta>0:delta<0) {
                        result.compare_direction=true;
                        result.scaled_comparison|=first_scaled || scaled;
                    }
                }catch(const calculations::Invalid&){}
            }
            first.reset();
        }else if(label({"原式","旧式","原配置","旧配置","原实现","before","original"})) {
            first=rhs;
            first_scaled=scaled;
        }else first.reset();
    }
    if(!result.checked && explicit_sign && !worked)result.compare_direction=true;
    return result;
}
} // namespace dimension::fault_example
