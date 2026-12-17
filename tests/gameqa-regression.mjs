// Same local case on independently recorded builds. No desktop or physical device input.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join,resolve,basename} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
const [parent,root]=process.argv.slice(2);
const cwd=mkdtempSync(join(parent,'regression-'));
const result={release:basename(root),passed:false,calibration:true};
let child,channel,sid,id=0;
function boot(){
  child=spawn(process.execPath,[resolve(root,'runtime/gameqa.mjs'),resolve(root,'native/Dimension-gameqa.exe')],{cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
  channel=createInterface({input:child.stdout})[Symbol.asyncIterator]();
}
async function close(){const end=once(child,'close');child.stdin.end();assert.equal((await end)[0],0)}
async function rpc(op,args={}){
  child.stdin.write(JSON.stringify({id:++id,sid,op,...args})+'\n');
  const r=JSON.parse((await channel.next()).value);
  assert.equal(r.id,id);if(r.error)throw Error(r.error);return r.result;
}
const opts={target:'demo',project:'内部校准',build:'Build-A',conditions:{device:'测试机',graphics:'高',scene:'背包',save:'起点 01'}};
const steps='进入背包，切换物品页',expected='道具完整显示';
let baseline;
async function record(build,changes={}){
  ({sid}=await rpc('start',{...opts,baseline,build,...changes}));
  let s;
  for(let i=0;i<100;++i){s=await rpc('status');if(s.frames)break;await delay(100)}
  assert(s.frames&&!s.route&&!s.controls&&s.calls.length===0);
  const {key}=await rpc('mark',{note:'检查道具'});
  await delay(1150);await rpc('stop');
  for(let i=0;i<100&&(await rpc('status')).active;i++)await delay(100);
  assert(!(await rpc('status')).active);
  return key;
}
const decide=(key,rev,outcome='未再出现',sameConditions=true)=>rpc('update',{key,rev,outcome,sameConditions,category:'画面',steps,expected,note:'检查道具',hits:0,trials:99});
const sign=digest=>rpc('signoff',{digest,confirm:true});
boot();
try{
  const key=await record('Build-A');
  const updated=await rpc('update',{key,rev:1,category:'画面',steps,expected,trials:12,hits:4});
  baseline={sid,key,rev:updated.e.rev};
  await assert.rejects(rpc('start',{...opts,project:'不同项目',baseline}),/同项目/);
  await assert.rejects(rpc('start',{...opts,baseline:{...baseline,rev:1}}),/已更新/);
  await assert.rejects(rpc('start',{...opts,baseline,build:''}),/构建版本/);
  await assert.rejects(rpc('start',{...opts,baseline,target:'1-2-3-4'}),/混用/);
  const b=await record('Build-B');
  let s=await rpc('regression');
  assert.equal(s.status,'待补证');assert.equal(s.count,0);
  await assert.rejects(sign(s.digest));
  const first=await decide(b,1,'仍可复现');
  assert.equal(first.e.trials,0);assert.equal(first.e.steps,steps);
  s=await rpc('regression');assert.equal(s.status,'仍可复现');assert.equal(s.hits,1);
  await assert.rejects(sign(s.digest));
  result.reproduced=s;
  const c=await record('Build-C');
  await decide(c,1,'未再出现',false);
  assert.equal((await rpc('regression')).count,0);
  await decide(c,2,'无法判断');
  assert.equal((await rpc('regression')).count,0);
  await decide(c,3);
  s=await rpc('regression');assert.equal(s.status,'待人工验收');assert.equal(s.count,1);assert.equal(s.hits,0);
  assert.equal((await rpc('compare',{other:baseline.sid})).regression.digest,s.digest);
  await assert.rejects(rpc('signoff',{digest:s.digest}),/核对/);
  await assert.rejects(sign(result.reproduced.digest),/核对/);
  assert.equal((await sign(s.digest)).status,'本轮已验收');
  await assert.rejects(sign(s.digest));await close();boot();
  result.reviewed=await rpc('regression');
  assert.equal(result.reviewed.status,'本轮已验收');
  assert.equal((await rpc('detail',baseline)).e.state,'待调查');
  const {dir}=await rpc('export');
  for(const ext of ['html','md','xml'])assert(readFileSync(join(dir,'Ratkin.'+ext),'utf8').includes('本轮已验收'));
  assert(readFileSync(join(dir,'复测结论.txt'),'utf8').includes(baseline.sid));
  assert.equal(JSON.parse(readFileSync(join(dir,'evidence.json'))).regression.count,1);
  const file=join(cwd,baseline.sid,result.reviewed.base.files[0].file);
  renameSync(file,file+'.moved');
  const missing=await rpc('regression');assert(missing.changed&&missing.count===0&&!missing.accepted);
  assert.equal(missing.status,'不可直接比较');result.lost=missing.blocks;
  renameSync(file+'.moved',file);
  const restored=await rpc('regression');
  assert(restored.changed&&!restored.accepted&&restored.status==='待人工验收');
  assert.notEqual(restored.digest,s.digest);
  await assert.rejects(sign(s.digest),/核对/);
  const extra=await rpc('retro',{position:s.items[0].ms,note:'同一标记重复补记'});
  await decide(extra.key,1);const conflict=await rpc('regression');
  assert.equal(conflict.count,1);assert(conflict.changed&&conflict.pending===1);
  await assert.rejects(sign(s.digest));
  const d=await record('Build-D',{conditions:{...opts.conditions,graphics:'低'}});
  await decide(d,1);
  s=await rpc('regression');assert.equal(s.count,0);assert(s.blocks.includes('画质与分辨率不同'));
  result.different=s.blocks;
  await rpc('update',{...baseline,steps:'换新步骤',expected,category:'画面'});
  assert((await rpc('regression')).blocks.some(v=>v.includes('原用例已改动')));
  result.passed=true;console.log('PASS per-event regression, drift, missing evidence, explicit review, restart and reports');
}finally{
  writeFileSync(join(cwd,'result.json'),JSON.stringify(result,null,2));console.log(cwd);
  if(child.exitCode==null)await close();
}
