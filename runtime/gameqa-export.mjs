// Generate reports off the capture coordinator. Only the coordinator can
// update a session or promote a finished directory. Each draft has its own
// random name, and never contains the original screenshots or recordings.
import {Worker,workerData,parentPort} from 'node:worker_threads';
import fs from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {reports,caseText,benchText,controlCsv} from './gameqa-domain.mjs';

const json=JSON.stringify;
const allowed=/^(?:Ratkin\.(?:txt|md|html|xml)|(?:manifest|evidence|标记自检)\.json|(?:controls|media|sample|log|presents|benchmark)\.jsonl|按键操作\.csv|复测结论\.txt)$/;
const hash=data=>createHash('sha256').update(data).digest('hex');
const requireQa=(v,msg)=>{if(!v)throw new Error('QA '+msg)};
const failure=e=>e.message?.startsWith('QA ')?e.message.slice(3):e.code==='ENOSPC'?'空间不足，原始证据已保留':'导出失败，请检查磁盘空间和目录权限';
function paths({sid,id}){
  requireQa([sid,id].every(v=>/^[a-f0-9-]{36}$/.test(v)),'报告编号无效');
  const folder=join(process.cwd(),sid);
  requireQa(fs.realpathSync(folder)===folder,'证据目录已变化');
  return {draft:join(folder,'.qa-'+id+'.partial'),dir:join(folder,'report-'+id)};
}
function unusedDraft(job){
  try{
    const {draft}=paths(job);
    if(!fs.lstatSync(draft).isDirectory()||fs.realpathSync(draft)!==draft)return;
    for(const name of fs.readdirSync(draft)){
      if(!allowed.test(name))continue;
      const file=join(draft,name);
      if(fs.lstatSync(file).isFile()&&fs.realpathSync(file)===file)fs.unlinkSync(file);
    }
    fs.rmdirSync(draft);
  }catch{} // Never remove unknown files, user media, or a committed report.
}
function committed(job){
  const {dir}=paths(job),p=join(dir,'manifest.json');
  if(!fs.lstatSync(p).isFile()||fs.realpathSync(p)!==p||fs.statSync(p).size>65536)return;
  const m=JSON.parse(fs.readFileSync(p,'utf8'));
  if(m.job===job.id&&m.sid===job.sid&&m.files?.['evidence.json'])return {dir,excluded:Object.keys(m.excluded||{}).length};
}
const done=(job,dir)=>({...job,state:'done',stage:'已完成',percent:100,dir,finished:Date.now()});
export function reportQueue(db,script){
  db.exec('CREATE TABLE IF NOT EXISTS report_jobs(sid TEXT PRIMARY KEY,data TEXT NOT NULL)');
  const put=db.prepare('INSERT OR REPLACE INTO report_jobs VALUES(?,?)');
  const get=db.prepare('SELECT data FROM report_jobs WHERE sid=?');
  const session=db.prepare('SELECT data FROM sessions WHERE sid=?');
  const store=job=>put.run(job.sid,json(job));
  let active;
  function status(sid,id){
    const job=active?.job.sid===sid?active.job:JSON.parse(get.get(sid)?.data||'null');
    requireQa(!id||job?.id===id,'导出任务已更换，请重新打开测试记录');
    return job;
  }
  for(const {data} of db.prepare("SELECT data FROM report_jobs WHERE json_extract(data,'$.state')='running'").all()){
    const job=JSON.parse(data);
    let report;
    try{report=committed(job)}catch{}
    if(!report)unusedDraft(job);
    store(report?{...done(job,report.dir),excluded:report.excluded}:{...job,state:'interrupted',stage:'上次导出中断，原始证据已保留，可重新导出'});
  }
  function cancel(sid,id){
    requireQa(id&&status(sid,id),'找不到对应的导出');
    if(active?.job.id===id){
      Atomics.store(active.flag,0,1);
      active.job.stage='正在取消';
    }
    return status(sid,id);
  }
  function launch(s){
    requireQa(!s.active,'请先结束测试');
    requireQa(!s.pending,'专项分析尚未完成，请稍后再导出');
    if(active){
      requireQa(active.job.sid===s.sid,'另一场测试正在导出，请稍后重试');
      return active;
    }
    const job={sid:s.sid,id:randomUUID(),started:Date.now(),state:'running',percent:0,stage:'准备校验'};
    const {draft,dir}=paths(job);
    const flag=new Int32Array(new SharedArrayBuffer(4));
    const revisions=[s.sid,...(s.plan?[s.plan.sid]:[])].map(id=>[id,hash(session.get(id)?.data||'')]);
    const cancelled=()=>Atomics.load(flag,0)!==0;
    store(job);
    const finished=new Promise(resolve=>{
      let settled=false,worker,result,error;
      function complete(){
        if(settled)return;
        settled=true;
        let final;
        try{
          requireQa(!cancelled(),'已取消导出，原始证据已保留');
          requireQa(!error&&result,error||'导出进程提前结束，请重新导出');
          // Recheck for edits, late analysis, or a newer sign-off before
          // accepting the snapshot. A stale job must never overwrite them.
          for(const [id,version] of revisions)
            requireQa(version===hash(session.get(id)?.data||''),'导出期间记录已更新，请按最新内容重新导出');
          if(result.updated.length){
            db.exec('BEGIN IMMEDIATE');
            try{
              for(const row of result.updated){
                requireQa(revisions.some(([id])=>id===row.sid),'记录不匹配');
                db.prepare('UPDATE sessions SET data=? WHERE sid=?').run(json(row),row.sid);
              }
              db.exec('COMMIT');
            }catch(e){db.exec('ROLLBACK');throw e}
          }
          requireQa(fs.realpathSync(draft)===draft,'临时目录已变化');
          fs.renameSync(draft,dir);
          final={...done(job,dir),excluded:result.excluded};
        }catch(e){
          unusedDraft(job);
          final={...job,state:cancelled()?'cancelled':'failed',stage:failure(e),finished:Date.now()};
        }
        // A disk error here is recoverable. Startup checks the manifest
        // after an interrupted commit rather than publishing a draft.
        try{store(final)}catch{}
        active=null;
        resolve(final);
      }
      try{
        worker=new Worker(script,{workerData:{job,flag},argv:[process.argv[2]]});
        worker.on('message',msg=>{
          if(msg.error)error=msg.error;
          else if(msg.ready)result=msg;
          else if(!cancelled())Object.assign(job,{stage:msg.stage,percent:msg.percent});
        });
        worker.on('error',()=>{error='后台导出异常，已保留原始证据'});
        worker.once('exit',complete);
      }catch{queueMicrotask(complete)}
    });
    return active={job,flag,finished};
  }
  async function start(s,background){
    const work=launch(s);
    if(background)return work.job;
    // Preserve the immediate response for short legacy exports. Never make
    // the native JSON bridge wait its entire 10-second timeout.
    let timer;
    try{
      const res=await Promise.race([work.finished,new Promise(resolve=>{timer=setTimeout(()=>resolve(work.job),4000)})]);
      requireQa(['done','running'].includes(res.state),res.stage);
      return res;
    }finally{clearTimeout(timer)}
  }
  return {status,start,cancel};
}

