// Actual window, real ETW and MP4, only simulated input. Requires Windows DXGI timing access.
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
const [parent,base]=process.argv.slice(2);
const cwd=mkdtempSync(join(parent,'dxgi-')),exe=resolve(base,'native/Dimension-gameqa.exe');
const child=spawn(process.execPath,[resolve(base,'runtime/gameqa.mjs'),exe],{cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
let id=0,sid;
async function rpc(op,args={}){
  child.stdin.write(JSON.stringify({op,id:++id,sid,...args})+'\n');
  const r=JSON.parse((await reader.next()).value);if(r.error)throw Error(r.error);
  return r.result;
}
try{
  ({sid}=await rpc('start',{target:'framecheck',speech:true,route:'invalid',mode:'manual'}));
  let s;
  for(let i=0;i<105;i++){await wait(220);s=await rpc('status');if(!s.active)break}
  const e=s.events[0];
  const detail=e?await rpc('detail',{key:e.key}):null;
  const report={sid,phase:s.phase,selfTest:s.selfTest,frameTrace:s.frameTrace,frameCode:s.frameCode,calibrate:s.calibrate,submitted:s.submitted,observed:s.presentCount,alerts:s.events.length,video:s.segments,stills:s.frames,timings:detail?.d.facts.dxgi,spikes:detail?.d.spikes,mark:e?.ms,inputs:detail?.actions.length,warning:s.warning,samples:s.samples.map(a=>[a.ms,a.fps,a.captureFps,a.p99])};
  report.diagnostic=s.diagnostic;report.release=resolve(base);
  console.log(cwd,JSON.stringify(report));writeFileSync(join(cwd,'result.json'),JSON.stringify(report,null,2));
  assert(s.diagnostic?.passed,JSON.stringify(s.diagnostic));
  assert(s.calibrate&&s.selfTest&&!s.active&&s.route===''&&s.calls.length===0);
  assert(s.submitted>120&&s.presentCount===s.submitted&&s.frameTrace==='ready');
  assert(s.segments>=2&&detail.actions.length>10&&detail.actions.every(x=>x.simulated));
  assert(s.samples.some(a=>a.origin==='DXGI'&&a.p99&&a.low&&a.fps!==a.captureFps));
  assert(detail.d.spikes.some(x=>x.ms>270&&x.ms<550&&Math.abs(x.at-e.ms-350)<120));
  assert(detail.d.facts.atMark.peak>270);
  const result=await rpc('export');assert(readFileSync(join(result.dir,'presents.jsonl'),'utf8').includes('times'));
  assert(readFileSync(join(result.dir,'Ratkin.html'),'utf8').includes('DXGI 成功提交'));
  console.log('PASS local DirectX diagnostic');
}finally{const end=once(child,'close');child.stdin.end();await end}

