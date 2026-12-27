// Inline in Application::Impl. An attachment ID must have been recovered
// from an actual user input, not from a tool, quote or assistant message.
static const ChatAttachment* attachment_by_id(const std::vector<ChatAttachment>& files,const std::string& id) {
    if(id.empty())return nullptr;
    const auto it=std::find_if(files.begin(),files.end(),[&](const auto& file){return file.id==id;});
    return it==files.end()?nullptr:&*it;
}
static bool original_picture(const ChatAttachment& file) {
    if(file.image_preview)return false;
    const auto ext=ascii_lower(utf8(path8(file.name).extension()));
    return ext==".png" || ext==".jpg" || ext==".jpeg" || ext==".gif" || ext==".webp";
}
static bool picture_attachment(const ChatAttachment& file) {
    return file.image_preview || !file.preview_id.empty() || original_picture(file);
}

struct AttachmentPicture {
    ImagePreview pixels;
    bool original=false;
    std::string original_id;
};

// UI previews are normally canvas PNGs. Preserve an unscaled pixel-only
// preview byte-for-byte for historical attachment IDs and prefix deduplication.
static bool pixel_only_png(std::string_view bytes) {
    if(!bytes.starts_with(std::string_view("\x89PNG\r\n\x1a\n",8)))return false;
    for(std::size_t p=8;p<bytes.size();) {
        if(bytes.size()-p<12)return false;
        const auto type=bytes.substr(p+4,4);
        if(type!="IHDR" && type!="IDAT" && type!="IEND" && type!="sRGB" && type!="gAMA" &&
            type!="pHYs" && type!="PLTE" && type!="tRNS")return false;
        std::size_t len=0;
        for(int k=0;k<4;++k)len=len*256+static_cast<unsigned char>(bytes[p+k]);
        if(len>bytes.size()-p-12)return false;
        p+=len+12;
    }
    return true;
}
static AttachmentPicture load_picture(const ChatAttachment& selected,const std::vector<ChatAttachment>& files,
                                       const PictureRead& request) {
    const auto* preview=selected.image_preview?&selected:attachment_by_id(files,selected.preview_id);
    const auto* original=selected.image_preview?nullptr:&selected;
    if(selected.image_preview) {
        for(const auto& candidate:files) {
            if(candidate.preview_id!=selected.id)continue;
            // Never guess which upload an ambiguous historical ID refers to.
            if(original && candidate.id!=original->id){original=nullptr;break;}
            original=&candidate;
        }
    }
    const auto load=[](const ChatAttachment& file,std::size_t limit) {
        for(const auto& path:{file.path.parent_path(),file.path}) {
            const auto attr=GetFileAttributesW(native_path(path).c_str());
            if(attr==INVALID_FILE_ATTRIBUTES || (attr&FILE_ATTRIBUTE_REPARSE_POINT))
                throw ImageAssetError(404,"image_missing","附件原图或预览已不可用。");
        }
        return read_file(file.path,limit);
    };
    const auto decode=[&](const std::string& data) {
        return image_preview(data,request.frame,request.edge,visual_source_limits,request.view);
    };
    const auto unscaled=[&](const ImagePreview& p,std::string_view bytes) {
        return !p.png.empty() && !request.view.region && !request.frame &&
            p.width==p.frame_width && p.height==p.frame_height &&
            bytes.size()<=request.view.max_png_bytes && pixel_only_png(bytes);
    };
    if(original) {
        try {
            auto p=decode(load(*original,visual_source_limits.max_bytes));
            // Tiny unscaled attachments can reuse a byte-identical rendering.
            // Never substitute a preview based only on its name or dimensions.
            if(preview && !request.view.region && !request.frame && !p.png.empty() &&
                std::max(p.frame_width,p.frame_height)<=1600 && p.source.frames==1) {
                try {
                    const auto bytes=load(*preview,model_image_binary_limit);
                    const auto ui=decode(bytes);
                    if(unscaled(ui,bytes) && ui.png==p.png)p.png=bytes;
                }catch(const std::exception&) {}
            }
            return {std::move(p),true,original->id};
        } catch(const std::exception&) {
            // Coordinates and frame numbers for an original are not valid
            // for a different, possibly rotated and downsampled preview.
            if(!preview || request.view.region || request.frame)throw;
        }
    }
    if(!preview)throw ImageAssetError(404,"image_missing","附件图片不可用。");
    const auto bytes=load(*preview,model_image_binary_limit);
    auto p=decode(bytes);
    if(p.source.mime!="image/png")throw ImageAssetError(400,"image_preview_type","附件预览不是 PNG。");
    if(unscaled(p,bytes))p.png=bytes;
    return {std::move(p),false,original?original->id:std::string{}};
}

