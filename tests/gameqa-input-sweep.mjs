// Validate the shipped browser's time mapping for every retained calibration
// frame and every key, including events whose rolling clips expired. Runs
// entirely on an isolated copy. No device input or system-wide shortcuts.
import assert from 'node:assert/strict';

export async function inputSweep(ev,clips,controls,seed){
  assert(seed.calibrationOnly&&seed.passed&&controls.every(x=>x.simulated));
  const frames=[];
  const expected=[];
  const down=new Map();
  const byStart=clips.slice().sort((a,b)=>a.start-b.start);
  for(const m of byStart){
    assert(!m.approximate&&m.frames>0&&m.frames===m.playback.length&&m.frames===m.captured.length);
    for(const offset of m.captured)frames.push(m.start+offset);
  }
  assert.equal(frames.length,new Set(frames).size);
  frames.sort((a,b)=>a-b);
  for(const r of controls){
    for(const [key,item] of down)if(!r.held.includes(key)||!r.active){
      item.end=r.ms;down.delete(key);
    }
    for(const key of r.held)if(!down.has(key)){
      const item={key,t:r.ms,end:seed.recordedMs};
      expected.push(item);down.set(key,item);
    }
  }
  assert.equal(down.size,0);
  assert.equal(expected.length,seed.presses);
  function lower(t){
    let lo=0,hi=frames.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(frames[mid]<t)lo=mid+1;else hi=mid}
    return lo;
  }
  // Separate oracle: binary search the union of all frames, then check the
  // complete chord until the next state change, not just the selected key.
  let cur=0,found=0,absent=0,combinations=0;
  for(const item of expected){
    while(controls[cur+1]?.ms<=item.t)cur++;
    const first=frames[lower(item.t)];
    item.has=first<item.end;
    item.change=controls[cur+1]?.ms??item.end;
    item.chord=first<Math.min(item.end,item.change);
    if(item.has)found++;else absent++;
    if(item.chord&&controls[cur].held.length>1)combinations++;
  }
  const batch=async (clips,controls,actions)=>{
    const url=performance.getEntriesByType('resource').find(x=>x.name.includes('/work-gameqa.js')).name;
    const {pictureTime,pictureNear,keyFrame}=await import(url);
    let n=0,between=0;
    for(const m of clips){
      for(let i=0;i<m.captured.length;i++){
        const t=m.start+m.captured[i];
        if(pictureTime(m,m.playback[i]/1000)!==t)return {error:'frame origin',t};
        if(pictureNear([m],t)?.delta!==0)return {error:'frame lookup',t};
        if(i+1<m.playback.length){
          if(pictureTime(m,(m.playback[i+1]-.1)/1000)!==t)return {error:'premature frame',t};
          between++;
        }
        n++;
      }
    }
    for(const item of actions){
      const match=keyFrame(clips,controls,item.t,item.end);
      if(item.has!==!!match)return {error:'coverage',item,match};
      if(!match)continue;
      const {frame,i}=match;
      if(!clips[i].captured.includes(frame-clips[i].start)||frame<item.t||frame>=item.end)return {error:'not held',item,frame};
      if(item.chord&&frame>=item.change)return {error:'chord',item,frame};
      if(!controls.findLast(x=>x.ms<=frame)?.held.includes(item.key))return {error:'key',item,frame};
    }
    const a={type:'segment',captured:[0,33,420,453],playback:[0,33,66,99],start:100,end:600};
    if(pictureNear([a],330)||pictureNear([a],330,false,Infinity).at!==520.25)return {error:'gap'};
    if(keyFrame([a],[],134,520)||keyFrame([{...a,approximate:true}],[],120,200))return {error:'not observable'};
    return {n,between,verified:actions.length};
  };
  const execute=(...args)=>ev('('+batch.toString()+')('+args.map(a=>JSON.stringify(a)).join(',')+')');
  let verified=0,n=0,between=0;
  // Bound message size even with hours of footage. No clip or action is
  // counted twice, and actions spanning a boundary see both clips.
  for(let i=0;i<byStart.length;i+=20){
    const r=await execute(byStart.slice(i,i+20),[],[]);
    assert(!r.error,JSON.stringify(r));
    n+=r.n;between+=r.between;
  }
  for(let i=0;i<expected.length;i+=160){
    const group=expected.slice(i,i+160),start=group[0].t,end=Math.max(...group.map(x=>x.end));
    const files=byStart.filter(m=>m.end>start&&m.start<end);
    const rows=controls.filter(r=>r.ms>=start&&r.ms<=end);
    const r=await execute(files,rows,group);
    assert(!r.error,JSON.stringify(r));verified+=r.verified;
  }
  assert.equal(n,frames.length);
  assert.equal(between,n-byStart.length);
  assert.equal(verified,seed.presses);
  return {frames:n,between,verified,found,absent,combinations};
}
