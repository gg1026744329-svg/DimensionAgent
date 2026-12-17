// Local catalog only. No skill text, hidden instruction or automatic submission.
const labels = {
  'dimension:work-file-verification':['修改与核验文件','防止覆盖他人修改，复测项目并保留验收记录。'],
  'dimension:work-visual-review':['检查网页与动画','核对横竖屏布局、动效、遮挡和交互。'],
  'dimension:work-local-tools':['使用本地工具','查找可用的技能、参考文件和已连接的 MCP 服务。'],
  'dimension:ratkin-routing':['鼠族模型调度','在允许的模型池中为不同工作选择合适的成员。'],
  'codex:skill-creator':['编写技能','把重复工作整理成可复用的技能和验收步骤。'],
  'codex:skill-installer':['安装技能','查阅本机 Codex 的技能安装流程和依赖。'],
  'codex:openai-docs':['OpenAI 开发文档','查阅 API、模型和开发工具的使用说明。'],
  'codex:craft-anything':['研究与复现','拆解已有项目的设计，规划实现与验证方法。'],
  'codex:documents':['文档','制作和检查文字文档，保留段落和分页格式。'],
  'codex:spreadsheets':['电子表格','组织数据、公式、图表和核验步骤。'],
  'codex:presentations':['演示文稿','规划内容和版式，检查整份演示文稿。'],
  'codex:pdf':['PDF 文档','阅读、制作与检查 PDF 页面。'],
  'codex:imagegen':['图像生成','查阅图像生成与编辑流程。需要相应的图像服务。'],
  'codex:create-statusline':['状态栏','查看 Codex 终端状态栏的配置方法。'],
  'codex:match-settings-to-the-task':['匹配任务设置','按任务复杂程度选择执行方式和模型设置。'],
  'codex:review-agent':['代码审查','核对代码变更、回归风险和遗漏的测试。'],
  'codex:develop-web-game':['网页游戏开发','实现浏览器游戏、运行测试并检查交互。'],
  'codex:higgsfield-game-generation':['Higgsfield 游戏制作','查看从创意到可玩原型的制作流程，生成素材需要相应服务。'],
  'codex:tripo3d-api':['Tripo 3D 建模','查阅使用 Tripo 接口创建和处理三维模型的步骤。'],
  'codex:tripo3d-api/tripo3d-api':['Tripo 3D 建模插件','使用插件指南核对三维模型生成服务和参数。'],
  'codex:game-design-theory':['游戏设计','规划核心玩法、难度和玩家反馈。'],
  'codex:game-engine':['游戏引擎','规划场景、状态和运行循环。'],
  'codex:game-feel':['游戏手感','检查操作响应、动作节奏和视听反馈。'],
  'codex:multiplayer-game':['多人游戏','规划联机同步和多人交互。'],
  'codex:professional-sketchup-modeling':['SketchUp 建模','使用本机建模服务搭建和检查场景。'],
  'codex:ue5-anime-toon-shading':['虚幻引擎卡通渲染','检查 UE5 卡通材质、光照与描边。'],
  'codex:computer-use':['桌面操作指南','查阅桌面观察与操作方法，实际操作使用当前客户端的权限。'],
  'codex:visualize':['可视化','用图表和交互示例解释数据与流程。'],
  'codex:spreadsheets/excel-live-control':['Excel 实时操作','查阅工作簿联动方法，需要对应的 Excel 接口。'],
  'codex:template-creator':['模板制作','制作可以反复使用的文档和演示模板。'],
};
const make=(tag,cls,text)=>{
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text)node.textContent=text;
  return node;
};
function button(cls,text,action){
  const b=make('button',cls,text);
  b.type='button';b.addEventListener('click',action);return b;
}
function describe(row){
  const [title,summary]=labels[row.id]||[row.name,row.description];
  const project=row.id.startsWith('project:');
  const origin=project?'项目':row.guideOnly?'插件指南':row.id.startsWith('dimension:')?'内置':'Codex';
  const source=project?(row.origin==='.agents'||row.origin==='.codex'?row.origin:''):'';
  return {...row,title,summary,origin,source,
    keywords:[title,summary,row.id,row.description,origin,source,row.plugin].join(' ').toLowerCase()};
}
async function loadSource(api,source,scope,signal){
  const rows=[],query=new URLSearchParams({source});
  if(source==='project'){
    if(!scope.botId||scope.groupId)return rows;
    query.set('botId',scope.botId);
    if(scope.runId)query.set('runId',scope.runId);
  }
  for(let offset=0;offset!==null;){
    if(signal.aborted)break;
    query.set('offset',offset);
    const response=await api('/api/dimension/work/local-skills?'+query,{signal});
    if(!response?.available)throw Error('unavailable');
    for(const row of response.skills||[]){
      if(row.id?.startsWith(source+':')&&/^[a-z0-9_.:/-]{1,200}$/i.test(row.id))rows.push(describe(row));
    }
    if(!Number.isSafeInteger(response.nextOffset)||response.nextOffset<=offset)break;
    offset=response.nextOffset;
  }
  return rows;
}
async function catalog(api,scope,signal){
  const sources=['dimension','codex','project'];
  const groups=await Promise.allSettled(sources.map(source=>loadSource(api,source,scope,signal)));
  const entries=groups.flatMap(g=>g.status==='fulfilled'?g.value:[]);
  entries.sort((a,b)=>Number(!a.id.startsWith('dimension:'))-Number(!b.id.startsWith('dimension:'))||
    Number(a.guideOnly)-Number(b.guideOnly)||a.id.localeCompare(b.id));
  return {entries,unavailable:groups.some(g=>g.status==='rejected'),
    projectFailed:groups[sources.indexOf('project')].status==='rejected'};
}
const pickLine=/^使用技能 \x60((?:codex|dimension|project):[a-zA-Z0-9_.:/-]+)\x60。$/;
function picked(line){
  const id=pickLine.exec(line)?.[1];
  return id&&id.length<=200&&!id.endsWith(':')?id:null;
}
function insertSkill(input,id,toast,token=null){
  // Only the explicit shortcut may replace text. Preserve an existing
  // selection in the + picker and ignore illustrative picks inside code.
  const {value,selectionStart,selectionEnd,selectionDirection}=input;
  const start=token?.start??0,end=token?.end??0;
  let prefix='使用技能 \x60'+id+'\x60。\n';
  for(const line of value.split(/\r?\n/)){
    const prev=picked(line);
    if(!prev)break;
    if(prev===id){prefix='';break;}
  }
  if(input.maxLength>=0&&value.length+prefix.length-(end-start)>input.maxLength){
    toast('输入框内容较长，未插入技能。');return;
  }
  if(prefix||token){
    input.setRangeText(prefix,start,end,'end');
    if(!token)input.setSelectionRange(selectionStart+prefix.length,selectionEnd+prefix.length,selectionDirection);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  input.focus({preventScroll:true});
}
function skillOption(row,choose){
  const pick=button('wsk-entry','',choose);pick.dataset.skill=row.id;
  const name=make('span','wsk-name',row.title),tag=make('span','wsk-origin',row.origin);
  if(row.source)tag.append(document.createTextNode(' · '+row.source));
  pick.append(name,tag,make('code','wsk-id',row.id));
  if(row.summary)pick.append(make('span','wsk-detail',row.summary));
  return pick;
}
let closeCurrent;
export function openWorkSkills({api,anchor,input,context,toast}){
  closeCurrent?.();
  const scope=context();
  if(!scope||!anchor||!input)return;
  const initial=JSON.stringify(scope),changed=()=>JSON.stringify(context())!==initial;
  const panel=make('section','work-skills-popup');
  panel.setAttribute('role','dialog');
  panel.setAttribute('aria-label','本机技能');
  const header=make('header'),title=make('strong','','本机技能');
  const status=make('span','wsk-status','正在读取…');
  status.setAttribute('aria-live','polite');
  const search=make('input','wsk-search');
  search.type='search';search.placeholder='搜索名称或用途';search.autocomplete='off';
  search.setAttribute('aria-label','搜索名称或用途');
  const tabs=make('div','wsk-filters'),list=make('div','wsk-list');
  const foot=make('footer','','选中后只插入技能名，发送前可以修改。');
  const lifecycle=new AbortController();
  const {signal}=lifecycle;
  const close=(focus=false)=>{
    lifecycle.abort();
    panel.remove();
    if(closeCurrent===close)closeCurrent=null;
    if(focus)anchor.focus({preventScroll:true});
  };
  closeCurrent=close;
  const quit=button('wsk-close','×',()=>close(true));quit.setAttribute('aria-label','关闭技能库');
  header.append(title,status,quit);
  panel.append(header,search,tabs,list,foot);
  document.body.append(panel);
  const place=()=>{
    const box=anchor.getBoundingClientRect();
    if(!box.width||!box.height||changed()){close();return;}
    panel.style.left=Math.max(8,Math.min(box.left,innerWidth-panel.offsetWidth-8))+'px';
    const card=input.closest('.composer-card')?.getBoundingClientRect();
    // Keep the user's selection visible whenever there is room. For a nearly
    // full-height editor the list must still have at least one usable row.
    const top=Math.min(innerHeight-8,Math.max(Math.min(285,innerHeight-8),(card?.top??box.top)-10));
    panel.style.maxHeight=Math.max(0,top-8)+'px';
    panel.style.bottom=Math.max(8,innerHeight-top)+'px';
  };
  place();
  if(signal.aborted)return;
  window.addEventListener('resize',place,{signal});
  document.addEventListener('pointerdown',e=>{if(!panel.contains(e.target))close();},{capture:true,signal});
  document.addEventListener('focusin',e=>{if(!panel.contains(e.target))close();},{signal});
  const choose=row=>{
    if(signal.aborted)return;
    if(changed()||!input.isConnected||input.disabled||input.readOnly){
      close();toast('会话已切换，未改动输入框。');return;
    }
    close();
    insertSkill(input,row.id,toast);
  };
  let entries=[],active='全部',loading=true,unavailable=false,projectFailed=false;
  const paint=()=>{
    const q=search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hits=entries.filter(row=>(active==='全部'||row.origin===active)&&q.every(w=>row.keywords.includes(w)));
    status.textContent=loading?'正在读取…':hits.length+' 项';
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.filter===active));
    list.replaceChildren();
    if(!hits.length){
      const emptyProject=active==='项目'&&!entries.some(row=>row.origin==='项目');
      list.append(make('div','wsk-empty',loading?'正在读取本机目录…':
        emptyProject&&!projectFailed?'当前项目没有技能。可在 .agents/skills 或 .codex/skills 下的技能目录中添加 SKILL.md。':
        unavailable?'部分目录无法读取。请检查本机技能配置。':'没有符合条件的技能'));
    }
    for(const row of hits){
      list.append(skillOption(row,()=>choose(row)));
    }
    list.scrollTop=0;
    foot.textContent=unavailable?'部分目录读取失败。已加载的技能仍可选择。':
      active==='项目'?'只插入技能编号，发送后按当前项目和版本读取。':
      hits.some(row=>row.guideOnly)?'选中只插入技能名。插件指南所需的服务须另行连接。':
      '选中后只插入技能名，发送前可以修改。';
    place();
  };
  for(const label of ['全部','项目','内置','Codex','插件指南']){
    const b=button('wsk-filter',label,()=>{active=label;paint();});
    b.dataset.filter=label;tabs.append(b);
  }
  search.addEventListener('input',paint);
  panel.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229)return;
    const rows=[...list.querySelectorAll('button')],at=rows.indexOf(e.target);
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}
    if(e.key==='Enter'&&e.target===search){e.preventDefault();e.stopPropagation();rows[0]?.click();}
    if(['ArrowDown','ArrowUp'].includes(e.key)&&rows.length){
      e.preventDefault();e.stopPropagation();
      if(e.key==='ArrowUp'&&at===0)search.focus();
      else rows[at<0?(e.key==='ArrowUp'?rows.length-1:0):(at+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length].focus();
    }
  });
  paint();search.focus({preventScroll:true});
  catalog(api,scope,signal).then(result=>{
    if(signal.aborted)return;
    ({unavailable,projectFailed,entries}=result);
    loading=false;paint();
  });
}

