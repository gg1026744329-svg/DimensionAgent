// Inject a signal and two distinct gaps in the private copy of a completed
// calibration. Never alter the original DB, its media, or a live session.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export function seedReplay(db,s,samples){
  assert(s.calibrate&&!s.active&&s.events.length>=2);
  const [gap,mark]=s.events;
  assert(gap.ms>30000&&mark.ms-gap.ms>10000);
  const peak=samples.find(x=>x.ms>=mark.ms+4200);
  const blank=samples.find(x=>x.ms>=mark.ms-8300);
  const next=samples.find(x=>x.ms>peak.ms);
  assert(next&&peak&&blank);
  const remove=db.prepare('DELETE FROM entries WHERE sid=? AND kind=? AND ms BETWEEN ? AND ?');
  remove.run(s.sid,'sample',blank.ms-2900,blank.ms+2900);
  // Remove index entries only. The other clips are still individually valid.
  remove.run(s.sid,'media',gap.ms-7100,gap.ms+2100);
  const put=db.prepare('INSERT INTO entries VALUES(?,?,?,?)');
  db.prepare("UPDATE entries SET data=? WHERE sid=? AND kind='sample' AND ms=?")
    .run(JSON.stringify({...peak,cpu:88.5}),s.sid,peak.ms);
  const logAt=peak.ms-2450;
  put.run(s.sid,'log',logAt,JSON.stringify({n:42,ms:logAt,error:true,line:'[QA] simulated <img src=x> 画面状态变化'}));
  const legacy={...gap,key:'QA-900',at:15000,ms:0,original:'两分钟前打开背包有点卡'};
  s.events.push(legacy);
  s.project='同步回查 · 模拟读数及断档';
  db.prepare('UPDATE sessions SET data=? WHERE sid=?').run(JSON.stringify(s),s.sid);
  return {peak:peak.ms,next:next.ms,blank:blank.ms,logAt,mark:mark.ms,markKey:mark.key,gap:gap.ms,gapKey:gap.key,legacy:legacy.key};
}

