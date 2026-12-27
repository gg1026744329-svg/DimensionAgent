// Run with absolute backend, UI and isolated output paths. A local codex.cmd
// fixture accepts stdin and emits synthetic events. No CLI account is used.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {appendFileSync} from 'node:fs';
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {startNative,until,delay} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';
import {startFixture} from './app-integration.mjs';

const example='<dimension_tool_call>{"name":"chat_web_lookup","arguments":{"query":"x"}}</dimension_tool_call>';
async function cli(args) {
  if (args[0] !== 'exec') { console.log('codex-cli 0.179.0'); return; }
  assert(args.includes('--ephemeral') && args.includes('--json') && args.at(-1)==='-');
  assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
  assert(args.includes('analytics.enabled=false'));
  for(const f of ['shell_tool','apps','plugins','multi_agent','memories','external_agent_memory_import']) assert(args.includes('features.'+f+'=false'));
  const model=args.includes('-m')?args[args.indexOf('-m')+1]:'from-default';
  const body=[];
  for await (const chunk of process.stdin) body.push(chunk);
  const prompt=Buffer.concat(body).toString('utf8');
  assert(!prompt.includes('底层大模型真实身份准则'));
  assert(!prompt.includes('\ufffd'));
  const user=prompt.split('### [USER]\n').at(-1);
  const high=args.includes('model_reasoning_effort="high"');
  const regen=prompt.includes('对方按了换一句。');
  const record={model, high, regen, foundOld:prompt.includes('旧船号春风'), prior:prompt.includes('### [ASSISTANT]\n【换句前的原文片段，仅供避重】'), web:prompt.includes('工具名: chat_web_lookup'), intact:prompt.includes('头一处') && prompt.includes('末一处')};
  appendFileSync(path.join(process.env.CODEX_HOME,'calls.jsonl'),JSON.stringify(record)+'\n');
  const send=row=>console.log(JSON.stringify(row));
  send({type:'turn.started'});
  send({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'内部进度不应显示'}});
  send({type:'future.control',details:'内部事件不应显示'});
  if (user.includes('模拟重连')) send({type:'error',message:'内部进度不应显示'});
  let retry='';
  if(regen){
    const readPlan=()=>readFile(path.join(process.env.CODEX_HOME,'regen-test.txt'),'utf8');
    retry=await readPlan();
    for(let i=0;i<400 && retry==='slow';++i){await delay(40);retry=await readPlan();}
    assert.notEqual(retry,'slow');
  }
  const text=retry==='cut'?'内部进度不应显示':regen?'新船号渡月':user.includes('给这艘小船换个名字')?'旧船号春风':user.includes('回显示例')?example:user.includes('说明样例')?'举个例子 '+example:user.includes('模拟断线')?'内部进度不应显示':user.includes('空白信号')?'':user.includes('数据样本')?'{"type":"turn.started"}':'纸船回信 '+model+(high?' high':' low');
  send({type:'item.completed',item:{id:'msg_2',type:'agent_message',phase:'final_answer',text}});
  if (user.includes('模拟断线') || retry==='cut') return;
  const hit=regen?30:user.includes('缺报')?undefined:user.includes('零命中')?0:user.includes('越界')?151:90;
  send({type:'turn.completed',usage:{input_tokens:150,output_tokens:8,cached_input_tokens:hit}});
}
if(process.argv[2]==='--offline-codex') {
  await cli(process.argv.slice(3));
  process.exit(0);
}
const [executable,ui,root]=process.argv.slice(2);
assert([executable,ui,root].every(p=>path.isAbsolute(p)));
await mkdir(root,{recursive:true});
const output=await mkdtemp(path.join(root,'chat-routes-'));
const profile=path.join(output,'profile'), cliBin=path.join(profile,'nodejs');
await mkdir(cliBin,{recursive:true});
await mkdir(path.join(profile,'.codex'));
await writeFile(path.join(profile,'.codex','models_cache.json'),JSON.stringify({models:[{slug:'wrong-account'}]}));
await writeFile(path.join(profile,'config.toml'),'model = "auto-test" # selected profile\n');
await writeFile(path.join(profile,'models_cache.json'),JSON.stringify({models:[
  {slug:'test-breeze',visibility:'list',context_window:272000},
  {slug:'hidden-example',visibility:'hide'}
]}));
const cfg={executable,ui,output,data:path.join(output,'data'),processes:[],label:'chat-routing'};
const checks=[];
const pass=label=>{checks.push(label);console.log('PASS',label)};
const a='chat-lake',b='chat-sky';
const pathFor=id=>'/api/dimension/bots/'+id+'/conversation-model';
const cliSelection=model=>({mode:'cli',engineId:'codex',providerId:'cli:codex',model});
const providerModel=model=>({providerId:'fixture',model});
await writeFile(path.join(cliBin,'codex.cmd'),'@echo off\r\n"%DIM_TEST_NODE%" "%DIM_TEST_SOURCE%" --offline-codex %*\r\n');
const modified={USERPROFILE:profile,APPDATA:profile,LOCALAPPDATA:profile,CODEX_HOME:profile,
  DIM_TEST_NODE:process.execPath,DIM_TEST_SOURCE:fileURLToPath(import.meta.url)};