// One bounded text buffer per open file. Check short writes explicitly,
// and flush every file before publishing the final manifest.
function stream(path){
  const fd=fs.openSync(path,'wx'),digest=createHash('sha256');
  let chunk='',bytes=0,closed=false;
  function flush(){
    if(!chunk)return;
    const buf=Buffer.from(chunk);
    for(let i=0;i<buf.length;){
      const size=fs.writeSync(fd,buf,i,buf.length-i);
      if(!size)throw new Error('write');
      i+=size;
    }
    digest.update(buf);bytes+=buf.length;chunk='';
  }
  return {
    append(s){chunk+=s;if(chunk.length>=65536)flush()},
    finish(){
      try{flush();fs.fsyncSync(fd);return {bytes,sha256:digest.digest('hex')}}
      finally{closed=true;fs.closeSync(fd)}
    },
    close(){if(!closed){closed=true;fs.closeSync(fd)}}
  };
}
// Summaries only need identifiers, nearby measurements and outcomes.
// Write full per-event details to evidence.json immediately, including
// controls and all video time mappings, for existing readers.
function summaryRow({e,d,media,samples,excluded}){
  return {e,excluded,d:{bug:d.bug,test:d.test,analysis:d.analysis,check:d.check,
    facts:{videoMs:d.facts.videoMs,atMark:d.facts.atMark}},
    samples:e.attempt?samples.filter(x=>Math.abs(x.ms-e.ms)<=2000):[],
    media:media.map(({file,sha256,start,end,width,height})=>({file,sha256,start,end,width,height}))};
}

