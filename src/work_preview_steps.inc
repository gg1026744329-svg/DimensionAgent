// An explicit request for button tests on a standalone page needs
// more evidence than a file hash. Do not infer this from controls alone.
int required_button_actions(const RunExecutionContext& ctx) {
    if (!native_browser || !native_browser->available() || configured_cli_engine(ctx.bot_id)!="builtin" ||
        !ctx.group_id.empty() || !plugin_adaptation_for(ctx).as_object().empty()) return 0;
    const auto brief=work->brief_json(ctx.run_id);
    const auto s=ascii_lower(str(brief,"text"));
    auto any=[&](std::initializer_list<std::string_view> terms){
        return std::any_of(terms.begin(),terms.end(),[&](auto t){return s.find(t)!=s.npos;});
    };
    const bool requested=!flag(brief,"contentTruncated") && str(obj(brief,"routePlan"),"workspaceOverride")!="windows_readonly" &&
        any({"单文件","single file","single-file"}) && any({"html","网页"}) &&
        any({"按钮","button"}) && any({"切换","筛选","filter","toggle"}) &&
        any({"实际点击验证","实测按钮","实际点击测试","实际点击筛选","实测筛选","test by clicking","verify by clicking"}) &&
        !any({"不预览","不点击","不打开","只写源码","只交源码","仅提交源代码","只交付源码",
              "no preview","source only","仅桌面","desktop only","仅手机","mobile only"});
    // A separate request to preserve the design must not cancel a requested
    // test. Keep explicit negations of browser work local to their clause.
    for (std::string_view neg:{"不要","不必","无需","禁止","别","不用","勿","do not ","don't ","never "}) {
        for(auto i=s.find(neg);i!=s.npos;i=s.find(neg,i+neg.size())) {
            auto clause=std::string_view(s).substr(i+neg.size(),60);
            for(auto end:{"。","，","；","、","\n",",",";",". "})clause=clause.substr(0,clause.find(end));
            for(auto action:{"测试","验证","实测","预览","打开","点击","切回","还原","运行","test","verify","click","preview","reset","restore"})
                if(clause.find(action)!=clause.npos)return 0;
        }
    }
    if(!requested)return 0;
    return any({"切回","恢复原","还原","switch back","reset","restore"})?2:1;
}
void mark_button_review(const RunExecutionContext& ctx,ToolExecution& result) {
    if (!std::any_of(result.artifacts.begin(),result.artifacts.end(),[](const auto& name){
        const auto lower=ascii_lower(name);
        return lower.ends_with(".html") || lower.ends_with(".htm");
    })) return;
    if (const auto n=required_button_actions(ctx)) {
        result.metadata["requiredButtonActions"]=n;
        result.result+="。用户明确要求实测按钮，请在 browser_preview(singleFile=true, responsive=true, steps=...) 中按原始数据核对切换前后可见值。";
        if(n>1)result.result+="同组实测初值、筛选、切回。两种屏幕的被测值均需恢复初值，检查 interaction.restored。";
    }
}
static Json preview_steps_schema() {
    const O id{{"type","string"},{"minLength",2},{"maxLength",65},{"description","唯一 #id"}};
    const O text{{"type","string"},{"minLength",1},{"maxLength",160}};
    const O expect{{"type","array"},{"minItems",1},{"maxItems",6},
                   {"items",schema({{"target",id},{"text",text}},{"target","text"})}};
    return O{{"type","array"},{"minItems",1},{"maxItems",8},
             {"items",schema({{"click",id},{"expect",expect},{"motionTarget",id},
                {"motionState",O{{"type","string"},{"enum",A{"moving","still"}}}}},{"expect"})}};
}
static bool valid_preview_steps(const Json& args) {
    if (!flag(args,"singleFile")) return false;
    if (args.find("corrects") && trim_action_str(str(args,"corrects")).empty())return false;
    const auto& steps=args.at("steps");
    if (steps.dump().size()>8192 || work_arguments::inspect(args,
            O{{"properties",O{{"steps",preview_steps_schema()}}}},"browser_preview")) return false;
    auto id=[](const std::string& v) {
        return v.size()>1 && v.front()=='#' && std::all_of(v.begin()+1,v.end(),[](unsigned char c){
            return (c>='0'&&c<='9')||(c>='a'&&c<='z')||(c>='A'&&c<='Z')||c=='-'||c=='_'||c>=128;
        });
    };
    bool action=false;
    for(const auto& step:steps.as_array()) {
        if(step.find("click")) {
            if(!id(str(step,"click")))return false;
            action=true;
        } else if (&step!=&steps.as_array().front())return false;
        if (bool(step.find("motionTarget"))!=bool(step.find("motionState")) ||
            (step.find("motionTarget") && !id(str(step,"motionTarget")))) return false;
        std::set<std::string> targets;
        for(const auto& v:step.at("expect").as_array()){
            const auto key=str(v,"target");
            if(!id(key)||!targets.insert(key).second||trim_action_str(str(v,"text")).empty())return false;
        }
    }
    return action;
}
static bool preview_problem(const Json& m) {
    if (!m.is_object()) return false;
    const auto* errors=m.find("errors");
    return (errors && errors->is_array() && !errors->as_array().empty()) ||
        num(m,"invalidGeometry")>0 || num(m,"brokenImages")>0 || num(m,"horizontalOverflow")>1 ||
        num(m,"linkedStyleAssets")>0;
}
// Use an isolated temporary controller, leaving the inspected document and
// the user's browser alone. No caller-supplied script or arbitrary selector.
// Only the host compares the page's observed values to the supplied oracle.
Json preview_button_checks(const std::string& url,const Json& steps,bool responsive,std::stop_token stop) {
    const auto sid="preview-check-"+source_data_digest(url);
    struct Close {
        NativeBrowserEngine& engine;
        const std::string& sid;
        ~Close(){try{engine.close_session(sid);}catch(...){}}
    } close{*native_browser,sid};
    // Track the union, even if a later step omits a field or reorders
    // targets. Only the values requested for this step enter its receipt.
    A tracked;
    std::map<std::string,std::size_t> index;
    for(const auto& step:steps.as_array())for(const auto& expected:step.at("expect").as_array()){
        const auto key=str(expected,"target");
        if(index.emplace(key,tracked.size()).second)tracked.emplace_back(key);
    }
    bool restored=true;
    // This host observation is used only to reconcile an exact, successful
    // table recheck with an earlier expectation missing cell separators.
    std::set<std::string> table_fields;
    for(const auto& key:tracked)table_fields.insert(key.as_string());
    A logs,views;
    const auto fail=[&](const std::string& reason){
        return Json(O{{"passed",false},{"reason",reason},{"states",std::move(logs)}});
    };
    for(int screen=0;screen<=(responsive?1:0);++screen){
        if(stop.stop_requested())return fail("已取消");
        if(screen && !native_browser->preview_viewport(sid,true))return fail("竖屏切换失败");
        const auto nav=native_browser->navigate(sid,url,10,stop);
        if(!flag(nav,"ok")||str(nav,"url")!=url)return fail("检查入口未加载或页面跳转");
        int n=0;
        Json initial;
        bool left_initial=false,back=false;
        A changed_ids;
        for(const auto& step:steps.as_array()){
            const auto click=str(step,"click");
            const auto motion_id=str(step,"motionTarget"),motion_state=str(step,"motionState");
            A targets;
            for(const auto& e:step.at("expect").as_array()) targets.emplace_back(str(e,"target"));
            logs.emplace_back(O{{"view",screen?"portrait":"desktop"},{"step",++n},{"click",click}});
            auto& row=logs.back();
            const auto probe=[&](bool prepare){
                const auto code="(()=>{if(location.href!=="+Json(url).dump()+")return null;const control="+
                    Json(prepare?click:"").dump()+",motion="+Json(prepare?"":motion_id).dump()+
                    ",targets="+Json(tracked).dump()+R"JS(;
                    const find=k=>{const nodes=document.querySelectorAll('#'+CSS.escape(k.slice(1)));
                       return nodes.length===1?nodes[0]:null};
                    const visible=x=>x&&x.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&
                      x.getBoundingClientRect().width>1&&x.getBoundingClientRect().height>1;
                    const values=targets.map(k=>{
                      const x=find(k);
                      if(!visible(x))return null;
                      const b=x.getBoundingClientRect();
                      for(let p=x.parentElement;p&&p!==document.documentElement;p=p.parentElement){
                         const box=p.getBoundingClientRect(),s=getComputedStyle(p);
                         if(s.overflowX!=='visible'&&(b.right<=box.left||b.left>=box.right)||
                            s.overflowY!=='visible'&&(b.bottom<=box.top||b.top>=box.bottom))return null;
                      }
                      const text=(x.innerText??x.textContent??'').trim();
                      return text.length>320?null:text;
                    });
                    const report=window.__dimensionRenderReport(true);
                    const tableFields=targets.map(k=>!!find(k)?.matches('table,thead,tbody,tfoot,tr'));
                    const result={values,tableFields,viewport:report.viewport,errors:report.errors,
                      invalidGeometry:report.invalidGeometry,brokenImages:report.brokenImages,linkedStyleAssets:report.linkedStyleAssets,
                      horizontalOverflow:report.horizontalOverflow,duplicateIds:report.duplicateIds?.groups||0};
                    // Sample one visible component, never the whole scene or
                    // arbitrary page code. A clock, sky or blinking label cannot
                    // stand in for the wheel selected by the caller.
                    if(motion){
                      const node=find(motion);
                      if(visible(node)){
                        const b=node.getBoundingClientRect(),css=getComputedStyle(node);
                        if(b.right>0&&b.bottom>0&&b.left<innerWidth&&b.top<innerHeight){
                          const matrix=node instanceof SVGGraphicsElement?node.getScreenCTM():null;
                          const values=[b.x,b.y,b.width,b.height,...(matrix?[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f]:[])];
                          if(values.every(Number.isFinite))result.pose=[
                             ...values.map(n=>Math.round(n*10000)),css.transform.slice(0,256),css.opacity];
                        }
                      }
                    }
                    if(control){
                      const el=find(control);
                      if(!visible(el)||!el.matches('button,[role=button],input[type=button]')||
                         el.matches(':disabled')||el.closest('a,form,[inert],[aria-disabled=true]'))
                        return {...result,blocked:true};
                      el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
                      const b=el.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;
                      const hit=document.elementFromPoint(x,y);
                      if(!hit||!el.contains(hit))return {...result,blocked:true};
                      result.x=x;result.y=y;
                    }
                    return result;
                })())JS";
                auto result=native_browser->eval_script(sid,code,stop);
                const auto* values=result.find("values");
                if(!values || !values->is_array() || values->as_array().size()!=tracked.size())return Json{};
                const auto* tables=result.find("tableFields");
                A subset;
                for(const auto& key:targets){
                    const auto i=index.at(key.as_string());
                    subset.push_back(values->as_array()[i]);
                    if(!tables || !tables->is_array() || tables->as_array().size()!=tracked.size() ||
                       !tables->as_array()[i].is_bool() || !tables->as_array()[i].as_bool())table_fields.erase(key.as_string());
                }
                result["tracked"]=*values;
                result["values"]=std::move(subset);
                return result;
            };
            auto diagnostic=[&](const Json& sample) -> std::string {
                const auto* size=sample.find("viewport");
                const auto* values=sample.find("values");
                if (!size || !size->is_array() || size->as_array().size()!=2 ||
                    !size->as_array()[0].is_number() || !size->as_array()[1].is_number() ||
                    !values || !values->is_array() || values->as_array().size()!=targets.size())
                    return "页面已跳转或无法读取检查结果。请先确认入口没有跳转，脚本能正常加载。";
                row["viewport"]=*size;
                if (size->as_array()[0].as_number()!=(screen?390:1280) ||
                    size->as_array()[1].as_number()!=(screen?844:800)) {
                    row["expectedViewport"]=screen?A{390,844}:A{1280,800};
                    return "预览器视口与预期不符，见 viewport 和 expectedViewport。请重新预览，无法据此判断按钮是否正常。";
                }
                if (num(sample,"duplicateIds")>0) {
                    row["duplicateIds"]=sample.at("duplicateIds");
                    return "检测到重复 ID，先确认页面内每个目标都唯一。";
                }
                if (preview_problem(sample)) {
                    for (auto key:{"errors","invalidGeometry","brokenImages","horizontalOverflow","linkedStyleAssets"})
                        if (const auto* value=sample.find(key)) row[key]=display_browser_json(*value);
                    if(num(sample,"linkedStyleAssets")>0)
                        return "本步触发的 CSS 依赖其他本地文件。请将背景图或字体内嵌到单文件后再实测。";
                    return "页面存在脚本、资源或布局问题，详见本步的检查结果。";
                }
                return {};
            };
            Json before;
            if(!click.empty()){
                before=probe(true);
                if(auto error=diagnostic(before);!error.empty())return fail("点击前："+error);
                if(initial.is_null())initial=before.at("tracked");
                if(flag(before,"blocked")||num(before,"x",-1)<0||num(before,"y",-1)<0)
                    return fail("按钮未找到、不唯一、不可用、被遮挡或不支持");
                if(stop.stop_requested()||!flag(native_browser->click(sid,"",num(before,"x"),num(before,"y"),stop),"ok"))
                    return fail("未成功派发点击");
            }
            bool passed=false,previous_match=false;
            Json last_sample;
            int samples=0;
            std::set<std::string> poses;
            const bool track=!motion_id.empty();
            for(int retry=0;retry<7 && !stop.stop_requested();++retry) {
                if(retry)std::this_thread::sleep_for(std::chrono::milliseconds(track?76+retry*7:100));
                auto after=probe(false);
                if(auto error=diagnostic(after);!error.empty())return fail(error);
                const auto& values=after.at("values");
                row["values"]=display_browser_json(values);
                bool match=true;
                for(std::size_t i=0;i<targets.size();++i){
                    const auto& value=values.as_array()[i];
                    match&=value.is_string()&&value.as_string()==trim_action_str(str(step.at("expect").as_array()[i],"text"));
                }
                const bool changed=click.empty()||values.dump()!=before.at("values").dump();
                bool motion_ok=!track;
                if (track) {
                    const auto* pose=after.find("pose");
                    if (!match || !changed || !pose || !pose->is_array()) {
                        samples=0;
                        poses.clear();
                    } else {
                        ++samples;
                        poses.insert(pose->dump());
                    }
                    // Use consecutive observations while the expected label
                    // holds. A single stale frame cannot certify a pause.
                    motion_ok=samples>=4 && (motion_state=="moving" ? poses.size()>=2 : poses.size()==1);
                    row["motion"]=O{{"target",motion_id},{"expected",motion_state},
                        {"samples",samples},{"distinct",static_cast<int>(poses.size())},{"passed",motion_ok}};
                    if (retry==6 && match && changed && !motion_ok)
                        return fail(samples<4?"无法连续采样指定的可见组件。请检查 motionTarget 是否唯一、可见且有尺寸。":
                            motion_state=="moving"?"文字已符合，指定组件仍静止。请核对该组件的实际运动与减少动态效果设置。":
                            "文字已符合，指定组件仍在变化。请检查暂停时的计时和运动。");
                }
                if(match&&changed&&previous_match&&motion_ok){
                    const auto& current=after.at("tracked");
                    if(click.empty())initial=current;
                    else {
                        // Both samples must show the initial value. Never
                        // grant a restore on a missing or hidden result.
                        changed_ids.clear();
                        bool moved=false,visible=false;
                        for(std::size_t i=0;i<tracked.size();++i){
                            const auto& base=initial.as_array()[i];
                            if(!base.is_string())continue;
                            visible=true;
                            const auto& item=current.as_array()[i];
                            const auto& prior=last_sample.as_array()[i];
                            if(item.is_string() && prior.is_string() && item.as_string()==base.as_string() &&
                               prior.as_string()==base.as_string())continue;
                            changed_ids.push_back(tracked[i]);
                            if(item.is_string() && prior.is_string() && item.as_string()==prior.as_string() &&
                               item.as_string()!=base.as_string())moved=true;
                        }
                        back=visible && left_initial && changed_ids.empty();
                        left_initial|=moved;
                    }
                    passed=true;break;
                }
                previous_match=match&&changed;
                if(previous_match)last_sample=after.at("tracked");
                if(retry==6&&match&&!changed)return fail("点击前后核对值完全相同，请核实按钮响应并选择会变化的结果");
            }
            if(!passed){
                std::string reason="未找到可见结果或文本不符。values 按 expect 顺序排列。";
                if(std::any_of(targets.begin(),targets.end(),[&](const auto& k){return table_fields.contains(k.as_string());}))
                    reason+="表格 innerText 列间为制表符，行间为换行，核实各格后按原步骤用精确分隔符重测。";
                auto problem=fail(reason);
                problem["expectationMismatch"]=true;
                return problem;
            }
        }
        restored&=back;
        views.emplace_back(O{{"view",screen?"portrait":"desktop"},{"changed",left_initial},
            {"restored",back},{"notRestored",std::move(changed_ids)}});
    }
    A tables;
    for(const auto& key:table_fields)tables.emplace_back(key);
    return O{{"passed",true},{"states",std::move(logs)},{"restored",restored},{"restoreChecks",std::move(views)},
             {"tableTargets",std::move(tables)}};
}
