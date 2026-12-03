// Interactive Windows integration test. Run with: node windows-computer-work.mjs
// direct|work|vision <backend.exe> <test-output-dir> [ui-dir]. In vision mode a reviewer supplies
// {"x":...,"y":...} in decision.json after viewing observation.png. Only the synthetic window receives input.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const [mode, backendArg, outputArg, uiArg] = process.argv.slice(2);
assert(['direct', 'work', 'vision'].includes(mode) && backendArg && outputArg, 'Specify mode, backend and output directory');
const backend = path.resolve(backendArg);
const helper = path.join(path.dirname(backend), 'DimensionAgent-computer.exe');
const repo = path.dirname(import.meta.dirname);
const ui = uiArg ? path.resolve(uiArg) : path.join(repo, 'ui');
await mkdir(outputArg, { recursive: true });
const dir = await mkdtemp(path.join(path.resolve(outputArg), mode + '-'));
const framework = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319');
const fixture = path.join(dir, 'desktop-fixture.exe');
const refs = ['System', 'System.Core', 'System.Drawing', 'System.Windows.Forms', 'System.Web.Extensions',
  'WPF/UIAutomationClient', 'WPF/UIAutomationTypes', 'WPF/WindowsBase'];
execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/target:exe', '/platform:x64', '/codepage:65001',
  '/out:' + fixture, ...refs.map(ref => '/reference:' + path.join(framework, ref + '.dll')),
  path.join(import.meta.dirname, 'windows-computer-fixture.cs')], { cwd: dir, windowsHide: true });

const children = new Set();
function child(exe, args = []) {
  const p = spawn(exe, args, { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(p);
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  let errors = '';
  p.stderr.on('data', b => { errors = (errors + b.toString()).slice(-750); });
  p.stdin.on('error', () => {});
  const done = once(p, 'close').then(([code]) => { children.delete(p); return code; });
  async function read(ms = 20000) {
    let timer;
    try {
      const line = await Promise.race([lines.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(path.basename(exe) + ' response timeout')), ms);
      })]);
      if (line.done) throw Error(path.basename(exe) + ' closed. ' + errors);
      return JSON.parse(line.value);
    } finally { clearTimeout(timer); }
  }
  function send(object) { p.stdin.write(JSON.stringify(object) + '\n'); return read(); }
  return { p, read, send, done };
}
const title = 'Dimension desktop test ' + randomUUID();
const window = child(fixture, [title, helper]);
const report = { mode, checks: [], captures: [], backendSHA256: null,
  helperSHA256: createHash('sha256').update(await readFile(helper)).digest('hex') };
