import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startBrowser } from './native-browser-fixture.mjs';
import { until, digest } from './archive-export-api.mjs';

const project = path.resolve(import.meta.dirname, '..');
const uiDir = process.argv[3] || path.join(project, 'ui');
const output = path.join(process.argv[2] || path.join(project, 'outputs/work-stream'), 'browser-' + Date.now());
await mkdir(path.join(output, 'temp'), { recursive: true });
const failures = [], checks = [], streams = new Map();
let browser, server, confirmation, background;
const streamCursors = [];
const event = (seq, kind, text, extra = {}) => ({ seq, kind, text, runId: 'solo-run', from: 'miku', ...extra });
const answer = '测试已经通过，我把结果整理好了。';
const run = {
  id: 'solo-run', botId: 'miku', groupId: '', text: '检查项目并运行测试', status: 'running',
  answer: '', detailsLoaded: true, lastSeq: 6, order: 0,
  sourceRef: { runId: 'solo-run', eventSeq: '1' },
  events: [
    event(1, 'think', 'RAW_CHAIN_OF_THROUGH_NOT_FOR_TICKER'),
    event(2, 'commentary', '我先检查'),
    event(3, 'commentary', '项目结构。'),
    // The durable backend commits model_reply before starting that reply's tools.
    event(4, 'plan', '我先检查项目结构。'),
    event(5, 'tool', '', { tool: { name: 'run_command', callId: 'call-test', args: '{"command":"npm test"}', status: 'running' } }),
    event(6, 'tool', '', { tool: { name: 'run_command', callId: 'call-test', args: '{"command":"npm test"}', status: 'completed', result: '18 passed' } }),
  ],
};
const pass = text => { checks.push(text); console.log('PASS ' + text); };
try {
  const html = `<!doctype html><meta charset="utf-8"><title>单 Bot Work 流式时间线测试</title>
    <link rel="stylesheet" href="/dimension-ui/styles.css"><link rel="stylesheet" href="/dimension-ui/design-polish.css"><link rel="stylesheet" href="/dimension-ui/work-task-panel.css">
    <main id="workspace"><div id="fixtureTranscript"></div><textarea id="composerInput"></textarea><aside id="workDock" hidden></aside></main>
    <script type="module">
      import {createWorkSessionUi} from '/dimension-ui/work-session-ui.js';
      import {createWorkArtifactsDock} from '/dimension-ui/work-artifacts-dock.js';
      const api=async(url,options={})=>{const r=await fetch(url,options);if(!r.ok)throw Error('fixture '+r.status);return r.json()};
      window.dock=createWorkArtifactsDock({api}); window.navigations=[];
      for (const method of ['syncAgentBrowser', 'openBrowserUrl']) {
        const original=dock[method];
        dock[method]=(url,...args)=>{window.navigations.push(url);return original(url,...args)};
      }
      window.ui=createWorkSessionUi({api,dock,getTranscript:()=>document.querySelector('#fixtureTranscript'),nameOf:()=> '中野三玖',onBusy:()=>{},onQuote:()=>{},
        pendingPermissionSave:id=>{window.lastPermissionOwner=id;return window.permissionGate}});
      await ui.open({botId:'miku',groupId:''});window.ready=true;
    </script>`;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (url.pathname === '/dimension-ui/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return; }
    if (/^\/dimension-ui\/[a-zA-Z0-9.-]+\.(js|css)$/.test(url.pathname)) {
      const file = path.join(uiDir, path.basename(url.pathname));
      res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/css' }); res.end(await readFile(file)); return;
    }
    if (url.pathname === '/api/dimension/work/runs/solo-run/resume') {
      let body = '';
      for await (const chunk of req) body += chunk;
      confirmation = JSON.parse(body);
      run.planPhase = 'approved';
      run.attempt++;
      return json({run});
    }
    if (url.pathname === '/api/dimension/work/sessions') return json({ runs: background ? [run, background] : [run], hasMore: false, paused: false });
    const stream = /^\/api\/dimension\/work\/runs\/([^/]+)\/events$/.exec(url.pathname);
    if (stream) {
      streamCursors.push(url.searchParams.get('after'));
      if (streamCursors.length === 1) { res.writeHead(204); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': fixture\n\n'); streams.set(stream[1], res); req.on('close', () => streams.delete(stream[1])); return; }
    if (url.pathname === '/api/dimension/work/tasks/solo-run/artifacts') return json({ files: ['a.txt','b.txt','trace.log'].map(name=>({name,relativePath:name,url:'/files/'+name,bytes:16,available:true,category:name==='trace.log'?'byproduct':'deliverable'})) });
    if (url.pathname.endsWith('/preview-checkpoint')) {
      const {checkpointId}=JSON.parse(await Array.fromAsync(req).then(chunks=>Buffer.concat(chunks).toString()));
      return json({revision:'reviewed',replacements:['sample.txt'],removals:checkpointId==='partial'?[]:['extra.txt'],keptUnlisted:checkpointId==='partial'});
    }
    if (url.pathname.endsWith('/checkpoints')) return json({checkpoints:[]});
    if (url.pathname.endsWith('/file-changes')) return json({changes:[]});
    if (url.pathname.endsWith('/sandbox-diff')) return json({checkout:null});
    if (url.pathname === '/api/dimension/work/runs/solo-run') return json(run);
    if (background && url.pathname === '/api/dimension/work/runs/'+background.id) return json(background);
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await startBrowser({ output, processes: [] }, 'http://127.0.0.1:' + server.address().port);
  const { evaluate } = browser;
  await until(() => evaluate('window.ready'), 'single Bot stream ready');
  await until(() => evaluate("document.querySelector('.work-stream-reconnect')?.hidden === false"), 'closed stream reported');
  await until(() => streams.has('solo-run'), 'closed stream reopened by scheduled refresh');
  assert.equal(streamCursors[0], streamCursors[1]);
  await until(() => evaluate("document.querySelector('.work-stream-reconnect').hidden"), 'reconnected');
  pass('Permanent SSE closure recovers from the last accepted cursor without resubmitting a task');
  await evaluate(`(() => {
    const trigger = document.createElement('button');
    trigger.id = 'dock-keyboard-trigger';
    trigger.onclick = () => dock.toggleBrowser();
    document.body.prepend(trigger);
    trigger.focus();
    trigger.click();
  })()`);
  await until(() => evaluate("document.activeElement.matches('.wb-url-input')"), 'address entry focused');
  const escape = () => browser.cdp.call('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
  await evaluate("document.activeElement.value = 'example.invalid'");
  await escape();
  assert(await evaluate("document.activeElement.id === 'workDock' && !workDock.hidden && document.querySelector('.wb-url-input').value === ''"));
  await escape();
  assert.deepEqual(await evaluate("[workDock.hidden, document.activeElement.id]"), [true, 'dock-keyboard-trigger']);
  pass('Escape cancels address editing first, closes the dock second, and restores the trigger');

  assert.equal(await evaluate('document.querySelector(".wrs-body").hidden'), false);
  assert.equal(await evaluate('document.querySelectorAll(".wrs-step.is-command").length'), 1);
  assert.equal(await evaluate('document.querySelector(".wrs-step.is-command").dataset.status'), 'completed');
  assert((await evaluate('document.querySelector(".wrs-step.is-command summary").textContent')).includes('运行命令'));
  assert((await evaluate('document.querySelector(".wrs-step.is-command summary").textContent')).includes('npm test'));
  const queries = ['api/pending?view=open','api/problems?kind=known','api/pending','api/problems?kind=formalize']
    .map(p=>'https://lefttosolve.com/'+p);
  const more = (kind, text='', extra={}) => run.events.push(event(++run.lastSeq, kind, text, extra));
  for (const [i,url] of queries.entries()) {
    const tool={name:'browser_navigate',callId:'nav-'+i,args:JSON.stringify({url})};
    more('tool','',{tool:{...tool,status:'running'}});
    more('browser-sync','CONFIDENTIAL_PAGE_BODY',{url,title:'CONFIDENTIAL_PAGE_TITLE',...(i>1?{callId:tool.callId}:{})});
    more('tool','',{tool:{...tool,status:'completed',result:JSON.stringify({url,text:'CONFIDENTIAL_PAGE_BODY'})}});
  }
  await evaluate('ui.refresh()');
  const site='.wrs-web-query';
  assert.equal(await evaluate('document.querySelectorAll(".wrs-web-query").length'),1);
  assert.equal(await evaluate('document.querySelector(".wrs-web-query summary").textContent'),'查询了 lefttosolve.com（4 次）');
  assert.equal(await evaluate('document.querySelector(".wrs-web-query").open'),false);
  assert(!await evaluate('document.querySelector("#fixtureTranscript").innerText.includes("api/pending")'));
  assert(!await evaluate('document.querySelector("#fixtureTranscript").textContent.includes("CONFIDENTIAL_PAGE")'));
  await browser.click(site+' summary');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".work-query-url"),e=>e.textContent)'),queries);
  assert.deepEqual(await evaluate('window.navigations'),[]);
  assert.equal(await evaluate('document.querySelectorAll(".work-browser-sync-card").length'),0);
  await browser.click('.work-query-url');
  assert.deepEqual(await evaluate('window.navigations'),[queries[0]]);
  await evaluate('dock.close()');
  pass('Four browser requests including legacy syncs produce one domain and four URLs. Only selecting a URL opens the browser.');
  const step = (kind,toolName,actionCategory,toolCallId,fields) => more('cli-step','',{step:{kind,toolName,actionCategory,toolCallId,exitCode:0,...fields}});
  const command='cd "L:/project path" && node --test';
  step('tool_start','terminal','command','cli-test',{args:JSON.stringify({command}),displayTarget:'cd "L:/proj'});
  await evaluate('ui.refresh().then(()=>dock.openOverview())');
  const receipt = '#workDock .work-tri-step.status-running .work-tri-receipt';
  await browser.click(receipt+' summary');
  assert.match(await evaluate(`document.querySelector('${receipt}').innerText`),/等待工具返回结果/);
  step('tool_end','terminal','command','cli-test',{output:JSON.stringify({output:'pass 1\nfail 0\n<img id="receipt-injection">',exit_code:0})});
  step('tool_start','write_file','edit','cli-write',{args:{path:'tmp/probe.mjs',content:'DO_NOT_SHOW_WRITE_BODY'}});
  step('tool_end','write_file','edit','cli-write',{isError:true,output:'{"error":"Edit approval denied; file was not modified."}'});
  step('tool_start','terminal','command','no-result',{args:{command:'unconfirmed-check'}});
  await evaluate('ui.refresh()');
  const openReceipt = '#workDock .work-tri-receipt[open]';
  assert.deepEqual(await evaluate(`[...document.querySelector('${openReceipt}').querySelectorAll('pre')].map(el=>el.textContent)`),[command,'0','pass 1\nfail 0\n<img id="receipt-injection">']);
  assert.equal(await evaluate(`document.activeElement===document.querySelector('${openReceipt} summary')`),true);
  assert(!await evaluate("document.querySelector('#workDock #receipt-injection') || workDock.textContent.includes('DO_NOT_SHOW_WRITE_BODY')"));
  const pressEnter=async()=>{for(const type of ['keyDown','keyUp']) await browser.cdp.call('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='keyDown'?{text:'\r'}:{})});};
  await pressEnter();
  assert.equal(await evaluate(`!!document.querySelector('${openReceipt}')`),false);
  const denied='#workDock .work-tri-step.status-failed .work-tri-receipt';
  await browser.click(denied+' summary');
  assert.deepEqual(await evaluate(`[...document.querySelector('${denied}').querySelectorAll('pre')].map(el=>el.textContent)`),['tmp/probe.mjs','Edit approval denied; file was not modified.']);
  await evaluate('ui.refresh()');
  assert(await evaluate(`document.querySelector('${denied}').open && document.activeElement===document.querySelector('${denied} summary')`));
  pass('The actual command, reported exit code and rejected optional edit open separately. Focus and disclosure survive live updates and keyboard toggling.');
  if(process.argv[4]){
    for(const row of JSON.parse(await readFile(process.argv[4],'utf8')))more('cli-step','',{step:row});
  }
  more('commentary',answer); more('answer',answer); more('result',answer,{status:'completed'}); more('run-state','',{status:'completed'});
  run.answer=answer; run.status='completed';
  await evaluate('ui.refresh()');
  assert(await evaluate("document.querySelector('#workDock .work-tri-step.status-unconfirmed')?.textContent.includes('没有收到结束回执')"));
  assert.equal(await evaluate('document.querySelectorAll(".wrs-work-header:not([hidden])").length'),1);
  assert.equal(await evaluate('document.querySelector(".wrs-body").hidden'),true);
  assert.equal(await evaluate('document.querySelector(".claude-assistant-author").textContent'), '中野三玖');
  const ticker = await evaluate('document.querySelector(".wrs-work-header").textContent');
  assert(!ticker.includes('RAW_CHAIN_OF_THROUGH_NOT_FOR_TICKER'));
  const texts = await evaluate('Array.from(document.querySelectorAll(".wrs-commentary, .claude-assistant-body")).map(node => node.textContent)');
  assert.deepEqual(texts, ['我先检查项目结构。', answer]);
  await browser.click('.wrs-work-header');
  await evaluate('ui.refresh()');
  assert.equal(await evaluate('document.querySelector(".wrs-body").hidden'),false);
  await evaluate("ui.close(); ui.open({botId:'miku',groupId:''}).then(()=>dock.openOverview())");
  assert.equal(await evaluate('document.querySelector(".wrs-body").hidden'),true);
  assert.equal(await evaluate('document.querySelector(".wrs-web-query").open'),false);
  assert.deepEqual(await evaluate('window.navigations'),[queries[0]]);
  await until(()=>evaluate('!!document.querySelector("#workDock .work-overview-intermediate")'),'overview files');
  assert.equal(await evaluate('document.querySelectorAll("#fixtureTranscript .deliverable-actions, #fixtureTranscript .work-tri-item").length'),0);
  assert.equal(await evaluate('document.querySelector(".work-overview-intermediate summary").textContent'),'过程文件（1）');
  assert.equal(await evaluate('document.querySelector("#workDock .deliverable-actions [data-delivery-export=zip]").textContent'),'下载 .zip');
  if(process.argv[4]){
    const btn='#workDock .work-check-record';
    const labels=await evaluate(`Array.from(document.querySelectorAll('${btn}'),el=>el.textContent)`);
    assert.deepEqual(labels,['未执行用例','通过 1 项','实时输出通过','关闭输入后通过']);
    await browser.screenshot('check-records');
    await browser.click(btn);
    const focused=()=>evaluate("document.activeElement?.closest('details[open][data-receipt]')?.innerText");
    assert.match(await focused(),/跳过/);
    assert.doesNotMatch(await focused(),/failureSummary/);
    await evaluate('ui.refresh()');
    assert.match(await focused(),/跳过/);
    await browser.click(btn+':nth-of-type(2)');
    assert.match(await focused(),/pass 1/);
    pass('Replayed Hermes check records distinguish skipped tests, terminal rerun, streaming and EOF. Click focuses the matching receipt.');
  }
  const progress = '#workDock details[data-section="progress"]';
  await browser.click(progress + ' summary');
  await evaluate('ui.refresh()');
  assert.equal(await evaluate(`document.querySelector('${progress}').open`), false);
  assert.equal(await evaluate(`document.activeElement === document.querySelector('${progress} summary')`), true);
  await evaluate("dock.setActiveRunId('fresh-task')");
  assert.equal(await evaluate(`document.querySelector('${progress}').open`), true);
  assert.equal(await evaluate('document.querySelector("#workDock .work-overview-intermediate") === null'), true);
  assert.equal(await evaluate("document.querySelectorAll('#workDock [data-receipt]').length"),0);
  await evaluate('ui.refresh()');
  pass('Polling preserves the collapsed section and keyboard focus. Switching tasks clears the previous files and restores default disclosure.');
  pass('Completed turns collapse once, polling preserves the selected state, and history keeps the final answer and sidebar files.');
  more('input','继续检查',{from:'user'}); more('run-state','',{status:'running'});
  more('commentary','这次检查部署。'); more('plan','这次检查部署。');
  more('result','构建失败 E42',{status:'failed'}); more('run-state','',{status:'failed'});
  run.status='failed'; run.answer='';
  await evaluate('ui.refresh()');
  assert.equal(await evaluate('document.querySelectorAll(".wrs-work-header:not([hidden])").length'),2);
  assert.equal(await evaluate('document.querySelectorAll(".wrs-body:not([hidden])").length'),0);
  assert((await evaluate('document.querySelector(".work-inline-error").innerText')).includes('构建失败 E42'));
  pass('Resumed turns have their own disclosure and terminal failures remain visible.');
  run.status = 'completed'; run.planPhase = 'ready'; run.attempt = 3;
  run.answer = '计划先核对版本。\n\n预计模型分配\n• 拟定方案：群主 · fixture / lead\n• 执行：成员 · fixture / worker\n\n是否按此计划开始执行？';
  more('answer',run.answer);
  await evaluate('ui.refresh()');
  assert((await evaluate('document.querySelector(".claude-timeline").innerText')).includes('fixture / worker'));
  const pausePermission=()=>evaluate(`void (window.permissionGate=new Promise((ok,no)=>{window.permissionOk=ok;window.permissionFail=no}))`);
  await pausePermission();
  await browser.click('[data-action="approve-work-plan"]');
  assert.equal(await evaluate('window.lastPermissionOwner'),'miku');
  await evaluate("window.permissionFail(Error('fixture save failure'))");
  await until(()=>evaluate("!document.querySelector('[data-action=approve-work-plan]')?.disabled"),'failed setting save unlocks plan approval');
  assert.equal(confirmation,undefined);
  await pausePermission();
  await browser.click('[data-action="approve-work-plan"]');
  await evaluate('new Promise(ok=>setTimeout(ok,180))');
  assert.equal(confirmation,undefined);
  await evaluate('window.permissionOk();window.permissionGate=null');
  await until(()=>Boolean(confirmation),'confirmation request');
  assert.deepEqual(confirmation,{text:'按此计划开始',planAttempt:'3',requestId:'approve-plan:solo-run:3'});
  await until(()=>evaluate(`!document.querySelector('[data-action="approve-work-plan"]')`),'confirmation consumed');
  pass('Plan approval waits for the same character’s permission save, remains available after a save failure and submits the correct run and attempt once saved.');
  await evaluate(`(() => {
    const tr = document.querySelector('#fixtureTranscript');
    tr.style.cssText = 'height:260px; overflow-y:auto; display:block; scroll-behavior:auto';
    ui.presentPending([{id:'approval-scroll', runId:'solo-run', action:{risk:'exec'}}], {});
    const card = tr.querySelector('[data-approval-id="approval-scroll"]');
    const spacer = document.createElement('div');
    spacer.style.height = '950px';
    card.before(spacer);
    card.scrollIntoView({block:'center', behavior:'instant'});
  })()`);
  const pillVisible = 'Boolean(document.querySelector(".work-approval-pill-dock:not([hidden])"))';
  await until(() => evaluate('!' + pillVisible), 'pending action visible in transcript');
  await evaluate("document.querySelector('#fixtureTranscript').scrollTop = 0");
  await until(() => evaluate(pillVisible), 'offscreen pending action can be reached');
  // A user clicks this sticky shortcut without first scrolling the message list.
  await browser.click('.work-approval-pill', 'left', {scroll:false});
  await until(() => evaluate(`(() => {
    const tr=document.querySelector('#fixtureTranscript'), card=tr.querySelector('[data-approval-id="approval-scroll"]');
    const a=card.getBoundingClientRect(), b=tr.getBoundingClientRect();
    return !${pillVisible} && tr.scrollTop > 100 && a.top >= b.top && a.bottom <= b.bottom;
  })()`), 'jump to visible approval');
  await evaluate('ui.presentPending([], {})');
  pass('Reading earlier messages reveals a shortcut to a pending approval and clicking it scrolls back to the card.');
  const restoreRequests = await evaluate(`(async () => {
    ui.close();
    const requests = [];
    const originalFetch = window.fetch;
    window.fetch = (...args) => {
      if (String(args[0]).endsWith('/restore-file')) {
        requests.push(String(args[0]));
        return Promise.resolve(Response.json({}));
      }
      return originalFetch(...args);
    };
    try {
      for (const switchBeforeConfirm of [true, false]) {
        dock.updateArtifacts({runId:'restore-A', changes:[{relativePath:'example.txt', existedBefore:true}]});
        dock.openArtifacts({showChanges:true});
        let confirm;
        window.__dimensionConfirm = () => new Promise(resolve => { confirm = resolve; });
        document.querySelector('.work-dock-diff-actions button').click();
        if (switchBeforeConfirm) dock.updateOverview({runId:'restore-B'});
        confirm(true);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      return requests;
    } finally {
      window.fetch = originalFetch;
      delete window.__dimensionConfirm;
    }
  })()`);
  assert.deepEqual(restoreRequests, ['/api/dimension/work/runs/restore-A/restore-file']);
  pass('A file restore confirmation is canceled on task switch and targets the original task when confirmed in place.');
  const coverage = await evaluate(`(async () => {
    dock.updateArtifacts({runId:'coverage',changes:[{relativePath:'large.bin',existedBefore:true,afterOmitted:true}]});
    dock.openArtifacts({showChanges:true});
    const unavailable=!document.querySelector('.work-dock-diff-actions button') &&
      document.querySelector('.work-dock-diff-card')?.textContent.includes('未保存完整');
    const messages=[];
    window.__dimensionConfirm = async options=>{messages.push(options.message);return false;};
    try{
      for(const complete of [false,true]){
        const cp={id:complete?'v':'partial',version:1,complete,label:'saved'};
        dock.updateArtifacts({runId:'coverage',checkpoints:[cp],files:[{name:'sample.txt',relativePath:'sample.txt',url:'/files/sample.txt',available:true,category:'deliverable'}]});
        dock.openArtifacts({fileUrl:'/files/sample.txt',checkpointId:cp.id});
        await document.querySelector('.work-cp-restore-btn').onclick();
      }
      return {unavailable,messages};
    }finally{delete window.__dimensionConfirm;}
  })()`);
  assert.equal(coverage.unavailable,true);
  assert.match(coverage.messages[0],/保留未记录的文件/);
  assert.match(coverage.messages[1],/将删除.*\nextra\.txt/);
  pass('Incomplete file snapshots offer no one-click restore. Whole-version confirmation explains the relevant coverage.');
  const liveUrl = 'https://lefttosolve.com/live';
  const backgroundUrl = 'https://lefttosolve.com/background';
  background = { ...run, id: 'background-run', lastSeq: 0, sourceRef: null, order: -1, status: 'running', planPhase: '', events: [], answer: '' };
  run.status = 'running';
  await evaluate("ui.open({botId:'miku',focusRunId:'solo-run'}).then(()=>dock.openOverview())");
  await until(() => streams.has(run.id) && streams.has(background.id), 'both Work streams open');
  assert.equal(await evaluate('ui.currentRunId()'),'solo-run');
  // Opening SSE and loading the files are independent requests. Establish
  // that the initial overview is on screen before checking it stays there.
  await until(() => evaluate("document.querySelector('#workDock .work-overview-intermediate summary')?.textContent==='过程文件（1）'"), 'restored file overview before navigation');
  assert.equal(await evaluate('dock.getBrowserTabs().some(tab=>tab.active)'),false);
  const deliver = (record, kind, fields) => {
    const item = event(++record.lastSeq, kind, '', { runId:record.id, ...fields });
    record.events.push(item);
    streams.get(record.id).write('data: '+JSON.stringify(item)+'\n\n');
  };
  await evaluate('window.navigations=[]');
  deliver(background, 'browser-sync', { url:backgroundUrl, sessionId:'work-background-run', callId:'nav-background' });
  deliver(background, 'tool', { tool:{ name:'browser_navigate',callId:'nav-background',status:'completed',result:{url:backgroundUrl} } });
  deliver(run, 'cli-step', { step:{ kind:'tool_end',toolName:'browser_navigate',toolCallId:'nav-live',output:{url:liveUrl} } });
  await until(() => evaluate("document.querySelector('#fixtureTranscript').textContent.includes('/live')"), 'focused live query received');
  assert.deepEqual(await evaluate('window.navigations'), [], 'live query opened or re-targeted the browser');
  assert(await evaluate("!!document.querySelector('#workDock .work-overview-intermediate') && !dock.getBrowserTabs().some(tab=>tab.active)"));
  assert.equal(await evaluate("document.querySelector('#fixtureTranscript').textContent.includes('/background')"),false);
  await evaluate("ui.reveal('background-run')");
  assert.equal(await evaluate('document.querySelector(".wrs-web-query summary").textContent'),'查询了 lefttosolve.com');
  assert.equal(await evaluate('document.querySelector(".wrs-web-query").open'),false);
  await browser.click('.wrs-web-query summary');
  await browser.click('.work-query-url');
  assert.deepEqual(await evaluate('window.navigations'),[backgroundUrl]);
  assert.equal(await evaluate('dock.getBrowserTabs().find(tab=>tab.active)?.url'),backgroundUrl);
  pass('Live queries in both chats leave the overview in place. The originating chat owns one folded receipt, and clicking opens its URL.');
  assert.deepEqual(browser.exceptions, []);
  assert.deepEqual(browser.blockedExternal, []);
  pass('Single Bot prose streams once, tool cards interleave visibly, raw reasoning stays out of the live ticker, and final text is not duplicated');
} catch (error) { failures.push(error.stack); console.error(error.stack); process.exitCode = 1; }
finally {
  if (browser) await browser.stop().catch(error => { failures.push(error.stack); process.exitCode = 1; });
  for (const stream of streams.values()) stream.end();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: failures.length === 0, checks, failures,
    fingerprint: digest(await readFile(path.join(uiDir, 'work-session-ui.js'))) }, null, 2));
  console.log('REPORT ' + path.join(output, 'report.json'));
}
