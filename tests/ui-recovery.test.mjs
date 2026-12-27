// Run with node --test tests/ui-recovery.test.mjs. Use the shipped handlers with
// controlled transport timing; all file, clipboard and DOM state is in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../ui/' + name, import.meta.url), 'utf8').replace(/\r\n/g,'\n');
const app = source('app.js'), dock = source('work-artifacts-dock.js');
const theater = source('story-theater-v3.js'), work = source('work-session-ui.js');
const noop = () => {};

test('batch recovery uses only named first-turn obligations from the matching inactive worker',()=>{
  const files=vm.runInNewContext(section(dock,'function repairGroups','const DOCK_SVG_PATHS')+';batchRepairPlan');
  const m={agent_id:'a',turn:1,memberActivity:'no_tool'};
  const entry={kind:'swarm',source:'builtin',turnCount:1,runId:'r',
    prompt:'生成 shared.txt\n【你的专属负责分片】：\n生成 A.txt 和 b.txt。',
    handoff:{turn:1,outcome:'blocked',memberActivity:'no_tool',receipts:[],error:'写入 error.txt'}};
  const get=(patch={},row=m)=>Array.from(files('r',[row,row],new Map([['a',{...entry,...patch}]])).files);
  assert.deepEqual(get(),['A.txt','b.txt']);
  for(const patch of [{runId:'other'},{turnCount:2},{source:'external'},{kind:'other'},
    ...['只读检查','不要生成 a.txt','若有需求写入 a.txt','写入 sub/file.txt','生成 a.txt 和 ../b.txt'].map(prompt=>({prompt})),
    ...[{turn:2},{memberActivity:'wrote'},{receipts:[{}]},{omitted_possible_effects:1}].map(h=>({handoff:{...entry.handoff,...h}}))])
    assert.deepEqual(get(patch),[]);
  assert.deepEqual(get({},{...m,memberActivity:'possible_effect'}),[]);
});

test('partial batch scopes only the outstanding filenames and preserves sibling outputs',()=>{
  const plan=vm.runInNewContext(section(dock,'function repairGroups','const DOCK_SVG_PATHS')+';batchRepairPlan');
  const m={agent_id:'a',turn:1,memberActivity:'wrote'}, n={...m,agent_id:'b',memberActivity:'no_tool'};
  const proof={tool:'write_file',target:'Done.txt',ok:true,file_proof:{scope:'project',sha256:'a'.repeat(64)}};
  const entry={kind:'swarm',source:'builtin',runId:'r',turnCount:1,prompt:'生成 Done.txt、b.txt 和 c.txt。',
    handoff:{turn:1,outcome:'blocked',memberActivity:'wrote',receipts:[proof]}};
  const sibling={...entry,prompt:'生成 DONE.txt 和 c.txt',handoff:{...entry.handoff,memberActivity:'no_tool',receipts:[]}};
  const get=(handoff={},other=sibling)=>JSON.parse(JSON.stringify(plan('r',[m,n],new Map([
    ['a',{...entry,handoff:{...entry.handoff,...handoff}}],['b',other]]))));
  assert.deepEqual(get(),{files:['b.txt','c.txt'],existing:['Done.txt'],scoped:true});
  const vague={...sibling,prompt:'处理分片'};
  assert.deepEqual(get({},vague),{files:['b.txt','c.txt'],existing:['Done.txt'],scoped:false});
  for(const receipts of [[],[proof,{tool:'terminal'}],[{...proof,ok:false}],[{...proof,target:'other.txt'}],
    [{...proof,file_proof:{scope:'task',sha256:'a'.repeat(64)}}],[{...proof,file_proof:{scope:'project',sha256:'a'}}]])
    assert.deepEqual(get({receipts},vague),{files:[],existing:[],scoped:false});
});

