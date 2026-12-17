// Interrupted worker, stale edits, repeated clicks and crash recovery.
// This fixture operates only on files it creates in a new test directory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {basename,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const [parent,base]=process.argv.slice(2);
const cwd=fs.mkdtempSync(join(parent,'jobproof-')),sid=randomUUID(),folder=join(cwd,sid);
const read=p=>JSON.parse(fs.readFileSync(p)),dbPath=join(cwd,'index.sqlite');
const json=JSON.stringify;
const proof={passed:false,release:basename(base)};
fs.mkdirSync(folder);
let child,reader,sequence=0;
console.log(cwd);
async function rpc(op,input={}){
  const id=++sequence;
  child.stdin.write(json({id,sid,op,...input})+'\n');
  const r=JSON.parse((await reader.next()).value);
  assert.equal(r.id,id);
  if(r.error)throw Error(r.error);
  return r.result;
}
async function open(){
  child=spawn(process.execPath,[resolve(base,'runtime/gameqa.mjs'),resolve(base,'native/Dimension-gameqa.exe')],
    {cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
  reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  await rpc('home');
}
async function end(kill=false){
  if(!child||child.exitCode!=null||child.signalCode)return;
  const done=once(child,'exit');
  if(kill)child.kill();else child.stdin.end();
  const [code]=await done;
  if(!kill)assert.equal(code,0);
}
function seed(){
  const db=new DatabaseSync(dbPath),add=db.prepare('INSERT INTO entries VALUES(?,?,?,?)');
  const s={sid,active:true,calibrate:true,controls:true,measureFrames:true,mode:'smart',ms:1,project:'隔离恢复',build:'模拟',started:1,
    events:[],segments:0,frames:0,bytes:0,calls:[],presses:0,presentCount:0};
  db.exec('BEGIN');
  for(let i=0;i<210;i++)s.events.push({at:60000+i,ms:60000+i,key:'QA-'+String(i+1).padStart(3,'0'),count:1,
    owner:'测试',category:'性能',state:'待调查',rev:1,original:'原始记录',trail:[],priority:'常规',severity:'未定'});
  for(let i=0;i<1201;i++){
    const held=i%2?[]:['Space'],ms=i*100;
    add.run(sid,'controls',ms,json({ms,held,active:true,simulated:true,heldSince:held.length?{Space:ms}:{}}));
  }
  // Force a release on the same millisecond as the last press during recovery.
  add.run(sid,'presents',120000,json({ms:120000,times:[119950,119970,120000]}));
  add.run(sid,'media',500,json({type:'frame',file:'frame-500.png',bytes:123,start:500,end:500,sha256:'invalid'}));
  add.run(sid,'media',110000,json({type:'frame',file:'frame-110000.png',bytes:1,start:110000,end:110000,sha256:'missing',locked:1}));
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sid,1,json(s));
  const expiring=db.prepare("SELECT ms FROM entries INDEXED BY qa_expiring WHERE sid=? AND kind='media' AND ms<? AND json_extract(data,'$.locked') IS NULL");
  assert.deepEqual(expiring.all(sid,120001).map(x=>x.ms),[500]);
  db.exec('COMMIT');db.close();
}
const start=()=>rpc('export',{background:true});
const status=job=>rpc('exportStatus',{job:job.id});
const half=async job=>{
  for(let i=0;i<400;i++){
    const r=await status(job);
    if(r.state==='running'&&r.percent>=5)return;
    await delay(8);
  }
  assert.fail('missing progress');
};
async function finish(job){
  for(let i=0;i<1600;i++){
    const r=await status(job);
    if(r.state!=='running')return r;
    await delay(10);
  }
  assert.fail('job timeout');
}
const drafts=()=>fs.readdirSync(folder).filter(p=>p.endsWith('.partial'));
const published=()=>fs.readdirSync(folder).filter(p=>p.startsWith('report-'));
try{
  await open();await end();seed();await open();
  const s=await rpc('status');assert.equal(s.active,false);assert.equal(s.presses,601);assert.equal(s.presentCount,3);
  const timeline=await rpc('timeline',{position:119900});
  assert.equal(timeline.actions[0].duration,0);assert(timeline.actions[0].interrupted);
  assert.equal(timeline.controls.at(-1).active,false);
  proof.counters=[s.presses,s.presentCount];
  const first=await start();assert.equal((await start()).id,first.id);
  await half(first);await assert.rejects(rpc('cancelExport',{job:'obsolete'}));
  await rpc('cancelExport',{job:first.id});
  assert.equal((await finish(first)).state,'cancelled');
  assert(!drafts().length&&!published().length);proof.cancelled=true;
  const second=await start();await half(second);
  await rpc('update',{key:'QA-001',rev:1,note:'新版记录',category:'性能',trials:0,hits:0});
  const stale=await finish(second);
  assert.equal(stale.state,'failed');assert(stale.stage.includes('更新'));
  assert(!drafts().length&&!published().length);
  assert.equal((await rpc('detail',{key:'QA-001'})).e.note,'新版记录');proof.edited=true;
  const third=await start();await half(third);assert.equal(drafts().length,1);
  await end(true);await open();assert.equal((await status(third)).state,'interrupted');
  assert(!drafts().length&&!published().length);proof.interrupted=true;
  const final=await finish(await start());
  assert.equal(final.state,'done',json(final));assert.equal(final.excluded,2);
  const manifest=read(join(final.dir,'manifest.json'));
  assert.equal(manifest.events,210);assert.equal(manifest.counts.media,0);assert.equal(manifest.counts.controls,1202);
  assert.equal(Object.keys(manifest.excluded).length,2);
  assert(fs.readFileSync(join(final.dir,'Ratkin.md'),'utf8').includes('新版记录'));
  assert.equal(published().length,1);await end();
  // Crash just after directory promotion, before writing the queue receipt.
  const db=new DatabaseSync(dbPath);
  db.prepare('UPDATE report_jobs SET data=? WHERE sid=?').run(json({...final,state:'running',dir:undefined}),sid);db.close();
  await open();const restored=await status(final);
  assert.equal(restored.state,'done');assert.equal(restored.dir,final.dir);assert.equal(restored.excluded,2);
  assert.equal((await rpc('status')).presses,601);
  assert.equal((await rpc('detail',{key:'QA-001'})).e.rev,2);
  proof.promoted=true;proof.passed=true;
}finally{
  await end();console.log(proof);fs.writeFileSync(join(cwd,'result.json'),json(proof,null,2));
}
