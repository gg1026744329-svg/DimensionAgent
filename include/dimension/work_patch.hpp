#pragma once
#include <algorithm>
#include <cstddef>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace dimension::work_patch {
// Parse before touching the workspace. No fuzzy matching, path expansion or
// command execution. The caller resolves paths and enforces version stamps.
struct Hunk {
    std::string anchor;
    std::vector<std::string> lines;
    bool end = false;
};
struct File {
    std::string path;
    bool add = false;
    std::vector<Hunk> hunks;
};
inline std::string key(std::string path) {
    for(char& c:path){
        if(c=='\\') c='/';
        if(c>='A' && c<='Z') c+='a'-'A';
    }
    return path;
}
inline std::vector<File> parse(std::string_view input) {
    if(input.size()>122880 || input.find('\0')!=input.npos)
        throw std::invalid_argument("补丁为空、太长或含有空字符。");
    std::vector<File> files;
    bool start=false,closed=false;
    while(!input.empty()){
        auto lf=input.find('\n');
        auto line=input.substr(0,lf);
        input.remove_prefix(lf==input.npos?input.size():lf+1);
        if(line.ends_with('\r'))line.remove_suffix(1);
        if(line.find('\r')!=line.npos) throw std::invalid_argument("补丁含无效换行。");
        if(!start){
            if(line!="*** Begin Patch")throw std::invalid_argument("首行应为 *** Begin Patch");
            start=true; continue;
        }
        if(closed){
            if(!line.empty())throw std::invalid_argument("结束标记后不得含有其他内容。");
            continue;
        }
        if(line=="*** End Patch"){closed=true;continue;}
        constexpr std::string_view update="*** Update File: ",add="*** Add File: ";
        if(line.starts_with(update)||line.starts_with(add)){
            const bool is_add=line.starts_with(add);
            line.remove_prefix(is_add?add.size():update.size());
            if(files.size()>=16||line.empty()||line.size()>1024||line.find_first_of(":*?<>\"|\t")!=line.npos||
               line.front()=='/'||line.front()=='\\'||line.front()==' '||line.back()==' ')
                throw std::invalid_argument("每次最多 16 个不同的工作区相对路径。");
            const auto normalized=key(std::string(line));
            if(("/"+normalized+"/").find("/../")!=std::string::npos ||
               ("/"+normalized+"/").find("/./")!=std::string::npos ||
               normalized.find("//")!=std::string::npos ||
               std::any_of(files.begin(),files.end(),[&](const File& f){return key(f.path)==normalized;}))
                throw std::invalid_argument("补丁路径不合法或同一文件重复列出。");
            files.push_back({std::string(line),is_add,{}});
            continue;
        }
        if(files.empty())throw std::invalid_argument("请使用 *** Update File: 或 *** Add File: 标明相对路径。");
        auto& file=files.back();
        if(line=="@@"||line.starts_with("@@ ")){
            if(file.add || file.hunks.size()>=128 || (!file.hunks.empty()&&file.hunks.back().end))
                throw std::invalid_argument("无效分块或分块过多。新增文件请直接用 + 行。");
            file.hunks.push_back({line.size()>3?std::string(line.substr(3)):std::string{}, {}, false});
            continue;
        }
        if(line=="*** End of File" && !file.add && !file.hunks.empty()&&!file.hunks.back().end){
            file.hunks.back().end=true;continue;
        }
        if(line.empty()||(line[0]!='+' && (file.add || (line[0]!=' ' && line[0]!='-'))))
            throw std::invalid_argument("只支持新增或更新文本。行首用空格表示上下文、+ 新增、- 移除。删除文件请单独走回收站工具。");
        if(file.hunks.empty())file.hunks.push_back({});
        if(file.hunks.back().end)throw std::invalid_argument("文件末尾标记后不允许继续同一文件。");
        file.hunks.back().lines.emplace_back(line);
    }
    if(!closed||files.empty())throw std::invalid_argument("补丁缺少文件或 *** End Patch。");
    for(const auto& file:files){
        if(file.hunks.empty())throw std::invalid_argument("补丁缺少改动行。");
        for(const auto& h:file.hunks){
            bool changed=false,context=false;
            for(const auto& line:h.lines){
                changed|=line[0]!=' ';
                context|=line[0]!='+';
            }
            if(!changed||(!file.add&&!context))
                throw std::invalid_argument("修改块必须包含改动和原文。纯新增内容请附一行原文作为上下文。");
        }
    }
    return files;
}

