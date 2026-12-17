// Isolated workload only. No desktop, physical input, microphone or API.
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,renameSync} from 'node:fs';
import {join,resolve,basename} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
const [parent,base]=process.argv.slice(2);
const cwd=mkdtempSync(join(parent,'bench-')),exe=resolve(base,'native/Dimension-gameqa.exe');
const child=spawn(process.execPath,[resolve(base,'runtime/gameqa.mjs'),exe],{cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
const result={passed:false,release:basename(base)};
let id=0,sid;
async function rpc(op,args={}){
  child.stdin.write(JSON.stringify({op,id:++id,sid,...args})+'\n');
  const r=JSON.parse((await reader.next()).value);if(r.error)throw Error(r.error);
  return r.result;
}
const start=async()=>{({sid}=await rpc('start',{target:'bench',controls:true,route:'invalid',speech:true,mode:'manual',fps:60,budget:1}))};
async function ended(limit){
  let index;
  for(let i=0;i<limit;i++){
    await wait(500);
    const s=await rpc('status');
    result.state=s;
    if(index!==s.bench.index||!s.active){
      console.log(cwd,s.bench.index,s.phase,s.bench.failure||'',s.warning||'',JSON.stringify(s.bench.rounds.at(-1)));
      index=s.bench.index;
    }
    if(!s.active)return s;
  }
  throw Error('timeout');
}
try{
  await start();await wait(350);await rpc('stop');
  const stop=await ended(20);
  assert(!stop.bench.result&&stop.bench.failure.includes('取消'));
  await start();
  for(const op of ['mark','overlay','pause','retro','log','preview','reserve','timeline'])await assert.rejects(rpc(op),/测量/);
  const s=await ended(360);
  assert(s.calibrate&&!s.selfTest&&!s.controls&&!s.route&&!s.budget&&!s.calls.length&&!s.presses&&!s.events.length);
  assert.equal(s.preferences.fps,30);
  const {dir}=await rpc('export');result.dir=dir;
  const read=name=>readFileSync(join(dir,name),'utf8');
  const lines=name=>read(name+'.jsonl').trim().split('\n').map(x=>JSON.parse(x));
  assert(!existsSync(join(dir,'controls.jsonl')));
  console.log(s.bench.result);
  assert(s.bench.result&&s.bench.rounds.length===9);
  assert(read('Ratkin.txt').includes('监测加录屏'));
  const metrics=lines('benchmark');
  assert.equal(metrics.length,9);
  for(const [i,r] of metrics.entries()){
    const t=s.bench.rounds[i].timing;
    assert(t);const p=t.peak;
    assert.equal(r.stagesUs.length,r.times.length);
    const gaps=r.times.map((ms,k)=>r.times[k-1]>=2000&&ms<=10000?Math.round((ms-r.times[k-1])*1000):0);
    assert.equal(p.intervalUs,Math.max(...gaps));assert.equal(t.over,gaps.filter(x=>x*120>2e6).length);
    assert.equal(p.loop+p.pump+p.planned+p.extra+p.draw+p.present,p.intervalUs);
    if(r.mode==='record'){
      assert(t.capture?.peakQueue>0);assert.equal(r.costs.dropped,0);
      const spans=r.costs.spansUs;
      for(const phase of ['copy','map','pixels','png','pngReceipt','mp4Receipt','open','write','finalize','index'])
        assert(spans.some(x=>x[0]===phase),phase);
      assert.equal(spans.filter(x=>x[0]==='write').length,s.bench.rounds[i].frames);
      const origin=Math.round(r.start*1000);
      const overlap=spans.filter(([,a,b])=>Math.max(a-origin,p.beginUs)<Math.min(b-origin,p.endUs));
      assert.equal(overlap.length,t.capture.overlap.length);
    }else assert.equal(t.capture,undefined);
  }
  assert(read('Ratkin.txt').includes('时间重合不能证明因果'));
  result.timingRounds=metrics.length;
  assert(lines('sample').some(r=>r.groupCpu>=r.toolCpu&&r.groupRam>r.toolRam&&r.indexRam>0));
  const media=lines('media');
  assert(media.every(m=>[3,5,7].includes(m.round)));
  const video=media.filter(m=>m.type==='segment');
  for(const i of [3,5,7])assert(video.filter(m=>m.round===i).length>=2);
  const file=join(cwd,sid,video[0].file);
  renameSync(file,file+'.hold');
  try{
    const gone=await rpc('status');assert(!gone.bench.result&&gone.bench.failure.includes('缺失'));
  }finally{renameSync(file+'.hold',file)}
  assert((await rpc('status')).bench.result);
  result.passed=true;
  console.log('PASS nine rounds, cancel, export and media check');
}finally{
  const end=once(child,'close');child.stdin.end();await end;
  writeFileSync(join(cwd,'result.json'),JSON.stringify(result,null,2));
}