export function exportWorker({db,read,detail,integrity,checkedBench,verifyMarks,regression,updates}){
  const {job,flag}=workerData;
  const streams=[],files={},counts={};
  let last=-1;
  function progress(stage,percent){
    requireQa(!Atomics.load(flag,0),'已取消导出');
    const n=Math.floor(percent);
    if(n!==last){parentPort.postMessage({stage,percent:n});last=n}
  }
  try{
    const s=read(job.sid);
    requireQa(!s.active&&s.sid===job.sid,'请先结束测试');
    const {draft}=paths(job);
    fs.mkdirSync(draft);
    function output(name){
      requireQa(allowed.test(name)&&fs.realpathSync(draft)===draft,'报告目录已变化');
      const out=stream(join(draft,name));streams.push(out);
      return {write:out.append,finish(){files[name]=out.finish()}};
    }
    const file=(name,content)=>{const out=output(name);out.write(content);out.finish()};
    if(s.bench)s.bench=checkedBench(s);
    const events=s.events.filter(e=>e.state!=='已撤销');
    const summaries=[],excluded=new Map(),included=new Set(),evidence=output('evidence.json');
    evidence.write('{"events":[');
    for(const [i,e] of events.entries()){
      progress('核对事件与画面',1+58*i/events.length);
      const row=detail(s,e);
      for(const m of row.media){
        requireQa(!excluded.has(m.file),'导出期间媒体有变化，请重新核对');
        included.add(m.file);
      }
      for(const m of row.excluded)requireQa(!included.has(m.file),'导出期间媒体有变化，请重新核对');
      for(const m of row.excluded)excluded.set(m.file,m.why);
      summaries.push(summaryRow(row));
      evidence.write((i?',':'')+json(row));
    }
    progress('生成缺陷和用例',59);
    const summary=s.plan?regression(s,summaries):undefined;
    evidence.write('],"session":'+json(s)+(summary?',"regression":'+json(summary):'')+'}');
    evidence.finish();
    const report=s.bench?{txt:benchText(s.bench)}:reports(s,summaries,summary);
    for(const [ext,content] of Object.entries(report))file('Ratkin.'+ext,content);
    if(summary)file('复测结论.txt',caseText(summary));
    if(s.markCheck)file('标记自检.json',json(verifyMarks(s)));
    const labels={media:'校验录像和截图',sample:'写入硬件与帧率',benchmark:'写入校准结果',log:'写入日志',controls:'写入按键操作',presents:'写入提交时间'};
    const kinds=['media','sample',s.bench?'benchmark':'log',...(s.controls?['controls']:[]),...(s.measureFrames?['presents']:[])];
    const total=db.prepare('SELECT count(*) n FROM entries WHERE sid=? AND kind=?');
    const select=db.prepare('SELECT data FROM entries WHERE sid=? AND kind=? ORDER BY ms,rowid');
    for(const [i,kind] of kinds.entries()){
      const count=total.get(s.sid,kind).n;
      let index=0,previous;
      const lines=output(kind+'.jsonl');
      const csv=kind==='controls'?output('按键操作.csv'):null;
      if(csv)csv.write('\uFEFF相对开测时间(ms),来源,状态,新按下,松开或中断,当前组合键\r\n');
      counts[kind]=0;
      for(const row of select.iterate(s.sid,kind)){
        if(!(index%128)||kind==='media')progress(labels[kind],60+38*(i+index/count)/kinds.length);
        index++;
        if(kind==='media'){
          const m=JSON.parse(row.data);
          if(excluded.has(m.file))continue;
          const why=integrity(s,m);
          if(why){
            requireQa(!included.has(m.file),'导出期间媒体有变化，请重新核对');
            excluded.set(m.file,why);continue
          }
        }
        lines.write(row.data+'\n');counts[kind]++;
        if(csv){
          const snapshot=JSON.parse(row.data);
          csv.write(controlCsv(previous,snapshot));previous=snapshot;
        }
      }
      requireQa(index===count,'导出期间索引有变更，请重试');
      csv?.finish();lines.finish();
    }
    progress('封存报告',99);
    file('manifest.json',json({sid:s.sid,job:job.id,events:events.length,counts,files,excluded:Object.fromEntries(excluded)}));
    parentPort.postMessage({ready:true,excluded:excluded.size,updated:[...updates.values()]});
  }catch(e){parentPort.postMessage({error:failure(e)})}
  finally{for(const output of streams)output.close();db.close()}
}

