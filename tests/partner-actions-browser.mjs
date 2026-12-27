// Real native binary and browser. Fixtures run on loopback with disposable
// profiles and deterministic model calls. No shop, model or clipboard access.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';

const [manifest,parent]=process.argv.slice(2);
const cfg=JSON.parse(await readFile(manifest));
const file=k=>path.resolve(path.dirname(manifest),cfg[k]);
const out=await mkdtemp(path.join(parent,'partner-actions-'));
await mkdir(path.join(out,'temp'));
const gpt='ai-gpt',gem='ai-gemini';
const part='/api/dimension/partners', message='/api/dimension/work/side-chat/message';
const calls=[],checks=[],servers=[];
let app,b,scenario;
function pass(name){checks.push(name);console.log('PASS',name);}
const prepare=(steps=[],answer='这次就按你说的来。')=>scenario={steps:[...steps],answer,bodies:[],results:[]};
const endpoint=async id=>{
  const server=http.createServer(async(req,res)=>{
    const json=data=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(data));};
    if(req.method==='GET')return json({data:[{id}]});
    let raw='';for await(const x of req)raw+=x;
    const body=JSON.parse(raw);
    const tools=body.tools?.map(t=>t.function?.name)||[];
    const work=tools.includes('task_finish'),partner=tools.includes('find_partner_messages');
    const handle=partner||work||(!tools.length && body.messages?.at(-1)?.role==='tool');
    const s=handle?scenario:null;
    calls.push({id,work,partner});
    if(s){
      s.bodies.push(body);
      const last=body.messages.at(-1);
      if(last.role==='tool')s.results.push(JSON.parse(last.content));
    }
    const step=s?.steps.shift(),payload={role:'assistant'};
    let finish_reason='stop';
    if(step){
      const [name,args]=step;
      payload.tool_calls=[{index:0,id:'call_'+calls.length,type:'function',function:{name,arguments:JSON.stringify(args)}}];
      finish_reason='tool_calls';
    }else payload.content=s?.answer||'已收到。';
    if(body.stream){
      res.writeHead(200,{'content-type':'text/event-stream'});
      return res.end('data: '+JSON.stringify({choices:[{index:0,delta:payload,finish_reason}]})+'\n\ndata: [DONE]\n\n');
    }
    json({choices:[{index:0,message:payload,finish_reason}]});
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));servers.push(server);
  await app.api('/api/providers/'+id+'/save',{name:id,entry:{kind:'openai-chat-compat',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',spec:{model:id}},secretValue:'fixture'});
  await app.api('/api/dimension/bots/'+id+'/roster',{mode:'work',present:true},'PATCH');
  await app.api('/api/dimension/bots/'+id+'/conversation-model',{modelSelection:{providerId:id,model:id}});
  await app.api('/api/dimension/work/settings',{botId:id,cliEngine:'builtin',workLead:{mode:'api'},approvalMode:'full'},'PATCH');
};
const start=label=>startNative({executable:file('backend'),ui:file('ui'),data:path.join(out,'data'),output:out,label,
  extraArgs:['--node',file('node'),'--plugin-host',file('pluginHost')]});
const cmd=(action,fields={})=>app.api(part,{botId:gpt,action,...fields});
const change=(desk,patch)=>cmd('changeDesk',{botId:desk.botId,revision:desk.revision,...patch});
const query=(desk,patch)=>app.response(part,{action:'changeDesk',botId:desk.botId,revision:desk.revision,...patch});
const budget='calculate_budget',days='calendar_days',skill='read_partner_skill',todo='propose_checklist';
const amounts={mode:'total',items:[{name:'场地',priceFen:8000},{name:'饮料',priceFen:665,quantity:3}],people:3,budgetFen:12000};
const dates={start:'2028-02-25',offset:2,weekdaysOnly:true};
const items=['确认场地和人数','问清设备能否外借','把排练时间发给大家'];
const steps=['plan-day','build-checklist','check-dates','check-budget','plan-trip','draft-reply','verify-sources','compare-files','prepare-brief'].map(id=>'dimension:'+id);
const names=body=>body.tools.map(t=>t.function.name);
const result=(s,i=0)=>{
  const r=s.results[i];assert(r && r.ok!==false && !r.error,JSON.stringify(r));return JSON.parse(r.result);
};
try{
  app=await start('actions');
  await endpoint(gpt);await endpoint(gem);
  await app.api('/api/providers/'+gpt+'/activate',{});
  await app.api('/api/dimension/bots/'+gpt+'/activate',{});
  const main=await cmd('open'),other=await cmd('open',{botId:gem});
  const request=(text,extra={})=>({botId:main.botId,partnerThread:main.id,text,...extra});
  const send=(text,extra)=>app.api(message,request(text,extra));
  const ids=(await cmd('skills')).ids;
  assert.deepEqual(ids.toSorted(),steps.toSorted());
  const listing=await app.api('/api/dimension/work/local-skills?source=dimension');
  for(const id of ids)assert(listing.skills.some(row=>row.id===id && row.description && !row.content),id);
  assert.equal(calls.length,0);
  pass('all nine packaged guides are shared with Work without reading the body into UI');
  for(const input of [
    {skillId:'dimension:work-office'},{skillId:'other'},{skillId:null},{skillId:'dimension:missing'},
    {skillId:steps[0],lookup:{kind:'info',query:'雨天'}},{skillId:steps[0],reference:{}}
  ])assert.equal((await app.response(message,request('这条不发送',input))).status,400);
  assert.equal(calls.length,0);
  pass('skill IDs and incompatible modes are rejected before inference or lookup');
  for(const id of steps){
    const selected=prepare();
    await send('本次只检查技能选择。',{skillId:id});
    const expected=await readFile(path.join(path.dirname(file('pluginHost')),'champion-plugin','skills',id.slice(10),'SKILL.md'),'utf8');
    const guide=expected.replaceAll('\r','').split('\n---\n').at(-1).trim();
    assert(selected.bodies[0].messages[0].content.includes(guide),id);
    assert(!JSON.stringify(selected.bodies[0].messages.slice(1)).includes(guide));
  }
  pass('all nine guide bodies match the active runtime and remain outside user turns');
  const plain='周五开始，往后数两个周一到周五的日子。';
  let s=prepare([[days,dates]],'周五之后的第二个工作日是周二。');
  let reply=await send(plain,{skillId:'dimension:check-dates'});
  const sent=s.bodies[0];
  assert.equal(sent.messages.at(-1).content,plain);
  assert.match(sent.messages[0].content,/# 日期与倒排/);
  assert(!JSON.stringify(sent).includes('# 比价与分摊'));
  for(const name of [budget,days,skill,todo]){
    const fn=sent.tools.find(t=>t.function.name===name)?.function;
    assert(fn && fn.parameters.additionalProperties===false);
  }
  assert.deepEqual(sent.tools.find(t=>t.function.name===skill).function.parameters.properties.skillId.enum.toSorted(),steps.toSorted());
  assert.equal(reply.messages.at(-2).text,plain);assert.equal(reply.messages.at(-2).skillId,'dimension:check-dates');
  assert.equal(reply.messages.at(-1).calculations[0].result.end,'2028-02-29');
  assert.equal(result(s).endWeekday,'周二');assert.equal(result(s).count,2);
  const oldReply=reply.messages.at(-1).id;
  s=prepare([[days,dates]]);
  reply=await send('',{regenerate:oldReply});
  assert.match(s.bodies[0].messages[0].content,/# 日期与倒排/);
  assert.equal(reply.messages.length,2*(steps.length+1));assert.notEqual(reply.messages.at(-1).id,oldReply);
  s=prepare();await send('谢谢，休息一下。');
  assert(!JSON.stringify(s.bodies[0]).includes('# 日期与倒排'));
  pass('explicit guide applies to one request and its regeneration, never rewrites the original question');
  s=prepare([[skill,{skillId:'dimension:check-budget'}],[budget,amounts]]);
  await send('我们三个人，场地 80 元，饮料每人 6.65，预算 120。');
  assert(s.results[0].ok && s.results[0].result.includes('# 比价与分摊'));
  const z=result(s,1);
  assert.equal(z.totalFen,9995);assert.equal(z.remainingFen,2005);
  assert.deepEqual(z.split,{baseFen:3331,extraCentPeople:2,people:3});
  assert.equal(z.items[1].subtotalFen,1995);
  pass('model-initiated guide lookup, exact subtotals, non-divisible split and remaining funds');
  const compare={mode:'compare',unit:'克',budgetFen:1000,items:[{name:'甲',priceFen:999,units:250},{name:'乙',priceFen:1998,units:500},{name:'丙',priceFen:1600,units:300}]};
  s=prepare([[budget,compare],[budget,{mode:'total',items:[{name:'赠品',priceFen:0}],budgetFen:0,people:3}],
    [budget,{mode:'total',items:Array.from({length:24},(_,i)=>({name:'上限'+i,priceFen:1e9,quantity:1000})),people:999,budgetFen:0}]]);
  await send('再算三份报价。');
  assert.deepEqual(result(s).lowestUnitPriceRows,[1,2]);assert.equal(result(s).items[1].remainingFen,-998);
  assert.equal(result(s,1).remainingFen,0);assert.equal(result(s,1).split.extraCentPeople,0);
  assert.equal(result(s,2).totalFen,24e12);
  const split=result(s,2).split;
  assert.equal(split.baseFen*split.people+split.extraCentPeople,24e12);
  pass('ties use unrounded unit prices, zero amount and upper-bound totals balance');
  s=prepare([[budget,{...amounts,people:0}],[budget,{...amounts,budgetFen:0.01}],[budget,{...amounts,items:[{name:'错',priceFen:-1}]}],
    [budget,{...compare,people:2}],[budget,{...compare,items:[{name:'无单位',priceFen:1}]}],
    [budget,{...amounts,items:[{name:'上限',priceFen:1e9+1}]}],[budget,amounts]]);
  reply=await send('把有错误的参数改好再算。');
  assert(s.results.length===7 && s.results.slice(0,6).every(r=>!r.ok));
  assert.equal(reply.messages.at(-1).calculations.length,1);
  assert.equal(result(s,6).totalFen,9995);
  pass('invalid quantities and unsupported combinations produce recoverable errors, never false receipts');


  s=prepare([[days,{start:'2027-02-29',offset:1}],[days,{start:'2028-01-01',offset:0,end:'2028-01-02'}],
    [days,{start:'9999-12-31',offset:1}],[days,{start:'1900-01-01',offset:-1}],
    [days,{start:'2027-01-01',offset:1.5}],[days,{start:'2028-01-01',end:'2028-01-01'}],
    [days,{start:'2028-03-01',offset:-3,weekdaysOnly:true}]]);
  await send('核对几个日期。');
  assert.equal(s.results.length,7);assert(s.results.slice(0,5).every(r=>!r.ok));
  assert.equal(result(s,5).days,0);assert.equal(result(s,6).end,'2028-02-25');
  assert.equal(result(s,6).weekdays,-3);assert.equal(result(s,6).days,-5);
  pass('Gregorian leap days, invalid dates, ambiguous arguments, year bounds and negative offsets');
  const dayMs=86400000,iso=x=>new Date(x).toISOString().slice(0,10);
  const weekday=x=>![0,6].includes(new Date(x).getUTCDay());
  for(let k=0;k<7;k++){
    const start=Date.UTC(2028,1,24+k);
    const offsets=[-15,-7,-1,0,1,7,15];
    const fixtures=offsets.map(offset=>[days,{start:iso(start),offset,weekdaysOnly:true}]);
    s=prepare(fixtures);await send('核对星期和间隔 '+k);
    for(const [i,offset] of offsets.entries()){
      let end=start;
      for(let left=Math.abs(offset);left;){end+=Math.sign(offset)*dayMs;if(weekday(end))--left;}
      const r=result(s,i);
      assert.equal(r.end,iso(end));assert.equal(r.days,(end-start)/dayMs);assert.equal(r.weekdays,offset);
      assert(r.basis.includes('节假日'));
    }
  }
  pass('49 day-of-week and offset pairs agree with an independent UTC reference');
  const before=await cmd('desk');
  s=prepare([[skill,{skillId:'dimension:other'}],[todo,{items:[]}],[todo,{items:['两\n行']}],[todo,{items:Array(13).fill('过长')}],
    [todo,{items:[...items,items[0]]}],[todo,{items:['第二轮']}]],'先订场地，再把时间告诉大家。');
  reply=await send('整理一份待办。');
  assert.deepEqual(s.results.map(r=>r.ok),[false,false,false,false,true,false]);
  const proposal=reply.messages.at(-1);
  assert.deepEqual(proposal.checklist,{items,state:'draft'});
  assert.deepEqual(await cmd('desk'),before);
  const entry={index:0,original:items[0],text:'保留在本机的核对事项'};
  const patch={operation:'addChecklist',board:'goals',thread:main.id,message:proposal.id,items:[entry]};
  for(const change of [
    {items:[]},{items:[entry,entry]},{items:[entry,{index:1,original:items[1],text:entry.text}]},
    {items:[entry,{index:2,original:'原文已变',text:'另一项'}]},{items:[entry,{index:1,original:items[1],text:'a\nb'}]},
    {items:[{...entry,index:0.2}]},{thread:other.id},{message:reply.messages.at(-2).id}
  ])assert([400,404,409].includes((await query(before,{...patch,...change})).status));
  assert.deepEqual(await cmd('desk'),before);
  assert([400,404,409].includes((await query(await cmd('desk',{botId:gem}),patch)).status));
  pass('checklists stay proposals, malformed or cross-person saves roll back completely');
  const race=await Promise.all([query(before,patch),query(before,patch)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const local=await cmd('desk');assert.equal(local.boards[0].items.length,1);
  assert.equal((await query(local,patch)).status,409);
  s=prepare();await send('刚才你提议了什么？');
  assert(!JSON.stringify(s.bodies).includes(entry.text));
  assert(JSON.stringify(s.bodies).includes('保存和修改情况未知'));
  assert.equal((await cmd('desk',{botId:gem})).boards[0].items.length,0);
  pass('concurrent saves commit once, personal edits stay out of model history');
  s=prepare([[todo,{items}]]);
  const obsolete=(await send('再试一次。')).messages.at(-1).id;
  prepare();await send('',{regenerate:obsolete});
  assert.equal((await query(local,{...patch,message:obsolete})).status,409);
  pass('regeneration invalidates the previous source receipt');
  const data=await change(local,{operation:'create',title:'周末排练'});
  const board=data.boards.at(-1).id;
  const project=path.join(out,'project');
  await mkdir(project);
  await app.api('/api/dimension/work/settings',{botId:gpt,projectCwd:project,workspaceMode:'windows_native',workLead:{mode:'api'},cliEngine:'builtin',approvalMode:'full'},'PATCH');
  s=prepare([['read_harness_skill',{skillId:'dimension:check-budget'}],[budget,amounts],[days,dates],
    ['task_finish',{summary:'核算完毕。',evidenceCallIds:[]}]],'核算完毕。');
  const {run}=await app.api('/api/dimension/work/runs',{botId:gpt,text:'使用技能 \x60dimension:check-budget\x60。\n请只回文字。核对场地和饮料的预算以及排期，给我简短的核算结果。',deliveryMode:'queue'});
  await until(async()=>{const runInfo=await app.api('/api/dimension/work/runs/'+run.id);return runInfo.terminal&&!runInfo.executing;},'Work receipt',35000);
  const offered=names(s.bodies[0]);
  assert([budget,days,'read_harness_skill'].every(n=>offered.includes(n)),JSON.stringify(offered));
  assert(!offered.includes(todo)&&!offered.includes(skill));
  assert(JSON.stringify(s.results).includes('# 比价与分摊'),JSON.stringify(s.results).slice(0,300));
  assert.equal(result(s,1).totalFen,9995);assert.equal(result(s,2).end,'2028-02-29');
  pass('native Work discovers the same guide, runs both pure tools, has no partner-space action');
  const taskArgs=request('看一下进度。',{reference:{botId:gpt,runId:run.id,mode:'view'}});
  const beginning=calls.length;
  prepare();await app.api(message,taskArgs);
  assert.equal(calls.length,beginning+1);
  assert(!calls.at(-1).partner);
  pass('cross-task consultation remains restricted');

  const uiDoc=await cmd('new');
  b=await startBrowser({output:out,processes:[]},app.origin);
  const ev=b.evaluate,click=b.click;
  const shown=(expr,desc)=>until(()=>ev(expr),desc||expr,12000);
  const key=async(k,modifiers=0)=>{
    const vk=({Escape:27,Enter:13,ArrowDown:40,ArrowUp:38})[k]||k.toUpperCase().charCodeAt(0);
    for(const type of ['rawKeyDown','keyUp'])await b.cdp.call('Input.dispatchKeyEvent',{type,key:k,code:k.length===1?'Key'+k.toUpperCase():k,
      modifiers,nativeVirtualKeyCode:vk,windowsVirtualKeyCode:vk});
  };
  const shot=async name=>{
    await ev('new Promise(ok=>setTimeout(ok,330))');
    await b.screenshot(name);
  };
  const size=(width,height)=>b.cdp.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const nav=id=>click('#partnerNavigation [data-tab="'+id+'"]');
  const pick=id=>click('#partnerPage [data-skill="dimension:'+id+'"]');
  const role=async id=>{
    await click('#partnerRole');await click('[data-partner="'+id+'"]');
    await shown('partnerRole.value==='+JSON.stringify(id));
  };
  const last='.pt-row:last-child ';
  const lastHas=cls=>shown('!!document.querySelector('+JSON.stringify(last+cls)+') && !document.querySelector(".pt-busy")');
  const more=async()=>{
    await click('#partnerPlus');await click('#partnerSkills');
    await shown('partnerPage.querySelectorAll("[data-skill]").length===9');
  };
  const original='场地 80 元，饮料每人 6.65 元，三个人怎么平分？120 元够吗？';
  await size(1200,794);
  await shown("typeof window.__dimensionOpenSideChat==='function'");
  if(!await ev("app.classList.contains('is-work-shell')"))await ev("document.querySelector('[data-brand-target=work]').click()");
  await click('#sidebarNewChatBtn');
  await b.replace('#composerInput','这份工作草稿先留着。');
  await click('#sidebarPartnerBtn');await shown('!partnerView.hidden');
  if(await ev('partnerRole.value!=="ai-gpt"'))await role(gpt);
  await shown('!!document.querySelector(".pt-suggestions")');
  const noModel=calls.length;
  await shot('welcome');
  await nav('ideas');await shown('partnerPage.querySelectorAll("[data-skill]").length===9');
  await shot('skills');
  const theme=await ev('document.documentElement.dataset.theme');
  await ev('document.documentElement.dataset.theme="codex"');
  await shot('skills-dark');
  await ev(theme?'document.documentElement.dataset.theme='+JSON.stringify(theme):'delete document.documentElement.dataset.theme');
  await b.replace('.pt-skill-search','不是技能的关键词');
  await shown('!partnerPage.querySelector("[data-skill]") && partnerPage.innerText.includes("没找到")');
  await key('Escape');await shown('partnerPage.querySelectorAll("[data-skill]").length===9');
  await b.replace('.pt-skill-search','预算');
  await shot('filter');await key('Enter');
  await shown('partnerPage.hidden && !!partnerFiles.querySelector(".pt-skill-chip")');
  assert(await ev('partnerInput.value.includes("报价")'));
  await nav('ideas');await pick('plan-day');
  assert(await ev('partnerInput.value.includes("轻重缓急")&&!partnerInput.value.includes("报价")'));
  await click('.pt-skill-chip');assert(await ev('partnerInput.value.includes("轻重缓急")'));
  const untouched=await ev('partnerInput.value');
  await b.replace('#partnerInput','我自己写的内容 '+untouched);
  await more();await pick('plan-day');
  await nav('ideas');await pick('check-budget');
  assert((await ev('partnerInput.value')).startsWith('我自己写的内容 '+untouched));
  await click('.pt-skill-chip');
  pass('switching skills preserves text that merely resembles a suggested example');
  await b.replace('#partnerInput',original);
  await more();assert(!await ev('document.querySelector(".pt-example-toggle input").checked'));
  await pick('check-budget');
  assert.equal(await ev('partnerInput.value'),original);
  await shot('attached');
  await role(gem);
  assert(!await ev('!!partnerFiles.querySelector(".pt-skill-chip")||!!partnerInput.value'));
  await b.replace('#partnerInput','明天下午有空吗？');await more();await pick('draft-reply');
  await role(gpt);
  assert.equal(await ev('partnerInput.value'),original);
  await shown('partnerFiles.innerText.includes("比价")');
  assert.equal(calls.length,noModel);
  pass('skill picker search and keyboard, template replacement, opt-out and character-specific drafts make no model requests');
  s=prepare([[budget,amounts]],'够，还剩 20.05 元。三个人里两人各付 33.32 元，另一人付 33.31 元，正好 99.95 元。');
  await click('#partnerSend');await lastHas('.pt-calc');
  assert.equal(s.bodies[0].messages.at(-1).content,original);
  assert.match(s.bodies[0].messages[0].content,/# 比价与分摊/);
  assert(!await ev('partnerFiles.innerText.includes("比价")||!!partnerInput.value'));
  assert(!await ev('partnerLog.innerText.includes("calculate_budget")'));
  assert.equal(await ev('partnerLog.querySelectorAll(".pt-fact,.pt-trace").length'),0);
  assert(await ev('partnerLog.innerText.includes("核对金额")'));
  await click(last+'.pt-calc summary');
  await shown('partnerLog.innerText.includes("2 人各 ¥33.32")');
  await shot('total');
  await click(last+'.pt-evidence>summary');await click(last+'.pt-trace:last-of-type summary');
  assert(await ev('partnerLog.innerText.includes("calculate_budget")'));
  await click(last+'.pt-reuse');await shown('partnerFiles.innerText.includes("比价")');
  assert.equal(await ev('partnerInput.value'),'');
  await click('.pt-skill-chip');
  await click(last+'.pt-evidence>summary');
  pass('reuse puts the previous skill on an empty draft, without recycling the user text');
  pass('native receipt is readable, raw evidence collapsed and available on demand');
  await b.replace('#partnerInput','周五是 2028 年 2 月 25 日，跳过周末，往后两天是哪天？');
  s=prepare([[days,dates]],'是 2 月 29 日，周二。周一是第一天，周二是第二天。这里只跳过了周末。');
  await click('#partnerSend');await shown('partnerLog.innerText.includes("2028-02-29")');
  assert(!s.bodies[0].messages[0].content.includes('# 比价与分摊'));
  await click(last+'.pt-calc summary');
  assert(await ev('partnerLog.innerText.includes("未扣节假日")'));
  await shot('calendar');
  s=prepare([[budget,compare]],'甲和乙折算到每克一样贵，但预算是 10 元，整包买下来只有甲符合。');
  await b.replace('#partnerInput','预算 10 元。甲 250 克 9.99，乙 500 克 19.98，丙 300 克 16，哪个合适？');
  await click('#partnerSend');await shown('partnerLog.innerText.includes("整包买下来")');
  await click(last+'.pt-calc summary');
  await shown('partnerLog.innerText.includes("超预算")');
  assert.equal(await ev('document.querySelector(".pt-row:last-child .pt-calc").innerText.split("最低").length'),4);
  await shown('document.querySelector(".pt-row:last-child .pt-calc").getBoundingClientRect().bottom<=partnerLog.getBoundingClientRect().bottom+1');
  await shown('document.querySelector(".pt-row:last-child .pt-row-tools").getBoundingClientRect().bottom<=partnerLog.getBoundingClientRect().bottom+1');
  pass('collapsed histories defer large receipts and expansion reveals actions without extra scrolling');
  await shot('compare');
  pass('per-unit comparison, price cap, leap-day basis and scope shown');
  const instruction='周末要排练，得定人数和场地，问一下能不能借设备，还要通知大家时间。帮我列个清单。';
  s=prepare([[todo,{items}]],'先定场地和人数，再问设备。时间敲定后就能通知大家了。');
  await b.replace('#partnerInput',instruction);await more();await pick('build-checklist');
  await click('#partnerSend');await lastHas('.pt-review-todos');
  const afterReply=await cmd('open');
  assert.equal(afterReply.id,uiDoc.id);
  assert.deepEqual(await cmd('desk'),data);
  await shot('proposed');
  await click(last+'.pt-review-todos');
  await shown('!!document.querySelector("dialog[open].pt-review")');
  await ev('(()=>{const d=document.querySelector(".pt-destination select");d.value='+JSON.stringify(board)+';d.dispatchEvent(new Event("change"));})()');
  await click('.pt-review-line:last-child input');
  await b.replace('.pt-review-line:first-child textarea','周五前问清场地容纳人数');
  await shot('review');
  const nBefore=calls.length;
  const dirty=await change(data,{operation:'add',board,kind:'note',text:'周六下午可用'});
  await click('.pt-review .pt-primary');
  await shown('document.querySelector("dialog[open] [role=status]:not(.pt-review-count)")?.innerText.includes("空间已有更新")');
  assert.deepEqual(await cmd('desk'),dirty);
  assert.equal(await ev('document.querySelector(".pt-review textarea").value'),'周五前问清场地容纳人数');
  assert(!await ev('document.querySelector(".pt-review-line:last-child input").checked'));
  await click('.pt-review .pt-primary');await shown('!document.querySelector("dialog[open]")');
  await shown('partnerLog.innerText.includes("已保存 2 / 3")');
  const saved=await cmd('desk');
  assert.deepEqual(saved.boards.at(-1).items.map(x=>x.text),['周六下午可用','周五前问清场地容纳人数',items[1]]);
  assert.deepEqual(saved.boards[0],data.boards[0]);
  await click(last+'.pt-review-todos');
  await ev('(()=>{const d=document.querySelector(".pt-destination select");d.value='+JSON.stringify(board)+';d.dispatchEvent(new Event("change"));})()');
  assert.equal(await ev('document.querySelectorAll(".pt-review-line input:disabled").length'),2);
  await click('.pt-review .pt-dialog-actions button:nth-child(2)');
  await shown('partnerPage.innerText.includes("周五前问清场地容纳人数")');
  await shot('saved');await nav('chat');
  assert.equal(nBefore,calls.length);
  pass('select, edit, switch space, conflict and retry without losing changes or duplicating saved items');
  await b.replace('#partnerInput','查一下这条通知的原始出处。');
  await more();await pick('verify-sources');
  await ev('window.oldFetch=window.fetch;window.fetch=(u,o)=>{if(String(u).endsWith("/side-chat/message")){window.fetch=window.oldFetch;return new Promise((_,reject)=>window.decline=()=>reject(new Error("network unavailable")));}return window.oldFetch(u,o);};true');
  await click('#partnerSend');await shown('!!window.decline');
  await b.replace('#partnerInput','这条新问题要留在输入框里。');
  await ev('window.decline();true');
  await shown('partnerNotice.innerText.includes("找回未发草稿")');
  assert(!await ev('!!partnerFiles.querySelector(".pt-skill-chip")'));
  assert.equal(await ev('partnerInput.value'),'这条新问题要留在输入框里。');
  await click('#partnerNotice button');
  assert.equal(await ev('partnerInput.value'),'查一下这条通知的原始出处。');
  assert(await ev('partnerFiles.innerText.includes("核对资料")'));
  await click('#partnerNotice button');assert.equal(await ev('partnerInput.value'),'这条新问题要留在输入框里。');
  await role(gem);assert(await ev('partnerFiles.innerText.includes("帮我回一句")'));
  assert.equal(await ev('partnerInput.value'),'明天下午有空吗？');
  pass('a delayed network error cannot attach the previous skill to a newly typed question');
  await click('.pt-skill-chip');await b.replace('#partnerInput','把我们说好的“检查新旧两版通知，注明日期变更”整理成一份工作草稿。');
  await more();await pick('prepare-brief');
  s=prepare([['propose_work_intervention',{summary:'准备一份版本核对草稿',directive:'核对两版通知的生效日期，标明文件名、原文位置和实际变化。'}]],'我把核对范围和要标注的内容写好了，发之前可以再改。');
  await click('#partnerSend');await lastHas('.pt-brief');
  await click('.pt-brief summary');
  assert(await ev('partnerLog.innerText.includes("标明文件名")'));
  await ev('new Promise(ok=>setTimeout(ok,2300))');await shot('handoff');
  pass('handoff draft can be reviewed without starting Work');
  await click('#partnerMini');await shown('app.classList.contains("pt-quick")');
  await more();await shot('quick');
  for(const [width,height] of [[1200,785],[760,530],[469,309],[390,590],[328,216]]){
    await size(width,height);await ev('new Promise(ok=>setTimeout(ok,175))');
    assert(await ev('partnerPage.scrollWidth<=partnerPage.clientWidth+1 && partnerPage.clientHeight>25 && [...partnerPage.querySelectorAll("[data-skill]")].every(n=>n.scrollWidth<=n.clientWidth+1)'),width+'px skill layout');
    await pick('check-dates');
    assert(await ev('!!partnerFiles.querySelector(".pt-skill-chip") && [partnerInput,partnerPlus,partnerSend].every(n=>{const r=n.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})'),width+'px composer');
    await click('.pt-skill-chip');
    await more();
  }
  await size(1200,794);await key('Escape');await key('Escape');
  await shown('partnerView.hidden');
  assert.equal(await ev('composerInput.value'),'这份工作草稿先留着。');
  pass('quick view and composer fit five viewport sizes without disturbing the Work draft');
  await click('#workPlusBtn');await click('[data-wplus=skills]');
  await shown('!!document.querySelector(".wsk-entry[data-skill=\\"dimension:check-budget\\"]")');
  await b.replace('.wsk-search','分摊');
  assert.equal(await ev('document.querySelectorAll(".wsk-entry").length'),1);
  await shot('work-skills');
  await click('.wsk-entry');
  assert.equal(await ev('composerInput.value'),'使用技能 \x60dimension:check-budget\x60。\n这份工作草稿先留着。');
  await click('#workPlusBtn');await click('[data-wplus=skills]');
  await shown('!!document.querySelector(".wsk-heading")');
  assert.equal(await ev('document.querySelector(".wsk-entry").dataset.skill'),'dimension:check-budget');
  assert.equal(await ev('document.querySelectorAll(".wsk-entry[data-skill=\\"dimension:check-budget\\"]").length'),1);
  await shot('work-recent');
  assert.deepEqual(b.exceptions,[]);assert.equal(b.blockedExternal.length,0);
  pass('Work searches localized uses and lists recent built-in IDs exactly once');
  await b.stop();b=null;await app.stop();app=null;
  app=await start('restart');
  assert.deepEqual(await cmd('desk'),saved);
  const restored=await cmd('open');
  assert.deepEqual(restored.messages,afterReply.messages);
  assert(!JSON.stringify((await cmd('open',{botId:gem}))).includes('周五前问清场地容纳人数'));
  pass('receipts and personal space survive a real server restart, separate from the other role');

}catch(err){
  console.error(err.stack);
  if(b){
    console.error('exceptions',b.exceptions.slice(-4));
    console.error('visible',await b.evaluate("document.body.innerText.slice(-740)").catch(()=>'-'));
    await b.screenshot('failure').catch(()=>{});
  }
  process.exitCode=1;
}finally{
  await b?.stop();await app?.stop();
  for(const server of servers){server.closeAllConnections();server.close();}
  await writeFile(path.join(out,'checks.json'),JSON.stringify(checks));
}
