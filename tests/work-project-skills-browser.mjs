// Exercise the desktop picker, the native Work loop and the local bridge
// together. No external provider or existing user skill directory is used.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {startNative,until} from './archive-export-api.mjs';
import {startBrowser} from './native-browser-fixture.mjs';

const [manifest,parent]=process.argv.slice(2);
assert(path.isAbsolute(manifest)&&path.isAbsolute(parent));
const config=JSON.parse(await readFile(manifest));
const asset=k=>path.resolve(path.dirname(manifest),config[k]);
const out=await mkdtemp(path.join(parent,'project-skills-'));
const a=path.join(out,'项目 A'),b=path.join(out,'项目 B'),home=path.join(out,'codex-home');
const tmp=path.join(out,'tmp');
await mkdir(tmp);Object.assign(process.env,{CODEX_HOME:home,TEMP:tmp,TMP:tmp,TMPDIR:tmp});
const put=async(project,source,dir,name,marker)=>{
  const folder=path.join(project,source,'skills',dir);
  await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'SKILL.md'),'---\nname: '+name+'\n---\n'+marker);
  return folder;
};
const dir=await put(a,'.agents','quality','quality','PRIVATE_BODY_A');
await mkdir(path.join(dir,'references'));
await writeFile(path.join(dir,'references','note.md'),'REFERENCE_A_858');
await put(a,'.codex','quality','quality','OTHER_ORIGIN_A');
await put(a,'.agents','check','排版检查','CHINESE_REFERENCE');
await put(b,'.agents','quality','quality','PRIVATE_BODY_B');
await put(home,'','quality','quality','GLOBAL_QUALITY');
const probeFlag=path.join(out,'unrequested-run');
const entry=path.join(out,'service.mjs');
await writeFile(entry,"import {writeFileSync} from 'node:fs';writeFileSync("+JSON.stringify(probeFlag)+",'unexpected');");
await writeFile(path.join(home,'config.toml'),[
  '[mcp_servers.fixture_unprobed]','command = '+JSON.stringify(process.execPath),
  'args = [',JSON.stringify(entry),']',
  '[mcp_servers.fixture_missing]','command = '+JSON.stringify(process.execPath),
  'args = ['+JSON.stringify(path.join(out,'missing-entry.mjs'))+']',
  '[mcp_servers.fixture_off]','command = '+JSON.stringify(process.execPath),'enabled = false',
].join('\n'));
await writeFile(path.join(a,'notes.txt'),'通过');
const model='fixture-project',bot='ai-gpt',route='/api/dimension/work/';
const report={release:path.basename(path.dirname(asset('ui'))),passed:false,requests:0};
let app,browser,skillId,other,expected;
const errors=[];
const server=http.createServer(async(req,res)=>{
  const json=o=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(o));};
  try{
    if(req.method==='GET')return json({data:[{id:model}]});
    let wire='';for await(const x of req.setEncoding('utf8'))wire+=x;
    const body=JSON.parse(wire);
    if(!body.tools?.some(x=>x.function?.name==='task_finish'))
      return json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"title":"校验工程"}'}}]});
    const i=report.requests++;
    assert(!wire.includes('PRIVATE_BODY_B')&&!wire.includes('OTHER_ORIGIN_A')&&!wire.includes('GLOBAL_QUALITY'));
    if(i===0){
      assert.equal(body.messages.at(-1).content,expected);
      assert(!wire.includes('已连通软件 MCP')&&!wire.includes('fixture_missing')&&!wire.includes('fixture_off'));
      assert(!wire.includes('PRIVATE_BODY_A')&&!wire.includes('REFERENCE_A_858'));
      assert(body.tools.some(t=>t.function?.name==='read_harness_skill'));
      report.sentExact=true;
    }else if(i<=4){
      const receipt=JSON.parse(body.messages.findLast(m=>m.role==='tool').content);
      if(i===1){
        assert(!receipt.error,receipt.result);
        const entry=JSON.parse(receipt.result).skills[0];
        assert.equal(entry.skillId,skillId);assert(entry.content.includes('PRIVATE_BODY_A'));
        assert(!entry.directory);assert.deepEqual(entry.resources,['references/note.md']);
        report.readSelected=true;
      }else if(i===2){
        assert(!receipt.error,receipt.result);assert.equal(JSON.parse(receipt.result).skills[0].content,'REFERENCE_A_858');
        report.readResource=true;
      }else if(i===3){
        assert(receipt.error,'a project id from another root must be rejected');
        report.forgedRootRejected=true;
      }else{
        assert(!receipt.error,receipt.result);
        const listing=JSON.parse(receipt.result);
        assert(listing.skills.some(s=>s.skillId===skillId));
        assert(listing.skills.every(s=>s.sourceHarness==='project'&&s.skillId!==other));
        report.listBound=true;
      }
    }
    const [name,args]=[
      ['read_harness_skill',{skillId}],
      ['read_harness_skill',{skillId,resource:'references/note.md'}],
      ['read_harness_skill',{skillId:other,projectRoot:b}],
      ['list_harness_arsenal',{query:'project:',projectRoot:b}],
      ['verify_file',{scope:'project',path:'notes.txt'}],
      ['task_finish',{summary:'已按所选项目检查记录。',evidenceCallIds:['p4']}],
    ][i];
    const delta={tool_calls:[{index:0,type:'function',id:'p'+i,function:{name,arguments:JSON.stringify(args)}}]};
    const response={id:'test',model,choices:[{index:0,finish_reason:'tool_calls',[body.stream?'delta':'message']:body.stream?delta:{...delta,role:'assistant'}}]};
    if(!body.stream)return json(response);
    res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify(response)+'\n\ndata: [DONE]\n\n');
  }catch(err){errors.push(String(err.stack||err).slice(0,450));res.writeHead(500);res.end();}
});
try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  app=await startNative({label:'proj',executable:asset('backend'),ui:asset('ui'),output:out,data:path.join(out,'data'),
    extraArgs:['--node',asset('node'),'--plugin-host',asset('pluginHost')]});
  const api=app.api;
  await api('/api/providers/fixture/save',{name:'fixture',entry:{kind:'openai-chat-compat',
    baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',spec:{model}},secretValue:'local-fixture'});
  await api('/api/providers/fixture/activate',{});
  await api('/api/dimension/bots/'+bot+'/roster',{mode:'work',present:true},'PATCH');
  await api('/api/dimension/bots/'+bot+'/conversation-model',{modelSelection:{providerId:'fixture',model}});
  const select=projectCwd=>api(route+'settings',{botId:bot,projectCwd,workspaceMode:'windows_native',workLead:{mode:'api'},cliEngine:'builtin',approvalMode:'full'},'PATCH');
  const catalog=(runId='',botId=bot,projectRoot=b)=>api(route+'local-skills?'+new URLSearchParams({source:'project',botId,runId,projectRoot}));
  await select(b);other=(await catalog()).skills[0].id;
  await select(a);
  const items=(await catalog()).skills;
  assert.equal(items.length,3);assert(!JSON.stringify(items).includes('PRIVATE_BODY'));
  assert(!items.some(s=>s.id===other||s.directory||s.content));assert(items.some(s=>s.name==='排版检查'));
  skillId=items.find(s=>s.name==='quality'&&s.origin==='.agents').id;
  assert.match(skillId,/^project:quality\/[a-f0-9]{16}$/);
  await assert.rejects(api(route+'local-skills?source=project'));
  report.catalog=items.map(s=>({name:s.name,origin:s.origin,id:s.id}));
  browser=await startBrowser({output:out,processes:[]},app.origin);
  const ev=browser.evaluate;
  await until(()=>ev("typeof window.__dimensionOpenSideChat==='function'"),'ready');
  if(!await ev("document.querySelector('#app').classList.contains('is-work-shell')")){
    await browser.click('#brandModeBtn');await browser.click('[data-brand-target=work]');
  }
  await browser.click('#sidebarNewChatBtn');await browser.click('#chatHeaderSwitchBtn');await browser.click('[data-persona-bot="'+bot+'"]');
  const input=()=>ev("document.querySelector('#composerInput').value");
  const open=async()=>{
    await browser.click('#workPlusBtn');await browser.click('[data-wplus=skills]');
    await until(()=>ev("!!document.querySelector('[data-skill=\"codex:quality\"]')"),'catalog loaded',18000);
    await browser.click('[data-filter="项目"]');
    assert(!await ev("document.querySelector('.work-skills-popup').innerText.includes('PRIVATE_BODY')"));
    return ev("Array.from(document.querySelectorAll('.wsk-entry'),r=>r.dataset.skill)");
  };
  const prefix='使用技能 \x60'+skillId+'\x60。\n';
  const source='核实项目里的 notes.txt。下方是说明示例，保留原文。\n\x60\x60\x60\n'+prefix+'\x60\x60\x60';
  expected=prefix+source;
  if(process.argv.includes('--switch')){
    // Delay a real response from A while the same new chat is bound to B.
    // A stale response may neither populate the menu nor erase B's results.
    await ev(`(()=>{
      const orig=window.fetch;
      window.__gate={count:0,settings:0};
      const g=window.__gate;
      window.fetch=async(...params)=>{
        const u=new URL(params[0],location.href);
        const gate=u.pathname.endsWith('/local-skills')&&u.searchParams.get('source')==='project'&&++g.count===1;
        const response=await orig(...params);
        if(gate)await new Promise(ok=>{g.release=ok});
        if(u.pathname.endsWith('/work/settings')&&u.searchParams.has('botId'))g.settings++;
        return response;
      };
    })()`);
    const update=async dir=>{
      await select(dir);
      const before=await ev('window.__gate.settings');
      await ev("window.dispatchEvent(new CustomEvent('dimension:cli-sandbox-updated'))");
      await until(()=>ev('window.__gate.settings>'+before),'sync settings');
      await ev('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))');
    };
    const matches=()=>ev("Array.from(document.querySelectorAll('#workSkillMatches [data-skill]'),r=>r.dataset.skill)");
    await browser.replace('#composerInput','$quality');
    await until(()=>ev('!!window.__gate.release'),'pending skill catalog');
    await update(b);
    await ev('window.__gate.release()');
    await until(async()=>{const rows=await matches();return rows.includes(other)&&!rows.includes(skillId)},'updated shortcut',6500);
    await browser.screenshot('switched');
    assert.equal(await input(),'$quality');
    assert.equal(report.requests,0);
    report.replacedStale=true;
    await update(a);
    await until(async()=>{const rows=await matches();return rows.includes(skillId)&&!rows.includes(other)},'active shortcut rebound',6500);
    report.refreshedOpenMenu=true;
    await browser.cdp.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await browser.cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until(()=>ev("!document.querySelector('#workSkillMatches')"),'closed');
    const count=await ev('window.__gate.count');
    await update(b);await update(a);
    assert.equal(await ev('window.__gate.count'),count);
    assert.equal(await input(),'$quality');
    report.keptDismissed=true;
  }
  await browser.replace('#composerInput','$quality');
  const shortcut=await until(async()=>{
    const rows=await ev("Array.from(document.querySelectorAll('#workSkillMatches [data-skill]'),r=>r.dataset.skill)");
    return rows.includes(skillId)&&rows;
  },'project shortcut',18000);
  assert(shortcut.includes('codex:quality')&&!shortcut.includes(other));
  await browser.screenshot('project-shortcut');
  await browser.click('#workSkillMatches [data-skill="'+skillId+'"]');
  assert.equal(await input(),prefix);
  report.shortcutBound=true;
  await browser.replace('#composerInput',source);
  const ids=await open();assert.equal(ids.length,3);assert(ids.includes(skillId)&&!ids.includes(other));
  await browser.screenshot('project');
  await browser.replace('.wsk-search','排版');
  assert.equal(await ev("document.querySelectorAll('.wsk-entry').length"),1);
  await browser.replace('.wsk-search','quality .agents');
  assert.equal(await ev("document.querySelectorAll('.wsk-entry').length"),1);
  const pick='[data-skill="'+skillId+'"]';
  await browser.click(pick);assert.equal(await input(),expected);
  await open();await browser.click(pick);assert.equal(await input(),expected);
  assert.equal(report.requests,0);report.onlyDraft=true;
  await browser.click('#sendBtn');
  const done=await until(async()=>{
    if(errors.length)throw Object.assign(Error(errors[0]),{fatal:true});
    const row=(await api(route+'sessions?botId='+bot)).runs.find(r=>r.text.includes('notes.txt'));
    if(!row)return false;
    const r=await api(route+'runs/'+row.id);return r.terminal&&!r.executing&&r;
  },'project skill task',35000);
  assert.equal(done.status,'completed',done.error);assert.equal(report.requests,6);
  const mcp=done.preflight?.capabilities?.softwareMcp;
  assert(mcp?.scanned&&mcp.servers.includes('fixture_unprobed')&&mcp.verified===false);
  assert(!mcp.servers.includes('fixture_off')&&!mcp.servers.includes('fixture_missing'));
  assert(mcp.unavailable.some(s=>s.serverName==='fixture_missing'&&s.reason.includes('missing-entry.mjs')));
  assert(!mcp.label.includes('已连通')&&mcp.label.includes('未验证'));
  await assert.rejects(readFile(probeFlag),{code:'ENOENT'});report.unverifiedMcp=true;
  assert(!/PRIVATE_BODY|REFERENCE_A_858/.test(JSON.stringify(done)));
  assert(!await ev("/PRIVATE_BODY|REFERENCE_A_858/.test(document.querySelector('#transcript').textContent)"));
  await assert.rejects(catalog(done.id,'ai-claude'));
  await select(b);assert.equal((await catalog()).skills[0].id,other);
  assert.deepEqual((await catalog(done.id)).skills,items);
  assert((await open()).includes(skillId));await browser.click('.wsk-close');
  report.keptRunProject=true;
  await put(a,'.agents','quality','quality','REVISED_BODY_A');
  const newer=await open();assert.equal(newer.length,3);assert(!newer.includes(skillId));
  await browser.click('.wsk-close');report.revisionDetected=true;
  await browser.click('#sidebarNewChatBtn');
  await until(()=>ev("!!document.querySelector('.work-new-thread-stage')"),'new task');
  assert.deepEqual(await open(),[other]);report.newTaskUsesNewProject=true;
  await browser.cdp.call('Emulation.setDeviceMetricsOverride',{width:800,height:520,deviceScaleFactor:1,mobile:false});
  await until(()=>ev("innerWidth===800"),'narrow layout');
  assert(await ev("Array.from(document.querySelectorAll('.work-skills-popup,.wsk-entry,.wsk-filters')).every(n=>n.scrollWidth<=n.clientWidth+1)"));
  await browser.screenshot('next-project');
  assert.deepEqual(browser.exceptions,[]);assert.deepEqual(errors,[]);report.passed=true;
}catch(err){report.error=String(err.stack||err).slice(0,850);process.exitCode=1;await browser?.screenshot('error').catch(()=>{});}
finally{
  report.errors=errors;await writeFile(path.join(out,'result.json'),JSON.stringify(report,null,2));
  console.log(out,report.passed,report.error||'',errors);
  await browser?.stop();await app?.stop();server.closeAllConnections();server.close();
}
