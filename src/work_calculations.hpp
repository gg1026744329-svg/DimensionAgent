#pragma once
#include "dimension/json.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <exception>
#include <numeric>
#include <optional>
#include <set>
#include <string>
#include <string_view>

namespace dimension::calculations {
// Bounded decimal literals and reduced fractions. Never run a language
// interpreter, expand identifiers or open paths from tool arguments.
using Int=std::int64_t;
constexpr Int limit=9007199254740991LL;
struct Invalid {};
inline Int magnitude(Int x){return x<0?-x:x;}
inline Int product(Int x,Int y){
    if(y && magnitude(x)>limit/magnitude(y))throw Invalid{};
    return x*y;
}
struct Number {
    Int top,bottom;
    Number(Int n,Int d=1):top(n),bottom(d){
        if(!d || magnitude(n)>limit || magnitude(d)>limit)throw Invalid{};
        const auto divisor=std::gcd(n,d)*(d<0?-1:1);
        top/=divisor;bottom/=divisor;
    }
    bool operator==(const Number&)const=default;
    Number operator-()const{return {-top,bottom};}
    Number operator+(Number b)const{
        const auto g=std::gcd(bottom,b.bottom);
        return {product(top,b.bottom/g)+product(b.top,bottom/g),product(bottom/g,b.bottom)};
    }
    Number operator*(Number b)const{
        const auto g=std::gcd(top,b.bottom),h=std::gcd(bottom,b.top);
        return {product(top/g,b.top/h),product(bottom/h,b.bottom/g)};
    }
    Number rounded(unsigned places)const{
        if(places>6)throw Invalid{};
        Int scale=1;
        while(places--)scale*=10;
        const auto scaled=(*this)*Number(scale);
        const auto half=magnitude(scaled.top%scaled.bottom)*2>=scaled.bottom;
        return {scaled.top/scaled.bottom+(half?(top<0?-1:1):0),scale};
    }
    std::string str()const{
        const auto whole=magnitude(top)/bottom;
        std::string out=(top<0?"-":"")+std::to_string(whole);
        auto rem=magnitude(top)%bottom;
        if(rem)out+='.';
        for(int i=0;rem&&i<6;++i){
            rem*=10;
            out+=static_cast<char>('0'+rem/bottom);
            rem%=bottom;
        }
        if(rem)return std::to_string(top)+"/"+std::to_string(bottom);
        return out;
    }
};

class Parser {
    std::string_view rest;
    unsigned operations=0,depth=0;
    bool meaningful=false;
    static bool digit(char c){return c>='0'&&c<='9';}
    void blanks(){
        while(!rest.empty()&&(rest.front()==' '||rest.front()=='\t'))rest.remove_prefix(1);
    }
    bool take(std::string_view x){
        blanks();
        if(!rest.starts_with(x))return false;
        rest.remove_prefix(x.size());
        return true;
    }
    bool minus(){return take("-")||take("−")||take("－");}
    void count(){if(++operations>64)throw Invalid{};}
    Number literal(){
        blanks();
        if(rest.empty()||!digit(rest.front()))throw Invalid{};
        Int n=0,d=1;
        auto read_digit=[&]{
            n=product(n,10)+(rest.front()-'0');
            if(n>limit)throw Invalid{};
            rest.remove_prefix(1);
        };
        while(!rest.empty()&&digit(rest.front()))read_digit();
        if(rest.starts_with('.')){
            rest.remove_prefix(1);
            if(rest.empty()||!digit(rest.front()))throw Invalid{};
            while(!rest.empty()&&digit(rest.front())){
                if(d==1000000)throw Invalid{};
                d*=10;read_digit();
            }
        }
        return {n,d};
    }
    Number factor(){
        if(++depth>12)throw Invalid{};
        const bool negative=minus();
        Number value(0);
        if(take("round")){
            if(!take("("))throw Invalid{};
            value=sum();
            if(!take(","))throw Invalid{};
            const auto places=literal();
            if(places.bottom!=1||places.top>6||!take(")"))throw Invalid{};
            const auto rounded=value.rounded(static_cast<unsigned>(places.top));
            meaningful|=rounded!=value;
            value=rounded;
        }else if(take("(")){
            value=sum();
            if(!take(")"))throw Invalid{};
        }else value=literal();
        if(take("%")||take("％")){
            count();
            value=value*Number(1,100);
            meaningful=true;
        }
        --depth;
        return negative?-value:value;
    }
    Number term(){
        auto left=factor();
        for(;;){
            bool divide=take("/")||take("÷");
            if(!divide&&!take("*")&&!take("×"))return left;
            count();
            const auto right=factor();
            meaningful|=!divide || right!=Number(1);
            left=left*(divide?Number(right.bottom,right.top):right);
        }
    }
    Number sum(){
        auto left=term();
        for(;;){
            const bool subtract=minus();
            if(!subtract&&!take("+")&&!take("＋"))return left;
            count();
            const auto right=term();
            meaningful|=right.top!=0 && (subtract||left.top!=0);
            left=left+(subtract?-right:right);
        }
    }
public:
    explicit Parser(std::string_view s):rest(s){}
    std::optional<Number> parse(bool require_calculation=true){
        if(rest.size()>384)return {};
        try{
            const auto value=sum();
            blanks();
            if(!rest.empty() || (require_calculation&&!meaningful))return {};
            return value;
        }catch(const Invalid&){return {};}
    }
};

inline std::optional<Number> number(const Json& raw){
    if(!raw.is_number()||!std::isfinite(raw.as_number())||std::abs(raw.as_number())>limit)return {};
    char buf[384];
    const auto [end,err]=std::to_chars(buf,buf+sizeof(buf),raw.as_number(),std::chars_format::fixed);
    if(err!=std::errc())return {};
    return Parser(std::string_view(buf,static_cast<std::size_t>(end-buf))).parse(false);
}
inline bool requested(std::string_view task){
    if(task.find("json")==task.npos)return false;
    for(const auto word:{"计算","核算","复算","结算","算出","算一下","求和","合计","汇总","calculate","compute","recalculate","sum up"})
        if(task.find(word)!=task.npos)return true;
    return false;
}
inline Json schema(){
    using O=Json::Object;
    return O{{"type","array"},{"maxItems",32},{"description",
        "仅有一份小型 JSON 成果时，对用户要求计算的合计或金额字段给出独立验算式。field 是顶层数字字段名，expression 仅填原始数值和运算，不写字段名或等号。支持小数、百分比、括号、+ - * / 和 round(式子,位数) 四舍五入。按文件单位计算，取整时位数填 0，例如 round(3*2150*5%,0)。不要照抄计算结果。"},
        {"items",O{{"type","object"},{"additionalProperties",false},
            {"properties",O{{"field",O{{"type","string"}}},{"expression",O{{"type","string"}}}}},
            {"required",Json::Array{"field","expression"}}}}};
}
inline bool safe_key(std::string_view name){
    return !name.empty()&&name.size()<=80&&std::all_of(name.begin(),name.end(),[](unsigned char c){
        return c>=128||(c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||c=='_'||c=='-';
    });
}
inline bool aggregate(std::string_view field,std::string_view task){
    if(field.empty() || field.size()>80)return false;
    std::string k(field);
    for(auto& c:k)if(c>='A'&&c<='Z')c+='a'-'A';
    const auto identifier=[](char c){return (c>='a'&&c<='z')||(c>='0'&&c<='9')||c=='_';};
    // "subtotal" must not implicitly require a separate "total" field.
    bool named=false;
    for(auto i=task.find(k);i!=task.npos;i=task.find(k,i+1)){
        if((i==0 || !identifier(task[i-1]))&&(i+k.size()==task.size()||!identifier(task[i+k.size()]))){
            named=true;break;
        }
    }
    if(!named)return false;
    for(std::string_view word:{"total","payable","receivable","netamount","net_amount","grandtotal","grand_total",
            "balance","revenue","profit","合计","总额","净额","实付","应付","应收","余额","总价","利润"})
        if(k==word)return true;
    return false;
}

struct Review {
    std::string issue,field,expected,actual;
    int checked=0;
};
// Only numeric fields of the single verified JSON deliverable participate.
// The host compares the model's arithmetic with the bytes being delivered.
// Choosing the correct inputs and applying the business rules is still a
// separate responsibility of the model.
inline Review compare(std::string_view bytes,std::string_view task,const Json* checks,bool authored){
    Json obj;
    try{obj=Json::parse(bytes,256*1024);}catch(const std::exception&){
        if(checks)return {"没有可核对的小型 JSON 对象。检查文件内容和本次交付范围。"};
        return {};
    }
    if(!obj.is_object()){
        if(checks)return {"calculations 只核对一个 JSON 对象的顶层数字字段。"};
        return {};
    }
    std::set<std::string> needed,seen;
    if(authored&&obj.as_object().size()<=32){
        for(const auto& [key,val]:obj.as_object())
            if(aggregate(key,task)&&number(val))needed.insert(key);
    }
    if(checks){
        if(!checks->is_array()||checks->as_array().size()>32)return {"calculations 应为最多 32 项的数组。"};
        for(const auto& item:checks->as_array()){
            const auto* key=item.find("field");
            const auto* expr=item.find("expression");
            if(!key||!key->is_string()||!safe_key(key->as_string())||!expr||!expr->is_string()||
               item.as_object().size()!=2)return {"每项只填 field 与 expression 两个字符串。"};
            const auto& field=key->as_string();
            if(!seen.insert(field).second)return {"字段重复，每个字段只提交一个验算式。",field};
            const auto* raw=obj.find(field);
            const auto value=raw?number(*raw):std::nullopt;
            if(!value)return {"找不到可精确比较的顶层数字字段。请核对名称、数字类型和精度。",field};
            const auto expected=Parser(expr->as_string()).parse();
            if(!expected)return {"式子无效、仅抄结果、除零或超出精度范围。用原始数字和四则运算，最多六位小数。",field};
            if(*expected!=*value)return {"算式和文件不符。请核对原始数据、运算顺序和舍入规则，纠正有误的一方，再核验文件。",field,expected->str(),value->str()};
        }
    }
    for(const auto& field:needed)if(!seen.contains(field))
        return {"缺少合计或金额的独立验算。按来源补交此字段的算式，已核实的文件不用重复改写。",field};
    return {{},{},{},{},static_cast<int>(seen.size())};
}
} // namespace dimension::calculations
