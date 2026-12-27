// Labels and examples belong to the UI only. The server resolves each
// selected ID against its own allowlist and reads the packaged SKILL.md.
export const partnerSkills=[
  ['plan-day','安排今天','排好先后，留出空当','帮我把今天这几件事按轻重缓急排一下，留点机动时间。','计划 优先级 待办 时间表'],
  ['build-checklist','整理成待办','从对话里挑出要做的事','把还没做的事整理成一份可以勾选的清单，待确认的单独列。','清单 目标 笔记 会议纪要 保存 步骤'],
  ['check-dates','日期与倒排','从截止日倒推可用天数','帮我从截止日往回排，列出关键日期，也留点时间复核。','排期 日程 工作日 日期差 间隔 多少天 周末'],
  ['check-budget','比价与分摊','看单价，算预算和人均花费','用我给的报价和数量算一算，帮我核对每项花费和预算。','预算 购物 凑单 均摊 AA 钱 价格 账单 金额'],
  ['plan-trip','准备出行','排路线，留个雨天方案','帮我安排一趟不赶路的旅行，算上交通和预算，再备一个下雨天的方案。','路线 旅行 旅游 行程 周末 出发 酒店'],
  ['draft-reply','帮我回一句','换个语气，保留原意','帮我回下面这段话，给我一个轻松的版本和一个正式的版本。别替我做承诺。','润色 说清楚 消息 拒绝 回复 写作 语气'],
  ['verify-sources','核对资料','找出处，核实日期和说法','帮我核实这条消息，找一下原始出处和日期，把还不能确认的地方单独说清楚。','来源 查证 资料核对 事实 真假 新闻 官方 检索 搜索 论文'],
  ['compare-files','读文件与对照版本','标出改动和原文位置','读一下我附上的文件，先说哪些地方跟我有关。如果有两份，帮我对照变化，标上原文位置。','附件 对比 比较 差异 PDF 合同 文档 版本 表格'],
  ['prepare-brief','整理工作交接','把约定写成 Work 草稿','把我们说好的要求整理成能交给 Work 的草稿，写清目标、现状和验收方法。','工作 拟稿 提示词 需求 交接 项目']
].map(([id,title,summary,example,tags])=>({id:'dimension:'+id,title,summary,example,tags}));

export const partnerSkill=id=>partnerSkills.find(x=>x.id===id);

