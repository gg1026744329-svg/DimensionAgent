// Check what actually crosses the provider boundary using an isolated native backend.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir, mkdtemp} from 'node:fs/promises';
import {once} from 'node:events';
import {startNative, until} from './archive-export-api.mjs';
import {startFixture} from './app-integration.mjs';

const release = path.resolve(process.argv[2]);
const root = path.resolve(process.argv[3]);
await mkdir(root, {recursive:true});
const output = await mkdtemp(path.join(root, 'chat-input-'));
await mkdir(path.join(output, 'temp'));
let pending = 0, releaseReplies;
const together = new Promise(resolve => { releaseReplies = resolve; });
const clients = [];
const fullReply = "第一句。第二句！\n\n行内代码 `a || b`\n```js\nreturn a || b;\n```";
const fixture = await startFixture({models:['deepseek-flash'],chatReply: async ({tag}) => {
  if (tag === 'singlebubble') return {text:fullReply};
  if (!tag.startsWith('parallel')) return {text:'fixture reply'};
  if (++pending === 4) releaseReplies();
  await together;
  return {text:'Reply '+tag};
}});
let app, socket;
try {
  app = await startNative({label:'chat-input', output, data:path.join(output,'data'),
    executable:process.argv[4] || path.join(release,'native/DImensionagent-native.exe'), ui:path.join(release,'ui')});
  const botId = 'input-fixture';
  await app.api('/api/dimension/bots', {id:botId,name:'Input fixture',persona:'Test'});
  await app.api('/api/providers/fixture/save', {name:'fixture',entry:{kind:'openai-chat-compat',baseUrl:fixture.baseUrl,
    spec:{model:'deepseek-flash',maxTokens:1024}},secretValue:'synthetic-key'});
  await app.api('/api/dimension/bots/'+botId+'/conversation-model',{modelSelection:{providerId:'fixture',model:'deepseek-flash'}});
  socket = new WebSocket(app.origin.replace('http:', 'ws:')+'/ws/providers/world:console/panels/chat');
  const frames = [];
  socket.addEventListener('message',e=>frames.push(JSON.parse(e.data)));
  await once(socket,'open');
  socket.send(JSON.stringify({type:'hello',botId,historyLimit:10}));
  async function submit(text, requestId) {
    const begin=frames.length, firstRecord=fixture.records.length;
    socket.send(JSON.stringify({type:'msg',text,botId,requestId}));
    await until(()=>frames.slice(begin).some(f=>!f.history&&f.role==='assistant'&&f.text==='fixture reply'),'chat reply');
    return fixture.records.slice(firstRecord).find(record=>!record.work).body.messages;
  }
  await app.api('/api/dimension/chat/thinking',{enabled:false},'PUT');
  const plain = await submit('第一轮：请记住蓝色。','text');
  assert(plain.some(m=>m.role==='user'&&typeof m.content==='string'&&m.content.includes('请记住蓝色')));
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNkYPjPwMDAxAAGAAsfAQMU4wsAAAAAAElFTkSuQmCC','base64');
  const upload=await fetch(app.origin+'/api/dimension/chat/images',{method:'POST',headers:{'content-type':'image/png'},body:bytes});
  assert.equal(upload.status,201);
  const {id}=await upload.json();
  const withImage=await submit('第二轮：请看图片。 [chat-image:'+id+']','image');
  const parts=withImage.filter(m=>m.role==='user'&&Array.isArray(m.content)).flatMap(m=>m.content);
  assert(parts.some(p=>p.type==='image_url'&&p.image_url.url==='data:image/png;base64,'+bytes.toString('base64')));
  assert(parts.some(p=>p.type==='text'&&p.text.includes('请看图片')));
  assert(withImage.some(m=>m.role==='user'&&typeof m.content==='string'&&m.content.includes('请记住蓝色')));
  console.log('PASS plain input, retained history and exact image bytes reached the provider');
  const begin = frames.length;
  socket.send(JSON.stringify({type:'msg',botId,text:'APPTEST:singlebubble',requestId:'singlebubble'}));
  await until(()=>frames.slice(begin).some(f=>f.role==='assistant' && f.text===fullReply),'single complete chat bubble');
  const replies=frames.slice(begin).filter(f=>!f.history && f.type==='msg' && f.role==='assistant');
  assert.deepEqual(replies.map(f=>f.text),[fullReply]);
  const recent=await app.api('/api/dimension/bots/'+botId+'/history?limit=20');
  assert.equal(recent.messages.filter(m=>m.messageId===replies[0].messageId && m.text===fullReply).length,1);
  console.log('PASS single private bubble preserves paragraphs and code in live events and history');
  const idle=await submit('APPTEST:casual_voice 楼下的小猫今天学会了拉抽屉。','ordinary-turn');
  assert.equal(idle.at(-1).role,'user');
  assert.equal(idle.at(-1).content,'APPTEST:casual_voice 楼下的小猫今天学会了拉抽屉。');
  assert.equal(idle.at(-2).role,'system');
  assert(!idle.at(-2).content.includes('抽屉') && !idle.at(-2).content.includes('第一句'));
  assert(idle.some(m=>m.role==='assistant' && m.content===fullReply));
  const exact=await submit('逐字照抄“门外是雨——门里是风。”','exact-turn');
  assert.equal(exact.at(-1).role,'user');
  assert.equal(exact.at(-1).content,'逐字照抄“门外是雨——门里是风。”');
  assert(!exact.some(m=>m.role==='system' && m.content===idle.at(-2).content));
  const tail=await app.api('/api/dimension/bots/'+botId+'/history?limit=30');
  assert(tail.messages.every(m=>!m.text.includes(idle.at(-2).content)));
  console.log('PASS chat guidance is request-only, does not copy prior speech or leak into an exact quote');
  const noReply=[];
  for(let i=0;i<5;i++){
    const requestId='note-boundary-'+i,text='纸页编号'+i+'，不用回复。';
    noReply.push(text);
    socket.send(JSON.stringify({type:'msg',text,botId,requestId,canAckSilent:true}));
    await until(()=>frames.some(f=>f.silent&&f.requestId===requestId),'silent note');
  }
  const freshText='今天骑车遇到了一路绿灯。';
  await submit(freshText,'fresh-topic');
  const followup=await submit('现在可以问我一个问题。','fresh-topic-followup');
  const boundary=followup.findIndex(m=>m.role==='system'&&m.content.includes('免回复记录到此结束'));
  assert(boundary>=1 && followup[boundary-1].role==='user');
  assert(noReply.every(text=>followup[boundary-1].content.includes(text)));
  assert.equal(followup[boundary+1].content,freshText);
  assert.equal(followup[boundary+1].role,'user');
  assert(!followup[boundary].content.includes('纸页') && !followup[boundary].content.includes('绿灯'));
  const rawHistory=await app.api('/api/dimension/bots/'+botId+'/history?limit=40');
  assert(noReply.every(text=>rawHistory.messages.filter(m=>m.text===text).length===1));
  assert(!rawHistory.messages.some(m=>m.text.includes('免回复记录到此结束')));
  console.log('PASS note runs remain verbatim and separate from the next topic, without a visible marker');
  await app.api('/api/dimension/chat/thinking',{enabled:true},'PUT');
  const off=fixture.records.findLast(r=>r.tag==='singlebubble').body;
  assert.deepEqual(off.thinking,{type:'disabled'});
  await submit('/work new -- 今天想聊聊下班怎么放松。 APPTEST:casual_deep','casual-deep');
  const on=fixture.records.at(-1).body;
  assert.equal(on.model,off.model);
  assert.deepEqual(on.thinking,{type:'enabled'});
  assert.equal(on.reasoning_effort,'high');
  assert.deepEqual(on.tools,off.tools);
  assert(!on.tools?.some(t=>t.function?.name==='work_status'));
  assert.equal((await app.api('/api/dimension/work/sessions?botId='+botId)).runs.length,0);
  console.log('PASS private chat stays conversational at high effort and creates no Work session');
  for (let i=0;i<4;i++) {
    const id='parallel'+i;
    await app.api('/api/dimension/bots',{id,name:id,persona:'Test'});
    await app.api('/api/dimension/bots/'+id+'/conversation-model',{modelSelection:{providerId:'fixture',model:'deepseek-flash'}});
    const ws=new WebSocket(socket.url);
    clients.push(ws);
    await once(ws,'open');
    ws.send(JSON.stringify({type:'hello',botId:id,historyLimit:10}));
    ws.send(JSON.stringify({type:'msg',botId:id,text:'APPTEST:'+id,requestId:id}));
  }
  for (let i=0;i<4;i++) {
    const id='parallel'+i;
    const reply=await until(async()=>{
      const history=await app.api('/api/dimension/bots/'+id+'/history?limit=10');
      return history.messages.find(m=>m.role==='assistant' && m.text==='Reply '+id);
    },'parallel private reply');
    assert.equal(reply.reasoning,'THINKING_ONLY_'+id);
  }
  console.log('PASS simultaneous private chats retain their own reasoning');
} finally {
  releaseReplies(); clients.forEach(ws=>ws.close());
  socket?.close(); await fixture.close(); await app?.stop();
}
