// Every model request goes to a loopback fixture. A delayed extraction is
// released by a subsequent user action, not by a timing guess.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { startNative, until } from './archive-export-api.mjs';
import { startFixture } from './app-integration.mjs';

const [exe,ui,dest] = process.argv.slice(2);
assert([exe,ui,dest].every(p => p && path.isAbsolute(p)));
await mkdir(dest,{recursive:true});
const output=await mkdtemp(path.join(dest,'dictionary-'));
const data=path.join(output,'data');
const proof={backend:createHash('sha256').update(await readFile(exe)).digest('hex'),checks:[],times:[],ok:false};
function check(name,condition) {
  proof.checks.push({name,ok:!!condition});
  console.log(condition?'PASS':'FAIL',name);
  assert(condition,name);
}
const A='lore-a',B='lore-b',actors=[A,B];
const roles=[],dictionary=[];
let gate,app,api,serial=0,ws,frames,connected,botReply;
function hold(term) {
  assert(!gate);
  const {promise,resolve}=Promise.withResolvers();
  gate={term,promise,release:resolve,entered:false};
}
function resume() {gate?.release();gate=undefined;}
const fixture=await startFixture({
  models:['fixture-flash'],
  chatReply:async ({body}) => {
    const system=body.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
    if (system.startsWith('你是聊天梗词典与圈内常识提取器')) {
      const input=body.messages.at(-1).content;
      const match=/「([^」]+)」的意思是([^。，\n]+)/.exec(input);
      const term=match?.[1] || '(普通话)';
      dictionary.push(term);
      if (gate && term===gate.term) {
        gate.entered=true;
        await gate.promise;
      }
      if (!match || term==='流沙表') return {text:'[]'};
      return {text:JSON.stringify([{title:term,meaning:match[2],triggers:[term],scope:'global',source:'manual'}])};
    }
    roles.push({system,whole:JSON.stringify(body.messages)});
    return {text:botReply || ('稻田边的收音机 '+roles.length+'。')};
  }
});
const dict=(action,fields={})=>api('/api/dimension/lorebook',action?{action,...fields}:undefined);
const find=async (title,scope='bot:'+A)=>(await dict()).entries.find(e=>e.title===title && e.scope===scope);
const need=(title,scope)=>until(()=>find(title,scope),'stored '+title);
const remove=(id,bot=A)=>api('/api/dimension/bots/'+bot+'/messages/'+id,{},'DELETE');
const policy=(paused,groupId='')=>api('/api/dimension/memory',{action:'set-capture-policy',botId:A,groupId,capturePaused:paused});
async function start() {
  app=await startNative({label:'dictionary-test',executable:exe,ui,output,data});
  assert.equal(new URL(app.origin).hostname,'127.0.0.1');
  api=app.api;
}
async function stop() {
  ws?.close();connected=undefined;
  await app?.stop();app=undefined;
}
async function send(text,bot=A,silent=false) {
  if(connected!==bot) {
    ws?.close();connected=bot;
    ws=new WebSocket(app.origin.replace('http:','ws:')+'/ws/providers/world:console/panels/chat');
    const inbox=frames=[];
    ws.addEventListener('message',e=>inbox.push(JSON.parse(e.data)));
    await once(ws,'open');
    ws.send(JSON.stringify({type:'hello',botId:bot,historyLimit:3}));
  }
  const requestId='lore-'+(++serial);
  const startAt=frames.length,from=roles.length;
  ws.send(JSON.stringify({type:'msg',botId:bot,text,requestId,canAckSilent:true}));
  const ack=await until(()=>frames.slice(startAt).find(f=>f.role==='user'&&!f.history&&f.requestId===requestId),'ack '+requestId);
  assert(ack.messageId);
  if (silent) assert(ack.silent);
  else await until(()=>frames.slice(startAt).some(f=>f.role==='assistant'&&!f.history&&f.text),'answer '+requestId,8500);
  return {id:ack.messageId,requests:roles.slice(from)};
}
async function group(id,text) {
  const from=roles.length;
  const r=await fetch(app.origin+'/api/dimension/groups/'+id+'/say',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text,mode:'discuss',requestId:'room-'+(++serial)}),
    signal:AbortSignal.timeout(12000)
  });
  assert.equal(r.status,200);
  const events=(await r.text()).split('\n').filter(s=>s.startsWith('data: ')).map(s=>JSON.parse(s.slice(6)));
  assert(events.some(a=>a.kind==='say' && a.from!=='user'));
  return roles.slice(from);
}
const definition=(key,meaning)=>'「'+key+'」的意思是'+meaning+'。';
async function fence(word) {
  await send(definition(word,'雾刚刚散了'));
  await need(word);
}
try {
  await start();
  await api('/api/providers/fixture/save',{name:'fixture',entry:{kind:'openai-chat-compat',baseUrl:fixture.baseUrl,spec:{model:'fixture-flash',maxTokens:1024}},secretValue:'synthetic-key'});
  for (const [i,id] of actors.entries()) {
    await api('/api/dimension/bots',{id,name:['云朵','芥末'][i],persona:'坐在后排的同学'});
    await api('/api/dimension/bots/'+id+'/conversation-model',{modelSelection:{providerId:'fixture',model:'fixture-flash'}});
  }
  const room=async name=>(await api('/api/dimension/groups',{name,ownerId:A,members:actors})).group.id;
  const red=await room('红色教室'),green=await room('绿色教室');
  await dict('settings',{loreAutoLearn:true,chatAutoWebLookup:false});
  await dict('upsert',{title:'石楠糖',meaning:'铜铃响四声',scope:'bot:'+A});
  await dict('upsert',{title:'石楠糖',meaning:'小合唱开场',scope:'group:'+red});
  await dict('upsert',{title:'紫花布',meaning:'全校运动会',scope:'global'});
  check('owner can use a private term',(await send('石楠糖和紫花布，你最想聊哪个？')).requests[0].system.includes('铜铃响四声'));
  const b=(await send('石楠糖和紫花布，你最想聊哪个？',B)).requests[0];
  check('another private chat sees only the shared entry',!b.whole.includes('铜铃响四声') && b.system.includes('全校运动会'));
  const r=await group(red,'@云朵 石楠糖和紫花布让我想起旧事。');
  check('same bot in a room sees room and shared definitions only',r.length===1 && r[0].system.includes('小合唱开场') &&
        r[0].system.includes('全校运动会') && !r[0].whole.includes('铜铃响四声'));
  const g=await group(green,'@云朵 石楠糖和紫花布让我想起旧事。');
  check('another room cannot recall either unshared term',g.length===1 && !g[0].whole.includes('小合唱开场') && !g[0].whole.includes('铜铃响四声'));
  const view = scope => '/api/dimension/lorebook?view=' + encodeURIComponent(scope);
  const scoped = await api(view('group:'+red));
  check('scoped list returns only entries usable in the current room',
    scoped.totalCount===2 && scoped.entries.length===2 && scoped.enabledCount===2 &&
    !JSON.stringify(scoped).includes('铜铃响四声') && JSON.stringify(scoped).includes('小合唱开场'));
  const scopedExport=await api(view('group:'+green),{action:'export'});
  check('scoped export contains no unrelated room or private terms',
    scopedExport.entries.length===1 && scopedExport.entries[0].scope==='global');
  const priv = await find('石楠糖');
  check('an editor opened on a different room cannot mutate a private term',
    (await app.response(view('group:'+red),{action:'delete',id:priv.id})).status===409 && !!await find('石楠糖'));
  const seed=await dict('upsert',{title:'花种',meaning:'刚刚冒芽',scope:'bot:'+A});
  const old=seed.entries.find(e=>e.id===seed.savedId);
  const request={action:'upsert',id:old.id,title:old.title,scope:old.scope,baseRevision:String(old.updatedAtMs),meaning:'长出两片叶子'};
  const fixed=await api(view('bot:'+A),request);
  check('edit in the original scope returns the new revision',
    fixed.entries.find(e=>e.id===old.id)?.meaning===request.meaning && !JSON.stringify(fixed).includes('小合唱开场'));
  check('stale edits, deletes and toggles cannot replace more recent work',
    (await app.response(view('bot:'+A),{...request,meaning:'这行已经过时了'})).status===409 &&
    (await app.response(view('bot:'+A),{...request,action:'delete'})).status===409 &&
    (await app.response(view('bot:'+A),{...request,action:'toggle',enabled:false})).status===409 &&
    (await find('花种')).meaning===request.meaning);
  check('malformed and empty scopes never default to global in a scoped view',
    (await app.response(view(''),{})).status===400 &&
    (await app.response(view('bot:'+A),{action:'upsert',title:'空白',meaning:'不应该记录',scope:'bot:'})).status===400);
  check('creating a duplicate never replaces an existing private definition',
    (await app.response(view('bot:'+A),{action:'upsert',createOnly:true,title:' 花种 ',meaning:'另一个',scope:'bot:'+A})).status===409 &&
    (await find('花种')).meaning===request.meaning);
  await send('老师说，「羽毛」的意思是准备集合。');
  await send('朋友说，「白纸」的意思是准备集合。');
  await send('“夏天的意思是小院里有蝉。”');
  await send('如果「第一句」的意思是下课，那就好了。');
  await send('「某句话」的意思是个例句。');
  await send('「篱笆」的意思是可以回家，不要记下来。');
  botReply='我从来没听过这种票。空白是什么意思？';
  await send('今天抽到了一张空白车票。');
  botReply=undefined;
  await send('有个条件，你得自己选目的地，不能把选择交还给我。');
  await send('我的意思是今天不出门。');
  await send('「风车草」的意思是再见，别记这句。');
  await send('「春日船」的意思是晚上下雨，不用回复。',A,true);
  await fence('云层');
  check('casual clarification, no-save and no-reply cause no glossary calls',dictionary.join('/')==='云层');
  hold('月船');
  const begin=performance.now();
  const delayed=await send(definition('月船','藏在窗后的纸条'));
  await until(()=>gate.entered,'private extraction started');
  const next=await send('我去楼下拿个快递。');
  proof.times.push({deliveredWhileBlockedMs:Math.round(performance.now()-begin)});
  check('normal delivery and the next chat finish while private learning is held',next.requests.length===1 && !await find('月船'));
  check('deletion is accepted before learning completes',(await remove(delayed.id)).deleted);
  resume();
  await fence('回形针');
  check('an in-flight result cannot revive a deleted message',!await find('月船'));
  await send(definition('白竹','看完书了'));
  const auto=await need('白竹');
  check('a learned term is linked to the original private message',auto.source==='auto_learned' && auto.linkedToMessage===true);
  await send('刚才那句别记。');
  check('a spoken retraction removes only the last learned term',!await find('白竹') && !!await find('回形针'));
  await send(definition('流沙表','不是真的术语'));
  await send(definition('石楠糖','错误的说法'));
  await fence('薄雪');
  check('explicit empty analysis cannot fall through to the offline parser',!await find('流沙表'));
  check('user-authored terms take precedence over generated definitions',(await find('石楠糖')).meaning==='铜铃响四声');
  const linked=await send(definition('蜡纸','我会迟到一刻钟'));
  const learned=await need('蜡纸');
  await dict('toggle',{id:learned.id,enabled:false});
  await send(definition('蜡纸','让它自己打开'));
  await fence('汽水瓶');
  check('a disabled definition stays disabled',!(await find('蜡纸')).enabled && (await find('蜡纸')).meaning==='我会迟到一刻钟');
  await dict('upsert',{id:learned.id,title:'蜡纸',meaning:'我自己改过了',scope:'bot:'+A});
  await remove(linked.id);
  check('manual edits detach the definition from the original chat message',(await find('蜡纸')).meaning==='我自己改过了' && !(await find('蜡纸')).linkedToMessage);
  hold('书签');
  await send(definition('书签','把灯打开'));
  await until(()=>gate.entered,'pending private pause');
  await policy(true);
  await send(definition('夜花','不要保留'));
  await policy(false);resume();
  await fence('衬衫');
  check('pause and resume discard late work without backfilling',!await find('书签') && !dictionary.includes('夜花'));
  hold('汽笛');
  await send(definition('汽笛','脚步声'));
  await until(()=>gate.entered,'in-flight global switch');
  await dict('settings',{loreAutoLearn:false});
  await send(definition('草原','约在饭后'));
  await dict('settings',{loreAutoLearn:true});
  resume();await fence('千纸鹤');
  check('disabling the glossary also cancels pending learning',!await find('汽笛') && !dictionary.includes('草原'));
  const blue=await send(definition('蓝竹','发来一张明信片'));
  await need('蓝竹');
  const chats=await group(red,'@云朵 蓝竹今天怎么样？');
  check('group prompts never carry automatically learned private definitions',!chats.some(x=>x.whole.includes('发来一张明信片')));
  hold('雁笛');
  const t0=performance.now();
  await group(red,definition('雁笛','小路旁的旧钟楼'));
  await until(()=>gate.entered,'pending group analysis');
  await group(red,'@云朵 我们继续聊。');
  proof.times.push({roomWhileBlockedMs:Math.round(performance.now()-t0)});
  check('group turn completes and accepts a new message during extraction',!await find('雁笛','group:'+red));
  resume();await need('雁笛','group:'+red);
  check('room term cannot be recalled in DM or another room',!(await send('雁笛今天怎么样？')).requests[0].whole.includes('小路旁的旧钟楼') &&
    !(await group(green,'@云朵 雁笛今天怎么样？')).some(x=>x.whole.includes('小路旁的旧钟楼')));
  check('the original room retains the same definition for both speakers',(await group(red,'每人说一句，聊聊雁笛吧。')).every(x=>x.system.includes('小路旁的旧钟楼')));
  const hist=await api('/api/dimension/groups/'+red+'?mode=chat&limit=99');
  const line=hist.messages.find(x=>x.text===definition('雁笛','小路旁的旧钟楼'));
  assert(line);
  await api('/api/dimension/groups/'+red+'/messages/'+(line.messageId||line.id),{},'DELETE');
  check('room deletion removes the associated term only',!await find('雁笛','group:'+red) && !!await find('蓝竹'));
  await stop();await start();
  check('learned provenance survives a real restart',(await find('蓝竹')).linkedToMessage===true);
  await remove(blue.id);
  check('deleting the original after restart detaches no unrelated terms',!await find('蓝竹') && !!await find('蜡纸'));
  check('no fixture errors or unexpected external calls',fixture.errors.length===0 && fixture.records.length===dictionary.length+roles.length);
  proof.ok=true;
} finally {
  resume();
  await stop();
  await fixture.close();
  proof.roleCalls=roles.length;proof.glossaryCalls=dictionary.length;proof.fixtureErrors=fixture.errors;
  await writeFile(path.join(output,'result.json'),JSON.stringify(proof,null,2));
}