const toolLabels={
  calculate_budget:'核对金额',calendar_days:'核对日期',propose_checklist:'生成待选清单',
  propose_work_intervention:'准备工作草稿',propose_reminder:'准备提醒',read_attachment:'读取附件',
  find_partner_messages:'回看这段对话',work_recent_activity:'查阅工作进展',work_delivery_status:'核对交付文件',
  chat_web_lookup:'查询公开资料',browser_navigate:'打开网页',browser_read:'阅读网页',
  win_host_inspect:'查看本机状态',list_skills:'查找技能',list_harness_arsenal:'查找技能和工具',
  read_skill:'查阅技能',read_harness_skill:'查阅技能',read_partner_skill:'查阅技能',
  list_plugin_tools:'查找插件',call_plugin_tool:'查询插件',call_harness_mcp:'查询已连接服务',
  team_status:'核对团队进度',github_status:'查看仓库状态',inspect_group_routes:'查看成员配置',
  list_files:'查看目录',read_file:'读取文件',grep_files:'搜索文件',verify_file:'核对文件',view_image:'查看图片'
};
function caption(call){
  if(call.name==='partner_lookup')return call.args?.kind==='shopping'?'查商品和价格':'查询公开资料';
  if(call.name==='read_partner_skill' || call.name==='read_harness_skill'){
    const item=partnerSkill(call.args?.skillId);
    if(item)return item.title;
  }
  return toolLabels[call.name]||'工具查询';
}
function el(tag,cls,text){
  const e=document.createElement(tag);
  if(cls)e.className=cls;
  if(text!=null)e.textContent=text;
  return e;
}
function detail(cls,expanded,id,label){
  const d=el('details',cls);
  d.dataset.id=id;
  d.open=expanded.has(id);
  d.append(el('summary','',label));
  return d;
}
// Long conversations keep receipts collapsed. Construct their potentially
// large tables and raw traces only if the user actually looks at them.
function onReveal(details,fill){
  if(details.open)fill();
  else details.addEventListener('toggle',function show(){
    if(!details.open)return;
    details.removeEventListener('toggle',show);
    fill();
  });
}
export function partnerEvidence(row,expanded){
  const calls=row.toolCalls;
  const actions=calls.filter(c=>!c.ok || !['read_partner_skill','read_harness_skill','read_skill'].includes(c.name));
  const labels=[...new Set((actions.length?actions:calls).map(caption))],failed=calls.filter(c=>!c.ok).length;
  const title=labels.slice(0,2).join(' · ')+(labels.length>2?' 等 '+labels.length+' 项':'')+
    (failed?' · '+failed+' 次未完成':'');
  const group=detail('pt-evidence',expanded,row.id,title);
  const guide=calls.find(c=>c.ok && ['read_partner_skill','read_harness_skill'].includes(c.name) && partnerSkill(c.args?.skillId));
  if(guide)group.dataset.guide=guide.args.skillId;
  group.firstElementChild.setAttribute('aria-label',title+'，查看 '+calls.length+' 条处理记录');
  onReveal(group,()=>{
    calls.forEach((c,i)=>{
      const item=detail('pt-trace',expanded,row.id+'-tool-'+i,(c.ok?'':'未完成 · ')+caption(c));
      item.append(el('code','',c.name),el('pre','',c.preview||'没有更多记录'));
      const reuse=group.querySelector('.pt-reuse');
      group.insertBefore(item,reuse);
    });
  });
  return group;
}
const formatMoney=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const yuan=value=>'¥'+formatMoney.format(value/100);
const perUnit=value=>{
  if(value>0 && value<0.0001)return '不足 ¥0.000001';
  return '¥'+(value/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6});
};
const remaining=value=>value<0?'超出 '+yuan(-value):value===0?'刚好用完':'剩余 '+yuan(value);
function fact(card,label,value,cls=''){
  const line=el('div','pt-fact '+cls);
  line.append(el('span','',label),el('strong','',value));
  card.append(line);
}
function receipt(r,expanded,id){
  const data=r.result;
  if(r.name==='calendar_days'){
    const n=data.count;
    const delta=n===0?(data.days===0?'同一天':'计入 0 天'):(n>0?'往后 ':'往前 ')+Math.abs(n)+' 天';
    const title=data.end+' '+data.endWeekday+'  ·  '+delta;
    const card=detail('pt-calc',expanded,id,title);
    fact(card,'起始日',data.start+' '+data.startWeekday);
    fact(card,'自然日',Math.abs(data.days)+' 天');
    fact(card,'周一至周五',Math.abs(data.weekdays)+' 天');
    card.append(el('small','',data.basis));
    if(data.weekdaysOnly)card.firstElementChild.append(el('small','','只算周一至周五'));
    return card;
  }
  const compare=data.mode==='compare';
  const title=compare?'每'+data.unit+'单价 · '+data.items.length+' 项':'合计 '+yuan(data.totalFen)+
    (data.split?' · '+data.split.people+' 人分摊':Number.isFinite(data.remainingFen)?' · '+remaining(data.remainingFen):'');
  const card=detail('pt-calc',expanded,id,title);
  onReveal(card,()=>{
    data.items.forEach((v,i)=>{
      const label=v.name+' · '+yuan(v.priceFen)+(compare?' / '+v.units+' '+data.unit:' × '+v.quantity);
      const value=compare?perUnit(v.fenPerUnit)+' / '+data.unit:yuan(v.subtotalFen);
      const low=compare && data.lowestUnitPriceRows.includes(i+1);
      fact(card,label,value+(low?' · 最低':'')+(compare && v.remainingFen<0?' · 超预算':''));
    });
    if(Number.isFinite(data.budgetFen))fact(card,'预算',yuan(data.budgetFen)+(compare?'':' · '+remaining(data.remainingFen)),'pt-sep');
    if(data.split){
      const {baseFen,people,extraCentPeople:extra}=data.split;
      const share=(n,fen)=>n+' 人'+(n>1?'各':'')+' '+yuan(fen);
      fact(card,'分摊明细',share(people-extra,baseFen)+(extra?'，'+share(extra,baseFen+1):''),'pt-sep');
    }
    if(compare)card.append(el('small','','最低单价按原始报价比较，显示时才四舍五入。'));
  });
  return card;
}
export function appendCalculations(line,row,expanded){
  row.calculations?.forEach((r,i)=>line.append(receipt(r,expanded,row.id+'-calc-'+i)));
}