// The only implicit action of typing $ is a local directory lookup. It may
// follow other explicit picks but never fires inside prose, commands or code.
export function skillShortcut(value,end){
  if(end<1||end>value.length||end<value.length&&!/\s/.test(value[end]))return null;
  const start=value.lastIndexOf('\n',end-1)+1;
  if(value[start]!=='$'||end-start>201)return null;
  const query=value.slice(start+1,end);
  if(!/^(?:[\p{L}_][\p{L}\p{M}\d_.:/-]*)?$/u.test(query)||/^env:/i.test(query))return null;
  if(start&&!value.slice(0,start-1).split('\n').every(picked))return null;
  return {start,end,query:query.toLowerCase()};
}

export function bindWorkSkillShortcut(input,{api,context,composing,toast}){
  let menu=null;
  const close=()=>{
    if(!menu)return;
    menu.controller.abort();
    menu.panel.remove();
    if(input.getAttribute('aria-controls')==='workSkillMatches')
      for(const key of ['aria-controls','aria-activedescendant','aria-autocomplete'])input.removeAttribute(key);
    menu=null;
  };
  const valid=m=>menu===m&&input.isConnected&&!input.disabled&&!input.readOnly&&
    document.activeElement===input&&m.value===input.value&&m.token.end===input.selectionStart&&
    input.selectionEnd===input.selectionStart&&m.scope===JSON.stringify(context());
  function place(m){
    if(!valid(m))return close();
    const rect=(input.closest('.composer-card')||input).getBoundingClientRect();
    if(rect.top<100||!rect.width)return close();
    Object.assign(m.panel.style,{bottom:innerHeight-rect.top+8+'px',maxHeight:rect.top-18+'px',
      left:Math.max(8,Math.min(rect.left,innerWidth-m.panel.offsetWidth-8))+'px'});
  }
  function choose(m,row){
    if(!valid(m))return close();
    close();
    insertSkill(input,row.id,toast,m.token);
  }
  function paint(m){
    if(!valid(m))return close();
    m.selected=-1;
    input.removeAttribute('aria-activedescendant');
    const q=m.token.query;
    const rank=r=>r.id===q||r.name?.toLowerCase()===q||r.title?.toLowerCase()===q?0:
      r.id.split(':')[1]?.startsWith(q)||r.title?.toLowerCase().startsWith(q)?1:2;
    const hits=m.entries.filter(row=>row.keywords.includes(q));
    if(q)hits.sort((a,b)=>rank(a)-rank(b));
    m.list.replaceChildren();
    if(!hits.length)return close();
    for(const [i,row] of hits.entries()){
      const option=skillOption(row,()=>{if(m.list.contains(option))choose(m,row);});
      option.id='workSkillMatch'+i;option.tabIndex=-1;
      option.setAttribute('role','option');option.setAttribute('aria-selected','false');
      option.onmousedown=e=>e.preventDefault();
      m.list.append(option);
    }
    m.list.scrollTop=0;
    place(m);
  }
  function show(e){
    if(composing(e)||document.activeElement!==input||input.selectionStart!==input.selectionEnd)return close();
    const token=skillShortcut(input.value,input.selectionEnd);
    const scope=token&&context();
    if(!scope||scope.groupId||scope.mode!=='work')return close();
    const key=JSON.stringify(scope);
    if(menu&&menu.scope===key){
      menu.value=input.value;menu.token=token;
      if(menu.entries)paint(menu);
      return;
    }
    close();
    const panel=make('section','work-skills-popup wsk-inline'),list=make('div','wsk-list');
    list.id='workSkillMatches';list.setAttribute('role','listbox');list.setAttribute('aria-label','本机技能');
    list.append(make('div','wsk-empty','正在读取本机目录…'));
    panel.append(make('header','','↑ ↓ 选择 · Tab 插入 · Esc 收起'),list);
    document.body.append(panel);
    input.setAttribute('aria-controls',list.id);input.setAttribute('aria-autocomplete','list');
    const m=menu={token,scope:key,value:input.value,panel,list,controller:new AbortController(),selected:-1};
    place(m);
    catalog(api,scope,m.controller.signal).then(({entries})=>{
      if(menu!==m)return;
      m.entries=entries;paint(m);
    });
  }
  input.addEventListener('input',show);
  input.addEventListener('compositionstart',close);
  input.addEventListener('compositionend',()=>requestAnimationFrame(()=>show({target:input})));
  input.addEventListener('blur',close);
  input.form?.addEventListener('submit',close,true);
  document.addEventListener('selectionchange',()=>{if(menu&&!valid(menu))close();});
  window.addEventListener('resize',()=>{if(menu)place(menu);});
  window.addEventListener('dimension-language',close);
  input.addEventListener('keydown',event=>{
    const m=menu;
    if(!m||composing(event)||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    if(!valid(m))return close();
    if(!['Escape','ArrowDown','ArrowUp','Tab','Enter'].includes(event.key))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(event.key==='Escape')return close();
    if(!m.entries)return;
    const rows=m.list.children,n=rows.length;
    if(event.key==='Tab'||event.key==='Enter')return rows[Math.max(m.selected,0)]?.click();
    if(m.selected>=0)rows[m.selected].setAttribute('aria-selected','false');
    const down=event.key==='ArrowDown';
    m.selected=m.selected<0?(down?0:n-1):(m.selected+(down?1:-1)+n)%n;
    const row=rows[m.selected];
    row.setAttribute('aria-selected','true');input.setAttribute('aria-activedescendant',row.id);
    row.scrollIntoView({block:'nearest'});
  },true);
}
