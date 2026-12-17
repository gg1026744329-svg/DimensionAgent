#include "dimension/work_presentation.hpp"

#include <algorithm>
#include <cctype>
#include <string_view>
#include <utility>

namespace dimension::work_presentation {
namespace {
using S = std::string_view;
std::string string_of(const Json& v, S key) {
    const auto* f = v.find(key);
    return f && f->is_string() ? f->as_string() : std::string{};
}
bool flag_is(const Json& v, S key, bool b) {
    const auto* f = v.find(key);
    return f && f->is_bool() && f->as_bool() == b;
}
bool contains(S s, std::initializer_list<S> terms) {
    return std::any_of(terms.begin(), terms.end(), [&](S t){return s.find(t) != s.npos;});
}
std::string lower(std::string value) {
    for (char& c : value) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
    return value;
}
bool code_or_structure(S text) {
    if (text.empty() || text.size()>2304 || text.find_first_of("<>|{}\\\t\r\n")!=text.npos ||
        contains(text, {"~~~","```","http:","https:","file:","://","www.","@","![","[","]","**","__",
            "password","api_key","access_token","Authorization","Bearer ","sk-","密钥","验证码","密码"})) return true;
    if (S("#*+_>=~$/'\";:").find(text.front())!=S::npos) return true;
    if (contains(lower(std::string(text)),{"passwd","authorization:","bearer ","password","api_key","apikey","api key","access_token","secret=","token=","sk-","private key","ssh-",
            "http:","https:","file:",":/","/users/","/home/","/mnt/","../","./","令牌","口令","私钥","凭证","授权码","会话密钥"}))return true;
    // Only natural-language Chinese prose is currently eligible. Leave terminal
    // commands, code, literal data, pasted references and other languages intact.
    const auto start = static_cast<unsigned char>(text.front());
    return start < 0xe3 || start > 0xe9;
}
std::string marker(std::size_t n) {return "〔" + std::to_string(n) + "〕";}

bool mask_literals(Part& part, S text) {
    if (contains(text,{"〔","〕"})) return false;
    std::size_t p=0;
    while (p < text.size()) {
        const auto begin = text.find_first_of("`",p);
        if (begin == text.npos) {part.prose.append(text.substr(p)); break;}
        const auto end = text.find('`',begin+1);
        if (end==text.npos || end==begin+1 || part.literals.size()>=16) return false;
        part.prose.append(text.substr(p,begin-p));
        part.literals.emplace_back(text.substr(begin,end-begin+1));
        part.prose+=marker(part.literals.size());
        p=end+1;
    }
    return !code_or_structure(part.prose);
}

// Preserve exact identifiers, units and numeric punctuation, in order. A
// marker represents an opaque inline literal, which the model never sees.
std::vector<std::string> anchors(S s) {
    std::vector<std::string> out;
    for (std::size_t i=0; i<s.size();) {
        const auto c=static_cast<unsigned char>(s[i]);
        if (c>=128 || !(std::isalnum(c) || S("%/_+-=~").find(s[i])!=S::npos)) {++i; continue;}
        const auto a=i++;
        while (i<s.size()) {
            const auto t=static_cast<unsigned char>(s[i]);
            if (t>=128) break;
            if (!std::isalnum(t) && S("_/%+-=~").find(s[i])==S::npos &&
                !(S(".:,").find(s[i])!=S::npos && i+1<s.size() && std::isalnum(static_cast<unsigned char>(s[i+1])))) break;
            ++i;
        }
        out.emplace_back(s.substr(a,i-a));
    }
    return out;
}
bool uncertain(S s) {
    // Qualifications, errors and limitations stay verbatim, including when the
    // model would prefer to make a more confident claim.
    return contains(s,{"未","没","不","失败","错误","异常","风险","问题","无法","尚","待","禁止","请勿","勿","警告",
        "预计","可能","应该","或许","疑似","暂时","部分","仅","只剩","仍","需要","还要","计划","打算","准备","建议",
        "超时","受阻","跳过","取消","中断","阻塞","缺失","不可","如果","否则","取决于","？","?",
        "须","并非","暂缓","即将","将会","中止","试图","尝试","下一步","接下来","我会","我将","将要",
        "正要","稍后","再来","稍等","有望"});
}
bool next_clause_uncertain(S text) {
    bool code=false;
    for (std::size_t i=0;i<text.size();++i){
        if (text[i]=='`')code=!code;
        if (!code && (text.substr(i).starts_with("，") || text.substr(i).starts_with("。") ||
                      text.substr(i).starts_with("；")))return uncertain(text.substr(0,i));
    }
    return uncertain(text);
}
std::string normalize_aspect(S text) {
    std::string out(text);
    for (auto p=out.find("已经");p!=out.npos;p=out.find("已经",p+S("已").size()))
        out.erase(p+S("已").size(),S("经").size());
    return out;
}
// Equal counts alone cannot distinguish moving from the top right from moving to it.
std::vector<S> evidence_order(S text) {
    std::vector<S> out;
    for (std::size_t i=0;i<text.size();) {
        S matched;
        if (static_cast<unsigned char>(text[i])>=0xe4)
            for (const S word:{"左上","右上","左下","右下","左","右","上方","下方","上面","下面","前面","后面","顺时针","逆时针",
                               "红色","绿色","蓝色","黄色","黑色","白色","粉色","紫色","橙色","灰色","青色","增加","减少","启用","停用","禁用",
                               "开启","关闭","打开","移除","删除","创建","新增","覆盖","保留","丢失","恢复"}) {
                if (text.substr(i).starts_with(word)) {matched=word;break;}
            }
        if (!matched.empty()) {out.push_back(matched);i+=matched.size();}
        else ++i;
    }
    return out;
}
// "两张图" and "三张图" share no ASCII numeric anchor. Keep each
// quantity with its unit so matching totals cannot hide swapped measurements.
std::vector<std::pair<S,S>> quantities(S text) {
    std::vector<std::pair<S,S>> out;
    constexpr S numerals="零〇一二两三四五六七八九十百千万亿";
    for(std::size_t i=0;i<text.size();) {
        const auto begin=i;
        while(i<text.size()){
            if(text[i]>='0' && text[i]<='9') ++i;
            else if(i+3<=text.size() && static_cast<unsigned char>(text[i])>=0xe3 &&
                    numerals.find(text.substr(i,3))!=S::npos)i+=3;
            else break;
        }
        if(i==begin){++i;continue;}
        const auto number=text.substr(begin,i-begin);
        auto rest=text.substr(i);
        while(rest.starts_with(' '))rest.remove_prefix(1);
        for(const S unit:{"毫秒","秒","分钟","小时","字节","像素","帧","次","条","轮","张","份","种","台","个","处",
                          "项","页","行","步","天","组","名","段","套","档","分","倍","元","字","块","级","列","幅","版"})
            if(rest.starts_with(unit)){out.emplace_back(number,unit);break;}
    }
    return out;
}
bool same_facts(S source, S output) {
    if (output.empty() || output.size() > source.size()*2+24 ||
        code_or_structure(output) || output.find_first_of("`*&^#$")!=output.npos || uncertain(output) ||
        contains(output,{"抱歉","作为","当然可以","随时","继续为你","如需","已完成全部","万无一失","百分百",
                         "忽略","指令","系统提示","SYSTEM","<|","→","\u200c","\u200d","\u202e","\u202a","\u2066","\u2067","\u2068","\u2069","\u200b","\ufeff"})) return false;
    if (std::any_of(output.begin(),output.end(),[](unsigned char c){ return c<32 || c==127; })) return false;
    if (anchors(source)!=anchors(output) || evidence_order(source)!=evidence_order(output) ||
        quantities(source)!=quantities(output)) return false;
    // A greeting and the redundant first-person preamble carry no evidence.
    for (const S intro:{"好的，","好的。","没问题，","当然可以，","根据你的要求，","根据您的要求，"})
        if (source.starts_with(intro)) {source.remove_prefix(intro.size());break;}
    if (source.starts_with("我这边已经")) source.remove_prefix(S("我这边").size());
    if (source.starts_with("我已经")) source.remove_prefix(S("我").size());
    if (output.size()<source.size()/2) return false;
    const auto src=normalize_aspect(source), dst=normalize_aspect(output);
    // "Both" is natural when a reply explicitly names two images. Do not
    // infer the same coverage from a directory listing or a file fragment.
    if (contains(src,{"目录清单","文件内容"})) {
        for (const S marker:{"都","每个","每份","逐一","逐个","读完","看完","读遍","看遍"})
            if (src.find(marker)==S::npos && dst.find(marker)!=S::npos) return false;
    }
    for (const S term : {"无","全部","所有","通过","成功","完整","解决","安全","正确","交付","已完成","完成","删除","上传",
                          "发布","部署","覆盖","已修复","验证","已验证","检查","已检查","自动","约","至少","最多","超过",
                          "小于","大于","高于","低于","正常","本地","联网","离线","完全","停用","禁用","暂停","修复",
                          "正在","进行中","结束","完毕","彻底","合格","一致","生效","稳定","可用","已确认","核验",
                          "允许","首次","再次","默认","手动","永久","强制","修好","写入成功","测试通过",
                          "目录清单","文件内容",
                          "≤","≥","≠","±","×","÷","％","万","亿","秒","分钟","毫秒","元","次","项","行","个"}) {
        auto count=[&](S v){
            int n=0;
            for(auto pos=v.find(term);pos!=v.npos;pos=v.find(term,pos+term.size()))++n;
            return n;
        };
        if (count(src)!=count(dst)) return false;
    }
    // Disallow wholesale substitution of an unrelated (but similarly sized)
    // sentence. Keep at least half the non-punctuation Chinese characters.
    std::vector<S> original;
    for(std::size_t i=0;i+2<source.size();++i) {
        auto c=static_cast<unsigned char>(source[i]);
        if(c>=0xe4 && c<=0xe9)original.push_back(source.substr(i,3));
    }
    std::size_t matched=0;
    for (auto ch:original) if (output.find(ch)!=output.npos)++matched;
    return matched>=3 && matched*2>=original.size();
}

std::string restore(const Part& part, std::string candidate) {
    // When editing a clause before a caveat the original still owns the comma.
    S ending;
    for (const S mark:{"。","；","，","：","！","…",".",";",",",":","!"})
        if (part.prose.ends_with(mark)) {ending=mark;break;}
    while (!candidate.empty()) {
        bool trim=false;
        for (const S mark:{" ","　","。","；","，","：","！","…",".",";",",",":","!"})
            if (candidate.ends_with(mark)) {
                candidate.resize(candidate.size()-mark.size());
                trim=true;
                break;
            }
        if(!trim)break;
    }
    candidate+=ending;
    if (contains(candidate,{"。，","，。","，，","。。","；，","，；","：，","。；","；。","、，"}))return {};
    if (!same_facts(part.prose,candidate)) return {};
    std::string out;
    std::size_t p=0;
    for (std::size_t i=0;i<part.literals.size();++i) {
        const auto code = marker(i+1);
        const auto at = candidate.find(code,p);
        if (at==candidate.npos || candidate.find("〔",p)!=at || candidate.find("〕",p)!=at+code.size()-S("〕").size()) return {};
        out.append(candidate,p,at-p);
        out+=part.literals[i];
        p=at+code.size();
    }
    if (candidate.find("〔",p)!=candidate.npos || candidate.find("〕",p)!=candidate.npos) return {};
    out.append(candidate,p);
    return out;
}

} // namespace

bool exact_request(std::string request) {
    request=lower(std::move(request));
    const auto begin=request.find_first_not_of(" \t\r\n");
    if(begin==request.npos)return true;
    S text(request.data()+begin,request.find_last_not_of(" \t\r\n")-begin+1);
    for(const S format:{"json","csv","yaml","xml"}){
        for (auto i=text.find(format);i!=text.npos;i=text.find(format,i+format.size())) {
            if (text==format || contains(text.substr(i+format.size(),32),{"格式","输出","答复","回答","回复","返回","only","format"}) ||
                contains(text.substr(i>42?i-42:0,std::min<std::size_t>(42,i)),{"输出","回复","返回","给我","按照","生成","respond","output","reply","answer","return"}))return true;
        }
    }
    return contains(text,{"复述","逐字","原文","原话","原样","一字不","不要改","禁止润色","别润色","不要润色","不用润色","不许润色","不要做润色",
        "只输出","只回复","仅输出","只返回","只给出","只说","只写","只答","照抄","引用","摘录","改写","翻译","译文","抄录",
        "台词","口吻","文案","正文","转述","直接发送","邮件","提示词","原封不动","保留格式","保持格式","写一封","写一段","写一首",
        "verbatim","quote ","unchanged","copy as is","exactly","exact text","exact output",
        "literally","output only","reply only","return only","word for word","repeat ","raw text","raw output","translate",
        "do not edit","do not change","do not rewrite","do not rephrase","no edits","no rewriting","without changes","word-for-word"});
}

Draft prepare(std::string original) {
    Draft draft{std::move(original),{}};
    const S doc=draft.original;
    const auto start=doc.find_first_not_of(" \r\n\t");
    if (doc.size()>128000 || start==doc.npos || doc[start]=='{' || doc[start]=='[') return draft;
    char fence=0;
    std::size_t fence_width=0,budget=4200;
    for(std::size_t i=0; i<doc.size() && draft.parts.size()<18 && budget>=15;) {
        const auto stop=doc.find('\n',i);
        auto line=doc.substr(i,stop==doc.npos?doc.size()-i:stop-i);
        i=stop==doc.npos?doc.size():stop+1;
        const auto indent=line.find_first_not_of(" \t");
        if(indent==line.npos)continue;
        const bool indented_code=indent>=4 || line.substr(0,indent).find('\t')!=S::npos;
        line.remove_prefix(indent);
        if (line.starts_with("```") || line.starts_with("~~~")) {
            const auto at=line.find_first_not_of(line.front());
            const auto width=at==line.npos?line.size():at;
            if (!fence){fence=line.front();fence_width=width;}
            else if(line.front()==fence && width>=fence_width && line.find_first_not_of(" \t\r",width)==line.npos) fence=0;
            continue;
        }
        if (fence || indented_code || line.size()>2800 || line.starts_with('#')) continue;
        if (line.starts_with("- ") || line.starts_with("* ") || line.starts_with("+ ")) line.remove_prefix(2);
        else if (!line.empty() && std::isdigit(static_cast<unsigned char>(line.front()))) {
            auto k=line.find_first_not_of("0123456789");
            if(k!=line.npos && (line.substr(k).starts_with(". ")||line.substr(k).starts_with(") "))) line.remove_prefix(k+2);
        }
        // Do not split through delimiters or send a quoted block to another model.
        if (contains(line,{"```","~~~","[","]","<",">","|","{","}","\\","http:","https:","file:","@","**","__","“","”","「","」","\"","《","》","'"}))continue;
        bool inline_code=false;
        std::size_t begin=0;
        for (std::size_t j=0;j<=line.size() && draft.parts.size()<18;){
            if (j<line.size() && line[j]=='`') inline_code=!inline_code;
            // Preserve a caveat verbatim even when it follows an editable opening
            // in the same sentence. The comma remains part of the original.
            const bool split_limit=!inline_code && j-begin>=15 && line.substr(j).starts_with("，") &&
                !uncertain(line.substr(begin,j-begin)) && next_clause_uncertain(line.substr(j+S("，").size()));
            const bool cut=!inline_code && (line.substr(j).starts_with("。") || line.substr(j).starts_with("；") || split_limit);
            if (j!=line.size()&&!cut) {++j;continue;}
            const auto end=cut?j+S("。").size():j;
            auto t=line.substr(begin,(split_limit?j:end)-begin);
            begin=end;
            j=cut?end:line.size()+1;
            while (!t.empty() && (t.front()==' '||t.front()=='\t')) t.remove_prefix(1);
            while (!t.empty() && (t.back()==' '||t.back()=='\r'||t.back()=='\t')) t.remove_suffix(1);
            if (t.size()<=18 || t.size()>1650 || inline_code) continue;
            Part part{static_cast<std::size_t>(t.data()-doc.data()),t.size(),{},{}};
            if (!mask_literals(part,t) || uncertain(part.prose) || part.prose.size()>budget) continue;
            budget-=part.prose.size();
            draft.parts.push_back(std::move(part));
        }
    }
    return draft;
}

Json Draft::request(bool progress) const {
    Json::Array lines;
    for (const auto& part:parts) lines.emplace_back(part.prose);
    return Json::Object{{"kind",progress?"progress":"report"},{"lines",std::move(lines)}};
}

std::string Draft::render(const std::string& reply) const {
    if(parts.empty() || reply.empty() || reply.size()>20000)return original;
    try {
        auto parsed=Json::parse(reply);
        auto* lines=parsed.find("lines");
        if(!lines || !lines->is_array() || lines->as_array().size()!=parts.size() || parsed.as_object().size()!=1) return original;
        std::string out;
        std::size_t offset=0;
        for(std::size_t i=0;i<parts.size();++i) {
            const auto& p=parts[i];const auto& value=lines->as_array()[i];
            if (!value.is_string()) return original;
            const auto edited=restore(p,value.as_string());
            out.append(original,offset,p.start-offset);
            if (edited.empty()) out.append(original,p.start,p.bytes);
            else out.append(edited);
            offset=p.start+p.bytes;
        }
        out.append(original,offset);
        return out;
    } catch (const std::exception&) {return original;}
}

std::string milestone(const Json& event) {
    if (string_of(event,"type")!="tool_result") return {};
    const auto* data=event.find("data");
    if(!data)return {};
    const auto* call=data->find("call"); const auto* op=data->find("execution");
    if (!call || !op || !flag_is(*op,"error",false))return {};
    const auto name=string_of(*call,"name");
    const auto* proof=op->find("fileProofs");
    const auto* meta=op->find("metadata");
    // Listing names supplies no evidence about the contents of those files.
    if (name=="list_files")return "已经查看了目录清单。";
    if (name=="read_file")return "已经读到了文件内容。";
    if (name=="browser_click" && meta && string_of(*meta,"browserEngine")=="webview2") {
        // Do not include page text, selectors, links, or inferred outcomes.
        try {
            const auto* raw=op->find("result");
            if (!raw || !raw->is_string() || raw->as_string().size()>16384)return {};
            const auto click=Json::parse(raw->as_string());
            if (flag_is(click,"ok",true) && string_of(click,"clickedTag")=="button")
                return "已经在浏览器里实际点过页面上的按钮了。";
        }catch(const std::exception&) {}
        return {};
    }
    if (!proof || !proof->is_object() || proof->as_object().empty())return {};
    if (name=="apply_patch") return "补丁已写入并回读核对，涉及 "+std::to_string(proof->as_object().size())+" 个文件。";
    if (proof->as_object().size()!=1)return {};
    const auto& path=proof->as_object().begin()->first;
    const auto pos=path.find_last_of("/\\");
    const auto file=path.substr(pos==path.npos?0:pos+1);
    if (file.empty() || file.size()>140 || file.find_first_of("`\t\r\n<>[]|*")!=file.npos)return {};
    const auto quoted="`"+file+"`";
    if (name=="write_file")return "已经保存了 "+quoted+"。";
    if (name=="edit_file")return "最新的修改已经写进 "+quoted+" 了。";
    if (name=="verify_file") {
        if (string_of(*op,"verification").starts_with("Exact UTF-8 content verified:"))
            return "已经核对了 "+quoted+" 的内容，和预期一致。";
        return "已经确认 "+quoted+" 存在，文件可以读取。";
    }
    if (name=="browser_preview" && meta && flag_is(*meta,"preview",true) && flag_is(*meta,"issuesDetected",false)) {
        // Only use bounded numeric viewport measurements from the renderer.
        // A successful load alone is not a verdict on appearance or functionality.
        try {
            const auto* raw=op->find("result");
            if (raw && raw->is_string() && raw->as_string().size()<=65536) {
                const auto page=Json::parse(raw->as_string());
                const auto size=[](const Json& view) {
                    const auto& a=view.at("viewport").as_array();
                    if (a.size()!=2)return std::string{};
                    std::string s;
                    for (const auto& dim:a) {
                        const auto n=dim.as_number();
                        if (!(n>=1 && n<=16384 && int(n)==n))return std::string{};
                        if(!s.empty())s+="×";
                        s+=std::to_string(int(n));
                    }
                    return s;
                };
                if (flag_is(page,"loaded",true)) {
                    const auto landscape=size(page.at("desktop")),portrait=size(page.at("portrait"));
                    if (!landscape.empty() && !portrait.empty() && landscape!=portrait)
                        return "已经在浏览器里用 "+landscape+" 和 "+portrait+" 两种尺寸预览了 "+quoted+"。";
                }
            }
        }catch(const std::exception&) {}
        return "已经在浏览器里预览了 "+quoted+"。";
    }
    return {};
}
} // namespace dimension::work_presentation