test('only exact Ratkin recovery drafts fold, including replay and read-only plans',()=>{
  const {make,parse}=vm.runInNewContext(section(work,'function batchRepairRequest','function renderBatchRepairCard')+
    ';({make:batchRepairRequest,parse:parseBatchRepairRequest})');
  const members=[{name:'鼠鼠-A',agent_id:'swarm_123_ab',turn:1},{name:'鼠鼠-B',agent_id:'swarm_321_cd',turn:12}];
  for(const plan of [{},{files:['甲.txt']},{files:['乙.txt'],existing:['甲.txt'],scoped:true},{scoped:true}]){
    const text=make(members,plan),result=parse(text);
    assert.equal(make(result.members,result),text);
    assert.equal(result.members[1].turn,12);
    for(const edited of [text+'\n另外请先备份。',text.replace('不重新派发','重新派发'),
        text.replace('"turn":1','"turn":2'),text.replace('每行参数','先预览每行参数'),text.slice(0,-1)])assert.equal(parse(edited),null);
  }
  assert.equal(parse('普通消息，含 agent_id=swarm_123_ab'),null);
  assert.equal(parse(make([],{})),null);
});

test('only named unverified files enter a create-only review draft',()=>{
  const draft=vm.runInNewContext(section(work,'function repairReviewDraft','function buildWorkErrorBanner')+';repairReviewDraft');
  const msg='【补做可写文件】["A.txt","b.txt"]\n【仅新建】保留已有成果';
  const prefix='missing_requested_artifact: verification does not cover ';
  const one=draft(msg,prefix+'a.txt');
  assert(one.startsWith('【补做可写文件】[]\n')&&one.includes('a.txt')&&!one.includes('b.txt'));
  assert(draft(msg,prefix+'["a.txt","b.txt"]').includes('b.txt'));
  for(const value of ['other.txt','../A.txt','a.txt\nerror','[]','["a.txt","x.txt"]'])
    assert.equal(draft(msg,prefix+value),'');
  assert.equal(draft(msg.split('\n')[0],prefix+'a.txt'),'');
  assert.equal(draft(msg,'abort'),'');
});

test('Hermes connection loss offers progress verification without overriding edit denial', async()=>{
  const {classifyWorkError}=await import('../ui/work-task-groups.js');
  for(const lead of ["custom didn't respond in time on any of 2 attempts","custom didn't answer after 3 attempts"]){
    const raw=lead+" — it looks temporarily unavailable.\nProvider said: peer closed connection";
    const problem=classifyWorkError(raw);
    assert.equal(problem.resumable,true);
    assert.equal(problem.detail,raw);
    assert.match(problem.continueText,/先核对/);
    assert.equal(classifyWorkError(raw,'failed',true).resumable,false);
  }
  assert.equal(classifyWorkError("test didn't answer after build").resumable,false);
});

test('model settings serialize per bot and submissions wait for both model and permission',async()=>{
  const env={workModelChanges:new Map(),workPermissionChanges:new Map()};
  const {queue,gate}=vm.runInNewContext(section(app,'function queueWorkModelChange','function saveWorkCliChoice')+
    section(app,'function permissionBeforeWork','async function writeApprovalMode')+
    ';({queue:queueWorkModelChange,gate:permissionBeforeWork})',env);
  const events=[];
  let release,allow;
  const first=queue('a',()=>new Promise(resolve=>{release=resolve;}));
  const second=queue('a',()=>events.push('new model'));
  env.workPermissionChanges.set('a',{pending:new Promise(resolve=>{allow=resolve;})});
  const submit=gate('a').then(()=>events.push('send'));
  assert.equal(gate('b'),null);
  await queue('b',()=>events.push('other bot'));
  release();
  await Promise.all([first,second]);
  assert.deepEqual(events,['other bot','new model']);
  allow();await submit;
  assert.equal(events.at(-1),'send');
  env.workPermissionChanges.clear();
  const failed=queue('a',()=>{throw Error('offline');});
  const held=gate('a');
  const retry=queue('a',()=>events.push('retry'));
  await assert.rejects(failed,/offline/);
  await assert.rejects(held,/模型设置保存失败/);
  await retry;
  assert.equal(gate('a'),null);
  assert.equal(events.at(-1),'retry');
});

