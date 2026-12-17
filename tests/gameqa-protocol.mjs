// Exercises the coordinator with a local calibration source and synthetic responses.
// Does not launch a CLI, contact a provider, enumerate windows or enable audio.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
const [parent,base]=process.argv.slice(2);
const cwd=mkdtempSync(join(parent,'protocol-')),route='codex/test/gpt-6.3-astra';
let p,channel,sid,id=0;
function boot(){
  p=spawn(process.execPath,[resolve(base,'runtime/gameqa.mjs'),resolve(base,'native/Dimension-gameqa.exe')],{cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
  channel=createInterface({input:p.stdout})[Symbol.asyncIterator]();
}
async function end(){
  const closed=once(p,'close');p.stdin.end();assert.equal((await closed)[0],0);
}
async function rpc(op,args={}){
  p.stdin.write(JSON.stringify({id:++id,sid,op,...args})+'\n');
  const line=JSON.parse((await channel.next()).value);
  assert.equal(line.id,id);if(line.error)throw Error(line.error);
  return line.result;
}
boot();
try{
  ({sid}=await rpc('start',{target:'demo',mode:'manual',project:'private-test',budget:2,route}));
  for(let i=0;i<80&&!(await rpc('status')).focus;i++)await delay(100);
  await delay(400);
  const start=await rpc('status');assert(!start.frames&&!start.segments&&start.focus);
  await assert.rejects(rpc('start',{target:'demo'}));
  const {key}=await rpc('mark',{note:'私密测试，按钮太靠边'});
  for(let i=0;i<90&&!(await rpc('status')).frames;i++)await delay(100);
  await delay(850);
  await rpc('stop');
  for(let i=0;i<50&&(await rpc('status')).active;i++)await delay(150);
  const s=await rpc('status');assert(!s.active&&s.segments>0&&s.events[0].state==='体验建议');
  const {facts,digest}=await rpc('preview',{key,route});
  assert(!JSON.stringify(facts).includes('私密测试'));
  const args={route,key,digest,confirm:true};
  await assert.rejects(rpc('reserve',{...args,route:'other'}));
  await assert.rejects(rpc('reserve',{...args,confirm:false}));
  const a=await rpc('reserve',args);
  assert.equal((await rpc('update',{key,rev:1,note:'新情况'})).e.rev,2);
  await assert.rejects(rpc('update',{key,rev:1}));
  assert.equal((await rpc('finish',{ticket:a.ticket,text:'过期答复'})).status,'旧版本');
  assert(!(await rpc('detail',{key})).e.advice);
  await assert.rejects(rpc('reserve',args));
  const newer={...args,digest:(await rpc('preview',{key,route})).digest};
  const b=await rpc('reserve',newer);
  assert.equal((await rpc('finish',{ticket:b.ticket,text:'合成答复',input:120,cached:80,output:16})).status,'完成');
  await assert.rejects(rpc('reserve',newer),/上限/);
  const second=await rpc('retro',{position:500,note:'第二条'});
  await rpc('merge',{key:second.key,into:key});
  await assert.rejects(rpc('merge',{key,into:second.key}));
  await rpc('merge',{key:second.key,into:''});
  const first=sid;
  ({sid}=await rpc('start',{target:'demo',mode:'stills',project:'private-test'}));
  for(let i=0;i<90&&!(await rpc('status')).frames;i++)await delay(100);
  assert((await rpc('status')).frames>0);
  await end();boot();
  const reopened=await rpc('status');
  assert(!reopened.active&&reopened.frames>0&&!reopened.segments);
  assert.equal((await rpc('compare',{other:first})).previous.events.length,2);
  assert.equal((await rpc('detail',{sid:first,key})).e.advice,'合成答复');
  ({sid}=await rpc('start',{target:'demo',mode:'monitor',controls:true}));
  for(let i=0;i<80&&!(await rpc('status')).focus;i++)await delay(100);
  await rpc('log',{line:0,lines:['FPS=75','ping=60','loss=0.1']});
  await rpc('mark',{note:'仪表记录',snapshot:true});await delay(1900);
  const only=await rpc('status');
  assert.equal(only.phase,'仅监测 · 无画面');
  assert(only.samples.some(a=>a.fps===75&&a.ping===60&&a.loss===.1&&a.captureFps==null));
  assert(!only.frames&&!only.segments&&only.presses>=2);
  await rpc('stop');
  for(let i=0;i<50&&(await rpc('status')).active;i++)await delay(150);
  const timeline=await rpc('timeline',{position:0});
  assert.equal(timeline.media.length,0);
  assert(timeline.actions.some(a=>a.key==='Space'&&a.simulated));
  ({sid}=await rpc('start',{target:'demo',mode:'manual'}));
  for(let i=0;i<80&&!(await rpc('status')).focus;i++)await delay(100);
  await rpc('mark',{snapshot:true,category:'截图'});
  for(let i=0;i<60&&!(await rpc('status')).frames;i++)await delay(100);
  await rpc('stop');
  for(let i=0;i<50&&(await rpc('status')).active;i++)await delay(150);
  const screenshot=await rpc('status');assert(!screenshot.active);
  assert.equal(screenshot.frames,1);assert.equal(screenshot.segments,0);
  assert.equal(screenshot.events.length,1);
  console.log('PASS manual snapshot never starts a video');
  console.log('PASS metrics-only, independent log lines, explicit simulated controls');
  console.log('PASS manual, screenshots, consent, stale result, budget, merge, EOF, restart, comparison');
}finally{if(!p.stdin.destroyed)await end()}

