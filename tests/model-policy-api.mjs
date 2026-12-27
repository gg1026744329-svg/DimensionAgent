import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startNative, until } from './archive-export-api.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  assert(process.argv[i]?.startsWith('--') && process.argv[i + 1]);
  options.set(process.argv[i].slice(2), process.argv[i + 1]);
}
const executable = path.resolve(options.get('executable') ?? path.join(project, 'outputs/build/DImensionagent-native.exe'));
const ui = path.resolve(options.get('ui') ?? path.join(project, 'ui'));
const outputRoot = path.resolve(options.get('output') ?? path.join(project, 'outputs/model-policy-api'));
assert.match(outputRoot, /^L:[\\/]/i);
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(path.join(outputRoot, 'run-')), data = path.join(output, 'data');
await mkdir(path.join(output, 'temp'));
const processes = [], traces = [], tests = [], failures = [];
const fixture = await startFixture();
const bot = 'model-policy-fixture', provider = 'policy-primary';
let app, persisted;
const api = (...args) => app.api(...args);
const runPath = id => '/api/dimension/work/runs/' + encodeURIComponent(id);
const invalidBatches = new Map([
  ['policy_stream_ambiguous', 'Missing index in parallel tool calls'],
  ['policy_stream_renamed', 'Conflicting names'],
  ['policy_missing_name', 'missing function name'],
  ['policy_long_id', 'call ID'],
  ['policy_nonobject_args', 'JSON object'],
  ['policy_many_calls', 'maximum 32'],
  ['policy_batch_bytes', 'maximum 262144'],
  ['policy_stream_eof', 'stream'],
  ['policy_partial_frame', 'stream'],
  ['policy_stream_reset', 'stream'],
]);
const route = model => ({ providerId: provider, model });
const plan = (enabled = true, higher = true) => ({ enabled, routes: {
  simple: route('small'), standard: higher ? route('middle') : null, complex: higher ? route('large') : null,
} });
const setPlan = value => api('/api/dimension/work-models', value, 'PUT');
const upgrades = run => run.events.filter(event => event.routeReason);
const requests = tag => fixture.requests.filter(request => request.tag === tag);
const submit = async tag => (await api('/api/dimension/work/runs', { botId: bot, text: '直接做，不用先出计划：APPTEST:' + tag, requestId: tag })).run;
const contexts = work => ({ chat: 32768, group: 32768, work, complex: work });
// Reconstruct the conservative native input reservation from the actual wire
// request, including tool definitions/results, rather than assuming half a window.
function inputReserve(body, wire) {
  const bytes = value => Buffer.byteLength(value || '', 'utf8');
  let total = 512;
  // Keep schema numbers exactly as received. Parsing and reserializing an exponent
  // in JavaScript changes its byte count and can shift the reservation by a token.
  const lexical = JSON.parse(wire, (_, value, ctx) => typeof value === 'number' ? JSON.rawJSON(ctx.source) : value);
  for (const tool of lexical.tools || []) {
    const value = tool.function;
    total += Math.ceil((bytes(value.name) + bytes(value.description) + bytes(JSON.stringify(value.parameters)) + 32) / 4);
  }
  for (const message of body.messages) {
    assert.equal(typeof message.content, 'string');
    let messageBytes = bytes(message.content) + bytes(message.role) + bytes(message.tool_call_id) + 32;
    for (const call of message.tool_calls || [])
      messageBytes += bytes(call.id) + bytes(call.function.name) + bytes(call.function.arguments) + 32;
    total += Math.ceil(messageBytes / 4);
  }
  return total;
}
async function settled(id, expected = 'completed') {
  const value = await until(async () => {
    const value = await api(runPath(id));
    return ['completed', 'failed', 'cancelled', 'interrupted'].includes(value.status) ? value : false;
  }, 'policy run terminal');
  assert.equal(value.status, expected, JSON.stringify(value));
  return value;
}
function checkedFixtureFile(file) {
  const relative = path.relative(output, file);
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Only inspect this synthetic output');
  return file;
}
async function check(name, fn) {
  const started = Date.now();
  try { await fn(); tests.push({ name, passed: true, milliseconds: Date.now() - started }); console.log('PASS ' + name); }
  catch (error) { tests.push({ name, passed: false, detail: String(error.stack ?? error) }); throw error; }
}
async function startFixture() {
  const sockets = new Set(), errors = [], requests = [], catalogs = [], steps = new Map(), pending = new Map();
  const state = { mode: 'ready', models: ['small', 'middle', 'large'], requests, catalogs, errors, pending };
  const textFor = tag => `SYNTHETIC_POLICY_${tag} 猫🙂\n`;
  const pathFor = tag => `policy/${tag}.txt`;
  const failure = (res, status = 503) => {
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end('{"error":{"message":"synthetic-secret-must-not-leak"}}');
  };
  const tool = (res, tag, step, name, args) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = value => `data: ${JSON.stringify(value)}\n\n`;
    res.end(event({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, type: 'function',
      id: `${tag}-${step}`, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] }) +
      event({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + 'data: [DONE]\n\n');
  };
  const server = http.createServer(async (req, res) => {
    req.on('error', () => {}); res.on('error', () => {});
    try {
      assert.equal(req.headers.authorization, 'Bearer synthetic-policy-key');
      if (req.method === 'GET' && ['/v1/models', '/responses/v1/models'].includes(req.url)) {
        catalogs.push({ url: req.url, mode: state.mode });
        if (state.mode === 'timeout') return;
        if (state.mode === 'unsupported') return failure(res, 404);
        if (state.mode === 'auth') return failure(res, 401);
        if (state.mode === 'redirect') {
          res.writeHead(302, { Location: '/must-not-follow' }); res.end(); return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (state.mode === 'malformed') res.end('{"synthetic-secret-must-not-leak":');
        else if (state.mode === 'oversized') res.end(' '.repeat(1024 * 1024 + 1));
        else res.end(JSON.stringify({ object: 'list', data: state.models.map(id => ({ id, ignored: 'provider-only-metadata' })) }));
        return;
      }
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
      let bytes = '';
      for await (const chunk of req) { bytes += chunk; assert(Buffer.byteLength(bytes) <= 4 * 1024 * 1024); }
      const body = JSON.parse(bytes);
      const tag = body.messages.filter(message => message.role === 'user')
        .map(message => /APPTEST:(policy_[a-z_]+)/.exec(String(message.content))?.[1]).filter(Boolean).at(-1);
      assert(!String(body.messages[0]?.content).startsWith('你负责最后校对。'),'the main route must not rewrite a draft');
      if (!tag || (!body.tools?.length && tag !== 'policy_budget_chat' && !tag.startsWith('policy_json_') && !tag.startsWith('policy_inline_'))) {
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({choices: [{message: {content: 'OK'}, finish_reason: 'stop'}]}));
        return;
      }
      assert(['small', 'middle', 'large'].includes(body.model));
      const step = steps.get(tag) ?? 0; steps.set(tag, step + 1);
      assert(step < 10);
      const results = body.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
      const record = { tag, step, model: body.model, maxTokens: body.max_tokens, inputReserve: inputReserve(body,bytes), artifacts: results.flatMap(result => result.artifacts ?? []) };
      requests.push(record);
      if (tag.startsWith('policy_inline_')) {
        const say = content => {
          res.writeHead(200, {'content-type':'application/json'});
          res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
        };
        if (step === 0) {
          const prompt=body.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
          if (tag.endsWith('facts')) assert(prompt.includes('仅转述可核对的事实'));
          if (tag.endsWith('command') || tag.endsWith('recipient')) assert(prompt.includes('直接写给收件人'));
          else assert(prompt.includes('只交付一句正文'));
          return tool(res,tag,step,'read_file',{scope:'project',path:'inline-notes.txt'});
        }
        assert.equal(results[0].result,'纸本已签收；电子本状态未知。');
        if (tag === 'policy_inline_command') {
          if (step === 1) return tool(res,tag,step,'host_exec',{command:'Get-ChildItem -Name inline-notes.txt'});
          if (step === 2) return say('已核验文件。用户可以复制：纸本签收。');
          if (step === 3) {
            assert.deepEqual(body.tools.map(t=>t.function.name),['task_finish']);
            return tool(res,tag,step,'task_finish',{summary:'已核验文件，纸本签收。',evidenceCallIds:[tag+'-1']});
          }
        }
        if (step === 1) {
          if (tag === 'policy_inline_recipient')
            return tool(res,tag,step,'task_finish',{summary:'已核验文件。用户可复制：纸本签收。',deliveryMode:'complete'});
          return say('已经签收。可以上架。');
        }
        assert.fail('unexpected draft rewrite on the main route');
      }
      if (tag === 'policy_exec_finish') {
        if (step === 0) return tool(res,tag,step,'host_exec',{command:'Write-Output 135',acceptanceCheck:true});
        if (step === 2) {
          assert.deepEqual(body.tools.map(t=>t.function.name),['task_finish']);
          return tool(res,tag,step,'task_finish',{summary:'135',evidenceCallIds:[tag+'-0']});
        }
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content:'135'},finish_reason:'stop'}]}));
        return;
      }
      if (tag === 'policy_plain_finish') return tool(res,tag,step,'task_finish',{summary:'135'});
      if (tag === 'policy_read_finish' || tag === 'policy_read_and_write') {
        if (step === 0) return tool(res,tag,step,'read_file',{scope:'project',path:'line-count.txt'});
        if (step === 1) return tool(res,tag,step,'task_finish',{summary:'只读取了记录。'});
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content:'只读取了记录。'},finish_reason:'stop'}]}));
        return;
      }
      if (tag === 'policy_read_metadata') {
        if (step === 0) return tool(res,tag,step,'read_file',{scope:'project',path:'line-count.txt'});
        const receipt=results.at(-1);
        assert.equal(receipt.result,'甲\r\n\r乙\n尾');
        assert.deepEqual(receipt.metadata,{path:'line-count.txt',scope:'project',wholeFile:true,
          lineCount:4,byteCount:Buffer.byteLength(receipt.result),sha256:createHash('sha256').update('甲\r\n\r乙\n尾').digest('hex')});
        res.writeHead(200, {'content-type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content:'4'},finish_reason:'stop'}]}));
        return;
      }
      if (tag.startsWith('policy_json_')) {
        const say = content => {
          res.writeHead(200, {'content-type':'application/json'});
          res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
        };
        if (tag === 'policy_json_finish') {
          if (step === 0) return tool(res,tag,step,'write_file',{path:pathFor(tag),content:textFor(tag)});
          if (step === 1) return tool(res,tag,step,'verify_file',{path:pathFor(tag),expected:textFor(tag)});
          if (step === 3) assert.deepEqual(body.tools.map(t=>t.function.name),['task_finish']);
          return tool(res,tag,step,'task_finish',{summary:step === 2 ? 'saved' : '{"saved":true}', evidenceCallIds:[tag+'-1']});
        }
        if (tag === 'policy_json_discussion') return say('JSON 是一种数据格式。');
        if (step === 0) return say(tag === 'policy_json_shape' ? '{}' : '[]\n多余说明');
        assert.equal(body.tools?.length ?? 0, 0);
        if (tag === 'policy_json_tool') return tool(res,tag,step,'write_file',{path:pathFor(tag),content:'unexpected'});
        if (tag === 'policy_json_repeat') return say('still malformed');
        return say('[9007199254740993,"007"]');
      }
      if (tag === 'policy_missing_finish' || tag === 'policy_missing_finish_twice') {
        if (step === 0) return tool(res, tag, step, 'write_file', {path:pathFor(tag), content:textFor(tag)});
        if (step === 1) return tool(res, tag, step, 'verify_file', {path:pathFor(tag), expected:textFor(tag)});
        if (step === 3) {
          assert.deepEqual(body.tools.map(t=>t.function.name), ['task_finish']);
          if (tag === 'policy_missing_finish')
            return tool(res, tag, step, 'task_finish', {summary:'文件已保存并核验', evidenceCallIds:[tag+'-1']});
        }
        assert(step === 2 || step === 3);
        res.writeHead(200, {'content-type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content:'文件已保存并核验'},finish_reason:'stop'}]}));
        return;
      }
      if (tag === 'policy_host_preflight') {
        const check = {command:'python acceptance-probe.py', shell:'cmd', acceptanceCheck:true};
        const finish = {summary:'验收完成', evidenceCallIds:[tag + '-2']};
        switch (step) {
          case 0: return tool(res, tag, step, 'host_exec', {...check,cwd:output});
          case 1: return tool(res, tag, step, 'read_file', {scope:'project',path:'acceptance-value.txt'});
          case 2: return tool(res, tag, step, 'write_file', {scope:'project',path:'acceptance-value.txt',content:'fixed'});
          case 3: return tool(res, tag, step, 'task_finish', finish);
          case 4: return tool(res, tag, step, 'host_exec', {...check,cwd:'.'});
          case 5: return tool(res, tag, step, 'task_finish', finish);
        }
      }
      if (tag === 'policy_host_acceptance') {
        const test = { command: 'python acceptance-probe.py', shell: 'cmd', acceptanceCheck: true };
        const finish = { summary: '验收完成', evidenceCallIds: [tag + '-2'] };
        switch (step) {
          case 0: return tool(res, tag, step, 'host_exec', test);
          case 1: return tool(res, tag, step, 'read_file', {scope:'project',path:'acceptance-value.txt'});
          case 2: return tool(res, tag, step, 'write_file', { scope: 'project', path: 'acceptance-value.txt', content: 'fixed' });
          case 3: return tool(res, tag, step, 'host_exec', { command: test.command, shell: 'powershell' });
          case 4: return tool(res, tag, step, 'task_finish', finish);
          case 5:
            assert(results.at(-1).result.includes('unresolved_acceptance_check'));
            return tool(res, tag, step, 'host_exec', test);
          case 6: return tool(res, tag, step, 'task_finish', finish);
        }
      }
      if (tag === 'policy_stream_repeat' && step === 0) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const args = JSON.stringify({ path: pathFor(tag), content: textFor(tag) });
        // Send a repeated, unindexed identity with each Unicode codepoint.
        for (const fragment of args) {
          const call = { type: 'function', id: tag+'-0', function: { name: 'write_file', arguments: fragment } };
          res.write('data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[call]}}]})+'\n\n');
        }
        res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n'+
          'data: {"usage":{"prompt_tokens":1200,"prompt_cache_hit_tokens":1152,"completion_tokens":17}}\n\n'+
          'data: [DONE]\n\n');
        return;
      }
      if (invalidBatches.has(tag) && step === 0) {
        // A valid write at the front makes partial dispatch detectable.
        const call = (i, name = 'write_file', args = '{}') => ({
          id: 'rejected-' + i, type: 'function', function: { name, arguments: args }
        });
        const first = call(0, 'write_file', JSON.stringify({ path: pathFor(tag), content: 'uncommitted' }));
        if (['policy_stream_ambiguous','policy_stream_renamed'].includes(tag)) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const frame = tool_calls => 'data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls}}]})+'\n\n';
          res.write(frame([{index:0,...first},{index:1,...call(1,'list_files')}]));
          res.write(frame(tag==='policy_stream_ambiguous'?[{function:{arguments:''}}]:[{index:1,...call(1,'read_file','')}]));
          res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
          return;
        }
        if (['policy_stream_eof', 'policy_partial_frame', 'policy_stream_reset'].includes(tag)) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const frame = { choices: [{index: 0, delta: { tool_calls: [{ index: 0, ...first }] }, finish_reason: null}] };
          res.write('data: ' + JSON.stringify(frame) + '\n\n');
          if (tag === 'policy_stream_reset') {
            setTimeout(() => res.destroy(), 150);
          } else {
            res.end(tag === 'policy_partial_frame' ? 'data: {"choices":[' : '');
          }
          return;
        }
        let calls = [first];
        switch (tag) {
          case 'policy_missing_name': calls.push(call(1, '')); break;
          case 'policy_long_id': calls.push({ ...call(1), id: 'x'.repeat(257) }); break;
          case 'policy_nonobject_args': calls.push(call(1, 'write_file', '[]')); break;
          case 'policy_many_calls': calls.push(...Array.from({length: 32}, (_, i) => call(i + 1))); break;
          case 'policy_batch_bytes':
            calls.push(...Array.from({length: 5}, (_, i) => call(i + 1, 'write_file', JSON.stringify({ content: 'x'.repeat(53000) }))));
            break;
        }
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({ choices: [{message: {tool_calls: calls}, finish_reason: 'tool_calls'}] }));
        return;
      }
      if (invalidBatches.has(tag) && step === 1) {
        assert.equal(results.length, 0);
        assert(body.messages.some(m => m.role === 'system' && m.content.includes(invalidBatches.get(tag))));
        return tool(res, tag, step, 'write_file', {path: pathFor(tag), content: textFor(tag)});
      }
      if (tag === 'policy_repair_large_file') {
        const part = '测试'.repeat(11000);
        const file = pathFor(tag);
        if (step === 0) return tool(res, tag, step, 'write_file', { path: file, content: part + part });
        if (step === 1) {
          assert(body.messages.some(m => m.role === 'system' && m.content.includes('122880')));
          assert.equal(results.length, 0);
          return tool(res, tag, step, 'write_file', { path: file, content: part + 'INSERT_HERE' });
        }
        if (step === 2) return tool(res, tag, step, 'edit_file', { path: file, target: 'INSERT_HERE', replacement: part });
      }
      if (tag === 'policy_repair_bounded') {
        if (step > 0) assert(body.messages.some(m => m.content.includes(step === 1 ? 'duplicate call ID' : 'JSON error')));
        const calls = step === 0 ? ['{}', '{}'] : ['{'];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { tool_calls: calls.map(args => ({
          id: 'same-id', type: 'function', function: { name: 'write_file', arguments: args }
        })) }, finish_reason: 'tool_calls' }] }));
        return;
      }
      if (tag === 'policy_large_text' && step === 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ index: 0, message: {
          content: 'x'.repeat(300000), reasoning_content: 't'.repeat(160000),
          tool_calls: [{ type: 'function', id: `${tag}-${step}`, function: { name: 'write_file',
            arguments: JSON.stringify({ path: pathFor(tag), content: textFor(tag) }) } }],
        }, finish_reason: 'tool_calls' }] }));
        return;
      }
      if (tag === 'policy_budget_chat') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ index: 0, message: { content: 'Synthetic Chat budget response' }, finish_reason: 'stop' }] }));
        return;
      }
      if ((tag === 'policy_output_recover' && step === 1) || (tag === 'policy_output_bounded' && step >= 1)) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'PARTIAL_MUST_NOT_COMPLETE',
          tool_calls: [{ index: 0, id: 'never-execute-partial', type: 'function', function: { name: 'write_file', arguments: '{' } }] }, finish_reason: 'length' }] }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      if (tag === 'policy_cancel') { pending.set(tag, { release: () => failure(res), record }); return; }
      if (['policy_no_higher', 'policy_disabled', 'policy_bounded'].includes(tag)) return failure(res);
      if (tag === 'policy_frozen' && step === 1) { pending.set(tag, { release: () => failure(res), record }); return; }
      if (step === 0) return tool(res, tag, step, 'write_file', {
        path: tag === 'policy_uncertain' ? '../must-not-write.txt' : pathFor(tag), content: textFor(tag),
      });
      if (tag === 'policy_output_recover' && step === 2)
        return tool(res, tag, step, 'write_file', { path: pathFor(tag), content: textFor(tag) });
      if (tag === 'policy_auth' && step === 1) return failure(res, 401);
      if (['policy_transient', 'policy_uncertain'].includes(tag) && step === 1) return failure(res);
      if (tag === 'policy_difficulty' && step <= 2)
        return tool(res, tag, step, 'task_finish', { summary: 'Invalid synthetic claim', artifacts: ['missing'], verification: 'invented' });
      const repeat = tag === 'policy_difficulty' ? 3 : 2;
      if (['policy_transient', 'policy_frozen', 'policy_difficulty'].includes(tag) && step === repeat) {
        assert.equal(body.model, 'middle', 'Must use the frozen configured higher route');
        assert(record.artifacts.length, 'Higher model must receive the original successful receipt');
        return tool(res, tag, step, 'write_file', { path: pathFor(tag), content: textFor(tag) });
      }
      const verified = results.findLast(result => !result.error && result.verification);
      if (verified) return tool(res, tag, step, 'task_finish', {
        summary: 'Verified synthetic routing delivery', artifacts: verified.artifacts, verification: verified.verification,
      });
      return tool(res, tag, step, 'verify_file', { path: pathFor(tag), expected: textFor(tag) });
    } catch (error) {
      errors.push(String(error.stack ?? error).replaceAll('synthetic-policy-key', '[redacted]'));
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      if (!res.destroyed) res.end('{"error":{"message":"Synthetic policy fixture assertion failed"}}');
    }
  });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => {}); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(state, { base: `http://127.0.0.1:${server.address().port}`, textFor,
    async close() { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } });
}