test('Hermes reports actionable access errors without mistaking project failures for provider failures',async()=>{
  const {classifyWorkError}=await import('../ui/work-task-groups.js');
  const rejected="custom rejected your API key, so the model can't be reached.\r\n\r\nProvider said: ";
  for(const [detail,expected] of [
    [rejected+'HTTP 401: Invalid API key',/密钥/],
    [rejected+'HTTP 403: account subscription missing',/访问权限/],
    ["Model 'alpha' isn't available on custom.\n\nProvider said: HTTP 404: Model not found",/模型名称/],
    ['API error: HTTP 401: invalid_api_key',/密钥/],
    ['Error code: 403 - permission_denied',/访问权限/],
    ['HTTP 404: model_not_found',/模型名称/],
  ]){
    const info=classifyWorkError(detail,'failed');
    assert.match(info.message,expected);
    assert.equal(info.detail,detail);
    assert.equal(info.offerModelSwitch,true);
    assert.equal(info.resumable,true);
    assert.match(info.continueText,/测试回执/);
    assert.equal(classifyWorkError(detail,'failed',true).resumable,false);
    assert.equal(classifyWorkError(detail,'blocked').resumable,false);
  }
  for(const detail of ['build.js:401 failed','test failed on line 403','GET /docs returned HTTP 404',
    'HTTP 404: missing favicon','test forbidden extension','unit test failed\nProvider said: HTTP 401: invalid key',
    'assertion failed: api key missing at line 401','command failed: unauthorized']){
    const info=classifyWorkError(detail,'failed');
    assert(!info.offerModelSwitch,detail);
    assert.doesNotMatch(info.message,/模型服务|模型账户/,detail);
  }
});

test('native Work only offers model recovery for host diagnostic lines',async()=>{
  const {classifyWorkError,workReport}=await import('../ui/work-task-groups.js');
  for (const [raw,pattern] of [
    ['Model HTTP error 400',/请求/],['Model HTTP error 401',/密钥/],['Model HTTP error 402',/账单/],
    ['Model HTTP error 403',/权限/],['Model HTTP error 404',/模型/],['Model HTTP error 413',/过大/],
    ['Model HTTP error 422',/请求/],['Model HTTP error 429',/频率/],['Model HTTP error 502',/暂时/],
    ['Model HTTP error 522',/暂时/],['Model request timed out',/超时/],
    ['Model network error (WinHTTP 12152)',/连接/],
    ['Model network error (WinHTTP 12030)；服务端可能已收到生成请求，已停止自动重发',/没有自动重发/],
  ]) {
    const info=classifyWorkError(raw);
    assert.equal(info.detail,raw);
    assert.equal(info.offerModelSwitch,raw.startsWith('Model HTTP'));
    assert(info.resumable);
    assert.match(info.message,pattern);
    assert.match(info.continueText,/测试回执/);
    assert.equal(workReport(raw,'failed'),info.message);
    assert.equal(classifyWorkError(raw,'failed',true).resumable,false);
    assert.equal(classifyWorkError(raw,'blocked').resumable,false);
  }
  for(const detail of ['build.sh Model HTTP error 401','Model HTTP error 503 in test.txt',
    'Model HTTP error 400\nunexpected line','model failed 404','Model network error (WinHTTP NaN)']){
    const failure=classifyWorkError(detail);
    assert(!failure.offerModelSwitch && !failure.resumable);
  }
  const old=globalThis.DimI18n;
  try {
    globalThis.DimI18n={getLanguage:()=> 'en'};
    assert.match(classifyWorkError('Model HTTP error 403').message,/permissions/);
    assert.match(classifyWorkError('unresolved_acceptance_check: missing project checks [{"id":"unittest-2-of-5"}]').message,/unittest-2-of-5/);
  } finally { if(old)globalThis.DimI18n=old; else delete globalThis.DimI18n; }
});

