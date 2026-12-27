import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startBrowser } from './native-browser-fixture.mjs';
import { until, digest } from './archive-export-api.mjs';

const project = path.resolve(import.meta.dirname, '..'), output = path.join(project, 'outputs/work-partial-panel', 'browser-' + Date.now());
await mkdir(path.join(output, 'temp'), { recursive: true });
const failures = [], checks = [], streams = new Map();
let browser, server;
const names = { coordinator: '主助手', success: '成功成员', failure: '失败成员', waiting: '受阻成员' };
const event = (id, seq, kind, text, extra = {}) => ({ seq, kind, text, runId: id, from: id, sourceRef: { runId: id, eventSeq: String(seq) }, ...extra });
const record = (id, botId, text, parentRunId, status, order) => ({
  id, botId, text, parentRunId, groupId: '', status, order, createdAt: `2026-11-16T12:00:0${order}Z`, detailsLoaded: true, lastSeq: 2,
  sourceRef: { runId: id, eventSeq: '1' }, events: [event(id, 1, 'result', text, { taskId: id, status }), event(id, 2, 'run-state', '', { status })], assignments: [],
});
const root = record('root-partial', 'coordinator', '整理资料并交付已验证成果', '', 'partial', 1);
root.answer = '部分交付：1/3 项完成，其余失败或受阻';
root.events = [event(root.id, 1, 'result', root.answer, { taskId: root.id, status: 'partial' }), event(root.id, 2, 'run-state', '', { status: 'partial' })];
const success = record('success-task', 'success', '整理可用资料', root.id, 'completed', 2);
const failure = record('failure-task', 'failure', '核验缺失资料', root.id, 'failed', 3);
failure.error = '模型请求失败，未生成核验成果';
failure.events[0].text = failure.error;
root.assignments = [
  { parentRunId: root.id, key: success.id, runId: success.id, jobId: 'job_ok', botId: success.botId, job: success.text, status: success.status, dependsOn: [] },
  { parentRunId: root.id, key: failure.id, runId: failure.id, jobId: 'job_fail', botId: failure.botId, job: failure.text, status: failure.status, dependsOn: [] },
  { parentRunId: root.id, key: 'job_blocked', runId: '', jobId: 'job_blocked', botId: 'waiting', job: '等待失败后继续核验', status: 'blocked', detail: '前置任务未完成', dependsOn: ['job_fail'] },
];
// A retired group thread cannot leak into the active one-to-one Work view.
const legacy = { ...record('old-group', 'coordinator', '过期的群聊任务', '', 'completed', 4), groupId:'fixture-group' };
const rows = [legacy, failure, success, root];
const fetched = [], downloads = [];
const files = [{ name: 'verified.txt', path: 'synthetic/verified.txt', bytes: 16, available: true, extension: '.txt', url: '/fixture-files/verified.txt' }];
success.artifacts = [{ name: files[0].name }];
const pass = text => { checks.push(text); console.log('PASS ' + text); };
try {
  const html = `<!doctype html><meta charset="utf-8"><title>部分交付面板合成测试</title>
    <link rel="stylesheet" href="/dimension-ui/styles.css"><link rel="stylesheet" href="/dimension-ui/work-task-panel.css"><link rel="stylesheet" href="/dimension-ui/message-actions.css">
    <style>
      body{margin:0;background:#faf9f6;color:#45443e}
      #workspace{display:grid;grid-template-columns:minmax(0,1fr) 406px;height:100vh}
      main{padding:24px;max-height:100vh;overflow:auto}#workDock{width:406px}
    </style>
    <div id="app" class="app is-work-shell"><div id="workspace">
      <main class="main-shell"><div id="fixtureTranscript"></div><textarea id="composerInput"></textarea></main>
      <aside class="work-dock" id="workDock" hidden></aside></div></div>
    <script type="module">
      import {createWorkSessionUi} from '/dimension-ui/work-session-ui.js?v=partial-panel1';
      import {createWorkArtifactsDock} from '/dimension-ui/work-artifacts-dock.js';
      const names=${JSON.stringify(names)}, nameOf=id=>names[id]||id;
      const api=async(url,options={})=>{const r=await fetch(url,options);if(!r.ok)throw Error('fixture '+r.status);return r.json()};
      window.notices=[];
      window.__dimensionToast=text=>notices.push(text);
      const dock=createWorkArtifactsDock({api,getBotName:nameOf,getCurrentRunId:()=>'root-partial'});
      window.ui=createWorkSessionUi({api,dock,getTranscript:()=>document.querySelector('#fixtureTranscript'),nameOf});
      await ui.open({botId:'coordinator',focusRunId:'root-partial'});
      dock.openOverview();
      window.ready=true;
    </script>`;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (url.pathname === '/dimension-ui/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return; }
    if (/^\/dimension-ui\/[a-zA-Z0-9.-]+\.(js|css)$/.test(url.pathname)) {
      const file = path.join(project, 'ui', path.basename(url.pathname));
      res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/css' }); res.end(await readFile(file)); return;
    }
    if (url.pathname === '/api/dimension/work/sessions') return json({ runs: [legacy,root], hasMore: false, paused: false });
    const stream = /^\/api\/dimension\/work\/runs\/([^/]+)\/events$/.exec(url.pathname);
    if (stream) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': fixture\n\n'); streams.set(stream[1], res); req.on('close', () => streams.delete(stream[1])); return; }
    if (url.pathname.endsWith('/session-prefs') || url.pathname.endsWith('/browser-session')) return json({});
    const artifacts = /^\/api\/dimension\/work\/tasks\/([^/]+)\/artifacts$/.exec(url.pathname);
    if (artifacts) { fetched.push(artifacts[1]); return json({ files: artifacts[1] === success.id ? files : [] }); }
    if (url.pathname.endsWith('/checkpoints')) return json({ checkpoints: [] });
    if (url.pathname.endsWith('/file-changes')) return json({ changes: [] });
    if (url.pathname.endsWith('/sandbox-diff')) return json({ checkout: null });
    if (url.pathname === '/fixture-files/verified.txt') { if(url.searchParams.has('download'))downloads.push(req.url); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('verified synthetic artifact'); return; }
    const run = /^\/api\/dimension\/work\/runs\/([^/]+)$/.exec(url.pathname);
    if (run) {
      const match = rows.find(row => row.id === run[1]);
      if (match) return json(match);
    }
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await startBrowser({ output, processes: [] }, 'http://127.0.0.1:' + server.address().port);
  const { evaluate, click } = browser;
  await until(() => evaluate('window.ready'), 'partial panel ready');
  const progress = '#workDock .work-tri-sec[data-section="progress"]';
  const outcome = progress+' .work-tri-run-state';
  const products = '#workDock .work-tri-sec[data-section="products"]';
  const product = products+' .work-tri-item';
  const query = (selector, expr) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.${expr}`);
  await until(() => query(outcome,'dataset.status'), 'partial outcome in dock');
  assert.equal(await query(outcome,'dataset.status'),'partial');
  assert.equal(await query(outcome,'textContent'),'阶段交付');
  const body = await query('#fixtureTranscript','textContent');
  assert.match(body,/部分交付：1\/3 项完成/);
  assert.doesNotMatch(body,/过期的群聊任务|前置任务未完成/);
  assert.equal(await evaluate('document.querySelectorAll("#fixtureTranscript > .work-run").length'), 1);
  assert.equal(await evaluate('document.querySelectorAll("[data-run-id=job_blocked]").length'), 0);
  pass('Only the partial lead is mounted. No retired group, invented blocked run or complete-delivery claim.');
  const step = status => progress+' .work-tri-step.status-'+status;
  assert.match(await query(step('completed'),'textContent'),/成功成员.*已完成/);
  assert.match(await query(step('failed'),'textContent'),/失败成员.*失败/);
  assert.match(await query(step('blocked'),'textContent'),/受阻成员.*前置任务未完成.*受阻/);
  assert.equal(await evaluate(`document.querySelectorAll('${progress} .work-tri-step').length`),3);
  await click(step('failed')+' summary');
  assert.match(await query(step('failed')+' details[open] .work-tri-receipt-body','textContent'), /模型请求失败/);
  pass('Completed, failed and blocked members remain distinct, with one real failure receipt and the dependency reason.');
  await until(() => query(product,'title'), 'successful member file in overview');
  assert.match(await query(product,'title'), /verified\.txt/);
  assert(!fetched.includes('job_blocked') && !fetched.includes(legacy.id));
  await browser.screenshot('partial-delivery-panel');
  const folder = path.join(output, 'downloads');
  await mkdir(folder);
  await browser.cdp.call('Page.setDownloadBehavior',{behavior:'allow',downloadPath:folder});
  if(!await query(products,'open')) await click(products+' summary');
  await click(product);
  const button = '#workDock .work-action[data-download]';
  await until(() => evaluate(`(() => {
    const action = [...workDock.querySelectorAll('.work-action')].find(b => b.textContent === '下载' && b.getClientRects().length);
    if (action) action.dataset.download='1';
    return Boolean(action);
  })()`), 'visible artifact download');
  await click(button);
  await until(async () => (await readFile(path.join(folder, files[0].name), 'utf8')) === 'verified synthetic artifact','verified.txt contents');
  assert.deepEqual(downloads, ['/fixture-files/verified.txt?download=1']);
  pass('The overview opens the successful file and downloads verified.txt with the original bytes.');
  // Direct access still requires the active bot. Only the parent can
  // request a different bot's child, and both relationship records must agree.
  for (const id of [success.id,legacy.id]) {
    assert.match(await evaluate(`ui.reveal(${JSON.stringify(id)}).then(()=>'opened',e=>e.message)`),/当前单人工作区/);
    assert.equal(await evaluate('ui.currentRunId()'),root.id);
  }
  assert.deepEqual(await evaluate('notices'),[]);
  const orphan=record('foreign-task','waiting','无关会话内容','another-root','completed',5);
  orphan.artifacts=[{name:'unrelated.txt'}];
  rows.push(orphan);
  root.assignments.push({parentRunId:root.id,botId:orphan.botId,runId:orphan.id});
  root.assignments.push({parentRunId:root.id,botId:'gone',runId:'gone'});
  await evaluate(`ui.reveal('root-partial')`);
  assert.equal(await evaluate('ui.currentRunId()'),root.id);
  assert.match(await evaluate('notices.at(-1)'),/部分子任务/);
  assert(!fetched.includes(orphan.id) && !fetched.includes('gone'));
  assert.doesNotMatch(await query('#fixtureTranscript','textContent'),/无关会话内容/);
  await evaluate(`ui.removeRunIds(['root-partial'])`);
  assert.equal(await evaluate('ui.currentRunId()'),'');
  assert.doesNotMatch(await query('#fixtureTranscript','textContent'), /整理可用资料|核验缺失资料|无关会话内容/);
  pass('Scoped navigation rejects foreign roots and mismatched links, preserves a usable lead on missing details and never promotes foreign children on removal.');
  assert.deepEqual(browser.exceptions, []); assert.deepEqual(browser.blockedExternal, []);
} catch (error) { failures.push(error.stack); console.error(error.stack); process.exitCode = 1; }
finally {
  if (browser) await browser.stop().catch(error => { failures.push(error.stack); process.exitCode = 1; });
  for (const stream of streams.values()) stream.end();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: failures.length === 0, checks, failures,
    fingerprint: digest(await readFile(path.join(project, 'ui/work-session-ui.js'))), screenshots: browser?.screenshots || [] }, null, 2));
  console.log('REPORT ' + path.join(output, 'report.json'));
}
