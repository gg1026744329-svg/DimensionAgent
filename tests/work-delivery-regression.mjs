import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {startNative, until} from './archive-export-api.mjs';

const [exe, ui, output] = process.argv.slice(2);
await mkdir(path.join(output, 'temp'), {recursive:true});
let app, serial = 0, releaseIndependent, pairMode='';
const gate = new Promise(resolve => { releaseIndependent = resolve; });
let independentStarted = false;
const failures = [];
const server = http.createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const part of req) raw += part;
    const messages = JSON.parse(raw).messages;
    const lastUser = messages.filter(m => m.role === 'user').at(-1).content;
    const last = messages.at(-1);
    let name, args, answer;
    if(lastUser==='请读取 `audit.txt` 和 `batch.txt`，核对两个批次号，只返回文本。'){
      const n=messages.filter(m=>m.role==='tool').length;
      if(n===0 && pairMode==='list'){name='list_files';args={scope:'project'};}
      else if((n===0 && pairMode!=='list') || (n===1 && (pairMode==='both' || (pairMode==='repair' &&
        messages.some(m=>m.role==='system' && m.content.includes('还缺少该文件的内容读取回执：batch.txt')))))) {
        name='read_file';args={scope:'project',path:n===0?'audit.txt':'batch.txt'};
      }else answer='LOT-475 / LOT-932';
    } else if (lastUser.startsWith('RECEIPT ')) {
      if(last.role==='user'){name='read_file';args={scope:'project',path:'audit.txt'};}
      else {assert(last.content.includes('LOT-475'));answer='LOT-475';}
    } else if (lastUser.startsWith('FORMAT ')) {
      answer='OK';
    } else if (lastUser === 'INDEPENDENT 只返回文本') {
      independentStarted = true; await gate; answer = 'independent done';
    } else if (lastUser.includes('LIST')) {
      if (last.role === 'user') {name='list_files';args={};} else answer='已完成';
    } else if (lastUser.includes('SECOND')) {
      if (last.role === 'user') {name='task_finish';args={summary:'second 已交付'};}
      else {assert.equal(JSON.parse(last.content).error,true);answer='缺少新文件';}
    } else if (last.role === 'user') {
      name='write_file'; args={path:'first.txt',content:'first'};
    } else if (messages.filter(m=>m.role==='tool').length === 1) {
      name='verify_file'; args={path:'first.txt',expected:'first'};
    } else {name='task_finish';args={summary:'first 已交付',evidenceCallIds:[last.tool_call_id]};}
    const delta=name?{tool_calls:[{index:0,id:'test-'+(++serial),type:'function',function:{name,arguments:JSON.stringify(args)}}]}:{content:answer};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:name?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  } catch (error) {failures.push(error.message);res.writeHead(500);res.end('fixture failed');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try {
  app=await startNative({label:'work',executable:exe,ui,data:path.join(output,'data'),output});
  for(const id of ['lead','worker']){
    await app.api('/api/dimension/bots',{id,name:id,persona:'fixture'});
    await app.api('/api/dimension/bots/'+id+'/roster',{mode:'work',present:true},'PATCH');
    await app.api('/api/dimension/work/settings',{botId:id,cliEngine:'builtin',projectCwd:output},'PATCH');
  }
  await app.api('/api/providers',{name:'fixture',entry:{kind:'openai-chat-compat',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',spec:{model:'mock'},secret:{kind:'literal',value:'synthetic'}}});
  await app.api('/api/providers/fixture/activate',{});
  const group=(await app.api('/api/dimension/groups',{name:'test',ownerId:'lead',members:['lead','worker']})).group.id;
  await app.api('/api/dimension/groups/'+group+'/roster',{mode:'work',present:true},'POST');
  const submit=async(text,botId='lead',groupId='')=>(await app.api('/api/dimension/work/runs',{text,botId,groupId,requestId:'test-'+(++serial)})).run.id;
  const read=id=>app.api('/api/dimension/work/runs/'+id);
  const done=id=>until(async()=>{const r=await read(id);return r.terminal&&!r.executing&&r},'finished '+id,20000);
  for(const [request,expected] of [
    ['先修改 README.md，最后只返回文本 OK。','failed'],
    ['不要创建文件，请运行测试，结果里直接给结论。','interrupted'],
    ['读取 audit.txt，结果里直接告诉我批次号。','failed'],
    ['不要创建文件，写一段通知，结果里直接给正文。','completed']
  ]){
    const record=await done(await submit('FORMAT '+request));
    assert.equal(record.status,expected,request);
    if(expected==='failed') assert.match(record.error,/unverified_text_completion/);
    if(expected==='interrupted'){
      assert.equal(record.error,'unresolved_acceptance_check: missing project checks [{"id":"test","testSuite":true}]');
      assert(!record.answer);
      const dir=path.join(output,'data','work-runs','runs',record.id);
      const state=JSON.parse(await readFile(path.join(dir,'snapshot.json'),'utf8'));
      assert(!state.response);assert.deepEqual(state.tools,[]);
      const events=[];
      for(const name of await readdir(path.join(dir,'events')))if(name.endsWith('.jsonl'))
        events.push(...(await readFile(path.join(dir,'events',name),'utf8')).trim().split('\n').map(line=>JSON.parse(line)));
      assert.equal(events.filter(e=>e.type==='model_retry'&&e.data.reason==='missing_project_checks').length,1);
    }
  }
  await writeFile(path.join(output,'audit.txt'),'LOT-475\n');
  await writeFile(path.join(output,'batch.txt'),'LOT-932\n');
  const outcomes={}, reads={};
  for(pairMode of ['list','one','both','repair']){
    const record=await done(await submit('请读取 `audit.txt` 和 `batch.txt`，核对两个批次号，只返回文本。'));
    outcomes[pairMode]=record.status;
    const dir=path.join(output,'data','work-runs','runs',record.id,'events');
    const events=[];
    for(const name of await readdir(dir)) if(name.endsWith('.jsonl'))
      events.push(...(await readFile(path.join(dir,name),'utf8')).trim().split('\n').map(line=>JSON.parse(line)));
    reads[pairMode]=events.filter(e=>e.type==='tool_started' && e.data.willExecute && e.data.call.name==='read_file').length;
    if(pairMode==='repair') assert(events.some(e=>e.type==='model_retry' && e.data.path==='batch.txt'));
  }
  await writeFile(path.join(output,'pair-results.json'),JSON.stringify({outcomes,reads},null,2));
  assert.deepEqual(outcomes,{list:'failed',one:'failed',both:'completed',repair:'completed'});
  assert.deepEqual(reads,{list:0,one:1,both:2,repair:2});
  const checked=await done(await submit('RECEIPT 不要创建文件。读取 audit.txt，结果里直接告诉我批次号。'));
  assert.equal(checked.status,'completed',checked.error);
  assert.equal(checked.answer,'LOT-475');
  console.log('PASS mixed edit, command and read requests reject bare replies; inline copy and an evidenced file lookup complete');
  assert.equal((await done(await submit('LIST 创建 report.txt'))).status,'failed');
  const id=await submit('创建 first.txt');
  const finished = await done(id);
  assert.equal(finished.status,'completed');
  const product = path.join(finished.workspace.task, 'deliverables', 'cli');
  await mkdir(product, {recursive:true});
  await writeFile(path.join(product, '复核.py'), 'print("exported terminal file")');
  const files = await app.api('/api/dimension/work/tasks/'+id+'/artifacts');
  const script = files.files.find(file => file.relativePath === 'cli/复核.py' && file.available);
  assert(script);
  const preview = await fetch(app.origin+script.url);
  assert.equal(preview.status, 200);
  assert.equal(await preview.text(), 'print("exported terminal file")');
  const zip = await fetch(app.origin+'/api/dimension/work/runs/'+id+'/deliverables.zip');
  assert.equal(zip.status, 200);
  assert(Buffer.from(await zip.arrayBuffer()).includes(Buffer.from('cli/复核.py')));
  await app.api('/api/dimension/work/runs/'+id+'/resume',{requestId:'continue',text:'SECOND 创建 second.txt'});
  assert.equal((await done(id)).status,'failed');
  const legacy = await app.response('/api/dimension/work/runs', {
    botId:'lead', groupId:group, text:'GROUP INVALID 派单', requestId:'legacy-group'
  });
  assert.equal(legacy.status, 400);
  assert.match(legacy.value.error, /历史群 Work 仍保留只读查阅/);
  const other=await submit('INDEPENDENT 只返回文本','worker');
  await until(()=>independentStarted,'independent fixture');
  const solo=await submit('创建 first.txt','lead');
  assert.equal((await done(solo)).status,'completed');
  assert.equal((await read(other)).status,'running');
  releaseIndependent();
  assert.equal((await done(other)).status,'completed');
  assert.deepEqual(failures,[]);
  console.log('PASS file delivery, resumed evidence, complete ZIP, read-only legacy group and independent solo runs');
} finally {releaseIndependent();await app?.stop();server.close();}
