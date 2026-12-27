    // A small, fixed catalog for the partner surface. Bodies come from the
    // same versioned package that Work exposes as dimension:<name>. Never
    // resolve a path supplied by a user, model, project or third-party plugin.
    struct PartnerGuide { const char* id; const char* title; };
    static const auto& partner_guides() {
        static constexpr PartnerGuide guides[]{
            {"dimension:plan-day","安排今天"},
            {"dimension:check-budget","比价与分摊"},
            {"dimension:check-dates","日期与倒排"},
            {"dimension:verify-sources","核对资料"},
            {"dimension:compare-files","读文件与对照版本"},
            {"dimension:build-checklist","整理成待办"},
            {"dimension:prepare-brief","整理工作交接"},
            {"dimension:plan-trip","准备出行"},
            {"dimension:draft-reply","帮我回一句"},
        };
        return guides;
    }
    static const PartnerGuide& partner_guide(const std::string& id) {
        for (const auto& guide:partner_guides()) if (id==guide.id) return guide;
        throw ApiError(400,"这项技能不在伙伴列表里，请重新选择。");
    }
    fs::path partner_guide_path(const PartnerGuide& guide) const {
        if(!options.plugin_host.is_absolute())return {};
        return options.plugin_host.parent_path()/L"champion-plugin"/L"skills"/path8(std::string(guide.id).substr(10))/L"SKILL.md";
    }
    std::string partner_guide_body(const PartnerGuide& guide) const {
        const auto p=partner_guide_path(guide);
        if(!p.empty() && fs::is_regular_file(native_path(p))) {
            auto body=read_file(p,8192);
            std::erase(body,'\r');
            const auto end=body.find("\n---\n");
            if(body.starts_with("---\nname: "+std::string(guide.id).substr(10)+"\n") && end!=body.npos &&
               body.find('\0')==body.npos && end+5<body.size())
                return trim_action_str(body.substr(end+5));
        }
        throw ApiError(409,"这项技能暂时无法读取。可以移除它，直接发送问题。");
    }
    Json partner_guide_list() const {
        A ids;
        for(const auto& guide:partner_guides()) {
            std::error_code ec;
            const auto p=partner_guide_path(guide);
            if(!p.empty() && fs::is_regular_file(native_path(p),ec))ids.emplace_back(guide.id);
        }
        return O{{"ids",std::move(ids)}};
    }
    static ModelTool partner_guide_tool() {
        A ids;
        std::string desc="只在需要具体步骤时读取一份内置技能。";
        for(const auto& guide:partner_guides()) {
            ids.emplace_back(guide.id);
            desc+=std::string(guide.id)+" "+guide.title+"。";
        }
        return {"read_partner_skill",std::move(desc),
            schema({{"skillId",O{{"type","string"},{"enum",std::move(ids)}}}},{"skillId"})};
    }
    static void action_fields(const Json& args,std::initializer_list<std::string_view> keys) {
        if(!args.is_object())throw ApiError(400,"请传入一个对象。");
        for(const auto& [key,value]:args.as_object())
            if(std::find(keys.begin(),keys.end(),key)==keys.end())
                throw ApiError(400,"没有参数 "+text_preview(key,40)+"，请按工具说明填写。");
    }
    static int action_integer(const Json& args,const char* key,int low,int high,int fallback=-1) {
        if(!args.find(key) && fallback!=-1)return fallback;
        auto v=num(args,key,double(low)-1);
        if(!(v>=low && v<=high && v==std::floor(v)))
            throw ApiError(400,std::string(key)+" 请填 "+std::to_string(low)+" 到 "+std::to_string(high)+" 之间的整数。");
        return static_cast<int>(v);
    }
    static std::string action_line(std::string value,std::size_t max_chars) {
        value=trim_action_str(std::move(value));
        if(value.empty() || text_codepoints(value)>max_chars ||
           std::any_of(value.begin(),value.end(),[](unsigned char c){return c<32 || c==127;}))
            throw ApiError(400,"请填写 1 到 "+std::to_string(max_chars)+" 个字的单行文字。");
        return value;
    }

    static ModelTool budget_spec() {
        const Json money=O{{"type","integer"},{"minimum",0},{"maximum",1000000000}};
        const auto item=schema({{"name",O{{"type","string"},{"maxLength",60}}},{"priceFen",money},
            {"quantity",O{{"type","integer"},{"minimum",1},{"maximum",1000}}},
            {"units",O{{"type","integer"},{"minimum",1},{"maximum",1000000}}}},{"name","priceFen"});
        return {"calculate_budget",
            "本地精确核算人民币，金额用整数分，19.90 元填 1990。total 合计各项单价 priceFen 乘份数 quantity，people 可均摊。"
            "compare 比较互斥报价，priceFen 为整包价，unit 填统一单位如克，units 为每包多少克。budgetFen 可核对是否超支。",
            schema({{"mode",O{{"type","string"},{"enum",A{"total","compare"}}}},
                {"items",O{{"type","array"},{"items",item},{"minItems",1},{"maxItems",24}}},
                {"unit",O{{"type","string"},{"maxLength",12}}},{"budgetFen",money},
                {"people",O{{"type","integer"},{"minimum",1},{"maximum",1000}}}},{"mode","items"})};
    }
    static Json calculate_budget(const Json& args) {
        const auto mode=str(args,"mode");
        const bool compare=mode=="compare";
        if(!compare && mode!="total")throw ApiError(400,"mode 请填 total 或 compare。");
        if(compare)action_fields(args,{"mode","items","unit","budgetFen"});
        else action_fields(args,{"mode","items","people","budgetFen"});
        const auto* raw=args.find("items");
        if(!raw || !raw->is_array() || raw->as_array().empty() || raw->as_array().size()>24)
            throw ApiError(400,R"(items 请填 1 到 24 项，例如 [{"name":"午餐","priceFen":1990}]。)");
        Json result=O{{"mode",mode},{"currency","CNY"}};
        const bool capped=args.find("budgetFen")!=nullptr;
        const int budget=capped?action_integer(args,"budgetFen",0,1000000000):0;
        if(capped)result["budgetFen"]=budget;
        if(compare)result["unit"]=args.find("unit")?action_line(str(args,"unit"),12):"份";
        // 24 * 1000 * 1e9 fen stays well below 2^53. Compare ratios by
        // cross multiplication, rounding only the displayed unit price.
        long long total=0,best_price=0,best_units=1;
        A lines,winners;
        for(const auto& item:raw->as_array()) {
            if(compare)action_fields(item,{"name","priceFen","units"});
            else action_fields(item,{"name","priceFen","quantity"});
            const auto name=action_line(str(item,"name"),60);
            const int price=action_integer(item,"priceFen",0,1000000000);
            Json line=O{{"name",name},{"priceFen",price}};
            if(compare) {
                const int units=action_integer(item,"units",1,1000000,1);
                if(units!=1 && !args.find("unit"))throw ApiError(400,"比较包装时请用 unit 指明统一单位，例如克。");
                if(args.find("unit") && !item.find("units"))throw ApiError(400,"请给每一项都填上相同口径的 units。");
                line["units"]=units;
                line["fenPerUnit"]=double(price)/units;
                if(capped)line["remainingFen"]=budget-price;
                const auto rank=price*best_units-best_price*units;
                if(lines.empty() || rank<0) {
                    winners.clear();best_price=price;best_units=units;
                }
                if(winners.empty() || rank==0)winners.emplace_back(int(lines.size()+1));
            } else {
                const int quantity=action_integer(item,"quantity",1,1000,1);
                const auto subtotal=static_cast<long long>(price)*quantity;
                total+=subtotal;
                line["quantity"]=quantity;
                line["subtotalFen"]=double(subtotal);
            }
            lines.push_back(std::move(line));
        }
        result["items"]=std::move(lines);
        if(compare)result["lowestUnitPriceRows"]=std::move(winners);
        else {
            result["totalFen"]=double(total);
            if(capped)result["remainingFen"]=double(budget-total);
            if(args.find("people")){
                const int count=action_integer(args,"people",1,1000);
                result["split"]=O{{"people",count},{"baseFen",double(total/count)},{"extraCentPeople",int(total%count)}};
            }
        }
        return result;
    }

    static ModelTool calendar_spec() {
        const Json date=O{{"type","string"},{"description","YYYY-MM-DD，1900 至 9999 年"}};
        return {"calendar_days","本地公历。start 与 end 查有符号间隔；或只传 start 与 offset 前后推日期，可选 weekdaysOnly=true 跳过周末。不含起日，含到达日。周一至周五未扣节假日或加调休。",
            schema({{"start",date},{"end",date},{"offset",O{{"type","integer"},{"minimum",-36600},{"maximum",36600}}},
                    {"weekdaysOnly",O{{"type","boolean"}}}},{"start"})};
    }
    static std::chrono::sys_days action_date(const std::string& s) {
        using namespace std::chrono;
        if(s.size()==10 && s[4]=='-' && s[7]=='-' && s.find_first_not_of("0123456789-")==s.npos && s.rfind('-')==7 &&
           std::count(s.begin(),s.end(),'-')==2) {
            const auto y=std::stoi(s.substr(0,4)),m=std::stoi(s.substr(5,2)),d=std::stoi(s.substr(8,2));
            const year_month_day date{year(y),month(unsigned(m)),day(unsigned(d))};
            if(y>=1900 && date.ok())return sys_days(date);
        }
        throw ApiError(400,"请给出有效的公历日期，例如 2028-02-29，年份 1900 到 9999。");
    }
    static Json calendar_days(const Json& args) {
        using namespace std::chrono;
        action_fields(args,{"start","end","offset","weekdaysOnly"});
        if((args.find("end")!=nullptr)==(args.find("offset")!=nullptr))
            throw ApiError(400,"请给 start，并在 end 和 offset 里二选一。");
        if(args.find("weekdaysOnly") && !args.at("weekdaysOnly").is_bool())
            throw ApiError(400,"weekdaysOnly 请填 true 或 false。");
        const auto start=action_date(str(args,"start"));
        auto target=start;
        const bool skip=flag(args,"weekdaysOnly");
        auto is_weekday=[](sys_days date){return weekday{date}.iso_encoding()<=5;};
        if(args.find("end"))target=action_date(str(args,"end"));
        else {
            const int offset=action_integer(args,"offset",-36600,36600);
            const auto step=days{offset<0?-1:1};
            if(!skip)target+=days{offset};
            else for(int remaining=std::abs(offset);remaining>0;) {
                target+=step;
                if(is_weekday(target))--remaining;
            }
        }
        const auto ymd=year_month_day{target};
        if(int(ymd.year())<1900 || int(ymd.year())>9999)
            throw ApiError(400,"计算结果超出 1900 到 9999 年的范围。");
        const int delta=int((target-start).count());
        const int sign=delta<0?-1:1;
        int weekdays=std::abs(delta)/7*5;
        for(int i=1;i<=std::abs(delta)%7;++i)if(is_weekday(start+days{i*sign}))++weekdays;
        std::ostringstream iso_date;
        iso_date<<int(ymd.year())<<'-'<<std::setfill('0')<<std::setw(2)<<unsigned(ymd.month())<<'-'<<std::setw(2)<<unsigned(ymd.day());
        constexpr const char* names[]{"周日","周一","周二","周三","周四","周五","周六"};
        return O{{"start",str(args,"start")},{"startWeekday",names[weekday{start}.c_encoding()]},
                 {"end",iso_date.str()},{"endWeekday",names[weekday{target}.c_encoding()]},
                 {"days",delta},{"weekdays",weekdays*sign},{"weekdaysOnly",skip},
                 {"count",skip?weekdays*sign:delta},{"basis","不含起日，按日期计算。周一至周五未扣节假日或加调休。"}};
    }
    static ModelTool checklist_spec() {
        return {"propose_checklist","把用户想做的事整理为候选待办，每项一句，不含编号、换行和敏感信息。每轮最多一组，提交完整列表。用户勾选、编辑并保存后才写入个人空间。",
            schema({{"items",O{{"type","array"},{"minItems",1},{"maxItems",12},
                    {"items",O{{"type","string"},{"maxLength",180}}}}}},{"items"})};
    }
    static Json propose_checklist(const Json& args) {
        action_fields(args,{"items"});
        const auto* raw=args.find("items");
        if(!raw || !raw->is_array() || raw->as_array().empty() || raw->as_array().size()>12)
            throw ApiError(400,"items 请填 1 到 12 条待办，例如 [\"确认到达时间\"]。");
        A lines;
        std::set<std::string> distinct;
        for(const auto& entry:raw->as_array()) {
            auto line=action_line(entry.is_string()?entry.as_string():"",180);
            if(distinct.emplace(ascii_lower(line)).second)lines.emplace_back(std::move(line));
        }
        return O{{"items",std::move(lines)},{"state","draft"}};
    }
