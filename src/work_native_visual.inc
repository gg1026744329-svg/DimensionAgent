// Application::Impl. Use the executing model, independently of the selected
// character and title/summary model. Unknown routes opt in via the explicit
// image tool, never by automatically attaching a local page.
enum class WorkVision { text, unknown, images };
WorkVision work_vision(const RunExecutionContext& ctx) {
    const auto route=obj(work->brief_json(ctx.run_id),"actualRoute");
    auto name=ascii_lower(str(route,"model"));
    const auto id=str(route,"providerId");
    if(!id.empty()&&options.provider_file.empty()){
        try {
            const auto spec=obj(obj(provider(id),"entry"),"spec");
            if(const auto* enabled=spec.find("supportsVision");enabled&&enabled->is_bool()&&str(spec,"model")==str(route,"model"))
                return enabled->as_bool()?WorkVision::images:WorkVision::text;
        }catch(...){}
    }
    if(const auto p=name.rfind('/');p!=std::string::npos)name.erase(0,p+1);
    if(deepseek_flash_model(name)||name=="deepseek-v4.1-flash-1214"||
       name.starts_with("gpt-4o")||name.starts_with("gpt-4.1")||name.starts_with("gpt-5")||
       name.starts_with("gpt-6")||name.starts_with("gemini-2")||name.starts_with("gemini-3")||
       name.starts_with("claude-3")||name.starts_with("claude-4")||name.starts_with("claude-sonnet-")||
       name.starts_with("claude-opus-")||name.starts_with("claude-haiku-")||name.find("qwen-vl")!=std::string::npos||
       name.find("qwen2.5-vl")!=std::string::npos||name.find("qwen3-vl")!=std::string::npos)
        return WorkVision::images;
    if(name=="deepseek-v4-pro"||name=="deepseek-reasoner"||name=="deepseek-chat"||
       name.starts_with("deepseek-r1")||name.starts_with("deepseek-v3")||name=="gpt-3.5-turbo")
        return WorkVision::text;
    return WorkVision::unknown;
}

ToolExecution view_work_image(const RunExecutionContext& ctx,const fs::path& root,const fs::path& file,
                              const std::string& scope,const Json& args,std::stop_token stop) {
    auto fail=[](std::string message){return ToolExecution{std::move(message),true,O{{"no_side_effects",true}}};};
    const auto frame=num(args,"frame",0), edge=num(args,"maxEdge",1024);
    if(!args.find("scope")||frame!=std::floor(frame)||frame<0||frame>255||
       edge!=std::floor(edge)||edge<64||edge>1024)
        return fail("图片需要相对 path、scope、从 0 开始的 frame，maxEdge 为 64 至 1024。");
    if(auto review=review_directory(ctx,root,file.parent_path(),scope=="project",args))return *review;
    try {
        const auto path=native_path(file);
        if(!fs::is_regular_file(path)||fs::hard_link_count(path)!=1)
            return fail("仅支持工作区内的普通图片文件。");
        if(stop.stop_requested())return fail("图片检查已取消。");
        const auto bytes=read_file(file,ImageLimits{}.max_bytes);
        const bool attach=!flag(args,"infoOnly")&&work_vision(ctx)!=WorkVision::text;
        ImagePreview preview;
        if(attach)preview=image_preview(bytes,static_cast<unsigned>(frame),static_cast<unsigned>(edge));
        else preview.source=inspect_image(bytes);
        const auto& info=preview.source;
        if(frame>=info.frames)return fail("图片帧编号超出范围，请从 0 开始选择。");
        if(stop.stop_requested())return fail("图片检查已取消。");
        const auto sha=digest(bytes),rel=str(args,"path");
        O description{{"path",rel},{"scope",scope},{"mime",info.mime},{"width",static_cast<double>(info.width)},
                      {"height",static_cast<double>(info.height)},{"frames",static_cast<double>(info.frames)},
                      {"bytes",static_cast<double>(bytes.size())},{"sha256",sha},{"imageAttached",attach}};
        ToolExecution result;
        if(attach) {
            description["frame"]=frame;
            description["previewWidth"]=static_cast<double>(preview.width);
            description["previewHeight"]=static_cast<double>(preview.height);
            description["note"]="只提供所选解码帧，不代表完整动效。";
            result.images.push_back({"image/png",encode_base64_bytes(preview.png),preview.width,preview.height});
        }else description["note"]="仅核验格式和尺寸。没有发送图片像素，不能据此判断画面内容。";
        result.result=Json(std::move(description)).dump();
        result.metadata=O{{"scope",scope},{"path",rel},{"imageAttached",attach},{"sha256",sha}};
        // A file in the user's project is evidence of what we inspected.
        // Only a separate production receipt can add it to the export. The
        // isolated task directory contains outputs made for this run.
        if(scope=="task") result.artifacts={utf8(file)};
        else result.metadata["observationOnly"]=true;
        result.file_proofs=O{{utf8(file),O{{"root",utf8(root)},{"scope",scope},{"sha256",sha},{"bytes",double(bytes.size())}}}};
        result.verification=(attach?"已解码图片的指定帧 frame="+std::to_string(static_cast<unsigned>(frame))+" ":
            "仅核实图片格式和尺寸 ")+rel+" SHA256="+sha;
        return result;
    }catch(const ImageAssetError& ex){return fail(ex.what());}
    catch(const std::exception&){return fail("无法读取该图片，检查工作区路径和 8 MiB 文件上限。");}
}
