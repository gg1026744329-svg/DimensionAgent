export const categories=['待分类','性能','画面','功能','逻辑','数值','音效','交互','优化建议','网络','内存','日志','截图'];
export const owners=['QA 组长','帧率鼠','画面鼠','复现鼠','复现鼠','专项分析鼠','专项分析鼠','操作记录鼠','操作记录鼠','网络鼠','内存鼠','日志鼠','取证鼠'];
export const states=['待调查','待补证','待回归','体验建议','已验收','已撤销'];
export const text=(v,n=400)=>typeof v==='string'?v.replace(/[\x00-\x08\x0b-\x1f]/g,' ').trim().slice(0,n):'';
export const time=ms=>[Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(x=>String(x).padStart(2,'0')).join(':');
export function classify(note){
  return /优化|建议|误点|太靠|不方便/.test(note)?'优化建议':/卡顿|掉帧|帧率|有点卡/.test(note)?'性能':
    /闪烁|黑屏|贴图|穿模/.test(note)?'画面':/掉线|延迟|丢包/.test(note)?'网络':'待分类';
}
export function offset(note){
  const m=note.match(/(?<![\d.零一二三四五六七八九十百千万两])([0-9]{1,4}(?:\.\d{1,3})?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九半])\s*(分钟|秒)\s*前/);
  if(!m)return 0;
  const digits={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,半:0.5};
  const [tens,ones]=m[1].split('十');
  const n=ones==null?(digits[tens]??Number(tens)):(digits[tens]??1)*10+(digits[ones]??0);
  return Math.round(n*(m[2]==='秒'?1000:60000));
}
export function eventPosition(at,note){
  const requested=at-offset(note);
  return requested<0?{ms:0,beforeStartMs:-requested}:{ms:requested};
}
// Older versions clamped a spoken look-back to zero. A manual frame
// annotation has at === ms, so it keeps the exact position the user chose.
export function beforeStart(e){
  if(e.beforeStartMs>0)return e.beforeStartMs;
  if(e.ms!==0||!(e.at>0)||!e.original||e.signature)return 0;
  return Math.max(0,offset(e.original)-e.at);
}
const issueTime=e=>beforeStart(e)?'开测前 '+beforeStart(e)+' ms':time(e.ms);
export function markerLabel(e){
  if(!e.markId)return '';
  const reason=({pending:'等待本地转写',text:'已转写',off:'本场未开语音',busy:'上一条转写中',empty:'未识别到语音',
    unavailable:'语音不可用',interrupted:'语音中断'})[e.voice];
  return [e.gesture,reason].filter(Boolean).join(' · ');
}
export function recentMark(events){
  const visible=e=>!e.merged&&e.state!=='已撤销';
  return events.findLast(e=>visible(e)&&!e.signature)||events.findLast(visible);
}
// A follow-up always names the original press. Same-ms screenshots,
// log alerts and later user edits must never steal its voice result.
export function markerUpdate(events,r){
  const e=events.findLast(item=>item.markId===r.markId&&item.at===r.mark);
  if(!e||!Number.isSafeInteger(r.markId)||r.markId<1||r.ms<e.at)return;
  if(r.type==='priority'&&e.gesture==='单击'&&r.ms-e.at<360){
    e.priority='优先';e.gesture='双击';e.secondAt=r.ms;
  }else if(r.type==='hold'&&e.gesture==='单击'&&r.ms-e.at>=450){
    e.gesture='长按';e.heldAt=r.ms;e.voice=['pending','off','busy'].includes(r.state)?r.state:'unavailable';
  }else if(r.type==='voice'&&e.voice==='pending'){
    const note=text(r.note);
    e.voice=note?'text':r.state==='empty'?'empty':'unavailable';
    e.voiceAt=r.ms;
    if(note){
      e.original=note;Object.assign(e,eventPosition(e.at,note));
      if(!e.attempt&&e.category==='待分类'&&!e.trail?.length&&!e.merged&&e.state==='待调查'){
        e.category=classify(note);e.owner=owners[categories.indexOf(e.category)];
        if(e.category==='优化建议')e.state='体验建议';
      }
      e.advice='';
    }
  }else return;
  e.rev++;
  return e;
}
export function endVoices(s){
  for(const e of s.events)if(e.voice==='pending'){e.voice='interrupted';e.rev++}
}
export function closestPicture(media,t,markId){
  let best=null;
  for(const m of media){
    if(m.type!=='segment'||m.approximate||m.frames<1||
       m.captured?.length!==m.frames||m.playback?.length!==m.frames)continue;
    for(const [frame,stamp] of m.captured.entries()){
      if(markId!=null&&m.markerCodes?.[frame]!==markId)continue;
      const at=m.start+stamp,delta=Math.abs(at-t);
      if(!Number.isFinite(delta)||best&&best.delta<=delta)continue;
      best={at,file:m.file,frame,delta};
    }
  }
  return best;
}
export function markerDiagnostic(s,media,excluded){
  const problems=[],items=[];
  const clips=media.filter(m=>m.type==='segment'&&!m.approximate&&m.frames>1&&
    m.captured?.length===m.frames&&m.playback?.length===m.frames);
  if(!s.markDone||s.phase!=='已结束'||s.events.length!==60||s.markFaults)problems.push('未完整收到 60 次标记');
  if(s.skipped||excluded||!clips.length)problems.push('录像有跳帧、缺失或变化');
  const totals=[0,0,0];let textCount=0,empty=0,late=0;
  for(let i=0;i<60;i++){
    const e=s.events[i],kind=i%3;
    if(!e)break;
    const expected=['单击','双击','长按'][kind];
    const closest=closestPicture(clips,e.at,e.markId),delta=closest?.delta??null;
    const ok=e.markId===i+1&&e.gesture===expected&&e.ms===e.at&&e.severity==='未定'&&
      (kind===1?e.priority==='优先'&&e.secondAt-e.at>0&&e.secondAt-e.at<360:e.priority==='常规')&&
      (kind!==2?!e.voice&&!e.original:e.heldAt-e.at>=450&&e.voiceAt>=e.heldAt&&
        ((i+1)%6===0?e.voice==='empty'&&!e.original:
          e.voice==='text'&&e.original==='模拟口述 '+(i+1)+' · 背包有点卡'&&e.category==='性能'));
    if(ok)totals[kind]++;
    if(e.voice==='text')textCount++;
    if(e.voice==='empty')empty++;
    if(s.events[i+1]&&e.voiceAt>s.events[i+1].at)late++;
    items.push({key:e.key,at:e.at,gesture:e.gesture,voice:e.voice,ok,delta,frame:closest?.frame,file:closest?.file});
  }
  if(totals.some(n=>n!==20)||textCount!==10||empty!==10||late!==19)problems.push('手势或延迟回执核对未通过');
  const aligned=items.filter(i=>i.delta!=null&&i.delta<=100).length;
  if(aligned!==60)problems.push('有标记未找到 100 ms 内编号一致的视频帧');
  return {passed:!problems.length,problems,totals,textCount,empty,late,aligned,
    maxGap:items.some(i=>i.delta!=null)?Math.max(...items.map(i=>i.delta??0)):null,items};
}
export function parseLine(line){
  const result={};
  for(const [k,re,max] of [['fps',/\bFPS\s*[:= ]\s*([\d.]+)/i,10000],['frame',/\b(?:frame[_ ]?time|frameMs)\s*[:= ]\s*([\d.]+)/i,60000],['ping',/\b(?:ping|rtt)\s*[:= ]\s*([\d.]+)/i,60000],['loss',/\bloss\s*[:= ]\s*([\d.]+)/i,100]]){
    const val=Number(line.match(re)?.[1]);if(val>=0&&val<=max)result[k]=val;
  }
  if(/\b(fatal|error|exception|assertion failed)\b|崩溃|报错/i.test(line))result.error=true;
  return result;
}
// Timestamps come from successful DXGI Presents. Never join across focus,
// swapchain or data-loss boundaries or substitute the recorder's cadence.
export function frameIntervals(batches,lo=0,hi=Infinity){
  const intervals=[];
  let last;
  for(const row of batches){
    if(row.reset||row.dropped)last=undefined;
    if(row.dropped)continue;
    for(const t of row.times){
      if(!Number.isFinite(t)||t<lo||t>hi)continue;
      if(last!=null&&t<=last)continue;
      if(last!=null)intervals.push({at:t,ms:t-last});
      last=t;
    }
  }
  return intervals;
}
export function frameSummary(intervals){
  if(!intervals.length)return null;
  const a=intervals.map(x=>x.ms).sort((x,y)=>x-y),n=a.length;
  const mean=arr=>arr.reduce((v,t)=>v+t,0)/arr.length;
  const round=x=>Math.round(x*100)/100;
  const out={n,fps:round(1000/mean(a)),frame:round(mean(a)),peak:round(a[n-1]),median:round(a[Math.ceil(n*.5)-1])};
  if(n>=100){
    out.p99=round(a[Math.ceil(n*.99)-1]);
    out.low=round(1000/mean(a.slice(-Math.ceil(n*.01))));
  }
  return out;
}
// Each mode runs once in each position. Never join intervals between rounds.
export const benchOrder=['off','monitor','record','monitor','record','off','record','off','monitor'];
const benchModes={off:'关闭采集',monitor:'仅监测',record:'监测加录屏'};
const round2=x=>Math.round(x*100)/100;
const sumBy=(items,key)=>items.reduce((n,x)=>n+(x[key]??0),0);
const capturePhases={copy:'准备回读',map:'等待纹理映射',pixels:'复制像素',png:'保存截图',pngReceipt:'截图回执',
  open:'打开编码器',write:'写入视频帧',finalize:'封存视频',index:'读取视频索引',mp4Receipt:'视频回执'};
