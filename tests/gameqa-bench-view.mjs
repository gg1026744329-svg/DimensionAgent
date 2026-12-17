// Load the completed nine rounds into isolated QA storage to exercise real
// history, media revalidation, narrow layout and report export from the UI.
import assert from 'node:assert/strict';
import path from 'node:path';
import {cp,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';
const [manifest,parent,fixture]=process.argv.slice(2);
const seed=JSON.parse(await readFile(path.join(fixture,'result.json')));
const markers=!!seed.diagnostic?.items;
assert(seed.passed&&(markers?seed.diagnostic.passed&&seed.diagnostic.aligned===60:
  seed.state.bench.result&&seed.state.calibrate&&!seed.state.controls));
const config=JSON.parse(await readFile(manifest));
const asset=k=>path.resolve(path.dirname(manifest),config[k]);
const out=await mkdtemp(path.join(parent,markers?'markerview-':'costview-'));
const data=path.join(out,'data');
await cp(fixture,path.join(data,'gameqa'),{recursive:true,errorOnExist:true});
Object.assign(process.env,{TEMP:out,TMP:out,TMPDIR:out});
let app,browser;
const report={release:path.basename(path.dirname(asset('ui'))),passed:false};
try{
  app=await startNative({label:'cost review',executable:asset('backend'),ui:asset('ui'),data,output:out,
    extraArgs:['--node',asset('node'),'--plugin-host',asset('pluginHost')]});
  await app.api('/api/dimension/bots/ai-gpt/roster',{mode:'work',present:true},'PATCH');
  browser=await startBrowser({output:out,processes:[]},app.origin);
  const ev=browser.evaluate,wait=expr=>until(()=>ev(expr),expr,12000),action=a=>browser.click('#gameQA [data-act="'+a+'"]');
  await wait("typeof window.__dimensionOpenSideChat==='function'");
  if(!await ev("document.querySelector('#app').classList.contains('is-work-shell')"))
    await ev("document.querySelector('[data-brand-target=work]').click()");
  await browser.click('#sidebarNewChatBtn');await browser.click('#chatHeaderSwitchBtn');await browser.click('[data-persona-bot="ai-gpt"]');
  await browser.click('#workPlusBtn');await browser.click('[data-wplus="gameqa"]');
  await wait('!!document.querySelector("#gameQA[open] #qa-project")');
  if(markers){
    await action('markcheck');
    await wait('document.querySelector("#qa-marks")?.dataset.result==="running"');
    await action('stop');await wait('document.querySelector("#qa-marks")?.dataset.result==="incomplete"');
  }
  await action('history');await wait('!!document.querySelector(".q-history button")');
  if(markers)await browser.click('.q-history button[data-key="'+seed.sid+'"]');
  else await action('open');
  await wait('document.querySelectorAll(".q-bench-grid section").length===3');
  if(markers){
    assert.equal(await ev('document.querySelectorAll(".q-proof-grid button").length'),60);
    assert.equal(await ev('document.querySelector("#qa-marks").dataset.result'),'pass');
    await browser.screenshot('markers');
    const loaded=async text=>{
      await wait('document.querySelector("#qa-body").innerText.includes('+JSON.stringify(text)+') && document.querySelector("#qa-player video")?.readyState>=2 && !document.querySelector("#qa-player video").seeking');
    };
    await browser.click('.q-proof-grid [data-key="QA-002"]');await loaded('提升优先级');
    await browser.click('#qa-body [data-key="QA-003"]');await loaded('模拟口述 3');
    await new Promise(r=>setTimeout(r,1600));await browser.screenshot('receipt');
    await action('back');await wait('document.querySelectorAll(".q-proof-grid button").length===60');
    await browser.click('.q-proof-grid [data-key="QA-006"]');await loaded('未识别到语音');
    await action('back');await wait('document.querySelectorAll(".q-proof-grid button").length===60');
    await ev('document.documentElement.dataset.theme="nightink"');
  }else{
    assert.equal(await ev('document.querySelectorAll(".q-bench-line").length'),9);
    assert(await ev('document.querySelector("#qa-bench").innerText.includes("'+seed.state.bench.result.groups[2].frames+' 帧")'));
    await browser.screenshot('cost');
    if(seed.state.bench.rounds[0].timing){
      await ev('document.querySelector("#qa-bench details").open=true');
      assert.equal(await ev('document.querySelectorAll(".q-cost .q-parts i").length'),45);
      await ev('document.querySelectorAll(".q-cost")[2].scrollIntoView({block:"center"})');
      await browser.screenshot('timing');
      report.timing=await ev('Array.from(document.querySelectorAll(".q-cost strong"),n=>n.textContent)');
      assert(report.timing.every((v,i)=>v.includes((seed.state.bench.rounds[i].timing.peak.intervalUs/1000).toFixed(3))));
    }
  }
  await browser.cdp.call('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
  await browser.cdp.call('Emulation.setDeviceMetricsOverride',{width:360,height:760,deviceScaleFactor:1,mobile:false});
  await new Promise(r=>setTimeout(r,400));await browser.screenshot('small');
  assert.deepEqual(await ev('["#gameQA","#qa-body"].map(s=>{const n=document.querySelector(s);return n.scrollWidth-n.clientWidth})'),[0,0]);
  await browser.cdp.call('Emulation.clearDeviceMetricsOverride');
  await action('export');await wait('!!document.querySelector("#qa-result pre")');
  const dir=await ev('document.querySelector("#qa-result pre").textContent');
  if(markers){
    const record=JSON.parse(await readFile(path.join(dir,'标记自检.json'),'utf8'));
    assert.deepEqual(record,seed.diagnostic);report.markers=record.totals;
  }else{
    assert((await readFile(path.join(dir,'Ratkin.txt'),'utf8')).includes('录屏相对基准'));
    report.bench=seed.state.bench;
  }
  assert.deepEqual(browser.exceptions,[]);
  report.passed=true;
}finally{
  if(browser&&!report.passed)await browser.screenshot('failure').catch(()=>{});
  await writeFile(path.join(out,'result.json'),JSON.stringify(report,null,2));console.log(out);
  await browser?.stop();await app?.stop();
}