export async function checkReplay({app,b,ev,wait,action,result,sid,clips,controls}){
  const f=result.fixture;
  const call=(op,fields={})=>app.api('/api/dimension/gameqa',{op,sid,...fields},'POST');
  const open=async key=>{
    await b.click('#qa-list button[data-key="'+key+'"]');
    await wait('!!document.querySelector("#qa-steps")');
  };
  const back=async()=>{await action('back');await wait('!!document.querySelector("#qa-list button")')};
  const check=async(t,tag)=>{
    await wait('(()=>{const v=document.querySelector("#qa-player video");return v?.readyState>=2&&!v.seeking&&Math.abs(+document.querySelector("#qa-stamp").dataset.ms-'+t+')<100})()');
    const point=await ev('('+(()=>{
      const get=id=>document.querySelector('#qa-'+id);
      const c=document.createElement('canvas'),v=get('player').querySelector('video');
      c.width=500;c.height=240;
      const ctx=c.getContext('2d');ctx.drawImage(v,0,0);
      let paint=0;
      for(let i=0;i<28;i++)if(ctx.getImageData(30+16*i,202,1,1).data[1]>140)paint+=1<<i;
      return {t:+get('stamp').dataset.ms,heldAt:+get('held').dataset.ms,paint,sample:get('value').dataset.sample,
        value:get('value').textContent,held:[...get('held').querySelectorAll('kbd')].map(x=>x.textContent)};
    }).toString()+')()');
    assert.equal(point.heldAt,point.t);
    assert(Math.abs(point.paint-point.t)<=100);
    assert(clips.some(c=>c.captured.includes(point.t-c.start)));
    assert.deepEqual(point.held,controls.findLast(c=>c.ms<=point.t).held);
    result.checks.push({tag,...point});
    return point;
  };
  await open(f.markKey);
  await check(f.mark,'mark');
  await b.replace('#qa-steps','切换画面后检查读数');
  await b.click('#qa-max');
  const high=await check(f.peak,'peak');
  assert.equal(high.value,'88.5');assert.equal(+high.sample,f.peak);
  await ev('document.querySelector("#qa-player").scrollIntoView({block:"center"})');
  await b.screenshot('peak');
  await ev('document.querySelector("#qa-cursor").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",cancelable:true}))');
  assert.equal(+(await check(f.next,'next sample')).sample,f.next);
  await b.click('#qa-return-mark');await check(f.mark,'return');
  const response=await call('detail',{key:f.markKey});
  const from=Math.min(f.mark,response.samples[0].ms),to=Math.max(f.mark,response.samples.at(-1).ms);
  const clickGraph=async t=>{
    const p=await ev('(()=>{const x=document.querySelector("#qa-chart svg");x.scrollIntoView({block:"center"});const r=x.getBoundingClientRect();return [r.left+r.width*'+((t-from)/(to-from))+',r.top+r.height/2]})()');
    for(const type of ['mousePressed','mouseReleased'])await b.cdp.call('Input.dispatchMouseEvent',{type,x:p[0],y:p[1],button:'left',clickCount:1});
  };
  await clickGraph(f.peak);assert.equal((await check(f.peak,'click sample')).value,'88.5');
  await clickGraph(f.blank);const gap=await check(f.blank,'no telemetry');
  assert.equal(gap.sample,'');assert.equal(gap.value,'—');
  await ev('document.querySelector("#qa-loglist").parentElement.open=true');
  await b.click('#qa-loglist button');await check(f.logAt,'log');
  assert(await ev('document.querySelector("#qa-near-log").textContent.includes("<img src=x>")'));
  assert(await ev('document.querySelector("#qa-loglist button").classList.contains("q-near")'));
  assert(await ev('document.querySelector("#qa-near-log").textContent.includes("相差 "+Math.abs(document.querySelector("#qa-stamp").dataset.ms-'+f.logAt+')+" ms")'));
  assert.equal(await ev('document.querySelectorAll("#qa-loglist img").length'),0);
  assert.equal(await ev('document.querySelector("#qa-steps").value'),'切换画面后检查读数');
  await b.cdp.call('Emulation.setDeviceMetricsOverride',{width:360,height:760,deviceScaleFactor:1,mobile:false});
  await ev('document.querySelector("#qa-strip").scrollIntoView({block:"center"})');
  assert(await ev('["#gameQA","#qa-body","#qa-strip"].every(s=>{const n=document.querySelector(s);return n.scrollWidth<=n.clientWidth})'));
  await b.screenshot('narrow');
  await b.cdp.call('Emulation.clearDeviceMetricsOverride');
  // Navigation must not submit a draft. A concurrent edit to the same
  // field requires an explicit choice while unrelated edits are retained.
  await back();await open(f.markKey);
  assert.equal(await ev('document.querySelector("#qa-steps").value'),'切换画面后检查读数');
  assert(!(await call('detail',{key:f.markKey})).e.steps);
  await b.replace('#qa-expected','本地草稿，仅用于冲突检测');
  await action('reload');
  await wait('document.querySelector("#qa-expected")?.value==="本地草稿，仅用于冲突检测"');
  const saved=await call('update',{key:f.markKey,rev:response.e.rev,steps:'另一份复核',expected:'',category:response.e.category});
  assert.equal(saved.e.steps,'另一份复核');
  await action('reload');
  await wait('document.querySelector("#qa-draft")?.dataset.conflict==="true"');
  assert(await ev('document.querySelector("[data-act=save]").disabled&&document.querySelector("[data-act=merge]").disabled'));
  assert.equal(await ev('document.querySelector("#qa-steps").value'),'另一份复核');
  await b.screenshot('conflict');
  await b.click('#qa-mine');
  assert.equal(await ev('document.querySelector("#qa-steps").value'),'切换画面后检查读数');
  assert.equal(await ev('document.querySelector("#qa-expected").value'),'本地草稿，仅用于冲突检测');
  await b.click('#qa-discard');
  assert.equal(await ev('document.querySelector("#qa-steps").value'),'另一份复核');
  assert.equal(await ev('document.querySelector("#qa-expected").value'),'');
  assert(await ev('document.querySelector("#qa-draft").hidden'));
  await b.replace('#qa-note','仅属于这条事件的草稿');
  await action('reload');await wait('document.querySelector("#qa-note")?.value==="仅属于这条事件的草稿"');
  await back();await open(f.gapKey);
  assert.equal(await ev('document.querySelector("#qa-note").value'),'');
  await wait('!!document.querySelector("#qa-player button")');
  assert.equal(await ev('document.querySelector("#qa-files").selectedIndex'),-1);
  assert(!await ev('!!document.querySelector("#qa-player video,#qa-player img")'));
  assert.equal(await ev('+document.querySelector("#qa-stamp").dataset.ms'),f.gap);
  await b.screenshot('missing');
  await b.click('#qa-player button');
  await wait('!!document.querySelector("#qa-player video,#qa-player img")');
  await b.click('#qa-return-mark');await wait('!!document.querySelector("#qa-player button")');
  await back();await open(f.legacy);
  assert(await ev('document.querySelector("#qa-body").innerText.includes("早于开测 105.000 秒")'));
  const early=await call('detail',{key:f.legacy});
  for(const key of ['samples','controls','actions','media','logs'])assert.deepEqual(early[key],[]);
  assert(!early.picture&&early.d.check.length&&early.d.facts.videoMs===0);
  assert.equal(early.e.beforeStartMs,105000);
  await b.screenshot('before-start');
  await back();
  const report=await call('export');
  assert(report.dir);
  const md=await readFile(join(report.dir,'Ratkin.md'),'utf8');
  assert(md.includes('开测前 105000 ms'));
  assert(!md.includes('仅属于这条事件的草稿')&&!md.includes('本地草稿，仅用于冲突检测'));
  await open(f.markKey);
  assert.equal(await ev('document.querySelector("#qa-note").value'),'仅属于这条事件的草稿');
  await action('save');await wait('document.querySelector("#qa-msg")?.textContent.includes("复核已保存")');
  assert(await ev('document.querySelector("#qa-draft").hidden'));
  assert.equal((await call('detail',{key:f.markKey})).e.note,'仅属于这条事件的草稿');
  // Delay only this isolated page's acknowledgement, after the server writes.
  // Restoring the former value is also a user edit.
  await ev(`(()=>{
    const send=window.fetch;
    window.fetch=async(...args)=>{
      if(!String(args[0]).includes('/api/dimension/gameqa')||!args[1]?.body?.includes('"op":"update"'))return send(...args);
      window.fetch=send;
      const res=await send(...args);
      await new Promise(release=>window.finishReview=release);
      return res;
    };
  })()`);
  await b.replace('#qa-note','已经提交');
  await action('save');await wait('typeof window.finishReview==="function"');
  await b.replace('#qa-note','仅属于这条事件的草稿');
  assert(await ev('[...document.querySelectorAll("[data-act=save],[data-act=merge],[data-act=retest]")].every(b=>b.disabled)'));
  await ev('window.finishReview()');
  await wait('document.querySelector("#qa-msg")?.textContent.includes("之后的编辑仍是草稿")');
  assert.equal((await call('detail',{key:f.markKey})).e.note,'已经提交');
  await back();await open(f.markKey);
  assert.equal(await ev('document.querySelector("#qa-note").value'),'仅属于这条事件的草稿');
  assert(await ev('!document.querySelector("#qa-draft").hidden&&!document.querySelector("[data-act=save]").disabled'));
  await action('save');await wait('document.querySelector("#qa-msg")?.textContent.includes("复核已保存")');
  assert.equal((await call('detail',{key:f.markKey})).e.note,'仅属于这条事件的草稿');
  result.revertedDuringSave=true;
  await back();
  result.drafts=true;
  result.gaps=true;
}