static ModelImage picture_payload(const ImagePreview& p) {
    return {"image/png",encode_base64_bytes(p.png),p.width,p.height};
}
static ToolExecution attachment_observation(const ChatAttachment& selected,const std::vector<ChatAttachment>& files,
                                            const PictureRead& request,std::stop_token stop) {
    if(stop.stop_requested())return {"读取已取消。",true};
    const auto photo=load_picture(selected,files,request);
    if(stop.stop_requested())return {"读取已取消。",true};
    const auto& p=photo.pixels;
    O fields{{"format",p.source.mime.substr(6)},{"id",selected.id},{"source",photo.original?"original":"preview"}};
    if(!photo.original_id.empty())fields["fileId"]=photo.original_id;
    describe_picture(fields,p,request);
    if(!photo.original)fields["previewOnly"]=true;
    ToolExecution result{Json(std::move(fields)).dump(),false,O{{"imageAttached",!p.png.empty()}}};
    if(!p.png.empty())result.images.push_back(picture_payload(p));
    return result;
}

// Non-RunService readers (group, member and advisor). Count only operations
// actually asking for a picture. Never duplicate all the parent's uploads.
VisualRequest visual_batch(const ModelConfig& config,std::string_view feature,const std::vector<ToolCall>& calls,
                           const std::vector<ModelMessage>& history,const std::vector<ModelTool>& tools) {
    const auto n=std::count_if(calls.begin(),calls.end(),[](const auto& c){
        return VisualRequest::wants_pixels(c) || c.name=="browser_screenshot";
    });
    if(!n)return {config.provider_id,config.model};
    const auto window=model_context_window(feature,config);
    const auto& limits=config.payload_limits;
    auto bytes=limits.image_request_bytes-std::min(limits.image_request_bytes,limits.text_request_bytes);
    for(const auto& item:history)for(const auto& p:item.images)
        bytes-=std::min(bytes,p.base64_data.size()+128);
    auto used=work_context_tokens(history,tools);
    if(feature=="group") {
        const auto estimate=chat_request_window(history,tools,window,config.max_output_tokens);
        if(estimate)used=estimate->input_tokens;
    }
    used+=std::min<std::size_t>(4096,window/5)+n*256;
    const auto count=std::min<std::size_t>(n,model_image_count_limit);
    return {config.provider_id,config.model,(window-std::min(window,used))/count,bytes/count};
}

static void retain_tool_image(ModelMessage& block,const ToolCall& call,ToolExecution& result,
                              const VisualRequest& share,std::stop_token stop) {
    if(result.images.empty() || result.error)return;
    bool allowed=block.images.size()<model_image_count_limit && result.images.size()==1;
    if(allowed) {
        try {
            const auto& p=result.images.front();
            validate_model_image(p,stop);
            allowed=p.base64_data.size()+128<=share.encoded_bytes && model_image_context_cost(p)+128<=share.tokens;
        }catch(const std::exception&){allowed=false;}
    }
    if(allowed) {
        result.images.front().local_call_id=call.id;
        block.images.push_back(std::move(result.images.front()));
    } else {
        result.result=R"({"imageAttached":false,"note":"未提供此图的像素。请单独查看或缩小选区，不可推断画面。"})";
        if(result.metadata.is_object())result.metadata["imageAttached"]=false;
    }
    result.images.clear();
}


// Direct CLI dispatch has a separate image path list. Keep its admission
// rules (including Hermes follow-ups) and release the isolated PNGs after
// the child has consumed them. Never overwrite the thumbnail or original.
struct CliVisualFiles {
    std::vector<fs::path> owned;
    ~CliVisualFiles() {
        std::error_code ec;
        for(const auto& file:owned)fs::remove(file,ec);
    }
    fs::path stage(const fs::path& folder,const std::string& png) {
        const auto target=folder/path8("visual-"+uid()+".png");
        if(fs::exists(native_path(target)))throw std::runtime_error("图片临时文件已存在。");
        owned.push_back(target);
        atomic_write(target,png);
        return target;
    }
};
// Codex exec currently reduces -i inputs to 2048 on the long edge. Keep
// the uploaded images in their original order; append complete sets of
// overlapping, unscaled regions only for *this* turn. Never tile a thumbnail.
struct CliImageSections {
    std::vector<fs::path> paths;
    std::size_t remaining=6U*1024U*1024U;
    std::string labels;
    bool clipped=false;

