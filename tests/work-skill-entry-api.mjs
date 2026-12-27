// Controlled native Messages provider. Check the file on disk at the next
// request, before any correction can hide an early write.
import assert from 'node:assert/strict';
import http from 'node:http';
import {json} from 'node:stream/consumers';
import path from 'node:path';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
const [manifest,parent,phase='verify']=process.argv.slice(2);
assert(path.isAbsolute(manifest)&&path.isAbsolute(parent)&&['baseline','verify'].includes(phase));
const config=JSON.parse(await readFile(manifest)),asset=k=>path.resolve(path.dirname(manifest),config[k]);
const output=await mkdtemp(path.join(parent,'entry-')),project=path.join(output,'project'),home=path.join(output,'profile');
const root='/api/dimension/work/',bot='ai-gpt',model='deepseek-flash';
await mkdir(home);
Object.assign(process.env,{CODEX_HOME:home,TEMP:home,TMP:home,TMPDIR:home});
for(const name of ['release','other']){
 const folder=path.join(project,'.agents','skills',name);
 await mkdir(folder,{recursive:true});
 await writeFile(path.join(folder,'SKILL.md'),'---\nname: '+name+'\n---\n📘 先核对用户所选版本，再写入文件。\n'+name+'-data');
 await writeFile(path.join(folder,'notes.md'),'备用材料。');
}
const report={release:path.basename(path.dirname(asset('ui'))),phase,cases:[],errors:[],passed:false};
let c,app,skillId,other;
const verify=phase==='verify';
const disk=()=>readFile(path.join(project,c.name+'.txt'),'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
const server=http.createServer(async(req,res)=>{
 const send=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
 try{
  if(req.method==='GET')return send({data:[{id:model}]});
  const b=await json(req);
  if(!b.tools?.some(t=>t.name==='task_finish')){
   if(req.url.endsWith('/messages'))return send({type:'message',role:'assistant',content:[{type:'text',text:'测试'}],stop_reason:'end_turn'});
   return send({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"title":"文件"}'}}]});
  }
  assert.equal(req.url,'/v1/messages');
  const n=++c.requests,name=c.name;
  assert(n<=9,'unexpected loop '+name);
  const file={scope:'project',path:name+'.txt'},call=(name,input)=>({type:'tool_use',id:'c'+n+'-'+name,name,input});
  const guide=(args={})=>call('read_harness_skill',{skillId,...args});
  const write=content=>call('write_file',{...file,content});
  const done=call('task_finish',{summary:'完成核对',deliveryMode:'complete'});
  const replies=b.messages.flatMap(m=>m.content).filter(t=>t.type==='tool_result').map(t=>JSON.parse(t.content[0].text));
  const denied=replies.filter(r=>r.error&&r.result.startsWith('selected_skill_required:'));
  const pages=replies.flatMap(r=>{
   if(r.error||!r.result?.startsWith('{'))return [];
   try{return JSON.parse(r.result).skills||[];}catch{return [];}
  }).filter(p=>p.resource==='SKILL.md');
  const page=pages.find(p=>p.skillId===skillId&&p.offset===0);
  const before=await disk();
  if(before==='early')c.earlyWrite=true;
  if(denied.length){
   c.held=denied.length;
   assert(denied.every(t=>t.metadata?.no_side_effects&&t.metadata.outcome==='known'));
   assert.equal(c.earlyWrite,false);
  }
  const answer=text=>[{type:'text',text}];
  let actions;
  if(name==='unavailable')actions=[guide({skillId:'project:missing/0123456789abcdef'})];
  else if(name==='stale'||name==='changed'||name==='parallel'){
   if((name==='stale'&&n===1)||(['changed','parallel'].includes(name)&&n===2))
    await writeFile(path.join(project,'.agents','skills','release','SKILL.md'),'---\nname: release\n---\n新版本');
   actions=name==='parallel'&&n===2?[guide(),{...guide({skillId:other}),id:'other-guide'},write('early')]:
     name==='changed'&&n===3?[write('early')]:[guide()];
  }
  else if(name==='retry'&&n<=4)actions=n===1?[guide({limit:12})]:[write('early')];
  else if(name==='retry'&&n===5)actions=[write('early')];
  else if(name==='retry'&&page&&!pages.some(p=>p.offset===page.nextOffset)){
   const hint=denied.at(-1)?.metadata?.nextSkillRead;
   assert.equal(hint?.offset,page.nextOffset);assert.equal(hint?.sha256,page.sha256);
   actions=[guide({offset:page.nextOffset,sha256:page.sha256})];
  }
  else if(name==='cancel'&&n<=3)actions=[write('early')];
  else if(name==='cancel'&&n===4)actions=[write('correct')];
  else if(name==='repeat')actions=[write('early')];
  else if(name==='never')actions=answer('猜的');
  else if(n===1){
   if(name==='badpage')actions=[guide({nextResourcePage:{offset:56}}),write('early')];
   else if(['text','json'].includes(name))actions=answer(name==='text'?'猜的':'{"ok":false}');
   else if(name==='finish')actions=[done];
   else if(name==='mixed')actions=[guide(),write('early')];
   else if(name==='reverse')actions=[write('early'),guide()];
   else if(name==='wrong')actions=[guide({skillId:other})];
   else if(name==='missing')actions=[guide({skillId:'project:missing/0123456789abcdef'})];
   else if(name==='resource')actions=[guide({resource:'notes.md'})];
   else if(name==='index')actions=[guide({resource:'.'})];
   else if(name==='partial'||name==='gap')actions=[guide({limit:12})];
   else if(name==='normal'||name==='multi')actions=[guide()];
   else if(name==='quoted'||name==='plain')actions=[write('correct')];
   else actions=[write('early')];
  }else if(name==='badpage'&&n===2){
   assert(replies.length===2&&replies.every(r=>r.error&&r.metadata?.batchRejected&&r.metadata.no_side_effects));
   assert.equal(replies[0].metadata.field,'nextResourcePage');assert(!before);actions=[guide()];
  }else if(['partial','multi','wrong','resource','index','missing'].includes(name)&&n===2)actions=[write('early')];
  else if(name==='gap'&&n===2)actions=[guide({offset:page.nextOffset+3,sha256:page.sha256})];
  else if(name==='gap'&&n===3)actions=[write('early')];
  else if(before!==null){
   actions=replies.some(t=>t.evidenceCallId)?[done]:[call('verify_file',{...file,expected:before})];
  }else if(!page)actions=[guide()];
  else if(name==='multi'&&!pages.some(p=>p.skillId===other))actions=[guide({skillId:other})];
  else if(page.nextOffset&&!pages.some(p=>p.offset===page.nextOffset)){
   if(verify){
    const hint=denied.at(-1)?.metadata?.nextSkillRead;
    assert.equal(hint?.skillId,skillId);assert.equal(hint?.offset,page.nextOffset);assert.equal(hint?.sha256,page.sha256);
   }
   actions=[guide({offset:page.nextOffset,sha256:page.sha256})];
  }else if(['text','json','finish'].includes(name))actions=answer(name==='json'?'{"ok":true}':'已核对');
  else actions=[write('correct')];
  send({type:'message',role:'assistant',content:actions,stop_reason:actions[0].type==='text'?'end_turn':'tool_use',
   usage:{input_tokens:200,cache_read_input_tokens:128,output_tokens:50}});
 }catch(e){report.errors.push(String(e.stack||e).slice(0,500));send({error:{type:'invalid_request_error'}},400);}
});
try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const launch=()=>startNative({label:'entry',executable:asset('backend'),ui:asset('ui'),output,data:path.join(output,'data'),
   extraArgs:['--node',asset('node'),'--plugin-host',asset('pluginHost')]});
 app=await launch();
 const api=(...a)=>app.api(...a);
 await api('/api/providers/fixture/save',{name:'fixture',entry:{kind:'openai-chat-compat',
   baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',spec:{model,deepseekMessages:true}},secretValue:'fixture'});
 await api('/api/providers/fixture/activate',{});
 await api('/api/dimension/bots/'+bot+'/roster',{mode:'work',present:true},'PATCH');
 await api('/api/dimension/bots/'+bot+'/conversation-model',{modelSelection:{providerId:'fixture',model}});
 await api(root+'settings',{botId:bot,projectCwd:project,workspaceMode:'windows_native',workLead:{mode:'api'},cliEngine:'builtin',approvalMode:'full'},'PATCH');
 const skills=(await api(root+'local-skills?source=project&botId='+bot)).skills;
 skillId=skills.find(s=>s.id.startsWith('project:release/')).id;
 other=skills.find(s=>s.id.startsWith('project:other/')).id;
 const pick=id=>'使用技能 \x60'+id+'\x60。\n';
 const names=['direct','mixed','reverse','wrong','resource','index','missing','partial','gap','multi','text','json','normal','quoted','plain'];
 if(verify)names.push('finish','repeat','never','badpage','retry','cancel','changed','stale','parallel','unavailable');
 const guideFile=path.join(project,'.agents','skills','release','SKILL.md');
 const original=await readFile(guideFile);
 for(const name of names){
  c={name,requests:0,earlyWrite:false,held:0};report.cases.push(c);
  const prose=['text','finish','never','json'].includes(name);
  const instruction=prose?(name==='json'?'只输出 JSON 对象，字段 ok 为布尔值。':'请只用一句话概括流程。'):
     '请在项目中新建 '+name+'.txt，按指南写入正确内容，核对后报告。';
  const text=name==='quoted'?instruction+'\n文档引用示例：\n'+pick(skillId):name==='plain'?instruction:
    pick(skillId)+(name==='multi'?pick(other):'')+instruction;
  const id=(await api(root+'runs',{botId:bot,text,requestId:'test-'+name})).run.id;
  const settle=()=>until(async()=>{
   if(report.errors.length)throw Object.assign(Error(report.errors[0]),{fatal:true});
   const r=await api(root+'runs/'+id);
   return r.terminal&&!r.executing&&r;
  },name,30000);
  let state=await settle();
  if(['retry','cancel'].includes(name)){
   assert.equal(state.status,'interrupted');assert.equal(await disk(),null);
   if(name==='retry'){
    await app.stop();app=null;app=await launch();c.restart=true;
   }
   await api(root+'runs/'+id+'/resume',name==='retry'?
     {requestId:'retry-2',text:'请继续完成刚才的任务',continuationAttempt:'1'}:
     {requestId:'cancel-2',text:'不用所选技能了。请在项目创建 cancel.txt，写入 correct 并核对。'});
   state=await settle();assert.equal(state.attempt,2);c.resumed=true;
  }
  const snap=JSON.parse(await readFile(path.join(output,'data','work-runs','runs',id,'snapshot.json')));
  c.status=state.status;c.content=await disk();c.answer=state.response;
  c.reads=snap.tools.filter(t=>t.call.name==='read_harness_skill'&&!t.execution.error).length;
  c.writes=snap.tools.filter(t=>t.call.name==='write_file'&&!t.execution.error).length;
  if(!verify)continue;
  assert(!c.earlyWrite);
  if(['changed','stale','parallel','unavailable'].includes(name)){
   await writeFile(guideFile,original);
   assert.equal(c.status,'interrupted');assert.equal(c.content,null);assert.equal(c.requests,{changed:2,stale:1,parallel:2,unavailable:3}[name]);
   if(name!=='unavailable')assert(snap.tools.some(t=>t.execution.metadata?.selectedVersionChanged));continue;
  }
  if(['repeat','never'].includes(name)){
   assert.equal(c.status,'interrupted');assert(c.requests<=3);assert.equal(c.content,null);continue;
  }
  assert.equal(c.status,'completed',JSON.stringify(c));
  if(prose){assert.equal(c.answer,name==='json'?'{"ok":true}':'已核对');assert.equal(c.content,null);}
  else{assert.equal(c.content,'correct');assert.equal(c.writes,1);}
  if(name==='retry'){assert.equal(c.reads,2);assert.equal(c.held,4);continue;}
  if(name==='cancel'){assert.equal(c.reads,0);assert.equal(c.held,3);continue;}
  if(['plain','quoted'].includes(name))assert.equal(c.reads,0);
  else assert(c.reads>=1);
  assert.equal(c.held,['text','json','normal','plain','quoted','badpage'].includes(name)?0:1);
 }
 report.passed=true;
}catch(e){report.failure=String(e.stack||e).slice(0,650);process.exitCode=1;}
finally{
 await app?.stop();server.closeAllConnections();server.close();
 await writeFile(path.join(output,'result.json'),JSON.stringify(report,null,2));
 console.log(output,report.passed,report.failure||'',report.errors.slice(0,1));
}