test('billing interruption keeps evidence and never suggests waiting out a rate limit',async()=>{
  const {classifyWorkError}=await import('../ui/work-task-groups.js');
  for(const detail of ['Billing or credits exhausted: HTTP 402: Insufficient Balance','HTTP 402: insufficient_balance','余额不足']){
    const info=classifyWorkError(detail,'failed');
    assert.match(info.message,/余额不足/);
    assert.match(info.message,/充值后点「继续任务」/);
    assert.doesNotMatch(classifyWorkError(detail,'failed',true).message,/点「继续任务」/);
    assert.equal(info.offerModelSwitch,true);
    assert.equal(info.detail,detail);
    assert.match(info.continueText,/测试回执/);
    assert.equal(classifyWorkError(detail,'failed',true).resumable,false);
  }
  assert.match(classifyWorkError('HTTP 402 Payment Required','failed').message,/账单/);
  assert.match(classifyWorkError('HTTP 429 rate limit','failed').message,/频率/);
  assert.doesNotMatch(classifyWorkError('test failed at line 402','failed').message,/账单|余额不足/);
  assert(!classifyWorkError('test failed at line 402','failed').offerModelSwitch);
});

test('Ratkin repair drafts keep new deliverables and require a matching project write proof',()=>{
  const repair=vm.runInNewContext(section(dock,'function repairAssignment','const DOCK_SVG_PATHS')+';repairAssignment');
  const row={target:'late.txt',ok:true,tool:'write_file',file_proof:{scope:'project',sha256:'0'.repeat(64)}};
  const draft=(text,overrides={},turn=1)=>repair(text,{turn,receipts:[{...row,...overrides}]},1);
  const task='生成 late.txt 后核验当前内容。把结果写入 receipt.txt。';
  assert.equal(draft(task),'核对已有文件 late.txt 后核验当前内容。把结果写入 receipt.txt。');
  assert.match(draft('创建「late.txt」后再写到 x.txt'),/^核对已有文件/);
  assert.match(draft('create "late.txt" then write other.txt'),/^核对已有文件/);
  for(const text of ['生成 late.txt.bak','生成 late.txt 和 path/other.txt',
    '生成 path/late.txt','不要生成 late.txt','write late.txt and noextension','生成 late.txt新版'])
    assert.equal(draft(text),text);
  for(const bad of [{ok:false},{file_proof:null},{tool:'read_file'},{target:'tmp/late.txt'},
    {file_proof:{...row.file_proof,scope:'output'}}])assert.equal(draft(task,bad),task);
  assert.equal(draft(task,{},2),task);
  for (const target of ['目录/已有 文件.txt','已有 文件.txt']) {
    for (const name of [target,'“'+target+'”'])
      assert.equal(draft('生成 '+name+'，a.txt',{target}),'核对已有文件 '+name+'；生成 a.txt');
    assert.equal(draft('生成 '+target+'.bak',{target}),'生成 '+target+'.bak');
  }
  const boundary=vm.runInNewContext(section(dock,'function repairGroups','const DOCK_SVG_PATHS')+';repairWriteBoundary');
  const limit=(text)=>boundary(text,draft(text),{receipts:[row]});
  assert.match(limit('生成 late.txt，写入 receipt.txt，完成后读回'),/\["receipt.txt"\]/);
  const readonly=/【补做可写文件】\[\]\n本轮只读/;
  assert.match(limit('生成 late.txt，保留a.txt'),readonly);
  assert.match(limit('生成 late.txt，a.txt，dir/b.txt'),readonly);
  assert.match(limit('生成 late.txt 后写入 a.txt。'+'内容'.repeat(110)),readonly);
  assert.match(limit('生成 late.txt，写入 receipt.txt 和子目录/backup.txt。'),readonly);
  assert.match(boundary(task,task,{receipts:[{...row,tool:'read_file'}]}),readonly);
  const fresh=(text,extra={})=>boundary(text,text,{receipts:[],...extra});
  assert.match(fresh('读回 late.txt，写入 receipt.txt'),/【补做可写文件】\["receipt.txt"\]/);
  assert.match(fresh('生成 a.txt、b.txt'),/【补做可写文件】\["a.txt","b.txt"\]/);
  for(const text of ['禁止写入 a.txt','不得生成 a.txt','never write a.txt','生成 a.txt 和子目录/b.txt'])
    assert.match(fresh(text),readonly);
  for(const state of [{omitted_possible_effects:1},{omitted_receipts:1},{receipts:null},{receipts:[{...row,ok:false}]}])
    assert.match(fresh('生成 a.txt',state),readonly);
  assert.equal(fresh('调查项目配置并解释原因'),'');
  assert.equal(fresh('生成摘要并说明原因'),'');
  assert.equal(fresh('Write a brief summary'),'');
  assert.match(fresh('创建文件夹后写入子目录/报告.txt'),readonly);
  assert.match(limit(task),/【补做可写文件】\["receipt.txt"\]/);
  for (const text of ['生成 late.txt 后写入 a.txt 和 b.txt','生成 late.txt、a.txt 和 b.txt',
      '生成 a.txt、late.txt、b.txt','生成 a.txt、b.txt、late.txt','生成 late.txt 后写入 a.txt；再写入 b.txt',
      '生成 late.txt，a.txt，b.txt','生成 late.txt 和生成 a.txt，写入 b.txt','create late.txt, a.txt and b.txt','生成「late.txt」和「a.txt」与「b.txt」']) {
    assert.match(limit(text),/【补做可写文件】\["a.txt","b.txt"\]/,text);
    assert.match(draft(text),/核对已有文件/);
  }
  for(const text of ['生成 late.txt 后写入新文件夹/a.txt','生成 late.txt 后写入 a.txt 和 b/b.txt',
    '写入 other.txt','生成 late.txt 后写入 a.txt；再写入 A.txt','生成 late.txt 后不要写入 b.txt'])
    assert.match(limit(text),readonly);
});
function section(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + start.length);
  assert(i >= 0 && j > i, 'Missing handler boundary ' + start);
  return source.slice(i, j);
}
function execute(code, context) {
  return vm.runInNewContext('(async()=>{' + code + '})()', context);
}