    void add(CliVisualFiles& files, const ChatAttachment& original, const ImagePreview& source,
             const std::vector<ChatAttachment>& attachments, std::size_t number, std::stop_token stop) {
        constexpr unsigned edge=2048;
        const unsigned w=source.frame_width,h=source.frame_height;
        if(w<=edge && h<=edge)return;
        const unsigned nx=(w+edge-1)/edge,ny=(h+edge-1)/edge;
        const auto overlap=[](unsigned n,unsigned span) {
            return std::min(24U,(2048U-(span+n-1)/n)/2);
        };
        const auto dx=overlap(nx,w),dy=overlap(ny,h);
        // A high-entropy photo should not exhaust the whole request. Do not
        // claim to supply original pixels if any one section would be scaled.
        const auto begin=paths.size();
        const auto failed=[&]{paths.resize(begin);clipped=true;};
        if(source.source.frames!=1 || source.byte_limited || remaining<1024 || begin+nx*ny>8 ||
           std::uint64_t(w)*h>16U*1024U*1024U) {failed();return;}
        std::size_t bytes=0;
        std::string note="\n全图 "+std::to_string(number)+"（"+std::to_string(w)+"×"+std::to_string(h)+"）";
        try {
            for(unsigned y=0;y<ny;++y)for(unsigned x=0;x<nx;++x) {
                if(stop.stop_requested()) {failed();return;}
                const auto left=x?w*x/nx-dx:0U,top=y?h*y/ny-dy:0U;
                const auto right=std::min(w,w*(x+1)/nx+dx),bottom=std::min(h,h*(y+1)/ny+dy);
                const ImageRegion area{left,top,right-left,bottom-top};
                PictureRead request;
                request.view.region=area;
                request.view.max_png_bytes=std::min(model_image_binary_limit,remaining-bytes);
                const auto part=(w==source.width && h==source.height)
                    ? image_preview(source.png,0,edge,visual_source_limits,request.view)
                    : load_picture(original,attachments,request).pixels;
                if(part.width!=area.width || part.height!=area.height || part.png.empty() ||
                   part.frame_width!=w || part.frame_height!=h || part.png.size()>remaining-bytes) {
                    failed();return;
                }
                bytes+=part.png.size();
                paths.push_back(files.stage(original.path.parent_path(),part.png));
                note+="。分区 "+std::to_string(paths.size())+" ["+std::to_string(left)+","+std::to_string(top)+
                      ","+std::to_string(area.width)+","+std::to_string(area.height)+"]";
            }
        }catch(const std::exception&){failed();return;}
        labels+=note;
        remaining-=bytes;
    }
    void finish(std::vector<fs::path>& full,std::string& prompt) {
        if(!paths.empty() && full.size()+paths.size()<=model_image_count_limit) {
            prompt+="\n\n本次视觉输入的前 "+std::to_string(full.size())+
                " 张是全图，随后是同一批图片的高清分区，分区单独从 1 编号。"
                "坐标为原图 [左,上,宽,高]，从左上角起算。先看全图定位，再读分区内小字与细线。"
                "相邻分区可能重叠，不要重复计数。分区不是额外附件。"+labels;
            full.insert(full.end(),paths.begin(),paths.end());
        }else if(!paths.empty())clipped=true;
        if(clipped)prompt+="\n部分大图只附全图。若细节不清，请按附件清单从原件裁取局部核对，不要推测小字。";
    }
};


static void cli_visual_inputs(CliVisualFiles& files,CliHarnessRunRequest& req,bool codex,
                              const std::vector<ChatAttachment>& attachments,const std::string& input,
                              std::stop_token stop) {
    std::vector<fs::path> paths;
    CliImageSections sections;
    for(const auto& row:attachments) {
        if(stop.stop_requested())throw std::runtime_error("图片读取已取消。");
        if(row.image_preview) {
            if(std::find(req.image_paths.begin(),req.image_paths.end(),row.path)==req.image_paths.end())continue;
        } else if(!row.preview_id.empty() || !original_picture(row) ||
                  (input.find("[chat-file:"+row.id+":")==input.npos && input.find("[chat-file:"+row.id+"]")==input.npos))
            continue;
        try {
            auto photo=load_picture(row,attachments,PictureRead{});
            if(photo.original && !photo.pixels.png.empty() &&
               (!row.image_preview || photo.pixels.png!=read_file(row.path,model_image_binary_limit))) {
                const auto* original=attachment_by_id(attachments,photo.original_id);
                if(original && !original->image_preview) {
                    paths.push_back(files.stage(original->path.parent_path(),photo.pixels.png));
                    if(codex && (!row.image_preview || input.find("[chat-image:"+row.id.substr(6)+"]")!=input.npos))
                        sections.add(files,*original,photo.pixels,attachments,paths.size(),stop);
                    continue;
                }
            }
        }catch(const std::exception&) {} // Preserve a working UI preview if the original is unavailable.
        if(row.image_preview)paths.push_back(row.path);
    }
    if(stop.stop_requested())throw std::runtime_error("图片读取已取消。");
    sections.finish(paths,req.prompt);
    req.image_paths=std::move(paths);
}