try {
  app = await startNative({ label: 'policy-first', executable, ui, data, output, processes, traces });
  await check('provision isolated providers and configured routes without catalog network calls', async () => {
    await api('/api/dimension/bots', { id: bot, name: 'Synthetic model policy', mode: 'work' });
    for (const [name, kind, baseUrl] of [[provider, 'openai-chat-compat', fixture.base + '/v1'],
      ['policy-responses', 'openai-responses-compat', fixture.base + '/responses/v1/responses']])
      await api('/api/providers', { name, entry: { kind, baseUrl, spec: { model: 'small', contextWindow: 1048576 } }, secretValue: 'synthetic-policy-key' });
    await api('/api/dimension/bots/' + bot + '/activate', {});
    await api('/api/dimension/work/settings', { botId: bot, cliEngine: 'builtin', workspaceMode: 'windows_native', projectCwd: output, approvalMode: 'full' }, 'PATCH');
    const contextView = await api('/api/dimension/context-limits');
    assert.equal(contextView.limits.chat, 32768);
    assert.equal(contextView.limits.group, 32768);
    assert.equal(Object.hasOwn(contextView.limits, 'work'), false);
    assert.equal(Object.hasOwn(contextView.limits, 'complex'), false);
    assert.equal(contextView.workPolicy?.customizable, true);
    assert.equal(contextView.workPolicy?.mode, 'per-api-model');
    await api('/api/dimension/context-limits', { limits: contexts(1048576) }, 'PUT');
    await setPlan(plan());
    const before = fixture.catalogs.length;
    const view = await api('/api/dimension/work-models');
    assert.equal(fixture.catalogs.length, before);
    assert(view.models.some(model => model.providerId === provider && model.model === 'small'));
  });
  await check('per-model window bounds the actual Work request', async () => {
    const endpoint = '/api/dimension/context-limits';
    const edit = tokens => api(endpoint, { modelChanges: [{ providerId: provider, model: 'small', tokens }] }, 'PUT');
    await setPlan({ enabled: true, routes: { simple: route('small'), standard: route('small'), complex: route('small') } });
    try {
      await edit(65536);
      const tag = 'policy_budget_model_override';
      await settled((await submit(tag)).id);
      const calls = requests(tag);
      assert(calls.length > 0);
      assert(calls.every(r => r.maxTokens <= 32768 && r.maxTokens + r.inputReserve <= 65536));
    } finally {
      await edit(null);
      await setPlan(plan());
    }
  });
  await check('real GET catalogs refresh, support response endpoint bases, and retain manual selections', async () => {
    await setPlan({ ...plan(), routes: { ...plan().routes, complex: route('manual-special') } });
    const settings = (await api('/api/dimension/work-models')).settings;
    const direct = await api('/api/providers/' + provider + '/models', {});
    assert.equal(direct.catalog.status, 'ready'); assert(direct.models.includes('middle'));
    assert(direct.models.includes('manual-special'));
    fixture.models.push('newly-discovered');
    const refreshed = await api('/api/dimension/work-models?refresh=1');
    assert(refreshed.models.some(model => model.model === 'newly-discovered'));
    assert(fixture.catalogs.some(request => request.url === '/responses/v1/models'));
    assert.deepEqual(refreshed.settings, settings);
    assert.equal((await api('/api/providers/' + provider)).entry.spec.model, 'small');
    await setPlan(plan());
  });
  await check('unsupported, authentication, malformed, oversized, redirect and timeout preserve catalog', async () => {
    for (const mode of ['unsupported', 'auth', 'malformed', 'oversized', 'redirect', 'timeout']) {
      fixture.mode = mode;
      const before = Date.now();
      const result = await api('/api/providers/' + provider + '/models', {});
      assert.equal(result.catalog.status, mode === 'unsupported' ? 'unsupported' : 'error');
      assert(result.models.includes('newly-discovered') && result.models.includes('small'));
      assert(!JSON.stringify(result).includes('synthetic-secret-must-not-leak'));
      assert(Date.now() - before < 12000, 'Catalog request must stay bounded');
    }
    fixture.mode = 'ready';
  });
  await check('Failed Windows acceptance requires a fresh successful run of that command', async () => {
    await writeFile(path.join(output, 'acceptance-value.txt'), 'broken');
    await writeFile(path.join(output, 'acceptance-probe.py'), "from pathlib import Path\np = Path('acceptance-log.txt')\nwith p.open('a') as f: f.write('run\\n')\nraise SystemExit(0 if Path('acceptance-value.txt').read_text() == 'fixed' else 1)\n");
    const tag = 'policy_host_acceptance';
    const done = await settled((await submit(tag)).id);
    assert.equal(requests(tag).length, 7);
    assert.deepEqual((await readFile(path.join(output, 'acceptance-log.txt'), 'utf8')).trim().split(/\r?\n/), ['run', 'run', 'run']);
    assert.equal(await readFile(path.join(output, 'acceptance-value.txt'), 'utf8'), 'fixed');
    const snapshot = JSON.parse(await readFile(path.join(data, 'work-runs/runs', done.id, 'snapshot.json'), 'utf8'));
    assert.deepEqual(snapshot.tools.map(t => t.execution.error), [true, false, false, false, true, false, false]);
  });
  await check('Rejected working directory requires a fresh executed check and permits a corrected directory', async () => {
    await writeFile(path.join(output,'acceptance-value.txt'),'broken');
    const tag='policy_host_preflight';
    const done=await settled((await submit(tag)).id);
    const state=JSON.parse(await readFile(path.join(data,'work-runs/runs',done.id,'snapshot.json'),'utf8'));
    assert.deepEqual(state.tools.map(t=>t.execution.error),[true,false,false,true,false,false]);
    assert.equal(state.tools[0].state,'finished');
    assert.equal(state.tools[0].execution.metadata.commandNotStarted,true);
    assert.match(state.tools[3].execution.result,/did not start/);
    assert.equal(JSON.parse(state.tools[4].execution.result).exitCode,0);
  });
  await check('ordinary work stays on initial model with real verified output', async () => {
    const tag = 'policy_normal', run = await submit(tag), done = await settled(run.id);
    assert.equal(upgrades(done).length, 0);
    assert(requests(tag).every(request => request.model === 'small'));
    assert(requests(tag).every(request => request.maxTokens === 256000));
    assert.equal(await readFile(checkedFixtureFile(done.artifacts[0]), 'utf8'), fixture.textFor(tag));
  });
  await check('Verified work gets one finish-only retry after a text reply', async () => {
    for (const [tag, status] of [['policy_missing_finish','completed'], ['policy_missing_finish_twice','failed']]) {
      const done = await settled((await submit(tag)).id, status);
      assert.equal(requests(tag).length, 4);
      const snapshot = JSON.parse(await readFile(path.join(data,'work-runs/runs',done.id,'snapshot.json'),'utf8'));
      assert.deepEqual(snapshot.tools.map(t=>t.call.name), status === 'completed'
        ? ['write_file','verify_file','task_finish'] : ['write_file','verify_file']);
    }
  });
  await check('Machine-readable replies verify the whole value and retry without replaying work', async () => {
    for (const tag of ['policy_json_text','policy_json_shape','policy_json_repeat','policy_json_tool',
                       'policy_json_finish','policy_json_discussion']) {
      const writing = tag === 'policy_json_finish', prose = tag === 'policy_json_discussion';
      const prompt = prose ? '解释 JSON 对象和数组的区别。' :
        writing ? '写一个文件，只返回 JSON 对象。' : '告诉我结果，只返回 JSON 数组。';
      const {run} = await api('/api/dimension/work/runs',{botId:bot,text:prompt+' APPTEST:'+tag,requestId:tag});
      const blocked = tag === 'policy_json_repeat' || tag === 'policy_json_tool';
      const done = await settled(run.id, blocked ? 'interrupted' : 'completed');
      const state = JSON.parse(await readFile(path.join(data,'work-runs/runs',run.id,'snapshot.json'),'utf8'));
      assert.equal(requests(tag).length, writing ? 4 : prose ? 1 : 2);
      assert.deepEqual(state.tools.map(t=>t.call.name), writing ? ['write_file','verify_file','task_finish','task_finish'] : []);
      if (blocked) { assert.match(done.error,/invalid_json_reply/); assert.equal(state.response,''); }
      else assert.equal(state.response,writing ? '{"saved":true}' : prose ? 'JSON 是一种数据格式。' : '[9007199254740993,"007"]');
    }
  });
  await check('Read receipts expose measured line and byte counts alongside unchanged source text', async () => {
    await writeFile(path.join(output,'line-count.txt'),'甲\r\n\r乙\n尾');
    const {run} = await api('/api/dimension/work/runs',{botId:bot,text:'读取文件并告诉我行数。APPTEST:policy_read_metadata',
      requestId:'policy_read_metadata'});
    await settled(run.id);
    assert.equal(requests('policy_read_metadata').length,2);
  });
  await check('Read-only evidence can finish a research question but cannot discharge a separate write request', async () => {
    for (const tag of ['policy_read_finish','policy_read_and_write']) {
      const needsWrite = tag === 'policy_read_and_write';
      const text = '只看日志，能确认软件写入了记录吗？' + (needsWrite ? '然后生成 report.txt。' : '') + ' APPTEST:' + tag;
      const {run} = await api('/api/dimension/work/runs',{botId:bot,text,requestId:tag});
      await settled(run.id, needsWrite ? 'failed' : 'completed');
      const state = JSON.parse(await readFile(path.join(data,'work-runs/runs',run.id,'snapshot.json'),'utf8'));
      assert.deepEqual(state.tools.map(t=>t.call.name),['read_file','task_finish']);
      assert.equal(state.tools[1].execution.error,needsWrite);
    }
  });
  await check('Pure questions can return a summary-only answer with no action receipt', async () => {
    const {run} = await api('/api/dimension/work/runs',{botId:bot,text:'What is 2 hours and 15 minutes in minutes? APPTEST:policy_plain_finish',requestId:'plain-finish'});
    const result = await settled(run.id);
    assert.equal(result.response,'135');
    assert.equal(requests('policy_plain_finish').length,1);
  });
  await check('A successful command verification can supply a missing finish without re-execution', async () => {
    const {id}=await submit('policy_exec_finish');
    await settled(id);
    const state=JSON.parse(await readFile(path.join(data,'work-runs/runs',id,'snapshot.json'),'utf8'));
    assert.deepEqual(state.tools.map(t=>t.call.name),['host_exec','task_finish']);
    assert.equal(state.response,'135');
  });
  await check('Inline writing constraints reach the original generation and presentation never changes its transcript', async () => {
    await writeFile(path.join(output,'inline-notes.txt'),'纸本已签收；电子本状态未知。');
    for (const [tag,prompt] of [['policy_inline_sentence','请读 inline-notes.txt，用一句话告诉我签收情况。'],
                                ['policy_inline_facts','读 inline-notes.txt，只依据原记录用一句话告诉我签收情况。'],
                                ['policy_inline_command','读 inline-notes.txt，拟一段可直接发送的答复。'],
                                ['policy_inline_recipient','读 inline-notes.txt，写可直接发送的答复。']]) {
      const {run} = await api('/api/dimension/work/runs',{botId:bot,text:prompt+' APPTEST:'+tag,requestId:tag});
      const done=await settled(run.id);
      const raw=tag.endsWith('recipient')?'已核验文件。用户可复制：纸本签收。':
        tag.endsWith('command')?'已核验文件，纸本签收。':'已经签收。可以上架。';
      assert.equal(done.response,raw);
      assert.equal(requests(tag).length,tag.endsWith('command')?4:2);
      const state=JSON.parse(await readFile(path.join(data,'work-runs/runs',run.id,'snapshot.json'),'utf8'));
      assert.equal(state.response,raw);
      assert.deepEqual(state.tools.map(t=>t.call.name),tag.endsWith('command') ? ['read_file','host_exec','task_finish'] :
        tag.endsWith('recipient') ? ['read_file','task_finish'] : ['read_file']);
    }
  });
  await check('transient model failure upgrades once and reuses successful side-effect receipt', async () => {
    const tag = 'policy_transient', run = await submit(tag), done = await settled(run.id);
    assert.equal(upgrades(done).length, 1); assert.equal(upgrades(done)[0].routeReason, 'model_http_503');
    assert.deepEqual(requests(tag).map(request => request.model), ['small', 'small', 'middle', 'middle']);
    const native = JSON.parse(await readFile(path.join(data, 'work-runs/runs', run.id, 'snapshot.json'), 'utf8'));
    const writes = native.tools.filter(tool => tool.call.name === 'write_file');
    assert.equal(writes.length, 2); assert(writes.every(tool => tool.state === 'finished' && !tool.execution.error));
    assert.equal(await readFile(checkedFixtureFile(done.artifacts[0]), 'utf8'), fixture.textFor(tag));
    persisted = run.id;
  });
  await check('attempt freezes higher route while settings change and repeated write preserves mtime', async () => {
    const tag = 'policy_frozen', run = await submit(tag);
    const hold = await until(() => fixture.pending.get(tag), 'model failure hold after first actual write');
    const file = checkedFixtureFile(hold.record.artifacts[0]), before = await stat(file);
    await setPlan({ ...plan(), routes: { ...plan().routes, standard: route('large') } });
    hold.release();
    const done = await settled(run.id);
    assert.equal(upgrades(done)[0].modelRoute.model, 'middle');
    assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
    assert.equal(await readFile(file, 'utf8'), fixture.textFor(tag));
    await setPlan(plan());
  });
  await check('two failed completion checks trigger one configured upgrade', async () => {
    const tag = 'policy_difficulty', run = await submit(tag), done = await settled(run.id);
    assert.equal(upgrades(done).length, 1); assert.equal(upgrades(done)[0].routeReason, 'verification_failed');
    assert.deepEqual(requests(tag).map(request => request.model), ['small', 'small', 'small', 'middle', 'middle']);
  });
  await check('no higher route, disabled routing, auth and uncertain effects do not upgrade', async () => {
    for (const tag of ['policy_no_higher', 'policy_disabled', 'policy_auth', 'policy_uncertain']) {
      await setPlan(tag === 'policy_no_higher' ? plan(true, false) : tag === 'policy_disabled' ? plan(false) : plan());
      const run = await submit(tag), done = await settled(run.id, 'failed');
      assert.equal(upgrades(done).length, 0); assert(requests(tag).every(request => request.model === 'small'));
    }
    await setPlan(plan());
  });
  await check('persistent provider failure permits at most two forward switches', async () => {
    const tag = 'policy_bounded', run = await submit(tag), done = await settled(run.id, 'failed');
    assert.equal(upgrades(done).length, 2);
    assert.deepEqual(requests(tag).map(request => request.model), ['small', 'middle', 'large']);
  });
  await check('stop cancels the model request without switching routes', async () => {
    const tag = 'policy_cancel', run = await submit(tag);
    const hold = await until(() => fixture.pending.get(tag), 'model cancellation hold');
    await api(runPath(run.id) + '/cancel', {});
    const done = await settled(run.id, 'cancelled'); hold.release();
    assert.equal(upgrades(done).length, 0); assert.equal(requests(tag).length, 1);
  });
  await check('Work output-limit recovery discards partial tools and retries within one unchanged budget', async () => {
    await setPlan(plan());
    const tag = 'policy_output_recover', run = await submit(tag), done = await settled(run.id);
    assert.equal(upgrades(done).length, 0);
    assert.equal(requests(tag).length, 4);
    assert(requests(tag).every(request => request.model === 'small' && request.maxTokens === 256000));
    const native = JSON.parse(await readFile(path.join(data, 'work-runs/runs', run.id, 'snapshot.json'), 'utf8'));
    assert(!native.messages.some(message => String(message.content).includes('PARTIAL_MUST_NOT_COMPLETE')));
    assert(!native.tools.some(tool => tool.call.id === 'never-execute-partial'));
    const writes = native.tools.filter(tool => tool.call.name === 'write_file');
    assert.equal(writes.length, 2); assert(writes.every(tool => tool.state === 'finished' && !tool.execution.error));
    assert.equal(await readFile(checkedFixtureFile(done.artifacts[0]), 'utf8'), fixture.textFor(tag));
  });
  await check('Oversized UTF-8 write recovers through native write and edit tools with exact file contents', async () => {
    const tag = 'policy_repair_large_file', done = await settled((await submit(tag)).id);
    assert.equal(requests(tag).length, 4);
    assert.equal(await readFile(checkedFixtureFile(done.artifacts[0]), 'utf8'), '测试'.repeat(22000));
  });
  await check('Duplicate IDs and malformed JSON reject the whole batch and stop after two repairs', async () => {
    const tag = 'policy_repair_bounded', done = await settled((await submit(tag)).id, 'interrupted');
    assert.equal(requests(tag).length, 3);
    assert.match(done.error, /JSON error/);
    const native = JSON.parse(await readFile(path.join(data, 'work-runs/runs', done.id, 'snapshot.json'), 'utf8'));
    assert.equal(native.tools.length, 0);
  });
  await check('Repeated output truncation pauses for explicit continuation instead of failing or looping', async () => {
    const tag = 'policy_output_bounded', run = await submit(tag), done = await settled(run.id, 'interrupted');
    assert.equal(requests(tag).length, 3); assert.equal(upgrades(done).length, 0);
    assert.match(done.error, /model_output_limit_reached/);
    const native = JSON.parse(await readFile(path.join(data, 'work-runs/runs', run.id, 'snapshot.json'), 'utf8'));
    assert.equal(native.tools.length, 1); assert.equal(native.tools[0].state, 'finished');
    assert.equal(await readFile(checkedFixtureFile(native.tools[0].execution.artifacts[0]), 'utf8'), fixture.textFor(tag));
  });
  await check('Repeated tool headers and separate usage trailer write the file exactly once', async () => {
    const tag = 'policy_stream_repeat', done = await settled((await submit(tag)).id);
    const snapshot = JSON.parse(await readFile(path.join(data,'work-runs/runs',done.id,'snapshot.json'),'utf8'));
    assert.deepEqual(snapshot.tools.map(t=>t.call.name),['write_file','task_finish']);
    assert.equal(snapshot.tools[0].call.id,tag+'-0');
    assert.equal(requests(tag).length,2);
    assert.equal(await readFile(checkedFixtureFile(done.artifacts[0]),'utf8'),fixture.textFor(tag));
  });
  for (const tag of invalidBatches.keys()) {
    await check(tag + ' rejects the entire batch and completes on a corrected reply', async () => {
      const done = await settled((await submit(tag)).id);
      const snapshot = JSON.parse(await readFile(path.join(data, 'work-runs/runs', done.id, 'snapshot.json'), 'utf8'));
      assert.deepEqual(snapshot.tools.map(t => t.call.name), ['write_file', 'task_finish']);
      assert(snapshot.tools.every(t => t.state === 'finished' && !t.execution.error && !t.call.id.startsWith('rejected-')));
      assert.equal(requests(tag).length, 3);
      assert.equal(await readFile(checkedFixtureFile(done.artifacts[0]), 'utf8'), fixture.textFor(tag));
    });
  }
  await check('A 300000-byte model body and 160000-byte thinking chunk complete through the real model parser', async () => {
    const tag = 'policy_large_text', run = await submit(tag), done = await settled(run.id);
    const native = JSON.parse(await readFile(path.join(data, 'work-runs/runs', run.id, 'snapshot.json'), 'utf8'));
    assert(native.messages.some(message => message.role === 'assistant' && message.content.length === 300000));
    assert.equal(await readFile(checkedFixtureFile(done.artifacts[0]), 'utf8'), fixture.textFor(tag));
    assert(requests(tag).every(request => request.maxTokens === 256000));
  });
  await check('Work defaults to 256000 when context fits; explicit and saved context ceilings reserve actual input; Chat stays 4096', async () => {
    const configure = spec => api('/api/providers', { name: provider, entry: { kind: 'openai-chat-compat', baseUrl: fixture.base + '/v1', spec: { model: 'small', ...spec } }, secretValue: 'synthetic-policy-key' });
    await configure({ maxTokens: 1700 });
    const explicit = 'policy_budget_explicit'; await settled((await submit(explicit)).id);
    assert(requests(explicit).every(request => request.maxTokens === 1700));
    await configure({ maxTokens: 30000, contextWindow: 32768 });
    const bounded = 'policy_budget_context'; await settled((await submit(bounded)).id);
    assert(requests(bounded).every(request => request.maxTokens === Math.min(30000, 32768 - request.inputReserve)));
    await configure({ contextWindow: 1048576 });
    // Updating Chat context limits must NOT override or shrink Work model capability window
    await api('/api/dimension/context-limits', { limits: { chat: 16384, group: 24576, work: 32768, complex: 32768 } }, 'PUT');
    const afterChatCustom = await api('/api/dimension/context-limits');
    assert.deepEqual(afterChatCustom.limits, { chat: 16384, group: 24576 });
    const unaffected = 'policy_budget_user_context'; await settled((await submit(unaffected)).id);
    assert(requests(unaffected).every(request => request.maxTokens === 256000));
    // Model-declared contextWindow strictly governs Work budget
    await configure({ contextWindow: 65536 });
    const modelBounded = 'policy_budget_saved_default'; await settled((await submit(modelBounded)).id);
    assert(requests(modelBounded).every(request => request.maxTokens === Math.min(32768, 65536 - request.inputReserve) && request.maxTokens < 256000));
    assert.equal(Object.hasOwn((await api('/api/providers/' + provider)).entry.spec, 'maxTokens'), false);
    await api('/api/dimension/bots/' + bot + '/roster', { mode: 'chat', present: true }, 'PATCH');
    const frames = [], socket = new WebSocket(app.origin.replace('http:', 'ws:') + '/ws/providers/world:console/panels/chat');
    socket.addEventListener('message', event => frames.push(JSON.parse(event.data)));
    try {
      await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
      socket.send(JSON.stringify({ type: 'hello', botId: bot }));
      socket.send(JSON.stringify({ type: 'msg', botId: bot, text: 'APPTEST:policy_budget_chat', requestId: 'budget-chat' }));
      await until(() => frames.some(frame => frame.text === 'Synthetic Chat budget response'), 'Chat budget response');
      assert.equal(requests('policy_budget_chat').length, 1);
      assert.equal(requests('policy_budget_chat')[0].maxTokens, 4096);
    } finally { socket.close(); }
  });
  await check('An unselected provider with the same URL/model cannot lower the chosen Work route window', async () => {
    await api('/api/dimension/context-limits', { limits: contexts(1048576) }, 'PUT');
    await api('/api/providers', { name: provider, entry: { kind: 'openai-chat-compat', baseUrl: fixture.base + '/v1', spec: { model: 'small', maxTokens: 30000, contextWindow: 32768 } }, secretValue: 'synthetic-policy-key' });
    await api('/api/providers', { name: 'policy-unselected-small-window', entry: { kind: 'openai-responses-compat', baseUrl: fixture.base + '/v1', spec: { model: 'small', contextWindow: 8192 } }, secretValue: 'synthetic-policy-key' });
    await setPlan(plan());
    const tag = 'policy_selected_window'; await settled((await submit(tag)).id);
    assert(requests(tag).every(request => request.maxTokens === Math.min(30000, 32768 - request.inputReserve)));
    assert(requests(tag).every(request => request.maxTokens > 8192));
  });
  await check('restart preserves model-switch audit without new model calls', async () => {
    const count = fixture.requests.length;
    await app.stop();
    app = await startNative({ label: 'policy-restarted', executable, ui, data, output, processes, traces });
    const restored = await api(runPath(persisted));
    assert.equal(restored.status, 'completed'); assert.equal(upgrades(restored).length, 1);
    assert.equal(upgrades(restored)[0].routeReason, 'model_http_503');
    assert.equal(fixture.requests.length, count);
  });
  await check('A project enclosing the client retains project files without capturing private state or other checkpoints', async () => {
    const store = path.join(data, 'work-checkpoints'), files = [];
    for (const entry of await readdir(store,{withFileTypes:true})) {
      if (!entry.isDirectory()) continue;
      const history = JSON.parse(await readFile(path.join(store,entry.name,'index.json'),'utf8'));
      for (const cp of history.checkpoints) {
        if (cp.workspaceRoot && path.resolve(cp.workspaceRoot) === output) files.push(...cp.files);
      }
    }
    assert(files.includes('acceptance-value.txt'),'the enclosing project still has useful snapshots');
    assert(!files.some(name=>/^data(?:\/|$)/i.test(name)),'private state leaked into workspace history');
  });
} catch (error) { failures.push(String(error.stack ?? error)); process.exitCode = 1; }
finally {
  for (const entry of processes) {
    try { await entry.stop(); } catch (error) { failures.push(String(error.stack ?? error)); process.exitCode = 1; }
    await writeFile(path.join(output, entry.label + '.log'), entry.stdout + '\nSTDERR\n' + entry.stderr);
  }
  await fixture.close();
  if (fixture.errors.length) { failures.push(...fixture.errors); process.exitCode = 1; }
  const report = { passed: tests.filter(test => test.passed).length, failed: failures.length, tests, failures, output, data,
    traces, catalogs: fixture.catalogs, modelRequests: fixture.requests,
    scope: 'L: synthetic files and child native server with IPv4 loopback fake model/catalog only; no real accounts, external services, host applications or WSL.' };
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: report.passed, failed: report.failed, output }));
}