test('accepted handoffs retire the submission ID and a transport retry keeps its ID', async () => {
  const ids = [], input = { value: '' };
  const handlers = section(app, 'const groupSendRetries', 'async function sendInterject');
  const env = {
    state: { activeGroupId: 'g', shellMode: 'chat', selections: {} }, crypto, TextDecoder,
    groupStreams: { begin: () => ({ mode: 'discuss' }), current: () => true,
      setMode: (t,m) => { t.mode=m; }, finish: () => true, busy: () => false },
    createThoughtStream: () => ({ finish: noop }), botNameOf: noop, takeGroupQuote: noop,
    clearSpeaking: noop, $: () => input, syncGroupChatControls: noop, addGroupMsg: () => ({}),
    setPending: noop, addGroupToRoster: noop, isWorkShell: () => false, setShellMode: noop,
    workSession: { refresh: noop }, activeGroup: noop, autoGrow: noop, addBubble: noop,
    remoteChatActive: new Set(), conversationDrafts: { capture: noop }, syncSendEnabled: noop,
    fetch: async (_, options) => {
      ids.push(JSON.parse(options.body).requestId);
      if (ids.length === 1) throw Error('transport');
      return new Response('data: {"kind":"run","mode":"work","runId":"r"}\n\n');
    },
  };
  await execute(handlers + "for(let i=0;i<3;i++)await sendGroup('same');", env);
  assert.equal(ids.length, 3); assert.equal(ids[0], ids[1]); assert.notEqual(ids[1], ids[2]);
});

