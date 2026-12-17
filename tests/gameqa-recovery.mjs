import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
const [parent,base]=process.argv.slice(2);
const root=mkdtempSync(join(parent,'gameqa-recovery-')),sid=randomUUID(),folder=join(root,sid);
mkdirSync(folder);
const capture=resolve(base,'native/Dimension-gameqa.exe');
const coordinator=resolve(base,'runtime/gameqa.mjs');
const opts=cwd=>({cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
let server,reader,id=0;
const start=()=>{server=spawn(process.execPath,[coordinator,capture],opts(root));reader=createInterface({input:server.stdout})[Symbol.asyncIterator]()};
async function rpc(op,args={}){
  server.stdin.write(JSON.stringify({op,id:++id,sid,...args})+'\n');
  const response=JSON.parse((await reader.next()).value);
  if(response.error)throw Error(response.error);
  return response.result;
}
async function close(){const done=once(server,'close');server.stdin.end();assert.equal((await done)[0],0)}
start();await rpc('home');await close();
// Simulate a coordinator interruption precisely between receipt publication and indexing.
const db=new DatabaseSync(join(root,'index.sqlite'));
const doc={sid,started:Date.now(),project:'校准',build:'fault-test',active:true,calibrate:true,stopping:true,ms:12,
  events:[],calls:[],phase:'录制中',frames:0,segments:0,bytes:0};
db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sid,doc.started,JSON.stringify(doc));db.close();
const child=spawn(capture,[],opts(folder));
const done=once(child,'close');
const receipts=[];
child.stdout.setEncoding('utf8');
createInterface({input:child.stdout}).on('line',l=>{
  const r=JSON.parse(l);
  if(r.type==='frame'||r.type==='segment')receipts.push(r);
});
child.stdin.write('{"calibrate":true,"fps":24}\n');
try{
  for(let i=0;i<150&&!receipts.some(m=>m.type==='segment'&&m.frames>50);i++)await sleep(100);
}finally{child.stdin.end('{"op":"stop"}\n');assert.equal((await done)[0],0)}
assert(receipts.every(m=>m.receipt));
const segment=receipts.find(m=>m.type==='segment'&&m.frames>50);
assert(segment);
const raw=readFileSync(join(folder,segment.file));
const markTime=Math.floor((segment.start+segment.end)/2);
writeFileSync(join(folder,'frame-999999.mp4'),'unfinished',{flag:'wx'});
writeFileSync(join(folder,'frame-999999.mp4.receipt'),'{}',{flag:'wx'});
start();
try{
  let s=await rpc('status');
  assert(!s.active&&!s.stopping);
  assert.equal(s.recovery.recovered,receipts.length);
  assert.equal(s.recovery.invalid,1);assert.equal(s.recovery.orphaned,1);
  assert(s.ms>=segment.end);
  const {key}=await rpc('retro',{position:markTime,note:'复查恢复的片段'});
  const original=await rpc('detail',{key});
  assert(original.media.find(m=>m.file===segment.file)?.recovered);
  assert.equal(original.excluded.length,0);
  const mutated=Buffer.from(raw);mutated[mutated.length-1]^=1;
  writeFileSync(join(folder,segment.file),mutated);
  const changed=await rpc('detail',{key});
  assert.equal(changed.excluded[0]?.why,'内容已变化');
  assert(changed.d.duration.missing>original.d.duration.missing);
  await assert.rejects(rpc('media',{file:segment.file}));
  await assert.rejects(rpc('update',{key,rev:1,state:'已验收',trials:2,hits:0,steps:'复查',expected:'正确显示'}));
  writeFileSync(join(folder,segment.file),raw);
  await rpc('update',{key,rev:1,state:'已验收',trials:2,hits:0,steps:'复查',expected:'正确显示'});
  const frame=receipts.find(m=>m.type==='frame');
  renameSync(join(folder,frame.file),join(folder,frame.file+'.absent'));
  const absent=await rpc('detail',{key});assert.equal(absent.excluded.length,1);assert.equal(absent.excluded[0].file,frame.file);
  assert.equal(absent.e.state,'待补证');assert.equal(absent.e.rev,3);
  assert.equal(absent.d.facts.videoMs,original.d.facts.videoMs);
  const {dir}=await rpc('export');assert(readFileSync(join(dir,'Ratkin.md'),'utf8').includes('已排除'));
  assert(!readFileSync(join(dir,'media.jsonl'),'utf8').includes(frame.file));
  await close();start();s=await rpc('status');
  assert.equal((await rpc('detail',{key})).media.length,original.media.length-1);
  assert.equal(s.segments,receipts.filter(x=>x.type==='segment').length);
  console.log(JSON.stringify({passed:true,sessionMs:s.ms,recovered:s.recovery.recovered,invalid:s.recovery.invalid,orphaned:s.recovery.orphaned,removedCoverageMs:changed.d.duration.missing-original.d.duration.missing,excluded:absent.excluded.length}));
}finally{await close()}

