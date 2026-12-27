// node tests/chat-memory-api.mjs <absolute-native-exe> <absolute-ui> <absolute-temp-dir>
// Synthetic turns via the same WS, SSE, state and restart paths used by the client.
import assert from 'node:assert/strict';
import path from 'node:path';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { startNative, until, rawImport, excluded } from './archive-export-api.mjs';
import { startFixture } from './app-integration.mjs';

const [exe, ui, dest] = process.argv.slice(2);
assert([exe, ui, dest].every(p => path.isAbsolute(p)));
await mkdir(dest, {recursive:true});
const output = await mkdtemp(path.join(dest,'memory-'));
const data = path.join(output, 'data');
const checks = [], calls = [];
const check = (name, pass) => {
  checks.push({ name, ok: !!pass });
  console.log(pass ? 'PASS' : 'FAIL', name);
};
const model = 'fixture-memory';
const fixture = await startFixture({ models:[model], chatReply: async ({body}) => {
  calls.push(body.messages);
  return {text:'好的。'};
}});
let app, ws, api, seq = 0, frames = [], done = false;
const A='index-a', B='index-b', C='index-c';
const open = async (init = false) => {
  app = await startNative({label:'memory', executable:exe, ui, output, data});
  api = app.api;
  if (init) {
    await api('/api/providers/fixture/save', {
      name:'fixture', entry:{kind:'openai-chat-compat',baseUrl:fixture.baseUrl,spec:{model,maxTokens:512}},
      secretValue:'synthetic-key'
    });
    for (const [id,name] of [[A,'芒果'],[B,'小河'],[C,'流星']]) {
      await api('/api/dimension/bots',{id,name,persona:'会认真听人说话的朋友。'});
      await api('/api/dimension/bots/'+id+'/conversation-model',{modelSelection:{providerId:'fixture',model}});
    }
  }
};
async function connect(botId) {
  ws?.close();
  ws = new WebSocket(app.origin.replace('http:', 'ws:')+'/ws/providers/world:console/panels/chat');
  frames=[];
  const inbox=frames;
  ws.addEventListener('message',e=>inbox.push(JSON.parse(e.data)));
  await once(ws,'open');
  ws.send(JSON.stringify({type:'hello', botId, historyLimit:10}));
}
async function chat(botId,text,quiet=false,requestId='chatmem-'+(++seq)) {
  const from=frames.length, before=calls.length;
  ws.send(JSON.stringify({type:'msg',botId,text,requestId,canAckSilent:true}));
  const ack = await until(()=>frames.slice(from).find(f=>f.role==='user' && !f.history && f.requestId===requestId),'ack '+requestId);
  if(quiet) {assert(ack.silent);return ack.messageId;}
  await until(()=>frames.slice(from).some(f=>f.role==='assistant' && !f.history && f.text==='好的。'),'reply '+requestId);
  assert(calls.length>before);
  return calls.at(-1);
}
const mem=(botId,action='',params={},groupId='')=>action
  ?api('/api/dimension/memory',{botId,groupId,action,...params})
  :api('/api/dimension/memory?botId='+botId+'&groupId='+groupId);