test('history reads only the selected path and preserves transport errors', async () => {
  const attempts = [];
  const code = section(dock,'  async function loadCheckpointSource','  // ====') +
    "return loadCheckpointSource({id:'v1',versionNumber:1,primaryHtmlRel:'index.html'},file)";
  const env = { file:{ relativePath:'docs/guide.md',name:'guide.md' },currentRunId:'r',checkpointFileCache:new Map(),
    api: async path => { attempts.push(new URL(path,'http://local').searchParams.get('path')); throw Object.assign(Error('missing'),{status:404}); } };
  await assert.rejects(execute(code,env),/尚未生成/);
  assert.deepEqual(attempts,['deliverables/docs/guide.md','docs/guide.md']);
  await assert.rejects(execute(code,{...env,api:async()=>{throw Error('offline');}}),/offline/);
  const found=await execute(code,{...env,file:null,api:async()=>({path:'index.html',content:'entry'})});
  assert.equal(found.path,'index.html');
});

test('copy preserves full Unicode content; 20 preview generations keep one cache entry',async()=>{
  const raw='中文🙂'.repeat(70000)+'END',file={url:'a'},cache=new Map();
  let copied;
  const read=section(dock,'  const fileBustToken','  async function loadCheckpointSource');
  const copy=section(dock,'      copyBtn.onclick =','      actionStrip.append(copyBtn)');
  const preview=await execute(read+copy+
    'let text;for(let i=0;i<20;i++){manualRefreshTick++;text=await loadTextSource(cur)}await copyBtn.onclick();return text;',
    {cur:file,files:[file],sourceCache:cache,manualRefreshTick:0,copyBtn:{},appendCacheBust:x=>x,
      fetch:async()=>({ok:true,text:async()=>raw}),copyMessageText:s=>{copied=s;},messageActionNotice:noop});
  assert.match(preview,/预览已截断/); assert.equal(copied,raw); assert.equal(cache.size,1);
});

test('late search response after clear cannot restore results',async()=>{
  const elements={chatSearchResults:{},chatSearchCount:{},chatSearchBar:{hidden:false}};
  let finish;
  await execute(section(app,'  const runChatSearch =',"  $('chatSearchBtn')")+
    "const p=runChatSearch('old',1,'bot','b');++chatSearchVersion;await runChatSearch('',2,'bot','b');release();await p;",
    {chatSearchVersion:1,$:k=>elements[k],state:{botId:'b'},api:()=>new Promise(r=>{finish=r;}),
      release:()=>finish({matches:[{text:'old'}]}),escapeHtml:s=>s});
  assert.equal(elements.chatSearchResults.hidden,true); assert.equal(elements.chatSearchCount.textContent,'');
});

test('rewind preserves draft after failure and repeated Enter submits once',async()=>{
  let calls=0,closed=0,release;
  const gate=new Promise(r=>{release=r;});
  const env={group:{id:'g'},selectedNode:{id:'n'},dirInp:{value:'draft'},goBtn:{},toast:noop,
    api:async()=>{calls++;await gate;throw Error('offline');},closeModal:()=>{closed++;},release};
  await execute(section(app,'async function triggerStoryRewind','function refreshActiveGroupStoryState')+
    'const onRewind=triggerStoryRewind;'+section(theater,'      const doRewind =','      goBtn.onclick')+
    'const a=doRewind(),b=doRewind();release();await Promise.all([a,b]);',env);
  assert.equal(calls,1); assert.equal(closed,0); assert.equal(env.dirInp.value,'draft'); assert.equal(env.goBtn.disabled,false);
});

test('failed capture allows immediate retry',async()=>{
  const snapBtn={};
  await execute(section(theater,'    snapBtn.onclick =','    const upBtn')+'await snapBtn.onclick();',
    {snapBtn,group:{},quickCaptureCg:async()=>null});
  assert.equal(snapBtn.disabled,false);
});