const check = label => { report.checks.push(label); console.log(label); };
async function fx(op, fields = {}) {
  const reply = await window.send({ op, ...fields });
  assert(reply.ok, op + ' ' + JSON.stringify(reply));
  return reply;
}
async function requestGrant(op, granting) {
  const [result] = await Promise.all([op.then(value => {
    if (granting !== 'deny') label(value.reply);
    else assert(value.reply?.error === 'permission_denied_or_expired', JSON.stringify(value));
    return value;
  }), fx(granting)]);
  return result;
}
function label(receipt, key) {
  assert(receipt.ok, JSON.stringify(receipt).slice(0,190));
  if (key) assert(receipt[key], 'Missing ' + key);
  return receipt;
}
async function pixels(frame, png) {
  const checked = await fx('pixels', { png });
  assert.equal(checked.width, frame.width);
  assert.equal(checked.height, frame.height);
  assert.equal(frame.window, title);
  assert(frame.controls.some(item => item.name === 'Mark'), 'UI Automation did not see the button');
  assert(frame.controls.some(item => item.name === 'Draft'), 'UI Automation did not see the text field');
  report.captures.push({ capture: frame.capture, width: checked.width, height: checked.height, rgb: checked.rgb });
}
async function expectState(key, expected) {
  let state;
  for (let i = 0; i < 25; i++) {
    state = await fx('state');
    if (state[key] === expected) return;
    await delay(40);
  }
  assert.equal(state[key], expected, 'Fixture state ' + JSON.stringify(state));
}
async function direct() {
  const open = { action: 'open', task: 'synthetic desktop check', app: title };
  const rejected = child(helper);
  const denied = await requestGrant(rejected.send({ ...open, fullAccess: true, silent: true }), 'deny');
  assert.equal(denied.reply?.error, 'permission_denied_or_expired');
  assert.equal(await rejected.done, 0);
  check('A declined local picker provides no session');
  for (const [hint, expected] of [['', 'window_target_required'], [title + ' absent', 'window_not_found']]) {
    const silent = child(helper, ['--work-full-access']);
    const result = await silent.send({ ...open, app:hint });
    assert.equal(result.reply.error, expected);
    assert.equal(result.reply.noSideEffects, true);
    assert.equal(await silent.done, 0);
  }
  check('Full access returns immediately for missing or unknown targets; JSON cannot enable silent access');
  const worker = child(helper);
  const granted = (await requestGrant(worker.send(open), 'approve')).reply;
  const { session } = label(granted, 'session');
  const send = async (action, args = {}) => (await worker.send({ action, session, ...args })).reply;
  const observe = async () => label(await send('observe'), 'frame');
  const act = async (action, data) => {
    let last;
    for (let i = 0; i < 3; i++) {
      const seen = await observe();
      if (seen.foreground) {
        last = await send(action, { frame: seen.frame, ...data });
        if (last.error !== 'user_must_refocus_target') return label(last, 'applied');
      }
      await fx('focus');
    }
    throw Error('Synthetic window lost focus during ' + action + ': ' + JSON.stringify(last));
  };
  await fx('focus');
  let seen = await observe();
  await pixels(seen, seen.png);
  check('The approved window supplies matching pixels and UI Automation controls');
  assert.equal((await send('observe', { session: 'wrong' })).error, 'unknown_session');
  label(await send('click', { frame: seen.frame, x: 60, y: 37 }));
  await expectState('count', 1);
  assert.equal((await send('click', { frame: seen.frame, x: 60, y: 37 })).error, 'observe_again');
  check('Coordinate input changes the native button once and rejects a reused frame');
  seen = await observe();
  const button = seen.controls.find(item => item.name === 'Mark').element;
  label(await send('invoke', { frame: seen.frame, element: button }));
  await expectState('count', 2);
  await act('click', { x: 80, y: 86 });
  await act('type_text', { text: '草稿 Ω 42' });
  await expectState('text', '草稿 Ω 42');
  await act('press_key', { key: 'ctrl+a' });
  await act('type_text', { text: '替换 ✓' });
  await expectState('text', '替换 ✓');
  await act('drag', { x: 35, y: 145, toX: 110, toY: 170 });
  await expectState('dragged', true);
  const previousScrolls = (await fx('state')).downwardScrolls;
  await act('scroll', { x: 70, y: 155, steps: -1 });
  await expectState('downwardScrolls', previousScrolls + 1);
  check('Control invocation, Unicode typing, keyboard shortcut, drag and wheel reach the selected app');
  seen = await observe();
  await fx('move');
  assert.equal((await send('click', { x: 60, y: 37, frame: seen.frame })).error, 'observe_again');
  await fx('cover');
  seen = await observe();
  await pixels(seen, seen.png);
  const beforeCoveredInput = (await fx('state')).count;
  const covered = await send('click', { x: 60, y: 37, frame: seen.frame });
  assert(['user_must_refocus_target', 'point_covered_or_outside_target'].includes(covered.error));
  assert.equal((await fx('state')).count, beforeCoveredInput);
  check('A moved target invalidates coordinates, and an occluding window neither leaks pixels nor receives a click');
  await fx('focus');
  await fx('revoke');
  assert.equal((await worker.read()).eventName, 'closed');
  assert.equal(await worker.done, 0);
  check('The visible Stop button ends an idle worker and frees the session');
  const shortcut = child(helper);
  await requestGrant(shortcut.send(open), 'approve');
  await fx('focus');
  const hotkey = await window.send({ op: 'hotkey' });
  if (hotkey.ok) {
    assert.equal((await shortcut.read()).eventName, 'closed');
    assert.equal(await shortcut.done, 0);
    check('The registered Ctrl+Alt+F12 chord revokes desktop access');
  } else {
    assert(!hotkey.error, hotkey.error);
    await fx('revoke');
    await shortcut.done;
    check('The global shortcut was unavailable and the visible Stop button remained usable');
  }
}

