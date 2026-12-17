// Wall-clock endurance check using only the packaged, non-activating
// calibration window. Closing that window stops the run. No real device
// input, voice, file import, models, standby override or OS setting changes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {basename,join,resolve} from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const [parent,release,minutes='120']=process.argv.slice(2);
const duration=Number(minutes)*60000;
assert(Number.isSafeInteger(duration)&&duration>=180000&&duration<=8*3600000);
const base=resolve(release),root=fs.mkdtempSync(join(parent,'soak-'+minutes+'m-'));
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const exe=join(base,'native/Dimension-gameqa.exe'),script=join(base,'runtime/gameqa.mjs');
const proof={release:basename(base),passed:false,minutes:+minutes,run:randomUUID(),calibrationOnly:true,
  started:new Date(),pid:process.pid,files:Object.fromEntries([exe,script,join(base,'runtime/gameqa-export.mjs'),join(base,'runtime/gameqa-domain.mjs')].map(f=>[basename(f),sha(f)])),marks:[]};
const data=join(root,'data');fs.mkdirSync(data);
let proc,reader,seq=0,sid;
const save=(name,v)=>fs.writeFileSync(join(root,name),JSON.stringify(v,null,2));
function connect(){
  proc=spawn(process.execPath,[script,exe],{cwd:data,windowsHide:true,stdio:['pipe','pipe','inherit']});
  reader=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
}
async function close(){
  if(proc.exitCode!=null||proc.signalCode)return;
  const wait=once(proc,'exit');proc.stdin.end();
  const timer=setTimeout(()=>proc.kill(),20000);
  try{assert.equal((await wait)[0],0)}finally{clearTimeout(timer)}
}
async function rpc(op,extra={}){
  const id=++seq;
  proc.stdin.write(JSON.stringify({id,sid,op,...extra})+'\n');
  let timer;
  try{
    const line=await Promise.race([reader.next(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('no reply to '+op)),15000)})]);
    assert(!line.done,'coordinator exited before reply');
    const res=JSON.parse(line.value);
    assert.equal(res.id,id);
    if(res.error)throw Error(res.error);
    return res.result;
  }finally{clearTimeout(timer)}
}
function stats(a){
  if(!a.length)return null;
  const n=a.length,v=a.slice().sort((x,y)=>x-y);
  return {n,min:v[0],max:v.at(-1),median:v[Math.floor(n/2)],p99:v[Math.ceil(n*.99)-1],mean:+(a.reduce((n,x)=>n+x,0)/n).toFixed(3)};
}
const start=performance.now(),points=[],requests=[],alerts=new Set();
let nextMark=125000,lastPoll=0,lastMessage=-1,delayMax=0,lastGood=0;
const line=p=>fs.appendFileSync(join(root,'progress.jsonl'),JSON.stringify(p)+'\n');
console.log('isolated calibration',root);
try{
  connect();
  ({sid}=await rpc('start',{target:'demo',mode:'smart',controls:true,speech:false,width:1280,fps:30,bitrate:6,
    overlay:0,project:'本机录制长测',build:minutes+' min',budget:0}));
  proof.sid=sid;proof.coordinator=proc.pid;save('start.json',proof);
  const ms=()=>Math.round(performance.now()-start);
  for(;;){
    const started=ms(),s=await rpc('status'),wall=ms(),roundtrip=wall-started;
    requests.push(roundtrip);
    assert(s.calibrate&&!s.selfTest&&!s.budget&&!s.route&&!s.calls.length&&s.controls);
    assert(!s.input||s.input.simulated);
    if(!s.active)throw Error('calibration closed before scheduled end: '+s.phase);
    if(s.warning)alerts.add(s.warning);
    delayMax=Math.max(delayMax,wall-lastPoll);lastPoll=wall;
    if(s.encoded>(points.at(-1)?.encoded??0))lastGood=wall;
    const p={time:new Date(),wall,ms:s.ms,phase:s.phase,roundtrip,presses:s.presses,encoded:s.encoded||0,
      kept:s.segments,stills:s.frames,retainedMiB:+(s.bytes/1048576).toFixed(2),writtenMiB:+((s.written||0)/1048576).toFixed(2),
      avgFps:+((s.encoded||0)*1000/Math.max(1,s.ms)).toFixed(3),queueDrop:s.skipped||0,encoderLost:s.encoderLost||0,
      sample:s.last?.ms,cpu:s.last?.groupCpu,ram:s.last?.groupRam,handles:s.last?.toolHandles??s.last?.handles,
      encoderPolicy:s.encoderPolicy,encoderSince:s.encoderSince,freeMiB:s.free};
    points.push(p);line(p);
    if(Math.floor(wall/60000)!==lastMessage){
      lastMessage=Math.floor(wall/60000);
      console.log(p.time.toISOString(),Math.floor(wall/1000)+'s',p.phase,p.encoded+' frames',p.presses+' simulated presses',p.ram+' MiB');
    }
    assert(s.free>=2048,'insufficient space for further sampling');
    assert(wall-lastGood<90000,'no new sealed frames for 90 seconds');
    // Preserve both sides of an encoder change even when the periodic
    // marks and the final two minutes would otherwise miss this boundary.
    const pinChange=s.encoderPolicy==='software-pressure'&&!proof.policyMark&&s.ms<duration-45000;
    if(s.ms>=nextMark||pinChange){
      const {key}=await rpc('mark',{note:pinChange?'编码切换校验':'校准时点 '+(proof.marks.length+1)});
      const at=(await rpc('detail',{key})).e.ms;
      proof.marks.push({key,at});
      if(pinChange)proof.policyMark=key;
      if(at>=nextMark-5000){
        nextMark+=900000;
        if(nextMark>duration-90000&&at<duration-90000)nextMark=duration-45000;
        if(at>=duration-90000)nextMark=Infinity;
      }
    }
    for(const mark of proof.marks.filter(x=>!x.firstCheck&&s.ms>=x.at+41000)){
      const detail=await rpc('detail',{key:mark.key});
      mark.firstCheck={coverage:detail.d.duration,excluded:detail.excluded.length,actions:detail.actions.length};
      save('checkpoints.json',proof.marks);
    }
    if(wall>=duration&&s.ms>=duration)break;
    await delay(Math.min(4000,Math.max(200,duration-wall)));
  }
  await rpc('stop');
  for(let i=0;i<80;i++){if(!(await rpc('status')).active)break;await delay(200)}
  const end=await rpc('status');
  assert(!end.active&&!end.calls.length&&end.phase==='已结束');
  proof.recordedMs=end.ms;proof.wallMs=ms();proof.encoded=end.encoded;proof.presses=end.presses;
  proof.queueDrop=end.skipped||0;proof.encoderLost=end.encoderLost||0;proof.retained=end.segments;
  proof.captureFps=+(end.encoded*1000/end.ms).toFixed(3);
  proof.longestPollingGapMs=delayMax;proof.alerts=[...alerts];proof.requests=stats(requests);
  proof.encoderPolicy=end.encoderPolicy;proof.encoderSince=end.encoderSince;
  const samples=points.filter(p=>p.wall>60000&&Number.isFinite(p.ram)&&Number.isFinite(p.cpu));
  for(const k of ['cpu','ram','handles']){
    const values=samples.map(p=>p[k]).filter(Number.isFinite),n=Math.min(75,Math.floor(values.length/3));
    proof[k]={...stats(values),initial:stats(values.slice(0,n))?.median,final:stats(values.slice(-n))?.median};
  }
  await close();connect();assert.equal((await rpc('home')).history.at(0).sid,sid);
  const restored=await rpc('status');
  assert.equal(restored.encoderPolicy,end.encoderPolicy);assert.equal(restored.encoderSince,end.encoderSince);
  for(const mark of proof.marks){
    const detail=await rpc('detail',{key:mark.key});
    mark.reopened={coverage:detail.d.duration,excluded:detail.excluded.length,actions:detail.actions.length};
    mark.exact=detail.e.ms===mark.at&&detail.d.duration.missing<=1000&&!detail.excluded.length&&
      detail.actions.length>50&&detail.actions.every(a=>a.simulated);
    if(mark.key===proof.policyMark){
      const clips=detail.media.filter(m=>m.type==='segment').sort((a,b)=>a.start-b.start);
      const i=clips.findIndex(m=>m.start===proof.encoderSince);
      assert(i>0&&clips[i-1].encoderPolicy==='auto'&&clips[i].encoderPolicy==='software-pressure');
      const gap=clips[i].start-(clips[i-1].start+clips[i-1].captured.at(-1));
      assert(gap>0&&gap<150);
      proof.changeGap=gap;
    }
  }
  let report=await rpc('export',{background:true});
  for(let i=0;report.state==='running'&&i<600;i++){
    await delay(250);report=await rpc('exportStatus',{job:report.id});
  }
  assert.equal(report.state,'done',JSON.stringify(report));
  proof.report=report.dir;
  const manifest=JSON.parse(fs.readFileSync(join(report.dir,'manifest.json')));
  assert.equal(manifest.sid,sid);
  for(const [name,meta] of Object.entries(manifest.files))assert.equal(sha(join(report.dir,name)),meta.sha256);
  proof.raw=manifest.counts;
  proof.checks={noLostFrames:!proof.queueDrop&&!proof.encoderLost,recordingRate:proof.captureFps>=27,
    elapsed:proof.wallMs>=duration&&proof.recordedMs>=duration&&delayMax<15000,
    samples:proof.raw.sample>=duration/1500,continuous:points.filter(p=>p.wall>15000).every(p=>p.wall-p.sample<6000),
    pinned:proof.marks.length>0&&proof.marks.every(x=>x.exact),integrity:!Object.keys(manifest.excluded).length,
    noAlerts:alerts.size===0,retention:end.segments<40+proof.marks.length*24,noModelCalls:end.calls.length===0};
  proof.passed=Object.values(proof.checks).every(Boolean);
}catch(e){proof.error=e.message}
finally{
  try{await close()}catch(e){proof.closeError=e.message;proof.passed=false}
  proof.finished=new Date();save('result.json',proof);
  console.log(root,proof.passed,proof.checks,proof.error||'');
  if(!proof.passed)process.exitCode=1;
}