// Compare integer microseconds from the same steady clock. The recorder's
// origin is the session, the scene restarts at zero for every round.
function captureOverlap(costs,start,begin,end){
  if(!Array.isArray(costs?.spansUs)||costs.dropped!==0||!Number.isInteger(costs.peakQueue)||
    !costs.spansUs.length||!Number.isFinite(start))return null;
  const origin=Math.round(start*1000),overlap=[];
  let slow=0,writes=0;
  for(const span of costs.spansUs){
    if(!Array.isArray(span)||span.length!==4)return null;
    const [phase,a,b,waiting]=span;
    if(!Object.hasOwn(capturePhases,phase)||![a,b,waiting].every(Number.isSafeInteger)||a>b||waiting<0)return null;
    if(phase==='write')writes++;
    const common=Math.min(end,b-origin)-Math.max(begin,a-origin);
    if(common<=0)continue;
    if(b-a>=2000)slow++;
    overlap.push({phase,label:capturePhases[phase],beginUs:a-origin,endUs:b-origin,sharedUs:common,waiting});
  }
  if(!writes)return null;
  return {peakQueue:costs.peakQueue,slow,overlap:overlap.sort((a,b)=>b.sharedUs-a.sharedUs)};
}
export function benchTiming({times,stagesUs,costs,mode,start,skipped}){
  if(skipped||!Array.isArray(stagesUs)||stagesUs.length!==times.length)return null;
  let last=0,slot=-1,peak,over=0,lost=0;
  for(let i=0;i<times.length;i++){
    const tick=stagesUs[i];
    if(!Array.isArray(tick)||tick.length!==6||!tick.every(Number.isSafeInteger))return null;
    const [n,begin,pumped,awake,drawn,done]=tick;
    if(n<=slot||n>=1200||last>begin||begin>pumped||pumped>awake||awake>drawn||drawn>done||
      done<=last||times[i]!==done/1000)return null;
    if(last>=2000000&&done<=10000000){
      const intervalUs=done-last;
      if(intervalUs*120>2000000)over++;
      lost+=n-slot-1;
      if(!peak||intervalUs>peak.intervalUs){
        const planned=Math.max(0,Math.min(awake,Math.floor(n*1000000/120))-pumped);
        peak={index:i,beginUs:last,endUs:done,intervalUs,loop:begin-last,pump:pumped-begin,
          planned,extra:awake-pumped-planned,draw:drawn-awake,present:done-drawn};
      }
    }
    last=done;slot=n;
  }
  if(!peak)return null;
  const capture=mode==='record'?captureOverlap(costs,start,peak.beginUs,peak.endUs):undefined;
  return {peak,over,lost,capture};
}
export function benchRound(data,samples,media){
  const {mode,start,times,skipped,queue,trace}=data;
  const intervals=frameIntervals([{times}],2000,10000);
  const fps=frameSummary(intervals);
  const end=start+10000,from=start+2000;
  const tool=samples.filter(x=>x.ms>=from&&x.ms<=end&&Number.isFinite(x.groupCpu)&&Number.isFinite(x.groupRam));
  const clips=media.filter(x=>x.type==='segment');
  const picture=clips.flatMap(x=>(x.captured||[]).map(t=>x.start+t)).filter(t=>t>=from&&t<=end);
  const gaps=[from,...picture,end];
  const gap=Math.round(Math.max(...gaps.slice(1).map((t,i)=>t-gaps[i])));
  const issues=[];
  if(!fps?.low||skipped||times.some((t,i)=>!Number.isFinite(t)||(i&&t<=times[i-1]))||
      intervals[0]?.at>2250||intervals.at(-1)?.at<9750)issues.push('场景提交不足或受遮挡');
  if(mode!=='off'&&tool.length<6)issues.push('工具采样不足');
  if(mode==='record'&&(!clips.length||gap>250||clips.some(x=>x.approximate||x.width!==1280||x.height!==720)))issues.push('录像缺失、间断或规格变化');
  const ram=tool.map(x=>x.groupRam);
  return {mode,label:benchModes[mode],start:Math.round(start),issues,...fps,timing:benchTiming(data),span:intervals.reduce((n,x)=>n+x.ms,0),
    ...(mode!=='off'?{cpu:tool.length?round2(sumBy(tool,'groupCpu')/tool.length):null,samples:tool.length,
      ram:ram.length?Math.max(...ram):null,delta:ram.length?round2(ram.at(-1)-ram[0]):null,trace}:{}),
    ...(mode==='record'?{queue,frames:sumBy(clips,'frames'),bytes:sumBy(media,'bytes'),capture:picture.length/8,gap,
      encoderLost:clips.reduce((n,m)=>n+Math.max(0,(m.sourceFrames??m.frames)-m.frames),0),
      encodeBusy:tool.some(x=>x.videoEncode>0)}:{})};
}
export function benchResult(rounds){
  if(rounds.length!==9||rounds.some((r,i)=>r.mode!==benchOrder[i]||r.issues.length))return null;
  const groups=Object.keys(benchModes).map(mode=>{
    const rows=rounds.filter(r=>r.mode===mode);
    const g={mode,label:benchModes[mode],fps:round2(1000*sumBy(rows,'n')/sumBy(rows,'span')),
      low:Math.min(...rows.map(r=>r.low)),p99:Math.max(...rows.map(r=>r.p99))};
    if(mode!=='off'){
      g.cpu=round2(rows.reduce((a,r)=>a+r.cpu*r.samples,0)/sumBy(rows,'samples'));
      g.ram=Math.max(...rows.map(r=>r.ram));
    }
    if(mode==='record')Object.assign(g,{capture:round2(sumBy(rows,'capture')/3),queue:sumBy(rows,'queue'),
      frames:sumBy(rows,'frames'),bytes:sumBy(rows,'bytes'),encoderLost:sumBy(rows,'encoderLost'),
      gap:Math.max(...rows.map(r=>r.gap)),encodeBusy:rows.some(r=>r.encodeBusy)});
    return g;
  });
  const [base,monitor,record]=groups;
  for(const g of groups)g.drop=round2(100*(base.fps-g.fps)/base.fps);
  const tips=[];
  if(monitor.cpu>1||monitor.ram>300)tips.push('监测开销偏高，先排查后台负载并重测。');
  if(record.drop>3||record.capture<27||record.queue||record.encoderLost)tips.push('录屏影响较大，建议降低分辨率或改用手动录制。');
  if(record.low<base.low*.9||record.p99>base.p99*1.1)tips.push('录制时尾部帧时间波动较大，请复测卡顿路段。');
  if(rounds.some(r=>r.trace==='unavailable'))tips.push('部分轮次无法采集 DXGI 事件，场景仍可自行计帧。');
  if(!tips.length)tips.push('本机短测未触发告警。建议用实际游戏的同一路线再跑一次。');
  return {groups,tips};
}
function timingText({timing,mode}){
  if(!timing)return '缺少完整的分段计时，无法判断最慢帧用时分布。';
  const {peak:p,over,lost,capture:c}=timing;
  const parts=[['循环处理',p.loop],['消息处理',p.pump],['计划等待',p.planned],['额外等待',p.extra],['绘制',p.draw],['提交',p.present]];
  const peak='最慢帧 '+p.beginUs/1000+'–'+p.endUs/1000+' ms，间隔 '+p.intervalUs/1000+' ms。超过两个限帧周期 '+over+' 次，跳过 '+lost+' 个计划时点。';
  const spans=c?.overlap.map(x=>x.label+' '+(x.endUs-x.beginUs)/1000+' ms（重合 '+x.sharedUs/1000+' ms）').join('、');
  return [peak,parts.map(([k,v])=>k+' '+v/1000+' ms').join('，'),
    mode!=='record'?'':c?'本轮编码队列峰值 '+c.peakQueue+' 帧。'+(spans?'同期采集操作有 '+spans:'未发现同期采集操作。'):'采集分段记录不全，无法核对重合情况。'].filter(Boolean).join('\n');
}
export function benchText(b){
  const header='模式 / 平均 FPS / 1% Low / P99 ms / 工具 CPU % / 峰值 MiB / 工作集变化 MiB';
  const row=r=>[r.label,r.fps,r.low,r.p99,r.cpu,r.ram,r.delta].map(x=>x??'—').join(' / ');
  const rec=b.result?.groups[2];
  return ['录屏开销校准 · 1280×720 · 提交上限 120 FPS · 录制 30 FPS / 6 Mbps',
    '每轮预热 2 秒，统计随后 8 秒的成功提交间隔。基准轮只运行独立场景，协调进程待命。',
    'CPU 按整机计算，工作集为采集和协调进程之和。未计入客户端界面、驱动及场景。CPU 显示 0 可能低于采样精度。',
    '限帧场景可能掩盖性能损失，不能代替实际游戏或确认硬件编码。',b.failure||'',
    ...(rec?['三轮汇总，平均 FPS 按间隔总时长计算，1% Low 与 P99 取最差轮次。',header,...b.result.groups.map(row),
      '录屏相对基准下降 '+rec.drop+'%，实录 '+rec.capture+' FPS，队列跳帧 '+rec.queue+'，编码少帧 '+rec.encoderLost+'，最长画面间隔 '+rec.gap+' ms。',
      ...b.result.tips]:['未形成完整可比的九轮数据。']),
    '最慢帧按场景内的成功 Present 返回时间计算。阈值为 120 FPS 下的两个周期，约 16.67 ms。额外等待包含定时器与调度开销，绘制和提交为调用线程耗时。时间重合不能证明因果。',
    'benchmark.jsonl 中 stagesUs 每行依次为计划序号、循环开始、消息处理结束、等待结束、提交开始、提交结束，时间相对本轮开始，以微秒计。',
    'costs.spansUs 为采集阶段、开始和结束微秒、编码任务出队时剩余项数（非编码阶段填 0）。减去 start × 1000 与场景对齐。',
    '各轮详情',header,...b.rounds.flatMap((r,i)=>[(i+1)+' · '+row(r)+' '+r.issues.join('，'),timingText(r)])].filter(Boolean).join('\n');
}
export function keep(media,now,events,mode){
  return mode==='full'||media.end>=now-120000||events.some(e=>(beforeStart(e)?[e.at]:[e.ms,e.at]).some(t=>media.end>=t-60000&&media.start<=t+30000));
}
export function coverage(media,ms){
  const start=ms-60000,end=ms+30000;
  let last=start,before=0,after=0;
  for(const m of media){
    if(m.type!=='segment')continue;
    const a=Math.max(last,m.start),b=Math.min(end,m.end);
    if(a>=b)continue;
    before+=Math.max(0,Math.min(ms,b)-a);after+=Math.max(0,b-Math.max(ms,a));last=b;
  }
  return {before,after,missing:90000-before-after};
}
// Carry the original keydown across combo changes, even when replay begins
// partway through a hold and only one preceding snapshot was requested.
export function heldSince(previous,row){
  return Object.fromEntries(row.held.map(key=>[key,previous?.heldSince?.[key]??row.ms]));
}
export function controlCsv(previous,row){
  const old=previous?.held||[],keys=row.held;
  const added=keys.filter(k=>!old.includes(k)),ended=old.filter(k=>!keys.includes(k));
  const buttons=list=>list.join(' + ');
  const quote=value=>'"'+String(value).replace(/^([\s=+@-])/,"'$1").replaceAll('"','""')+'"';
  return [row.ms,row.simulated?'校准模拟':'本场操作',row.privacy?'隐私暂停':row.active?'记录中':'已中断',
    buttons(added),buttons(ended),buttons(keys)].map(quote).join(',')+'\r\n';
}
export function transitions(snapshots,end){
  const held=new Map(),actions=[];
  for(const row of snapshots){
    const keys=row.active?row.held:[];
    for(const [key,a] of held){
      if(keys.includes(key))continue;
      a.end=row.ms;a.duration=Math.max(0,row.ms-a.start);a.interrupted=!row.active;
      held.delete(key);
    }
    for(const key of keys){
      if(held.has(key))continue;
      const a={key,start:row.heldSince?.[key]??row.ms,end,simulated:!!row.simulated};
      actions.push(a);held.set(key,a);
    }
  }
  return actions.filter(a=>a.start<=end);
}
export function evidence(e,samples,media,logs,actions=[],batches=[]){
  const early=beforeStart(e);
  if(early)samples=media=logs=actions=batches=[];
  const stats={};
  for(const k of ['fps','frame','p99','low','ping','loss','cpu','gpu','ram','vram','privateMb','handles','systemRam','captureFps','toolCpu','toolRam','groupCpu','groupRam','videoEncode']){
    const values=samples.map(a=>a[k]).filter(Number.isFinite);
    if(values.length)stats[k]=[Math.min(...values),Math.max(...values)];
  }
  const duration=coverage(media,e.ms);
  const facts={category:e.category,stats,samples:samples.length,logErrors:logs.filter(l=>l.error).length,videoMs:duration.before+duration.after,stills:media.filter(m=>m.type==='frame').length};
  const timed=frameIntervals(batches,e.ms-60000,e.ms+30000);
  const around=timed.filter(x=>x.at>=e.ms-2000&&x.at<=e.ms+2000);
  const measured=frameSummary(timed),local=frameSummary(around);
  if(measured)facts.dxgi=measured;
  if(local)facts.atMark=local;
  const spikes=timed.filter(x=>x.ms>=50).sort((a,b)=>b.ms-a.ms).slice(0,8).map(x=>({at:Math.round(x.at),ms:Math.round(x.ms*100)/100}));
  const basis=local?'标记前后各 2 秒内，DXGI 成功提交 '+local.n+' 个帧间隔，平均 '+local.frame+' ms，最长 '+local.peak+' ms。':'';
  const scope=({性能:'在相同画质、帧率上限和场景下重复操作，分别记录冷启动与预热后的帧时间。',内存:'重复进入并退出场景，等待回收，比较每轮稳定后的进程内存与显存。',画面:'固定镜头、分辨率和光照，比较转场前后同一位置的画面。',网络:'记录同一服务器、网络条件和往返时延，再比对正常网络下的表现。',优化建议:'用相同布局完成同一操作，记录误触次数与完成时间。',音效:'保持输出设备与音量一致，重复触发并人工核听。录像无音轨。'})[e.category]||'还原相同存档和输入顺序，逐步删减无关动作，记录第一次出现偏差的步骤。';
  const label=e.category==='优化建议'?'体验建议':'待核问题';
  const obs=(e.note||e.original||'只有标记，待补充实际现象')+(e.markId?'\n标记　'+markerLabel(e)+' · 首次按下 '+e.at+' ms':'');
  const steps=e.steps||'待补充触发前的操作、场景和存档';
  const nearby=actions.filter(a=>a.start<=e.ms+1000&&a.end>=e.ms-8000).slice(-16);
  const trace=nearby.map(a=>((a.start-e.ms)/1000).toFixed(2)+' s '+a.key+' '+(a.duration==null?'持续中':a.duration+' ms'+(a.interrupted?'（截断）':''))).join(' → ');
  const inputs=trace?(nearby[0].simulated?'校准模拟':'操作记录')+' · 相对标记时间\n'+trace:'';
  const expected=e.expected||'待确认设计基准，暂不能判定通过';
  const check=[!media.some(m=>m.start<=e.ms+1000&&m.end>=e.ms-1000)?'标记附近缺少画面':'',!e.steps?'缺复现步骤':'',!e.expected?'缺预期':'',!e.trials?'未复测':'',e.category==='性能'&&!local&&!stats.frame&&!stats.fps?'无游戏帧数据':''].filter(Boolean);
  if(early)check.unshift('所述时间早于开测 '+early+' ms，本场没有同期记录');
  return {stats,duration,facts,check,inputs,spikes,
    analysis:basis+scope+' 目前无法仅凭同时发生的负载变化判断原因。',
    bug:label+' · '+e.category+' · '+issueTime(e)+'\n现象　'+obs+'\n操作　'+steps+(inputs?'\n'+inputs:'')+'\n预期　'+expected+'\n复测　'+(e.attempt?e.outcome+'（人工记录，是否计入见复测汇总）':e.trials?e.hits+' / '+e.trials+' 次出现（手填）':'未验证'),
    test:'TC-'+e.key+'　'+e.category+'\n前置　保持构建、存档和画质一致\n操作　'+steps+(inputs?'\n参考'+inputs:'')+'\n验证　'+expected+'\n对照　'+scope+'\n清理　恢复原设置和存档，保留结果与证据编号。'};
}
// A self-test needs corroboration from separate recording, input and DXGI paths.
export function diagnostic(s,row){
  const problems=[];
  if(!s.submitted||s.submitted<=120||s.phase!=='已结束')problems.push('未完成 12 秒校准');
  if(s.frameTrace!=='ready')problems.push('系统未提供 DXGI 事件，可改用游戏日志');
  else if(s.presentCount!==s.submitted||s.lossCount||s.multiple)problems.push('提交帧数与采集结果不一致');
  const {e,d,media=[],actions=[],excluded=[]}=row||{};
  const peak=d?.spikes.find(x=>x.ms>270&&x.ms<550&&Math.abs(x.at-e.ms-350)<120);
  if(!peak||Math.abs(e.ms-s.testStart-5000)>200||!d?.facts.dxgi?.p99)problems.push('未在预期时间测到校准卡顿');
  const clips=media.filter(m=>m.type==='segment'&&m.frames>1&&m.frames===m.captured?.length&&m.frames===m.playback?.length&&!m.approximate);
  const covered=t=>clips.some(m=>m.start<=t&&m.end>=t);
  if(s.skipped||excluded.length||clips.length<2||!d?.facts.stills||d.facts.videoMs<9000||
    !covered(e.ms-500)||!covered(e.ms+800))problems.push('录像、映射或关键帧不完整');
  const chord=actions.find(a=>a.key==='Space'&&a.duration>=450&&a.duration<=650&&covered(a.start)&&
    actions.some(w=>w.key==='W'&&w.start<=a.start&&w.end>=a.end));
  if(!chord||actions.length<=10||!actions.every(a=>a.simulated)||!actions.some(a=>a.key==='手柄 A'))problems.push('模拟按键记录不完整');
  return {passed:!problems.length,problems,key:e?.key,peak,inputs:actions.length,chord:chord?.start,videoMs:d?.facts.videoMs||0};
}
export const conditions={device:'设备',graphics:'画质与分辨率',save:'存档 / 起点',scene:'场景与路线'};
export const outcomes=['未判定','仍可复现','未再出现','无法判断'];
export const caseConditions=v=>Object.fromEntries(Object.keys(conditions).map(k=>[k,text(v?.[k],100)]));
export function caseSnapshot(s,e){
  return {sid:s.sid,key:e.key,rev:e.rev,project:s.project,build:s.build,category:e.category,
    steps:e.steps,expected:e.expected,owner:e.owner,conditions:caseConditions(s.conditions)};
}
// A status, AI suggestion, frame spike or operator-entered total is never an attempt.
// Each counted outcome needs one independently reviewable event.
function observation(row){
  const {e,d,media,excluded=[],samples=[]}=row;
  const near=media.filter(m=>m.start<=e.ms+1000&&m.end>=e.ms-1000);
  const local=samples.filter(x=>Math.abs(x.ms-e.ms)<=2000);
  const problems=[];
  if(e.merged||e.state==='已撤销')problems.push('事件已合并或撤销');
  if(excluded.length)problems.push('证据校验失败');
  if(!near.length)problems.push('标记附近缺少画面');
  const dx=d.facts.atMark;
  const log=local.find(v=>v.origin==='日志'&&(Number.isFinite(v.fps)||Number.isFinite(v.frame)));
  if(e.category==='性能'&&!dx&&!log)problems.push('标记附近无游戏帧数据');
  if(e.category==='网络'&&!local.some(v=>Number.isFinite(v.ping)||Number.isFinite(v.loss)))problems.push('标记附近无网络读数');
  if(e.category==='内存'&&!local.some(v=>Number.isFinite(v.privateMb)||Number.isFinite(v.ram)))problems.push('标记附近无内存读数');
  const source=dx?'DXGI':log?'日志':'';
  return {key:e.key,ms:e.ms,rev:e.rev,source,peak:dx?.peak,fps:dx?.fps??log?.fps,
    size:near[0]&&near[0].width+'×'+near[0].height,videoMs:d.facts.videoMs,
    files:near.map(m=>({file:m.file,sha256:m.sha256})),problems};
}
export function compareCase(s,previous,original,attempts){
  const p=s.plan,base=original&&observation(original),blocks=[],unconfirmed=[];
  if(!base)blocks.push('原事件无法读取');
  else{
    const a=original.e;
    if(a.steps!==p.steps||a.expected!==p.expected||a.category!==p.category)blocks.push('原用例已改动，请重新发起复测');
    if(base.problems.length)blocks.push(...base.problems.map(x=>'原事件 · '+x));
    if(previous.project!==s.project||previous.sid!==p.sid||a.key!==p.key)blocks.push('原事件与用例关联不符');
    if(previous.calibrate!==s.calibrate)blocks.push('校准与实测数据不可混用');
    if(!previous.process||!s.process)blocks.push('无法核对程序');
    else if(previous.process.toLowerCase()!==s.process.toLowerCase())blocks.push('目标程序不同');
    if(previous.mode!==s.mode)blocks.push('取证方式不同');
    if(previous.machine&&s.machine&&previous.machine!==s.machine)blocks.push('系统硬件配置不同');
    if(s.mode!=='monitor'&&['fps','width','bitrate'].some(k=>previous.preferences?.[k]!==s.preferences?.[k]))blocks.push('录制参数不同');
    if(previous.build==='未标版本'&&!p.annotated||s.build==='未标版本')blocks.push('缺少构建版本');
    if(previous.build!=='未标版本'&&previous.build!==p.build)blocks.push('原构建标识发生变化');
  }
  const environment=Object.entries(conditions).map(([k,label])=>{
    const from=p.conditions[k],to=s.conditions[k];
    if(!from||!to)unconfirmed.push(label);
    else if(from!==to)blocks.push(label+'不同');
    return {label,from,to};
  });
  const seen=new Set();
  const items=attempts.filter(row=>row.e.attempt).map(row=>{
    const a=observation(row),e=row.e;
    const outcome=outcomes.includes(e.outcome)?e.outcome:'未判定';
    if(!e.sameConditions)a.problems.push('尚未确认复测条件');
    if(e.steps!==p.steps||e.expected!==p.expected||e.category!==p.category)a.problems.push('步骤、预期或分类不一致');
    if(base?.size&&a.size&&base.size!==a.size)a.problems.push('画面尺寸不同');
    if(p.category==='性能'&&a.source&&base?.source&&a.source!==base.source)a.problems.push('帧数据来源不同');
    if(!['仍可复现','未再出现'].includes(outcome))a.problems.push('结果'+outcome);
    if(!a.problems.length){
      if(seen.has(e.ms))a.problems.push('重复时间点');
      else seen.add(e.ms);
    }
    return {...a,outcome,sameConditions:!!e.sameConditions,eligible:!a.problems.length&&!blocks.length};
  });
  const count=items.filter(x=>x.eligible).length,hits=items.filter(x=>x.eligible&&x.outcome==='仍可复现').length;
  const pending=items.length-count;
  const status=blocks.length?'不可直接比较':!items.length?'尚未复测':hits?'仍可复现':pending?'待补证':'待人工验收';
  return {plan:p,current:s.build,sid:s.sid,sameBuild:s.build===p.build,environment,unconfirmed,blocks,base,items,count,hits,pending,status};
}
export function caseText(r){
  if(!r)return '';
  return [
    (r.sameBuild?'同版本复测':'跨版本复测')+'　'+r.plan.build+(r.plan.annotated?'（人工补注）':'')+' → '+r.current+'　'+r.status,
    '原事件　'+r.plan.sid+' / '+r.plan.key+'　·　版本 '+r.plan.rev,
    '操作　'+r.plan.steps,'预期　'+r.plan.expected,
    ...r.environment.map(v=>v.label+'　'+(v.from||'未填写')+' → '+(v.to||'未填写')),
    '可比 '+r.count+' 次　仍可复现 '+r.hits+' 次　未计入 '+r.pending+' 次',
    ...r.blocks,...r.items.map(v=>v.key+' · '+time(v.ms)+' · '+v.outcome+' · '+(v.eligible?'计入':'未计入')+' · '+(v.sameConditions?'人工确认条件一致':'未确认')+' '+v.problems.join('、')),
    r.accepted?'人工验收时间　'+new Date(r.accepted).toISOString():'未验收，未再出现不代表已经修复'
  ].join('\n');
}
export function reports(session,rows,regression){
  const head=['编号','相对时间','分类','主责','状态','严重度','优先级','缺陷或建议','回归用例','待补证','专项研判','录像覆盖秒','证据索引'];
  const values=rows.map(({e,d,media,excluded=[]})=>[e.key,issueTime(e),e.category,e.owner,e.state,e.severity,e.priority,d.bug,d.test,d.check.join('、'),[d.analysis,e.advice].filter(Boolean).join('\n'),(d.facts.videoMs/1000).toFixed(1),[...media.map(m=>m.file),...excluded.map(m=>'已排除 '+m.file+' · '+m.why)].join('\n')]);
  const title=[session.project,session.build,time(session.ms),values.length+' 条记录',session.sid].join(' · ');
  if(regression)values.unshift(['复测汇总','—',regression.plan.category,'验收鼠',regression.status,'—','—',caseText(regression),regression.plan.steps,regression.blocks.join('、'),'依据单次标记、人工判定和校验后的画面统计','—',regression.plan.sid+' / '+regression.plan.key]);
  const esc=v=>String(v).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
  const safe=v=>esc(v).replace(/([\\*_\[\]#`|])/g,'\\$1').replace(/\n/g,'  \n');
  const md='# '+safe(title)+'\n\n'+values.map(row=>'## '+safe(row[0])+'　'+safe(row[2])+'\n\n'+row.slice(1).map((v,i)=>'**'+head[i+1]+'**　'+safe(v||'—')).join('\n\n')).join('\n\n');
  const html='<!doctype html><html lang="zh"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>Ratkin · 测试报告</title><style>body{max-width:850px;margin:auto;padding:40px;font:16px/1.7 system-ui;color:#203739}h2{border-top:2px solid #21967b;padding-top:18px}dt{font-weight:bold;color:#087966}dd{white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 12px}</style><h1>游戏测试报告</h1>'+esc(title)+values.map(row=>'<h2>'+esc(row[0]+'　'+row[2])+'</h2><dl>'+row.slice(1).map((v,i)=>'<dt>'+head[i+1]+'</dt><dd>'+esc(v||'—')+'</dd>').join('')+'</dl>').join('')+'</html>';
  const xml='<?xml version="1.0" encoding="utf-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="QA"><Table>'+[[title],head,...values].map(row=>'<Row>'+row.map(v=>'<Cell><Data ss:Type="String">'+esc(v)+'</Data></Cell>').join('')+'</Row>').join('')+'</Table></Worksheet></Workbook>';
  return {md,html,xml};
}
