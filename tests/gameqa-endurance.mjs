// Accelerated, deterministic local storage workload. Does not launch the
// native collector, query an input device or stand in for a real-time soak.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {basename,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const [parent,release,mode='run']=process.argv.slice(2);
const base=resolve(release),root=fs.mkdtempSync(join(parent,'endurance-'));
const data=join(root,'data'),sid='bad00001-1111-4444-8888-000000000000',folder=join(data,sid);
fs.mkdirSync(folder,{recursive:true});
const dense=process.argv[5]==='dense',sec=28800,events=dense?960:480,rate=dense?120:60;
const json=JSON.stringify,parse=p=>JSON.parse(fs.readFileSync(p));
const result={release:basename(base),mode,hours:8,events,passed:false};
console.log(root);
let seq=0,child,reader;
const script=join(base,'runtime/gameqa.mjs');
const measurement="import fs from 'node:fs';process.once('exit',()=>fs.writeFileSync('../peak.json',JSON.stringify(process.resourceUsage())))";
async function open(){
  child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(measurement),script,join(base,'native/Dimension-gameqa.exe')],
    {windowsHide:true,cwd:data,stdio:['pipe','pipe','inherit']});
  reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  await rpc('home');
}
async function close(){
  if(!child||child.exitCode!=null||child.signalCode)return;
  const done=once(child,'exit');child.stdin.end();assert.equal((await done)[0],0);
}
async function rpc(op,params={}){
  const id=++seq;child.stdin.write(json({id,sid,op,...params})+'\n');
  const reply=JSON.parse((await reader.next()).value);
  assert.equal(reply.id,id);if(reply.error)throw Error(reply.error);
  return reply.result;
}
function fixture(){
  const db=new DatabaseSync(join(data,'index.sqlite'));
  const add=db.prepare('INSERT INTO entries VALUES(?,?,?,?)');
  const s={sid,started:1700000000000,project:'合成负载 · 8 小时',build:rate+' FPS',process:'local-test',calibrate:true,phase:'已结束',active:false,
    mode:'smart',ms:sec*1000,events:[],calls:[],controls:true,measureFrames:true,presentCount:sec*rate,presses:sec*(dense?6:3),
    segments:0,frames:0,bytes:0,preferences:{width:1280,fps:30,bitrate:6}};
  db.exec('BEGIN');
  for(let i=0;i<sec;i++){
    const t=i*1000;
    add.run(sid,'sample',t,json({ms:t,fps:60,frame:16.67,cpu:9,gpu:77,ram:4500,groupCpu:.12,groupRam:143,
      toolCpu:.1,toolRam:76,privateMb:3700,handles:340,origin:'DXGI',frameAt:t,low:56,p99:17.1}));
    add.run(sid,'presents',t+(dense?992:990),json({type:'presents',ms:t+(dense?992:990),times:Array.from({length:rate},(_,n)=>t+Math.round(n*1e6/rate)/1000)}));
    const extra=dense?[[815,['D']],[842,[]],[880,['Shift']],[905,[]],[935,['鼠标左']],[965,[]]]:[];
    for(const [off,held] of [[0,['W']],[140,['W','Space']],[330,['W']],[480,[]],[510,['手柄 A']],[790,[]],...extra]){
      const ms=t+off,heldSince=Object.fromEntries(held.map(k=>[k,k==='W'?t:ms]));
      add.run(sid,'controls',ms,json({type:'controls',ms,active:true,privacy:false,simulated:true,held,heldSince}));
    }
    if(i%(dense?30:60)===(dense?15:30)){
      const key='QA-'+String(s.events.length+1).padStart(3,'0');
      const line='校准记录 '+key;
      const e={key,at:t,ms:t,original:line,steps:'重复进入校准场景',expected:'保持帧率稳定',category:'性能',owner:'帧率鼠',
        priority:'常规',severity:'未定',state:'待调查',rev:1,last:t,count:1,trials:0,hits:0,trail:[]};
      s.events.push(e);
      add.run(sid,'log',t,json({ms:t,line,error:true,n:i}));
    }
  }
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sid,s.started,json(s));
  db.exec('COMMIT');db.close();
}
try{
  await open();await close();fixture();await open();
  const s=await rpc('status');
  assert.equal(s.events.length,events);assert.equal(s.samples.length,60);
  const start=performance.now();
  let job=await rpc('export',{background:true});
  result.replyMs=Math.round(performance.now()-start);
  if(mode!=='baseline'){
    assert.equal(job.state,'running');
    assert.equal((await rpc('export',{background:true})).id,job.id);
    result.maxReadMs=0;result.reads=0;
    while(job.state==='running'){
      await delay(60);
      const at=performance.now(),history=await rpc('home');
      assert.equal(history.history[0].sid,sid);
      job=await rpc('exportStatus',{job:job.id});
      result.maxReadMs=Math.max(result.maxReadMs,Math.round(performance.now()-at));result.reads++;
      assert(performance.now()-start<120000);
    }
    assert.equal(job.state,'done',json(job));
  }
  result.elapsedMs=Math.round(performance.now()-start);
  result.dir=job.dir;
  await close();
  result.peakMiB=Math.round(parse(join(root,'peak.json')).maxRSS/102.4)/10;
  const files=fs.readdirSync(job.dir);
  result.bytes=Object.fromEntries(files.map(k=>[k,fs.statSync(join(job.dir,k)).size]));
  const hash=async name=>{
    const h=createHash('sha256');let count=0;
    for await(const buf of fs.createReadStream(join(job.dir,name))){
      h.update(buf);let pos=-1;
      while((pos=buf.indexOf(10,pos+1))>=0)count++;
    }
    return {sha256:h.digest('hex'),lines:count};
  };
  result.files={};
  for(const name of files)result.files[name]=await hash(name);
  const inputs=sec*(dense?12:6);
  for(const [k,n] of Object.entries({'controls.jsonl':inputs,'按键操作.csv':inputs+1,'presents.jsonl':sec,'sample.jsonl':sec,'log.jsonl':events}))
    assert.equal(result.files[k].lines,n,k);
  assert(fs.readFileSync(join(job.dir,'Ratkin.md'),'utf8').includes('QA-480'));
  if(mode!=='baseline'){
    const manifest=parse(join(job.dir,'manifest.json'));
    assert.equal(manifest.events,events);
    for(const [k,f] of Object.entries(manifest.files)){
      assert.equal(result.files[k].sha256,f.sha256,k);
      assert.equal(result.bytes[k],f.bytes,k);
    }
    assert(result.maxReadMs<1000&&result.replyMs<1000);
    await open();
    const prior=await rpc('exportStatus',{job:job.id});assert.equal(prior.dir,job.dir);
    const detail=await rpc('detail',{key:'QA-480'});
    assert(detail.actions.length>=180&&detail.d.facts.dxgi.n>=3500);
  }
  result.passed=true;
}finally{
  await close();
  fs.writeFileSync(join(root,'result.json'),json(result,null,2));
  console.log({...result,files:undefined});
}