async function main() {
  assert((await window.read()).ready);
  if (mode === 'direct') await direct();
  else await work();
}

async function work() {
  const data = path.join(dir, 'data');
  await mkdir(data);
  report.backendSHA256 = createHash('sha256').update(await readFile(backend)).digest('hex');
  report.runIds = [];
  report.toolCalls = [];
  let scenario = '', gatewayError, approval, issuedOpen, setMode;
  const receipts = new Map();
  const handler = async (req, res) => {
    res.setHeader('content-type', 'application/json');
    const answer = value => res.end(JSON.stringify(value));
    if (req.method === 'GET') return answer({ data: [{ id: 'test-vision' }] });
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const names = (body.tools || []).map(t => t.function.name);
    if (!names.length) return answer({ choices: [{ message: { role: 'assistant', content: 'Fixture summary.' }, finish_reason: 'stop' }] });
    assert(names.includes('windows_computer') && names.includes('windows_computer_observe'));
    // A long Work turn may compact the oldest messages between requests.
    for (const message of body.messages.filter(m => m.role === 'tool')) {
      receipts.set(message.tool_call_id, JSON.parse(message.content));
    }
    const receipt = id => JSON.parse(receipts.get(id).result);
    function choose(id, name, args) {
      report.toolCalls.push({ scenario, id, name });
      answer({ choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [
        { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
      ] }, finish_reason: 'tool_calls' }] });
    }
    const operate = (id, action, args) => choose(id, 'windows_computer', { action, ...args });
    if (scenario === 'resolve' && !receipts.has('ambiguous')) {
      return operate('ambiguous','open',{ app: title.slice(-16) });
    }
    if (!receipts.has('open')) {
      assert(!issuedOpen, 'unexpected repeat of open');
      issuedOpen = true;
      if (scenario === 'manual') {
        approval = fx('approve').catch(e => { gatewayError = e; });
      }
      let appHint=title;
      if (scenario === 'resolve') {
        const ambiguity=receipt('ambiguous');
        assert.equal(ambiguity.error,'window_target_ambiguous');
        assert.equal(receipts.get('ambiguous').metadata.no_side_effects,true);
        assert(ambiguity.matches.some(item=>item.window===title+' overlay'));
        appHint=ambiguity.matches.find(item=>item.window===title).window;
      }
      return operate('open', 'open', { app: appHint });
    }
    await approval;
    if (gatewayError) throw gatewayError;
    for (const [id, value] of receipts) {
      if (!['ambiguous','after-revoke','after-downgrade','blocked-reopen'].includes(id)) assert(!value.error, id + ' ' + value.result);
    }
    const { session } = label(receipt('open'), 'session');
    assert.equal(receipt('open').authorization, scenario==='manual'?'window_picker':'work_full_access');
    const observe = id => choose(id, 'windows_computer_observe', { session });
    const finish = id => choose('finish', 'task_finish', { summary: 'Verified the authorized fixture window', evidenceCallIds: [id] });
    if (!receipts.has('initial')) {
      await fx('indicator');
      await fx('focus');
      return observe('initial');
    }
    const last = [...receipts.keys()].at(-1);
    let modelPng;
    if (last === 'initial' || last === 'after-click') {
      const message = body.messages.find(m => Array.isArray(m.content) && m.content.some(c =>
        c.type === 'text' && c.text.includes('Source call id: ' + last)));
      const url = message?.content.find(c => c.type === 'image_url')?.image_url?.url;
      assert(url?.startsWith('data:image/png;base64,'), 'model did not receive the actual PNG for ' + last);
      modelPng = url.split(',')[1];
      await pixels(label(receipt(last), 'frame'), modelPng);
    }
    if (['task-end','manual','resolve'].includes(scenario)) return finish('initial');
    if (scenario === 'downgrade') {
      if (!receipts.has('after-downgrade')) {
        await setMode('auto');
        return observe('after-downgrade');
      }
      assert.equal(receipt('after-downgrade').error,'no_authorized_session');
      return finish('initial');
    }
    if (scenario === 'vision') {
      if (!receipts.has('press')) {
        const image = path.join(dir,'observation.png'), decision = path.join(dir,'decision.json');
        await writeFile(image, Buffer.from(modelPng,'base64'));
        console.log('Locate the magenta circle in the Work screenshot:', image);
        const until = Date.now() + 75000;
        while (!existsSync(decision) && Date.now() < until) await delay(150);
        const { x, y } = JSON.parse(await readFile(decision, 'utf8'));
        const seen = receipt('initial');
        assert(Number.isInteger(x) && x >= 0 && x < seen.width && Number.isInteger(y) && y >= 0 && y < seen.height);
        report.selectedPixel = { x, y };
        await fx('focus');
        return operate('press', 'click', { session, frame: seen.frame, x, y });
      }
      if (!receipts.has('after-click')) {
        await expectState('pickedCircle', true);
        return observe('after-click');
      }
      if (!receipts.has('release')) {
        await writeFile(path.join(dir,'after.png'), Buffer.from(modelPng,'base64'));
        return operate('release','release',{ session });
      }
      return finish('after-click');
    }
    if (!receipts.has('press')) return operate('press', 'click', { session, frame: receipt('initial').frame, x: 60, y: 37 });
    if (!receipts.has('after-click')) {
      await expectState('count', 1);
      return observe('after-click');
    }
    if (scenario === 'release') {
      if (!receipts.has('release')) return operate('release', 'release', { session });
      assert.equal(receipt('release').released, true);
    } else if (!receipts.has('after-revoke')) {
      await fx('revoke');
    }
    if (!receipts.has('after-revoke')) return observe('after-revoke');
    assert.equal(receipts.get('after-revoke').error, true);
    assert(['no_authorized_session','desktop_stopped_by_user','permission_ended','desktop_response_unconfirmed'].includes(receipt('after-revoke').error));
    if (scenario === 'stop') {
      if (!receipts.has('blocked-reopen')) return operate('blocked-reopen','open',{app:title});
      assert.equal(receipt('blocked-reopen').error,'desktop_stopped_by_user');
    }
    if (scenario === 'release') {
      if (!receipts.has('allowed-reopen')) return operate('allowed-reopen','open',{app:title});
      assert.notEqual(label(receipt('allowed-reopen'),'session').session,session);
    }
    return finish('after-click');
  };
  const server = http.createServer((req, res) => handler(req, res).catch(error => {
    gatewayError = error;
    if (!res.headersSent) res.writeHead(400, {'content-type':'application/json'});
    res.end('{}');
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const runtime = path.resolve(path.dirname(backend), '../runtime');
  const installed = existsSync(path.join(runtime,'node/node.exe'));
  const app = child(backend, ['--data', data, '--ui', ui, '--port', '0',
    '--node', installed ? path.join(runtime, 'node/node.exe') : process.execPath,
    '--plugin-host', path.join(installed ? runtime : path.join(repo,'runtime'), 'plugin-host.mjs')]);
  try {
    const { port } = await app.read();
    const api = async (route, value, method = value ? 'POST' : 'GET') => {
      const response = await fetch('http://127.0.0.1:' + port + route, { method,
        headers: { 'content-type': 'application/json' }, ...(value && { body: JSON.stringify(value) }) });
      const json = await response.json();
      assert(response.ok, route + ' ' + JSON.stringify(json).slice(0,500));
      return json;
    };
    const botId = 'desktop-fixture', providerId = 'local-fixture';
    assert.equal((await api('/api/dimension/cli-sandbox/status')).windowsComputerAvailable, true);
    await api('/api/dimension/bots', { id: botId, name: 'Desktop fixture', mode: 'work' });
    setMode = value => api('/api/dimension/work/settings', { botId, cliEngine: 'builtin', approvalMode: value }, 'PATCH');
    await api('/api/providers', { name: providerId, entry: { kind: 'openai-chat-compat',
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', spec: { model: 'test-vision' },
      secret: { kind: 'literal', value: 'isolated-test' } } });
    await api('/api/providers/' + providerId + '/activate', {});
    const route = { providerId, model: 'test-vision' };
    await api('/api/dimension/work-models', { settings: { enabled: true, routingPreference: 'balanced',
      routes: { simple: route, standard: route, complex: route } } }, 'PUT');
    for (scenario of mode === 'vision' ? ['vision'] : ['ask-gate','cancel-picker','manual','resolve','task-end','downgrade','stop','release']) {
      receipts.clear();
      approval = undefined;
      issuedOpen = false;
      const approvalMode = scenario==='ask-gate'?'ask':['cancel-picker','manual'].includes(scenario)?'auto':'full';
      await setMode(approvalMode);
      if (scenario === 'stop' || scenario === 'release') await fx('reset');
      if (scenario === 'resolve') await fx('cover');
      if (scenario === 'vision') await fx('challenge');
      const run = (await api('/api/dimension/work/runs', { botId, requestId: scenario,
        text: scenario === 'vision' ? '直接做，不用先出计划。看测试窗口截图，点击紫红色圆形，再观察结果。' :
          '直接做，不用先出计划。用 Windows 桌面工具操作测试窗口 '+title+'，并用截图核验。' })).run;
      report.runIds.push(run.id);
      const runPath = '/api/dimension/work/runs/' + run.id;
      const until = Date.now() + 70000;
      let status, cancelled = false;
      while (Date.now() < until) {
        if (gatewayError) throw gatewayError;
        status = await api(runPath);
        if (status.terminal && !status.executing) break;
        if (scenario === 'cancel-picker' && issuedOpen && !cancelled) {
          await fx('picker'); // Wait until the real picker is visible before cancelling the Work run.
          await api(runPath + '/cancel', {});
          cancelled = true;
        }
        if (scenario === 'ask-gate' && issuedOpen && !cancelled) {
          const pending=(await api('/api/dimension/work/pending?botId='+botId)).pending;
          if (pending.some(row=>row.runId===run.id && row.tool==='windows_computer')) {
            await api(runPath+'/cancel',{});
            cancelled=true;
          }
        }
        await delay(100);
      }
      if (gatewayError) throw gatewayError;
      assert.equal(status.status,['ask-gate','cancel-picker'].includes(scenario)?'cancelled':'completed', status.error || JSON.stringify(status).slice(0,480));
      const runDir = path.join(data, 'work-runs/runs', run.id);
      for (const file of await readdir(runDir, { withFileTypes: true, recursive: true })) {
        if (file.isFile() && /\.jsonl?$/.test(file.name)) {
          const durable = await readFile(path.join(file.parentPath, file.name), 'utf8');
          assert(!durable.includes('iVBORw0KGgo') && !durable.includes('data:image/png;base64,'));
        }
      }
      check('Work ' + scenario + ' reached ' + status.status + ' without persisting screenshot bytes');
    }
  } finally {
    app.p.stdin.end('shutdown\n');
    const timeout = setTimeout(() => app.p.kill(), 6000);
    await app.done; clearTimeout(timeout);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

try {
  await main();
  report.status = 'passed';
} catch (err) {
  report.status = 'failed';
  report.error = err.message;
  console.error(err.stack);
  process.exitCode = 1;
} finally {
  for (const p of children) {
    if (p === window.p) p.stdin.end('{"op":"quit"}\n');
    else p.stdin.end();
  }
  const timer = setTimeout(() => { for (const p of children) p.kill(); }, 1500);
  await Promise.all([...children].map(p => once(p, 'close').catch(() => {})));
  clearTimeout(timer);
  await writeFile(path.join(dir,'result.json'), JSON.stringify(report, null, 2));
  console.log('Receipt', path.join(dir,'result.json'));
}