inline std::string apply_file(const File& file, std::string_view original) {
    if(original.size()>1048576 || original.find('\0')!=original.npos)
        throw std::invalid_argument("只允许修改 1 MiB 内的 UTF-8 文本。");
    if(file.add && !original.empty())throw std::invalid_argument("新增文件已存在。");
    constexpr std::string_view bom="\xef\xbb\xbf";
    std::string out;
    if(original.starts_with(bom)){out.append(bom);original.remove_prefix(3);}
    struct Row {std::string_view text,eol;};
    std::vector<Row> rows;
    const bool terminated=original.ends_with('\n');
    std::string_view fallback="\n";
    while(!original.empty()){
        const auto lf=original.find('\n');
        const auto length=lf==original.npos?original.size():lf+1;
        const auto line=original.substr(0,length);
        auto eol=line.ends_with("\r\n")?2u:line.ends_with('\n')?1u:0u;
        rows.push_back({line.substr(0,length-eol),line.substr(length-eol)});
        if(rows.size()==1 && eol)fallback=rows.back().eol;
        original.remove_prefix(length);
    }
    std::size_t cursor=0,comparisons=0;
    auto copy_row=[&]{const auto& r=rows[cursor++];out.append(r.text);out.append(r.eol);};
    for(const auto& h:file.hunks){
        std::vector<std::string_view> context;
        for(const auto& line:h.lines)if(line[0]!='+')context.emplace_back(std::string_view(line).substr(1));
        std::size_t pos=cursor,matches=0;
        if(!file.add) {
            bool anchored=h.anchor.empty();
            for(std::size_t i=cursor;i+context.size()<=rows.size();++i){
                if(++comparisons>12000000)throw std::invalid_argument("匹配范围过大，请分段提交。");
                if(!anchored){
                    if(rows[i].text==h.anchor)anchored=true;
                    continue;
                }
                if(h.end&&i+context.size()!=rows.size())continue;
                std::size_t n=0;
                for(;n<context.size();++n){
                    if(++comparisons>12000000)throw std::invalid_argument("补丁匹配范围过大。");
                    if(rows[i+n].text!=context[n])break;
                }
                if(n!=context.size())continue;
                if(++matches>1)throw std::invalid_argument("补丁上下文匹配多处，请补充原文。");
                pos=i;
            }
            if(!matches)throw std::invalid_argument("补丁上下文无法匹配，请先用 read_file 重读原文。");
        }
        while(cursor<pos)copy_row();
        auto eol=cursor<rows.size()&&!rows[cursor].eol.empty()?rows[cursor].eol:
            (cursor>0&&!rows[cursor-1].eol.empty()?rows[cursor-1].eol:fallback);
        std::vector<std::string_view> deleted;
        std::size_t replaced=0;
        bool appended=false;
        for(const auto& line:h.lines){
            if(line[0]==' '){
                if(!rows[cursor].eol.empty())eol=rows[cursor].eol;
                copy_row(); deleted.clear();replaced=0;appended=false;
            }else if(line[0]=='-'){
                auto ending=rows[cursor++].eol;
                if(!ending.empty())eol=ending;
                deleted.push_back(ending);
            }else{
                if(!appended && cursor && rows[cursor-1].eol.empty() && deleted.empty())out.append(eol);
                auto ending=eol;
                if(replaced<deleted.size()){
                    const auto old=deleted[replaced++];
                    if(!old.empty())ending=old;
                }
                out.append(line,1);out.append(ending);appended=true;
            }
        }
        if(!file.add && appended && cursor==rows.size()&&!terminated && out.ends_with('\n'))
            out.resize(out.size()-(out.ends_with("\r\n")?2:1));
    }
    while(cursor<rows.size())copy_row();
    if(out.size()>1048576)throw std::invalid_argument("补丁结果超过 1 MiB 上限。");
    return out;
}
} // namespace dimension::work_patch
