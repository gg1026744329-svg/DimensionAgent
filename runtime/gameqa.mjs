import {DatabaseSync} from 'node:sqlite';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {randomUUID,createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import fs from 'node:fs';
import {cpus,totalmem,arch} from 'node:os';
import {isMainThread} from 'node:worker_threads';
import {reportQueue,exportWorker} from './gameqa-export.mjs';
import {benchOrder,benchRound,benchResult} from './gameqa-domain.mjs';
import {heldSince,eventPosition,beforeStart} from './gameqa-domain.mjs';
import {markerLabel,recentMark,markerUpdate,endVoices,markerDiagnostic,closestPicture} from './gameqa-domain.mjs';
import {caseConditions,caseSnapshot,compareCase,outcomes} from './gameqa-domain.mjs';
import {states,categories,owners,classify,offset,keep,parseLine,text,evidence,transitions,frameIntervals,frameSummary,diagnostic} from './gameqa-domain.mjs';

const exe=resolve(process.argv[2]),root=process.cwd();
const db=new DatabaseSync('index.sqlite',{readOnly:!isMainThread});
if(isMainThread)db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sessions(sid TEXT PRIMARY KEY,started INTEGER, data TEXT); CREATE TABLE IF NOT EXISTS entries(sid TEXT,kind TEXT,ms INTEGER,data TEXT); CREATE INDEX IF NOT EXISTS by_time ON entries(sid,kind,ms);');
// Once an event has pinned a clip, later rotations need never scan its
// frame map again. Keep only unlocked, potentially expiring media here.
if(isMainThread)db.exec("CREATE INDEX IF NOT EXISTS qa_expiring ON entries(sid,ms) WHERE kind='media' AND json_extract(data,'$.locked') IS NULL");
const queue=isMainThread?reportQueue(db,new URL(import.meta.url)):null;
const updates=new Map();
const sql=s=>db.prepare(s),serial=JSON.stringify;
const insert=sql('INSERT INTO entries VALUES(?,?,?,?)');
const save=s=>isMainThread?sql('INSERT OR REPLACE INTO sessions VALUES(?,?,?)').run(s.sid,s.started,serial(s)):updates.set(s.sid,s);
const rows=(sid,kind,lo=0,hi=1e12,limit=500)=>sql('SELECT data FROM entries WHERE sid=? AND kind=? AND ms BETWEEN ? AND ? ORDER BY ms DESC,rowid DESC LIMIT ?').all(sid,kind,lo,hi,limit).reverse().map(r=>JSON.parse(r.data));
const need=(ok,message='请求参数有误')=>{if(!ok)throw new Error('QA '+message)};
const free=()=>{const x=fs.statfsSync(root);return Math.floor(x.bavail*x.bsize/1048576)};
const number=(v,d,max,min=0)=>Number.isInteger(v)?Math.max(min,Math.min(max,v)):d;
const pick=(v,list,d=list[0])=>list.includes(v)?v:d;
let live=null,worker=null,clock=0,base=0,closing=false;
let metrics={},latestKey='',repeat=0,mem=[],dumped=0,frameRows=[];
const processors=Math.max(1,cpus().length);
let coordinator,scene;
function toolUsage(r){
  const at=performance.now(),cpu=process.cpuUsage();
  r.indexRam=Math.round(process.memoryUsage.rss()/104857.6)/10;
  if(Number.isFinite(r.toolRam))r.groupRam=Math.round((r.toolRam+r.indexRam)*10)/10;
  if(coordinator&&at>coordinator.at&&at-coordinator.at<2000&&Number.isFinite(r.toolCpu)){
    const cost=cpu.user+cpu.system-coordinator.cpu.user-coordinator.cpu.system;
    r.indexCpu=Math.round(10*cost/(at-coordinator.at)/processors)/100;
    r.groupCpu=Math.round((r.toolCpu+r.indexCpu)*100)/100;
  }
  coordinator={at,cpu};
}
const folder=s=>join(root,s.sid);
const validFile=f=>/^frame-\d{1,14}\.(mp4|png)$/.test(f);
const verified=new Map();
function read(sid){
  if(live?.sid===sid&&live)return live;
  const data=sql('SELECT data FROM sessions WHERE sid=?').get(sid)?.data;
  need(data,'没有找到对应测试');return JSON.parse(data);
}
function list(){
  return sql("SELECT sid,started,json_extract(data,'$.project') project,json_extract(data,'$.build') build,json_extract(data,'$.ms') ms,json_extract(data,'$.plan.sid') baseline,json_extract(data,'$.plan.key') caseKey,json_extract(data,'$.preferences') prefs FROM sessions ORDER BY started DESC LIMIT 200").all()
    .map(({prefs,...item})=>({...item,...JSON.parse(prefs||'{}')}));
}
function endTrace(s){
  if(!s.measureFrames||!/^[0-9a-f-]{36}$/.test(s.sid))return;
  try{
    if(fs.realpathSync(folder(s))===folder(s))
      execFile(exe,['--recover-frames'],{cwd:folder(s),windowsHide:true,timeout:3000},()=>{});
  }catch{}
}
if(isMainThread)for(const {data} of sql("SELECT data FROM sessions WHERE json_extract(data,'$.active') OR json_type(data,'$.pending')='object'").all()){
  const s=JSON.parse(data);
  if(s.active){
    endTrace(s);s.active=false;s.phase='上次中断 · 已保留落盘证据';s.focus=false;s.stopping=false;s.paused=false;s.last=null;s.input=null;
    recoverMedia(s);
    endVoices(s);
    if(s.bench){s.bench.result=null;s.bench.failure='上次中断，保留已完成轮次。'}
  }
  if(s.pending){s.calls.at(-1).status='中断';s.pending=null;s.warning='分析中断，可手动重试'}
  save(s);
}
const send=o=>{if(worker?.stdin.writable)worker.stdin.write(serial(o)+'\n')};
const now=s=>s===live&&clock?Math.max(s.ms,base+Math.round(performance.now()-clock)):s.ms;
const event=(s,key)=>{const e=s.events.find(v=>v.key===key);need(e,'事件不存在');return e};
function mediaPath(s,file){
  need(/^[0-9a-f-]{36}$/.test(s.sid)&&validFile(file)&&fs.realpathSync(folder(s))===folder(s),'证据目录已更改');
  const p=join(folder(s),file);
  need(fs.lstatSync(p).isFile()&&fs.realpathSync(p)===p,'证据文件不可用');return p;
}
function checksum(p){
  const stat=fs.lstatSync(p,{bigint:true});
  need(stat.isFile()&&stat.size>0n&&stat.size<=41943040n,'片段大小异常');
  const tag=[stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join('-');
  if(verified.get(p)?.tag===tag)return verified.get(p);
  const info={tag,bytes:Number(stat.size),sha256:createHash('sha256').update(fs.readFileSync(p)).digest('hex')};
  if(verified.size>=512)verified.delete(verified.keys().next().value);
  verified.set(p,info);return info;
}
function integrity(s,m){
  try{
    const digest=checksum(mediaPath(s,m.file));
    return digest.sha256===m.sha256&&digest.bytes===m.bytes?'':'内容已变化';
  }catch{return '文件缺失或不可读'}
}
function readReceipt(p){
  const st=fs.lstatSync(p);
  need(st.isFile()&&st.size<65536&&fs.realpathSync(p)===p);
  return JSON.parse(fs.readFileSync(p,'utf8'));
}
function recordEncoder(s,r){
  if(!['software-pressure','software-retry','auto-retry'].includes(r.encoderPolicy))return;
  // Receipts can be recovered out of order. Keep the first segment of
  // the latest policy, including when older segments have since expired.
  if(r.encoderPolicy===s.encoderPolicy)s.encoderSince=Math.min(s.encoderSince,r.start);
  else if(s.encoderSince==null||r.start>=s.encoderSince){
    s.encoderPolicy=r.encoderPolicy;s.encoderSince=r.start;
  }
}
function commitMedia(s,r,recovered=false){
  const path=mediaPath(s,r.file),{sha256,bytes}=checksum(path);
  const receipt=path+'.receipt';
  if(r.receipt&&!recovered){
    const issued=readReceipt(receipt);
    need(issued.file===r.file&&issued.type===r.type&&issued.start===r.start&&issued.end===r.end&&
      issued.sha256===sha256&&issued.bytes===bytes,'媒体与采集回执不一致');
  }
  if(recovered){
    need(r.sha256===sha256&&r.bytes===bytes&&r.file==='frame-'+r.start+(r.type==='segment'?'.mp4':'.png'));
    need(Number.isInteger(r.start)&&r.start>=0&&Number.isInteger(r.end)&&r.end>=r.start&&r.end-r.start<=10000);
    need(r.type==='frame'||r.type==='segment');
    r.recovered=true;
  }else if(!r.receipt)s.warning='临时回执写入失败，正在直接校验媒体';
  r.bytes=bytes;r.sha256=sha256;
  const previous=rows(s.sid,'media',r.start,r.start).find(m=>m.file===r.file);
  if(!previous)insert.run(s.sid,'media',r.start,serial(r));
  if(previous)need(previous.sha256===sha256&&previous.bytes===bytes&&previous.end===r.end&&previous.type===r.type);
  // The sole removable object is our own per-file acknowledgement, never the media.
  if(r.receipt||recovered){
    try{if(fs.lstatSync(receipt).isFile()&&fs.realpathSync(receipt)===receipt)fs.unlinkSync(receipt)}catch{}
  }
  if(!previous){
    s.bytes+=bytes;s.written=(s.written||0)+bytes;
    if(r.type==='segment'){
      recordEncoder(s,r);
      s.encoded=(s.encoded||0)+r.frames;
      s.encoderLost=(s.encoderLost||0)+Math.max(0,(r.sourceFrames??r.frames)-r.frames);
    }
  }
  return !previous;
}
function recoverMedia(s){
  try{
    need(/^[0-9a-f-]{36}$/.test(s.sid)&&fs.realpathSync(folder(s))===folder(s));
    const names=fs.readdirSync(folder(s));
    let recovered=0,invalid=0;
    for(const name of names.filter(x=>x.endsWith('.receipt')&&validFile(x.slice(0,-8)))){
      try{
        const r=readReceipt(join(folder(s),name));
        need(r.file+'.receipt'===name);
        if(commitMedia(s,r,true))recovered++;
      }catch{invalid++}
    }
    const indexed=new Set();s.bytes=0;s.frames=0;s.segments=0;
    let encoded=0,lost=0;
    for(const row of sql("SELECT data FROM entries WHERE sid=? AND kind='media'").iterate(s.sid)){
      const m=JSON.parse(row.data);
      indexed.add(m.file);s.bytes+=m.bytes;
      if(m.type==='segment'){
        recordEncoder(s,m);
        s.segments++;encoded+=m.frames||0;
        lost+=Math.max(0,(m.sourceFrames??m.frames)-m.frames);
      }else s.frames++;
      s.ms=Math.max(s.ms,m.end);
    }
    const last=sql('SELECT max(ms) latest FROM entries WHERE sid=?').get(s.sid);
    s.ms=Math.max(s.ms,last.latest||0,...s.events.map(e=>e.at));
    s.encoded=Math.max(s.encoded||0,encoded);
    s.encoderLost=Math.max(s.encoderLost||0,lost);
    s.written=Math.max(s.written||0,s.bytes);
    // Raw batches are durable before their five-second session summary.
    // Rebuild counters and close a held chord at the last observed time.
    if(s.measureFrames){
      s.presentCount=sql("SELECT coalesce(sum(json_array_length(data,'$.times')),0) n FROM entries WHERE sid=? AND kind='presents'").get(s.sid).n;
    }
    if(s.controls){
      let previous;
      s.presses=0;
      for(const row of sql("SELECT data FROM entries WHERE sid=? AND kind='controls' ORDER BY ms,rowid").iterate(s.sid)){
        const state=JSON.parse(row.data);
        s.presses+=state.held.filter(k=>!previous?.held.includes(k)).length;
        previous=state;
      }
      if(previous?.active)insert.run(s.sid,'controls',s.ms,serial({type:'controls',ms:s.ms,active:false,held:[],
        heldSince:{},simulated:!!previous.simulated,privacy:false,interrupted:true}));
    }
    const orphaned=names.filter(n=>validFile(n)&&!indexed.has(n));
    s.recovery={recovered,invalid,orphaned:orphaned.length,files:orphaned.slice(0,40)};
    s.warning='中断恢复 · 补回 '+recovered+' 份证据，'+orphaned.length+' 个未封存文件不计入覆盖';
    s.trailEnd=s.ms;
  }catch{s.warning='中断后无法核对证据目录，已保留上次索引'}
}
function clean(s){
  if(s.mode==='full')return;
  for(const r of sql("SELECT rowid,data FROM entries INDEXED BY qa_expiring WHERE sid=? AND kind='media' AND ms<? AND json_extract(data,'$.locked') IS NULL").all(s.sid,s.ms-120000)){
    const m=JSON.parse(r.data);
    if(keep(m,s.ms,s.events,s.mode)){
      if(m.end<s.ms-120000)sql("UPDATE entries SET data=json_set(data,'$.locked',1) WHERE rowid=?").run(r.rowid);
      continue;
    }
    try{
      fs.unlinkSync(mediaPath(s,m.file));sql('DELETE FROM entries WHERE rowid=?').run(r.rowid);
      if(m.type==='segment')s.segments--;else s.frames--;
      s.bytes=Math.max(0,s.bytes-m.bytes);verified.delete(join(folder(s),m.file));
    }
    catch{s.warning='旧缓冲未能清理，已保留文件'}
  }
}
function heads(s,hint=''){
  const count=s.events.filter(e=>!['已撤销','已验收'].includes(e.state)).length;
  send({op:'heads',frame:(s.last?.origin||'游戏')+' '+(s.last?.fps??'—')+' FPS    '+(s.last?.frame??'—')+' ms',queue:'鼠族  ·  '+count+' 待查   '+s.segments+' 段已校验',hint});
}
function create(s,r,signature=''){
  const at=r.ms??now(s),original=text(r.note),category=pick(r.category,categories,classify(original));
  if(signature){
    const other=s.events.findLast(e=>e.signature===signature&&at-e.last<=30000&&e.state==='待调查');
    if(other&&at-other.at<30000){other.last=at;other.count++;other.rev++;other.advice='';save(s);return other}
    if(s.events.length>=900)return;
  }
  need(s.events.length<1000,'本场标记已满，请另开一场');
  const key='QA-'+String(s.events.length+1).padStart(3,'0');
  const when=r.position==null?eventPosition(at,original):{ms:r.position};
  const e={key,at,...when,original,category,owner:owners[categories.indexOf(category)],signature,
    priority:'常规',state:category==='优化建议'?'体验建议':'待调查',severity:'未定',rev:1,last:at,count:1,trials:0,hits:0,trail:[]};
  if(Number.isSafeInteger(r.markId))Object.assign(e,{markId:r.markId,
    gesture:r.snapshot?'截图':r.category==='待分类'?'单击':'分类标记',dispatchMs:r.delay});
  if(s.plan&&!signature&&!r.snapshot&&(!r.category||r.category==='待分类')){
    const {category,steps,expected}=s.plan;
    Object.assign(e,{attempt:true,category,steps,expected,owner:'验收鼠',state:'待回归',outcome:'未判定',sameConditions:false});
  }
  s.events.push(e);save(s);
  if(s===live)heads(s,'已记 '+key+' · '+e.owner+' 跟进');
  if(s===live&&s.mode!=='monitor'&&!r.native&&s.focus&&!offset(original))send({op:'shot',snapshot:!!r.snapshot});
  return e;
}
function frames(s,r){
  if(!s.measureFrames)return;
  const ms=Math.ceil(r.times.at(-1)??r.ms);
  if(r.dropped){s.lossCount=(s.lossCount||0)+1;s.warning='有丢失的帧事件，已分开统计';frameRows=[]}
  if(r.reset)frameRows=[];
  insert.run(s.sid,'presents',ms,serial(r));
  s.presentCount=(s.presentCount||0)+r.times.length;
  if(r.multiple)s.multiple=true;
  if(!s.focus||r.dropped)return;
  frameRows.push(r);frameRows=frameRows.slice(-12);
  const intervals=frameIntervals(frameRows,ms-8000,ms);
  const baseline=frameSummary(intervals);
  if(!baseline||baseline.n<40||r.multiple)return;
  const spike=intervals.find(x=>x.at>=r.times[0]&&x.ms>=Math.max(100,4*baseline.median));
  if(spike&&!s.selfTest&&!s.bench)create(s,{ms:Math.round(spike.at),category:'性能',note:'DXGI 提交间隔 '+spike.ms.toFixed(1)+' ms，附近中位数 '+baseline.median+' ms。请排除加载或转场。'},'dxgi-gap');
}
function sample(s,r){
  toolUsage(r);
  r.written=s.written||0;
  if(s.mode==='monitor')delete r.captureFps;
  for(const [k,m] of Object.entries(metrics))if(r.ms-m.at<=2400)r[k]=m.value;
  if(r.fps!=null||r.frame!=null)r.origin='日志';
  const latest=frameRows.at(-1)?.times.at(-1);
  if(latest!=null&&r.ms-latest<1500){
    const list=frameIntervals(frameRows,latest-5000,latest);
    const recent=frameSummary(list.filter(x=>x.at>=latest-1100));
    if(recent&&recent.n>=3){
      const roll=frameSummary(list);
      Object.assign(r,{origin:'DXGI',fps:recent.fps,frame:recent.frame,peak:recent.peak,p99:roll.p99,low:roll.low,intervals:roll.n,frameAt:latest});
    }
  }
  s.last=r;insert.run(s.sid,'sample',r.ms,serial(r));
  // Repainting the same log sample is not a second observation. High GPU load
  // on its own is normal for an uncapped game.
  const k=r.frame>=60||r.fps<25?'性能':r.ping>=200||r.loss>=5?'网络':'';
  const measuredAt=k==='性能'?(r.frameAt??Math.max(r.frame>=60?metrics.frame?.at||0:0,r.fps<25?metrics.fps?.at||0:0)):
    Math.max(r.ping>=200?metrics.ping?.at||0:0,r.loss>=5?metrics.loss?.at||0:0);
  if(!k){latestKey='';repeat=0}
  else if(s.lastMetric!==measuredAt||k!==latestKey){
    s.lastMetric=measuredAt;
    repeat=k===latestKey?repeat+1:1;latestKey=k;
    if(repeat===3&&!s.selfTest&&!s.bench)create(s,{ms:r.ms,category:k,note:k+'指标连续三次越线，待核实'},k);
  }
  if(Number.isFinite(r.privateMb)){
    mem.push([r.ms,r.privateMb]);mem=mem.filter(([at])=>r.ms-at<=180000);
    if(!s.bench&&mem.length>150&&r.privateMb>mem[0][1]*1.25+200&&mem.slice(-15).every(([,n])=>n>mem[0][1]+200)){
      create(s,{ms:r.ms,category:'内存',note:'进程私有内存三分钟内持续偏高，待观察回落'},'memory');mem=[];
    }
  }
  heads(s);
}
function receive(s,r){
  if(s!==live)return;
  if(s.bench)r.round=s.bench.index;
  s.ms=Math.max(s.ms,r.ms);
  if(!clock){clock=performance.now();base=r.ms}
  switch(r.type){
    case 'ready':s.phase=s.mode==='manual'?'手动待命':'等待目标前台';s.process=r.process;s.pid=r.pid;break;
    case 'overlay':s.overlay=s.preferences.overlay=r.value;break;
    case 'frameSource':s.frameTrace=r.ready?'ready':'unavailable';s.frameCode=r.code;break;
    case 'backlog':s.skipped=r.skipped;s.warning='编码积压，跳过 '+r.skipped+' 帧，可降低录制帧率或分辨率';break;
    case 'diagnostic':s.submitted=r.submitted;s.testStart=r.start;break;
    case 'presents':frames(s,r);break;
    case 'focus':s.focus=r.active;if(!r.active){s.phase=s.paused?'已暂停':'失焦暂停';s.last=null;repeat=0;mem=[];metrics={};frameRows=[]}
      else if(s.mode==='manual')s.phase='手动待命';else if(s.mode==='monitor')s.phase='仅监测 · 无画面';break;
    case 'pause':s.paused=r.paused;s.phase=r.paused?'已暂停':'等待目标前台';break;
    case 'source':s.phase=({gap:'画面中断',buffering:'正在校验首段',stills:'等待截图',manual:'手动待命',paused:'已暂停'})[r.state];if(r.reason)s.warning=r.reason;break;
    case 'conflict':s.warning='快捷键冲突 · '+(r.hotkey===12?'Ctrl+Alt+F12':r.hotkey===13?'Ctrl+F'+s.markKey:r.hotkey===14?'Ctrl+Alt+F7':r.hotkey>20?'数字 '+(r.hotkey-20):'F'+(r.hotkey===8?s.markKey:r.hotkey));break;
    case 'error':case 'degraded':s.warning=r.reason;if(r.reason.includes('编码'))s.stills=true;break;
    case 'targetExit':s.end='目标窗口已关闭';break;
    case 'emergency':s.end='已急停';break;
    case 'review':{
      const latest=recentMark(s.events);
      if(!latest){heads(s,'还没有可回查的标记');break}
      s.review=Date.now();s.reviewKey=latest.key;heads(s,'请切回工作台查看 '+latest.key);break;
    }
    case 'sample':sample(s,r);break;
    case 'controls':{
      if(!s.controls)break;
      s.presses+=r.held.filter(key=>!s.input?.held.includes(key)).length;
      r.heldSince=heldSince(s.input,r);
      s.input=r;
      insert.run(s.sid,'controls',r.ms,serial(r));break;
    }
    case 'frame':case 'segment':{
      if(!commitMedia(s,r))break;
      if(r.type==='segment'){s.segments++;if(s.focus&&!s.paused)s.phase='录制中'}
      else{
        s.frames++;if(s.stills||s.phase==='等待截图')s.phase='仅截图';
        if(!s.bench&&r.dark&&s.darkAt!=null&&r.start-s.darkAt>=4000){
          create(s,{ms:r.start,native:true,category:'画面',note:'连续关键帧接近全黑，请排除转场、加载和窗口采集限制'},'dark');
          s.darkAt=r.start;
        }else if(!r.dark)s.darkAt=null;
        else if(s.darkAt==null)s.darkAt=r.start;
      }
      clean(s);break;
    }
    case 'mark':{
      if(!Number.isSafeInteger(r.markId)||r.markId<1||r.mark!==r.ms||s.events.some(e=>e.markId===r.markId)){
        s.markFaults=(s.markFaults||0)+1;s.warning='标记编号异常，请回查时间线';break;
      }
      const e=create(s,{...r,native:true,note:s.selfTest&&!s.markCheck?'校准窗口在第 5 秒暂停提交约 350 ms':''});
      if(s.selfTest&&!s.markCheck)s.testKey=e.key;
      break;
    }
    case 'markerDone':if(s.markCheck)s.markDone=true;break;
    case 'priority':case 'hold':case 'voice':{
      const e=markerUpdate(s.events,r);
      if(!e){s.markFaults=(s.markFaults||0)+1;s.warning='无法核对标记回执，原事件已保留';break}
      if(r.type==='priority')heads(s,e.key+' · 已提升为优先');
      if(r.type==='voice')heads(s,e.key+' · '+(e.voice==='text'?'已附口述':'语音未识别，已留标记'));
      break;
    }
  }
  if(!['sample','controls','presents'].includes(r.type)||s.ms-dumped>=5000){save(s);dumped=s.ms}
}
function stop(s,why){
  if(s.stopping)return;
  s.stopping=true;s.end=why;s.phase='封存中';send({op:'stop'});
  if(s.bench)scene?.stdin.end();
  const child=worker;
  setTimeout(()=>{if(child&&worker===child){s.end='采集超时 · 已保留落盘部分';child.kill()}},7000).unref();
}
// No caller-supplied HWND, recording preferences, route or input flags cross
// this boundary. The scene and the real collector have separate lifetimes.
function runRound(s,mode){
  return new Promise((resolveRound,rejectRound)=>{
    const options={cwd:folder(s),windowsHide:true,stdio:['pipe','pipe','ignore']};
    const renderer=scene=spawn(exe,['--qa-scene'],options);
    let child,baseQpc,start,series,costs,failed,closingRound=false,sceneClosed=false,collectorClosed=true,killTimer;
    const offset=now(s),index=s.bench.index;
    const timeout=setTimeout(()=>finish('场景或采集器超时'),24000);
    const done=()=>{
      if(!collectorClosed||!sceneClosed)return;
      clearTimeout(timeout);clearTimeout(killTimer);
      scene=worker=null;
      if(s.stopping||failed||!series)return rejectRound(new Error(failed||'测量已取消'));
      try{
        if(mode!=='off')start=series.startQpc-baseQpc;
        need(Number.isFinite(start)&&start>=offset-1);
        const data={mode,start,round:index,times:series.times,skipped:series.skipped,queue:s.skipped,trace:s.frameTrace,
          stagesUs:series.stagesUs,costs};
        insert.run(s.sid,'benchmark',Math.floor(start),serial(data));
        const select=kind=>rows(s.sid,kind,offset).filter(x=>x.round===index);
        resolveRound(benchRound(data,select('sample'),select('media')));
      }catch{rejectRound(new Error('轮次证据写入失败'))}
    };
    function finish(reason){
      if(reason)failed=reason;
      if(closingRound)return;
      closingRound=true;
      if(!collectorClosed)send({op:'stop'});else renderer.stdin.end();
      killTimer=setTimeout(()=>{
        failed='封存超时';
        if(!collectorClosed)child.kill();
        if(!sceneClosed)renderer.kill();
      },7500);
    }
    function go(){if(!s.stopping&&!closingRound){start=now(s);renderer.stdin.write('G')}}
    function collect(token){
      child=worker=spawn(exe,[],options);collectorClosed=false;
      child.stdin.on('error',()=>{});
      child.on('error',()=>finish('采集器无法启动'));
      createInterface({input:child.stdout}).on('line',line=>{
        try{
          const r=JSON.parse(line);
          if(r.type==='costTrace'){
            costs={spansUs:r.spansUs,dropped:r.dropped,peakQueue:r.peakQueue};
            return;
          }
          receive(s,r);
          if(r.type==='ready'){
            if(r.pid!==renderer.pid||!Number.isFinite(r.baseQpc))return finish('采集对象不符');
            baseQpc=r.baseQpc;go();
          }
          if(r.type==='error'||r.type==='degraded'&&r.reason.includes('编码'))finish(r.reason);
        }catch{finish('采集数据校验失败')}
      });
      child.once('close',code=>{
        collectorClosed=true;worker=null;
        if(!closingRound||code!==0){failed='采集提前结束';if(code!==0){endTrace(s);recoverMedia(s)}}
        renderer.stdin.end();done();
      });
      send({...s.preferences,benchWindow:true,target:token,offset,monitor:mode==='monitor',measureFrames:true});
    }
    renderer.stdin.on('error',()=>{});
    renderer.on('error',()=>finish('校准程序无法启动'));
    renderer.once('close',code=>{
      sceneClosed=true;
      if(!closingRound||code!==0)finish('DirectX 场景不可用或被关闭');
      done();
    });
    createInterface({input:renderer.stdout}).on('line',line=>{
      if(s.stopping||closingRound)return;
      try{
        const msg=JSON.parse(line);
        if(msg.type==='scene'&&msg.pid===renderer.pid&&Number(msg.target.split('-')[1])===renderer.pid){
          if(mode==='off')go();else collect(msg.target);
        }else if(msg.type==='series'&&Array.isArray(msg.times)){series=msg;finish()}
        else finish('校准窗口校验失败');
      }catch{finish('场景数据无效')}
    });
  });
}
async function runBench(s){
  const b=s.bench;
  try{
    for(const mode of benchOrder){
      if(s.stopping)break;
      b.index++;b.mode=mode;s.phase='测量中';s.skipped=0;s.last=null;s.focus=false;mem=[];repeat=0;
      s.frameTrace=mode==='off'?'off':'starting';coordinator=null;frameRows=[];
      save(s);
      const round=await runRound(s,mode);
      b.rounds.push(round);s.ms=now(s);save(s);
    }
    b.result=benchResult(b.rounds);
    if(!b.result)b.failure='数据不足，检查各轮记录后再测。';
  }catch(error){
    b.failure=error.message;
  }finally{
    if(s.stopping)b.failure=s.end==='已结束'?'已取消，保留完成的轮次。':s.end;
    if(b.failure)b.result=null;
    s.ms=now(s);s.phase=b.result?'测量完成':s.stopping?'测量停止':'测量未完成';
    s.active=false;s.focus=false;s.stopping=false;live=null;save(s);
    if(closing)process.exit(0);
  }
}
function checkedBench(s){
  const b=s.bench;
  if(!b.result)return b;
  const clips=rows(s.sid,'media').filter(m=>m.type==='segment');
  if(clips.reduce((n,m)=>n+m.frames,0)!==b.result.groups[2].frames||clips.some(m=>integrity(s,m)))
    return {...b,result:null,failure:'录像缺失或已变化，无法核对测量结果。'};
  return b;
}
function start(r){
  need(!live,'已有一场测试正在进行');need(free()>1024,'磁盘不足 1 GiB');
  const bench=r.target==='bench',markCheck=r.target==='markcheck',selfTest=r.target==='framecheck'||markCheck,calibrate=bench||r.target==='demo'||selfTest;
  if(bench)r={target:'bench',mode:'full',project:'录屏开销校准',build:'720p · 30 FPS',budget:0,overlay:0};
  if(markCheck)r={target:'markcheck',mode:'smart',project:'标记自检',build:'60 次模拟 · 39 秒',budget:0,overlay:0};
  else if(selfTest)r={target:'framecheck',controls:true,mode:'smart',project:'本机自检',build:'DXGI · 12 秒',budget:0};
  need(calibrate||/^\d+-\d+-\d+-\d+$/.test(r.target),'请先选择窗口');
  const sid=randomUUID(),s={sid,project:text(r.project,60)||'本地测试',build:text(r.build,50)||'未标版本',started:Date.now(),
    mode:pick(r.mode,['smart','full','manual','stills','monitor']),overlay:number(r.overlay,1,3),markKey:number(r.markKey,8,8,1),
    route:text(r.route,200),budget:number(r.budget,3,30),calibrate,ms:0,active:true,phase:'正在连接',events:[],calls:[],bytes:0,frames:0,segments:0};
  s.preferences={mode:s.mode,key:s.markKey,overlay:s.overlay,fps:number(r.fps,30,60,5),width:number(r.width,1280,1920,640),bitrate:number(r.bitrate,6,20,1),corner:number(r.corner,0,3),font:number(r.font,15,24,12),alpha:number(r.alpha,220,255,90)};
  s.selfTest=selfTest;s.markCheck=markCheck;s.controls=r.controls===true;s.presses=0;s.measureFrames=(selfTest&&!markCheck)||(r.measureFrames!==false&&!calibrate);
  s.conditions=caseConditions(r.conditions);
  // Coarse local comparison only. Avoid account, host name, serial numbers and device ids.
  s.machine=[arch(),cpus()[0]?.model,Math.round(totalmem()/1073741824)].join('/');
  if(r.baseline){
    const source=read(r.baseline.sid),e=event(source,r.baseline.key);
    need(!source.active&&!source.selfTest&&source.project===s.project,'只能复测同项目中已结束的普通场次');
    need(source.calibrate===calibrate,'校准与实际游戏不可混用，请重选目标');
    need(e.rev===r.baseline.rev,'原事件已更新，请重新选择用例');
    need(e.state!=='已撤销'&&!e.merged&&e.steps&&e.expected,'先补齐原事件步骤和预期，使用未撤销、未合并的事件');
    need(s.build!=='未标版本','请填写本轮构建版本');
    s.plan=caseSnapshot(source,e);
    const label=text(r.baseline.buildNote,50);
    if(source.build==='未标版本'&&label&&label!=='未标版本'){
      s.plan.build=label;s.plan.annotated=true;
    }
  }
  if(!calibrate)s.preferences.measureFrames=s.measureFrames;
  s.frameTrace=s.measureFrames?'starting':'off';frameRows=[];
  s.stills=s.mode==='stills';fs.mkdirSync(folder(s));save(s);
  metrics={};mem=[];coordinator=null;repeat=clock=base=dumped=0;
  if(bench){
    live=s;clock=performance.now();s.measureFrames=true;
    s.bench={rounds:[],index:0};
    void runBench(s);return {sid};
  }
  const child=spawn(exe,[],{cwd:folder(s),windowsHide:true,stdio:['pipe','pipe','ignore']});
  worker=child;live=s;
  child.stdin.on('error',()=>{});child.on('error',()=>{s.end='采集器启动失败'});
  createInterface({input:child.stdout}).on('line',line=>{
    try{receive(s,JSON.parse(line))}catch{stop(s,'保存失败 · 已停止采集')}
  });
  child.on('close',code=>{
    if(code!==0){endTrace(s);if(code!==4)recoverMedia(s)}
    endVoices(s);
    s.active=false;s.stopping=false;s.focus=false;s.phase=s.end||(code===4?'目标已变化，请重选窗口':code?'采集中断':'已结束');
    s.ms=now(s);s.input=null;worker=live=null;save(s);if(closing)process.exit(0);
  });
  send({...s.preferences,calibrate,selfTest:selfTest&&!markCheck,markCheck,target:r.target,manual:s.mode==='manual',monitor:s.mode==='monitor',stills:s.stills,markKey:s.markKey,speech:!calibrate&&r.speech===true,controls:s.controls,measureFrames:s.measureFrames});
  return {sid};
}
if(isMainThread)setInterval(()=>{
  if(live&&!live.stopping){
    try{if(free()<512){clean(live);if(free()<512)stop(live,'可用空间不足 512 MiB，已停止')}}
    catch{stop(live,'磁盘检查失败')}
  }
},2000).unref();
function inputs(s,lo,hi){
  if(!s.controls)return [];
  const prior=lo>0?rows(s.sid,'controls',0,lo-1,1):[];
  return prior.concat(rows(s.sid,'controls',lo,hi,8000));
}
function detail(s,e){
  const early=beforeStart(e);
  const lo=Math.max(0,e.ms-60000),hi=early?-1:e.ms+30000;
  const excluded=[];
  const media=rows(s.sid,'media',Math.max(0,lo-7000),hi).filter(m=>m.end>=lo).filter(m=>{
    const why=integrity(s,m);
    if(why)excluded.push({file:m.file,start:m.start,end:m.end,why});
    return !why;
  });
  const samples=rows(s.sid,'sample',lo,hi),logs=rows(s.sid,'log',lo,hi,80);
  // The boundary clips can begin before the event window or extend beyond
  // it. Keep the per-frame overlay in sync even while stepping into those tails.
  const through=Math.max(hi,...media.map(m=>m.end));
  const controls=inputs(s,Math.min(lo,...media.map(m=>m.start)),through);
  const actions=transitions(controls,Math.min(now(s),through))
    .filter(a=>a.start<=hi&&a.end>=lo);
  const batches=s.measureFrames&&!early?rows(s.sid,'presents',lo,hi+3000):[];
  const d=evidence(e,samples,media,logs,actions,batches);
  if(excluded.length)d.check.unshift(excluded.length+' 份媒体缺失或变化，已排除');
  if(e.attempt)d.check=d.check.filter(v=>v!=='未复测');
  if(e.attempt){
    if(!e.sameConditions)d.check.push('复测条件待确认');
    if(!['仍可复现','未再出现'].includes(e.outcome))d.check.push('结果'+e.outcome);
  }
  if(e.state==='已验收'&&d.check.length&&s.events.includes(e)){
    e.state='待补证';e.rev++;
    e.trail=[...e.trail,{ms:now(s),owner:'验收鼠',state:'待补证 · 证据复核未通过'}].slice(-32);
    save(s);
  }
  return {e:early?{...e,beforeStartMs:early}:e,d,samples,logs,media,controls,actions,excluded,marker:markerLabel(e),picture:closestPicture(media,e.ms,s.markCheck?e.markId:null)};
}
function regression(s,events){
  need(s.plan&&!s.active,'请先结束本轮复测');
  let source,original;
  try{
    source=read(s.plan.sid);
    original=detail(source,event(source,s.plan.key));
  }catch{original=null}
  const rows=events||s.events.filter(e=>e.attempt&&e.state!=='已撤销'&&!e.merged).map(e=>detail(s,e));
  const result=compareCase(s,source,original,rows.filter(row=>!row.e.merged&&row.e.state!=='已撤销'));
  // Include every outcome revision, referenced media hashes and the original revision.
  const epoch=s.signoffs?.filter(x=>x.invalidated).length||0;
  result.digest=createHash('sha256').update(serial([epoch,result])).digest('hex');
  const last=s.signoffs?.at(-1);
  if(last&&!last.invalidated&&last.digest===result.digest&&result.status==='待人工验收'){
    result.status='本轮已验收';result.accepted=last.at;
  }else if(last){
    result.changed=true;
    // Returning a missing file may restore comparability, never a stale approval.
    if(!last.invalidated){last.invalidated=Date.now();save(s);return regression(s,events)}
  }
  return result;
}
function update(s,r){
  const e=event(s,r.key);
  need(e.rev===r.rev,'有新证据或编辑，请重新打开事件');
  const category=pick(r.category,categories,e.category);
  const next={...e,category,owner:pick(r.owner,[...owners,'硬件鼠','用例鼠','验收鼠','缺陷记录鼠'],owners[categories.indexOf(category)]),
    severity:pick(r.severity,['未定','阻断','严重','一般','轻微']),priority:r.priority==='优先'?'优先':'常规',
    note:text(r.note),steps:text(r.steps,900),expected:text(r.expected),state:pick(r.state,states,e.state),
    trials:number(r.trials,0,9999),hits:number(r.hits,0,9999),rev:e.rev+1};
  if(e.attempt){
    need(next.state!=='已验收','请在复测汇总核对整轮结果后验收');
    need(!s.active,'本轮结束后再判定结果');
    need(outcomes.includes(r.outcome),'请选择本次复测结果');
    need(s.plan&&next.steps===s.plan.steps&&next.expected===s.plan.expected&&next.category===s.plan.category,'复测用例不可改写，请从原事件发起新复测');
    next.outcome=r.outcome;next.sameConditions=r.sameConditions===true;
    next.trials=0;next.hits=0;
    if(next.state!=='已撤销')next.state=next.outcome==='仍可复现'?'待调查':next.outcome==='无法判断'?'待补证':'待回归';
  }
  need(next.hits<=next.trials,'出现次数不能超过复测次数');
  if(next.state==='已验收')need(!next.hits&&!detail(s,next).d.check.length,'需要补齐证据与复测记录，且问题未再次出现');
  if(category!==e.category)next.advice='';
  next.trail=[...e.trail,{ms:now(s),owner:next.owner,state:next.state,at:Date.now(),outcome:next.outcome,sameConditions:next.sameConditions}].slice(-32);
  Object.assign(e,next);save(s);return detail(s,e);
}
function log(s,r){
  need(s===live&&s.focus&&Array.isArray(r.lines)&&r.lines.length<=200,'日志需要前台测试窗口');
  let n=number(r.line,0,1e9);
  for(const value of r.lines){
    const line=text(value,500),p=parseLine(line);
    n++;if(!line||!Object.keys(p).length)continue;
    const ms=now(s);
    if(p.error){
      insert.run(s.sid,'log',ms,serial({ms,line,n,error:true}));
      const sig=createHash('sha256').update(line.replace(/[0-9]+/g,'#')).digest('hex');
      create(s,{ms,category:'日志',note:'日志异常 · 第 '+n+' 行'},sig);
    }
    delete p.error;
    for(const [k,value] of Object.entries(p))metrics[k]={value,at:ms};
  }
  return {n};
}
function verifyMarks(s){
  const files=rows(s.sid,'media'),valid=files.filter(m=>!integrity(s,m));
  return markerDiagnostic(s,valid,files.length-valid.length);
}
async function handle(r){
  const op=r.op;
  if(op==='windows'){
    const {stdout}=await promisify(execFile)(exe,['--windows'],{timeout:5000,windowsHide:true});
    return {windows:JSON.parse(stdout),free:free()};
  }
  if(op==='start')return start(r);
  if(op==='home')return {history:list(),live:live?.sid,free:free()};
  if(op==='exportStatus')return queue.status(r.sid,r.job);
  if(op==='cancelExport')return queue.cancel(r.sid,r.job);
  const s=read(r.sid);
  if(s.bench)need(['stop','status','export'].includes(op),'测量只支持查看、停止和导出');
  if(s.markCheck)need(['stop','status','export','media','detail','timeline'].includes(op),'标记自检只支持查看、停止和导出');
  if(op==='status'){
    const test=s.selfTest&&!s.markCheck&&!s.active?s.events.find(e=>e.key===s.testKey):null;
    const check=s.selfTest&&!s.active?s.markCheck?verifyMarks(s):diagnostic(s,test&&detail(s,test)):undefined;
    const {events,pending,...info}=s;
    // Never show a historical sign-off as current without a fresh evidence check.
    delete info.signoffs;
    if(!s.active)info.exportJob=queue.status(s.sid);
    if(s.bench)info.bench=checkedBench(s);
    return {...info,diagnostic:check,ms:now(s),busy:pending?.key,free:free(),events:events.map(e=>{
      const {key,category,ms,owner,state,count,priority,original,note,merged,attempt,outcome}=e;
      return {key,category,ms,beforeStartMs:beforeStart(e)||undefined,owner,state,count,priority,merged,attempt,outcome,marker:markerLabel(e),label:(note||original||markerLabel(e)||'现场标记').slice(0,72)};
    }).reverse(),samples:rows(s.sid,'sample',0,1e12,60)};
  }
  if(op==='media'){
    const at=Number(r.file.slice(6,-4));
    const item=rows(s.sid,'media',at,at).find(m=>m.file===r.file);
    need(item,'该片段尚未落盘或已过期');
    need(!integrity(s,item),'证据已变化，请刷新事件');return {};
  }
  if(op==='log'){need(!s.selfTest,'自检不接收外部日志');return log(s,r)}
  if(['pause','overlay','stop','mark'].includes(op)){
    need(s===live&&!s.stopping,'采集已经结束');
    need(!s.selfTest||op==='stop','校准正在自动进行');
    if(op==='stop')stop(s,'已结束');
    if(op==='pause')send({op,value:!!r.value});
    if(op==='overlay'){s.overlay=s.preferences.overlay=number(r.value,1,3);send({op,value:s.overlay})}
    if(op==='mark')return {key:create(s,{category:r.category,note:r.note,snapshot:r.snapshot}).key};
    return {};
  }
  if(op==='timeline'){
    const pos=number(r.position,0,s.ms);
    const all=rows(s.sid,'media',Math.max(0,pos-6500),pos+60000,100);
    const media=all.filter(m=>!integrity(s,m));
    const controls=inputs(s,Math.max(0,pos-6500),pos+66000);
    const actions=transitions(controls,Math.min(s.ms,pos+66000)).filter(a=>a.start>=pos&&a.start<pos+60000);
    return {media,excluded:all.length-media.length,position:pos,controls,actions};
  }
  if(op==='retro'){
    need(!s.active&&Number.isInteger(r.position)&&r.position>=0&&r.position<=s.ms,'请先结束测试，再补记指定时刻');
    return {key:create(s,{ms:r.position,position:r.position,note:r.note}).key};
  }
  if(op==='detail')return detail(s,event(s,r.key));
  if(op==='regression')return regression(s);
  if(op==='signoff'){
    const report=regression(s);
    need(report.digest===r.digest&&r.confirm===true,'复测记录有变化，请重新核对');
    need(report.status==='待人工验收','仅能验收条件可比、已逐项判定、证据齐备且均未再出现的复测');
    s.signoffs=[...(s.signoffs||[]),{digest:report.digest,at:Date.now(),count:report.count}];
    save(s);return regression(s);
  }
  if(op==='update')return update(s,r);
  if(op==='merge'){
    const e=event(s,r.key);
    if(r.rev!=null)need(e.rev===r.rev,'记录有新修改，请刷新证据再合并');
    if(r.into){
      const dest=event(s,r.into);
      need(e!==dest&&!dest.merged&&!s.events.some(a=>a.merged===e.key),'不能循环合并');
      e.merged=dest.key;
    }else delete e.merged;
    e.rev++;save(s);return {};
  }
  if(op==='compare'){
    const old=read(r.other);
    need(old.sid!==s.sid&&s.project===old.project,'只能对比同项目的两场测试');
    const summary=t=>({build:t.build,process:t.process,events:t.events.map(e=>({key:e.key,category:e.category,steps:e.steps,expected:e.expected,hits:e.hits,trials:e.trials}))});
    const linked=s.plan?.sid===old.sid?s:old.plan?.sid===s.sid?old:null;
    return {current:summary(s),previous:summary(old),regression:linked&&!linked.active?regression(linked):undefined};
  }
  if(op==='export')return queue.start(s,r.background===true);
  if(op==='preview'||op==='reserve'){
    need(s.route&&s.route===r.route,'本场未授权这条线路');
    const e=event(s,r.key),facts=detail(s,e).d.facts;
    const digest=createHash('sha256').update(serial([s.sid,e.key,e.rev,facts,s.route])).digest('hex');
    if(op==='preview')return {facts,digest};
    need(!s.pending&&s.calls.length<s.budget,'正在分析或已达本场调用上限');
    need(r.digest===digest&&r.confirm===true,'证据已变化，请重新预览');
    need(!s.calls.some(c=>c.digest===digest&&c.status==='完成'),'已有本次分析');
    const ticket=randomUUID(),item={key:e.key,rev:e.rev,route:s.route,digest,status:'处理中',time:Date.now()};
    s.pending={...item,ticket};s.calls.push(item);save(s);
    return {facts,ticket,sid:s.sid};
  }
  if(op==='finish'){
    const a=s.pending;need(a&&a.ticket===r.ticket);
    const e=event(s,a.key),call=s.calls.at(-1),answer=text(r.text,5000);
    Object.assign(call,{input:r.input,output:r.output,cached:r.cached});
    const fingerprint=createHash('sha256').update(serial([s.sid,e.key,e.rev,detail(s,e).d.facts,s.route])).digest('hex');
    call.status=!answer?'失败':a.digest===fingerprint?'完成':'旧版本';
    if(call.status==='完成')e.advice=answer;
    else if(answer)call.archived=answer;
    s.pending=null;save(s);return {status:call.status};
  }
  need(false,'未知操作');
}
if(!isMainThread){
  exportWorker({db,read,detail,integrity,checkedBench,verifyMarks,regression,updates});
}else{
const channel=createInterface({input:process.stdin});
channel.on('line',async line=>{
  let id;
  try{
    const r=JSON.parse(line);id=r.id;
    const result=await handle(r);
    process.stdout.write(serial({id,result})+'\n');
  }catch(error){process.stdout.write(serial({id,error:error.message?.startsWith('QA ')?error.message.slice(3):'本地操作失败，请核对目标、文件权限和磁盘空间'})+'\n')}
});
channel.on('close',()=>{closing=true;if(live)stop(live,'客户端已退出');else process.exit(0)});
}

