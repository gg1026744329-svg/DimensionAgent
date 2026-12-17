// Application::Impl: preflight the complete patch, then atomically publish
// each file through the same path guards, backup hook and locks as write_file.
// Cross-file publication is not a disk transaction. Report partial commits.
ToolExecution apply_work_patch(const RunExecutionContext& ctx,const fs::path& root,
        const std::string& scope,const Json& args,std::stop_token stop) {
    struct Prepared {
        std::string relative,previous,content,hash;
        fs::path target;
        bool whole;
    };
    std::vector<Prepared> pending;
    std::set<std::wstring> paths;
    std::size_t size=0;
    auto reject=[](std::string reason){
        return ToolExecution{std::move(reason),true,O{{"no_side_effects",true}}};
    };
    if(!ctx.track_file)return reject("当前调用没有可校验的文件记录。");
    try {
        auto sections=work_patch::parse(required_string(args,"patch"));
        // Cheap path and version checks precede every write, even in a new file.
        for (const auto& file:sections) {
            if(stop.stop_requested())return reject("补丁已取消，未写入。");
            const auto target=confined(root,file.path);
            if(!paths.insert(normalized_file_key(target)).second)return reject("同一文件只能在补丁中出现一次。");
            if(auto review=review_directory(ctx,root,target.parent_path(),scope=="project",args))return *review;
            std::string before,sha;
            bool whole=file.add;
            if(file.add){
                if(fs::exists(native_path(target)))return reject(file.path+" 已存在。请先读取，再使用 Update File。");
            } else {
                const auto it=ctx.patch_versions.find(work_patch::key(file.path));
                if(it==ctx.patch_versions.end())return reject("请先用 read_file 读取 "+file.path+"，获得版本后再提交补丁。");
                sha=it->second.first;
                whole=it->second.second;
                before=read_file(target,1048576);
                if(sha!=digest(before))return reject(file.path+" 在读取后已被修改。请重新读取并保留并发修改。");
                if(!before.empty() && !MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,before.data(),static_cast<int>(before.size()),nullptr,0))
                    return reject("补丁仅支持 UTF-8 文本。");
            }
            auto after=work_patch::apply_file(file,before);
            if(!file.add&&after==before)return reject(file.path+" 的补丁没有产生变化，请核对当前文件。");
            size+=after.size();
            if(size>4*1024*1024)return reject("这批修改过大，请按文件拆分。");
            auto hash=digest(after);
            pending.push_back({file.path,std::move(sha),std::move(after),std::move(hash),target,whole});
        }
    } catch(const std::exception& e) {return reject(e.what());}

    ToolExecution result;
    A saved;
    O proofs;
    bool uncertain=false;
    for(const auto& item:pending){
        try {
            write_file_locked(root,item.target,item.content,[&](std::string_view,std::string_view content){
                if(scope=="project"){
                    std::lock_guard guard(tools_mutex);
                    record_project_file_backup(ctx.run_id,item.relative,item.target,std::string(content));
                }
            },stop,std::string_view(item.previous));
            uncertain=true;
            const auto full=utf8(item.target);
            if(digest(read_file(item.target,1048576))!=item.hash)
                throw std::runtime_error("写入后文件又发生了变化，请重读并合并。");
            result.artifacts.push_back(full);
            proofs[full]=O{{"root",utf8(root)},{"scope",scope},{"sha256",item.hash},{"bytes",double(item.content.size())}};
            saved.push_back(O{{"scope",scope},{"path",item.relative},{"sha256",item.hash},{"wholeFile",item.whole}});
            uncertain=false;
        }catch(const std::exception& e){
            const auto* atomic=dynamic_cast<const AtomicFileError*>(&e);
            uncertain=uncertain||(atomic&&atomic->committed);
            result.error=true;
            result.result="补丁在 "+item.relative+" 处停止。已核实写入 "+std::to_string(saved.size())+
                          " 个文件。先核对现有版本，只补余下修改。"+e.what();
            break;
        }
    }
    result.file_proofs=std::move(proofs);
    if(!result.error){
        result.verification="Patch verified for "+std::to_string(saved.size())+" file(s)";
        result.result="补丁已逐文件写入并回读核对。";
    }
    result.metadata=O{{"scope",scope},{"files",saved},{"no_side_effects",saved.empty()&&!uncertain}};
    return result;
}
