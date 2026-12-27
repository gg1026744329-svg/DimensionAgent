#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace dimension::arithmetic_review {
// Only unambiguous, explicit sums/differences. No expression evaluation,
// rounding, locale guessing or extraction of operators from mixed prose.
struct Mismatch { std::string equation, computed; };
inline bool digit(char c){return c>='0' && c<='9';}
inline char first(std::string_view s){return s.empty()?'\0':s.front();}
inline void spaces(std::string_view& s){
    while(first(s)==' ' || first(s)=='\t')s.remove_prefix(1);
}
inline bool take(std::string_view& s,std::string_view token){
    if(!s.starts_with(token))return false;
    s.remove_prefix(token.size());
    return true;
}
inline bool amount(std::string_view& s,std::int64_t& value){
    spaces(s);
    if(!digit(first(s)))return false;
    value=0;
    unsigned n=0;
    while(digit(first(s))){
        if(++n>13)return false;
        value=value*10+s.front()-'0';
        s.remove_prefix(1);
    }
    value*=100;
    if(s.size()>1 && s[0]=='.' && digit(s[1])){
        value+=10*(s[1]-'0');
        s.remove_prefix(2);
        if(digit(first(s))){
            value+=s.front()-'0';
            s.remove_prefix(1);
        }
        if(digit(first(s)))return false;
    }
    return true;
}
inline std::string format(std::int64_t cents){
    auto number=cents<0?-cents:cents;
    auto result=(cents<0?"-":"")+std::to_string(number/100);
    if(number%100)result+="."+std::to_string(100+number%100).substr(1);
    return result;
}
inline bool boundary(std::string_view s,bool left){
    if(s.empty())return true;
    char c=left?s.back():s.front();
    if(c=='\n'||c=='\r'||c==':'||c==';')return true;
    if(left && (c=='='||c=='('))return true;
    if(!left && (c==')'||((c=='.'||c==',')&&(s.size()==1||!digit(s[1])))))return true;
    if(static_cast<unsigned char>(c)<128)return false;
    for(std::string_view sym:{"＋","－","−","×","÷","／","％","≈","±","．","＝","²","³","‰","·"})
        if(left?s.ends_with(sym):s.starts_with(sym))return false;
    return true;
}
inline std::optional<Mismatch> check(std::string_view text){
    if(text.size()>65536 || text.find('=')==text.npos)return {};
    for(std::size_t i=0;i<text.size();++i){
        if(!digit(text[i]) || (i && digit(text[i-1])))continue;
        auto before=text.substr(0,i);
        while(!before.empty() && (before.back()==' '||before.back()=='\t'))before.remove_suffix(1);
        if(!boundary(before,true))continue;
        auto s=text.substr(i);
        std::int64_t sum=0;
        if(!amount(s,sum))continue;
        // At most 16 terms of less than 10^15 hundredths each.
        for(int n=1;n<16;++n){
            spaces(s);
            bool minus=take(s,"-")||take(s,"−")||take(s,"－");
            if(!minus && !take(s,"+") && !take(s,"＋"))break;
            std::int64_t term=0;
            if(!amount(s,term))break;
            sum+=minus?-term:term;
            spaces(s);
            if(!take(s,"="))continue;
            spaces(s);
            const bool negative=take(s,"-")||take(s,"−")||take(s,"－");
            std::int64_t stated=0;
            if(!amount(s,stated))break;
            const auto length=text.size()-s.size()-i;
            spaces(s);
            if(length<=160 && boundary(s,false) && (negative?-stated:stated)!=sum)
                return Mismatch{std::string(text.substr(i,length)),format(sum)};
            break;
        }
    }
    return {};
}
} // namespace dimension::arithmetic_review