let app,browser,api,ws,seq=0,room,passed=false;
const calls=async()=> (await readFile(path.join(profile,'calls.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
const fixture=await startFixture({models:['lake-work','sky-work','chat-blue'],chatReply:async({body})=>({text:'接口回信 '+body.model,usage:{prompt_tokens:200,completion_tokens:12,prompt_cache_hit_tokens:50}})});
async function boot() {
  const old=new Map(Object.keys(modified).map(k=>[k,process.env[k]]));
  try{
    Object.assign(process.env,modified);
    app=await startNative(cfg);
    api=app.api;
  }finally{ for(const [key,value] of old) if(value===undefined) delete process.env[key]; else process.env[key]=value; }
}
const readModel=id=>api(pathFor(id));
const put=(id,selectionScope,modelSelection,syncWorkLead=false)=>api(pathFor(id),{selectionScope,modelSelection,syncWorkLead},'PATCH');
const usage=id=>api('/api/dimension/context-usage?mode=chat&'+(id?'botId='+id:'groupId='+room));
async function dm(id,text,expectError=false) {
  const frames=[],key='paper-'+(++seq);
  ws=new WebSocket(app.origin.replace('http:','ws:')+'/ws/providers/world:console/panels/chat');
  ws.addEventListener('message',e=>frames.push(JSON.parse(e.data)));
  await once(ws,'open');
  ws.send(JSON.stringify({type:'hello',botId:id,historyLimit:2}));
  ws.send(JSON.stringify({type:'msg',requestId:key,botId:id,canAckSilent:true,text}));
  const done=await until(()=>frames.find(f=>!f.history&&(f.role==='error'||f.type==='error'||f.type==='request.error'||f.type==='input.rejected'||f.role==='assistant'&&f.text)), 'response '+seq,25000);
  ws.close();ws=null;
  assert(!JSON.stringify(frames).includes('内部进度不应显示')&&!JSON.stringify(frames).includes('内部事件不应显示'));
  if(expectError){assert.equal(done.type,'request.error');return done.text;}
  assert.equal(done.role,'assistant',done.text||done.error);
  return done.text;
}
async function say(text){
  const response=await fetch(app.origin+'/api/dimension/groups/'+room+'/say',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({text,mode:'discuss',requestId:'paper-'+(++seq)}),signal:AbortSignal.timeout(24000)});
  assert.equal(response.status,200);
  const events=(await response.text()).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
  assert(!events.some(e=>e.kind==='error'),JSON.stringify(events.find(e=>e.kind==='error')));
  return events.filter(e=>e.kind==='say'&&e.from!=='user').map(e=>e.text);
}
try {
  await boot();
  await api('/api/providers/fixture/save',{name:'fixture',entry:{kind:'openai-chat-compat',baseUrl:fixture.baseUrl,
    spec:{model:'lake-work',maxTokens:512}},secretValue:'synthetic-key'});
  for(const [id,name,model] of [[a,'阿湖','lake-work'],[b,'云青','sky-work']]){
    await api('/api/dimension/bots',{id,name,persona:'【SELF.md】\n'+name+'，放学后折纸船的同学。'});
    await api(pathFor(id),{modelSelection:providerModel(model)});
  }
  await api('/api/dimension/chat/thinking',{enabled:false},'PUT');
  await api('/api/dimension/lorebook',{action:'settings',chatAutoWebLookup:false,loreAutoLearn:false});
  room=(await api('/api/dimension/groups',{name:'折纸',ownerId:a,members:[a,b]})).group.id;
  const before=await readModel(a);
  const usingDefault=await put(a,'chat',cliSelection(''));
  assert.equal(usingDefault.conversationModel.model,'');
  assert.equal(await dm(a,'就用本机默认模型。'),'纸船回信 from-default low');
  assert.equal((await calls()).at(-1).model,'from-default');
  assert.deepEqual(usingDefault.modelSelection,before.modelSelection);
  assert.deepEqual(usingDefault.workLead,before.workLead);
  pass('Following the native default omits the model flag and retains Work settings');
  const saved=await put(a,'chat',cliSelection('test-chat'));
  assert.deepEqual(saved.modelSelection,before.modelSelection);
  assert.deepEqual(saved.workLead,before.workLead);
  assert.equal(saved.bot.conversationModel.model,'test-chat');
  assert.equal((await readModel(b)).conversationModel.model,'sky-work');
  assert.equal((await app.response(pathFor(a),{selectionScope:'wrong-mode',modelSelection:providerModel('chat-blue')},'PATCH')).status,400);
  assert.equal((await readModel(a)).conversationModel.model,'test-chat');
  pass('Private selection keeps the Work default, Work lead and other role, invalid scope rejected');
  await api('/api/dimension/context-limits',{limits:{chat:4096,group:4096}},'PUT');
  assert.equal(await dm(a,'测试小船。'),'纸船回信 test-chat low');
  const sample=await until(async()=>{const u=await usage(a);return u.cachedInputTokens===90&&u},'first measurement',4000);
  assert.equal(sample.engine,'Codex');assert.equal(sample.model,'test-chat');assert.equal(sample.inputTokens,150);
  assert(sample.windowEstimated && sample.usedTokens>512 && sample.usedTokens<4096 && sample.contextWindow===4096);
  assert.equal(sample.percent,sample.usedTokens*100/4096);
  const count=(await calls()).length;
  assert.match(await dm(a,'很长的本轮消息。'+'书'.repeat(5000)+'\n不要只留下末句。',true),/上下文上限/);
  assert.equal((await calls()).length,count);
  assert.equal(await dm(b,'你折好了吗？'),'接口回信 sky-work');
  pass('Private calls reach separate CLI and API with no progress leak');
  for(const [name,hit] of [['零命中',0],['越界',null],['缺报',null]]) {
    assert.equal(await dm(a,name+'。'),'纸船回信 test-chat low');
    const stats=await usage(a);assert.equal(stats.cachedInputTokens,hit);
  }
  pass('Zero, absent and impossible hits stay distinct in the client API');
  await api('/api/dimension/chat/thinking',{enabled:true},'PUT');
  assert.equal(await dm(a,'开启后。'),'纸船回信 test-chat high');
  await api('/api/dimension/chat/thinking',{enabled:false},'PUT');
  assert.equal(await dm(a,'数据样本。'),'{"type":"turn.started"}');
  assert((await calls()).at(-1).high===false);
  pass('High only while thinking is enabled, intentional JSON content preserved');
  assert.deepEqual(await say('@阿湖 你说。'),['纸船回信 test-chat low']);
  const g=await usage(null);
  assert.equal(g.model,'test-chat');assert.equal(g.botId,a);assert.equal(g.cachedInputTokens,90);
  assert(g.windowEstimated && g.usedTokens>512 && g.usedTokens<4096 && g.contextWindow===4096);
  await api('/api/dimension/context-limits',{limits:{chat:32768,group:32768}},'PUT');
  pass('Small windows work, oversize current turns fail intact and CLI totals stay separate from local estimates');
  assert.deepEqual(await say('@阿湖 空白信号。'),[]);
  const n=(await calls()).length;
  for(const text of ['接下来两条先不回。','第一段。','第二段。'])assert.deepEqual(await say(text),[]);
  assert.equal((await calls()).length,n);
  assert.deepEqual(await say('@阿湖 第三段。'),['纸船回信 test-chat low']);
  pass('An empty CLI reply never becomes a protocol bubble, batch silence makes zero CLI calls');
  assert.equal(await dm(a,'模拟重连。'),'纸船回信 test-chat low');
  assert.match(await dm(a,'模拟断线。',true),/完整的聊天回复/);
  pass('A reconnect is silent and a truncated CLI stream fails without displaying partial text');
  await api('/api/dimension/lorebook',{action:'settings',chatAutoWebLookup:true,loreAutoLearn:false});
  assert.equal(await dm(a,'请回显示例，原样输出 '+example),example);
  assert.equal((await calls()).at(-1).web,false);
  assert.equal(await dm(a,'请用一句话说明样例。'),'举个例子 '+example);
  assert.equal((await calls()).at(-1).web,true);
  assert.deepEqual(await say('@阿湖 回显示例，原样输出 '+example),[example]);
  assert.equal((await calls()).at(-1).web,false);
  assert.deepEqual(await say('@阿湖 说明样例。'),['举个例子 '+example]);
  assert.equal((await calls()).at(-1).web,true);
  await api('/api/dimension/lorebook',{action:'settings',chatAutoWebLookup:false,loreAutoLearn:false});
  pass('Literal chat tool examples stay text and next turn restores web tools in private and group');
  const pinned=await put(a,'work',providerModel('chat-blue'),true);
  assert.equal(pinned.modelSelection.model,'chat-blue');assert.equal(pinned.conversationModel.model,'test-chat');
  await app.stop();app=null;await boot();
  assert.equal((await readModel(a)).conversationModel.model,'test-chat');
  assert.equal(await dm(a,'重启后。'),'纸船回信 test-chat low');
  const apiOnly=await put(a,'chat',providerModel('lake-work'));
  assert.equal(apiOnly.modelSelection.model,'chat-blue');
  const last=await usage(a);assert.equal(last.engine,'Codex');assert.equal(last.model,'test-chat');
  assert.equal(await dm(a,'又回来啦。'),'接口回信 lake-work');
  const newUsage=await usage(a);
  assert.equal(newUsage.model,'lake-work');assert.equal(newUsage.engine,'API');assert.equal(newUsage.cachedInputTokens,50);
  pass('Chat survives Work changes and restart, previous usage remains bound to its actual request');
  const shared=await put(a,'chat',cliSelection('test-shared'),true);
  assert.equal(shared.workLead.model,'test-shared');assert.equal(shared.modelSelection.model,'test-shared');
  assert.equal(shared.conversationModel.model,'test-shared');
  assert(!shared.bot.conversationModel);
  const apiChat=await put(a,'chat',providerModel('chat-blue'));
  assert.deepEqual(apiChat.workLead,shared.workLead);
  assert.deepEqual(apiChat.modelSelection,shared.modelSelection);
  assert.equal(await dm(a,'继续。'),'接口回信 chat-blue');
  pass('Explicit synchronization works and switching Chat back to API preserves a pinned CLI lead');
  browser=await startBrowser(cfg,app.origin);
  const {click,replace,evaluate:ev}=browser;
  const waitUi=(test,label)=>until(()=>ev(test),label,16000);
  const role=id=>'#botList [data-id="'+id+'"]';
  await waitUi('document.querySelector("#modeSwitch")?.textContent.trim()','client');
  if(await ev('document.querySelector("#modeSwitch").textContent.trim().toLowerCase()!=="chat"')){
    await click('#brandModeBtn');await click('[data-brand-target=chat]');
  }
  const selectBot=async(id,label)=>{
    await click(role(id));
    await waitUi('document.querySelector("#modelTriggerName")?.textContent.includes('+JSON.stringify(label)+')','picker '+label);
  };
  // Record only test socket identities. Dispatch local frames for exact, reproducible
  // switches in the middle of the server-specified bubble delay.
  await ev(`(()=>{
    const send=WebSocket.prototype.send;
    window.__paperSockets=new Map();
    WebSocket.prototype.send=function(value){
      if(this.url.includes('/panels/chat')&&typeof value==='string'){
        const hello=JSON.parse(value);
        if(hello.type==='hello')window.__paperSockets.set(hello.botId,this);
      }
      return send.call(this,value);
    };
    window.__paperFrame=(id,frame)=>{
      const socket=window.__paperSockets.get(id);
      if(socket?.readyState!==1)throw Error('closed chat fixture');
      const original=window.setTimeout;
      if(frame.bubbleDelayMs)window.setTimeout=(fn,ms,...rest)=>{
        if(ms===frame.bubbleDelayMs){window['__paperRelease'+id]=()=>fn(...rest);return 0;}
        return original(fn,ms,...rest);
      };
      try{socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(frame)}));}
      finally{window.setTimeout=original;}
      return true;
    };
    return true;
  })()`);
  await selectBot(a,'chat-blue');
  const chooseCli=async(model,sync=false,cancel=false)=>{
    await click('#modelTrigger');
    await click('#modelMenuCliSettingsBtn');
    await waitUi('document.querySelector(".cli-rec-manual-row select option[value=codex]")!==null','Codex ready');
    assert.equal(await ev('document.querySelector("#cliReceptionDialog [data-role=sync-work]").checked'),false);
    const choice='#cliReceptionDialog .cli-rec-model-btn[aria-label="Codex / test-breeze"]';
    if(!sync){
      await waitUi('document.querySelector('+JSON.stringify(choice)+')!==null','visible Codex catalog entry');
      assert(await ev('!Array.from(document.querySelectorAll("#cliReceptionDialog .cli-rec-model-btn")).some(b=>/wrong-account|hidden-example/.test(b.getAttribute("aria-label")||b.textContent))'));
      await replace('#cliReceptionDialog [data-role=search]',model);
      await waitUi('document.querySelector('+JSON.stringify(choice)+')!==null','search in profile');
      await click(choice);
      const apply='#cliReceptionDialog .model-effort-editor button[aria-label="应用模型 Codex / test-breeze"]';
      await waitUi('document.querySelector('+JSON.stringify(apply)+')?.textContent==="应用模型"','confirm level');
      if(cancel) {
        await ev('window.DimI18n.setLanguage("en")');
        const localized=await ev('(()=>{const d=document.querySelector("#cliReceptionDialog"),b=d.querySelector(".model-effort-editor button"),m=d.querySelector(".model-effort-editor").previousElementSibling;return [b.textContent,b.getAttribute("aria-label"),m.getAttribute("aria-label"),d.querySelector("input[type=range]").getAttribute("aria-valuetext"),getComputedStyle(m,"::after").content]})()');
        assert.deepEqual(localized,['Apply model','Apply model Codex / test-breeze','Codex / test-breeze','Default','"Pending"']);
        await ev('window.DimI18n.setLanguage("zh-CN")');
        await waitUi('document.querySelector('+JSON.stringify(apply)+')?.textContent==="应用模型"','return to Chinese');
        pass('Switching language preserves the pending Codex ID, localizes level and actions, and restores Chinese');
        await click('#cliReceptionDialog [data-role=sync-work]');
        await click('#cliReceptionDialog [data-role=close]');
        await waitUi('!document.querySelector("#cliReceptionDialog[open]")','cancel picker');
        return;
      }
      const marked=await ev('document.querySelector("#cliReceptionDialog .model-effort-editor").previousElementSibling.getAttribute("aria-label")');
      assert.equal(marked,'Codex / test-breeze');
      await click(apply);
      pass('The actual picker uses CODEX_HOME and omits hidden entries and the wrong profile');
    }else{
      await click('#cliReceptionDialog .cli-rec-manual summary');
      await ev('document.querySelector("#cliReceptionDialog .cli-rec-manual-row select").value="codex"');
      await replace('#cliReceptionDialog .cli-rec-manual-row input',model);
      await click('#cliReceptionDialog [data-role=sync-work]');
      await click('#cliReceptionDialog .cli-rec-manual-row button');
    }
    await waitUi('!document.querySelector("#cliReceptionDialog[open]")','close picker');
    await waitUi('document.querySelector("#modelTriggerName").textContent.includes('+JSON.stringify(model)+')','new CLI choice');
  };
  const unmodified=await readModel(a);
  await chooseCli('test-breeze',false,true);
  const canceled=await readModel(a);
  for(const field of ['conversationModel','modelSelection','workLead'])assert.deepEqual(canceled[field],unmodified[field]);
  pass('Closing the effort editor without applying does not change Chat or Work');
  await chooseCli('test-breeze');
  assert.equal((await readModel(a)).workLead.model,'test-shared');
  await selectBot(b,'sky-work');await selectBot(a,'test-breeze');
  await browser.screenshot('private-picker');
  pass('Real model picker defaults to Chat only, and switching away and back restores it');
  await chooseCli('test-sync',true);
  assert.equal((await readModel(a)).workLead.model,'test-sync');
  await click('#modelTrigger');
  await click('#chatModelList .model-option[data-value$="lake-work"]');
  await waitUi('document.querySelector("#modelTriggerName").textContent.includes("lake-work")','API label');
  assert.equal((await readModel(a)).workLead.model,'test-sync');
  assert.equal((await readModel(a)).conversationModel.model,'lake-work');
  pass('Checking sync updates Work, picking an API from Chat does not undo it');
  // Slow only the UI response, not the server. The second choice waits in
  // the real owner queue while the user starts editing and switches roles.
  await ev("(()=>{const original=window.fetch.bind(window); window.fetch=async (input,init)=>{ const r=await original(input,init); if(String(input).includes('/conversation-model')&&init?.method==='PATCH'&&!window.__held){window.__held=true; await new Promise(done=>window.__unblock=done)} return r; };return true})()");
  const pickApi=async()=>{
    await click('#modelTrigger');
    await click('#chatModelList .model-option[data-value$="chat-blue"]');
  };
  await pickApi();
  await waitUi('!!window.__unblock','save held');
  await replace('#composerInput','这条只给阿湖。');
  await click('#sendBtn');
  await replace('#composerInput','这条还在改。');
  await pickApi();
  await selectBot(b,'sky-work');
  await ev('window.__unblock();true');
  await until(async()=> (await readModel(a)).conversationModel?.model==='chat-blue','saved Chat model');
  await delay(600);
  assert.equal((await readModel(b)).conversationModel.model,'sky-work');
  assert.equal((await readModel(a)).workLead.model,'test-sync');
  assert(await ev('document.querySelector("#modelTriggerName").textContent.includes("sky-work")'));
  for (const id of [a,b]) {
    const rows=(await api('/api/dimension/bots/'+id+'/history?limit=30')).messages;
    assert(!rows.some(r=>String(r.text).includes('这条只给阿湖')||String(r.text).includes('这条还在改')));
  }
  await selectBot(a,'chat-blue');
  await waitUi('document.querySelector("#composerInput").value==="这条还在改。"','edited draft survives change');
  pass('A delayed selection and quick Enter cannot redirect a queued write, lose edits, or send to another role');
  const socketReady=async id=>waitUi('window.__paperSockets.get('+JSON.stringify(id)+')?.readyState===1','live chat socket '+id);
  const deliver=(id,frame)=>ev('window.__paperFrame('+JSON.stringify(id)+','+JSON.stringify(frame)+')');
  const release=id=>ev('window['+JSON.stringify('__paperRelease'+id)+']();true');
  await socketReady(a);
  await deliver(a,{type:'chat.stream',botId:a,phase:'delta',delta:'尚未完成的一小截'});
  await waitUi('document.querySelector("#transcript .is-streaming")?.textContent.includes("尚未完成")','partial text');
  await deliver(a,{type:'request.error',botId:a,requestId:'paper-err',text:'这条消息没有发送成功。'});
  assert(await ev('!document.querySelector("#transcript .is-streaming")'),'failed reply should remove partial bubble');
  pass('Failed private generation removes the transient bubble');
  await deliver(a,{type:'msg',botId:a,from:'阿湖',role:'assistant',text:'迟到的旧折纸',messageId:'80291',bubbleDelayMs:411});
  await selectBot(b,'sky-work');await socketReady(b);
  await deliver(b,{type:'msg',botId:b,from:'云青',role:'assistant',text:'新窗口的折纸',messageId:'80292',bubbleDelayMs:413});
  await waitUi('!!document.querySelector("#transcript #pendingBubble")','new bot waiting');
  await release(a);
  assert(await ev('!!document.querySelector("#transcript #pendingBubble")'),'old callback should not settle new bot');
  await release(b);
  await waitUi('document.querySelector("#transcript").textContent.includes("新窗口的折纸")','new bot committed');
  assert(await ev('!document.querySelector("#transcript").textContent.includes("迟到的旧折纸")'));
  pass('Delayed bubble of a previous role cannot settle a different private reply');
  await deliver(b,{type:'chat.stream',botId:b,phase:'delta',delta:'转场时未提交的半句'});
  await waitUi('document.querySelector("#transcript .is-streaming")?.textContent.includes("转场时")','stream before group');
  const roomSelector='#groupList [data-group-id="'+room+'"]';
  await click(roomSelector);
  await waitUi('document.querySelector("#groupBarName")?.textContent.includes("折纸")','group active');
  const common={botId:b,type:'msg',requestId:'paper-matching'};
  await deliver(b,{...common,from:'user',role:'user',messageId:'80293',text:'折一架慢飞机'});
  await deliver(b,{...common,from:'云青',role:'assistant',messageId:'80294',text:'收到纸飞机'});
  await deliver(b,{...common,from:'云青',role:'assistant',messageId:'80295',text:'再折一朵花'});
  assert(await ev('!document.querySelector("#transcript").textContent.includes("收到纸飞机")'));
  // Switching from a room briefly restores the detached private nodes,
  // then reloads the persistent transcript. Check that exact transition.
  await ev(`(()=>{
    window.__paperRestored=[];
    const watch=new MutationObserver(records=>{
      for(const row of records)for(const item of row.addedNodes)
        if(item.classList?.contains('bubble'))window.__paperRestored.push(item.textContent);
    });
    watch.observe(document.querySelector('#transcript'),{childList:true});
    window.__paperWatch=watch;return true;
  })()`);
  await selectBot(b,'sky-work');
  await waitUi('window.__paperRestored.some(t=>t.includes("收到纸飞机"))','cache restored');
  const seen=await ev('window.__paperWatch.disconnect();window.__paperRestored');
  for(const word of ['折一架慢飞机','收到纸飞机','再折一朵花'])assert.equal(seen.filter(t=>t.includes(word)).length,1,word);
  assert(!seen.some(t=>t.includes('转场时未提交的半句')));
  pass('A hidden private conversation restores both turns and split messages once, without an unfinished stream');

  await deliver(b,{type:'msg',botId:b,from:'云青',role:'assistant',requestId:'multi',text:'一张纸',messageId:'80301'});
  await deliver(b,{type:'msg',botId:b,from:'云青',role:'assistant',requestId:'multi',text:'一朵花',messageId:'80302'});
  await deliver(b,{type:'msg',botId:b,from:'云青',role:'assistant',requestId:'multi',text:'一朵花',messageId:'80302'});
  assert.equal(await ev('document.querySelectorAll("#transcript [data-request-id=multi]").length'),2);
  pass('Two committed bubble IDs of the same private request survive and replays do not duplicate them');

  await selectBot(a,'chat-blue');await socketReady(a);
  await chooseCli('test-breeze');
  const history=async id=>(await api('/api/dimension/bots/'+id+'/history?limit=30')).messages;
  const regen=id=>'/api/dimension/bots/'+id+'/chat/regenerate';
  const submit=async text=>{
    await replace('#composerInput',text);await click('#sendBtn');
  };
  const meter=()=>ev('document.querySelector("#contextUsageBtn").getAttribute("aria-label")');
  const plan=mode=>writeFile(path.join(profile,'regen-test.txt'),mode);
  const regenCalls=async()=> (await calls()).filter(c=>c.regen);
  const waitForTurn=async (id,n)=>until(async()=>{
    const rows=await history(id);
    return rows.length>=n && rows.at(-1).role==='assistant' && rows;
  },'test delivery');
  const old=await history(a);
  await submit('给这艘小船换个名字。');
  const first=await waitForTurn(a,Math.min(30,old.length+2));
  const source=first.at(-2),original=first.at(-1);
  assert.equal(source.text,'给这艘小船换个名字。');assert.equal(original.text,'旧船号春风');
  await waitUi('!!document.querySelector("#transcript .chat-regen-btn")','new button');
  await until(async()=> (await meter()).includes('Codex · test-breeze') && (await meter()).includes('90 tokens'),'immediate private counter',1800);
  const tip=()=>ev('document.querySelector("#contextUsageBtn").getAttribute("data-dim-tip")');
  const zhUsage=await tip();
  assert(zhUsage.includes('90 tokens') && zhUsage.includes('CLI 实报输入 150 tokens'));
  await ev('window.DimI18n.setLanguage("en")');
  const enUsage=await tip();
  assert(enUsage.includes('90 tokens cached (60%)') && enUsage.includes('CLI reported 150 input tokens'),enUsage);
  assert((await meter()).endsWith(enUsage) && zhUsage.split('\n').length===enUsage.split('\n').length);
  assert(await ev('document.querySelector("#transcript .chat-regen-btn").textContent==="↻ Try another reply" && document.querySelector("#transcript").textContent.includes("旧船号春风")'));
  await ev('window.DimI18n.setLanguage("zh-CN")');
  assert.equal(await tip(),zhUsage);
  assert(await ev('document.querySelector("#transcript .chat-regen-btn").textContent==="↻ 换一句"'));
  pass('Changing language preserves reply and usage, translates the retry control and restores the full tooltip');
  const measured=await usage(a);
  const beforeRegen=(await calls()).length;
  for (const invalid of [{},{messageId:original.messageId,extra:true},{messageId:0},{messageId:'00'}]) {
    assert.equal((await app.response(regen(a),invalid)).status,400);
  }
  for (const [id,mid] of [[a,source.messageId],[a,old.at(-1).messageId],[b,original.messageId]]){
    assert.equal((await app.response(regen(id),{messageId:mid})).status,409);
  }
  assert.equal((await calls()).length,beforeRegen);
  pass('Reroll requires the latest private assistant ID, rejects old, malformed and other-character requests before calling');

  await plan('slow');
  await click('#transcript .chat-regen-btn');
  await until(async()=> (await regenCalls()).length===1,'reroll in flight');
  assert.equal((await history(a)).at(-1).messageId,original.messageId);
  const during=await usage(a);
  assert.equal(during.inputTokens,measured.inputTokens);
  assert.equal(during.cachedInputTokens,measured.cachedInputTokens);
  assert.equal((await app.response(regen(a),{messageId:original.messageId})).status,409);
  await plan('deliver');
  const changed=await until(async()=>{
    const rows=await history(a);
    return rows.at(-1)?.text==='新船号渡月' && rows;
  },'atomic replacement');
  assert.equal(changed.length,first.length);
  assert.deepEqual(changed.slice(0,-1),first.slice(0,-1));
  const fresh=changed.at(-1);assert.notEqual(fresh.messageId,original.messageId);
  assert.equal((await regenCalls()).length,1);
  const retryCall=(await regenCalls())[0];
  assert(retryCall.foundOld && retryCall.prior,'only the new reroll uses the rejected opening at assistant priority');
  await waitUi('!document.querySelector("#transcript").textContent.includes("旧船号春风") && document.querySelector("#transcript").textContent.includes("新船号渡月")','replacement visible');
  await until(async()=> (await meter()).includes('30 tokens'),'new usage',1800);
  assert.equal((await app.response(regen(a),{messageId:original.messageId})).status,409);
  pass('In-flight reroll keeps prior text and usage, rejects a double click and commits just the new answer');

  const failedRegen=async selector=>{
    const n=(await regenCalls()).length;
    await click(selector);
    await until(async()=> (await regenCalls()).length>n,'truncated reroll');
    await waitUi('!document.querySelector("#pendingBubble") && !document.querySelector("#sendBtn").classList.contains("is-waiting")','settled after failure');
    assert.deepEqual(await history(a),changed);
    assert(!await ev('document.querySelector("#transcript").textContent.includes("内部进度不应显示")'));
    assert(await ev('document.querySelector("#transcript").textContent.includes("新船号渡月")'));
  };
  await failedRegen('#transcript .chat-regen-btn');
  assert(!(await regenCalls()).at(-1).foundOld);
  pass('Identical wording leaves the message ID intact instead of replacing it');
  await plan('cut');
  await failedRegen('#transcript .chat-regen-btn');
  pass('Truncated Codex retry preserves the prior message and removes partial generation');
  await click('#galModeToggleBtn');
  await waitUi('!document.querySelector("#galStage").hidden && document.querySelector("#galDialogueText").textContent.includes("渡月")','immersive slow reply');
  await failedRegen('#galRegenBtn');
  await waitUi('document.querySelector("#galDialogueText").textContent.includes("渡月")','original restored');
  await browser.screenshot('immersive-preserved');
  pass('Immersive retry returns to the intact prior line after failure');
  const beforeNote=(await calls()).length;
  await ev('document.querySelector("#composerInput").value="仅作记录，先不用回复。";document.querySelector("#composerInput").dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#composer").requestSubmit();true');
  await waitUi('!document.querySelector("#galTurnInputWrap").hidden && !document.querySelector("#pendingBubble")','silence restores typing');
  await until(async()=> (await history(a)).at(-1).text==='仅作记录，先不用回复。','saved note');
  assert.equal((await app.response(regen(a),{messageId:fresh.messageId})).status,409);
  assert.equal((await calls()).length,beforeNote);
  await ev('document.querySelector("#galDrawerExitBtn").click();true');
  await waitUi('document.querySelector("#galStage").hidden','back to Chat');
  pass('A silent note hands back the immersive input and cannot be resubmitted through a stale retry');

  await plan('deliver');
  await submit('回来继续聊天。');
  await until(async()=> (await history(a)).at(-1)?.text==='纸船回信 test-breeze low','resume private');
  const continued=(await calls()).at(-1);
  assert(!continued.regen && !continued.prior && !continued.foundOld);
  pass('No rejected wording or retry marker enters the next ordinary turn');
  await click(roomSelector);
  await waitUi('document.querySelector("#groupBarName")?.textContent.includes("折纸")','group visible');
  await submit('@云青 轮到你折纸了。');
  await waitUi('document.querySelector("#transcript").textContent.includes("接口回信 sky-work")','API room answer');
  await until(async()=> (await meter()).includes('API · sky-work') && (await meter()).includes('50 tokens'),'prompt room usage',1800);
  await submit('@阿湖 再折一只千纸鹤。');
  await waitUi('document.querySelector("#transcript").textContent.includes("纸船回信 test-breeze")','CLI room answer');
  await until(async()=> (await meter()).includes('Codex · test-breeze') && (await meter()).includes('90 tokens'),'fresh room usage',1800);
  pass('New group replies refresh measured API and CLI usage independently of the active private character');
  // Hold the first POST response while the independent group EventSource
  // delivers its saved row. A second, intentional submission is identical.
  const repeat='青色的纸我收好了，这条仅作记录，先不用回复。';
  await waitUi('document.querySelector("#groupChatPauseBtn").hidden','room idle');
  await ev(`(()=>{
    const original=window.fetch.bind(window);
    const pane=document.querySelector('#transcript');
    window.__twin={calls:[],frames:[],release:null};
    const t=window.__twin;
    t.ids=()=>Array.from(pane.querySelectorAll('.gmsg.is-user')).filter(r=>r.querySelector('.gmsg-bubble')?.textContent===${JSON.stringify(repeat)}).map(r=>r.dataset.messageId||'');
    t.watch=new MutationObserver(()=>{const row=t.ids();if(row.length)t.frames.push(row)});
    t.watch.observe(pane,{childList:true,subtree:true});
    window.fetch=async (url,options)=>{
      if(!String(url).endsWith('/say')||options?.method!=='POST')return original(url,options);
      const body=JSON.parse(options.body);
      if(body.text!==${JSON.stringify(repeat)})return original(url,options);
      const num=t.calls.push(body.requestId);
      const result=await original(url,options);
      if(num===1)await new Promise(resolve=>t.release=resolve);
      return result;
    };
    return true;
  })()`);
  const twinCalls=(await calls()).length;
  await submit(repeat);
  await waitUi('window.__twin.release && window.__twin.ids().some(Boolean)','first saved through group events');
  assert.equal((await ev('window.__twin.ids()')).length,1,'one visible row even before /say returns');
  await submit(repeat);
  await waitUi('window.__twin.calls.length===2','two requests');
  assert.equal(new Set(await ev('window.__twin.calls')).size,2,'distinct deliberate sends have separate receipts');
  await waitUi('window.__twin.ids().filter(Boolean).length===2 && document.querySelector("#groupChatPauseBtn").hidden','two saved posts');
  await ev('window.__twin.release();true');
  await delay(420);
  const frames=await ev('window.__twin.watch.disconnect();window.__twin.frames');
  assert(frames.length&&frames.every(ids=>ids.length<=2&&!ids.includes("")&&new Set(ids).size===ids.length));
  const ids=await ev('window.__twin.ids()');
  const rows=(await api('/api/dimension/groups/'+room+'?limit=30&mode=discuss')).messages;
  assert.equal(ids.length,2);
  assert.deepEqual(ids,rows.filter(r=>r.from==='user'&&r.text===repeat).map(r=>r.messageId));
  assert.equal((await calls()).length,twinCalls);
  pass('No transient echo when the saved group event arrives before the POST stream');
  pass('Two intentional identical group submissions persist separately, without CLI calls for silent notes');
  assert.equal(browser.exceptions.length,0);
  assert.equal(fixture.errors.length,0);
  passed=true;
} catch(e){
  if(browser) {
    await browser.screenshot('debug').catch(()=>{});
    console.log('picker',await browser.evaluate('document.querySelector("#modelTriggerName")?.textContent+" "+document.querySelector("#cliReceptionDialog [data-role=status]")?.textContent').catch(()=>'closed'));
  }
  throw e;
} finally {
  ws?.close();
  await browser?.stop();await app?.stop();await fixture.close();
  await writeFile(path.join(output,'checks.json'),JSON.stringify({checks,passed},null,2));
}