test('root checkpoints shared by siblings; partial failure preserves data; success may clear it',async()=>{
  let mode='full',reads=0;
  const api=async url=>{
    if(url.endsWith('checkpoints'))reads++;
    if(mode==='fail'&&!url.endsWith('artifacts'))throw Error('offline');
    const rows=mode==='empty'?[]:[{id:'x'}];
    if(url.endsWith('checkpoints'))return {checkpoints:rows};
    if(url.endsWith('sandbox-diff'))return {checkout:rows[0]||null,diff:{changes:rows}};
    if(url.endsWith('file-changes'))return {changes:rows};
    return {files:rows};
  };
  const env={api,artifactScope:null,AbortController,records:[],focusedRootId:'root',newThreadMode:false,
    syncFocusedArtifactsToUi:noop,workTaskGroups:()=>({rootOf:new Map([['child','root']])})};
  const refresh=await execute(section(work,'  const setArtifactScope','  const buildOverviewPayload')+
     "setArtifactScope('root');return ()=>Promise.all(['root','child'].map(id=>loadArtifactsForTask(id,true)));",env);
  await refresh();assert.equal(reads,1);
  mode='fail';await refresh();
  const b=env.artifactScope;assert.equal(b.changesByTask.get('child').length,1);assert.equal(b.checkpoints.length,1);
  assert.equal(b.sandboxByTask.size,2);assert(b.errors.size>0);
  mode='empty';await refresh();assert.equal(b.errors.size,0);assert.equal(b.checkpoints.length,0);
  assert.equal(b.sandboxByTask.size,0);assert.equal(b.changesByTask.get('child').length,0);assert.equal(reads,3);
});

test('interrupted work keeps the specific verification outcome and original diagnostic', async () => {
  const { classifyWorkError } = await import('../ui/work-task-groups.js');
  const raw = 'missing_requested_artifact: verification does not cover receipt.txt';
  const denied = classifyWorkError(raw, 'interrupted', true);
  assert.match(denied.message, /未获批准.*receipt\.txt/);
  assert.equal(denied.detail, raw);
  assert.equal(denied.resumable, false);
  const missing = classifyWorkError(raw, 'interrupted');
  assert.doesNotMatch(missing.message, /批准/);
  assert.equal(missing.resumable, true);
  const files = ['表 A.txt','dir/表,B.txt','c.txt','d.txt','e.txt'];
  const all = classifyWorkError(raw.replace('receipt.txt',JSON.stringify(files)), 'interrupted');
  assert.match(all.message,/5 份.*表 A\.txt.*表,B\.txt.*完整清单/);
  assert.equal(all.detail, files.join('\n'));
  assert.equal(classifyWorkError(raw.replace('receipt.txt','[todo].txt'), 'interrupted').detail,raw.replace('receipt.txt','[todo].txt'));
  assert.match(classifyWorkError('unresolved_acceptance_check: command A did not start.', 'interrupted').message, /没有启动/);
  assert.match(classifyWorkError('unresolved_acceptance_check: fix and rerun the failed acceptance command from A', 'interrupted').message, /运行失败/);
  for (const detail of ['The previous service instance stopped with this attempt pending; explicit resume is required','上次服务重启导致任务暂停，可发送「继续」恢复执行。']) {
    const recovery=classifyWorkError(detail,'interrupted');
    assert.equal(recovery.detail,detail);
    assert.equal(recovery.resumable,true);
    assert.match(recovery.message,/退出时.*还在执行/);
  }
  assert.doesNotMatch(classifyWorkError('ECONNRESET','interrupted').message,/进度已保留/);
  const rejected = 'hermes_invalid_batch: 工具参数包含重复字段。最后一批未执行。\n\nThis turn did not complete.';
  const retryBatch = classifyWorkError(rejected);
  assert.equal(retryBatch.resumable,true);
  assert.match(retryBatch.message,/工具参数包含重复字段/);
  assert.doesNotMatch(retryBatch.message,/限流|额度|hermes_invalid_batch|This turn/);
  assert.match(retryBatch.continueText,/先核对已经执行的操作/);
  assert.equal(classifyWorkError(rejected,'blocked').resumable,false);
  assert.equal(classifyWorkError(rejected,'failed',true).resumable,false);
  const budget = classifyWorkError('hermes_iteration_limit: Hermes 本轮已达到配置的 20 轮操作上限，已有结果已保存。', 'interrupted');
  assert.match(budget.message,/20 轮.*继续任务/);
  assert.equal(budget.resumable,true);
});

