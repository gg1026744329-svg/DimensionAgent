// Application::Impl. Use the executing model, independently of the selected
// character and title/summary model. Unknown routes opt in via the explicit
// image tool, never by automatically attaching a local page.
enum class WorkVision { text, unknown, images };
WorkVision route_vision(const std::string& id,const std::string& model) {
    auto name=ascii_lower(model);
    if(!id.empty()&&options.provider_file.empty()){
        try {
            const auto spec=obj(obj(provider(id),"entry"),"spec");
            if(const auto* enabled=spec.find("supportsVision");enabled&&enabled->is_bool()&&str(spec,"model")==model)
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

WorkVision work_vision(const RunExecutionContext& ctx) {
    if(ctx.visual)return route_vision(ctx.visual->provider,ctx.visual->model);
    const auto route=obj(work->brief_json(ctx.run_id),"actualRoute");
    return route_vision(str(route,"providerId"),str(route,"model"));
}

static Json visual_edge_schema() {
    return O{{"type","integer"},{"minimum",64},{"maximum",int(visual_max_edge)}};
}
static Json visual_zoom_schema() {
    return O{{"type","integer"},{"minimum",1},{"maximum",4},
        {"description","仅配合 region。默认 1 原像素，读小字建议 2，特别细小可用 3 或 4。放大只辅助辨读，像素测量须用 1。"}};
}
static Json visual_frame_schema() {
    return O{{"type","integer"},{"minimum",0},{"maximum",255}};
}
static Json visual_region_schema() {
    const auto pixels=[](int min){return O{{"type","integer"},{"minimum",min},{"maximum",int(visual_source_limits.max_axis)}};};
    auto result=schema({{"x",pixels(0)},{"y",pixels(0)},{"width",pixels(1)},{"height",pixels(1)}},{"x","y","width","height"});
    result["description"]="原图所选帧左上角为 (0,0)，以原图像素裁切。字小、表格密集或需检查局部时用它复读。";
    return result;
}
static ModelTool visual_tool() {
    return {"view_image","只读工作区 PNG、JPEG、GIF、WebP（32 MiB 以内）。默认全图，长边最大 4096，frame 从 0 开始。"
        "先看全貌，细节用 region 从原图复读，小字可加 zoom=2，可传上次 sha256 作为 expectedSha256。"
        "多图、多帧或多区域同轮并列查看，按调用 ID 核对，勿混用写入、桌面或浏览器操作。仅下一次请求附图。"
        "infoOnly=true 或纯文本模型只验格式尺寸，回执不证明画面合格。",
        schema({{"scope",O{{"type","string"},{"enum",A{"task","project"}}}},{"path",O{{"type","string"}}},
            {"frame",visual_frame_schema()},{"maxEdge",visual_edge_schema()},{"zoom",visual_zoom_schema()},{"region",visual_region_schema()},
            {"expectedSha256",O{{"type","string"}}},{"infoOnly",O{{"type","boolean"}}},
            {"instructionRevision",O{{"type","string"}}}},{"path","scope"})};
}

struct PictureRead {
    unsigned frame=0,edge=visual_max_edge;
    ImageView view;
    bool insufficient=false;
};
static PictureRead picture_read(const Json& args,const std::optional<VisualRequest>& allowance,bool metadata_only) {
    PictureRead request;
    auto& v=request.view;
    const auto number=[](const Json& object,const char* key,unsigned low,unsigned high,unsigned fallback) {
        const auto* field=object.find(key);
        if(!field)return fallback;
        const auto value=field->is_number()?field->as_number():-1;
        if(value<low || value>high || std::floor(value)!=value)
            throw ImageAssetError(400,"image_argument",std::string(key)+" 需为 "+std::to_string(low)+" 至 "+std::to_string(high)+" 的整数。");
        return static_cast<unsigned>(value);
    };
    request.frame=number(args,"frame",0,255,0);
    request.edge=number(args,"maxEdge",64,visual_max_edge,visual_max_edge);
    if(const auto* field=args.find("infoOnly");field && !field->is_bool())
        throw ImageAssetError(400,"image_argument","infoOnly 应为布尔值。");
    if(const auto* region=args.find("region")) {
        if(!region->is_object() || region->as_object().size()!=4 ||
           !region->find("x") || !region->find("y") || !region->find("width") || !region->find("height"))
            throw ImageAssetError(400,"image_region",R"(region 只含四个原图像素整数，如 {"x":0,"y":0,"width":640,"height":480}。)");
        const auto max=visual_source_limits.max_axis;
        v.region=ImageRegion{number(*region,"x",0,max,0),number(*region,"y",0,max,0),
            number(*region,"width",1,max,0),number(*region,"height",1,max,0)};
    }
    v.zoom=number(args,"zoom",1,4,1);
    if(args.find("zoom") && !v.region)throw ImageAssetError(400,"image_zoom","zoom 只能配合 region 使用。");
    v.metadata_only=metadata_only || flag(args,"infoOnly");
    if(allowance && !v.metadata_only) {
        // Account for base64, protocol framing and model_image_context_cost.
        const auto bytes=allowance->encoded_bytes, tokens=allowance->tokens;
        v.max_png_bytes=bytes>128 ? std::min(model_image_binary_limit,(bytes-128)/4*3) : 0;
        v.max_tiles=tokens>2176 ? (tokens-2176)/4 : 0;
        request.insufficient=v.max_png_bytes<1024 || !v.max_tiles;
        v.metadata_only=request.insufficient;
    }
    return request;
}

static void describe_picture(O& fields,const ImagePreview& p,const PictureRead& r) {
    const auto& info=p.source;
    fields["mime"]=info.mime;
    fields["width"]=double(info.width);fields["height"]=double(info.height);
    fields["frame"]=double(r.frame);fields["frames"]=double(info.frames);
    fields["frameWidth"]=double(p.frame_width);fields["frameHeight"]=double(p.frame_height);
    const auto area=r.view.region.value_or(ImageRegion{0,0,p.frame_width,p.frame_height});
    if(r.view.region)fields["region"]=O{{"x",double(area.x)},{"y",double(area.y)},
        {"width",double(area.width)},{"height",double(area.height)}};
    fields["imageAttached"]=!p.png.empty();
    if(p.png.empty()) {
        fields["note"]=r.insufficient ? "本次图片预算不足，未发送像素。请分批或另选更大上下文。"
            : "仅核验格式和尺寸。没有发送图片像素，不能据此判断画面内容。";
        return;
    }
    fields["previewWidth"]=double(p.width);fields["previewHeight"]=double(p.height);
    const auto original=std::max(area.width,area.height),actual=std::max(p.width,p.height);
    const bool reduced=actual<original;
    fields["downsampled"]=reduced;
    std::string note;
    if(actual<original*r.view.zoom)
        fields["limitedBy"]=p.byte_limited?"bytes":p.context_limited?"context":"maxEdge";
    if(r.view.zoom!=1) {
        fields["requestedZoom"]=double(r.view.zoom);
        fields["actualZoom"]=double(actual)/original;
        fields["magnified"]=actual>original;
        if(actual>original)note="放大仅辅助辨字，坐标仍按原图计算。测量像素请用 zoom=1。";
    }
    if(reduced)note="已缩小。小字用原图 region 配合 zoom=2 复读，不要猜测。";
    if(info.frames>1)note+="只提供所选解码帧，坐标相对于该帧，不代表完整动效。";
    if(!note.empty())fields["note"]=note;
}

ToolExecution view_work_image(const RunExecutionContext& ctx,const fs::path& root,const fs::path& file,
                              const std::string& scope,const Json& args,std::stop_token stop) {
    auto fail=[](std::string message){return ToolExecution{std::move(message),true,O{{"no_side_effects",true}}};};
    if(!args.find("scope"))return fail("请指定相对 path 和 scope。");
    if(const auto issue=work_arguments::inspect(args,visual_tool().parameters,"view_image"))
        return fail("view_image 参数 "+issue->field+" "+issue->reason+"。");
    const auto expected=ascii_lower(str(args,"expectedSha256"));
    if(args.find("expectedSha256") && (expected.size()!=64 || expected.find_first_not_of("0123456789abcdef")!=expected.npos))
        return fail("expectedSha256 应为上次读图返回的 64 位 sha256。");
    if(auto review=review_directory(ctx,root,file.parent_path(),scope=="project",args))return *review;
    try {
        const auto path=native_path(file);
        if(!fs::is_regular_file(path)||fs::hard_link_count(path)!=1)
            return fail("仅支持工作区内的普通图片文件。");
        if(stop.stop_requested())return fail("图片检查已取消。");
        const auto request=picture_read(args,ctx.visual,work_vision(ctx)==WorkVision::text);
        const auto bytes=read_file(file,visual_source_limits.max_bytes);
        const auto sha=digest(bytes),rel=str(args,"path");
        if(!expected.empty() && sha!=expected)return fail("图片已经变化。请先重读全图，再按新版本选择 region。");
        auto preview=image_preview(bytes,request.frame,request.edge,visual_source_limits,request.view);
        if(stop.stop_requested())return fail("图片检查已取消。");
        const bool attach=!preview.png.empty();
        O description{{"path",rel},{"scope",scope},{"bytes",double(bytes.size())},{"sha256",sha}};
        describe_picture(description,preview,request);
        ToolExecution result;
        if(attach)result.images.push_back({"image/png",encode_base64_bytes(preview.png),preview.width,preview.height});
        result.result=Json(std::move(description)).dump();
        result.metadata=O{{"scope",scope},{"path",rel},{"imageAttached",attach},{"sha256",sha}};
        // A file in the user's project is evidence of what we inspected.
        // Only a separate production receipt can add it to the export. The
        // isolated task directory contains outputs made for this run.
        if(scope=="task") result.artifacts={utf8(file)};
        else result.metadata["observationOnly"]=true;
        result.file_proofs=O{{utf8(file),O{{"root",utf8(root)},{"scope",scope},{"sha256",sha},{"bytes",double(bytes.size())}}}};
        result.verification=(attach?"已解码图片的指定帧 frame="+std::to_string(request.frame)+" ":
            "仅核实图片格式和尺寸 ")+rel+" SHA256="+sha;
        return result;
    }catch(const ImageAssetError& ex){return fail(ex.what());}
    catch(const std::exception&){return fail("无法读取该图片，检查工作区路径和 32 MiB 文件上限。");}
}