const items=resp=>[...resp.candidates,...resp.entries,...resp.mid].map(m=>m.text).join('\n');
const has=(rows,term)=>rows.some(r=>r.content.includes(term));
const context=rows=>rows.filter(r=>r.role==='system').map(r=>r.content).join('\n');
async function say(groupId,text){
  const r=await fetch(app.origin+'/api/dimension/groups/'+groupId+'/say',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({text,mode:'discuss',requestId:'groupmem-'+(++seq)}),signal:AbortSignal.timeout(30000)
  });
  assert.equal(r.status,200);await r.text();return calls.at(-1);
}
try {
  await open(true);
  await connect(A);
  await mem(A,'set-capture-policy',{capturePaused:true});
  await chat(A,'我喜欢桃子汽水。明天去雾港出差。');
  const paused = await mem(A);
  check('pause covers automatic extraction',!items(paused).includes('雾港'));
  await mem(A,'set-capture-policy',{capturePaused:false});
  await chat(A,'楼下的那只小狗叫栗糕。');
  await chat(A,'我家猫叫旧月。');
  const swap = '我说反了，猫叫晴天，晚风才是那只小狗。现在小狗叫什么？只答两个字。';
  const direct=await chat(A,swap);
  let seen=await mem(A);
  check('original correction reaches model unmodified',direct.some(m=>m.role==='user'&&m.content===swap));
  check('current correction not copied wholesale into instructions',!context(direct).includes(swap));
  check('fast followup and a question in the same turn retain both names',items(seen).includes('晴天')&&items(seen).includes('晚风'));
  check('correction is keyed to the right animal without a second dog from another place',
    context(direct).includes('小狗的名字') && context(direct).includes('晚风') &&
    context(direct).includes('更正了对应关系') && !context(direct).includes('栗糕'));
  check('obsolete auto suggestion removed',!items(seen).includes('旧月'));
  check('facts remain candidates until explicit approval',!seen.entries.length);
  await chat(A,'以后叫我柏舟，不用回复。',true,'nick');
  const id=await chat(A,'以后叫我柏舟，不用回复。',true,'nick');
  seen=await mem(A);
  check('silent replay captured once',seen.candidates.filter(c=>c.text.includes('柏舟')).length===1);
  check('candidate keeps its own source',seen.candidates.some(c=>c.sourceRef==='message:'+id));
  await chat(A,'朋友说“我喜欢云朵糖”。假如我叫秋霞呢？');
  await chat(A,'我喜欢乌龙茶，但这条别记。');
  await chat(A,'明天下午我去北港出差。');
  await chat(A,'明天下午我去南港出差。');
  await chat(A,'我家的兔子叫松塔。');
  await mem(A,'extract-from-chat',{useModel:false});
  seen=await mem(A);
  check('manual extraction cannot replay a paused turn',!items(seen).includes('雾港'));
  check('quoted, hypothetical and opted out details not stored',!/(云朵糖|秋霞|乌龙茶)/.test(items(seen)));
  check('similar trips are distinct',seen.mid.some(m=>m.text.includes('北港'))&&seen.mid.some(m=>m.text.includes('南港')));
  check('old question, output format and silence instructions not stored',!/(只答|不用回复|叫什么|好[的])/u.test(items(seen)));
  check('replaying history does not revive stale values',!items(seen).includes('旧月'));
  const local = await mem(A,'extract-from-chat',{useModel:false});
  check('repeat reports zero new facts',local.updatedEntries[0].extractedCount===0);
  const userInput='今天才发现冰块可以做成星星形状。';
  const unrelated=await chat(A,userInput);
  check('unrelated input skips unrelated dynamic and fact prompts',!/(雾港|北港|南港|松塔|晴天|晚风)/.test(context(unrelated)));
  const start=calls.length;
  for(let i=0;i<125;i++) await chat(A,'翻过第'+i+'页。无须回应，不用回复。',true);
  check('history padding used no model calls',calls.length===start);
  ws.close();await app.stop();await open();await connect(A);
  const dog=await chat(A,'那只小狗的名字还记得吗？');
  check('exact scope remembers beyond history window after restart',has(dog,'晚风')&&!has(dog,'旧月'));
  check('dog query excludes unrelated names',!has(dog,'晴天')&&!has(dog,'松塔'));
  const nick=await chat(A,'我让你怎么称呼我来着？');
  check('nickname after restart',has(nick,'柏舟'));
  const downstairs=await chat(A,'楼下的小狗叫什么？');
  check('qualified subject after restart',has(downstairs,'栗糕')&&!has(downstairs,'晚风'));
  await connect(B);
  check('role isolation',!has(await chat(B,'我家小狗叫什么？'),'晚风'));
  const g=(await api('/api/dimension/groups',{name:'路灯',ownerId:A,members:[A,B]})).group.id;
  const g2=(await api('/api/dimension/groups',{name:'栈桥',ownerId:A,members:[A,B]})).group.id;
  check('private cue not available to group',!has(await say(g,'@芒果 我的昵称叫什么？'),'柏舟'));
  await say(g,'@芒果 我家小狗叫薄荷。');
  const gm=await mem(A,'',{},g);
  check('group extracts for intended participant only',items(gm).includes('薄荷')&&!items(await mem(B,'',{},g)).includes('薄荷'));
  check('other group not exposed',!has(await say(g2,'@芒果 我家小狗叫什么？'),'薄荷'));
  await connect(A);
  const privateAgain=await chat(A,'小狗叫什么？');
  check('private question does not pull raw group transcripts',has(privateAgain,'晚风')&&!has(privateAgain,'薄荷'));
  const match=seen.candidates.find(r=>r.text.includes('晚风'));
  if(match) await mem(A,'review',{candidateId:match.id,revision:match.revision,reviewAction:'reject'});
  const after=await chat(A,'上次提过的小狗叫什么？');
  check('ignored evidence no longer retrieved',!!match&&!has(after,'晚风'));
  check('provider no errors',fixture.errors.length===0);

  // Additional coverage beyond the original comparison, including large libraries.
  const living='/api/dimension/living-memory';
  const act=(action,params={},botId=A,groupId='')=>app.response(living,{botId,groupId,action,...params});
  const policy=paused=>mem(A,'set-capture-policy',{capturePaused:paused});
  const localPull=await mem(B,'extract-from-chat',{useModel:false},g);
  check('manual extraction cannot appropriate a message directed at another member',!items(localPull).includes('薄荷'));
  const reflect=await act('consolidate',{useModel:false},B,g);
  check('reflection excludes turns for other roles',reflect.status===200&&!JSON.stringify(reflect.value).includes('薄荷'));
  check('nonmember cannot inspect a room or change its capture policy',
    (await app.response(living+'?botId='+C+'&groupId='+g)).status===404 &&
    (await app.response('/api/dimension/memory',{action:'set-capture-policy',botId:C,groupId:g,capturePaused:true})).status===404);
  await say(g2,'@芒果 我家小狗叫香梨。');
  const named=await chat(A,'路灯群里说过哪只小狗？');
  check('explicit room mention selects just that room',context(named).includes('薄荷')&&!context(named).includes('香梨'));
  const casual=await chat(A,'街上亮起了路灯。');
  check('common word matching a room name does not import the room',!/(薄荷|香梨)/.test(context(casual)));
  const scopedRecall=context(await chat(A,'能不能翻一下路灯群里的记录，小狗叫什么来着？'));
  check('polite lookup is not a prohibition',scopedRecall.includes('薄荷')&&!scopedRecall.includes('香梨'));
  const followUp=context(await chat(A,'路灯群里提到过的小狗，叫什么名字来着？'));
  check('room and question can be adjacent clauses',followUp.includes('薄荷')&&!followUp.includes('香梨'));
  const quotedRoom=context(await chat(A,'「路灯」群里说过哪只小狗？'));
  check('exact room qualifier can be quoted as a name',quotedRoom.includes('薄荷')&&!quotedRoom.includes('香梨'));
  const otherRoom=context(await chat(A,'栈桥群里说过哪只小狗？'));
  check('another room is not shadowed by a previous lookup',otherRoom.includes('香梨')&&!otherRoom.includes('薄荷'));
  for(const q of ['群聊消息怎么静音？','我在路灯群里发了张图，你觉得很奇怪吗？',
      '路灯群里说过哪只小狗？请勿查阅其他聊天。','只靠这里的记录，栈桥群里说过哪只狗？',
      '路灯群里聊过什么？不要去翻聊天记录。','如果我在群里说这句话，会怎么样？','我在群里发了张图。','路灯群里说过哪只小狗？没在这里讲过就说不知道。',
      '只看这段私聊，栈桥群里说过的小狗叫什么？','“群里说过哪只小狗？”这句话通顺吗？',
      '帮我写一段群里讨论小狗的对话。','别查群里，我家小狗叫什么？','不要引用其他群，群里的小狗是什么名字？',
      '「新码头」群里说过哪只小狗？','南路灯群里说过哪只小狗？','栈桥群和路灯群里说过哪只小狗？',
      '群里说过哪只小狗？','只根据本次对话，路灯群里说过什么？']) {
    check('no unrelated transcript for '+q,!/(薄荷|香梨)/.test(context(await chat(A,q))));
  }
  await policy(true);
  const beforePause=calls.length;
  await chat(A,'这周我去星岛出差。不用回复。',true);
  const disabled=await act('consolidate',{useModel:true});
  const cannotDistill=await act('distill',{useModel:true});
  check('paused manual paths fail closed without calling any model',
    disabled.status===409 && cannotDistill.status===409 && calls.length===beforePause);
  await policy(false);
  const resumed=await act('consolidate',{useModel:true});
  check('consolidating after resume skips the paused interval',resumed.status===200 &&
    !JSON.stringify(resumed.value).includes('星岛') && calls.length===beforePause && !items(await mem(A)).includes('星岛'));
  let nickItem=(await mem(A)).candidates.find(x=>x.text.includes('柏舟'));
  assert(nickItem);
  const confirmed=await mem(A,'review',{candidateId:nickItem.id,revision:nickItem.revision,reviewAction:'confirm'});
  nickItem=confirmed.entries.find(x=>x.id===nickItem.id);
  const vis=visibility=>act('set-visibility',{memoryId:nickItem.id,revision:nickItem.revision,visibility});
  check('default private even after approval',nickItem.visibility==='private_secret'&&!has(await say(g,'@芒果 我希望你怎么称呼我？'),'柏舟'));
  check('another role cannot open or share a private source',
    (await act('set-visibility',{memoryId:nickItem.id,visibility:'public_self'},B)).status===404 &&
    (await app.response(living+'?botId='+B+'&sourceMemoryId='+nickItem.id)).status===404);
  check('explicit sharing gives the group this fact', (await vis('public_self')).status===200 &&
    context(await say(g,'@芒果 我希望你怎么称呼我？')).includes('柏舟'));
  check('switching back to private stops cross-scope recall', (await vis('private_secret')).status===200 &&
    !context(await say(g,'@芒果 我的昵称是什么？')).includes('柏舟'));
  const newName='以后叫我晴舟。不用回复。';
  await chat(A,newName,true);
  const n=(await mem(A)).candidates.find(x=>x.text.includes('晴舟'));
  const replace={action:'resolve-conflict',botId:A,candidateId:n.id,candidateRevision:n.revision,
    replaceId:nickItem.id,replaceRevision:String(Number(nickItem.revision)+1)};
  const stale=await app.response('/api/dimension/memory',replace);
  const both=await mem(A);
  check('stale replacement preserves old and new records atomically',stale.status===409 &&
    both.entries.some(row=>row.id===nickItem.id) && both.candidates.some(row=>row.id===n.id));
  const retained=await mem(A,'review',{candidateId:n.id,revision:n.revision,reviewAction:'confirm'});
  check('user may explicitly retain both', [n.id,nickItem.id].every(i=>retained.entries.some(row=>row.id===i)));
  await chat(A,'我家仓鼠叫九月。不用回复。',true);
  const hamster=(await mem(A)).candidates.find(x=>x.text.includes('九月'));
  const origin=await app.response(living+'?botId='+A+'&sourceMemoryId='+hamster.id);
  assert.equal(origin.status,200);
  assert.equal((await api('/api/dimension/bots/'+A+'/messages/'+origin.value.id,{},'DELETE')).deleted,true);
  check('deleting the source stops the extra recall and hides the source',!context(await chat(A,'我家仓鼠叫什么？')).includes('九月') &&
    (await app.response(living+'?botId='+A+'&sourceMemoryId='+hamster.id)).status===404);
  const seedBot=(await api('/api/dimension/bootstrap')).bots.find(b=>b.id===C);
  await rawImport(app,{format:'dimension-conversation-archive',version:2,coverage:'conversation-and-group-data',
    excludedTypes:[...excluded],groups:[],conversations:[],
    bots:[{id:C,name:seedBot.name,persona:seedBot.persona,inChat:true,inWork:false}],
    memories:Array.from({length:121},(_,i)=>({id:String(2500+i),botId:C,groupId:'',sourceActor:'user',revision:'1',
      state:'confirmed',text:i?'普通翻页资料第'+i+'条':'用户希望被称为知夏'}))},'memory-deep-paging');
  await connect(C);
  check('confirmed nickname outside first 100 found through semantic alias',context(await chat(C,'你应该怎么称呼我？')).includes('知夏'));
  await chat(C,'以后叫我知秋。不用回复。',true);
  const recent=(await mem(C)).candidates.find(x=>x.text.includes('知秋'));
  check('conflict with an older page visible on newest page',recent?.conflictWith?.text?.includes('知夏'));
  await chat(C,'我常用语言是 Rust。不用回复。',true);
  await chat(C,'现在我的常用语言是 Python。我现在用什么语言？');
  const afterChange=await mem(C);
  check('fronted time cue supersedes the same attribute',items(afterChange).includes('Python')&&!items(afterChange).includes('Rust'));
  const extra='我做选择时需要一点空白时间。不用回复。';
  const msg=await chat(C,extra,true);
  const custom={text:'做决定前留一点思考时间',sourceMessageId:msg};
  const manual=await mem(C,'add',custom);
  check('user-edited notes retain a non-recallable original link until review',
    manual.addedNote?.inserted && manual.candidates.some(r=>r.text===custom.text &&
      r.sourceRef==='message:'+msg && !r.revisitInChat && r.visibility==='private_secret'));
  const repeat=await mem(C,'add',custom);
  check('explicit note repeats do not duplicate the source',repeat.addedNote?.inserted===false &&
    repeat.addedNote.id===manual.addedNote.id);
  const badNote=await app.response('/api/dimension/memory',{action:'add',botId:B,...custom});
  check('cannot attach the private message of another role',badNote.status===404&&!items(await mem(B)).includes(custom.text));
  const afterWrite=await chat(C,'留一点思考时间是什么意思？');
  check('manual candidate still waits for approval before prompting',!context(afterWrite).includes(custom.text));
  const makeBoth=async text=>{
    const proposed=await mem(C,'add',{text});
    const row=proposed.candidates.find(c=>c.text===text);
    await mem(C,'review',{candidateId:row.id,revision:row.revision,reviewAction:'confirm'});
    return row.id;
  };
  const kept=[await makeBoth('用户喜欢苦瓜'),await makeBoth('用户不喜欢苦瓜')];
  ws.close();await app.stop();await open();
  await connect(C);
  const lang=await chat(C,'我常用哪门语言？');
  check('new value is in the prompt after restart, previous value is absent',context(lang).includes('Python')&&!context(lang).includes('Rust'));
  const keeper=await act('consolidate',{useModel:false},C);
  const current=await mem(C);
  check('two retained facts survive restart and consolidation',keeper.status===200 && kept.every(id=>current.entries.some(row=>row.id===id)));
  check('manual message reference survives restart',current.candidates.some(r=>r.id===manual.addedNote.id && r.sourceRef==='message:'+msg));
  const route='/api/dimension/memory';
  const search=(id,query,state='all',rest='')=>api(route+'?botId='+id+'&state='+state+'&search='+encodeURIComponent(query)+rest);
  const use=(id,chatMemoryUse,groupId='')=>mem(id,'set-chat-memory-use',{chatMemoryUse},groupId);
  const postStatus=async (id,action,args,groupId='')=>(await app.response(route,{botId:id,groupId,action,...args})).status;
  const firstPage=await search(C,'普通翻页资料','confirmed');
  const lastPage=await search(C,'普通翻页资料','confirmed','&before='+firstPage.before);
  check('search uses its own complete scoped cursor',firstPage.entries.length===100 && firstPage.hasMore &&
    lastPage.entries.length===20 && !lastPage.hasMore && new Set([...firstPage.entries,...lastPage.entries].map(x=>x.id)).size===120);
  const deepSearch=await search(C,'普通翻页资料第1条');
  check('older records found without loading the first page',deepSearch.entries.length===1 && !items(current).includes('普通翻页资料第1条'));
  check('search never crosses roles or includes candidates as confirmed',!items(await search(B,'普通翻页资料')) &&
    !(await search(C,'知秋','confirmed')).candidates.length);
  await mem(C,'add',{text:"X_%'例子_3"});
  check('search matches punctuation literally and ASCII without case',items(await search(C,"x_%'")).includes("X_%'例子_3") &&
    (await search(C,'%')).candidates.length===1 && !(await search(C,'%%%%')).entries.length);
  check('reject invalid filters and malformed preferences',
    (await app.response(route+'?botId='+C+'&state=unknown')).status===400 &&
    (await app.response(route+'?botId='+C+'&search='+'a'.repeat(513))).status===400 &&
    await postStatus(C,'set-chat-memory-use',{chatMemoryUse:'all'})===400 &&
    await postStatus(A,'set-recall',{memoryId:nickItem.id})===400);
  check('nonmember cannot search or change read policy',
    (await app.response(route+'?botId='+C+'&groupId='+g+'&search=a')).status===404 &&
    await postStatus(C,'set-chat-memory-use',{chatMemoryUse:'off'},g)===404);
  await connect(A);
  await chat(A,'我喜欢吃冰葡萄。');
  check('new typed cue is initially active',items(await mem(A)).includes('冰葡萄'));
  const withdrawn=await chat(A,'这事你别记。先聊点别的。');
  check('withdraw only the previous automatic cue, not the original conversation',
    !items(await mem(A)).includes('冰葡萄') && !context(withdrawn).includes('冰葡萄') && has(withdrawn,'冰葡萄'));
  await chat(A,'我喜欢吃脆柿子。');
  await chat(A,'我喜欢喝果茶，这事你别记。');
  check('opt out in the same turn does not retract an unrelated prior statement',
    items(await mem(A)).includes('脆柿子') && !items(await mem(A)).includes('喝果茶'));
  await chat(A,'我以后喝美式不要糖。');
  let coffee=(await mem(A)).candidates.find(v=>v.text.includes('美式'));
  assert(coffee?.sourceRef && coffee.revisitInChat);
  const coffeeRef=coffee.sourceRef;
  check('preference recalled as data on topic',context(await chat(A,'我喝美式加糖吗？')).includes('不加糖'));
  const rejected=await mem(A,'review',{candidateId:coffee.id,revision:coffee.revision,reviewAction:'reject'});
  const ignorePage=await search(A,'美式','rejected');
  check('ignored facts have an explicit view and are not prompt material',
    !rejected.candidates.some(v=>v.id===coffee.id) && !rejected.ignored.length && ignorePage.ignored.length===1 &&
    !(await search(A,'美式')).candidates.length && !context(await chat(A,'我喝美式加糖吗？')).includes('不加糖'));
  coffee=ignorePage.ignored[0];
  const ref={memoryId:coffee.id,revision:coffee.revision};
  check('restoring requires the exact role, conversation, revision and original state',
    await postStatus(B,'restore-fact',ref)===404 && await postStatus(A,'restore-fact',ref,g)===404 &&
    await postStatus(A,'restore-fact',{...ref,revision:'1'})===409 &&
    await postStatus(A,'review',{candidateId:coffee.id,revision:coffee.revision,reviewAction:'confirm'})===409);
  const back=await mem(A,'restore-fact',ref);
  const returned=back.candidates.find(v=>v.id===coffee.id);
  check('restoring stays private and review-only',returned?.sourceRef===coffeeRef && returned.visibility==='private_secret' &&
    !returned.revisitInChat && !(await search(A,'美式','rejected')).ignored.length &&
    !context(await chat(A,'我喝美式加糖吗？')).includes('不加糖'));
  const amended={memoryId:returned.id,revision:returned.revision,text:'用户喝美式半糖'};
  check('edit guards preserve the candidate on stale or duplicate input',
    await postStatus(A,'edit-candidate',{...amended,revision:'2'})===409 &&
    await postStatus(A,'edit-candidate',{...amended,text:nickItem.text})===409 &&
    await postStatus(A,'edit-candidate',{...amended,text:''})===400);
  const edited=(await mem(A,'edit-candidate',amended)).candidates.find(v=>v.id===coffee.id);
  const linked=await api(living+'?botId='+A+'&sourceMemoryId='+edited.id);
  check('candidate editing preserves the source, never rewrites it or implies consent',
    edited.sourceRef===coffeeRef && !edited.revisitInChat && edited.text===amended.text && linked.text.includes('不要糖') &&
    !context(await chat(A,'我喝美式加糖吗？')).includes('半糖'));
  await mem(A,'review',{candidateId:edited.id,revision:edited.revision,reviewAction:'confirm'});
  check('confirmed edit is available by topic',context(await chat(A,'我喝美式加糖吗？')).includes('半糖'));
  await act('update-affect',{rapportNotes:'相处标记夜班风铃'});
  await mem(A,'add-mid',{text:'复查标记霞光站',days:3});
  const beforeSettings=calls.length;
  await use(A,'confirmed');
  check('use policy and capture switch are independent',(await mem(A)).chatMemoryUse==='confirmed' &&
    !(await mem(A)).capturePaused && calls.length===beforeSettings);
  const factsOnly=context(await chat(A,'我喝美式加糖吗？'));
  check('facts-only permits confirmed facts, skips mood, dynamics and temporary source hints',
    factsOnly.includes('半糖') && !factsOnly.includes('夜班风铃') &&
    !context(await chat(A,'霞光站复查')).includes('霞光站') &&
    !context(await chat(A,'我喜欢吃脆柿子吗？')).includes('脆柿子'));
  check('facts-only suppresses raw group bridging',!context(await chat(A,'路灯群里说过哪只小狗？')).includes('薄荷'));
  await use(A,'off');
  await chat(A,'我家鹦鹉叫栗米。');
  const normalWindow=await chat(A,'我喝美式加糖吗？');
  check('off skips long-term memory while the normal conversation and capture continue',
    !context(normalWindow).includes('半糖') && has(normalWindow,'栗米') && items(await mem(A)).includes('栗米'));
  check('off blocks raw room bridges',!context(await chat(A,'路灯群里说过哪只小狗？')).includes('薄荷'));
  check('private policy cannot turn off a group or another role',
    (await mem(B)).chatMemoryUse==='topic' && (await mem(A,'',{},g)).chatMemoryUse==='topic' &&
    context(await say(g,'@芒果 我家小狗叫什么？')).includes('薄荷'));
  await use(A,'off',g);
  check('group read policy is per participant and per group',
    !context(await say(g,'@芒果 我家小狗叫什么？')).includes('薄荷') &&
    (await mem(B,'',{},g)).chatMemoryUse==='topic' &&
    context(await say(g2,'@芒果 我家小狗叫什么？')).includes('香梨'));
  ws.close();await app.stop();await open();await connect(A);
  check('off persists across a restart for both exact scopes',
    (await mem(A)).chatMemoryUse==='off' && (await mem(A,'',{},g)).chatMemoryUse==='off' &&
    !context(await chat(A,'我喝美式加糖吗？')).includes('半糖'));
  await use(A,'topic'); await use(A,'topic',g);
  check('resuming uses existing data without a new extraction',
    context(await chat(A,'我喝美式加糖吗？')).includes('半糖') &&
    context(await chat(A,'我家鹦鹉叫什么？')).includes('栗米') &&
    context(await say(g,'@芒果 我家小狗叫什么？')).includes('薄荷'));
  await say(g,'@芒果 我喜欢喝芒果冰沙。');
  await say(g,'@小河 我喜欢听海浪声。');
  await say(g,'这事你别记。先聊点别的。');
  check('unaddressed withdrawal reaches previous listeners without deleting an older note of a silent member',
    items(await mem(A,'',{},g)).includes('芒果冰沙') && !items(await mem(B,'',{},g)).includes('海浪声'));
  await chat(A,'今天先别追问，不用回复。',true);
  check('one-time requests do not become persistent preferences',!(await search(A,'聊天偏好')).candidates.length);
  const styleId=await chat(A,'以后聊天少追问。不用回复。',true);
  const style=(await search(A,'聊天偏好')).candidates.find(r=>r.text==='聊天偏好 · 少追问');
  check('explicit durable preference is scoped and has a real source',style?.sourceRef==='message:'+styleId && style.revisitInChat);
  check('a normal turn receives one closed-set preference',context(await chat(A,'刚看见松鼠往路灯上爬。')).includes('少追问'));
  const ask = await chat(A,'现在你来问我一个问题。');
  check('explicit invitation takes priority',!context(ask).includes('少追问') && has(ask,'现在你来问我一个问题。'));
  check('a one-time request to ask a question overrides the matching preference',
    !context(await chat(A,'这次你可以主动问我一个问题。')).includes('少追问'));
  check('naming after a topic change does not get casual defaults',
    !context(await chat(A,'换个话题，帮我想两个很短的名字吧。')).includes('少追问'));
  check('group cannot inherit private style',!context(await say(g,'@芒果 我又看见那只小松鼠了。')).includes('少追问'));
  await use(A,'confirmed');
  check('only confirmed preferences allowed in confirmed mode',!context(await chat(A,'刚才走着走着就下雨了。')).includes('少追问'));
  await mem(A,'review',{candidateId:style.id,revision:style.revision,reviewAction:'confirm'});
  ws.close();await app.stop();await open();await connect(A);
  check('confirmed style survives restart',context(await chat(A,'下楼去早餐店吃了碗面。')).includes('少追问'));
  await use(A,'topic');
  await chat(A,'以后聊天可以主动问我问题。不用回复。',true);
  const switched=await search(A,'聊天偏好');
  const alternate=switched.candidates.find(r=>r.text.includes('可以主动提问'));
  check('reversed style is a reviewable conflict',alternate?.conflictWith?.id===style.id && switched.entries.some(r=>r.id===style.id));
  check('a temporary no-question request does not retrieve the opposite preference',
    !context(await chat(A,'今天先别追问，我想自己喘会儿气。')).includes('可以主动提问'));
  check('a quoted request inside a new story does not pull in conversational preferences',
    !context(await chat(A,'写一段短篇小说，第一句是“别追问”。')).includes('可以主动提问'));
  check('asking about a previous preference still allows recall',
    context(await chat(A,'你还记得我的聊天偏好吗？')).includes('可以主动提问'));
  const sctx=context(await chat(A,'早餐店门口开了一树桂花。'));
  check('new style suppresses the older matching topic only',sctx.includes('可以主动提问') && !sctx.includes('少追问'));
  await mem(A,'review',{candidateId:alternate.id,revision:alternate.revision,reviewAction:'reject'});
  check('preference sharing is also prohibited via API', (await act('set-visibility',{memoryId:style.id,visibility:'public_self'})).status===400);
  const previousStyle=context(await chat(A,'今天中午居然又下了一场雨。'));
  check('rejecting new preference returns to confirmed one',previousStyle.includes('少追问')&&!previousStyle.includes('可以主动提问'));
  await chat(A,'不要记错了，我家小兔叫香葱。不用回复。',true);
  check('remember correctly and forget are distinct',context(await chat(A,'别记错了，我家小兔叫什么？')).includes('香葱'));
  const mixedRequest = context(await chat(A,'别鱼八股，我家小兔叫什么？只回答名字。'));
  check('a tone correction keeps the concrete fact in the same question',mixedRequest.includes('香葱') && !mixedRequest.includes('少追问'));
  const mixedOther = context(await chat(A,'还记得我家小兔叫什么吗？别鱼八股。'));
  check('the question can precede the correction',mixedOther.includes('香葱') && !mixedOther.includes('少追问'));
  check('a mere complaint never fetches an old preference',!context(await chat(A,'你刚才又在鱼八股。')).includes('少追问'));
  const pairSource=await chat(A,'以后我叫你夏至，你叫我小暑。不用回复。',true);
  check('both aliases come from the same user turn',
    (await search(A,'小暑')).candidates[0]?.sourceRef==='message:'+pairSource &&
    (await search(A,'夏至')).candidates[0]?.sourceRef==='message:'+pairSource);
  const theirName=context(await chat(A,'以后我怎么称呼你？')), myName=context(await chat(A,'你怎么称呼我？'));
  check('paired nicknames keep their direction',theirName.includes('夏至')&&!theirName.includes('小暑')&&
    myName.includes('小暑')&&!myName.includes('夏至'));
  await chat(A,'你叫我起床，我没答应。不用回复。',true);
  check('reported actions do not replace a nickname',context(await chat(A,'你怎么称呼我？')).includes('小暑'));
  await chat(A,'我以后叫你小枫。我们的集合地点是雾桥。我们约好下次聊旧唱片。不用回复。',true);
  const pair=(await search(A,'雾桥')).candidates[0];
  check('direct statement remembers each side of an address',
    (await search(A,'小枫')).candidates[0]?.chatContext==='roleAlias' &&
    context(await chat(A,'我怎么称呼你？')).includes('小枫')&&!context(await chat(A,'你怎么称呼我？')).includes('小枫'));
  check('next topic labeled and separated from an outcome',(await search(A,'旧唱片')).candidates[0]?.chatContext==='next');
  check('agreement labeled with provenance',pair?.chatContext==='choice' && pair?.visibility==='private_secret' && !!pair?.sourceRef);
  await mem(A,'review',{candidateId:pair.id,revision:pair.revision,reviewAction:'confirm'});
  const agreement=(await search(A,'雾桥')).entries[0];
  check('pair fact not available to group when private', !context(await say(g,'@芒果 我们私下定的集合地点是哪里？')).includes('雾桥'));
  await act('set-visibility',{memoryId:agreement.id,revision:agreement.revision,visibility:'public_self'});
  check('sharing does not transfer ownership of the event', !context(await say(g,'@芒果 群里定的集合地点是哪里？')).includes('雾桥'));
  const asked=context(await say(g,'@芒果 我们私聊定的集合地点是哪里？'));
  check('only explicit sharing plus explicit private question allows attribution', asked.includes('雾桥')&&asked.includes('本人允许分享的私聊说法'));
  const groupOnly=context(await say(g,'@芒果 只看本群，我们私聊定的集合地点是哪里？'));
  check('local instruction overrides an earlier public visibility choice',!groupOnly.includes('雾桥'));
  const groupQuestion=context(await chat(A,'我在群里跟你说的集合地点是什么？没在这里讲过就说不知道。'));
  check('scope restriction suppresses both imported and misleading private records',
    !/(薄荷|香梨|雾桥)/.test(groupQuestion));
  check('local-only still recalls a local fact',context(await chat(A,'只看这段私聊，我们约定的集合地点是什么？')).includes('雾桥'));
  await chat(A,'我们《雪桥》读到第五章。我自己《雪桥》看到第七章。不用回复。',true);
  const privateBook=context(await chat(A,'我自己《雪桥》读到哪里啦？'));
  check('shared vs individual progress in same work',privateBook.includes('第七章')&&!privateBook.includes('第五章'));
  await chat(A,'我们约好下次一起看《流月》。不用回复。',true);
  const moonPlan=(await search(A,'流月')).candidates.find(p=>p.chatContext==='next');
  await mem(A,'review',{candidateId:moonPlan.id,revision:moonPlan.revision,reviewAction:'confirm'});
  await chat(A,'我自己看完了《流月》。不用回复。',true);
  check('individual progress does not erase a shared plan',context(await chat(A,'下次我们约好看什么？')).includes('流月'));
  await chat(A,'我们一起看完了《流月》。不用回复。',true);
  check('a completed promise is no longer pending',!context(await chat(A,'下次我们约好看什么？')).includes('流月'));
  check('fulfilled plan retained as user-editable history', (await search(A,'流月')).entries.find(r=>r.id===moonPlan.id)?.chatContext==='fulfilled');
  await chat(A,'明天我去千桥镇参加面试。不用回复。',true);
  await chat(A,'我的面试改到下周五了。不用回复。',true);
  const dynamicMid=(await mem(A)).mid;
  const priorMid=dynamicMid.find(x=>x.text.includes('千桥镇')),nextMid=dynamicMid.find(x=>x.text.includes('改到下周五'));
  check('mid source and old record preserved with reference to the new item',!!nextMid?.id && priorMid?.supersededBy===nextMid?.id && !!priorMid?.sourceRef);
  const dated=context(await chat(A,'我的面试定在何时？'));
  check('original date resolved at source time instead of exposing memory expiry',dated.includes('已改期')&&dated.includes('下周五')&&!dated.includes('千桥镇')&&!dated.includes('天后到期'));
  await chat(A,'我的面试取消了。不用回复。',true);
  const cancelled=context(await chat(A,'我的面试安排还记得吗？'));
  check('no old schedule after cancellation',cancelled.includes('已取消')&&!cancelled.includes('下周五')&&!cancelled.includes('千桥镇'));
  const justTold=context(await chat(A,'明天我去白石湾参加答辩。'));
  check('the current appointment is not its own history',!justTold.includes('白石湾'));
  check('the next question can recall that appointment',context(await chat(A,'我的答辩在哪里？')).includes('白石湾'));
  const justMoved=context(await chat(A,'我的答辩改到下周三。'));
  check('moving an appointment hides the prior entry before filtering the current one',!justMoved.includes('白石湾')&&!justMoved.includes('下周三'));
  check('updated appointment becomes available on a later turn',context(await chat(A,'我的答辩改到哪天了？')).includes('下周三'));
  const justRead=context(await chat(A,'我们一起读《口袋时钟》读到第二章。'));
  const personalRead=context(await chat(A,'我自己把《口袋时钟》读到第五章了。'));
  check('the current shared bookmark is attributed to this turn',justRead.includes('本轮提供的进度')&&justRead.includes('共同进度')&&justRead.includes('第二章'));
  check('the personal bookmark does not reassign the shared one',personalRead.includes('用户自己进度')&&personalRead.includes('第五章')&&!personalRead.includes('第二章'));
  check('no provider errors after extended checks',!fixture.errors.length);
  done=true;
} finally {
  ws?.close(); await app?.stop(); await fixture.close();
  const ok=done&&checks.every(t=>t.ok);
  await writeFile(path.join(output,'result.json'),JSON.stringify({ok,checks},null,2));
  console.log('RESULT',checks.filter(t=>t.ok).length,'/',checks.length,output);
  if(!ok)process.exitCode=1;
}
