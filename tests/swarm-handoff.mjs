import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
const output = process.argv[2];
assert(output && path.isAbsolute(output), 'Pass an absolute fixture output directory');
const executable = process.argv[3] ?? path.resolve(import.meta.dirname, '../build/DImensionagent-native.exe');
const ui = path.resolve(import.meta.dirname, '../ui');
const root=await mkdtemp(path.join(output,'handoff-')),project=path.join(root,'repo');
await mkdir(project);await mkdir(path.join(root,'temp'));
let recruited=false,release;const gate=new Promise(r=>release=r);
const counts=new Map;
let recovering=false,requestedPage=false,restored=false;
const recovered=new Set();
function call(name,args,i){return {tool_calls:[{index:0,id:'step_'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}]};}
const model=http.createServer(async(req,res)=>{
 let raw='';for await(const x of req)raw+=x;
 const b=JSON.parse(raw),names=(b.tools||[]).map(t=>t.function.name);
 let delta={content:'done'};
 if(names.includes('subagent')&&names.includes('Ratkin')){
  if(recovering){
   let args={action:'history'};
   if(requestedPage){
    const raw=b.messages.filter(m=>m.role==='tool').at(-1)?.content;
    const wrapper=JSON.parse(raw);
    const page=typeof wrapper.result==='string'?JSON.parse(wrapper.result):wrapper;
    for(const h of page.handoffs)recovered.add(h.handoff.outcome);
    if(page.has_more)args={action:'history',after_seq:page.next_after_seq,through_seq:page.through_seq};
    else {restored=true;args=null;}
   }
   requestedPage=true;
   if(args)delta=call('Ratkin',args,'hist'+(args.after_seq||0));
  }else if(!recruited){recruited=true;delta=call('Ratkin',{action:'add',name:'member',mode:'worker',tasks:['CASE_EMPTY','CASE_WRITE','CASE_CHECK','CASE_BUDGET']},'recruit');}
  else await gate;
 }else{
  const msgs=JSON.stringify(b.messages.filter(m=>m.role==='user'));
  const kind=msgs.match(/CASE_(EMPTY|WRITE|CHECK|BUDGET)/)?.[1];
  const n=counts.get(kind)||0;counts.set(kind,n+1);
  if(msgs.includes('RESUME_NOW'))delta={content:'resumed existing member'};
  else if(kind==='EMPTY')delta={content:' '};
  else if(n===0&&['CHECK','WRITE'].includes(kind))delta=call('write_file',{scope:'project',path:kind+'.txt',content:'ok'},kind+n);
  else if(n===1&&kind==='CHECK')delta=call('verify_file',{scope:'project',path:'CHECK.txt',expected:'ok'},kind+n);
  else if(kind==='BUDGET'&&names.length)delta=call('list_files',{scope:'project',path:'.'},n);
 }
 res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
});
await new Promise(r=>model.listen(0,'127.0.0.1',r));
let app;
try{
 app=await startNative({label:'handoff',executable,ui,output:root,data:path.join(root,'data')});
 const api=app.api;
 await api('/api/providers',{name:'fixture',entry:{kind:'openai-chat-compat',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',spec:{model:'mock'},secret:{kind:'literal',value:'test'}}});await api('/api/providers/fixture/activate',{});
 await api('/api/dimension/bots',{id:'lead',name:'lead',mode:'work',persona:'fixture'});
 await api('/api/dimension/work/settings',{botId:'lead',projectCwd:project,workspaceMode:'windows_native',approvalMode:'full',cliEngine:'builtin'},'PATCH');
 const run=(await api('/api/dimension/work/runs',{botId:'lead',text:'test swarm',projectCwd:project})).run.id;
 const url='/api/dimension/work/runs/'+run+'/subagents';
 const members=await until(async()=>{const a=(await api(url)).subagents;return a.length===4&&a.every(x=>x.handoff?.outcome)&&a;},'four handoffs',25000);
 members.sort((a,b)=>a.rosterName.localeCompare(b.rosterName));console.log(members.map(x=>[x.rosterName,x.handoff.outcome]));
 assert.deepEqual(members.map(x=>x.handoff.outcome),['blocked','changes_pending_review','file_content_verified','needs_review']);
 assert.equal(members[3].handoff.budget_exhausted,true);
 assert.equal(members[3].handoff.receipts.length,8);
 await api(url+'/'+members[3].agentId+'/input',{message:'RESUME_NOW'});
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===members[3].agentId);return m.handoff?.turn===2&&m.text.includes('resumed existing member')&&!m.handoff.budget_exhausted;},'resume');
 release();
 await app.stop();
 recovering=true;
 app=await startNative({label:'restart',executable,ui,output:root,data:path.join(root,'data')});
 await app.api('/api/dimension/work/runs/'+run+'/resume',{requestId:'restart-review',text:'recover prior handoffs'});
 await until(()=>restored,'history after restart',30000);
 assert.deepEqual([...recovered].sort(),['blocked','changes_pending_review','file_content_verified','needs_review'].sort());
 console.log('PASS four outcomes, same-member continuation and persisted handoffs after restart');
}finally{release();await app?.stop();model.closeAllConnections();model.close();}
