    static ModelTool partner_lookup_spec() {
        return {"partner_lookup",
            "实时查生活信息或替用户选购。info 查公开搜索引擎和用户启用的搜索源，shopping 查国内商店，返回候选、标价（分）和购买入口。"
            "query 只填用户想查的公开关键词或商品名和规格，不得传入私密资料、对话记录、文件或链接。已有商品页用 browser_navigate。"
            "可选 maxYuan 为用户给的单件人民币上限。只读，无法下单。",
            schema({{"kind",O{{"type","string"},{"enum",A{"info","shopping"}}}},
                    {"query",O{{"type","string"},{"maxLength",80}}},
                    {"maxYuan",O{{"type","number"},{"minimum",0},{"maximum",1000000}}}},{"kind","query"})};
    }
    static Json partner_lookup_request(const Json& raw) {
        const auto kind=str(raw,"kind"), q=trim_action_str(str(raw,"query"));
        if (kind!="shopping" && kind!="info") throw ApiError(400,"请指定查询类型 info 或 shopping");
        if(q.size()<2 || q.size()>240 || text_codepoints(q)>80 || q.find_first_of("\r\n\t\\@")!=q.npos ||
           q.find("://")!=q.npos || q==".." || q.find('\0')!=q.npos)
            throw ApiError(400,"请输入简短的公开关键词。请直接在对话中发网址。");
        if(q.find_first_of("?#")!=q.npos && kind=="shopping" && q.find('.')!=q.npos)
            throw ApiError(400,"请将商品链接直接发到对话里");
        const auto cap=raw.find("maxYuan")?num(raw,"maxYuan",-1):0.;
        if(!(cap>=0 && cap<=1000000) || std::abs(cap*100-std::round(cap*100))>0.000001)
            throw ApiError(400,"最高预算应精确到分且不超过 100 万元");
        return O{{"kind",kind},{"query",q},{"maxYuan",kind=="shopping"?cap:0.}};
    }
    // Return URLs only from actual HTTP results. Custom sources may be private
    // services, so never publish their request URL (it may include an API key).
    static bool partner_source_url(std::string_view raw) {
        if (raw.size()>2048 || raw.find_first_of(" \t\r\n\\")!=raw.npos ||
            (!raw.starts_with("https://") && !raw.starts_with("http://"))) return false;
        raw.remove_prefix(raw.starts_with("https")?8:7);
        const auto host=ascii_lower(std::string(raw.substr(0,raw.find_first_of("/?#"))));
        return host.size()>3 && host.find('.')!=host.npos && host.find_first_not_of(
            "abcdefghijklmnopqrstuvwxyz0123456789.-")==host.npos && !host.ends_with(".local") &&
            !host.ends_with(".localhost") && host.back()>='a' && host.back()<='z';
    }
    static A partner_web_items(const WebLookupResult& result) {
        A items;
        for(const auto& it:result.items) {
            const bool hidden=it.source.starts_with("custom:") && (it.url.find('?')!=it.url.npos || it.source_url_fallback);
            auto url=!hidden && partner_source_url(it.url)?it.url:std::string{};
            items.push_back(O{{"title",text_preview(it.title,130)},{"snippet",text_preview(it.snippet,330)},
                              {"url",url},{"source",it.source_label},{"tool","chat_web_lookup"}});
        }
        return items;
    }

    // Dangdang accepts GBK queries and may deliver either a GBK or UTF-8 page.
    static std::string partner_codepage(const std::string& in, UINT from, UINT to) {
        const int n=MultiByteToWideChar(from,0,in.data(),int(in.size()),nullptr,0);
        if(!n)return {};
        std::wstring w(n,0);
        if(!MultiByteToWideChar(from,0,in.data(),int(in.size()),w.data(),n))return {};
        BOOL lossy=FALSE;
        const int bytes=WideCharToMultiByte(to,0,w.data(),n,nullptr,0,nullptr,nullptr);
        if(!bytes)return {};
        std::string out(bytes,0);
        if(!WideCharToMultiByte(to,0,w.data(),n,out.data(),bytes,nullptr,to==CP_UTF8?nullptr:&lossy) || lossy)return {};
        return out;
    }
    Json partner_lookup(const Json& request) {
        auto result=request;
        const auto q=str(request,"query"), key=ChatWebLookupEngine::url_encode(q);
        A links,items;
        if(str(request,"kind")=="info") {
            auto search=web_lookup->lookup(q,{},5000,true);
            // Multiword queries can yield only a city page when a venue was requested.
            // Check the named subject before relying on the results. A single retry
            // can drop a generic suffix, but must retain the actual question.
            const auto first=q.substr(0,q.find(' '));
            const auto filter=[&](auto& rows) {
                if(first.size()<9 || first==q || text_codepoints(first)==first.size())return;
                std::erase_if(rows,[&](const auto& row) {
                    return row.source=="bing" && row.title.find(first)==first.npos && row.snippet.find(first)==first.npos;
                });
            };
            filter(search.items);
            if(search.items.empty() && web_lookup->get_config().enable_bing) {
                auto retry=q;
                for(auto suffix:{" 官网"," 官方网站"," 官方"})if(q.ends_with(suffix)){
                    retry=trim_action_str(q.substr(0,q.size()-std::string_view(suffix).size()));
                    break;
                }
                if(!retry.empty()){
                    search=web_lookup->lookup(retry,{},4000,true);
                    filter(search.items);
                    if(retry!=q)result["retriedQuery"]=retry;
                }
            }
            items=partner_web_items(search);
            const auto config=web_lookup->get_config();
            if(items.empty()){
                if(!config.enable_bing && std::none_of(config.custom_sources.begin(),config.custom_sources.end(),
                                                       [](const auto& source){return source.enabled;}))
                    result["status"]="disabled";
                else result["status"]=!search.error.empty() && search.error!="no_results"?"unavailable":"no_match";
            }
            if(config.enable_bing)
                links.push_back(O{{"title","在必应搜索"},{"url","https://cn.bing.com/search?q="+key}});
        } else {
            using List=std::vector<partner_shop::Offer>;
            std::atomic<int> reachable{0};
            std::vector<std::future<List>> requests;
            const auto cap=static_cast<int>(std::round(num(request,"maxYuan")*100));
            const bool exclude_books=partner_shop::wants_catalogue_item(q);
            auto query_store=[&](std::string name,std::string url) {
                requests.emplace_back(std::async(std::launch::async,[name,url,cap,exclude_books,&reachable] {
                    auto page=native_winhttp_get(url,4800);
                    if(page.status!=200 || page.body.empty())return List{};
                    if(name=="当当" && !MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,page.body.data(),int(page.body.size()),nullptr,0))
                        page.body=partner_codepage(page.body,936,CP_UTF8);
                    ++reachable;
                    return partner_shop::parse(page.body,name,cap,exclude_books);
                }));
            };
            const auto words=ascii_lower(q);
            // Query the home catalogue only for relevant items.
            const bool home=[&]() {
                for(auto s:{"宜家","ikea","桌","椅","柜","床","架","沙发","灯","被","枕","收纳","碗","毯","家具","家居","窗帘","置物","地垫","锅","茶几","餐具"})
                    if(words.find(s)!=words.npos)return true;
                return false;
            }();
            const bool publications=words.find("小说")!=words.npos || words.find("图书")!=words.npos ||
                words.find("绘本")!=words.npos || words.find("《")!=words.npos;
            if(home && !publications)query_store("宜家","https://www.ikea.cn/cn/zh/search/?q="+key);
            const auto gbk=partner_codepage(q,CP_UTF8,936);
            // General keyword searches on the bookseller can return editions
            // named after a piece of furniture instead of the furniture itself.
            if(!gbk.empty() && (!home || !exclude_books))query_store("当当","https://search.dangdang.com/?key="+ChatWebLookupEngine::url_encode(gbk));
            query_store("苏宁易购","https://search.suning.com/"+key+"/");
            List candidates;
            for(auto& f:requests) {
                try {
                    auto rows=f.get();
                    if(rows.size()>4)rows.resize(4);
                    candidates.insert(candidates.end(),rows.begin(),rows.end());
                } catch(const std::exception&) { /* Other stores can still supply listings. */ }
            }
            std::stable_partition(candidates.begin(),candidates.end(),[](const auto& row){return row.fen>0;});
            for(const auto& p:candidates) {
                O row{{"source",p.merchant},{"url",p.url},{"title",p.title}};
                if(p.fen)row["priceFen"]=p.fen;
                items.emplace_back(std::move(row));
                if(items.size()==8)break;
            }
            if(items.empty())result["status"]=reachable.load()?"no_match":"unavailable";
            links.push_back(O{{"title","去京东搜"},{"url","https://search.jd.com/Search?keyword="+key+"&enc=utf-8"}});
            links.push_back(O{{"title","去淘宝搜"},{"url","https://s.taobao.com/search?q="+key}});
            links.push_back(O{{"title","去苏宁搜"},{"url","https://search.suning.com/"+key+"/"}});
        }
        if(!items.empty())result["status"]="ok";
        result["items"]=std::move(items);
        result["links"]=std::move(links);
        result["checkedAt"]=iso();
        return result;
    }
    // A list is explicit, personal to this role and separate from any Work file.
    // Only an offer previously returned to this role may be added, by reference.
    Json partner_basket(const Json& body, const std::string& bid, const std::string& action) {
        auto dir=partner_home(bid);
        auto file=dir/L"shopping-list";
        A saved;
        if(fs::is_regular_file(native_path(file)))saved=Json::parse(read_file(file,512*1024)).as_array();
        if(action=="basket")return O{{"items",std::move(saved)}};
        const auto url=required_string(body,"url");
        auto it=std::find_if(saved.begin(),saved.end(),[&](const auto& x){return str(x,"url")==url;});
        if(action=="saveOffer") {
            const auto rid=str(body,"runId"), id=required_string(body,"id"), msg=required_string(body,"messageId");
            if((id=="task") == rid.empty())throw ApiError(400,"请在原对话中加入清单");
            auto doc=rid.empty()?partner_read(bid,id):load_side_chat_doc(rid,str(live_conversation_run(rid),"botId"),false);
            const auto& rows=doc.at("messages").as_array();
            Json found;
            for(const auto& row:rows) {
                if(str(row,"id")!=msg || str(row,"role")!="assistant" || str(row,"botId")!=bid || !row.find("lookups"))continue;
                for(const auto& group:row.at("lookups").as_array())if(str(group,"kind")=="shopping")
                    for(const auto& item:group.at("items").as_array())if(str(item,"url")==url) {
                        found=item;found["checkedAt"]=str(group,"checkedAt");
                    }
            }
            if(found.is_null())throw ApiError(409,"商品已更新，请重新查找");
            if(it==saved.end()){
                if(saved.size()>=60)throw ApiError(409,"清单已满，请先移除不需要的商品");
                found["quantity"]=1;
                saved.emplace_back(std::move(found));
            }else{
                found["quantity"]=num(*it,"quantity",1);
                *it=std::move(found);
            }
        } else {
            const auto n=num(body,"quantity",-1);
            if(it==saved.end() || !(n>=0 && n<=99) || n!=int(n))throw ApiError(400,"请刷新清单并检查数量");
            if(n==0)saved.erase(it);else (*it)["quantity"]=n;
        }
        fs::create_directories(native_path(dir));
        atomic_write(file,Json(saved).dump());
        return O{{"items",std::move(saved)}};
    }
