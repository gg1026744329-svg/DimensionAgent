    // Personal spaces are UI state. They are never appended to a model's
    // history, treated as Work submissions or part of the message search tool.
    static bool partner_tab(std::string_view name) {
        return name=="feed" || name=="ideas" || name=="goals" || name=="library" ||
               name=="reminders" || name=="basket" || name=="vault";
    }
    Json partner_desk(const std::string& bid,const Json& request,const std::string& action) {
        const auto folder=partner_home(bid);
        const auto file=folder/L"spaces.v1";
        constexpr std::size_t limit=4U*1024U*1024U;
        // Different extension keeps the legacy list of conversations intact.
        Json data=fs::is_regular_file(native_path(file))?Json::parse(read_file(file,limit),limit):
            Json(O{{"version",1},{"revision",""},{"botId",bid},{"tabs",A{"feed","ideas","goals","library"}},
                {"boards",A{O{{"id","goals"},{"title","目标"},{"items",A{}}}}},{"saved",A{}}});
        if(str(data,"botId")!=bid || num(data,"version")!=1 || !data.at("boards").is_array() ||
           !data.at("saved").is_array() || !data.at("tabs").is_array())
            throw ApiError(409,"无法读取这位伙伴的空间，原有记录已保留。");
        if(action=="desk")return data;
        auto& boards=data.at("boards").as_array();
        auto& saved=data.at("saved").as_array();
        auto& tabs=data.at("tabs").as_array();
        if(action=="savedMessages") {
            // Only dereference this person's personal conversation IDs, never
            // task side-chats. A missing source must not alias a new message.
            std::map<std::string,std::map<std::string,std::size_t>> by_thread;
            A rows;
            for(const auto& mark:saved){
                const auto tid=str(mark,"thread"), mid=str(mark,"message");
                by_thread[tid][mid]=rows.size();
                rows.push_back(mark);
            }
            for(const auto& [tid,ids]:by_thread) {
                try {
                    auto conversation=partner_read(bid,tid);
                    partner_display(conversation.at("messages").as_array());
                    for(const auto& msg:conversation.at("messages").as_array()) {
                        const auto it=ids.find(str(msg,"id"));
                        if(it==ids.end() || str(msg,"botId",bid)!=bid)continue;
                        auto& row=rows[it->second];
                        row["text"]=text_preview(str(msg,"text"),4000);
                        row["role"]=str(msg,"role");
                        row["archived"]=flag(conversation,"archived");
                    }
                } catch (const std::exception&) {} // Show a removable unavailable reference.
            }
            return O{{"botId",bid},{"revision",str(data,"revision")},{"items",std::move(rows)}};
        }
        if(required_string(request,"revision")!=str(data,"revision"))
            throw ApiError(409,"空间已有更新，请核对后重试。");
        const auto op=required_string(request,"operation");
        const auto board_id=str(request,"board");
        auto find_board=[&](const std::string& id) {
            return std::find_if(boards.begin(),boards.end(),[&](const Json& b){return str(b,"id")==id;});
        };
        const auto board=find_board(board_id);
        auto title=[&]{
            auto value=trim_action_str(required_string(request,"title"));
            if(value.empty() || value.find('\0')!=value.npos || value.size()>180 || text_preview(value,32)!=value || value.find_first_of("\r\n\t")!=value.npos)
                throw ApiError(400,"空间名称请使用 1 到 32 个字。");
            for(std::string_view reserved:{"主聊天","动态","灵感","目标","资料库","提醒","购物清单","密码库","全部空间","更多"})
                if(value==reserved)throw ApiError(400,"这个名称已用于内置入口，请换一个。");
            if(std::any_of(boards.begin(),boards.end(),[&](const Json& b){
                return (op!="rename" || str(b,"id")!=board_id) && ascii_lower(str(b,"title"))==ascii_lower(value);
            }))throw ApiError(409,"已经有同名的空间。");
            return value;
        };
        if(op=="tabs"){
            const auto* incoming=request.find("tabs");
            if(!incoming || !incoming->is_array() || incoming->as_array().size()>4)
                throw ApiError(400,"最多固定四个常用入口。");
            std::set<std::string> seen;
            for(const auto& tab:incoming->as_array()){
                if(!tab.is_string() || !seen.emplace(tab.as_string()).second ||
                   (!partner_tab(tab.as_string()) && find_board(tab.as_string())==boards.end()))
                    throw ApiError(400,"这个入口不可用。");
            }
            tabs=incoming->as_array();
        }else if(op=="create"){
            if(boards.size()>=41)throw ApiError(409,"已达到 40 个自定义空间的上限。");
            boards.emplace_back(O{{"id",uid()},{"title",title()},{"created",iso()},{"items",A{}}});
        }else if(op=="bookmark"){
            const auto tid=required_string(request,"thread"),mid=required_string(request,"message");
            if(!request.find("on") || !request.at("on").is_bool())throw ApiError(400,"请指定收藏状态。");
            check_partner_id(tid);
            auto match=[&](const Json& item){return str(item,"thread")==tid && str(item,"message")==mid;};
            if(!flag(request,"on"))std::erase_if(saved,match);
            else if(std::none_of(saved.begin(),saved.end(),match)){
                if(saved.size()>=250)throw ApiError(409,"收藏已满，请先整理。");
                if(mid.empty() || mid.size()>256)throw ApiError(400,"消息编号无效。");
                const auto conversation=partner_read(bid,tid);
                const auto& rows=conversation.at("messages").as_array();
                if(flag(conversation,"archived") || std::none_of(rows.begin(),rows.end(),[&](const Json& item){
                    return str(item,"id")==mid && str(item,"botId",bid)==bid && !str(item,"text").empty();
                }))throw ApiError(404,"没有找到这条可收藏的消息。");
                saved.insert(saved.begin(),O{{"thread",tid},{"message",mid},{"added",iso()}});
            }
        }else{
            if(board==boards.end())throw ApiError(404,"这位伙伴没有该空间。");
            auto& items=board->at("items").as_array();
            if(op=="delete" || op=="rename"){
                if(board_id=="goals")throw ApiError(400,"默认目标不能改名或删除。");
                if(op=="rename")(*board)["title"]=title();
                else {
                    if(str(request,"confirm")!=str(*board,"title"))throw ApiError(409,"请确认要删除的空间。");
                    std::erase_if(tabs,[&](const Json& t){return t.is_string() && t.as_string()==board_id;});
                    boards.erase(board);
                }
            }else{
                auto value=[&]{
                    auto t=trim_action_str(required_string(request,"text"));
                    if(t.empty() || t.find('\0')!=t.npos || text_preview(t,1200)!=t)throw ApiError(400,"内容请控制在 1 到 1200 个字。");
                    return t;
                };
                if(op=="add"){
                    if(items.size()>=300)throw ApiError(409,"这个空间已经有 300 条内容了。");
                    const auto kind=str(request,"kind","todo");
                    if(kind!="todo" && kind!="note")throw ApiError(400,"可以添加待办或笔记。");
                    items.emplace_back(O{{"id",uid()},{"kind",kind},{"text",value()},{"done",false},{"created",iso()}});
                }else if(op=="addChecklist"){
                    // Resolve the original message under the same lock as the CAS.
                    // The model proposes, only the user's separate UI request saves.
                    const auto tid=required_string(request,"thread"),mid=required_string(request,"message");
                    check_partner_id(tid);
                    const auto document=partner_read(bid,tid);
                    const auto& rows=document.at("messages").as_array();
                    const auto reply=std::find_if(rows.begin(),rows.end(),[&](const Json& row){
                        return str(row,"id")==mid && str(row,"role")=="assistant" && str(row,"botId")==bid &&
                               !row.find("reference") && row.find("checklist");
                    });
                    if(flag(document,"archived") || reply==rows.end())
                        throw ApiError(409,"这份清单已变化，请回到对话查看最新回复。");
                    const auto& proposed=reply->at("checklist").at("items").as_array();
                    const auto* list=request.find("items");
                    if(!list || !list->is_array() || list->as_array().empty() || list->as_array().size()>12)
                        throw ApiError(400,"请选 1 到 12 项待办。");
                    std::set<int> selected;
                    std::set<std::string> titles;
                    for(const auto& row:list->as_array()){
                        const int index=action_integer(row,"index",0,11);
                        if(std::size_t(index)>=proposed.size() || !selected.emplace(index).second ||
                           required_string(row,"original")!=proposed[std::size_t(index)].as_string())
                            throw ApiError(409,"清单内容已变化，请重新核对。");
                        const auto title_text=action_line(required_string(row,"text"),180);
                        if(!titles.emplace(ascii_lower(title_text)).second)throw ApiError(400,"有两条待办内容相同，请先合并。");
                        if(std::any_of(items.begin(),items.end(),[&](const Json& item){
                            return str(item,"sourceThread")==tid && str(item,"sourceMessage")==mid && num(item,"sourceIndex",-1)==index;
                        }))throw ApiError(409,"其中有待办已经保存过，请重新选择。");
                        items.emplace_back(O{{"id",uid()},{"kind","todo"},{"text",title_text},{"done",false},{"created",iso()},
                            {"sourceThread",tid},{"sourceMessage",mid},{"sourceIndex",index}});
                    }
                    if(items.size()>300)throw ApiError(409,"保存后将超过 300 条，请减少勾选或换一个空间。");
                }else{
                    const auto key=required_string(request,"item");
                    const auto it=std::find_if(items.begin(),items.end(),[&](const Json& item){return str(item,"id")==key;});
                    if(it==items.end())throw ApiError(404,"没有找到这条记录。");
                    if(op=="edit")(*it)["text"]=value();
                    else if(op=="check" && str(*it,"kind")=="todo" && request.find("done") && request.at("done").is_bool())
                        (*it)["done"]=flag(request,"done");
                    else if(op=="remove")items.erase(it);
                    else throw ApiError(400,"这个空间操作不可用。");
                }
                (*board)["updated"]=iso();
            }
        }
        data["revision"]=uid();
        const auto raw=data.dump();
        if(raw.size()>limit)throw ApiError(409,"本地空间已满，原有资料已保留。");
        fs::create_directories(native_path(folder));
        atomic_write(file,raw);
        return data;
    }
