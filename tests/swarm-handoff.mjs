import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {mkdir,mkdtemp,readFile,writeFile,rename} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';
const output = process.argv[2];
assert(output && path.isAbsolute(output), 'Pass an absolute fixture output directory');
const executable = process.argv[3] ?? path.resolve(import.meta.dirname, '../build/DImensionagent-native.exe');
const ui = process.argv[4] ?? path.resolve(import.meta.dirname, '../ui');
const root=await mkdtemp(path.join(output,'handoff-')),project=path.join(root,'repo');
await mkdir(project);await mkdir(path.join(root,'temp'));
let recruited=false,release;const gate=new Promise(r=>release=r);
const counts=new Map;
let recovering=false,requestedPage=false,restored=false;
let failedReceiptRestored=false;
const overflow=process.argv.includes('--overflow');
let injectProviderFailure=false, inspections=0, extraWrites=0;
let interruptCase=false, editObserved=false, interruptedReceiptRestored=false;
let issuedPreInterruptWrites=0, preservedToolResult;
let finishOldRequest;
const pendingRequest=new Promise(resolve=>{finishOldRequest=resolve;});
let overlap=false, statusRequested=false, statusRows, historicShared, historicMoved;
let allowStatus;
const statusGate=new Promise(resolve=>{allowStatus=resolve;});
const sequence={WRITE:0,CHECK:0}, collisions=[];
let twoReads, firstWrite;
const bothRead=new Promise(resolve=>{twoReads=resolve;});
const committed=new Promise(resolve=>{firstWrite=resolve;});
const longFile='a'.repeat(15999)+'🐭'+'b'.repeat(4600)+'\n尾部待修改\n';
let paging=false,pageStep=0,cursor,firstPage,wholeWriteRejected=false,stalePageRejected=false,pagesMatch=false;
const recovered=new Set();
const versionStart='\ufeffnote=甲\r\nstate=0\r\n',versionNext=versionStart.replace('0','1');
const versionExternal=versionNext.replace('甲','乙'),versionFinal=versionExternal.replace('1','2');
const sha=s=>createHash('sha256').update(s).digest('hex');
let checkingVersions=false,versionStep=0;
const versions={};
let indexing=false,indexStep=0;
const directory={};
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
    for(const h of page.handoffs){
     recovered.add(h.handoff.outcome);
     if(h.handoff.receipts.some(r=>r.target==='CHECK.txt' && r.tool==='verify_file'))historicMoved=h.handoff;
     if(h.handoff.receipts.some(r=>r.target==='shared.txt' && r.tool==='verify_file'))historicShared=h.handoff;
     if(h.handoff.outcome==='interrupted' && h.handoff.turn===4)
      interruptedReceiptRestored ||= h.handoff.receipts?.filter(r=>r.tool==='write_file' && r.target==='before-interrupt.txt' && r.ok).length===1;
     if(h.handoff.outcome==='blocked' && h.handoff.turn===2)
      failedReceiptRestored ||= h.handoff.receipts?.some(r=>r.target==='partial.txt' && r.ok) ?? false;
    }
    if(page.has_more)args={action:'history',after_seq:page.next_after_seq,through_seq:page.through_seq};
    else {restored=true;args=null;}
   }
   requestedPage=true;
   if(args)delta=call('Ratkin',args,'hist'+(args.after_seq||0));
  }else if(!recruited){recruited=true;delta=call('Ratkin',{action:'add',name:'member',mode:'worker',tasks:['CASE_EMPTY','CASE_WRITE','CASE_CHECK','CASE_BUDGET']},'recruit');}
  else if(!statusRequested){
   await statusGate;statusRequested=true;
   delta=call('Ratkin',{action:overflow?'wait':'status'},'cross-check');
  }else{
   const wrapper=JSON.parse(b.messages.filter(m=>m.role==='tool').at(-1).content);
   statusRows=(typeof wrapper.result==='string'?JSON.parse(wrapper.result):wrapper).roster;
   await gate;
  }
 }else{
  const msgs=JSON.stringify(b.messages.filter(m=>m.role==='user'));
  const kind=msgs.match(/CASE_(EMPTY|WRITE|CHECK|BUDGET)/)?.[1];
  const n=counts.get(kind)||0;counts.set(kind,n+1);
  if(indexing && kind==='WRITE'){
   const current=String(b.messages.at(-1)?.content);
   const list=(id,options={})=>call('list_files',{scope:'project',path:'.',...options},id);
   switch(indexStep++){
   case 0:
    directory.param=b.tools.find(t=>t.function.name==='list_files').function.parameters.properties.allEntries;
    delta=list('before-reading');break;
   case 1:
    directory.before=current;
    delta=call('read_file',{scope:'project',path:'编译 说明.md'},'read-entry');break;
   case 2:
    directory.entry=current;
    delta=list('related');break;
   case 3:
    directory.related=current;
    delta=list('other-directory',{path:'specs'});break;
   case 4:
    directory.other=current;
    delta=list('complete',{allEntries:true});break;
   case 5:
    directory.complete=current;
    delta=call('read_file',{scope:'project',path:'settings.json'},'explicit-read');break;
   case 6:
    directory.explicitRead=current;
    delta=list('after-read',{path:'.\\'});break;
   case 7:
    directory.afterRead=current;
    delta={content:'focused listing checked'};break;
   case 8:
    delta=list('fresh-turn');break;
   default:
    directory.reset=current;
    delta={content:'full listing checked'};
   }
  }else if(checkingVersions && kind==='WRITE'){
   const file={path:'versions.txt',scope:'project'};
   const text=String(b.messages.at(-1)?.content);
   const edit=(id,expectedSha256,target='state=1',replacement='state=2')=>
     call('edit_file',{...file,target,replacement,expectedSha256},id);
   switch(versionStep++){
   case 0:{
    const spec=b.tools.find(t=>t.function.name==='edit_file').function;
    versions.hint=spec.description;
    versions.param=spec.parameters.properties.expectedSha256.description;
    delta=call('read_file',file,'versions-read');break;
   }
   case 1:
    versions.read=text;
    delta=edit('versions-upper',sha(versionStart).toUpperCase(),'state=0','state=1');break;
   case 2:
    versions.upper=await readFile(path.join(project,file.path),'utf8');
    await writeFile(path.join(project,file.path),versionExternal);
    // Knowing a newer digest does not mean this worker has reread the file.
    delta=edit('versions-override',sha(versionExternal));break;
   case 3:
    versions.override=text;
    versions.untouched=await readFile(path.join(project,file.path),'utf8');
    delta=edit('versions-implicit');break;
   case 4:
    versions.conflict=text;
    delta=call('read_file',file,'versions-reload');break;
   case 5:
    versions.reread=text;
    delta=edit('versions-short','1234');break;
   case 6:
    versions.bad=text;
    delta=edit('versions-merge');break;
   default: delta={content:'checked version handling'};
   }
  }else if(paging && kind==='WRITE'){
   const file={path:'long.txt',scope:'project'};
   const result=String(b.messages.at(-1)?.content);
   const header=result.match(/^\[read_file offset=0 nextOffset=(\d+) sha256=([a-f0-9]{64})\]\n/);
   switch(pageStep++){
   case 0: delta=call('read_file',file,'first-page');break;
   case 1:
    if(!header){delta={content:'no paging cursor'};break;}
    cursor={offset:Number(header[1]),expectedSha256:header[2]};
    delta=call('write_file',{...file,content:'incomplete'},'unsafe-full-write');break;
   case 2:
    wholeWriteRejected=result.includes('部分内容');
    await writeFile(path.join(project,'long.txt'),longFile+'external\n');
    delta=call('read_file',{...file,...cursor},'stale-page');break;
   case 3:
    stalePageRejected=result.includes('已改变');
    delta=call('read_file',file,'fresh-page');break;
   case 4:
    if(!header){delta={content:'missing fresh cursor'};break;}
    firstPage=result.slice(header[0].length);
    delta=call('read_file',{...file,offset:Number(header[1]),expectedSha256:header[2]},'next-page');break;
   case 5:
    pagesMatch=firstPage+result.slice(result.indexOf('\n')+1)===longFile+'external\n';
    delta=call('edit_file',{...file,target:'尾部待修改',replacement:'尾部已修改'},'edit-tail');break;
   default: delta={content:'paging complete'};
   }
  }else if(overlap && ['WRITE','CHECK'].includes(kind)){
   const step=sequence[kind]++;
   const toolText=String(b.messages.at(-1)?.content);
   const file={scope:'project',path:'shared.txt'};
   if(!step)delta=call('read_file',file,kind+'read');
   else if(step===1){
    if(sequence.WRITE>=2 && sequence.CHECK>=2)twoReads();
    await bothRead;
    if(kind==='CHECK')await committed;
    delta=call('write_file',{...file,content:kind==='WRITE'?'left=1 right=0':'left=0 right=2'},kind+'save');
   }else if(kind==='WRITE' && step===2)delta=call('verify_file',{...file,expected:'left=1 right=0'},'first-verify');
   else if(kind==='WRITE'){firstWrite();delta={content:'first writer done'};}
   else if(step===2){
    collisions.push(toolText);
    delta=call('edit_file',{...file,target:'right=0',replacement:'right=2'},'stale-edit');
   }else if(step===3){
    collisions.push(toolText);
    delta=call('read_file',file,'reread');
   }else if(step===4 && toolText.includes('left=1 right=0')){
    delta=call('write_file',{...file,content:'left=1 right=2'},'merge');
   }else delta={content:'second writer done'};
  }else if(interruptCase && kind==='WRITE'){
   if(b.messages.at(-1)?.role==='tool'){
    preservedToolResult=b.messages.at(-1).content;
    editObserved=true;
    await pendingRequest;
    delta={content:'superseded'};
   }else{
    ++issuedPreInterruptWrites;
    delta=call('write_file',{scope:'project',path:'before-interrupt.txt',content:'saved before interrupt'},'before-interrupt');
   }
  }else if(injectProviderFailure && kind==='WRITE'){
   if(overflow && extraWrites<9){
    const file='extra-'+(++extraWrites)+'.txt';
    delta=call('write_file',{scope:'project',path:file,content:file},'extra'+extraWrites);
   }else if(overflow && extraWrites===9){
    extraWrites++;
    delta=call('write_file',{scope:'project',path:'partial.txt',content:'saved before failure'},'partial');
   }else if(b.messages.at(-1)?.role==='tool'){
    if(!overflow && inspections<9)delta=call('list_files',{scope:'project',path:['.','./','.\\'][inspections%3]},'inspect'+(++inspections));
    else {
    res.writeHead(400,{'content-type':'application/json'});
    return res.end(JSON.stringify({error:{message:'fixture provider rejected continuation'}}));
    }
   }
   else delta=call('write_file',{scope:'project',path:'partial.txt',content:'saved before failure'},'partial');
  }
  else if(kind==='WRITE' && msgs.includes('RESUME_NOW after interrupt')){
   const receipts=b.messages.filter(m=>m.role==='tool' && m.tool_call_id==='step_before-interrupt');
   delta={content:receipts.length===1 && receipts[0].content===preservedToolResult?'continued from write receipt':'missing write receipt'};
  }
  else if(msgs.includes('RESUME_NOW'))delta={content:'resumed existing member'};
  else if(kind==='EMPTY')delta={content:' '};
  else if(n===0&&['CHECK','WRITE'].includes(kind))delta=call('write_file',{scope:'project',path:kind+'.txt',content:'ok'},kind+n);
  else if(n===1&&kind==='CHECK')delta=call('verify_file',{scope:'project',path:'CHECK.txt',expected:'ok'},kind+n);
  else if(kind==='BUDGET'&&names.length)delta=call('list_files',{scope:'project',path:['.','./','.\\','..'][n%4]},n);
 }
 res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
});
await new Promise(r=>model.listen(0,'127.0.0.1',r));
let app, browser;
try{
 app=await startNative({label:'handoff',executable,ui,output:root,data:path.join(root,'data')});
 const api=app.api;
 await api('/api/providers',{name:'fixture',entry:{kind:'openai-chat-compat',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',spec:{model:'mock'},secret:{kind:'literal',value:'test'}}});await api('/api/providers/fixture/activate',{});
 await api('/api/dimension/bots',{id:'lead',name:'lead',mode:'work',persona:'fixture'});
 await api('/api/dimension/work/settings',{botId:'lead',projectCwd:project,workspaceMode:'windows_native',approvalMode:'full',cliEngine:'builtin'},'PATCH');
 await api('/api/dimension/work-models',{pool:[{providerId:'fixture',model:'mock'}]},'PUT');
 const run=(await api('/api/dimension/work/runs',{botId:'lead',text:'test swarm',projectCwd:project})).run.id;
 const url='/api/dimension/work/runs/'+run+'/subagents';
 const members=await until(async()=>{const a=(await api(url)).subagents;return a.length===4&&a.every(x=>x.handoff?.outcome)&&a;},'four handoffs',25000);
 members.sort((a,b)=>a.rosterName.localeCompare(b.rosterName));console.log(members.map(x=>[x.rosterName,x.handoff.outcome]));
 assert.deepEqual(members.map(x=>x.handoff.outcome),['blocked','changes_pending_review','file_content_verified','needs_review']);
 assert.equal(members[3].handoff.budget_exhausted,true);
 assert.equal(members[3].handoff.receipts.length,8);
 const listings = members[3].handoff.receipts;
 assert.deepEqual(new Set(listings.map(r => r.target)), new Set(['.','./','.\\','..']));
 assert(listings.every(r => r.tool === 'list_files' && r.ok === (r.target !== '..')));
 if (process.argv[4]) {
  browser = await startBrowser({output:root,processes:[]},app.origin);
  await browser.click('#brandModeBtn');
  await browser.click('[data-brand-target=work]');
  await browser.click(`#workRosterHost [data-run-id="${run}"] .wrt-thread-btn`);
  await browser.click(`.wrs-subagent-card[data-subagent-id="${members[0].agentId}"]`);
  const shows = text => browser.evaluate(`document.querySelector('.wb-sub-result-md')?.innerText.includes(${JSON.stringify(text)})`);
  await until(() => shows('缺少成员结论'), 'blocked handoff visible in member thread');
  await until(()=>browser.evaluate("!!document.querySelector('.wb-sub-repair-draft') && document.querySelector('.wrs-member-summary')?.textContent.includes('2 项需核对')"),'blocked and exhausted waiting members flagged');
  await browser.screenshot('blocked-member');
  await browser.click(`button[data-subagent-id="${members[2].agentId}"]`);
  await until(() => shows('指定文件内容已核验'), 'verified handoff visible in member thread');
  const stateUrl=url+'/'+members[2].agentId+'/file-state?turn=';
  await assert.rejects(api(stateUrl+'0'));
  await assert.rejects(api(stateUrl+'999'));
  assert.equal((await api(stateUrl+'1')).state,'matches');
  await browser.click('.wb-file-check');
  await until(()=>browser.evaluate("document.querySelector('.wb-member-file-check')?.dataset.state==='matches'"),'check file after verification');
  await browser.screenshot('verified-member');
  const checked=path.join(project,'CHECK.txt');
  await writeFile(checked,'modified by another editor');
  await browser.click('.wb-file-check');
  await until(()=>browser.evaluate("document.querySelector('.wb-member-file-check')?.dataset.state==='changed'"),'detect changed file');
  assert(await shows('指定文件内容已核验'));
  assert.equal(await readFile(checked,'utf8'),'modified by another editor');
  await browser.screenshot('changed-file');
  await rename(checked,checked+'.bak');
  assert.equal((await api(stateUrl+'1')).state,'unavailable');
  await rename(checked+'.bak',checked);
  await writeFile(checked,'ok');
  console.log('PASS current file state, invalid turns, historical receipt and disk preservation');
 }
 await api(url+'/'+members[3].agentId+'/input',{message:'RESUME_NOW'});
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===members[3].agentId);return m.handoff?.turn===2&&m.text.includes('resumed existing member')&&!m.handoff.budget_exhausted;},'resume');
 injectProviderFailure=true;
 await api(url+'/'+members[1].agentId+'/input',{message:'CASE_CRASH'});
 const failed=await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===members[1].agentId);return m.handoff?.turn===2 && m.handoff.outcome==='blocked' && m;},'provider failure after edit');
 assert.equal(await readFile(path.join(project,'partial.txt'),'utf8'),'saved before failure');
 assert.equal(await readFile(path.join(project,'CHECK.txt'),'utf8'),'ok');
 assert(failed.handoff.receipts?.some(r=>r.tool==='write_file' && r.target==='partial.txt' && r.ok),'Failed member handoff must include the successful edit receipt');
 assert.equal(inspections,overflow?0:9);
 if(overflow){
  for(let i=1;i<=9;i++)assert.equal(await readFile(path.join(project,'extra-'+i+'.txt'),'utf8'),'extra-'+i+'.txt');
  assert(failed.text.includes('部分写入或命令记录已省略'));
 }
 assert.equal(failed.handoff.receipts.length,8);
 assert.equal(failed.handoff.omitted_receipts,2);
 assert.equal(failed.handoff.omitted_possible_effects,overflow?2:0);
 assert.equal(failed.handoff.next_action,'verify_effects_before_retry');
 assert(failed.text.includes('partial.txt') && failed.text.includes('本轮执行失败'));
 if(browser){
  await browser.click(`button[data-subagent-id="${members[1].agentId}"]`);
  await until(()=>browser.evaluate("document.querySelector('.wb-sub-result-md')?.innerText.includes('partial.txt')"),'failed member shows partial edit');
  if(overflow)await until(()=>browser.evaluate("document.querySelector('.wb-sub-omitted')?.innerText.includes('省略了 2 条')"),'omitted effects warning visible');
  if(overflow)await browser.evaluate("document.querySelector('.wb-sub-omitted').scrollIntoView({block:'center'})");
  await browser.screenshot('failed-after-edit');
  await browser.stop();browser=null;
 }
 injectProviderFailure=false;
 await api(url+'/'+failed.agentId+'/input',{message:'RESUME_NOW'});
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===failed.agentId);return m.handoff?.turn===3 && m.text.includes('resumed existing member');},'resume failed member');
 interruptCase=true;
 await api(url+'/'+failed.agentId+'/input',{message:'Save intermediate work'});
 await until(()=>editObserved,'model received completed write');
 interruptCase=false;
 await api(url+'/'+failed.agentId+'/input',{message:'RESUME_NOW after interrupt',interrupt:true});
 finishOldRequest();
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===failed.agentId);return m.handoff?.turn===5 && m.text.includes('continued from write receipt');},'new instruction receives the original tool result');
 assert.equal(issuedPreInterruptWrites,1);
 assert.equal(await readFile(path.join(project,'before-interrupt.txt'),'utf8'),'saved before interrupt');
 await writeFile(path.join(project,'shared.txt'),'left=0 right=0');
 overlap=true;
 await Promise.all([members[1],members[2]].map(m=>api(url+'/'+m.agentId+'/input',{message:'Update shared file'})));
 await until(async()=>{const rows=(await api(url)).subagents;return rows.some(m=>m.text.includes('first writer done')) && rows.some(m=>m.text.includes('second writer done'));},'both editors returned');
 overlap=false;
 assert.equal(collisions.length,2);
 assert(collisions.every(text=>text.includes('并发冲突')),'Stale whole-file and block edits both require rereading');
 assert.equal(await readFile(path.join(project,'shared.txt'),'utf8'),'left=1 right=2');
 console.log('PASS two members read one version; stale whole-file and block edits rejected; reread and merge preserved both changes');
 allowStatus();
 await until(()=>statusRows,'coordinator queried live receipts');
 const shared=statusRows.filter(m=>m.handoff?.receipts.some(r=>r.target==='shared.txt'));
 assert.equal(shared.length,2);
 const first=shared.find(m=>m.handoff.receipts.some(r=>r.tool==='verify_file')).handoff;
 assert.equal(first.outcome,'file_content_verified');
 assert.equal(first.file_state,'changed','same-size concurrent edit must invalidate the first verification');
 assert.equal(first.next_action,'recheck_changed_files');
 assert.equal(first.receipts.find(r=>r.tool==='verify_file').file_state,'changed');
 assert.equal(first.receipts.find(r=>r.tool==='write_file').file_state,'superseded');
 assert.equal(shared.find(m=>m.handoff!==first).handoff.file_state,'matches');
 await writeFile(path.join(project,'long.txt'),longFile);
 paging=true;
 await api(url+'/'+failed.agentId+'/input',{message:'inspect long source'});
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===failed.agentId);return m.handoff?.turn===7;},'paged read finished');
 paging=false;
 assert(wholeWriteRejected && stalePageRejected && pagesMatch,'Pages must reconstruct exact source, reject partial overwrite, and detect an external change');
 assert.equal(await readFile(path.join(project,'long.txt'),'utf8'),longFile.replace('尾部待修改','尾部已修改')+'external\n');
 console.log('PASS paged source reached the tail, preserved UTF-8 and external edits, and rejected a partial full-file overwrite');
 await writeFile(path.join(project,'versions.txt'),versionStart);
 checkingVersions=true;
 await api(url+'/'+failed.agentId+'/input',{message:'check local version tracking'});
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===failed.agentId);return m.handoff?.turn===8;},'version tracking');
 checkingVersions=false;
 versions.final=await readFile(path.join(project,'versions.txt'),'utf8');
 await writeFile(path.join(root,'versions.json'),JSON.stringify(versions,null,2));
 assert.equal(versions.read,versionStart);
 assert.equal(versions.upper,versionNext,'an uppercase SHA-256 identifies the same bytes');
 assert.equal(versions.untouched,versionExternal,'explicit hash must not bypass a stale read');
 assert.match(versions.override,/最近.*读取|最近.*读到/);
 assert.match(versions.conflict,/并发冲突/);
 assert.equal(versions.reread,versionExternal);
 assert.match(versions.bad,/expectedSha256.*64/);
 assert.equal(versions.final,versionFinal);
 assert.match(versions.hint,/自动.*版本/);
 assert.match(versions.param,/省略/);
 console.log('PASS worker version pin, uppercase SHA-256, invalid digest, external edit and reread');
 const contents='参见 module.ts、配置“build flags.json”、依赖 ./info.txt。';
 await writeFile(path.join(project,'编译 说明.md'),contents);
 await mkdir(path.join(project,'specs'));
 for(const name of ['module.ts','build flags.json','info.txt','settings.json','说明.md','flags.json','specs/unlisted.txt'])
  await writeFile(path.join(project,name),name+' contents');
 indexing=true;
 await api(url+'/'+failed.agentId+'/input',{message:'请按“编译 说明.md”里点名的文件检查构建。'});
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===failed.agentId);return m.handoff?.turn===9;},'focused directory');
 await api(url+'/'+failed.agentId+'/input',{message:'列出整个工程目录。'});
 await until(async()=>{const m=(await api(url)).subagents.find(x=>x.agentId===failed.agentId);return m.handoff?.turn===10;},'fresh directory');
 indexing=false;
 await writeFile(path.join(root,'directory.json'),JSON.stringify(directory,null,2));
 assert.equal(directory.entry,contents);
 const names=text=>JSON.parse(text.split('\n')[0]).map(x=>x.name).sort();
 const related=['module.ts','build flags.json','info.txt','编译 说明.md','specs'].sort();
 assert.deepEqual(names(directory.related),related);
 assert.match(directory.related,/省略.*allEntries/);
 assert.deepEqual(names(directory.other),['unlisted.txt']);
 assert(directory.param?.type==='boolean'&&directory.param.description.includes('目录'));
 assert.deepEqual(names(directory.before),names(directory.complete));
 assert.deepEqual(names(directory.reset),names(directory.complete));
 for(const f of ['说明.md','flags.json','settings.json'])assert(names(directory.complete).includes(f));
 assert.equal(directory.explicitRead,'settings.json contents');
 assert.deepEqual(names(directory.afterRead),[...related,'settings.json'].sort());
 console.log('PASS scoped listing, quoted references, other directory, explicit full list, direct read and fresh turn');
 await rename(path.join(project,'CHECK.txt'),path.join(project,'moved.txt'));
 release();
 await app.stop();
 recovering=true;
 app=await startNative({label:'restart',executable,ui,output:root,data:path.join(root,'data')});
 await app.api('/api/dimension/work/runs/'+run+'/resume',{requestId:'restart-review',text:'recover prior handoffs'});
 await until(()=>restored,'history after restart',30000);
 assert.deepEqual([...recovered].sort(),['blocked','changes_pending_review','file_content_verified','interrupted','needs_review'].sort());
 assert.equal(historicMoved.file_state,'unavailable');
 assert.equal(historicMoved.next_action,'verify_effects_before_retry');
 assert.equal(historicShared.file_state,'changed');
 assert.equal(historicShared.next_action,'recheck_changed_files');
 assert(interruptedReceiptRestored,'Restarted coordinator sees the superseded turn’s completed write');
 assert(failedReceiptRestored,'Restarted coordinator sees the failed member’s completed edit');
 console.log('PASS failed and interrupted writes retained, queued follow-up received the original tool result, coordinator recovered both handoffs after restart');
} catch (error) {
 if (browser) {
  console.error(await browser.evaluate('document.body.innerText.slice(-2400)'));
  await browser.screenshot('handoff-failure');
 }
 throw error;
}finally{allowStatus();release();finishOldRequest();twoReads();firstWrite();await browser?.stop();await app?.stop();model.closeAllConnections();model.close();}
