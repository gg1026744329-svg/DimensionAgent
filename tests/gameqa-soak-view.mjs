// Reopen a completed calibration on the supplied client, including across an
// upgrade. The source database is read-only. Snapshot its WAL too, or a clean
// stop can incorrectly look like an interruption in a copied fixture.
import {DatabaseSync,backup} from 'node:sqlite';
import {join,resolve,basename,dirname} from 'node:path';
import {readFile,writeFile,mkdir,mkdtemp,copyFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {startNative,until} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';
import {seedReplay,checkReplay} from './gameqa-replay-fixture.mjs';

const [manifest,parent,fixture,mode]=process.argv.slice(2);
const gaps=mode==='--gaps',sweep=mode==='--sweep';
const json=async path=>JSON.parse(await readFile(path));
const seed=await json(join(fixture,'result.json')),sid=seed.sid;
assert(seed.passed&&seed.calibrationOnly&&seed.marks.length&&/^[a-f0-9-]{36}$/.test(sid));
const cfg=await json(manifest);
const asset=k=>resolve(dirname(manifest),cfg[k]);
const out=await mkdtemp(join(parent,gaps?'replay-':sweep?'sweep-':'soakview-')),data=join(out,'data'),qa=join(data,'gameqa');
const result={passed:false,source:seed.release,release:basename(dirname(asset('ui'))),minutes:seed.minutes,checks:[]};
await mkdir(join(qa,sid),{recursive:true});
const source=new DatabaseSync(join(fixture,'data/index.sqlite'),{readOnly:true});
try{await backup(source,join(qa,'index.sqlite'))}finally{source.close()}
const db=new DatabaseSync(join(qa,'index.sqlite'));
const parseRows=kind=>db.prepare('SELECT data FROM entries WHERE sid=? AND kind=? ORDER BY ms,rowid')
  .all(sid,kind).map(x=>JSON.parse(x.data));
let controls,clips;
try{
  const saved=JSON.parse(db.prepare('SELECT data FROM sessions WHERE sid=?').get(sid).data);
  assert(!saved.active&&saved.ms===seed.recordedMs&&saved.presses===seed.presses&&saved.calibrate);
  controls=parseRows('controls');
  assert(controls.length===seed.raw.controls&&controls.every(r=>r.simulated));
  const media=parseRows('media');
  clips=media.filter(m=>m.type==='segment');
  for(const m of media){
    assert(/^frame-\d+\.(mp4|png)$/.test(m.file));
    await copyFile(join(fixture,'data',sid,m.file),join(qa,sid,m.file));
  }
  db.exec('DELETE FROM report_jobs');
  if(gaps)result.fixture=seedReplay(db,saved,parseRows('sample'));
}finally{db.close()}
Object.assign(process.env,{TEMP:out,TMP:out,TMPDIR:out});
let app,b;
try{
  app=await startNative({label:'reopen calibration',executable:asset('backend'),ui:asset('ui'),data,output:out,
    extraArgs:['--node',asset('node'),'--plugin-host',asset('pluginHost')]});
  await app.api('/api/dimension/bots/ai-gpt/roster',{mode:'work',present:true},'PATCH');
  b=await startBrowser({output:out,processes:[]},app.origin);
  const ev=b.evaluate,wait=expr=>until(()=>ev(expr),expr,12000),action=a=>b.click('#gameQA [data-act="'+a+'"]');
  await wait("typeof window.__dimensionOpenSideChat==='function'");
  if(!await ev("document.querySelector('#app').classList.contains('is-work-shell')"))
    await ev("document.querySelector('[data-brand-target=work]').click()");
  await b.click('#sidebarNewChatBtn');await b.click('#chatHeaderSwitchBtn');await b.click('[data-persona-bot="ai-gpt"]');
  await b.click('#workPlusBtn');await b.click('[data-wplus="gameqa"]');
  await wait('!!document.querySelector("#gameQA[open] #qa-project")');
  await action('history');await wait('!!document.querySelector(".q-history button")');await action('open');
  await wait('!!document.querySelector("#qa-source")');
  if(seed.encoderPolicy==='software-pressure')assert(await ev('document.querySelector("#qa-source").innerText.includes("软件编码")'));
  assert(await ev('!!document.querySelector("#qa-metric option[value=toolHandles]")'));
  if(gaps)await checkReplay({app,b,ev,wait,action,result,sid,clips,controls});
  if(sweep)result.sweep=await (await import('./gameqa-input-sweep.mjs')).inputSweep(ev,clips,controls,seed);
  for(const mark of gaps||sweep?[]:seed.marks){
    assert(/^QA-\d+$/.test(mark.key));
    await b.click('#qa-list button[data-key="'+mark.key+'"]');
    await wait('!!document.querySelector("#qa-actions button")');
    assert.equal(await ev('document.querySelectorAll("#qa-actions button").length'),mark.reopened.actions);
    assert.equal(await ev('document.querySelectorAll("#gameQA .q-alert").length'),0);
    for(const key of ['W','Space','手柄 A']){
      const t=await ev('Number([...document.querySelectorAll("#qa-actions button")].find(n=>n.querySelector("kbd").textContent==="'+key+'"&&Number(n.dataset.at)>'+mark.at+')?.dataset.at)');
      assert(t>mark.at&&t<mark.at+5000);
      await b.click('#qa-actions button[data-at="'+t+'"]');
      await wait('(()=>{const v=document.querySelector("#qa-player video"),t=Number(document.querySelector("#qa-held").dataset.ms);return v?.readyState>=2&&!v.seeking&&t>='+t+'&&t<'+(t+200)+'})()');
      const frame=await ev('('+(()=>{
        const v=document.querySelector('#qa-player video'),c=document.createElement('canvas');
        c.width=v.videoWidth;c.height=v.videoHeight;
        const g=c.getContext('2d');g.drawImage(v,0,0);
        let paint=0;
        for(let i=0;i<28;i++)if(g.getImageData(30+16*i,202,1,1).data[1]>140)paint+=1<<i;
        return {ms:Number(document.querySelector('#qa-held').dataset.ms),paint,held:[...document.querySelectorAll('#qa-held kbd')].map(k=>k.textContent)};
      }).toString()+')()');
      assert(clips.some(c=>c.captured?.includes(frame.ms-c.start)));
      assert(Math.abs(frame.paint-frame.ms)<150);
      assert.deepEqual(frame.held,controls.findLast(r=>r.ms<=frame.ms).held);
      assert(frame.held.includes(key));
      if(key==='Space')assert.deepEqual(frame.held,['W','Space']);
      result.checks.push({key,mark:mark.key,t,...frame});
    }
    await action('back');await wait('!!document.querySelector("#qa-list button")');
  }
  await action('timeline');await wait('!!document.querySelector("#qa-seek")');
  assert.equal(await ev('Number(document.querySelector("#qa-seek").max)'),seed.recordedMs);
  assert.deepEqual(b.exceptions,[]);
  result.passed=true;
}finally{
  if(!result.passed)await b?.screenshot('failed').catch(()=>{});
  await writeFile(join(out,'result.json'),JSON.stringify(result,null,2));
  console.log(out,result.passed,result.sweep??result.checks.length);
  await b?.stop();await app?.stop();
}
