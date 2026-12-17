// Compare two real builds of the independent calibration window. Judge only the
// captured pixels before unblinding. No real inputs, models or desktop capture.
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {randomInt,createHash} from 'node:crypto';
import {join,resolve,basename} from 'node:path';
import {readFileSync,writeFileSync,mkdtempSync,copyFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
const [parent,base,previous,decoder]=process.argv.slice(2);
const cwd=mkdtempSync(join(parent,'blind-'));
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
const latest=resolve(base,'native/Dimension-gameqa.exe');
assert.notEqual(sha(previous),sha(latest));
const coordinator=resolve(base,'runtime/gameqa.mjs');
const options={target:'demo',project:'显示回归 · 校准窗口',mode:'full',controls:true,
  conditions:{device:'本机',graphics:'500 × 240',save:'启动',scene:'移动方块上方的按键提示行'}};
const steps='打开独立校准窗口，等待移动方块显示，观察标题和方块之间的状态行。';
const expected='显示毫秒时钟和模拟操作提示。';
const proof={passed:false,release:basename(base),calibrationOnly:true,steps,expected};
async function run(binary,label,baseline){
  const child=spawn(process.execPath,[coordinator,binary],{cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const events=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id=0,sid;
  const rpc=async(op,r={})=>{
    child.stdin.write(JSON.stringify({op,id:++id,sid,...r})+'\n');
    const line=JSON.parse((await events.next()).value);assert.equal(line.id,id);
    if(line.error)throw new Error(line.error);return line.result;
  };
  const until=async test=>{
    for(let i=0;i<120;i++){const s=await rpc('status');if(test(s))return s;await wait(100)}
    throw Error('capture timeout');
  };
  try{
    ({sid}=await rpc('start',{...options,build:label,baseline}));
    await until(s=>s.frames>0&&s.ms>=1000);
    const keys=[];
    for(let i=0;i<(baseline?2:1);i++){
      const {key}=await rpc('mark',{note:'核对状态行'});
      keys.push(key);
      await wait(1250);
    }
    await rpc('stop');const s=await until(s=>!s.active);
    assert.equal(s.calls.length,0);assert(s.calibrate&&s.segments);
    if(!baseline){
      const row=await rpc('update',{key:keys[0],rev:1,category:'画面',steps,expected,note:'状态行缺失'});
      return {key:row.e.key,rev:row.e.rev,sid};
    }
    const judged=[];
    for(const key of keys){
      const row=await rpc('detail',{key});
      const shot=row.media.filter(m=>m.type==='frame').sort((a,b)=>Math.abs(a.start-row.e.ms)-Math.abs(b.start-row.e.ms))[0];
      assert(shot&&Math.abs(shot.start-row.e.ms)<500);
      assert(!judged.some(x=>x.frame===shot.file),'two independently captured frames');
      const file=join(cwd,sid,shot.file);assert.equal(sha(file),shot.sha256);
      const x=execFileSync(decoder,['-v','error','-i',file,'-pix_fmt','gray','-f','rawvideo','pipe:1'],{cwd,windowsHide:true});
      assert.equal(x.length,500*240);
      const bright=(from,to)=>x.subarray(from*500,to*500).filter(c=>c>135).length;
      assert(bright(20,55)>100&&bright(120,160)>900,'header and moving square are present');
      const pixels=bright(60,92);
      assert(pixels===0||pixels>100,'ambiguous state line');
      const outcome=pixels>100?'未再出现':'仍可复现';
      const image=label+'-'+key+'.png';
      copyFileSync(file,join(cwd,image));
      await rpc('update',{key,rev:row.e.rev,category:'画面',steps,expected,sameConditions:true,outcome,note:'提示行亮像素 '+pixels});
      judged.push({key,ms:row.e.ms,frame:shot.file,pixels,outcome,image,sha256:shot.sha256});
    }
    const r=await rpc('regression');
    assert.equal(r.count,2);assert.equal(r.pending,0);
    assert.equal(r.hits,judged.filter(a=>a.outcome==='仍可复现').length);
    assert(!r.accepted);
    const {dir}=await rpc('export');
    copyFileSync(join(dir,'Ratkin.html'),join(cwd,label+'.html'));
    return {label,sid,judged,hits:r.hits,count:r.count,status:r.status};
  }finally{const end=once(child,'close');child.stdin.end();await end}
}
try{
  const baseline=await run(previous,'原始报告');
  const order=randomInt(2)?[latest,previous]:[previous,latest];
  proof.baseline=baseline;proof.runs=[];
  for(const [i,path] of order.entries())proof.runs.push(await run(path,i===0?'A':'B',baseline));
  writeFileSync(join(cwd,'before-unblind.json'),JSON.stringify(proof,null,2));
  for(const [i,test] of proof.runs.entries()){
    const fixed=order[i]===latest;
    test.version=fixed?'新版':'旧版';test.binaryHash=sha(order[i]);
    assert.equal(test.hits,fixed?0:2);
    assert.equal(test.status,fixed?'待人工验收':'仍可复现');
  }
  proof.passed=true;
  console.log('PASS blind comparison',proof.runs.map(r=>[r.label,r.version,r.hits,r.count,r.status]));
}finally{
  writeFileSync(join(cwd,'result.json'),JSON.stringify(proof,null,2));console.log(cwd);
}