test('continue targets its interrupted thread and skips missing, active or completed records',async()=>{
  const code=section(work,'  async function continueWorkRun','  const makeRootView');
  const env={scope:{},records:[],pendingByRun:new Map(),newThreadMode:false,focusedRootId:'a',
    showNotice:noop,WORK_CONTINUE_TEXT:'继续',isActive:s=>s==='running'};
  const targets=[];
  env.submit=async (text,_quote,owner,_skin,attempt)=>targets.push([env.focusedRootId,owner,text,attempt]);
  const resume=await execute(code+"return ()=>continueWorkRun('a');",env);
  for(const status of [null,'running','completed']){
    env.records=status?[{id:'a',status}]:[];
    await assert.rejects(resume());
  }
  env.records=[{id:'a',botId:'bot-a',status:'interrupted',attempt:2}];
  env.focusedRootId='b';
  await assert.rejects(resume());
  env.focusedRootId='a';
  await resume();
  assert.deepEqual(targets,[['a','bot-a','继续',2]]);
});

test('only the matching review card can request an unknown-turn acknowledgement',async()=>{
  const {classifyWorkError}=await import('../ui/work-task-groups.js');
  const proof='hermes_unknown_execution_blocked:'+'a'.repeat(64);
  const info=classifyWorkError(proof,'interrupted');
  assert.equal(info.resolveUnknown,true);
  for(const raw of ['prompt.resolve_unknown','Unknown execution blocks this session',proof.slice(1),proof+'x'])
    assert(!classifyWorkError(raw,'interrupted').resolveUnknown);
  const current={id:'a',botId:'bot-a',status:'interrupted',attempt:2,error:proof};
  const sent=[];
  const env={scope:{},records:[current],pendingByRun:new Map(),newThreadMode:false,focusedRootId:'a',
    showNotice:noop,WORK_CONTINUE_TEXT:'继续',isActive:()=>false,submit:(...args)=>sent.push(args)};
  const code=section(work,'  async function continueWorkRun','  const makeRootView');
  const resume=await execute(code+"return (text,proof)=>continueWorkRun('a',text,{resolveUnknown:proof});",env);
  await assert.rejects(resume(info.continueText,proof.replace(/a$/,'b')));
  assert.equal(sent.length,0);
  await resume(info.continueText,proof);
  assert.equal(sent[0][4],0);
  assert.deepEqual(sent[0].slice(8),[0,2]);
});
test('partial upstream streams keep their diagnostic and require an explicit resume',async()=>{
  const {classifyWorkError}=await import('../ui/work-task-groups.js');
  for(const detail of ['Model stream ended before a complete response','Model stream ended before a complete response；服务端可能已收到生成请求，已停止自动重发']){
    const info=classifyWorkError(detail);
    assert.equal(info.detail,detail);
    assert.equal(info.resumable,true);
    assert.equal(info.interruptedStream,true);
    assert.match(info.continueText,/先核对/);
    for(const [status,editDenied] of [['failed',true],['blocked',false],['cancelled',false]]){
      const denied=classifyWorkError(detail,status,editDenied);
      assert(!denied.resumable);
      assert(!denied.message.includes('继续任务'));
    }
  }
});
