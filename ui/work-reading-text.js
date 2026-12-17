// A display request names a public event. It never sends its text, prompt,
// previous edits, conversation, tool output or model state from this view.
const literalRequest = /原文|原话|原样|一字不|逐字|照抄|(?:不(?:要|做|用|许|需要|允许)?|别|禁止)(?:再|做)?润色|不要改|保留格式|保持格式|只(?:回复|输出|返回|给出|说|写|答)|翻译|译文|改写|抄录|引文|台词|口吻|文案|正文|转述|直接发给|直接发送|原封不动|邮件|提示词|写一(?:首|封|段)|verbatim|literally|exactly|unchanged|return only|raw (?:text|output)|translate|ready to send|do not (?:edit|change|rewrite|rephrase)|no (?:edits|rewriting)|exact (?:text|output)|output only|reply only|copy as is|markdown 原码/i;
const dataRequest = /^\s*(?:json|csv|yaml|xml)\s*$|(?:输出|回复|返回|给我|按照|生成|(?:respond|output|reply|answer|return)\b).{0,14}\b(?:json|csv|yaml|xml)\b|\b(?:json|csv|yaml|xml)\b.{0,10}(?:格式|输出|答复|回答|回复|返回|only|format)/iu;
const quotedReply = /复述|照搬|摘录|引用|一(?:个)?字(?:也|都)?不(?:要)?(?:改|变|差|动)|(?:重复|再说一遍|再发一遍).*(?:回复|上一|那句)|(?:上一|刚才|刚刚).*(?:重复|再说一遍|再发一遍)|\b(?:repeat|quote|recite|reproduce)\b|word[- ]for[- ]word|without (?:any )?(?:changes|edits)/iu;

export function wantsOriginal(request) {
  return !request || literalRequest.test(request) || quotedReply.test(request) || dataRequest.test(request);
}

export function publicReadingKey(id,event,kind) {
  const n=event?.seq, attempt=kind==='progress' ? event.presentationAttempt : event.attempt;
  if (!id || event?.runId!==id || !Number.isSafeInteger(attempt) || attempt<1 ||
      !Number.isSafeInteger(n) || n<1 || n%2!==1) return null;
  if (kind==='report') {
    if (event.kind!=='result' || !['completed','partial'].includes(event.status) || !event.text?.trim()) return null;
  } else if (kind!=='progress' || !(event.kind==='plan' && !event.dispatchPlan && event.text?.trim() ||
      event.kind==='tool' && event.tool?.status==='completed' && !event.tool?.reused)) return null;
  const eventSeq=String((n+1)/2);
  if (event.sourceRef && (event.sourceRef.runId!==id || String(event.sourceRef.eventSeq)!==eventSeq)) return null;
  return {eventSeq,attempt,kind};
}

