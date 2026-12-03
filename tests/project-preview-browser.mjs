import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {startNative,until,parseOptions} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';
const options=parseOptions(),project=path.resolve(import.meta.dirname,'..');
const output=path.resolve(options.get('output')||path.join(project,'outputs/project-preview',String(Date.now())));
await mkdir(path.join(output,'temp'),{recursive:true});
const executable=path.resolve(options.get('exe')||path.join(project,'outputs/build/DImensionagent-native.exe'));
const checks=[],processes=[],errors=[],calls=[];let app,browser,sequence=0;
const pass=name=>{checks.push({name,ok:true});console.log('PASS '+name);};
const model=http.createServer(async(req,res)=>{
 try{
  let bytes='';for await(const part of req)bytes+=part;const body=JSON.parse(bytes);
  if(!body.tools?.some(t=>t.function.name==='write_file')) {
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({choices:[{message:{content:'OK'},finish_reason:'stop'}]}));return;
  }
  const receipts=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  let name,args;
   const files={
    'index.html':'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><h1 id="result">Building preview</h1><button id="counter">0</button><script type="module" src="main.js"></script>',
    'style.css':'#counter{position:fixed;top:8px;left:8px;width:80px;height:40px}h1{color:rgb(17,34,51)}body{font-family:sans-serif;background:#faf9f7;padding:32px}',
    'module.js':'export const value = "actual-module";',
    'data.json':JSON.stringify({value:'actual-data'}),
    'main.js':`import {value} from './module.js';
     const data=await fetch('./data.json').then(r=>r.json());
     let parentBlocked=false,apiBlocked=false;
     try{void parent.document.title;}catch{parentBlocked=true;}
     try{await fetch(${JSON.stringify(app.origin+'/api/status')});}catch{apiBlocked=true;}
     document.querySelector('#result').textContent=value+' '+data.value;
     let n=0;document.querySelector('#counter').onclick=()=>{document.querySelector('#counter').textContent=++n;parent.postMessage({fixture:'dimension-preview-counter',n},'*');};
     parent.postMessage({fixture:'dimension-preview',value,data:data.value,parentBlocked,apiBlocked,color:getComputedStyle(document.querySelector('#result')).color},'*');`
   };
  const entries=Object.entries(files);
  for(const receipt of receipts) assert.equal(receipt.error,false,receipt.result);
  if(receipts.length<entries.length){
   const [filename,content]=entries[receipts.length];name='write_file';args={scope:'task',path:'dist/'+filename,content};
  }else if(receipts.length===entries.length){
   name='verify_file';args={scope:'task',path:'dist/index.html',expected:files['index.html']};
  }else{
   const checked=receipts.at(-1);assert.match(checked.verification,/Exact UTF-8 content verified/);
   name='task_finish';args={summary:'可交互预览已生成并通过文件核验。',artifacts:receipts.slice(0,entries.length).flatMap(r=>r.artifacts),verification:checked.verification};
  }
  calls.push(name);res.writeHead(200,{'content-type':'text/event-stream'});
  res.end('data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[{index:0,id:'preview-'+(++sequence),type:'function',function:{name,arguments:JSON.stringify(args)}}]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n');
 }catch(error){errors.push(error.stack);res.writeHead(500);res.end('fixture failed');}
});
await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
try{
 app=await startNative({label:'preview',executable,ui:path.join(project,'ui'),data:path.join(output,'data'),output,processes,
  extraArgs:[]});
 const api=(...args)=>app.api(...args);
 await api('/api/dimension/bots',{id:'preview-builder',name:'项目预览测试助手',mode:'work'});
 await api('/api/dimension/work/settings',{botId:'preview-builder',cliEngine:'builtin',approvalMode:'full',workspaceMode:'windows_native',projectCwd:output},'PATCH');
 await api('/api/providers',{name:'preview-fixture',entry:{kind:'openai-chat-compat',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',spec:{model:'fixture-builder'},secret:{kind:'literal',value:'synthetic-only'}}});
 await api('/api/providers/preview-fixture/activate',{});
 const route={providerId:'preview-fixture',model:'fixture-builder'};
 await api('/api/dimension/work-models',{settings:{enabled:true,routes:{simple:route,standard:route,complex:route}}},'PUT');
 const run=(await api('/api/dimension/work/runs',{botId:'preview-builder',requestId:'preview-build',text:'直接做，不用先出计划：构建一个可交互的HTML项目，验证后返还预览'})).run;
 const completed=await until(async()=>{const r=await api('/api/dimension/work/runs/'+run.id);return r.terminal&&!r.executing?r:null;},'native preview files');
 assert.equal(completed.status,'completed',JSON.stringify({status:completed.status,error:completed.error,errors}));
 assert.deepEqual(calls,[...Array(5).fill('write_file'),'verify_file','task_finish']);
 const files=(await api('/api/dimension/work/tasks/'+run.id+'/artifacts')).files;
 const html=files.find(f=>f.extension==='.html');assert(html?.previewUrl);assert.notEqual(new URL(html.previewUrl).origin,app.origin);
 const artifact=await app.response(html.url);assert.equal(artifact.status,200);assert(artifact.headers['content-security-policy'].includes("script-src 'none'"));
 pass('Native Work writes five preview files and verifies the HTML before finishing');
 const raw=await fetch(html.previewUrl,{headers:{origin:'null','sec-fetch-site':'cross-site'}});assert.equal(raw.status,200);
 assert(raw.headers.get('content-security-policy').includes('sandbox allow-scripts'));assert.equal((await fetch(html.previewUrl,{method:'POST'})).status,403);
 pass('Interactive preview has its own loopback origin; original download stays inert and preview cannot mutate');
 browser=await startBrowser({output,processes},app.origin);
 const {evaluate,click,cdp}=browser;
 await until(()=>evaluate('!!document.querySelector("#modeSwitch")'),'frontend ready');
 if(await evaluate('document.querySelector("#modeSwitch").textContent!=="Work"')) {
  await click('#brandModeBtn');
  await click('[data-brand-target="work"]');
 }
 await evaluate("window.addEventListener('message',e=>{if(e.origin!=='null')return;if(e.data?.fixture==='dimension-preview')window.previewResult=e.data;if(e.data?.fixture==='dimension-preview-counter')window.previewCount=e.data.n;})");
 const thread='.wrt-thread[data-run-id="'+run.id+'"] .wrt-thread-btn';
 await click(thread);
 await until(()=>evaluate('document.querySelector(".work-run")?.dataset.runId==='+JSON.stringify(run.id)+' && !!document.querySelector(".claude-assistant-body")'),'selected task and final answer');
 assert.equal(await evaluate('document.querySelectorAll(".work-run .deliverable-actions").length'),0);
 if(await evaluate('document.getElementById("workDock").hidden')) {
  await click('#workPlusBtn');
  const opener='#workPlusMenu [data-wplus="browser"]';
  await until(()=>evaluate('!document.getElementById("workPlusMenu").hidden'),'composer menu open');
  if(await evaluate('document.getElementById("workDock").hidden')) await click(opener);
 }
 const previewButton='#workDock .work-tri-item:is([aria-label*="index.html"],[title*="index.html"])';
 await click(previewButton);
 const report=await until(()=>evaluate('window.previewResult'),'HTML module, stylesheet and JSON');
 assert.deepEqual(report,{fixture:'dimension-preview',value:'actual-module',data:'actual-data',parentBlocked:true,apiBlocked:true,color:'rgb(17, 34, 51)'});
 const checkpoints=(await api('/api/dimension/work/runs/'+run.id+'/checkpoints')).checkpoints;
 if(checkpoints.length) {
  const checkpoint=await until(()=>evaluate('document.querySelector("#workDock .work-cp-pill:not(.is-live)")?.textContent'),'checkpoint number');
  assert.match(checkpoint,/^v[1-9][0-9]*$/);
 }
 // Wait for the dock slide-in transition before dispatching native mouse input.
 let lastPoint;
 await until(async()=>{
  if(await evaluate('window.previewCount>0')) return true;
  const current=await evaluate('(()=>{const f=document.querySelector("#workDock .work-dock-iframe");if(!f)return null;f.scrollIntoView({block:"nearest",inline:"nearest"});const r=f.getBoundingClientRect(),x=r.x+f.clientLeft+48,y=r.y+f.clientTop+28;return document.elementFromPoint(x,y)===f?{x,y}:null})()');
  const stable=current && lastPoint && current.x===lastPoint.x && current.y===lastPoint.y;
  lastPoint=current;
  if(stable) for(const type of ['mousePressed','mouseReleased']) await cdp.call('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...current});
  return false;
 },'interactive preview counter');
 await browser.screenshot('interactive-work-preview');
 pass('The task overview opens the selected HTML. Its isolated canvas loads relative resources and responds to a real mouse click.');
 assert.deepEqual(errors,[]);assert.deepEqual(browser.exceptions,[]);
 await browser.stop();browser=null;await app.stop();
 await writeFile(path.join(output,'result.json'),JSON.stringify({ok:true,checks,calls,files,nativeSha256:createHash('sha256').update(await readFile(executable)).digest('hex')},null,2));console.log('RESULT '+output);
}catch(error){
 const page=await browser?.evaluate('({ready:document.readyState,mode:document.querySelector("#modeSwitch")?.textContent,active:document.activeElement?.id,dialog:document.querySelector("dialog[open]")?.id,ids:Array.from(document.querySelectorAll(".wrt-thread"),e=>e.dataset.runId),body:document.body.innerText.slice(0,1400)})').catch(()=>null);
 await writeFile(path.join(output,'result.json'),JSON.stringify({ok:false,checks,calls,error:error.stack,errors,page,browserErrors:browser?.exceptions,lastRequests:browser?.requests.slice(-8).map(r=>r.pathname)},null,2));throw error;
}
finally{if(browser)await browser.stop().catch(()=>{});if(app)await app.stop().catch(()=>{});await new Promise(resolve=>model.close(resolve));}
