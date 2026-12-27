// Menu interaction runs against an isolated client and a loopback-only
// provider. The optional --installed mode lists the local index only.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {mkdir,mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';
const [manifest,parent,mode]=process.argv.slice(2);
assert(path.isAbsolute(manifest)&&path.isAbsolute(parent));
const cfg=JSON.parse(await readFile(manifest)),asset=k=>path.resolve(path.dirname(manifest),cfg[k]);
const out=await mkdtemp(path.join(parent,'skills-ui-')),project=path.join(out,'project'),temp=path.join(out,'temp');
await Promise.all([mkdir(project),mkdir(temp)]);
Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp});
const report={release:path.basename(path.dirname(asset('ui'))),installed:mode==='--installed',requests:0,passed:false};
assert(mode===undefined||mode==='--installed','Unknown inventory option');
const installed=mode==='--installed',model='controlled-chooser',bot='ai-gpt';
const original='检查项目草稿，保持原有内容。🐟', insert='使用技能 `codex:skill-creator`。\n';
const home=path.join(out,'skills-test');
if(!installed){
  process.env.CODEX_HOME=home;
  const make=async(base,name)=>{
    await mkdir(base,{recursive:true});
    await writeFile(path.join(base,'SKILL.md'),'---\nname: '+name+'\ndescription: utf8 <img src=x onerror=alert(1)>\n---\nREFERENCE_ONLY_942');
  };
  await make(path.join(home,'skills','.system','skill-creator'),'skill-creator');
  await make(path.join(home,'plugins','cache','curated','demo','1.3','skills','demo'),'demo');
  const plugin=(name)=>path.join(home,'plugins','cache','openai-bundled',name,'1.0.0');
  await mkdir(path.join(plugin('browser'),'skills'),{recursive:true});
  await make(path.join(plugin('computer-use'),'skills','computer-use'),'computer-use');
  await writeFile(path.join(home,'config.toml'),'[plugins."demo@curated"]\nenabled=true\n[plugins."browser@openai-bundled"]\nenabled=true\n[plugins."computer-use@openai-bundled"]\nenabled=true\n');
}
await writeFile(path.join(project,'notes.txt'),'样本');
let app,browser;const errors=[];
const server=http.createServer(async(req,res)=>{
 try{
  const send=b=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(b));};
  if(req.method==='GET')return send({data:[{id:model}]});
  let wire='';for await(const x of req.setEncoding('utf8'))wire+=x;
  const b=JSON.parse(wire);
  if(!b.tools?.some(x=>x.function?.name==='task_finish'))return send({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"title":"技能检查"}'}}]});
  assert(!installed,'The local index must not create requests');
  const i=report.requests++;
  if(i===0){
    assert.equal(b.messages.at(-1).content,insert+original);
    assert(!wire.includes('REFERENCE_ONLY_942'));
    assert(b.tools.some(t=>t.function?.name==='read_harness_skill'));
    report.sentExact=true;
  }
  if(i===1){
    const receipt=JSON.parse(b.messages.findLast(m=>m.role==='tool').content);
    assert.equal(receipt.error,false);
    assert(JSON.parse(receipt.result).skills[0].content.includes('REFERENCE_ONLY_942'));
    report.readAfterSend=true;
  }
  const [name,a]=[['read_harness_skill',{skillId:'codex:skill-creator'}],
    ['verify_file',{scope:'project',path:'notes.txt'}],['task_finish',{summary:'已核实样本。',evidenceCallIds:['s1']}]] [i];
  const delta={tool_calls:[{index:0,type:'function',id:'s'+i,function:{name,arguments:JSON.stringify(a)}}]};
  const response={id:'local',model,choices:[{index:0,finish_reason:'tool_calls',[b.stream?'delta':'message']:b.stream?delta:{...delta,role:'assistant'}}]};
  if(!b.stream)return send(response);
  res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify(response)+'\n\ndata: [DONE]\n\n');
 }catch(e){errors.push(String(e.stack||e).slice(0,420));res.writeHead(500);res.end();}
});
try {
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 app=await startNative({label:'skill',executable:asset('backend'),ui:asset('ui'),output:out,data:path.join(out,'data'),extraArgs:['--node',asset('node'),'--plugin-host',asset('pluginHost')]});
 const api=app.api;
 await api('/api/providers/fixture/save',{name:'fixture',entry:{kind:'openai-chat-compat',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',spec:{model}},secretValue:'local-fixture'});
 await api('/api/providers/fixture/activate',{});
 await api('/api/dimension/bots/'+bot+'/roster',{mode:'work',present:true},'PATCH');
 await api('/api/dimension/bots/'+bot+'/conversation-model',{modelSelection:{providerId:'fixture',model}});
 await api('/api/dimension/work/settings',{botId:bot,projectCwd:project,workspaceMode:'windows_native',workLead:{mode:'api'},cliEngine:'builtin',approvalMode:'full'},'PATCH');
 const cat=await api('/api/dimension/work/local-skills?source=codex&offset=0');
 assert(!JSON.stringify(cat).includes('REFERENCE_ONLY_942'));assert(!JSON.stringify(cat).includes('SKILL.md\n---'));
 assert(cat.skills.every(s=>!s.content&&!s.directory&&!s.path));
 report.catalog=cat.skills.map(s=>({id:s.id,guide:s.guideOnly,version:s.version}));
 assert(report.catalog.some(s=>s.id==='codex:skill-creator'));
 report.builtin=(await api('/api/dimension/work/local-skills?source=dimension')).skills.map(s=>s.id);
 assert(report.builtin.includes('dimension:work-visual-review'));
 await assert.rejects(api('/api/dimension/work/local-skills?source=anything'));
 browser=await startBrowser({output:out,processes:[]},app.origin);
 const ev=browser.evaluate;
 await until(()=>ev("typeof window.__dimensionOpenSideChat==='function'"),'ready');
 if(!await ev("document.querySelector('#app').classList.contains('is-work-shell')"))await ev("document.querySelector('[data-brand-target=work]').click()");
 await browser.click('#sidebarNewChatBtn');await browser.click('#chatHeaderSwitchBtn');await browser.click('[data-persona-bot="'+bot+'"]');
 const input=()=>ev("document.querySelector('#composerInput').value");
 const open=async()=>{
   await browser.click('#workPlusBtn');await browser.click('[data-wplus=skills]');
   await until(()=>ev("!!document.querySelector('[data-skill=\"codex:skill-creator\"]')"),'skill list',16000);
   assert(!await ev("!!document.querySelector('.work-skills-popup img')"));
   const box=await ev("(()=>{const p=document.querySelector('.work-skills-popup'), b=p.getBoundingClientRect();return [b.left,b.right,b.top,b.bottom,innerWidth,innerHeight,p.scrollWidth-p.clientWidth]})()");
   assert(box[0]>=0&&box[1]<=box[4]+1&&box[2]>=0&&box[3]<=box[5]&&box[6]<2,JSON.stringify(box));return box;
 };
 await browser.replace('#composerInput',original);
 await ev("document.querySelector('#composerInput').setSelectionRange(2,4)");
 report.layout=await open();
 assert(report.layout[3]<=await ev("document.querySelector('#composerInput').getBoundingClientRect().top"));
 await browser.screenshot('menu');
 await browser.click('.wsk-close');assert.equal(await input(),original);
 await open();await browser.replace('.wsk-search','编写技能');
 assert.equal(await ev("document.querySelectorAll('.wsk-entry').length"),1);
 await browser.screenshot('filtered');
 await browser.click('[data-skill="codex:skill-creator"]');assert.equal(await input(),insert+original);
 assert.deepEqual(await ev("(()=>{const f=document.querySelector('#composerInput');return [f.selectionStart,f.selectionEnd,document.activeElement===f]})()"),
  [insert.length+2,insert.length+4,true]);
 report.keptSelection=true;
 await open();await browser.replace('.wsk-search','skill-creator');
 await browser.click('[data-skill="codex:skill-creator"]');assert.equal(await input(),insert+original);
 await browser.screenshot('draft');
 await browser.cdp.call('Emulation.setDeviceMetricsOverride',{width:800,height:520,deviceScaleFactor:1,mobile:false});
 report.small=await open();
 await browser.click('[data-filter="插件"]');
 const tags=await ev("Array.from(document.querySelectorAll('.wsk-entry'),b=>[b.dataset.skill,b.querySelector('.wsk-origin').textContent])");
 assert(tags.length&&tags.every(([id,t])=>/^(?:内置|插件) · (?:本机适配|需验连接|需原宿主|当前受限|仅指南|宿主指南)$/.test(t)));
 if(!installed){
  assert(tags.some(([id,t])=>id==='codex:demo'&&t==='插件 · 仅指南'));
  assert(tags.some(([id,t])=>id==='codex:computer-use'&&t==='插件 · 本机适配'));
  assert(tags.some(([id,t])=>id==='dimension:work-visual-review'&&t==='内置 · 本机适配'));
  await browser.replace('.wsk-search','plugin:browser');
  assert.equal(await ev("document.querySelectorAll('.wsk-entry').length"),1);
  await browser.replace('.wsk-search','computer-use:computer-use');
  assert.equal(await ev("document.querySelector('.wsk-entry').dataset.skill"),'codex:computer-use');
  await browser.replace('.wsk-search','');
 }
 await browser.screenshot('small');
 await browser.cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await browser.cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 assert(!await ev("!!document.querySelector('.work-skills-popup')"));assert.equal(await input(),insert+original);
 await browser.cdp.call('Emulation.clearDeviceMetricsOverride');
 const key=async(key,n)=>{
   for(const type of ['rawKeyDown','keyUp'])await browser.cdp.call('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:n});
 };
 const matches=()=>ev('Array.from(document.querySelectorAll("#workSkillMatches .wsk-entry"),b=>b.dataset.skill)');
 const shown=async id=>until(async()=>(await matches()).includes(id),'shortcut '+id,18000);
 const type=text=>browser.cdp.call('Input.insertText',{text});
 const visible=()=>ev('!!document.querySelector("#workSkillMatches")');
 await browser.replace('#composerInput','$');
 await shown('codex:skill-creator');
 assert(!await ev("!!document.querySelector('.wsk-inline img')"));
 await browser.screenshot('shortcut');
 await type('编写技能');
 await shown('codex:skill-creator');
 assert.deepEqual(await matches(),['codex:skill-creator']);
 await key('Escape',27);assert(!await visible());assert.equal(await input(),'$编写技能');
 for(const text of ['价格 $30','$20','$env:USERPROFILE','test\n$intro','\x60\x60\x60\n$skill']){
   await browser.replace('#composerInput',text);assert(!await visible(),text);
 }
 await browser.replace('#composerInput','$skill-cre');
 await shown('codex:skill-creator');
 await key('ArrowDown',40);
 assert.equal(await ev("document.querySelector('#composerInput').getAttribute('aria-activedescendant')"),'workSkillMatch0');
 await browser.screenshot('shortcutSelected');
 await key('Enter',13);assert.equal(await input(),insert);
 await type('$codex:skill-creator');
 await shown('codex:skill-creator');
 await key('Tab',9);assert.equal(await input(),insert);
 await type('$检查网页');await shown('dimension:work-visual-review');
 await browser.click('#workSkillMatches [data-skill="dimension:work-visual-review"]');
 assert.equal(await input(),insert+'使用技能 \x60dimension:work-visual-review\x60。\n');
 await browser.replace('#composerInput',original);
 await ev("document.querySelector('#composerInput').setSelectionRange(0,0)");
 await type('$skill-creator ');
 await ev("(()=>{const f=document.querySelector('#composerInput');f.setSelectionRange(14,14);f.dispatchEvent(new Event('input',{bubbles:true}))})()");
 await shown('codex:skill-creator');
 await key('Tab',9);assert.equal(await input(),insert+' '+original);
 await browser.replace('#composerInput','$skill-creator');await shown('codex:skill-creator');
 await ev("document.querySelector('#composerInput').dispatchEvent(new CompositionEvent('compositionstart'))");
 assert(!await visible());
 await ev("document.querySelector('#composerInput').dispatchEvent(new CompositionEvent('compositionend'))");
 await shown('codex:skill-creator');
 await key('Tab',9);await type(original);assert.equal(await input(),insert+original);
 report.shortcut={tab:true,enter:true,click:true,escaped:true,composed:true,preservedDraft:true,noDuplicates:true};
 assert.equal(report.requests,0);report.noAutoSend=true;
 if(!installed){
   await browser.click('#sendBtn');
   const done=await until(async()=>{
     if(errors.length)throw Object.assign(Error(errors[0]),{fatal:true});
     const session=(await api('/api/dimension/work/sessions?botId='+bot)).runs.find(x=>x.text.includes('skill-creator'));
     if(!session)return false;
     const r=await api('/api/dimension/work/runs/'+session.id);return r.terminal&&!r.executing&&r;
   },'replay skill',25000);
   assert.equal(done.status,'completed',done.error);assert.equal(report.requests,3);assert(report.readAfterSend);
   const catalogRow=(await api('/api/dimension/work/catalog')).items.find(x=>x.id===done.id);
   assert.equal(catalogRow.text,insert+original);
   assert.equal(catalogRow.titleText,original);
   assert.equal(await ev("document.querySelector('.wrt-thread.is-active .wrt-thread-title')?.textContent"),original);
   report.titleUsesTask=true;
   const projected=done.events.filter(e=>e.tool?.name==='read_harness_skill');
   const actual=projected.find(e=>e.tool.status==='completed')?.tool;
   assert.equal(JSON.parse(actual.args).skillId,'codex:skill-creator');
   assert.match(actual.lookup.sha256,/^[a-f0-9]{64}$/);
   assert(!JSON.stringify(projected).includes('REFERENCE_ONLY_942'));
   assert(!JSON.stringify(projected).includes('skills-test'));
   await until(()=>ev("!!document.querySelector('.wrs-step.is-lookup')"),'lookup row');
   assert(!await ev("document.querySelector('#transcript').textContent.includes('REFERENCE_ONLY_942')"));
   const visible = "!!document.querySelector('.work-tri-card')?.getClientRects().length";
   if(!await ev(visible)){
     await browser.click('#workPlusBtn');
     await browser.click('[data-wplus="overview"]');
   }
   const lookup=await until(()=>ev("Array.from(document.querySelectorAll('.work-tri-receipt')).find(r=>r.querySelector('summary')?.textContent.includes('codex:skill-creator'))?.dataset.receipt"),'lookup in overview');
   const sel='.work-tri-receipt[data-receipt='+JSON.stringify(lookup)+']';
   await browser.click(sel+' summary');
   const detail=await ev('document.querySelector('+JSON.stringify(sel)+').innerText');
   assert(detail.includes('已读取全文') && detail.includes(actual.lookup.sha256),detail);
   assert(!detail.includes('REFERENCE_ONLY_942'));
   report.lookupIsolated=true;
   await browser.screenshot('skill-receipt');
   const back='#workRosterHost [data-run-id="'+done.id+'"] .wrt-thread-btn';
   const a='A 会话后续，保留本段。',b='B 会话另写，不与 A 共享。';
   await until(()=>ev("!document.querySelector('#composerInput').value"),'empty after send');
   await browser.replace('#composerInput',a);
   await open();
   await ev("window.oldSkill=document.querySelector('[data-skill=\"codex:skill-creator\"]');true");
   await browser.click('#sidebarNewChatBtn');
   await until(()=>ev("!!document.querySelector('.work-new-thread-stage')"),'new session');
   await browser.replace('#composerInput',b);
   await ev("window.oldSkill.click();delete window.oldSkill;true");
   assert.equal(await input(),b);
   await browser.click(back);
   await until(async()=>await input()===a,'draft A');
   await open();
   await browser.replace('.wsk-search','编写技能');
   await browser.cdp.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await browser.cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   assert.equal(await input(),insert+a);
   await browser.click('#sidebarNewChatBtn');
   await until(async()=>await input()===b,'draft B');
   await browser.click(back);await until(async()=>await input()===insert+a,'draft A with skill');
   assert.equal(report.requests,3);report.switchKeptBothDrafts=true;
 }
 assert.deepEqual(errors,[]);assert.deepEqual(browser.exceptions,[]);report.passed=true;
}catch(e){report.error=String(e.stack||e).slice(0,650);process.exitCode=1;await browser?.screenshot('error').catch(()=>{});}
finally{
 report.errors=errors;await writeFile(path.join(out,'result.json'),JSON.stringify(report,null,2));
 console.log(out,report.passed,report.catalog?.length,report.error||'',errors);
 await browser?.stop();await app?.stop();server.closeAllConnections();server.close();
}
