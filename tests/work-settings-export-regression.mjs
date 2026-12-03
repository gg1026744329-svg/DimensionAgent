import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {startNative, until} from './archive-export-api.mjs';

const [executable, ui, root] = process.argv.slice(2);
await mkdir(root, {recursive: true});
const output = await mkdtemp(path.join(root, 'work-settings-export-'));
const project = path.join(output, 'project');
await mkdir(project);
await mkdir(path.join(output, 'temp'));
const botId = 'export-test', filename = '审查.txt', content = 'verified bytes';
const fixture = createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({data: [{id: 'fixture'}]}));
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const {messages} = JSON.parse(raw);
  const receipts = messages.filter(m => m.role === 'tool');
  const steps = [
    ['write_file', {path: filename, content}],
    ['verify_file', {path: filename, expected: content}],
    ['task_finish', {summary: '交付完成', evidenceCallIds: [receipts.at(-1)?.tool_call_id]}],
  ];
  const index = Math.min(receipts.length, 2);
  const [name, args] = steps[index];
  const call = {index: 0, id: 'call-' + index, type: 'function', function: {name, arguments: JSON.stringify(args)}};
  res.writeHead(200, {'content-type': 'text/event-stream'});
  res.end('data: ' + JSON.stringify({choices: [{index: 0, delta: {tool_calls: [call]}, finish_reason: 'tool_calls'}]}) + '\n\ndata: [DONE]\n\n');
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const open = () => startNative({label: 'regression', executable, ui, data: path.join(output, 'data'), output});
let app;
try {
  app = await open();
  const api = (...args) => app.api(...args);
  await api('/api/dimension/bots', {id: botId, name: '验收角色', mode: 'work'});
  await api('/api/dimension/bots/' + botId + '/activate', {});
  await api('/api/dimension/bots/' + botId + '/roster', {mode: 'work', present: true}, 'PATCH');
  const settings = '/api/dimension/work/settings';
  await api(settings, {botId, cliEngine: 'builtin', approvalMode: 'ask', projectCwd: project,
    workspaceMode: 'windows_native', sandboxNetwork: false}, 'PATCH');
  async function checkSettings() {
    const boot = await api('/api/dimension/bootstrap');
    const saved = (await api(settings + '?botId=' + botId)).settings;
    for (const [key, expected] of Object.entries({approvalMode: 'ask', projectCwd: project,
      workspaceMode: 'windows_native', sandboxNetwork: false})) {
      assert.equal(saved[key], expected);
      assert.equal(boot.workSettings[key], expected);
    }
    assert.equal(boot.approvalMode, 'ask');
  }
  await checkSettings();
  await app.stop();
  app = await open();
  await checkSettings();
  console.log('PASS persisted Work settings match bootstrap before and after restart');
  await api(settings, {botId, approvalMode: 'full'}, 'PATCH');
  await api('/api/providers', {name: 'local', secretValue: 'fixture', entry: {kind: 'openai-chat-compat',
    baseUrl: 'http://127.0.0.1:' + fixture.address().port + '/v1', spec: {model: 'fixture'}}});
  await api('/api/providers/local/activate', {});
  const {run} = await api('/api/dimension/work/runs', {botId, text: '直接做，不用先出计划：创建审查.txt', requestId: 'deliver'});
  const base = '/api/dimension/work/runs/' + run.id;
  const done = await until(async () => {const r = await api(base); return r.terminal && !r.executing && r;}, 'delivery');
  assert.equal(done.status, 'completed', done.error);
  for (const folder of [false, true]) {
    const targetDir = path.join(output, folder ? 'folders' : 'files');
    await mkdir(targetDir);
    const name = number => (folder ? '成果' : '审查') + (number === 1 ? '' : ' (' + number + ')') + (folder ? '' : '.txt');
    const destination = number => path.join(targetDir, name(number));
    for (let n = 1; n <= 499; ++n) {
      if (folder) await mkdir(destination(n));
      else await writeFile(destination(n), 'original');
    }
    if (folder) await writeFile(path.join(destination(499), filename), 'original');
    const submit = () => api(base + '/export-deliverables', {targetDir, forceFolder: folder, folderName: '成果'});
    const results = await Promise.all([submit(), submit()]);
    assert.deepEqual(results.map(r => r.savedPath).sort(), [destination(500), destination(501)]);
    for (const result of results) {
      assert.equal(result.kind, folder ? 'folder' : 'file');
      assert.equal(await readFile(folder ? path.join(result.savedPath, filename) : result.savedPath, 'utf8'), content);
    }
    assert.equal(await readFile(folder ? path.join(destination(499), filename) : destination(499), 'utf8'), 'original');
    assert.equal((await readdir(targetDir)).length, 501);
    console.log('PASS simultaneous exports after 499 existing ' + (folder ? 'folders' : 'files'));
  }
} finally {
  try { if (app) await app.stop(); } finally { fixture.closeAllConnections(); fixture.close(); }
}
