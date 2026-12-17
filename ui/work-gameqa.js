import {applyRatkinAvatarToImg} from './ratkin-avatar-engine.js';
const path='/api/dimension/gameqa';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const option=(v,name,selected=false)=>`<option value="${esc(v)}" ${selected?'selected':''}>${esc(name)}</option>`;
const select=(id,items,current)=>`<select id="qa-${id}">${items.map(v=>option(v,v,v===current)).join('')}</select>`;
const time=t=>[Math.floor(t/3600000),Math.floor(t/60000)%60,Math.floor(t/1000)%60].map(n=>String(n).padStart(2,'0')).join(':');
const categories=['待分类','性能','画面','功能','逻辑','数值','音效','交互','优化建议','网络','内存','日志','截图'];
const states=['待调查','待补证','待回归','体验建议','已验收','已撤销'];
const roles=['帧率鼠','硬件鼠','内存鼠','日志鼠','画面鼠','网络鼠','取证鼠','操作记录鼠','QA 组长','专项分析鼠','复现鼠','缺陷记录鼠','用例鼠','验收鼠'];
const jobs=['测量 DXGI 提交间隔，缺少读数时使用日志','进程 CPU 与最忙 GPU 引擎','进程工作集与私有内存趋势','只读选中日志的新增行','保存画面供人工核对','日志中的延迟与丢包','分段、校验与证据保护','按需记录常用操作、组合键与持续时间，保留在本机','分流、合并与优先级','按类别准备验证方案','还原场景与操作顺序','整理问题草稿','编写回归步骤','独立检查证据与复测记录'];
const measures={fps:'游戏 FPS',frame:'帧间隔 ms',p99:'P99 ms',low:'1% Low FPS',cpu:'CPU %',gpu:'GPU %',ram:'内存 MiB',vram:'显存 MiB',ping:'延迟 ms',loss:'丢包 %',captureFps:'录屏 FPS',toolCpu:'采集 CPU %',toolRam:'采集 MiB',handles:'目标进程句柄',toolHandles:'采集进程句柄',privateMb:'私有 MiB',systemRam:'系统内存 %'};
const stat=(v,unit='')=>v==null?'—':v+unit;
const precise=ms=>time(ms)+'.'+String(Math.round(ms)%1000).padStart(3,'0');
const eventClock=e=>e.beforeStartMs?'开测前 '+(e.beforeStartMs/1000).toFixed(3)+' 秒':time(e.ms);
Object.assign(measures,{groupCpu:'工具合计 CPU %',groupRam:'工具合计 MiB',videoEncode:'采集器视频编码引擎 %',captureFps:'录制入队 FPS'});
const environmentFields={device:'设备',graphics:'画质与分辨率',save:'存档 / 起点',scene:'场景与路线'};
let sourceCase,openedEvent,returnRun='';
const dlg=document.createElement('dialog');
dlg.id='gameQA';dlg.setAttribute('aria-label','游戏测试工作台');
let api,sid='',current,home,tab='',timer,review=0,activeKey='',version=0,logSource,reading=false,url='',clip=0,polling=false;
const el=id=>dlg.querySelector('#qa-'+id);
const val=id=>el(id)?.value;
const rpc=(op,fields={})=>api(path,{method:'POST',body:JSON.stringify({op,sid,...fields})});
const notice=t=>{el('msg').textContent=t||'';el('msg').hidden=!t};
const guard=fn=>async(...args)=>{try{await fn(...args)}catch(e){notice(e.message)}};
function clearVideo(){
  el('steps-video')?.remove();
  clip++;if(url)URL.revokeObjectURL(url);url='';
}
function view(name,body){
  clearVideo();version++;tab=name;el('body').innerHTML=body;el('body').scrollTop=0;notice('');
  for(const b of dlg.querySelectorAll('nav button'))b.classList.toggle('selected',b.dataset.act===name);
}
export async function openGameQA(request){
  api=request;
  if(!dlg.isConnected){
    document.body.append(dlg);
    dlg.innerHTML=`<header><div class="q-brand"><strong>游戏测试</strong><small>RATKIN / QA</small></div><nav><button data-act="desk">工作台</button><button data-act="history">测试记录</button></nav><button data-act="close" aria-label="收起工作台">收起　×</button></header><div id="qa-msg" role="status" hidden></div><main id="qa-body"></main>`;
    dlg.addEventListener('click',guard(click));
    dlg.addEventListener('close',()=>{clearVideo();if(!current?.active)clearInterval(timer)});
    dlg.addEventListener('keydown',e=>{if(e.key!=='Escape')e.stopPropagation()});
  }
  if(!dlg.open)dlg.showModal();
  await guard(desk)();
}
async function desk(){
  returnRun='';sourceCase=null;
  home=await rpc('home');sid=home.live||'';
  if(!sid)return setup();
  await board();
}
function setup(source){
  sourceCase=source;returnRun='';
  current=null;clearInterval(timer);logSource=null;
  view('desk',`<div class="q-setup"><section class="q-intro"><small>01　/　新建测试</small><h2>专心玩，<br>按 F8 留住现场。</h2>
  <p>鼠族会把画面、硬件读数和异常日志放到同一条时间线上。你来决定哪些值得跟进。</p>
  <div class="q-mice">${roles.slice(0,4).map((r,i)=>`<div><img data-mouse="${i}" alt=""><span>${r}</span></div>`).join('')}</div>
  <div class="q-guide"><div><kbd>F8</kbd> 标记　双击优先　长按语音</div><div><kbd>F9</kbd> 分类　<kbd>F10</kbd> 截图　<kbd>F11</kbd> 面板</div><div><kbd>Ctrl + F8</kbd> 回查　<kbd>Ctrl + Alt + F12</kbd> 急停</div></div>
  <p>仅在游戏前台采集。急停全局有效，热键冲突会在启动后提示。校准模式不占热键。</p>
  <div class="q-check"><div class="q-row"><strong class="q-fill">第一次使用？</strong><button data-act="diagnostic">12 秒自检</button></div>
  <small>模拟一次卡顿，核对录屏和帧率。所有自检都在本机独立窗口运行，不读取桌面、麦克风或实际输入。</small>
  <div class="q-row q-bench-start"><small class="q-fill">约 39 秒，模拟单击、双击和长按各 20 次。</small><button data-act="markcheck">测标记回放</button></div>
  <div class="q-row q-bench-start"><small class="q-fill">约 100 秒，对照三种模式。可随时停止。</small><button data-act="bench">测录屏开销</button></div></div></section>
  <section class="q-box"><h3>测试环境</h3><div class="q-pair"><label>项目<input id="qa-project" placeholder="本地测试" maxlength="60" list="qa-projects"><datalist id="qa-projects">${[...new Set(home.history.map(s=>s.project))].map(v=>option(v,v)).join('')}</datalist></label><label>构建版本<input id="qa-build" placeholder="分支或版本号" maxlength="50"></label></div>
  <label>游戏窗口<div class="q-row"><select id="qa-target"><option value="">刷新后选择游戏窗口</option><option value="demo">独立校准窗口 · 不采集桌面</option></select><button data-act="refresh">刷新窗口</button></div></label>
  <details id="qa-context"><summary>复测条件 · 设备、画质、存档与路线</summary>
  <div class="q-pair">${Object.entries(environmentFields).map(([k,label])=>`<label>${label}<input id="qa-env-${k}" maxlength="100" value="${esc(source?.conditions?.[k])}" placeholder="可选"></label>`).join('')}</div>
  <small>${source?'已带入原用例条件，请按实际配置修改。若条件不同，本轮仍保留记录。':'只保存在本机，后续复测会带入这些条件。'}</small></details>
  <div class="q-pair"><label>取证方式<select id="qa-mode"><option value="smart">智能 · 缓冲 120 秒</option><option value="full">全程分段</option><option value="manual">手动 · 标记后 30 秒</option><option value="stills">仅关键帧</option><option value="monitor">仅监测 · 不录画面</option></select></label>
  <label>悬浮面板<select id="qa-overlay"><option value="1">极简</option><option value="2" selected>标准 · CPU / GPU</option><option value="3">详细</option><option value="0">隐藏</option></select></label></div>
  <details><summary>画质、面板位置与本地语音</summary><div class="q-pair"><label>帧率上限${select('fps',[15,24,30,60],30)}</label><label>最长边 px${select('width',[960,1280,1920],1280)}</label><label>码率 Mbps${select('bitrate',[3,6,8,12],6)}</label><label>标记键<select id="qa-key">${[8,7,6,5,4,3,2,1].map(v=>option(v,'F'+v)).join('')}</select></label>
  <label>位置<select id="qa-corner">${['右上','左上','右下','左下'].map((v,i)=>option(i,v)).join('')}</select></label><label>字号${select('font',[12,15,18,21],15)}</label></div>
  <label>面板不透明度<input id="qa-alpha" type="range" min="90" max="255" value="220"></label>
  <label class="q-row"><input type="checkbox" id="qa-measureFrames" checked>测量目标进程的 DXGI 提交帧率</label>
  <label class="q-row"><input type="checkbox" id="qa-speech">允许长按标记键使用本地麦克风转写</label></details>
  <label>本场分析线路<div class="q-row"><select id="qa-route"><option value="">本地保密 · 零模型请求</option></select><button data-act="routes">检查允许池</button></div></label>
  <div id="qa-privacy" hidden><label>脱敏分析 · 每次预览后手动发送，限本场${select('budget',[1,3,5,10],3)}</label></div>
  <div class="q-input"><label class="q-row"><input type="checkbox" id="qa-controls">同步记录游戏按键、鼠标按钮与手柄</label>
  <small>仅本场，保留在本机。Enter 或检测到文本框时暂停，Ctrl + Alt + F7 切换。自绘聊天框可能无法识别，打字前请手动暂停。校准只用模拟按键。</small>
  <details><summary>查看支持的操作</summary><small>WASD、EQRF、方向键、Shift、Ctrl、空格，鼠标五键和首个 XInput 手柄的按键、扳机与左摇杆方向。只采样按下状态，不记录鼠标轨迹。极短点按可能漏记。</small></details></div>
  <p>可用 ${(home.free/1024).toFixed(1)} GiB　·　<span id="qa-scope"></span></p>
  <div class="q-start"><small id="qa-preflight" hidden></small><button class="q-primary q-wide" data-act="start">开始测试　→</button></div></section></div>`);
  mice();el('route').onchange=()=>{el('privacy').hidden=!val('route')};
  el('mode').onchange=()=>{
    const mode=val('mode');
    el('scope').textContent=({smart:'仅录选中窗口，无音轨。保护标记前 60 秒、后 30 秒。',manual:'标记后录制 30 秒，操作记录也从标记开始。',full:'全程保留选中窗口的录像，无音轨。',stills:'只保存关键帧，操作记录可单独开启。',monitor:'不录视频、不截图，F10 不占用。操作记录可单独开启。'})[mode];
    for(const k of ['fps','width','bitrate'])el(k).disabled=mode==='monitor'||(mode==='stills'&&k==='bitrate');
  };el('mode').onchange();
  el('key').onchange=()=>{
    const key='F'+val('key');
    if(!source)dlg.querySelector('.q-intro h2').innerHTML='专心玩，<br>按 '+key+' 留住现场。';
    const buttons=dlg.querySelectorAll('.q-guide kbd');
    buttons[0].textContent=key;buttons[4].textContent='Ctrl + '+key;
  };
  el('project').onchange=()=>{
    const profile=source?.preferences||home.history.find(s=>s.project===val('project').trim());
    if(!profile)return;
    for(const k of ['mode','overlay','corner','alpha','font','key','fps','bitrate','width'])
      if(profile[k]!=null)el(k).value=String(profile[k]);
    el('measureFrames').checked=profile.measureFrames!==false;
    el('key').onchange();el('mode').onchange();
  };
  if(source){
    el('project').value=source.project;el('project').readOnly=true;el('project').onchange();
    el('build').placeholder='输入本轮版本号';
    const intro=dlg.querySelector('.q-intro');
    intro.querySelector('small').textContent='复测　/　'+source.build+'　·　'+source.key;
    intro.querySelector('h2').textContent='按同一条用例再走一次';
    intro.querySelector('p').textContent='每次尝试结束时都打一个标记，即使没有遇到问题。收工后再逐次判定。';
    intro.querySelector('.q-mice').outerHTML=planInfo(source);
    intro.querySelector('.q-check:last-child').outerHTML='<button data-act="desk">改为普通测试</button>';
    if(source.build==='未标版本')el('context').insertAdjacentHTML('beforebegin','<label>原构建版本 · 人工补注<input id="qa-build-note" maxlength="50" placeholder="只用于本轮对照，不改原记录"></label>');
    if(source.calibrate)el('target').value='demo';
    dlg.querySelector('[data-act=start]').textContent='开始复测　→';
    const preflight=()=>{
      const mismatch=Object.entries(environmentFields).filter(([k])=>source.conditions?.[k]&&val('env-'+k)?.trim()&&source.conditions[k]!==val('env-'+k).trim()).map(([,label])=>label);
      if(source.preferences.mode!==val('mode'))mismatch.push('取证方式');
      if(['fps','width','bitrate'].some(k=>source.preferences[k]!==+val(k)))mismatch.push('录制参数');
      const warn=el('preflight');
      const from=val('build-note')?.trim()||source.build;
      warn.hidden=false;warn.classList.toggle('q-caution',!!mismatch.length||from==='未标版本');
      warn.textContent=mismatch.length?mismatch.join('、')+'不同，保留现场但不直接比较':
        from==='未标版本'?'原场次缺少构建版本，保留现场但不直接比较':
        val('build').trim()===from?'与原版本相同，将记录为同版复测':
        Object.values(source.conditions||{}).filter(Boolean).join(' · ')||'结束后请核对复测条件';
    };
    dlg.querySelector('.q-setup').addEventListener('input',preflight);preflight();
    el('build').focus({preventScroll:true});
  }
}
function mice(){
  for(const img of dlg.querySelectorAll('img[data-mouse]'))applyRatkinAvatarToImg(img,'gameqa-'+img.dataset.mouse,{size:112,transparent:true});
}
function chart(samples,k,mark,span){
  const values=samples.filter(x=>Number.isFinite(x[k]));
  if(!values.length)return '<p class="q-empty">'+(['low','p99'].includes(k)?'最近 5 秒需有至少 100 个有效 DXGI 间隔。':['ping','loss'].includes(k)?'连接包含延迟或丢包读数的游戏日志。':['fps','frame'].includes(k)?'等待 DXGI 提交读数，也可以连接游戏日志。':'这段时间没有该指标。')+'</p>';
  const high=Math.max(...values.map(x=>x[k]),1),lo=span?.start??samples[0].ms,hi=span?.end??samples.at(-1).ms,range=Math.max(1,hi-lo);
  const x=t=>((t-lo)/range*600).toFixed(2);
  let prev=-1,previousIndex=-1;
  const line=samples.map((r,i)=>{if(!Number.isFinite(r[k]))return '';const cmd=prev<0||r.ms-prev>2300||i!==previousIndex+1?'M':'L';prev=r.ms;previousIndex=i;return cmd+x(r.ms)+','+(83-r[k]/high*75).toFixed(2)}).join(' ');
  const cursor=span?values.map(r=>'<circle cx="'+x(r.ms)+'" cy="'+(83-r[k]/high*75).toFixed(2)+'" r="2.7" fill="currentColor"/>').join('')+
    '<path id="qa-cursor-line" d="M0 0V92" stroke="currentColor" stroke-width="2.5" stroke-dasharray="6 3"/>':'';
  return `<svg viewBox="0 0 600 92" preserveAspectRatio="none" role="img" aria-label="${measures[k]} 最高 ${Math.max(...values.map(r=>r[k]))}"><path d="M0 8H600M0 46H600M0 83H600" stroke="currentColor" opacity=".14"/><path d="${line}" stroke="currentColor" stroke-width="2" fill="none"/>${mark>=lo&&mark<=lo+range?'<path d="M'+x(mark)+' 0V92" stroke="#ec9855" stroke-width="2"/>':''}${cursor}</svg><small>${time(lo)}　—　${time(hi)}　·　峰值 ${Math.max(...values.map(x=>x[k]))}</small>`;
}
// Align the telemetry with an actual captured frame. No extrapolation
// across gaps and no fabricated values between two sparse observations.
export function readingAt(samples,k,ms){
  let row=null,delta=Infinity;
  for(const r of samples){
    const distance=Math.abs(r.ms-ms);
    if(distance<delta){delta=distance;row=r}
  }
  return row&&delta<=1100&&Number.isFinite(row[k])?row:null;
}
export function pictureNear(files,ms,preferStill=false,limit=100){
  let frame,photo,legacy;
  for(const [i,m] of files.entries()){
    if(m.type==='frame'){
      const delta=Math.abs(m.start-ms);
      if(delta<=limit&&(!photo||delta<photo.delta))photo={i,at:m.start,delta};
    }else if(m.captured?.length&&m.playback?.length===m.captured.length&&!m.approximate){
      if(m.start>ms+limit||m.end<ms-limit)continue;
      for(const x of m.captured){
        const t=m.start+x,delta=Math.abs(t-ms);
        if(delta<=limit&&(!frame||delta<frame.delta))frame={i,at:t+.25,delta};
      }
    }else if(m.start<=ms&&ms<m.end)legacy={i,at:ms,approximate:true};
  }
  if(limit===Infinity&&photo&&(!frame||photo.delta<frame.delta))return photo;
  return (preferStill&&photo)||frame||photo||legacy;
}
function reviewStrip(samples,logs,e,locate){
  const target=el('chart'),metric=el('metric'),slider=el('cursor'),hint=el('reading');
  const low=el('min'),high=el('max'),stamp=el('stamp'),label=el('value');
  const start=Math.min(samples[0]?.ms??e.ms,e.ms),end=Math.max(samples.at(-1)?.ms??e.ms,e.ms);
  let last=e.ms,selected,current=null,spans=[],activeLog;
  const logButtons=[...dlg.querySelectorAll('#qa-loglist button')];
  const where=ms=>(ms-start)*600/Math.max(1,end-start);
  slider.min=start;slider.max=end;
  const set=t=>{
    if(!target.isConnected)return;
    const ms=last=Math.round(t),key=metric.value;
    const row=readingAt(samples,key,ms);
    const inside=ms>=start&&ms<=end;
    if(current){
      current.style.display=inside?'':'none';
      current.setAttribute('transform','translate('+where(ms)+' 0)');
    }
    slider.value=ms;slider.setAttribute('aria-valuetext',precise(ms));
    stamp.textContent=precise(ms);stamp.dataset.ms=ms;
    if(selected!==row){
      selected=row;
      label.textContent=row?String(row[key]):'—';
      label.dataset.sample=row?.ms??'';
    }
    const dist=row?row.ms-ms:0;
    const source=row?.origin&&['frame','fps','low','p99'].includes(key)?' · '+row.origin:'';
    const timing=dist===0?'同一毫秒':'相差 '+Math.abs(dist)+' ms';
    hint.textContent=row?'采样 '+precise(row.ms)+' · '+timing+source:
      samples.length?'该时刻没有邻近读数':'未取到同期采样';
    // Choose the closest received row on either side of exposure. A click
    // can resolve to the picture just before the log, including a tied batch.
    let next=-1,distLog=1101;
    for(let i=0;i<logs.length;i++){
      const d=Math.abs(logs[i].ms-ms);
      if(d<distLog||d===distLog&&d<=1100&&logButtons[i].classList.contains('selected')){
        next=i;distLog=d;
      }
    }
    if(next!==activeLog){
      logButtons[activeLog]?.classList.remove('q-near');
      logButtons[next]?.classList.add('q-near');activeLog=next;
    }
    const near=el('near-log');
    if(next>=0)near.textContent='日志 +'+logs[next].n+' · '+precise(logs[next].ms)+' · 相差 '+distLog+' ms　'+logs[next].line;
    else if(near.textContent)near.textContent='';
  };
  function draw(){
    const key=metric.value;
    spans=samples.filter(r=>Number.isFinite(r[key]));
    const min=spans.reduce((a,b)=>!a||a[key]>b[key]?b:a,null);
    const max=spans.reduce((a,b)=>!a||a[key]<b[key]?b:a,null);
    for(const [btn,x,title] of [[low,min,'最低'],[high,max,'最高']]){
      btn.disabled=!x;btn.textContent=title+(x?' '+x[key]:'');
      if(x)btn.title=precise(x.ms);
      btn.onclick=x?()=>locate(x.ms):null;
    }
    target.innerHTML=chart(samples,key,e.ms,{start,end});
    current=el('cursor-line');
    slider.hidden=!spans.length||start===end;
    selected=undefined;set(last);
  }
  metric.onchange=draw;
  el('return-mark').onclick=()=>locate(e.ms,e.gesture==='截图');
  const seek=t=>{
    const nearest=readingAt(samples,metric.value,t);
    locate(nearest?.ms??t);
  };
  target.onclick=ev=>{
    const svg=ev.target.closest('svg');
    if(!svg)return;
    const rect=svg.getBoundingClientRect();
    seek(Math.round(start+(end-start)*Math.min(1,Math.max(0,(ev.clientX-rect.left)/rect.width))));
  };
  slider.oninput=()=>{el('player')?.querySelector('video')?.pause();slider.setAttribute('aria-valuetext',precise(+slider.value))};
  slider.onchange=()=>seek(+slider.value);
  slider.onkeydown=event=>{
    const dir=({ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1})[event.key];
    if(!dir)return;
    event.preventDefault();
    const next=dir===1?spans.find(x=>x.ms>last+100):spans.findLast(x=>x.ms<last-100);
    if(next)locate(next.ms);
  };
  draw();return set;
}
const selector=()=>'<select id="qa-metric">'+Object.entries(measures).map(([k,n])=>option(k,n,k==='cpu')).join('')+'</select>';
const planInfo=p=>`<div class="q-check q-brief"><small>操作步骤</small><pre>${esc(p.steps)}</pre><small>预期结果</small><pre>${esc(p.expected)}</pre></div>`;
function runPanel(r){
  const origin=r.plan;
  const signal=a=>[time(a.ms),a.size,a.source,a.peak!=null?'最长 '+a.peak+' ms':'',a.fps!=null?a.fps+' FPS':'',(a.videoMs/1000).toFixed(2)+' 秒录像'].filter(Boolean).map(esc).join(' · ');
  return `<div class="q-run-head"><div><small>${r.sameBuild?'同版复测':'跨版本复测'}　·　${esc(origin.build)}${origin.annotated?'（人工补注）':''} → ${esc(r.current)}</small>
    <h3>${esc(r.status)}　<small>可比 ${r.count} 次　·　复现 ${r.hits} 次　·　未计入 ${r.pending} 次</small></h3></div>
    <div class="q-row q-wrap">${r.base?`<button data-act="repeat" data-key="${origin.key}" data-sid="${origin.sid}">再测一个版本</button>`:''}
    ${r.status==='待人工验收'?`<button class="q-primary" data-act="sign" data-digest="${r.digest}">人工验收本轮</button>`:''}</div></div>
    ${r.changed?'<p class="q-caution">上次验收后记录或证据有变化，需要重新核对。</p>':''}
    ${r.blocks.length?'<p class="q-caution">'+esc(r.blocks.join('　·　'))+'</p>':''}
    ${r.accepted?'<small>人工验收于 '+esc(new Date(r.accepted).toLocaleString())+'，原事件状态保持不变。</small>':''}
    <div class="q-runs">
      ${r.base?`<button data-act="origin" data-key="${origin.key}" data-sid="${origin.sid}" data-run="${r.sid}"><b>原事件 · ${esc(origin.key)}</b><small>${signal(r.base)}</small></button>`:''}
      ${r.items.map(a=>`<button data-act="attempt" data-run="${r.sid}" data-key="${a.key}"><b>${a.key}　${esc(a.outcome)}</b><small>${signal(a)}</small>${a.problems.length?'<small class="q-caution">'+esc(a.problems.join(' · '))+'</small>':''}</button>`).join('')||'<p>还没有复测标记。可用回放补记一次已完成的尝试。</p>'}
    </div>
    <details><summary>核对步骤与条件</summary>${planInfo(origin)}
    ${r.environment.map(a=>`<div class="q-env"><small>${a.label}</small><span>${esc(a.from||'未填写')}</span><span>→　${esc(a.to||'未填写')}</span></div>`).join('')}
    <small>未填写的条件依赖逐次人工确认。仅统计有现场证据、条件一致的明确结果。未再出现仍需人工验收。</small></details>`;
}
async function showRun(s,box){
  const r=await rpc('regression',{sid:s.sid});
  if(box.isConnected&&s.sid===sid)box.innerHTML=runPanel(r);
}
async function board(){
  const token=version,s=await rpc('status');if(token!==version)return;
  current=s;
  if(s.markCheck){
    view('board','<section class="q-bench"><div class="q-row q-wrap"><div class="q-fill"><small>本机自检　/　模拟操作</small><h2>标记回放</h2></div><span id="qa-control"></span></div><div id="qa-marks"></div><div id="qa-result"></div></section>');
    renderMarks(s);if(s.active)watch();else clearInterval(timer);showExport(s.exportJob);
    return;
  }
  if(s.bench){
    view('board','<section class="q-bench"><div class="q-row q-wrap"><div class="q-fill"><small>本机校准　/　DIRECTX 11</small><h2>录屏开销</h2></div><span id="qa-control"></span></div><div id="qa-bench"></div><div id="qa-result"></div></section>');
    renderBench(s);if(s.active)watch();else clearInterval(timer);showExport(s.exportJob);
    return;
  }
  view('board',`<div class="q-row q-wrap"><div class="q-fill"><small>${esc(s.build)}　/　${s.route?'脱敏 · '+esc(s.route):'本地保密'}</small><h2>${esc(s.project)} <small id="qa-time"></small></h2></div><strong id="qa-phase"></strong><span id="qa-control" class="q-row"></span></div>
    <p id="qa-hint"></p><div id="qa-diagnostic" class="q-check" hidden></div>
    <section class="q-box q-run" id="qa-run" hidden></section>
    <div class="q-readings" id="qa-readings"></div><p id="qa-source"></p>
    <div class="q-board"><section><div class="q-box"><div class="q-row"><h3 class="q-fill">硬件与帧率</h3>${selector()}</div><div class="q-chart" id="qa-chart"></div></div>
    <div class="q-box"><div class="q-row"><h3 class="q-fill">鼠族分工</h3><button data-act="log" id="qa-log">连接日志</button></div><p id="qa-job">点岗位查看职责。没有数据的岗位保持待命。</p>
    <div class="q-roles">${roles.map((r,i)=>`<button data-act="role" data-i="${i}"><img data-mouse="${i}" alt=""><span>${r}<small id="qa-role${i}"></small></span></button>`).join('')}</div></div></section>
    <section class="q-box"><div class="q-row"><h3 class="q-fill">事件队列</h3>${select('filter',['全部',...states])}</div>
    <div id="qa-markbox"><div class="q-row"><input id="qa-note" maxlength="400" placeholder="例如，两分钟前打开背包有点卡"><button class="q-primary" data-act="mark">标记</button></div>
    <p>切回游戏按 F${s.markKey} 标记。离焦时只能补记已有现场。</p></div>
    <div id="qa-query" hidden><input type="search" id="qa-find" placeholder="查编号、时间、分类、主责或摘要" aria-label="搜索本场事件">
      <div class="q-row"><small id="qa-count" class="q-fill"></small><button id="qa-prev-page">上一页</button><button id="qa-next-page">下一页</button></div></div>
    <div id="qa-list"></div></section></div>
    <p id="qa-footer"></p><div id="qa-result"></div>`);
  mice();el('metric').onchange=()=>render(current);
  if(queueView.sid!==s.sid)queueView={sid:s.sid,query:'',state:'全部',page:0,top:0};
  el('find').value=queueView.query;el('filter').value=queueView.state;
  const refresh=(page=0)=>{
    Object.assign(queueView,{query:val('find'),state:val('filter'),page,top:0});
    renderQueue(current.events);el('list').scrollTop=0;
  };
  el('find').oninput=el('filter').onchange=()=>refresh();
  el('prev-page').onclick=()=>refresh(queueView.page-1);
  el('next-page').onclick=()=>refresh(queueView.page+1);
  el('list').onscroll=ev=>{if(ev.target.isConnected)queueView.top=ev.target.scrollTop};
  el('note').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)el('markbox').querySelector('button').click()};
  if(s.measureFrames)el('metric').value='fps';
  render(s);watch();showExport(s.exportJob);
  el('list').scrollTop=queueView.top;
}
let queueView={};
function renderQueue(events){
  const query=queueView.query.trim().toLowerCase(),pageSize=50;
  const matches=events.filter(e=>(queueView.state==='全部'||e.state===queueView.state)&&(!query||
    [e.key,eventClock(e),e.category,e.label,e.owner,e.marker].join(' ').toLowerCase().includes(query)));
  const pages=Math.max(1,Math.ceil(matches.length/pageSize));
  const page=queueView.page=Math.max(0,Math.min(pages-1,queueView.page));
  el('query').hidden=events.length<10&&!query;
  el('count').textContent=matches.length+' 条'+(pages>1?'　'+(page+1)+' / '+pages+' 页':'');
  el('prev-page').hidden=el('next-page').hidden=pages===1;
  el('prev-page').disabled=page===0;el('next-page').disabled=page===pages-1;
  const shown=matches.slice(page*pageSize,(page+1)*pageSize);
  const list=el('list'),html=shown.map(e=>`<button data-act="detail" data-key="${esc(e.key)}"><small>${esc(e.key)}${reviewDrafts.has(draftId(sid,e.key))?' · 未保存':''}　${eventClock(e)}　${e.priority==='优先'?'★ ':''}${esc(e.category)}${e.count>1?' × '+e.count:''}</small><b>${esc(e.label)}</b><small>${esc(e.owner)}　·　${esc(e.state)}${e.merged?'　并至 '+esc(e.merged):''}</small></button>`).join('')||(events.length?'<p class="q-empty">没有匹配的事件</p>':'<p class="q-empty">这里还没有事件</p>');
  if(list.dataset.html!==html){list.innerHTML=html;list.dataset.html=html}
}
let reportTimer;
function showExport(job,reveal=false){
  const result=el('result');
  if(!job||job.sid!==sid||!result||tab!=='board')return;
  clearTimeout(reportTimer);
  const busy=job.state==='running';
  const primary=dlg.querySelector('[data-act=export]');
  if(primary)primary.disabled=busy;
  result.dataset.job=job.id;
  if(busy){
    if(!el('cancel-export'))result.innerHTML='<div class="q-check"><div class="q-row q-wrap"><strong id="qa-report-stage" class="q-fill" role="status"></strong><button id="qa-cancel-export" data-act="cancel-export">取消导出</button></div><progress max="100" aria-label="导出进度"></progress><small>可收起工作台。回来后在这场测试里查看结果。</small></div>';
    el('report-stage').textContent=job.stage+'　'+job.percent+'%';
    result.querySelector('progress').value=job.percent;
    el('cancel-export').disabled=job.stage==='正在取消';
    reportTimer=setTimeout(async()=>{
      if(!result.isConnected||!dlg.open)return;
      try{
        const next=await rpc('exportStatus',{sid:job.sid,job:job.id});
        if(result.isConnected&&result.dataset.job===job.id)showExport(next);
      }catch(e){
        if(result.isConnected){
          result.textContent='暂时无法取得进度。重新打开测试记录可核对导出状态。';
          if(primary)primary.disabled=false;
        }
      }
    },350);
  }else if(job.state==='done'){
    const label=reveal||el('cancel-export')?'已导出本地报告':'上次导出';
    const note=current.bench?'测量摘要、逐帧时间、采样和录像索引。':'Markdown、HTML、Excel XML 与证据索引。包含原话和日志，请按项目保密要求保存。';
    result.innerHTML='<div class="q-check"><strong>'+label+'</strong>　<small>'+esc(new Date(job.finished).toLocaleString())+'</small><p>'+note+'原片在上级目录。'+(job.excluded?'有 '+job.excluded+' 份画面未通过校验，详见 manifest.json。':'')+'</p><pre>'+esc(job.dir)+'</pre><button data-act="copy">复制目录</button></div>';
  }else result.innerHTML='<div class="q-check" data-result="incomplete"><strong>'+esc(job.stage)+'</strong></div>';
  if(reveal)result.scrollIntoView({block:'nearest'});
}
function renderMarks(s){
  const box=el('marks'),ctl=el('control'),d=s.diagnostic;
  const state=s.active?s.stopping?'stopping':'running':d?.passed?'pass':'incomplete';
  if(ctl.dataset.state!==state){
    ctl.dataset.state=state;
    ctl.innerHTML=s.active?s.stopping?'正在封存…':'<button class="q-stop" data-act="stop">停止自检</button>':
      '<button data-act="desk">返回开测</button> <button class="q-primary" data-act="export">导出报告</button>';
  }
  box.dataset.result=state;
  const gestures=['单击','双击','长按'];
  box.innerHTML=`<p>仅使用独立窗口、模拟按键和模拟语音结果。不会调用麦克风，也不检测真实游戏的热键冲突。</p>
    <div class="q-check" data-result="${state}"><strong>${s.active?'已记录 '+s.events.length+' / 60　·　'+time(s.ms):d?.passed?'60 次标记均已对应到录像':s.markDone?'标记自检未通过':'自检未完成，已保留现有记录'}</strong>
    ${s.active?'<progress max="39000" value="'+s.ms+'"></progress><small>先落标记，再核对双击升级、语音延迟和识别失败。请保持校准窗口运行。</small>':
      '<small>'+esc(d.problems.join('。')||'模拟口述成功 '+d.textCount+' 次，未识别 '+d.empty+' 次。共 '+d.late+' 条结果晚于下一次标记返回。')+'</small>'}
    <small>${s.segments} 段录像　·　${s.frames} 张截图${d?'　·　100 ms 内有画面 '+d.aligned+' 次，最近帧最大间隔 '+stat(d.maxGap,' ms'):''}　${esc(s.warning)}</small></div>
    <div class="q-bench-grid">${gestures.map((kind,i)=>`<section class="q-box"><h3>${kind}</h3><b>${d?d.totals[i]:s.events.filter(e=>e.marker?.startsWith(kind)).length} <small>/ 20</small></b>
      <small>${['首次按下立即记录','只提升原标记的优先级','未识别时保留现场'][i]}</small></section>`).join('')}</div>
    ${d?.items.length?`<p>点编号回放。每行是一次连续测试，按首次按下的时间定位。</p>
      <div class="q-proof-grid">${d.items.map(item=>`<button data-act="detail" data-key="${esc(item.key)}"><b>${esc(item.key)}　${esc(item.gesture)}</b><small>${precise(item.at)}　·　${!item.ok?'核对异常':item.delta==null||item.delta>100?'缺同期画面':'相差 '+item.delta+' ms'}</small></button>`).join('')}</div>`:''}`;
}
async function markReplay(response){
  const {e,media:files,picture,marker}=response;
  const match=picture?.delta<=100?files.find(m=>m.file===picture.file):null;
  const index=current.diagnostic.items.findIndex(item=>item.key===e.key);
  const step=(n,label)=>current.diagnostic.items[index+n]?'<button data-act="detail" data-key="'+esc(current.diagnostic.items[index+n].key)+'">'+label+'</button>':'';
  view('detail',`<section class="q-bench"><div class="q-row q-wrap"><button data-act="back">← 自检结果</button><h3 class="q-fill">${esc(e.key)}　${esc(marker)}</h3>${step(-1,'上一个')}${step(1,'下一个')}</div>
    <p>校准窗口　·　模拟操作　·　${e.priority==='优先'?'优先调查':'常规调查'}</p>
    <div class="q-board"><section class="q-box"><div id="qa-player">没有 100 ms 内的有效录像，保留标记时间。</div><div id="qa-held"></div>
    ${match?'<small>'+esc(match.file)+'　·　第 '+(picture.frame+1)+' 帧　·　相差 '+picture.delta+' ms</small>':''}</section>
    <section class="q-box"><h3>标记经过</h3>
    ${[[e.at,'首次按下，保存标记'],[e.secondAt,'双击，提升优先级'],[e.heldAt,'长按，等待口述'],[e.voiceAt,e.original||'未识别到语音，已保留标记']].filter(([at])=>at!=null).map(([at,label])=>'<p>'+precise(at)+'　'+esc(label)+'</p>').join('')}
    <small>时间从本次校准开始计算。画面里的时钟为绘制时间，可能略早于窗口采集时间。</small></section></div></section>`);
  if(match)await media(match,picture.at+1);
}
function frameCost(r){
  if(!r.timing)return '<small>未取得完整的分段计时。</small>';
  const {peak:p,over,capture:c}=r.timing;
  const parts=[['计划等待',p.planned],['额外等待',p.extra],['消息与循环',p.pump+p.loop],['绘制',p.draw],['提交',p.present]];
  const format=us=>(us/1000).toFixed(3);
  const coincident=c?.overlap.slice(0,2).map(x=>esc(x.label)+' '+format(x.sharedUs)+' ms').join('、');
  return `<div class="q-cost"><div class="q-row q-wrap"><strong>最慢帧 ${format(p.intervalUs)} ms</strong>
    <small>轮内 ${(p.endUs/1e6).toFixed(3)} 秒　·　超过两个限帧周期 ${over} 次</small></div>
    <div class="q-parts" aria-hidden="true">${parts.map(([,us])=>'<i style="width:'+100*us/p.intervalUs+'%"></i>').join('')}</div>
    <div class="q-row q-wrap">${parts.map(([label,us])=>'<small>'+label+' '+format(us)+'</small>').join('')}</div>
    ${r.mode==='record'?'<small>'+(c?'编码队列峰值 '+c.peakQueue+' 帧　·　'+(coincident?'与此帧重合最多的操作为 '+coincident:'未观察到同期采集操作'):'缺少完整的采集计时，无法核对重合情况。')+'</small>':''}</div>`;
}
function renderBench(s){
  const {rounds,index,mode,failure,result}=s.bench;
  const label={off:'关闭采集',monitor:'仅监测',record:'监测加录屏'}[mode];
  const control=el('control'),phase=s.stopping?'stopping':s.active?'running':'ended';
  if(control.dataset.phase!==phase){
    control.dataset.phase=phase;
    control.innerHTML=s.active?s.stopping?'正在封存…':'<button class="q-stop" data-act="stop">停止测量</button>':
      '<button data-act="desk">返回开测</button> <button class="q-primary" data-act="export">导出测量</button>';
  }
  const card=r=>`<section class="q-box"><div class="q-row q-wrap"><h3 class="q-fill">${esc(r.label)}</h3><small>${r.mode==='off'?'基准':r.drop==null?'':r.drop>0?'↓ '+r.drop+'%':r.drop<0?'↑ '+(-r.drop)+'%':'持平'}</small></div>
    <b>${stat(r.fps)} <small>FPS</small></b>
    ${[['1% Low',stat(r.low,' FPS')],['P99 帧时间',stat(r.p99,' ms')],['工具 CPU',stat(r.cpu,'%')],['工具工作集峰值',stat(r.ram,' MiB')]].map(([k,v])=>'<div class="q-row"><small class="q-fill">'+k+'</small>'+v+'</div>').join('')}</section>`;
  const rec=result?.groups[2],box=el('bench');
  const expanded=box.querySelector('details')?.open;
  box.dataset.phase=phase;
  box.innerHTML=`<p>1280 × 720　·　场景上限 120 FPS　·　录像 30 FPS / 6 Mbps　·　仅本机</p>
    ${s.active?`<div class="q-check"><div class="q-row q-wrap"><strong class="q-fill">第 ${index} / 9 轮　${label}</strong><span>${time(s.ms)}</span></div>
      <progress max="9" value="${rounds.length}"></progress>
      <small>请保持供电和后台负载稳定。校准窗口会自动切换，关闭此面板后仍会继续。再次打开游戏测试可查看进度。</small></div>`:''}
    ${failure?'<div class="q-check" data-result="incomplete"><strong>'+esc(failure)+'</strong><small>没有可用的汇总结论。'+esc(s.warning)+'</small></div>':''}
    ${rec?`<div class="q-check"><strong>${esc(result.tips.join(' '))}</strong>
      <small>统计区间实录 ${rec.capture} FPS，最长画面间隔 ${rec.gap} ms。三轮共封存 ${rec.frames} 帧，队列跳帧 ${rec.queue}，编码少帧 ${rec.encoderLost}。</small></div>
      <div class="q-bench-grid">${result.groups.map(card).join('')}</div>
      <p>各模式取三轮平均 FPS，1% Low 和 P99 分别列出表现最差的一轮。箭头表示相对基准的变化。</p>`:''}
    <details class="q-box" ${expanded||!rec?'open':''}><summary>逐轮记录　${rounds.length} / 9</summary>
      ${rounds.some(r=>r.timing)?'<p>各轮拆解最慢的一帧，单位为毫秒。计划等待来自 120 FPS 限帧，两个周期约为 16.67 毫秒。额外等待包含定时器与调度开销。绘制和提交为调用线程耗时。采集操作与慢帧重合只能作为排查线索。</p>':''}
      ${rounds.map((r,i)=>`<div class="q-bench-line"><strong>${i+1}　${esc(r.label)}</strong><span>${stat(r.fps,' FPS')}　·　1% Low ${stat(r.low)}　·　P99 ${stat(r.p99,' ms')}</span>
      <small>${r.mode==='off'?'独立场景计帧':stat(r.cpu,'% CPU')+'　·　峰值 '+stat(r.ram,' MiB')+'　·　变化 '+stat(r.delta,' MiB')}</small>
      ${frameCost(r)}
      ${r.issues.length?'<em>'+esc(r.issues.join('，'))+'</em>':''}</div>`).join('')||'<p>等待首轮数据…</p>'}</details>
    <small>每轮预热 2 秒，统计随后 8 秒的成功提交。基准轮关闭采集器，协调进程待命。工具数据合计采集与协调进程，CPU 按整机计算，显示 0 可能低于采样精度。内存按工作集相加。客户端界面、场景和驱动开销另计。限帧短测可能低估开销，请在实际游戏中复核。${rec?.encodeBusy?'观测到视频编码引擎活动。':rec?'未确认硬件编码。':''}</small>`;
}
function renderDiagnostic(s){
  const box=el('diagnostic'),d=s.diagnostic;
  box.hidden=!s.selfTest;
  if(!s.selfTest)return;
  box.dataset.result=s.active?'running':d?.passed?'pass':'incomplete';
  if(s.active){
    box.innerHTML='<strong>本机自检 · '+(s.stopping?'正在停止':s.ms>12000?'正在核对证据':'约剩 '+Math.ceil((12000-s.ms)/1000)+' 秒')+'</strong><progress max="12000" value="'+s.ms+'"></progress><small>第 5 秒会主动暂停画面提交。以下是校准窗口读数与模拟按键。</small>';
    return;
  }
  const text=[(s.presentCount||0)+' / '+stat(s.submitted)+' 帧提交',d?.peak?'校准卡顿 '+d.peak.ms+' ms':'',
    ((d?.videoMs||0)/1000).toFixed(2)+' 秒录像',(d?.inputs||0)+' 次模拟操作'].filter(Boolean).join('　·　');
  box.innerHTML='<div class="q-row q-wrap"><strong class="q-fill">'+(d?.passed?'本机自检通过':'自检未通过')+'</strong>'+
    (d?.key?'<button data-act="detail" data-key="'+esc(d.key)+'">查看校准事件</button>':'')+
    (d?.chord!=null?'<button data-act="chord" data-key="'+esc(d.key)+'">回放 W + Space</button>':'')+
    '<button class="q-primary" data-act="desk">新建测试</button></div><small>'+esc(text)+'</small>'+
    (d?.problems?.length?'<div>'+esc(d.problems.join('。'))+'</div>':'');
}
function render(s){
  if(s.markCheck)return renderMarks(s);
  if(s.bench)return renderBench(s);
  const box=el('run');
  if(s.plan&&box.dataset.phase!==String(s.active)){
    box.hidden=false;box.dataset.phase=String(s.active);
    if(s.active){
      box.innerHTML='<strong>复测 · '+esc(s.plan.key)+'　每次尝试结束按 F'+s.markKey+'，未复现也请标记。</strong>'+planInfo(s.plan);
      el('markbox').querySelector('button').textContent='记录一次';
      el('note').placeholder='记录这一次的现象，结束后判定';
    }else{
      box.textContent='正在核对复测证据…';
      showRun(s,box).catch(e=>{if(box.isConnected){box.textContent=e.message;box.dataset.phase=''}});
    }
  }
  el('time').textContent=time(s.ms);el('phase').textContent=s.phase;
  el('hint').textContent=[s.calibrate?'独立校准':s.process,s.warning,s.segments+' 段视频',s.frames+' 张截图',(s.free/1024).toFixed(1)+' GiB 可用'].filter(Boolean).join('　·　');
  if(s.recovery)el('hint').textContent+='　·　已恢复 '+s.recovery.recovered+' 份，异常回执 '+s.recovery.invalid+' 份，未封存 '+s.recovery.orphaned+' 份';
  renderDiagnostic(s);
  const ctl=el('control'),key=[s.active,s.paused,s.stopping,s.overlay].join();
  if(ctl.dataset.key!==key){
    ctl.dataset.key=key;
    ctl.innerHTML=s.active?s.stopping?'正在封存…':`<button data-act="overlay">面板 · ${['隐藏','极简','标准','详细'][s.overlay]}</button><button data-act="pause">${s.paused?'继续':'暂停'}</button><button class="q-stop" data-act="stop">结束测试</button>`:'<button data-act="timeline">回放补记</button><button data-act="compare">版本对照</button><button class="q-primary" data-act="export">导出报告</button>';
    if(s.selfTest&&s.active&&!s.stopping)ctl.innerHTML='<button class="q-stop" data-act="stop">停止自检</button>';
  }
  el('markbox').hidden=el('log').hidden=!s.active||s.selfTest;el('log').textContent=logSource?'断开日志':'连接日志';
  const v=s.last||{};
  const dxgi=v.origin==='DXGI';
  const origin=dxgi?'DXGI 提交 FPS':v.origin==='日志'?'日志 FPS':measures.fps;
  el('readings').innerHTML=['fps','frame','cpu','gpu','ram','vram','captureFps',v.groupRam!=null?'groupCpu':'toolCpu'].map(k=>`<div><small>${k==='fps'?origin:measures[k]}</small><strong>${stat(v[k])}</strong></div>`).join('');
  el('source').textContent=[
    dxgi?'最近 5 秒 · P99 '+stat(v.p99,' ms')+'　1% Low '+stat(v.low,' FPS')+(v.p99==null?'（需 100 个间隔）':''):'',
    dxgi?'按进程提交计，实际显示帧数可能不同':'',
    s.frameTrace==='unavailable'?'DXGI 不可用（'+s.frameCode+'），可连接游戏日志':'',
    v.origin==='日志'?'使用游戏日志，按本机读取时间对齐':'',
    s.frameTrace==='ready'&&!dxgi&&s.active&&s.focus?'等待 DXGI 提交数据，可连接日志补充':'',
    s.multiple?'检测到多个交换链，按每批提交最多的一条统计':'',
    s.lossCount?'丢失 '+s.lossCount+' 批帧事件，已分开统计':'',
    s.mode==='monitor'?'仅监测，未录制画面':'',
    s.encoderPolicy==='software-pressure'?'采集句柄持续增加，已于 '+time(s.encoderSince)+' 切换到软件编码':
      s.encoderPolicy==='software-retry'?'自动编码启动失败，已改用软件编码':
      s.encoderPolicy==='auto-retry'?'软件编码不可用，已恢复自动选择，请关注采集进程句柄':'',
    v.groupRam!=null?'采集与协调进程合计 '+v.groupRam+' MiB（CPU 按整机计）':'',
    s.written?'累计封存 '+(s.written/1048576).toFixed(1)+' MiB':'',
    s.encoded?'视频 '+s.encoded+' 帧，队列跳帧 '+(s.skipped||0)+'，编码少帧 '+s.encoderLost:''
  ].filter(Boolean).join('　·　');
  el('chart').innerHTML=chart(s.samples,val('metric'));
  const ev=s.events;
  const labels=[v.fps!=null||v.frame!=null?'有读数':'等日志',v.cpu!=null?'已采样':'等采样',v.ram!=null?'已采样':'等采样',logSource?'已连接':'等日志',s.frames+' 帧',v.ping!=null?'已采样':'等日志',s.segments+' 段',ev.length+' 标记',ev.filter(e=>e.state==='待调查').length+' 待查',s.busy?'分析中':s.calls.length+' 次调用','等复测','草稿','用例','人工确认'];
  if(s.controls){
    labels[7]=(s.input?.privacy?'暂停 · ':s.calibrate?'模拟 · ':'')+s.presses+' 次';
    el('hint').textContent+='　·　操作记录 '+(s.input?.privacy?'已暂停，Ctrl + Alt + F7 恢复':s.active&&s.input?.active?(s.input.held.join(' + ')||'已开启'):s.presses+' 次');
  }
  if(s.measureFrames&&v.fps==null&&v.frame==null&&s.frameTrace!=='unavailable')labels[0]=s.active?'等提交':'无读数';
  labels.forEach((n,i)=>el('role'+i).textContent=!ev.length&&i>9?'待命':n);
  renderQueue(ev);
  el('footer').textContent='分析调用 '+s.calls.length+' / '+(s.route?s.budget:0)+'　·　'+(s.calls.length?s.calls.map(c=>c.key+' '+c.status+' 输入 '+stat(c.input)+' 命中 '+stat(c.cached)+' 输出 '+stat(c.output)).join('　'):'尚未请求模型')+'　·　— 表示未提供';
}
async function tail(s){
  const src=logSource;if(!src||reading||s.sid!==src.sid)return;
  reading=true;
  try{
    const f=await src.handle.getFile();
    if(f.size<src.pos){src.pos=0;src.line=0;src.rest=''}
    if(!s.focus){src.pos=f.size;src.rest='';return}
    if(f.size===src.pos)return;
    if(f.size-src.pos>50000){src.pos=f.size-50000;src.rest='';notice('日志过快，仅保留最新 50 KB')}
    const data=await f.slice(src.pos).arrayBuffer();src.pos=f.size;
    const lines=(src.rest+src.decoder.decode(data,{stream:true})).split(/\r?\n/);src.rest=lines.pop().slice(0,500);
    if(!lines.length||src!==logSource)return;
    const line=src.line;src.line+=lines.length;
    await rpc('log',{sid:s.sid,line:line+Math.max(0,lines.length-200),lines:lines.slice(-200).map(l=>l.slice(0,500))});
  }catch{logSource=null;notice('日志已断开。可重新选择文件，录像继续。')}finally{reading=false}
}
function watch(){
  clearInterval(timer);
  timer=setInterval(guard(async()=>{
    if(polling||!sid)return;
    polling=true;
    try{
      const s=await rpc('status');
      if(s.sid!==sid)return;
      current=s;
      if(s.active)await tail(s);else{logSource=null;clearInterval(timer)}
      if(s.sid!==sid)return;
      if(s.review&&s.review!==review&&s.events.length){
        review=s.review;
        const target=s.reviewKey||s.events[0].key;
        if(tab==='board'&&!val('note')?.trim()){if(!dlg.open)dlg.showModal();await detail(target)}
        else if(dlg.open)notice('已保留当前编辑，最近标记为 '+target+'。');
      }else if(dlg.open&&tab==='board')render(s);
    }finally{polling=false}
  }),1100);
}
async function history(){
  home=await rpc('home');
  if(home.live){notice('当前仍有测试在进行。请先结束，再查看其他场次。');return}
  view('history','<h2>测试记录</h2><p>仅保存在本机，点击一场测试查看证据与报告。</p><div class="q-history">'+(home.history.map(s=>`<button data-act="open" data-key="${s.sid}"><small>${new Date(s.started).toLocaleString()}${s.caseKey?'　·　复测 '+esc(s.caseKey):''}</small><b>${esc(s.project)}</b><span>${esc(s.build)} · ${time(s.ms)}</span></button>`).join('')||'还没有测试记录')+'</div>');
}
function convertClock(t,from,to){
  if(!from?.length||!to||from.length!==to.length)return t;
  let i=from.findLastIndex(x=>x<=t);
  if(i<0)return to[0];
  if(i===from.length-1)return to[i]+t-from[i];
  return to[i]+(t-from[i])*(to[i+1]-to[i])/Math.max(.001,from[i+1]-from[i]);
}
// The playback position may lie *between* two pictures. A paused frame
// must keep the state at exposure, even when a key changed in that gap.
export function pictureTime(m,seconds){
  if(!m.playback?.length||m.playback.length!==m.captured?.length)return m.start+seconds*1000;
  const i=m.playback.findLastIndex(x=>x<=seconds*1000+.01);
  return m.start+m.captured[Math.max(0,i)];
}
function drawInput(rows,ms){
  const node=el('held');if(!node||!current.controls)return;
  const state=rows.findLast(r=>r.ms<=ms);
  const keys=state?.active?state.held:[];
  const label=state?.privacy?'隐私暂停':!state?.active?'无操作数据':!keys.length?'未按键':'';
  const stamp=(ms/1000).toFixed(3)+' s';
  node.dataset.ms=String(Math.round(ms));
  node.innerHTML='<small>'+stamp+(current.calibrate?' · 模拟':'')+'</small>'+esc(label)+keys.map(k=>'<kbd>'+esc(k)+'</kbd>').join('');
}
function frameSteps(m,files,video,player){
  const select=el('files');
  if(!select||!m.captured?.length||m.playback?.length!==m.captured.length)return;
  const bar=document.createElement('div');bar.id='qa-steps-video';bar.className='q-row q-wrap';
  bar.innerHTML='<button type="button">← 上一帧</button><button type="button">下一帧 →</button><small class="q-fill"></small>';
  player.after(bar);
  const [back,next,info]=bar.children;
  let index=0;
  function neighbor(step){
    let i=files.indexOf(m);
    if(i<0)return;
    for(i+=step;files[i];i+=step){
      const clip=files[i];
      if(clip.type!=='segment')continue;
      if(!clip.captured?.length||clip.playback?.length!==clip.captured.length)return;
      const at=clip.start+clip.captured.at(step>0?0:-1);
      const gap=step*(at-m.start-m.captured.at(step>0?-1:0));
      if(gap>0&&gap<=250)return {i,at};
      return;
    }
  }
  const before=neighbor(-1),after=neighbor(1);
  const jump=guard(async step=>{
    if(!bar.isConnected||video.seeking||video.readyState<2)return;
    video.pause();
    const target=index+step;
    if(m.playback[target]!=null){
      // Seek inside the requested frame, away from PTS rounding boundaries.
      video.currentTime=(m.playback[target]+.25)/1000;
    }else{
      const link=step<0?before:after;
      if(link){select.selectedIndex=link.i;await select.onchange(false,link.at+.25)}
    }
  });
  back.onclick=()=>jump(-1);next.onclick=()=>jump(1);
  return ms=>{
    index=Math.max(0,m.captured.findLastIndex(x=>x<=ms-m.start));
    back.disabled=index===0&&!before;next.disabled=index===m.captured.length-1&&!after;
    const chosen=el('actions')?.querySelector('.selected');
    const delta=chosen?ms-Number(chosen.dataset.at):0;
    info.textContent=chosen?chosen.querySelector('kbd').textContent+' 按下'+(delta<0?'前 ':'后 ')+Math.abs(delta)+' ms':'本段第 '+(index+1)+' / '+m.captured.length+' 帧';
  };
}
async function media(m,at,rows=[],files=[],point=()=>{}){
  clearVideo();const id=clip,player=el('player');player.textContent='读取本地片段…';
  let res;
  try{res=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sid,op:'media',file:m.file})});}catch(error){
    if(id!==clip)return;
    player.textContent='读取录像失败，请检查连接后重试。';el('held').replaceChildren();throw error;
  }
  if(!res.ok){
    if(id!==clip)return;
    player.textContent='片段缺失、变化或已经过期，请刷新证据。';
    el('held').replaceChildren();throw Error(player.textContent);
  }
  const blob=await res.blob();if(id!==clip)return;
  url=URL.createObjectURL(blob);
  const node=document.createElement(m.type==='frame'?'img':'video');
  if(m.type!=='frame'){
    node.controls=true;node.preload='auto';
    const steps=frameSteps(m,files,node,player);
    const show=t=>{
      if(id!==clip)return;
      const ms=pictureTime(m,t);
      drawInput(rows,ms);point(ms);steps?.(ms);
    };
    if(m.approximate||!m.captured?.length||m.playback?.length!==m.captured.length)notice('缺少完整的逐帧时间，本段操作时间为近似值');
    node.onloadedmetadata=()=>{
      if(at>m.start&&at<m.end)node.currentTime=Math.min(node.duration,convertClock(at-m.start,m.captured,m.playback)/1000);
      if(!node.seeking)show(node.currentTime);
    };
    node.addEventListener('seeked',()=>show(node.currentTime));
    if(node.requestVideoFrameCallback){
      const frame=(_,meta)=>{if(id===clip){if(!node.seeking&&!node.paused)show(meta.mediaTime);node.requestVideoFrameCallback(frame)}};
      node.requestVideoFrameCallback(frame);
      node.addEventListener('pause',()=>{if(!node.seeking)show(node.currentTime)});
    }else node.addEventListener('timeupdate',()=>show(node.currentTime));
    node.onended=()=>{
      const select=el('files');if(id!==clip||!select)return;
      const next=files.findIndex((item,i)=>i>select.selectedIndex&&item.type==='segment');
      if(next<0)return;
      const gap=files[next].start-(m.start+(m.captured?.at(-1)??m.end-m.start));
      if(gap>250){notice('录像在这里中断。请手动选择下一段，间隔约 '+(gap/1000).toFixed(2)+' 秒。');return}
      select.selectedIndex=next;select.onchange(true);
    };
  }
  node.onerror=()=>{if(id===clip)player.textContent='浏览器无法解码该片段，请改选关键帧。'};
  node.src=url;player.replaceChildren(node);drawInput(rows,m.start);point(m.start);
}
function actionButtons(actions,origin=0){
  return actions.map(a=>`<button data-at="${a.start}" data-until="${a.end}"><small>${((a.start-origin)/1000).toFixed(3)} s</small><kbd>${esc(a.key)}</kbd><small>${a.duration==null?'末端未知':a.duration+' ms'}${a.interrupted?' · 中断':''}</small></button>`).join('')||'没有记录到操作';
}
function centerAction(button){
  const box=button.parentElement;
  box.scrollTop=button.offsetTop-(box.clientHeight-button.offsetHeight)/2;
}
// Find an actual picture of this key state, even across a segment boundary.
// A tap between two frames is still evidence, but neither frame shows it.
export function keyFrame(files,controls,t,until){
  const change=controls.find(r=>r.ms>t)?.ms??until;
  const aim=Math.min(t+80,Math.floor((t+Math.min(change,until))/2));
  let match;
  for(const [i,m] of files.entries()){
    if(m.type!=='segment'||m.end<=t||m.start>=until)continue;
    // A key may outlive the original chord. Prefer that chord, then the
    // first frame still holding the key. Never infer an unobserved frame.
    if(m.approximate||!m.captured?.length||m.playback?.length!==m.captured.length)continue;
    const points=m.captured.map(x=>x+m.start);
    for(const at of points){
      if(at<t||at>=until)continue;
      const delta=Math.abs(at-aim);
      const same=at<change;
      if(!match||(same&&!match.same)||(same===match.same&&delta<match.delta))
        match={i,delta,same,at:Math.min(at+.25,m.end-.25),frame:at};
    }
  }
  return match;
}
async function timeline(){
  view('timeline',`<div class="q-row"><button data-act="back">← 返回</button><h3>回放补记 · ${esc(current.project)}</h3></div>
  <div class="q-board q-details"><section class="q-box"><div id="qa-player"></div><div id="qa-held"></div><select id="qa-files"></select>
  ${current.controls?'<details open><summary>这一分钟的操作 · 点按定位</summary><div id="qa-actions"></div></details>':''}</section>
  <section class="q-box"><h3 id="qa-point"></h3>
  <label>定位测试时间<input type="range" id="qa-seek" min="0" max="${current.ms}" step="100" value="${Math.max(0,current.ms-60000)}"></label>
  <p>拖动后松开，查看该时刻起一分钟内仍保留的分段。播放时可以直接在当前帧补记。</p>
  <label>问题或建议<textarea id="qa-retro" maxlength="400"></textarea></label>
  <button class="q-primary" data-act="retro">在当前时间补记</button></section></div>`);
  const seek=el('seek'),files=el('files');
  const point=t=>{if(!seek.isConnected)return;seek.value=t;el('point').dataset.ms=Math.min(current.ms,Math.round(t));el('point').textContent=precise(t)+' / '+time(current.ms)};
  let request=0;
  seek.oninput=()=>{request++;clearVideo();el('player').replaceChildren();el('held').replaceChildren();el('actions')?.replaceChildren();files.hidden=true;point(+seek.value)};
  seek.onchange=guard(async()=>{
    const id=++request,{media:items,position,controls,actions,excluded}=await rpc('timeline',{position:+seek.value});
    if(!seek.isConnected||request!==id)return;
    const list=items.filter(m=>m.end>=position-100);
    files.hidden=!list.length;
    notice(excluded?'这段时间有 '+excluded+' 份画面缺失或已变化，回放已排除。':'');
    if(current.controls){
      const buttons=el('actions');
      buttons.innerHTML=actionButtons(actions);
      buttons.onclick=guard(async ev=>{
        const button=ev.target.closest('button[data-at]');if(!button)return;
        for(const item of buttons.children)item.classList.toggle('selected',item===button);
        centerAction(button);
        const t=Number(button.dataset.at),match=keyFrame(list,controls,t,Number(button.dataset.until));
        if(!match){
          clearVideo();point(t);el('player').textContent='这次按键没有对应画面，已定位到操作时间。';drawInput(controls,t);return;
        }
        files.selectedIndex=match.i;await files.onchange(false,match.at);
      });
    }
    if(!list.length){point(position);el('player').textContent='此处没有保留画面，可按时间补记';drawInput(controls,position);return}
    files.innerHTML=list.map((m,i)=>`<option value="${i}" ${m.type==='segment'?'data-video="1"':''}>${time(m.start)} · ${m.type==='segment'?'视频':'关键帧'}</option>`).join('');
    files.onchange=guard(async (autoplay,at=0)=>{
      const m=list[files.selectedIndex];await media(m,at,controls,list,point);
      if(!seek.isConnected||id!==request||list[files.selectedIndex]!==m)return;
      const video=el('player').querySelector('video');
      if(video&&autoplay===true)await video.play();
    });
    const match=pictureNear(list,position);
    let i=match?.i??-1;
    if(i<0&&position===0&&id===1&&list[0].start<1500){
      i=0;notice('开测时尚未采到画面，已定位到首份记录 '+precise(list[0].start)+'。');
    }
    files.selectedIndex=i;
    if(i<0){
      point(position);el('player').textContent='此刻没有画面，可以选取后续片段或在这里补记。';drawInput(controls,position);
    }else await files.onchange(false,match?.at??list[i].start);
  });
  point(+seek.value);await seek.onchange();
}
// Drafts belong to one event in one session, and live in this renderer only.
// Record deltas so refreshing new voice results or a remote edit cannot replay
// stale fields over the latest server copy. Never auto-submit or export a draft.
const reviewDrafts=new Map(),pendingReviews=new Map();
const draftId=(session,key)=>session+'/'+key;
function editGuard(e){
  const id=draftId(sid,e.key),panel=el('draft'),form=panel.parentElement;
  const names={note:'补充现象',category:'分类',owner:'主责岗位',severity:'严重程度',priority:'调查优先级',
    steps:'复现步骤',expected:'预期结果',outcome:'判定结果',same:'复测条件',state:'复核状态',trials:'复测次数',hits:'出现次数'};
  const fields=Object.keys(names).filter(k=>el(k)&&!el(k).readOnly&&!el(k).disabled);
  const nodes=Object.fromEntries(fields.map(k=>[k,el(k)]));
  const value=k=>k==='same'?nodes[k].checked:nodes[k].value;
  const put=(k,v)=>{if(k==='same')nodes[k].checked=v;else nodes[k].value=v};
  const snapshot=()=>Object.fromEntries(fields.map(k=>[k,value(k)]));
  const base=snapshot(),locked=e.attempt&&current.active;
  let saving=false;
  const draft=reviewDrafts.get(id);
  const conflicts=[];
  for(const [k,item]of Object.entries(draft||{})){
    if(!fields.includes(k)||base[k]===item.next)continue;
    if(base[k]===item.from)put(k,item.next);
    else conflicts.push(k);
  }
  function update(){
    const changes={};
    for(const k of fields){
      const next=value(k);
      if(conflicts.includes(k))changes[k]=draft[k];
      else if(next!==base[k])changes[k]={from:base[k],next};
    }
    if(Object.keys(changes).length)reviewDrafts.set(id,changes);
    else reviewDrafts.delete(id);
    if(!panel.isConnected)return;
    panel.hidden=!saving&&!reviewDrafts.has(id);
    panel.dataset.conflict=String(!!conflicts.length);
    el('discard').hidden=saving||!!conflicts.length;
    el('resolve').hidden=!conflicts.length;
    el('draft-title').textContent=saving?'正在保存 · 继续编辑的部分会留在草稿中':conflicts.length?'记录有新修改，请选择冲突字段的内容':'复核未保存 · 仅在本次打开客户端期间保留';
    for(const k of conflicts)el(k).disabled=true;
    for(const b of dlg.querySelectorAll('[data-act=save],[data-act=retest],[data-act=merge]'))b.disabled=!!(saving||locked||conflicts.length);
  }
  const label=v=>typeof v==='boolean'?(v?'已勾选':'未勾选'):v||'（空白）';
  if(conflicts.length)el('conflicts').textContent=conflicts.map(k=>names[k]+'\n新版　'+label(base[k])+'\n草稿　'+label(draft[k].next)).join('\n\n');
  function resolveLocal(useMine){
    for(const k of conflicts){
      el(k).disabled=false;
      if(useMine)put(k,draft[k].next);
    }
    conflicts.length=0;update();
  }
  el('mine').onclick=()=>resolveLocal(true);
  el('latest').onclick=()=>resolveLocal(false);
  el('discard').onclick=()=>{for(const k of fields)put(k,base[k]);update()};
  const track=ev=>{if(fields.some(k=>ev.target===el(k)))update()};
  form.addEventListener('input',track);form.addEventListener('change',track);update();
  // Compare against the submitted values even if the user has typed all
  // the way back to the old value. Only rebase after a successful write.
  panel.commit=async payload=>{
    const sent=snapshot();
    saving=true;update();
    const job=rpc('update',payload);
    pendingReviews.set(id,job);
    try{
      const {e:saved}=await job;
      for(const k of fields){
        base[k]=k==='same'?saved.sameConditions:String(saved[k]??'');
        if(value(k)===sent[k])put(k,base[k]);
      }
      if(panel.isConnected){
        openedEvent=saved;el('body').dataset.rev=saved.rev;
      }
      return saved;
    }finally{
      pendingReviews.delete(id);
      saving=false;update();
    }
  };
}
async function detail(key,at){
  const token=version;
  const pending=pendingReviews.get(draftId(sid,key));
  if(pending){
    await pending.catch(()=>{});
    if(token!==version)return;
  }
  const response=await rpc('detail',{key}),{e,d,media:files,samples,logs,controls,actions,excluded=[]}=response;
  if(token!==version)return;
  if(current.markCheck)return markReplay(response);
  activeKey=e.key;openedEvent=e;
  const field=(label,k)=>`<label>${label}<textarea id="qa-${k}" maxlength="${k==='steps'?900:400}">${esc(e[k])}</textarea></label>`;
  const {before,after,missing}=d.duration;
  view('detail',`<div class="q-row q-wrap"><button data-act="back">← ${returnRun?'复测汇总':'返回'}</button><h3 class="q-fill">${e.key}　${eventClock(e)} · ${esc(e.category)}　${esc(e.owner)}</h3>
    ${!current.active&&!current.selfTest&&!e.merged&&!e.attempt&&e.state!=='已撤销'?'<button data-act="retest">保存并复测</button>':''}
    <button data-act="reload">刷新证据</button><button class="q-primary" data-act="save" ${e.attempt&&current.active?'disabled':''}>${e.attempt?'保存并回汇总':'保存复核'}</button></div>
    <div class="q-board q-details"><section><div class="q-box"><h3>现场证据　<small>收到标记 ${precise(e.at)}</small></h3>
    ${response.marker?'<div class="q-check q-brief"><strong>'+esc(response.marker)+'</strong><small>'+(e.secondAt?'第二次按下间隔 '+(e.secondAt-e.at)+' ms　·　':'')+(response.picture?.delta<=100?'最近录像帧相差 '+response.picture.delta+' ms':current.active?'等待封存同期画面':'没有可精确定位的同期录像')+'</small></div>':''}
    <p>${e.beforeStartMs?'你描述的时刻早于开测 '+(e.beforeStartMs/1000).toFixed(3)+' 秒。已保留原话和实际标记时间，本场没有对应的画面、读数或操作。':current.mode==='monitor'?'仅监测 · 本场没有录制画面':current.selfTest?'校准录像覆盖 '+((before+after)/1000).toFixed(2)+' 秒 · 第 5 秒模拟卡顿':'视频覆盖　前 '+(before/1000).toFixed(2)+' 秒　后 '+(after/1000).toFixed(2)+' 秒　距 90 秒目标差 '+(missing/1000).toFixed(2)+' 秒'}</p>
    ${excluded.length?'<details open class="q-alert"><summary>已排除 '+excluded.length+' 份异常证据</summary><pre>'+esc(excluded.map(m=>m.file+' · '+m.why).join('\n'))+'</pre></details>':''}
    <div id="qa-player">${files.length?'':'这段时间没有可回放的画面'}</div><div id="qa-held"></div>
    <div id="qa-strip" ${e.beforeStartMs?'hidden':''}>
      <div class="q-row q-wrap"><strong id="qa-stamp" class="q-fill"></strong><label class="q-metric-choice">指标 ${selector()}</label><strong id="qa-value"></strong></div>
      <div id="qa-chart" class="q-chart" title="点击曲线定位录像"></div>
      <input type="range" id="qa-cursor" step="1" aria-label="按采样时间定位" hidden>
      <small id="qa-reading"></small>
      <div class="q-row q-wrap"><button id="qa-return-mark">回到标记</button><button id="qa-min"></button><button id="qa-max"></button></div>
      <small id="qa-near-log"></small>
    </div>
    ${current.controls?`<details open><summary>操作轨迹 · ${actions.length} 次　${current.calibrate?'模拟按键':'点按定位'}</summary>
      <div id="qa-actions">${actionButtons(actions,e.ms)}</div></details>`:''}
    ${files.length?'<select id="qa-files">'+files.map((m,i)=>`<option value="${i}" ${m.type==='segment'?'data-video="1"':''}>${time(m.start)}　${m.type==='segment'?'视频 · '+((m.end-m.start)/1000).toFixed(2)+' s':'关键帧'}　${m.width} × ${m.height}</option>`).join('')+'</select>':''}
    ${d.facts.dxgi?`<div class="q-check"><strong>DXGI 提交间隔</strong><small>共 ${d.facts.dxgi.n} 个间隔　·　P99 ${stat(d.facts.dxgi.p99,' ms')}　·　1% Low ${stat(d.facts.dxgi.low,' FPS')}</small>
    ${d.spikes.length?`<small>最长的 ${d.spikes.length} 次间隔（≥ 50 ms），点按查看恢复提交的时刻。</small><div id="qa-spikes">${d.spikes.map(x=>`<button data-at="${x.at}">${x.ms} ms <small>${((x.at-e.ms)/1000).toFixed(2)} s</small></button>`).join('')}</div>`:''}</div>`:''}
    <div class="q-stats">${Object.entries(d.stats).map(([k,a])=>`<span>${measures[k]}　${a.join(' – ')}</span>`).join('')||'没有同期采样'}</div>
    <details><summary>日志片段 · ${logs.length} 行</summary>
    <small>按本机读取时间定位，行号从连接日志时起计。${logs.length>=80?'此处最多显示最近 80 行。':''}</small>
    <div id="qa-loglist">${logs.map(l=>`<button data-at="${l.ms}"><small>${precise(l.ms)}　+${l.n}</small>${esc(l.line)}</button>`).join('')||'未取得日志'}</div></details></div>
    <div class="q-box"><h3>专项研判</h3><p>${esc(d.analysis)}</p><pre>${esc(e.advice)}</pre>
    ${current.route?'<button data-act="preview">预览脱敏分析内容</button><div id="qa-preview"></div>':'<small>本地保密 · 未启用联网分析</small>'}</div></section>
    <section class="q-box">
    ${e.attempt?`<div class="q-check"><strong>第 ${current.events.filter(a=>a.attempt&&a.ms<=e.ms).length} 次标记　·　判定结果</strong>
    ${current.active?'<small>本轮结束后再判定。若此时结束，请先返回工作台。</small>':''}
    <label>这次尝试${select('outcome',['未判定','仍可复现','未再出现','无法判断'],e.outcome)}</label>
    <label class="q-row"><input type="checkbox" id="qa-same" ${e.sameConditions?'checked':''}>已核对设备、画质、存档及操作路径一致</label>
    <small>只计入有证据的尝试。未再出现不会自动关闭原事件。</small></div>`:''}
    <div class="q-check q-draft" id="qa-draft" hidden>
      <div class="q-row q-wrap"><strong class="q-fill" id="qa-draft-title"></strong><button id="qa-discard">放弃草稿</button></div>
      <div id="qa-resolve" hidden><pre id="qa-conflicts"></pre><div class="q-row q-wrap"><button id="qa-latest">保留新版</button><button id="qa-mine">带入我的草稿</button></div></div>
    </div>
    <h3>原始记录</h3><pre>${esc(e.original||'快捷标记，未附文字')}</pre>
    <div class="q-pair"><label>分类${select('category',categories,e.category)}</label><label>主责岗位${select('owner',roles,e.owner)}</label>
    <label>严重程度${select('severity',['未定','阻断','严重','一般','轻微'],e.severity)}</label><label>调查优先级${select('priority',['常规','优先'],e.priority)}</label></div>
    ${field('补充现象','note')}${field('复现步骤','steps')}${field('预期结果','expected')}
    ${e.attempt?'':`<div class="q-pair"><label>手填复测次数<input id="qa-trials" type="number" min="0" max="9999" value="${e.trials}"></label><label>手填出现次数<input id="qa-hits" type="number" min="0" max="9999" value="${e.hits}"></label></div>`}
    <label>复核状态${select('state',e.attempt?[...new Set([e.state,'待回归','已撤销'])]:states,e.state)}</label><p>验收鼠　${esc(d.check.join('、')||'材料齐备，等待人工判断')}</p>
    <details open><summary>缺陷记录鼠 · 草稿</summary><pre>${esc(d.bug)}</pre></details>
    <details open><summary>用例鼠 · 回归用例</summary><pre>${esc(d.test)}</pre></details>
    <details><summary>交接与合并 · ${e.trail.length} 次变更</summary><pre>${esc(e.trail.map(t=>(t.at?new Date(t.at).toLocaleString():time(t.ms))+' '+t.owner+' · '+t.state+(t.outcome?' · '+t.outcome:'')).join('\n'))}</pre>
    <div class="q-row"><select id="qa-into"><option value="">保留独立事件</option>${current.events.filter(a=>a.key!==key&&!a.merged).map(a=>option(a.key,a.key+' '+a.label,a.key===e.merged)).join('')}</select><button data-act="merge">应用</button></div></details></section></div>`);
  el('body').dataset.rev=e.rev;
  if(e.attempt){
    el('steps').readOnly=el('expected').readOnly=true;el('category').disabled=true;
    if(current.active)for(const input of dlg.querySelectorAll('.q-details section:nth-child(2) :is(input,textarea,select)'))input.disabled=true;
  }
  if(d.facts.dxgi)el('metric').value='fps';
  editGuard(e);
  el('category').onchange=()=>{if(val('category')==='优化建议')el('state').value='体验建议'};
  const picker=el('files'),player=el('player');
  const selectButton=button=>{
    for(const item of dlg.querySelectorAll('[data-at].selected'))item.classList.remove('selected');
    button?.classList.add('selected');
  };
  const show=async (i,at)=>{
    notice('');
    picker.selectedIndex=i;
    await media(files[i],at,controls,files,point);
  };
  const gap=(t,message)=>{
    clearVideo();
    if(picker)picker.selectedIndex=-1;
    player.textContent=message;
    const nearest=pictureNear(files,t,false,Infinity);
    if(nearest&&!nearest.approximate){
      const diff=Math.round(nearest.at)-t;
      const other=document.createElement('button');
      other.textContent='查看'+(diff<0?'前':'后')+' '+(Math.abs(diff)/1000).toFixed(3)+' 秒的画面';
      other.onclick=guard(async()=>{selectButton();await show(nearest.i,nearest.at)});
      player.append(other);
    }
    drawInput(controls,t);point(t);
  };
  const locate=guard(async(t,still=false,button)=>{
    if(!player.isConnected)return;
    selectButton(button);notice('');
    const match=pictureNear(files,t,still);
    if(!match)return gap(t,current.mode==='monitor'?'本场仅监测，未录制画面':'此刻没有同期画面，已定位到对应读数与操作。');
    await show(match.i,match.at);
  });
  const point=reviewStrip(samples,logs,e,locate);
  const jump=guard(async ev=>{
    const button=ev.target.closest('button[data-at]');if(!button)return;
    const t=Number(button.dataset.at);
    if(!button.closest('#qa-actions'))return locate(t,false,button);
    const match=keyFrame(files,controls,t,Number(button.dataset.until));
    centerAction(button);selectButton(button);
    if(!match)return gap(t,'这次按键没有对应画面，仅显示操作记录。');
    await show(match.i,match.at);
  });
  for(const node of [el('actions'),el('spikes'),el('loglist')])if(node)node.onclick=jump;
  if(picker){
    picker.onchange=guard(async (autoplay,frameAt)=>{
      const i=picker.selectedIndex;
      if(i<0)return;
      if(frameAt==null)selectButton();
      await show(i,frameAt??files[i].start);
      if(autoplay===true&&player.isConnected&&picker.selectedIndex===i)await player.querySelector('video')?.play();
    });
  }
  const list=el('actions');
  if(list){
    const near=[...list.children].find(b=>Number(b.dataset.at)>=(at??e.ms-2000));
    if(near)list.scrollTop=near.offsetTop;
    if(at!=null&&near)return await jump({target:near});
  }
  if(!e.beforeStartMs)await locate(e.ms,e.gesture==='截图');
}
async function click(ev){
  const b=ev.target.closest('button[data-act]');if(!b||b.disabled)return;
  const {act,key,i}=b.dataset;
  notice('');b.disabled=true;
  try{
    if(act==='close')return dlg.close();
    if(act==='desk')return await desk();
    if(act==='history')return await history();
    if(act==='refresh'){
      const {windows}=await rpc('windows');
      if(b.isConnected)el('target').innerHTML=option('','选择目标窗口')+option('demo','独立校准窗口 · 不采集桌面')+windows.map(w=>option(w.id,w.title+'　· '+w.process+' #'+w.pid+'　'+w.width+'×'+w.height)).join('');
    }
    if(act==='routes'){
      const {routes}=await rpc('routes');
      if(!b.isConnected)return;
      el('route').innerHTML=option('','本地保密 · 零模型请求')+routes.map(r=>option(r.route,r.route)).join('');
      el('route').onchange();if(!routes.length)notice('允许池中没有已就绪的 Astra 或官方 DeepSeek 线路，仍可本地测试。');
    }
    if(['diagnostic','bench','markcheck'].includes(act)){
      sid=(await rpc('start',{target:act==='diagnostic'?'framecheck':act})).sid;
      await board();
    }
    if(act==='start'){
      if(!val('target'))return notice('请刷新并选择游戏窗口，或使用独立校准窗口。');
      const args={markKey:+val('key'),budget:+val('budget'),speech:el('speech').checked,controls:el('controls').checked,measureFrames:el('measureFrames').checked};
      args.conditions=Object.fromEntries(Object.keys(environmentFields).map(k=>[k,val('env-'+k)]));
      if(sourceCase){
        if(!val('build')?.trim()){el('build').focus();return notice('请填写本轮构建版本。')}
        args.baseline={sid:sourceCase.sid,key:sourceCase.key,rev:sourceCase.rev,buildNote:val('build-note')};
      }
      for(const k of ['fps','width','overlay','bitrate','corner','alpha','font'])args[k]=+val(k);
      for(const k of ['target','mode','route','project','build'])args[k]=val(k);
      sid=(await rpc('start',args)).sid;
      await board();
    }
    if(act==='open'||act==='back'){sid=key||returnRun||sid;returnRun='';await board()}
    if(act==='repeat'){
      const target=b.dataset.sid;
      const state=await rpc('status',{sid:target}),{e}=await rpc('detail',{sid:target,key});
      if(!b.isConnected)return;
      if(e.merged||e.state==='已撤销'||!e.steps||!e.expected)return notice('请先回到原事件，检查状态、步骤和预期。');
      setup({sid:target,project:state.project,build:state.build,conditions:state.conditions,preferences:state.preferences,calibrate:state.calibrate,...e});
    }
    if(act==='origin'||act==='attempt'){
      const target=act==='origin'?b.dataset.sid:b.dataset.run;
      const state=await rpc('status',{sid:target});if(!b.isConnected)return;
      sid=target;current=state;returnRun=b.dataset.run;
      await detail(key);
    }
    if(act==='sign'){
      b.closest('.q-run').querySelector('.q-run-head').insertAdjacentHTML('afterend','<div class="q-check q-sign"><strong>确认已核对本轮录像和预期？</strong><small>仅记录本轮结论，不更改原事件。修改用例或证据后需要重新验收。</small><button data-act="approve" class="q-primary" data-digest="'+b.dataset.digest+'">确认验收</button> <button data-act="cancel-sign">返回核对</button></div>');
      b.hidden=true;
    }
    if(act==='cancel-sign'){const panel=b.closest('.q-run');b.closest('.q-sign').remove();panel.querySelector('[data-act=sign]').hidden=false}
    if(act==='approve'){
      const panel=b.closest('.q-run');
      const runId=panel.dataset.sid||sid;
      try{
        const done=await rpc('signoff',{sid:runId,digest:b.dataset.digest,confirm:true});
        if(panel.isConnected)panel.innerHTML=runPanel(done);
        if(sid===runId&&el('run')?.isConnected)el('run').innerHTML=runPanel(done);
        if(el('diff')?.dataset.sid===runId)el('diff').innerHTML=runPanel(done);
      }catch(err){
        const fresh=await rpc('regression',{sid:runId});
        if(panel.isConnected)panel.innerHTML=runPanel(fresh);
        throw err;
      }
    }
    if(act==='role')el('job').textContent=roles[i]+' · '+(i==='7'&&!current.controls?'本场未开启操作记录，仅保留标记和你的说明':jobs[i])+'　'+el('role'+i).textContent;
    if(act==='log'){
      if(logSource){logSource=null;render(current);return}
      if(!window.showOpenFilePicker)return notice('当前浏览器无法持续读取本地日志。');
      try{
        const [handle]=await window.showOpenFilePicker({types:[{description:'本地游戏日志',accept:{'text/plain':['.log','.txt']}}]});
        const file=await handle.getFile();logSource={handle,sid,pos:file.size,line:0,rest:'',decoder:new TextDecoder()};
        notice('仅检查该文件后续新增的 UTF-8 日志，按本机收到时间对齐。行号从连接时起计。');
        render(current);
      }catch(e){if(e.name!=='AbortError')throw e}
    }
    if(['stop','pause','mark','overlay'].includes(act)){
      await rpc(act,{note:val('note'),value:act==='overlay'?(current.overlay+1)%4:!current.paused});
      if(act==='mark')el('note').value='';
      current=await rpc('status');if(tab==='board')render(current);
    }
    if(act==='chord')await detail(key,current.diagnostic?.chord);
    if(act==='detail'||act==='reload')await detail(key||activeKey);
    if(act==='timeline')await timeline();
    if(act==='retro'){
      const result=await rpc('retro',{note:val('retro'),position:+el('point').dataset.ms});
      current=await rpc('status');await detail(result.key);
    }
    if(act==='save'||act==='retest'){
      const id=draftId(sid,activeKey);
      if(el('draft').dataset.conflict==='true')return notice('请先选择冲突字段的内容。');
      const fields={key:activeKey,rev:+el('body').dataset.rev};
      if(openedEvent.attempt)Object.assign(fields,{outcome:val('outcome'),sameConditions:el('same').checked});
      else Object.assign(fields,{trials:+val('trials'),hits:+val('hits')});
      for(const k of ['note','owner','severity','priority','category','steps','expected','state'])fields[k]=val(k);
      if(act==='retest'){
        for(const k of ['steps','expected'])if(!fields[k].trim()){el(k).focus();return notice('复测前请补齐复现步骤和预期结果。')}
        if(fields.state==='已撤销')return notice('请先恢复原事件。');
      }
      const changed=Object.entries(fields).some(([k,v])=>v!==(openedEvent[k]??''));
      const e=changed?await el('draft').commit(fields):openedEvent;
      if(!b.isConnected)return;
      if(changed&&reviewDrafts.has(id))return notice('已保存提交时的内容，之后的编辑仍是草稿。');
      reviewDrafts.delete(id);
      if(act==='retest'){
        setup({sid,project:current.project,build:current.build,conditions:current.conditions,preferences:current.preferences,calibrate:current.calibrate,...e});
      }else if(e.attempt){returnRun='';await board()}
      else{await detail(activeKey);if(tab==='detail'&&id===draftId(sid,activeKey))notice(reviewDrafts.has(id)?'已保存提交时的内容，之后的编辑仍是草稿。':'复核已保存，草稿已更新。')}
    }
    if(act==='merge'){
      if(reviewDrafts.has(draftId(sid,activeKey)))return notice('合并前请先保存复核或放弃草稿。');
      await rpc('merge',{key:activeKey,rev:+el('body').dataset.rev,into:val('into')});
      if(b.isConnected)await board();
    }
    if(act==='preview'){
      const p=await rpc('preview',{key:activeKey,route:current.route});
      if(b.isConnected)el('preview').innerHTML=`<p>发送到 ${esc(current.route)}，只发送下列分类与数值。不含游戏名、原话、文件、日志和画面。将消耗 1 次预算。</p><pre>${esc(JSON.stringify(p.facts,null,2))}</pre><button data-act="analyze" data-hash="${p.digest}">确认发送本次摘要</button>`;
    }
    if(act==='analyze'){
      const r=await rpc('analyze',{key:activeKey,route:current.route,digest:b.dataset.hash,confirm:true});
      if(b.isConnected){notice('分析'+r.status+'。先保存正在编辑的内容，再刷新证据查看结果。')}
    }
    if(act==='export'){
      const job=await rpc('export',{background:true});
      if(b.isConnected)showExport(job,true);
    }
    if(act==='cancel-export'){
      const job=await rpc('cancelExport',{job:el('result').dataset.job});
      if(b.isConnected)showExport(job);
    }
    if(act==='copy'){await navigator.clipboard.writeText(el('result').querySelector('pre').textContent);notice('已复制报告目录')}
    if(act==='compare'){
      const others=home.history.filter(a=>a.sid!==sid&&a.project===current.project);
      if(!others.length)return notice('暂无其他同名项目测试。请在新构建中使用相同项目名再测。');
      if(!el('compare'))el('result').insertAdjacentHTML('afterend','<div id="qa-compare"></div>');
      el('compare').innerHTML='<select id="qa-other">'+others.map(a=>option(a.sid,a.build+'　'+new Date(a.started).toLocaleString(),a.sid===current.plan?.sid)).join('')+'</select><div class="q-run" id="qa-diff"></div>';
      el('other').onchange=guard(async()=>{
        const box=el('diff'),other=val('other'),res=await rpc('compare',{other});
        if(!box.isConnected||other!==val('other'))return;
        if(res.regression){box.dataset.sid=res.regression.sid;box.innerHTML=runPanel(res.regression);return}
        box.innerHTML='<p>这两场没有关联同一用例，只列出各自记录。可在事件中点「保存并复测」。</p><pre>'+esc([res.previous,res.current].map(a=>[a.build+' · '+a.process,...a.events.map(e=>e.key+' '+e.category+' '+(e.steps||'无步骤')+' · '+(e.trials?'手填 '+e.hits+'/'+e.trials:'未提供手填次数'))].join('\n')).join('\n\n'))+'</pre>';
      });await el('other').onchange();el('compare')?.scrollIntoView({block:'nearest'});
    }
  }finally{if(!(['export','cancel-export'].includes(act)&&el('cancel-export')))b.disabled=false}
}