const prefs='/api/dimension/work/session-prefs';
export function createWorkPresenter(api, advisorReady) {
  const updates=new EventTarget();
  // This cache belongs to the open window. It never becomes part of records,
  // localStorage, a message action or a reload. Only new live events start work.
  const views=new Map(), active=new Map();
  let enabled=true, loaded=false, pending=null, updating=null, epoch=0;
  const load=()=>{
    if (loaded) return Promise.resolve(enabled);
    if (!pending) pending=api(prefs).then(r=>{
      enabled=r?.sideChatPolish===true;
      loaded=true;
      return enabled;
    }).catch(()=>false).finally(()=>{pending=null;});
    return pending;
  };
  function stop(id,attempt) {
    const state=active.get(id);
    if (attempt && state?.attempt!==attempt)return;
    if (state)clearTimeout(state.timer);
    active.delete(id);
  }
  function forget(id){
    stop(id);
    for(const [key,entry] of views)if(entry.id===id) views.delete(key);
  }
  async function changePreference() {
    await load();
    if(!loaded)throw Error('读取旁聊润色设置失败');
    const desired=!enabled;
    const r=await api(prefs,{method:'PUT',body:JSON.stringify({sideChatPolish:desired})});
    if(r?.sideChatPolish!==desired)throw Error('保存旁聊润色设置失败');
    enabled=desired;
    ++epoch;
    if(!enabled) {
      for (const id of active.keys()) stop(id);
      views.clear();
      updates.dispatchEvent(new Event('disabled'));
    }
    return enabled;
  }
  function toggle() {
    return updating??=changePreference().finally(()=>{updating=null;});
  }
  function start(id,attempt,at=Date.now()) {
    if(!id || !Number.isSafeInteger(attempt) || attempt<1 || active.get(id)?.attempt>=attempt)return;
    stop(id);
    // Keep already shown results but drop pending edits of superseded turns.
    for (const [key,entry] of views) {
      if(entry.id===id && entry.attempt<attempt && !entry.settled)views.delete(key);
    }
    active.set(id,{attempt,after:at+10000,count:0,last:'',timer:0});
    while(active.size>96)stop(active.keys().next().value);
    void load();
  }
  async function call(id,ref,valid) {
    const current=epoch;
    let timeout;
    try {
      if(!await load() || !valid())return null;
      await advisorReady?.(id);
      if(current!==epoch || !enabled || !valid())return null;
      const controller=new AbortController();
      timeout=setTimeout(()=>controller.abort(),ref.kind==='progress'?9500:19000);
      const res=await api('/api/dimension/work/runs/'+encodeURIComponent(id)+'/side-chat/polish',{
        method:'POST',body:JSON.stringify(ref),signal:controller.signal,cache:'no-store',
      });
      if (current!==epoch || !enabled || !valid() || res?.runId!==id || res.eventSeq!==ref.eventSeq ||
          res.attempt!==ref.attempt || res.kind!==ref.kind || typeof res.text!=='string' ||
          !res.text.trim() || res.text.length>160000 || !res.botId || !res.botName) return null;
      return {text:res.text,botName:res.botName,changed:res.changed===true};
    } catch {return null;}
    finally {clearTimeout(timeout);}
  }
  function report(id,event,live) {
    const ref=publicReadingKey(id,event,'report');
    if (!ref || !enabled) return null;
    const key=JSON.stringify([id,ref.attempt,ref.eventSeq]);
    const prev=views.get(key);
    if (prev) return prev.source===event.text ? prev.promise : null;
    if (!live || active.get(id)?.attempt!==ref.attempt) return null;
    const entry={id,attempt:ref.attempt,source:event.text,settled:false};
    views.set(key,entry);
    while(views.size>48)views.delete(views.keys().next().value);
    entry.promise=call(id,ref,()=>views.get(key)===entry).finally(()=>{entry.settled=true;});
    return entry.promise;
  }
  function progress(id,event,visible,show) {
    const state=active.get(id), ref=publicReadingKey(id,event,'progress');
    if(!enabled || !ref || state?.attempt!==ref.attempt || state.count>=12)return;
    const phase=event.kind==='tool'?event.tool.name:'note';
    const quiet=phase==='read_file'||phase==='list_files';
    if (quiet && state.count) return;
    // Prefer the lead's own public note. Otherwise coalesce bursts of receipts
    // and report the most useful milestone once. Short tasks need only a result.
    if (state.next?.phase==='note' && phase!=='note')return;
    if (quiet && state.next && !state.next.quiet)return;
    const seq=ref.eventSeq;
    state.next={phase,quiet,seq};
    clearTimeout(state.timer);
    state.timer=setTimeout(async()=>{
      const valid=()=>active.get(id)===state && visible();
      if (!valid() || state.next?.seq!==seq)return;
      state.next=null;
      state.after=Date.now()+26500;
      state.count++;
      const display=await call(id,ref,valid);
      if (!display || !valid() || display.text===state.last || state.next?.phase==='note')return;
      state.last=display.text;
      show(display);
    },Math.max(0,state.after-Date.now()));
  }
  return {start,stop,forget,load,progress,report,toggle,addEventListener:updates.addEventListener.bind(updates),
    get enabled(){return enabled;}};
}
