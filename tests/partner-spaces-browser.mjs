// Real native server + Chromium. All model responses and data are local fixtures.
// This intentionally never opens a real password entry or the system clipboard.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {mkdtemp,mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';

const [manifest,parent]=process.argv.slice(2);
const cfg=JSON.parse(await readFile(manifest));
const file=k=>path.resolve(path.dirname(manifest),cfg[k]);
const out=await mkdtemp(path.join(parent,'partner-spaces-'));
await mkdir(path.join(out,'temp'));
const gpt='ai-gpt',gem='ai-gemini';
const calls=[],checks=[],servers=[];
let app,b;
function pass(name){checks.push(name);console.log('PASS',name);}
const part='/api/dimension/partners',runs='/api/dimension/work/runs',catalog='/api/dimension/work/catalog';
const endpoint=async id=>{
  const server=http.createServer(async(req,res)=>{
    if(req.method==='GET'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({data:[{id}]}));}
    let raw='';for await(const x of req)raw+=x;
    calls.push({id,raw});
    const body=JSON.parse(raw),last=JSON.stringify(body.messages.at(-1).content);
    const content=id===gem?'这周六下午我会留给排练，结束后可以去听音乐会。':
      last.includes('雨天')?'下雨就先去市图书馆。中午在楼下吃饭，回程也不用绕路。':
      '先沿湖慢慢走一圈，再去老街吃早饭。十点半往回走，正好赶得上午饭。';
    const message={role:'assistant',content};
    if(body.stream){
      res.writeHead(200,{'content-type':'text/event-stream'});
      return res.end('data: '+JSON.stringify({choices:[{index:0,delta:message,finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
    }
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{index:0,message,finish_reason:'stop'}]}));
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));servers.push(server);
  await app.api('/api/providers/'+id+'/save',{name:id,entry:{kind:'openai-chat-compat',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',spec:{model:id}},secretValue:'fixture'});
  await app.api('/api/dimension/bots/'+id+'/roster',{mode:'work',present:true},'PATCH');
  await app.api('/api/dimension/bots/'+id+'/conversation-model',{modelSelection:{providerId:id,model:id}});
  await app.api('/api/dimension/work/settings',{botId:id,cliEngine:'builtin',approvalMode:'full'},'PATCH');
};
const start=label=>startNative({executable:file('backend'),ui:file('ui'),data:path.join(out,'data'),output:out,label,
  extraArgs:['--node',file('node'),'--plugin-host',file('pluginHost')]});
const cmd=(action,fields={})=>app.api(part,{botId:gpt,action,...fields});
const change=(desk,patch)=>cmd('changeDesk',{botId:desk.botId,revision:desk.revision,...patch});
const query=(desk,patch)=>app.response(part,{action:'changeDesk',botId:desk.botId,revision:desk.revision,...patch});
const chat=(doc,text)=>app.api('/api/dimension/work/side-chat/message',{botId:doc.botId,partnerThread:doc.id,text});
async function seedJob(botId,title){
  const {run}=await app.api(runs,{botId,text:'只回文本。'+title,deliveryMode:'queue'});
  await until(async()=>(await app.api(runs+'/'+run.id)).terminal,'job');
  await app.api(catalog,{action:'rename',runId:run.id,title});
  return run.id;
}
async function seedReminder(botId,message){
  const url='/api/native/proactive-reminders';
  const {rule}=await app.api(url,{kind:'interval',budget:1,intervalMinutes:120,
    scope:{source:'scheduler',botId},delivery:'notification',endAt:Date.now()+36e6,name:'伙伴提醒',message},'POST',201);
  await app.api(url+'/'+rule.id+'/resume',{revision:rule.revision});
}
try{
  app=await start('spaces');
  await endpoint(gpt);await endpoint(gem);
  await app.api('/api/providers/'+gpt+'/activate',{});
  await app.api('/api/dimension/bots/'+gpt+'/activate',{});
  const main=await cmd('open'),other=await cmd('open',{botId:gem});
  const first=await chat(main,'周六上午出去走走，十二点前要到家。去哪儿比较好？');
  await chat(main,'雨天有什么备选方案吗？');
  const elsewhere=await chat(other,'周末下午有空吗？');
  const original=await cmd('desk');
  assert.deepEqual(original.tabs,['feed','ideas','goals','library']);
  assert.deepEqual(original.saved,[]);assert.equal(original.boards.length,1);
  assert.equal(original.revision,'');
  const msg=first.messages.at(-1).id;
  const ops=[
    {operation:'tabs',tabs:['feed','feed']},{operation:'tabs',tabs:['chat']},
    {operation:'tabs',tabs:['feed','library','ideas','reminders','vault']},
    {operation:'tabs',tabs:['other-role-space']},{operation:'tabs',tabs:'feed'},
    {operation:'create',title:'  '},{operation:'create',title:'动态'},{operation:'create',title:'测'.repeat(33)},
    {operation:'create',title:'a\nb'},{operation:'rename',board:'goals',title:'日程'},
    {operation:'delete',board:'goals',confirm:'目标'},{operation:'add',board:'goals',text:'x',kind:'alarm'},
    {operation:'add',board:'goals',text:' '},{operation:'add',board:'goals',text:'文'.repeat(1201)},
    {operation:'bookmark',thread:other.id,message:elsewhere.messages.at(-1).id,on:true},
    {operation:'bookmark',thread:main.id,message:elsewhere.messages.at(-1).id,on:true},
    {operation:'bookmark',thread:'task',message:msg,on:true},
    {operation:'bookmark',thread:main.id,message:msg,on:'true'},
    {operation:'bookmark',thread:main.id,message:msg,on:true,runId:'wrong'}
  ];
  for(const patch of ops)assert([400,404,409].includes((await query(original,patch)).status),JSON.stringify(patch));
  assert.deepEqual(await cmd('desk'),original);
  assert.equal((await app.response(part,{botId:gpt,action:'savedMessages',runId:'wrong'})).status,400);
  pass('invalid actions, reserved names, boundaries and cross-role bookmarks cannot change the desk');
  const race=await Promise.all(['去书店','买咖啡'].map(text=>query(original,{operation:'add',board:'goals',kind:'todo',text})));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  let data=await cmd('desk');
  assert.equal(data.boards[0].items.length,1);
  data=await change(data,{operation:'remove',board:'goals',item:data.boards[0].items[0].id});
  assert.equal((await query(original,{operation:'create',title:'过期页面'})).status,409);
  assert.deepEqual(await cmd('desk'),data);
  pass('one winner for concurrent writes, no silent replay of stale content');
  const gemDesk=await change(await cmd('desk',{botId:gem}),{operation:'create',title:'乐队排练'});
  assert.equal((await query(data,{operation:'add',board:gemDesk.boards[1].id,text:'不应跨伙伴保存'})).status,404);
  const archived=await cmd('new');
  const archivedReply=await chat(archived,'上次说的雨天路线呢？');
  data=await change(data,{operation:'bookmark',thread:archived.id,message:archivedReply.messages.at(-1).id,on:true});
  await cmd('update',{id:archived.id,archived:true});
  await cmd('select',{id:main.id});
  const stored=(await cmd('savedMessages')).items[0];
  assert(stored.archived && stored.text.includes('市图书馆') && !('reasoning' in stored) && !('files' in stored));
  assert.equal((await query(data,{operation:'bookmark',thread:archived.id,message:archivedReply.messages[0].id,on:true})).status,404);
  data=await change(data,{operation:'bookmark',thread:archived.id,message:stored.message,on:false});
  assert((await cmd('list')).items.every(t=>t.id===main.id));
  pass('archive labels, scoped references, and legacy conversation list');
  const job=await seedJob(gpt,'周六上午的沿湖散步路线');
  await seedJob(gem,'排练场地安排');
  await seedReminder(gpt,'出门前带好图书证');await seedReminder(gem,'记得带琴谱');
  const before=calls.length;
  b=await startBrowser({output:out,processes:[]},app.origin);
  const ev=b.evaluate,click=b.click;
  const shown=(expr,desc)=>until(()=>ev(expr),desc||expr,8500);
  const key=async(k,modifiers=0)=>{
    const vk=k==='Escape'?27:k.toUpperCase().charCodeAt(0);
    for(const type of ['rawKeyDown','keyUp'])await b.cdp.call('Input.dispatchKeyEvent',{type,key:k,code:k==='Escape'?k:'Key'+k.toUpperCase(),
      modifiers,nativeVirtualKeyCode:vk,windowsVirtualKeyCode:vk});
  };
  const shot=async name=>{
    await ev('new Promise(ok=>setTimeout(ok,325))');
    await b.screenshot(name);
  };
  const size=(width,height)=>b.cdp.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const tab=id=>click('#partnerNavigation [data-tab="'+id+'"]');
  const small=id=>click('#partnerStrip [data-tab="'+id+'"]');
  const submit=async(value,selector='dialog[open] .pt-field')=>{
    if(value!==undefined)await b.replace(selector,value);
    await click('dialog[open] .pt-primary');
    await shown('!document.querySelector("dialog[open]")');
  };
  await size(1200,794);
  await shown("typeof window.__dimensionOpenSideChat==='function'");
  if(!await ev("app.classList.contains('is-work-shell')"))await ev("document.querySelector('[data-brand-target=work]').click()");
  await click('#workRosterHost [data-run-id="'+job+'"] .wrt-thread-btn');
  await shown('document.querySelector("#transcript .work-run")?.dataset.runId==='+JSON.stringify(job));
  await b.replace('#composerInput','这份工作草稿稍后再发。');
  await key('k',2);await shown('globalSearchDialog.open');await key('Escape');await shown('!globalSearchDialog.open');
  await key('K',10);await shown('!partnerView.hidden && app.classList.contains("pt-quick")');
  assert(await ev('!globalSearchDialog.open && document.activeElement===partnerInput'));
  if(await ev('partnerRole.value!=="ai-gpt"')){
    await click('#partnerRole');await click('[data-partner="ai-gpt"]');
  }
  await shown('partnerLog.innerText.includes("图书馆")');
  await b.replace('#partnerInput','沿湖路上有早餐店吗？');
  await shot('quick');
  assert(await ev('document.querySelector(".main-shell").inert && getComputedStyle(document.querySelector(".main-shell")).visibility==="visible"'));
  await click('#partnerMini');await shown('!app.classList.contains("pt-quick")');
  assert(await ev('partnerInput.value==="沿湖路上有早餐店吗？" && document.querySelectorAll("#partnerInput").length===1'));
  await click('#partnerMini');await key('K',10);await shown('partnerView.hidden');
  assert(await ev('composerInput.value==="这份工作草稿稍后再发。" && !document.querySelector(".main-shell").inert'));
  await click('#sidebarPartnerBtn');await shown('partnerInput.value==="沿湖路上有早餐店吗？"');
  await b.replace('#partnerInput','');
  await shown('!document.querySelector(".pt-rail-list button[aria-current]").innerText.includes("草稿") && partnerSend.hidden && !partnerMic.hidden');
  pass('Ctrl+K and Ctrl+Shift+K, mounted composer, Work draft and draft badge');
  await shot('chat');
  const oldTheme=await ev('document.documentElement.dataset.theme');
  await ev('document.documentElement.dataset.theme="codex"');
  await shot('night');
  assert(await ev('getComputedStyle(partnerView).backgroundColor!==getComputedStyle(partnerView).color'));
  await ev(oldTheme?'document.documentElement.dataset.theme='+JSON.stringify(oldTheme):'delete document.documentElement.dataset.theme');
  const target='.pt-row[data-message="'+msg+'"] .pt-bookmark';
  await click(target);await shown('document.querySelector('+JSON.stringify(target)+').getAttribute("aria-pressed")==="true"');
  await tab('library');await shown('partnerPage.innerText.includes("老街")');
  await b.replace('#partnerPage input','没有这一句');await shown('partnerPage.innerText.includes("没有匹配")');
  await b.replace('#partnerPage input','老街');
  await shot('library');
  await click('.pt-saved-row button:first-child');
  await shown('partnerPage.hidden && document.querySelector(".pt-found")?.dataset.message==='+JSON.stringify(msg));
  assert.equal((await cmd('savedMessages')).items.length,1);
  assert.equal((await cmd('savedMessages',{botId:gem})).items.length,0);
  pass('bookmark, search, exact original message and personal collection');
  const snapshot=await cmd('desk');
  await cmd('update',{id:archived.id,archived:false});
  await change(snapshot,{operation:'bookmark',thread:archived.id,message:archivedReply.messages.at(-1).id,on:true});
  await cmd('update',{id:archived.id,archived:true});
  await tab('library');await b.replace('#partnerPage input','');
  await shown('partnerPage.innerText.includes("已归档")');
  await click('.pt-saved-row:first-child button');
  await shown('!partnerLibrary.hidden && partnerArchive.innerText==="全部对话"');
  await key('Escape');await shown('partnerLibrary.hidden');
  await tab('library');
  await click('.pt-saved-row:first-child button:last-child');
  await shown('document.querySelectorAll(".pt-saved-row").length===1');
  assert.equal((await cmd('open')).id,main.id);
  await tab('chat');
  pass('an archived favorite opens the archive without implicitly restoring that chat');
  await b.replace('#partnerInput','先把眼前的事理一理。');
  await tab('ideas');await shot('ideas');
  await click('#partnerPage .pt-line');
  await shown('partnerInput.value.startsWith("先把眼前的事理一理。") && partnerInput.value.includes("轻重缓急") && partnerPage.hidden');
  assert.equal(calls.length,before);
  pass('ideas append to existing drafts and do not submit');
  await tab('goals');
  await click('.pt-board-actions button:first-child');await submit('确认周六的返程时间');
  await click('.pt-board-actions button:first-child');await submit('给相机充好电');
  await click('.pt-board-actions button:last-child');await submit('老街上的早点铺九点半收摊，先吃早饭再看书。');
  await click('.pt-board-row input');
  await shown('document.querySelector(".pt-progress")?.value===1 && !!document.querySelector(".pt-board-row .is-done")');
  await shot('goals');
  await click('.pt-board-row:last-child .pt-page-actions button:nth-child(2)');
  await submit('先去老街吃早饭，再到湖边散步。');
  await tab('feed');
  await shown('partnerPage.innerText.includes("图书证") && partnerPage.innerText.includes("充好电") && !!document.querySelector("[data-job]")');
  assert(!await ev('partnerPage.innerText.includes("琴谱") || partnerPage.innerText.includes("排练场地")'));
  await shot('feed');
  await click('#partnerPage .pt-line:first-child');
  await shown('!!partnerPage.querySelector("button[data-rule]")');
  assert(!await ev('partnerPage.innerText.includes("琴谱")'));
  await click('#partnerPage [data-rule]');await key('Escape');await shown('!document.querySelector("dialog[open]")');
  const rules=async()=>(await app.api('/api/native/proactive-reminders')).rules;
  assert((await rules()).every(r=>r.enabled));
  await click('#partnerPage [data-rule]');await submit();
  await shown('partnerPage.innerText.includes("暂停中")');
  assert.equal((await rules()).filter(r=>!r.enabled)[0].scope.botId,gpt);
  await click('#partnerPage [data-rule]');await submit();
  await shown('partnerPage.innerText.includes("即将提醒")');
  assert((await rules()).every(r=>r.enabled));
  await shot('reminders');
  await tab('feed');await shown('!!partnerPage.querySelector("[data-job]")');
  pass('personal reminder management filters roles, cancels safely and confirms pause or resume');
  await click('#partnerPage [data-job="'+job+'"]');
  await shown('partnerPage.hidden && !!document.querySelector(".pt-reference") && partnerInput.value.includes("轻重缓急")');
  await click('.pt-reference');
  assert.equal(calls.length,before);
  pass('real personal reminders, work, checklist and basket feed with draft-only references');
  await click('#partnerNavigation .pt-all-spaces');
  await click('.pt-space-top button');
  await b.replace('.pt-dialog[open]:not(.pt-organize) .pt-field','周末旅行');
  await click('.pt-dialog[open]:not(.pt-organize) .pt-primary');
  await shown('document.querySelector("#partnerPage h2")?.innerText==="周末旅行" && !document.querySelector("dialog[open]")');
  const space=(await cmd('desk')).boards.at(-1).id;
  await click('.pt-board-actions button:first-child');await submit('看看湖边有没有共享单车');
  await click('.pt-board-actions button:last-child');await submit('把午饭后的时间空出来，想在家看一部电影。');
  await click('.pt-page-head button:first-child');await submit('周末计划');
  await shown('document.querySelector("#partnerPage h2").innerText==="周末计划"');
  await click('#partnerNavigation .pt-all-spaces');
  await click('[aria-label="固定周末计划"]');
  await shown('document.querySelector(".pt-organize [role=status]").innerText.includes("先取消")');
  await click('[aria-label="取消固定灵感"]');await shown('!!document.querySelector("[aria-label=固定灵感]")');
  await click('[aria-label="固定周末计划"]');await shown('!!document.querySelector("[aria-label=上移周末计划]")');
  await click('[aria-label="上移周末计划"]');
  await shown('document.querySelectorAll("#partnerNavigation [data-tab]")[3].innerText==="周末计划"');
  await shot('spaces');
  await click('.pt-organize .pt-dialog-actions button');await shot('custom');
  const pinned=await cmd('desk');
  assert.deepEqual(pinned.tabs,['feed','goals',space,'library']);
  assert.equal((await query(pinned,{operation:'delete',confirm:'过期名称',board:space})).status,409);
  assert.equal((await query(pinned,{operation:'check',board:space,item:pinned.boards.at(-1).items[1].id,done:true})).status,400);
  assert((await cmd('desk')).boards.at(-1).items.every(item=>!item.done));
  pass('create, edit, rename, pin, unpin, reorder and reject invalid delete and note check');
  await click('.pt-board-row:last-child button:nth-child(2)');
  await b.replace('dialog[open] .pt-field','这段文字不能在冲突后丢失');
  const synced=await change(pinned,{operation:'add',board:space,kind:'note',text:'记得带上借来的书。'});
  await click('dialog[open] .pt-primary');
  await shown('document.querySelector("dialog[open] [role=status]")?.innerText.includes("已有更新")');
  assert.equal(await ev('document.querySelector("dialog[open] .pt-field").value'),'这段文字不能在冲突后丢失');
  await click('dialog[open] .pt-dialog-actions button:first-child');
  await shown('partnerPage.innerText.includes("借来的书") && !document.querySelector("dialog[open]")');
  assert.deepEqual(await cmd('desk'),synced);
  await click('.pt-board-row:last-child button:last-child');await key('Escape');
  assert((await cmd('desk')).boards.at(-1).items.length===3);
  await click('.pt-board-row:last-child button:last-child');await submit();
  await shown('!partnerPage.innerText.includes("借来的书")');
  await click('.pt-board-actions button:last-child');
  const longNote='长'.repeat(1150)+'示例 <i>普通文本</i>';
  await submit(longNote);
  await shown('partnerPage.innerText.includes("普通文本")');
  assert(await ev('partnerPage.scrollWidth<=partnerPage.clientWidth+1 && !partnerPage.querySelector("i")'));
  await click('.pt-board-row:last-child button:last-child');await submit();
  await shown('!partnerPage.innerText.includes("普通文本")');
  await click('.pt-board-row:first-child button:first-child');
  await shown('partnerInput.value.includes("共享单车") && partnerInput.value.includes("轻重缓急")');
  pass('stale edit stays recoverable, destructive changes require explicit confirmation');
  await click('[data-peer="ai-gemini"]');
  await shown('partnerRole.value==="ai-gemini" && partnerLog.innerText.includes("排练") && !partnerInput.value');
  await shown('!!document.querySelector("#partnerNavigation [data-tab=ideas]")');
  assert(!await ev('partnerNavigation.innerText.includes("周末计划")'));
  await tab('feed');await shown('partnerPage.innerText.includes("琴谱")');
  assert(!await ev('partnerPage.innerText.includes("图书证") || partnerPage.innerText.includes("湖边")'));
  await tab('library');await shown('partnerPage.innerText.includes("点「收藏」")');
  await tab('chat');await b.replace('#partnerInput','我还在想周六的安排。');
  await click('[data-peer="ai-gpt"]');
  await shown('partnerInput.value.includes("共享单车") && partnerNavigation.innerText.includes("周末计划")');
  assert.equal(calls.length,before);
  assert.equal((await app.api(catalog)).items.length,2);
  await b.replace('#partnerInput','下周再聊。');
  await click('#partnerSend');await shown('!document.querySelector(".pt-busy") && partnerLog.innerText.includes("下周再聊")');
  await until(()=>calls.length>before,'new model turn');
  assert(calls.slice(before).every(x=>x.id===gpt && !/共享单车|排练场地|琴谱|给相机充好电|周末计划|这份工作草稿/.test(x.raw)));
  pass('per-role entries, no automatic task and no hidden desk data in model context');
  // Delay the response for just one UI read to exercise an already-in-flight
  // request. This does not access any external provider.
  await ev('window.realFetch=window.fetch;window.fetch=async(url,opts)=>{const response=await window.realFetch(url,opts);if(String(url).endsWith("/partners")&&JSON.parse(opts.body).action==="savedMessages"){window.waiting=true;await new Promise(ok=>window.unlockRead=ok);}return response;}');
  await tab('library');await shown('window.waiting===true');
  await click('[data-peer="ai-gemini"]');await shown('partnerRole.value==="ai-gemini"');
  await tab('goals');await shown('!!partnerPage.querySelector(".pt-board-actions")');
  await ev('window.fetch=window.realFetch;window.unlockRead();new Promise(ok=>setTimeout(ok,160))');
  assert(!await ev('partnerPage.innerText.includes("老街") || !!partnerPage.querySelector(".pt-saved")'));
  await click('[data-peer="ai-gpt"]');
  await shown('partnerNavigation.innerText.includes("周末计划")');
  pass('a late library response cannot replace a different partner or tab');
  await click('#partnerMini');
  for(const [width,height] of [[1000,660],[620,530],[430,570],[368,450],[340,370]]) {
    await size(width,height);
    await ev('new Promise(ok=>setTimeout(ok,220))');
    const fits=await ev('(()=>{const box=partnerView.getBoundingClientRect(),ok=el=>{const r=el.getBoundingClientRect();return r.left>=box.left-1 && r.right<=box.right+1 && r.top>=box.top-1 && r.bottom<=box.bottom+1 && r.width>20 && r.height>15 && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));};return {fits:[partnerRole,partnerModel,partnerBack,partnerMini,partnerPlus,partnerInput,partnerMic,...partnerStrip.querySelectorAll("button")].every(ok),box:[box.x,box.y,box.width,box.height],width:partnerView.scrollWidth-partnerView.clientWidth};})()');
    if(!fits.fits || fits.width>1)await shot('bad-size');
    assert(fits.fits && fits.width<=1,JSON.stringify({width,height,fits}));
    await small('goals');await shown('!!partnerPage.querySelector(".pt-progress")');
    assert(await ev('partnerPage.scrollWidth<=partnerPage.clientWidth+1'));
    await small('chat');
    if(width===430){
      await shot('compact');
      await click('#partnerModel');await shown('!!document.querySelector(".pt-job-list button")');
      await key('Escape');await shown('!document.querySelector("dialog[open]")');
      await click('#partnerRole');await shown('!partnerChooser.hidden');await key('Escape');
    }
  }
  await size(1170,780);
  await click('#partnerMini');await shown('!app.classList.contains("pt-quick")');
  if(await ev('app.classList.contains("is-sidebar-collapsed")'))await key('b',2);
  await shown('!!partnerNavigation.getClientRects().length');
  pass('quick chat header, composer and tabs fit and are clickable at five window sizes');
  await tab(space);
  await click('.pt-page-head button:last-child');await key('Escape');
  assert((await cmd('desk')).boards.some(x=>x.id===space));
  await tab('goals');
  await click('.pt-board-actions button:last-child');
  await b.replace('dialog[open] .pt-field','密码：ExampleOnlyForTheFixture');
  await click('dialog[open] .pt-primary');
  await shown('document.querySelector("dialog[open] [role=status]").innerText.includes("密码库")');
  await key('Escape');
  assert(!JSON.stringify(await cmd('desk')).includes('ExampleOnlyForTheFixture'));
  await tab('chat');
  await ev('window.testVault=[];window.fetch=(url,opts)=>{if(String(url).endsWith("/partners/vault")){window.testVault.push(opts.body);return Promise.resolve(new Response("{}"));}return window.realFetch(url,opts);}');
  const count=calls.length;
  for(const prompt of ['打开密码库','生成一个随机密码','密码是ExampleOnlyForTheFixture']){
    await b.replace('#partnerInput',prompt);await click('#partnerSend');
  }
  await shown('window.testVault.length===3');assert.deepEqual(await ev('window.testVault'),['{}','{}','{}']);
  assert.equal(calls.length,count);
  assert(!JSON.stringify(await cmd('open')).includes('ExampleOnlyForTheFixture'));
  await b.replace('#partnerInput','');
  await ev('window.fetch=window.realFetch');
  pass('explicit vault commands and common accidental pastes only send empty open requests');
  assert.deepEqual(b.exceptions,[]);
  await b.stop();b=null;
  const beforeRestart=await cmd('desk');
  // Add a deterministic product snapshot only to this stopped, disposable
  // test profile. Saving, update, role checks and cart totals use the native server.
  await app.stop();
  const folder=path.join(out,'data','partner-chats');
  let seeded=false;
  for(const d of await readdir(folder,{withFileTypes:true})){
    if(!d.isDirectory() || d.isSymbolicLink())continue;
    const candidate=path.join(folder,d.name,main.id+'.json');
    const raw=await readFile(candidate,'utf8').catch(()=>null);
    if(!raw)continue;
    const doc=JSON.parse(raw);
    assert.equal(doc.botId,gpt);assert.equal(doc.id,main.id);
    const q=doc.messages.at(-2),answer=doc.messages.at(-1);
    assert.equal(q.role,'user');assert.equal(answer.role,'assistant');
    q.text='想买一台小台灯，预算 200 元。';answer.text='这两款都在预算内。先确认桌面尺寸，再看你更喜欢调光还是定时。';
    answer.lookups=[{kind:'shopping',query:'阅读台灯',maxYuan:200,checkedAt:new Date().toISOString(),
      links:[],items:[
        {url:'https://shop.example.org/lamp-a',title:'可调光阅读台灯',source:'示例商店',priceFen:12900},
        {url:'https://shop.example.org/lamp-b',title:'带定时的小夜灯',source:'示例商店',priceFen:8900},
        {url:'javascript:void(0)',title:'隐藏的无效条目',source:'示例商店',priceFen:100}]}];
    assert(!seeded);await writeFile(candidate,JSON.stringify(doc));seeded=true;
  }
  assert(seeded);app=await start('reloaded');
  assert.deepEqual(await cmd('desk'),beforeRestart);
  assert.equal((await cmd('open')).id,main.id);
  assert.equal((await cmd('savedMessages')).items[0].message,msg);
  const after=await change(beforeRestart,{operation:'delete',board:space,confirm:'周末计划'});
  assert(!after.tabs.includes(space) && !after.boards.some(b=>b.id===space));
  assert((await cmd('desk',{botId:gem})).boards.some(b=>b.title==='乐队排练'));
  pass('personal spaces and favorites survive restart, deleting a board also removes its pin');
  b=await startBrowser({output:out,processes:[]},app.origin);
  const next=b.evaluate,choose=b.click;
  const ready=(expr)=>until(()=>next(expr),expr,9000);
  await size(1180,784);
  await ready("typeof window.__dimensionOpenSideChat==='function'");
  await choose('#sidebarPartnerBtn');
  if(await next('partnerRole.value!=="ai-gpt"')){
    await choose('#partnerRole');await choose('[data-partner="ai-gpt"]');
  }
  await ready('document.querySelectorAll(".pt-offer-preview").length===2');
  assert(!await next('partnerLog.innerText.includes("隐藏的无效条目")'));
  await choose('.pt-offer-preview');
  await ready('!!document.querySelector(".pt-offer-detail[open]")');
  assert(await next('document.querySelector(".pt-offer-detail").innerText.includes("¥129") && document.querySelector(".pt-offer-detail a").rel==="noopener noreferrer"'));
  await next('new Promise(ok=>setTimeout(ok,430))');
  await b.screenshot('product');
  await choose('.pt-offer-detail button:nth-child(2)');await ready('document.querySelector(".pt-offer-detail button:nth-child(2)").innerText==="查看清单"');
  await choose('.pt-offer-detail button');await choose('.pt-offer:nth-child(2) .pt-card-actions button');
  await ready('document.querySelector(".pt-offer:nth-child(2) .pt-card-actions button").innerText==="查看清单"');
  assert.equal((await cmd('basket')).items.length,2);
  assert.equal((await cmd('basket',{botId:gem})).items.length,0);
  await b.replace('#partnerInput','桌子比较小。');
  await choose('.pt-found-head button');
  await ready('document.querySelector(".pt-basket p")?.innerText.includes("¥218")');
  await choose('.pt-offer [aria-label="增加数量"]');
  await ready('document.querySelector(".pt-basket p").innerText.includes("¥347")');
  for(const nth of [1,2])await choose('.pt-basket-items .pt-offer:nth-child('+nth+') input');
  await next('new Promise(ok=>setTimeout(ok,380))');
  await b.screenshot('basket');
  const n=calls.length;
  await choose('.pt-basket .pt-primary');
  await ready('partnerInput.value.includes("桌子比较小") && partnerInput.value.includes("阅读台灯") && partnerInput.value.includes("小夜灯")');
  assert.equal(calls.length,n);assert.equal(b.blockedExternal.length,0);
  assert.deepEqual(b.exceptions,[]);
  pass('local product preview, safe links, native cart totals and draft-only comparison');
} catch(err){
  console.error(err.stack);
  if(b){
    console.error('exceptions',b.exceptions.slice(-4));
    console.error('visible',await b.evaluate("document.body.innerText.slice(-640)").catch(()=>'-'));
    await b.screenshot('failure').catch(()=>{});
  }
  process.exitCode=1;
} finally {
  await b?.stop();await app?.stop();
  for(const s of servers){s.closeAllConnections();s.close();}
  await writeFile(path.join(out,'checks.json'),JSON.stringify(checks));
}
