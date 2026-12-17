// Real WGC recording and the ordinary native marker handlers. The fixture
// opts into neither speech nor physical input, even with malicious preferences.
import {createInterface} from 'node:readline';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync,renameSync,existsSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
const [parent,base,decoder]=process.argv.slice(2),cwd=mkdtempSync(join(parent,'markers-'));
const capture=resolve(base,'native/Dimension-gameqa.exe');
let proc,reader,sid,id=0;
const proof={passed:false,release:basename(base)};
function start(){
  proc=spawn(process.execPath,[resolve(base,'runtime/gameqa.mjs'),capture],{cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
  reader=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
}
async function rpc(op,args={}){
  proc.stdin.write(JSON.stringify({op,id:++id,sid,...args})+'\n');
  const result=JSON.parse((await reader.next()).value);
  if(result.error)throw Error(result.error);
  return result.result;
}
async function stop(){const end=once(proc,'close');proc.stdin.end();assert.equal((await end)[0],0)}
async function until(check,tries=40){
  while(tries-->0){
    const state=await rpc('status');
    if(check(state))return state;
    await wait(240);
  }
  throw Error('Timeout');
}
start();console.log(cwd);
try{
  const launch=async()=>{({sid}=await rpc('start',{target:'markcheck',route:'no',controls:true,speech:true,mode:'manual',budget:12,measureFrames:true}))};
  await launch();
  await until(s=>s.events.length>=1);await rpc('stop');
  const partial=await until(s=>!s.active);
  assert(!partial.diagnostic.passed&&partial.events.length>=1);
  await launch();proof.sid=sid;
  for(const op of ['mark','pause','retro','update','merge','log','preview','reserve'])await assert.rejects(rpc(op),/标记自检/);
  let count=0;
  const s=await until(state=>{
    if(state.events.length>=count+10){count=state.events.length;console.log(count,state.segments,state.warning||'')}
    return !state.active;
  },215);
  proof.diagnostic=s.diagnostic;proof.duration=s.ms;proof.segments=s.segments;proof.stills=s.frames;
  console.log(s.diagnostic?.problems,s.diagnostic?.totals,s.diagnostic?.maxGap);
  assert(s.markCheck&&s.selfTest&&s.calibrate&&!s.route&&!s.controls&&!s.measureFrames&&!s.calls.length&&!s.budget);
  assert.equal(s.events.length,60);
  assert(s.diagnostic.passed&&s.segments>=7&&s.frames>=60);
  assert.equal(s.diagnostic.aligned,60);
  assert.equal(s.diagnostic.late,19);
  assert.equal(s.diagnostic.textCount,10);assert.equal(s.diagnostic.empty,10);
  const {dir}=await rpc('export');proof.report=dir;
  assert(!existsSync(join(dir,'controls.jsonl')));
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'标记自检.json'),'utf8')),s.diagnostic);
  const {session}=JSON.parse(readFileSync(join(dir,'evidence.json'),'utf8'));
  const paintTimes=new Map();
  if(decoder){
    const clips=readFileSync(join(dir,'media.jsonl'),'utf8').trim().split('\n').map(JSON.parse).filter(m=>m.type==='segment');
    proof.decoded=0;
    for(const m of clips){
      const raw=execFileSync(decoder,['-nostdin','-hide_banner','-loglevel','error','-xerror','-i',join(cwd,sid,m.file),
        '-vf','crop=448:44:24:170,format=gray','-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','pipe:1'],{windowsHide:true,maxBuffer:12*1024*1024});
      const stride=448*44;
      assert.equal(raw.length,m.frames*stride);
      for(let f=0;f<m.frames;f++){
        const read=(row,bits)=>{
          let value=0;
          for(let bit=0;bit<bits;bit++)if(raw[f*stride+row*448+bit*16+6]>120)value|=1<<bit;
          return value;
        };
        assert.equal(read(8,6),m.markerCodes[f]);
        paintTimes.set(m.file+'#'+f,read(32,28));proof.decoded++;
      }
    }
  }
  const events=session.events;
  assert.equal(new Set(events.map(e=>e.at)).size,60);
  for(const [i,e] of events.entries()){
    assert.equal(e.markId,i+1);assert.equal(e.key,'QA-'+String(i+1).padStart(3,'0'));
    assert.equal(e.ms,e.at);assert.equal(e.severity,'未定');
    assert.equal(e.gesture,['单击','双击','长按'][i%3]);
    assert.equal(e.priority,i%3===1?'优先':'常规');
    if(i%3===1)assert(e.secondAt>e.at&&e.secondAt-e.at<360);
    if(i%3===2){
      assert(e.heldAt-e.at>=450);
      assert.equal(e.voice,i%6===2?'text':'empty');
      if(i<59)assert(e.voiceAt>events[i+1].at);
    }
    const {file,frame,delta}=s.diagnostic.items[i];
    const item=(await rpc('detail',{key:e.key})).media.find(m=>m.file===file);
    assert(item&&Math.abs(item.start+item.captured[frame]-e.at)===delta&&delta<=100);
    assert.equal(item.markerCodes[frame],e.markId);
    if(decoder){
      const painted=paintTimes.get(file+'#'+frame);
      assert(painted>=e.at&&painted-e.at<=100);
      proof.maxPaintDelay=Math.max(proof.maxPaintDelay||0,painted-e.at);
    }
  }
  await stop();start();
  assert.deepEqual((await rpc('status')).diagnostic,s.diagnostic);
  const path=join(cwd,sid,s.diagnostic.items[15].file);
  renameSync(path,path+'.missing');
  try{const bad=await rpc('status');assert(!bad.diagnostic.passed&&bad.diagnostic.aligned<60)}
  finally{renameSync(path+'.missing',path)}
  assert((await rpc('status')).diagnostic.passed);
  proof.passed=true;
  console.log('PASS 60 recorded markers, delayed results, cancellation, restart, missing clip');
}finally{
  if(proc.exitCode===null)await stop();
  writeFileSync(join(cwd,'result.json'),JSON.stringify(proof,null,2));
}
