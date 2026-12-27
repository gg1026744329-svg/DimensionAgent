// Map Codex workflows to the client's existing execution boundaries. These
// are candidates until the native caller supplies the session's tool set.
// Never pass through a manifest's command, endpoint, prompt, or credentials.
const browser=['browser_preview','browser_navigate','browser_read','browser_click','browser_type','browser_screenshot','browser_close','view_image'];
const office=['read_attachment','read_document','write_file','host_exec','verify_file'];
const desktop=['windows_computer_observe','windows_computer'];
const local='dimension:work-local-tools';
const preview='dimension:work-visual-review';
const doc='dimension:work-office';
const computer='dimension:work-computer';
const mappings=new Map([
 ['browser@openai-bundled',[preview,browser,'浏览器 网页 预览 浏览 检查 截图 动画 SVG HTML','用 browser_preview 验本地入口，在线页面用 browser_navigate。']],
 ['computer-use@openai-bundled',[computer,desktop,'桌面 电脑 控制 观察 窗口','先观察目标窗口，每步后核对。操作仍受会话权限控制。']],
 ['unified-computer-use@openai-bundled',[computer,desktop,'桌面 电脑 统一 操作','原宿主接口不可复用。若当前会话提供桌面工具，可用本机流程。',true]],
 ['codex-app-tools@openai-bundled',[local,[],'客户端 应用 连接器 宿主','Codex 客户端专属操作需要原宿主。可先查本机已有连接。',true]],
 ['visualize@openai-bundled',[preview,browser,'可视化 图表 流程图 交互','用离线 HTML 或 SVG 实现，再检查布局、数据与交互。']],
 ['visualize@openai-curated-remote',[preview,browser,'可视化 图表 流程图 交互','本地页面可预览，原宿主的在线画布需要单独连接。',true]],
 ['documents@openai-primary-runtime',[doc,office,'文档 文字 排版 Word DOCX','本机可读文档。写入时先核对可用的生成环境，再读回成品。']],
 ['pdf@openai-primary-runtime',[doc,office,'文档 扫描 页码 PDF','按页提取文字。扫描页交视觉模型核对，生成后重读目标页。']],
 ['presentations@openai-primary-runtime',[doc,office,'演示 幻灯片 演示文稿 PPTX PowerPoint','按页核对标题和文字。渲染需可用的生成环境，在线画布另需宿主。']],
 ['spreadsheets@openai-primary-runtime',[doc,office,'报表 工作簿 电子表格 公式 Excel XLSX','按工作表和行列核对。Excel 实时控制和在线画布另需对应连接。']],
 ['template-creator@openai-primary-runtime',[doc,office,'模板 样式 版式 文档','使用本地文档和样本核对模板，确认占位内容、工作表或页码。']],
 ['tripo3d-api@juzi-local-tools',[local,[],'三维 建模 3D 模型 Tripo','先列出服务工具。调用模型生成或上传前确认授权、费用和参数。',false,['tripo']]],
]);
const bySkill=new Map([
 ['codex:develop-web-game',[preview,browser,'网页游戏 交互 动画','检查现有脚本的依赖。内置网页验收不会自动运行外部脚本。']],
 ['codex:professional-sketchup-modeling',[local,[],'建模 三维 草图大师','按需要连接本机 SketchUp，先读取工具目录。',false,['sketchup-mcp']]],
 ['codex:tripo3d-api',mappings.get('tripo3d-api@juzi-local-tools')],
 ['codex:imagegen',[local,[],'图片 画图 生图 图像生成 图像编辑','图像生成仍需当前已授权的图像服务，读取指南不会提供服务。',true]],
 ['codex:skill-creator',[local,['read_file','write_file','verify_file'],'技能 创建 编写','工作区内编写 SKILL.md 并核对触发条件、引用和可执行步骤。']],
 ['codex:review-agent',['dimension:work-file-verification',['read_file','grep_files','work_project_checks'],'代码 审查 评审 回归','按用户范围检查变更，使用实际项目测试核实风险。']],
 ['codex:craft-anything',[local,['read_file','grep_files','view_image','work_project_checks'],'研究 复现','按可用工具查证原资料、实现和测试。']],
]);
const hostTerms=new Map([
 ['audiogen','音乐 音效 声音 音频 语音'],['pages','页面 协作 空间 评论 计划'],['sites','站点 网站 发布 网页'],
 ['plugin-management','插件 管理 查找'],['work-pets','桌宠 宠物 角色 像素'],['video-tool','视频 理解 片段'],['visualize','可视化 图表']
]);
export function aliases(row){
  const map=row.pluginId?mappings.get(row.pluginId):bySkill.get(row.skillId);
  return [row.pluginId,row.referenceOnly&&hostTerms.get(row.plugin),row.plugin&&row.name&&row.plugin+':'+row.name,map?.[2],row.name==='excel-live-control'?'Excel 实时控制':''].filter(Boolean).join(' ');
}
export function pluginRoute(row,servers,request){
  if(row.referenceOnly)return {mode:'host',guide:local,checked:Array.isArray(request?.sessionTools),nativeTools:[],
    requiresHost:true,referenceOnly:true,hint:'已关联原宿主的只读指南。未连接其在线服务，不能据此执行、访问账户或发布。'};
  let map=row.pluginId?mappings.get(row.pluginId):bySkill.get(row.skillId);
  if(row.name==='excel-live-control'&&row.pluginId==='spreadsheets@openai-primary-runtime')
    map=[doc,[],'','Excel 实时控制依赖专用连接。已保存的本地工作簿可用 read_document 查看。',true];
  const [guide,tools,,hint,host,refs]=map||[local,[]];
  const configured=new Set([...(row.serverRefs||[]),...(refs||[])]);
  const mcpServers=[];
  for(const spec of servers?.values()||[]){
    if(spec.source==='codex'&&configured.has(spec.serverName.replace(/^codex:/,'')))mcpServers.push(spec.serverName);
  }
  const checked=Array.isArray(request?.sessionTools);
  const has=name=>!checked||request.sessionTools.includes(name);
  const nativeTools=tools.filter(has);
  const mcp=mcpServers.length>0&&has('call_harness_mcp');
  const probe=mcpServers.length===1?{serverName:mcpServers[0],action:'list_tools'}:null;
  const mode=mcp?'mcp':nativeTools.length?'local':host?'host':tools.length||mcpServers.length?'restricted':row.host?'host':'guide';
  return {mode,guide,checked,nativeTools,...(mcp?{mcpServers,...(probe?{probe}:{})}:{}),
    ...(host||row.host&&!mcp?{requiresHost:true}:{}),
    hint:mode==='restricted'?'当前会话没有相应本地工具，不能从指南推断权限。':
      mode==='mcp'?(probe?'先用 call_harness_mcp 按 probe 查询。仅登记，尚未连接。':'请核对完整 serverName 后按需用 list_tools 查询。服务尚未连接。'):
      hint||(mode==='host'?'需要原宿主或已获授权的连接。':'仅本地指南。请先核实依赖。')};
}
export function pluginList(bundles,skills,servers,request,needle,offset,limit){
  const matches=[];
  const exact=bundles.some(p=>p.plugin.toLowerCase()===needle||p.pluginId.toLowerCase()===needle);
  for(const p of bundles){
    if(exact&&p.plugin.toLowerCase()!==needle&&p.pluginId.toLowerCase()!==needle)continue;
    const rows=skills.filter(s=>s.pluginId===p.pluginId);
    if(p.referenceOnly&&!rows.length)continue;
    const route=pluginRoute(p,servers,request);
    const query=[p.pluginId,p.provider,aliases(p),route.guide,...route.nativeTools,...(route.mcpServers||[]),
      ...rows.flatMap(s=>[s.skillId,s.name,s.description,aliases(s)])].join(' ').toLowerCase();
    if(needle&&!needle.split(/\s+/).every(q=>query.includes(q)))continue;
    const ids=rows.map(s=>s.skillId);
    matches.push({id:p.pluginId,plugin:p.plugin,version:p.version,status:route.mode,
      ...(p.referenceOnly?{referenceOnly:true}:{}),
      skillIds:ids.slice(0,32),skillCount:ids.length,route});
  }
  const plugins=matches.slice(offset,offset+limit);
  const visible=new Set(plugins.map(p=>p.id));
  const linkedGuides=matches.filter(x=>x.referenceOnly).length;
  return {ok:true,totalPlugins:matches.length,activePlugins:matches.length-linkedGuides,referencePacks:linkedGuides,plugins,totalSkills:matches.reduce((n,p)=>n+p.skillCount,0),
    skills:skills.filter(s=>visible.has(s.pluginId)).slice(0,50).map(({skillId,pluginId})=>({skillId,pluginId})),
    nextOffset:offset+limit<matches.length?offset+limit:null,mcpServers:[],
    note:'按插件翻页。用 read_harness_skill 读 skillIds 或 route.guide。完整技能用 codex: 加插件名检索。当前会话工具清单和调用回执决定可执行范围。'};
}
