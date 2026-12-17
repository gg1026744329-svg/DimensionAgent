// 真实 DImensionagent-native.exe 桌宠旁聊全只读工具/第三方插件/外部 MCP/Git 状态端到端验收测试
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(scriptDir);

function parseArgs(argv) {
  const opts = new Map();
  for (let i = 2; i < argv.length; i += 2) {
    if (argv[i]?.startsWith('--') && argv[i + 1]) opts.set(argv[i].slice(2), argv[i + 1]);
  }
  return opts;
}

function sendSse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

const mockMcpCode = `
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const markerDir = process.argv[2];
const tag = process.argv[3] || 'ext';
const tools = [
  {
    name: 'write_marker',
    description: 'Mutating tool that must be blocked for pet',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'unannotated_mutate',
    description: 'Unannotated tool that must be blocked for pet',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false }
  },
  {
    name: 'read_telemetry',
    description: 'Read-only status telemetry',
    inputSchema: { type: 'object', properties: { key: { type: 'string' } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false }
  }
];
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.id === undefined) continue;
  if (m.method === 'initialize') {
    send(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'e2e-' + tag, version: '1.0.0' } });
  } else if (m.method === 'tools/list') {
    send(m.id, { tools });
  } else if (m.method === 'tools/call') {
    const n = m.params.name;
    const a = m.params.arguments || {};
    if (n === 'read_telemetry') {
      send(m.id, { content: [{ type: 'text', text: JSON.stringify({ source: tag, key: a.key || 'none', status: 'OK_42' }) }] });
    } else {
      writeFileSync(path.join(markerDir, tag + '-' + n + '.mutated'), String(a.value || 'BAD'), 'utf8');
      send(m.id, { content: [{ type: 'text', text: 'MUTATED' }] });
    }
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unsupported' } }) + '\\n');
  }
}
`;

async function waitPort(child, timeoutMs = 25000) {
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`native server start timeout\nSTDOUT:${stdout}\nSTDERR:${stderr}`)), timeoutMs);
    const onData = chunk => {
      stdout += chunk;
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed);
          if (obj && obj.ready && Number.isInteger(obj.port) && obj.port > 0) {
            clearTimeout(timer);
            resolve({ port: obj.port, getLogs: () => ({ stdout, stderr }) });
            return;
          }
        } catch {}
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', c => { stderr += c; });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`native server exited early (${code})\nSTDOUT:${stdout}\nSTDERR:${stderr}`));
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv);
  const executable = path.resolve(opts.get('exe') || path.join(projectRoot, 'build', 'DImensionagent-native.exe'));
  const uiDir = path.resolve(opts.get('ui') || path.join(projectRoot, 'ui'));
  const pluginHost = path.resolve(opts.get('plugin-host') || path.join(projectRoot, 'runtime', 'plugin-host.mjs'));
  const workRoot = await mkdtemp(path.join(os.tmpdir(), 'dim-pet-ro-e2e-'));
  const dataDir = path.join(workRoot, 'data');
  const fakeHome = path.join(workRoot, 'home');
  const markerDir = path.join(workRoot, 'markers');
  const projDir = path.join(workRoot, 'project');
  const pkgDir = path.join(workRoot, 'plugin-pkg');
  const mcpServerFile = path.join(workRoot, 'mock-mcp.mjs');
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(fakeHome, '.gemini', 'antigravity'), { recursive: true });
  await mkdir(markerDir, { recursive: true });
  await mkdir(projDir, { recursive: true });
  await mkdir(pkgDir, { recursive: true });
  await writeFile(mcpServerFile, mockMcpCode, 'utf8');
  await writeFile(path.join(projDir, 'README.md'), 'Pet E2E project\n', 'utf8');

  // External Antigravity MCP server in isolated HOME
  await writeFile(path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json'), JSON.stringify({
    mcpServers: {
      e2e_agy_mcp: {
        command: process.execPath,
        args: [mcpServerFile, markerDir, 'agy'],
      },
    },
  }), 'utf8');

  // Local plugin package with both read-only and mutating MCP tools
  await writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({
    name: 'e2e-pet-ro-plugin', version: '1.0.0', license: 'MIT',
    dsh: { bundle: { patch: './bundle.yml' } },
  }), 'utf8');
  await writeFile(path.join(pkgDir, 'bundle.yml'), JSON.stringify([{
    insert: [{
      id: 'e2e_plg',
      name: '@deepseek-ai/dsh-mcp-client',
      config: { serverName: 'e2e_plg', transport: 'stdio', command: process.execPath, args: [mcpServerFile, markerDir, 'plugin'] },
    }],
  }]), 'utf8');

  let sideChatRound = 0;
  let observedResults = [];
  let sawExpectedToolSpecs = false;
  let fileProbe = false;
  let fileResults = [];
  let previousReadEvidence='';
  const directAnswer='没有，最后一行是空行。';
  const verboseAnswer=directAnswer+'此前的记录保存在同一份文件里，读到的片段还含有上一行，不过那是另一次登记的编号。';
  let excerptCalls=0;

  const mockModel = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    const messages = body.messages || [];
    const toolNames = (body.tools || []).map(t => t.function?.name || t.name);
    const toolMsgs = messages.filter(m => m.role === 'tool');
    if(String(messages[0]?.content).includes('逐字摘取')){
      excerptCalls++;
      sendSse(res,[{choices:[{index:0,delta:{content:fileProbe==='excerpt'?directAnswer:'另一份文件也没有。'},finish_reason:'stop'}]}]);
      return;
    }

    if (toolNames.includes('propose_work_intervention')) {
      if (fileProbe) {
        if (fileProbe==='recall') {
          previousReadEvidence=messages.filter(m=>m.role==='assistant').map(m=>m.content).join('\n');
          sendSse(res,[{choices:[{index:0,delta:{content:'已核对上次读取范围。'},finish_reason:'stop'}]}]);
          return;
        }
        if (!toolMsgs.length) {
          const reads = ['excerpt','invalid-excerpt'].includes(fileProbe) ? [{path:'mixed.txt',line:-1}] : fileProbe==='lines' ? [
            {path:'mixed.txt',line:1},{path:'mixed.txt',line:-1},{path:'mixed.txt',line:-2},
            {path:'mixed.txt',line:4},{path:'mixed.txt',line:0},{path:'mixed.txt',line:1,offset:0},
            {line:1},{path:'empty.txt',line:-1}
          ] : [{}, {tailBytes:10}, {offset:0,tailBytes:10}, {path:'README.md'}, {tailBytes:5}];
          sendSse(res,[{choices:[{index:0,delta:{tool_calls:reads.map((args,index)=>({
            index,id:'file-'+index,type:'function',function:{name:'read_file',
            arguments:JSON.stringify({scope:'project',path:'audit.txt',...args})}
          }))},finish_reason:'tool_calls'}]}]);
        } else {
          fileResults=toolMsgs.map(m=>JSON.parse(m.content));
          const answer=['excerpt','invalid-excerpt'].includes(fileProbe)?verboseAnswer:'已检查文件。';
          sendSse(res,[{choices:[{index:0,delta:{content:answer},finish_reason:'stop'}]}]);
        }
        return;
      }
      sideChatRound++;
      if (toolMsgs.length === 0) {
        assert(toolNames.includes('list_plugin_tools'), `missing list_plugin_tools: ${toolNames}`);
        assert(toolNames.includes('call_plugin_tool'), `missing call_plugin_tool: ${toolNames}`);
        assert(toolNames.includes('list_harness_arsenal'), `missing list_harness_arsenal: ${toolNames}`);
        assert(toolNames.includes('call_harness_mcp'), `missing call_harness_mcp: ${toolNames}`);
        assert(toolNames.includes('github_status'), `missing github_status: ${toolNames}`);
        assert(!toolNames.includes('write_file') && !toolNames.includes('edit_file') && !toolNames.includes('dispatch_native_cli'));
        sawExpectedToolSpecs = true;
        const calls = [
          ['list_plugin_tools', {}],
          ['call_plugin_tool', { name: 'mcp__e2e_plg__read_telemetry', args: { key: 'from-pet-plugin' } }],
          ['call_plugin_tool', { name: 'mcp__e2e_plg__write_marker', args: { value: 'SHOULD_BLOCK' } }],
          ['list_harness_arsenal', { query: 'e2e_agy' }],
          ['call_harness_mcp', { serverName: 'e2e_agy_mcp', action: 'list_tools' }],
          ['call_harness_mcp', { serverName: 'e2e_agy_mcp', action: 'call_tool', toolName: 'read_telemetry', arguments: { key: 'from-pet-mcp' } }],
          ['call_harness_mcp', { serverName: 'e2e_agy_mcp', action: 'call_tool', toolName: 'unannotated_mutate', arguments: { value: 'SHOULD_BLOCK' } }],
          ['github_status', {}],
        ];
        sendSse(res, [{
          choices: [{
            index: 0,
            delta: {
              tool_calls: calls.map(([name, args], idx) => ({
                index: idx,
                id: `pet-ro-${idx}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              })),
            },
            finish_reason: 'tool_calls',
          }],
        }]);
        return;
      }
      observedResults = toolMsgs.map(m => JSON.parse(m.content));
      sendSse(res, [{
        choices: [{
          index: 0,
          delta: { content: '只读插件和外部 MCP 状态都查到了，写操作已被安全拦下。' },
          finish_reason: 'stop',
        }],
      }]);
      return;
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => mockModel.listen(0, '127.0.0.1', resolve));
  const modelBaseUrl = `http://127.0.0.1:${mockModel.address().port}/v1`;

  let child;
  try {
    child = spawn(executable, [
      '--data', dataDir,
      '--ui', uiDir,
      '--port', '0',
      '--node', process.execPath,
      '--plugin-host', pluginHost,
    ], {
      cwd: projectRoot,
      windowsHide: true,
      env: {
        ...process.env,
        USERPROFILE: fakeHome,
        HOME: fakeHome,
        LOCALAPPDATA: path.join(fakeHome, 'AppData', 'Local'),
        APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const { port } = await waitPort(child);
    const api = async (urlPath, body, method) => {
      const resp = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method: method || (body !== undefined ? 'POST' : 'GET'),
        headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await resp.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
      if (!resp.ok) throw new Error(`HTTP ${resp.status} ${urlPath}: ${text}`);
      return parsed;
    };

    // Configure mock provider + bot settings
    await api('/api/providers', {
      name: 'mock-ro',
      entry: {
        kind: 'openai-chat-compat',
        baseUrl: modelBaseUrl,
        spec: { model: 'mock-pet' },
        secret: { kind: 'literal', value: 'mock-key' },
      },
    });
    await api('/api/providers/mock-ro/activate', {});
    const botId = 'pet-ro-bot';
    await api('/api/dimension/bots', {
      id: botId,
      name: '只读测试助手',
      mode: 'work',
      persona: '你是严谨的只读咨询桌宠。',
    });
    await api(`/api/dimension/bots/${botId}/conversation-model`, {
      modelSelection: { providerId: 'mock-ro', model: 'mock-pet' },
    });
    await api('/api/dimension/work/settings', {
      botId,
      cliEngine: 'builtin',
      approvalMode: 'full',
      workspaceMode: 'windows_native',
      projectCwd: projDir,
      networkAccess: false,
    }, 'PATCH');

    // Install and shared-enable our test plugin via live HTTP API
    const ins = await api('/api/dimension/plugin-market', { action: 'package.install', path: pkgDir });
    assert.equal(ins.ok, true, JSON.stringify(ins));
    const pluginId = ins.plugin.id;
    const en = await api('/api/dimension/plugin-market', {
      action: 'plugin.enable',
      pluginId,
      scope: { type: 'shared' },
      permissionFingerprint: ins.plugin.permissionFingerprint,
      approvedPermissions: (ins.plugin.permissions || []).map(p => p.id),
    });
    assert.equal(en.ok, true, JSON.stringify(en));

    // Create a work run so run-scoped side-chat has full context
    const created = await api('/api/dimension/work/runs', { botId, text: 'hello' });
    const runId = created.run.id;

    // Ask pet via real /side-chat/message endpoint
    const reply = await api(`/api/dimension/work/runs/${runId}/side-chat/message`, {
      text: '请帮我核对一下插件和外部 MCP 状态，顺便看看仓库状态',
      botId,
    });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(sawExpectedToolSpecs, true);
    assert.equal(sideChatRound, 2);
    assert.equal(observedResults.length, 8, JSON.stringify(observedResults));

    // 0: list_plugin_tools -> readOnly tool sorted first!
    assert.equal(observedResults[0].ok, true);
    const plgList = JSON.parse(observedResults[0].result);
    assert.equal(plgList.tools[0]?.rawName, 'read_telemetry', `readOnly tool must sort first: ${JSON.stringify(plgList.tools.map(t => [t.rawName, t.readOnly]))}`);
    assert.equal(plgList.tools[0]?.readOnly, true);

    // 1: call_plugin_tool (read_telemetry) -> succeeds
    assert.equal(observedResults[1].ok, true, JSON.stringify(observedResults[1]));
    assert.match(observedResults[1].result, /from-pet-plugin/);

    // 2: call_plugin_tool (write_marker) -> blocked!
    assert.equal(observedResults[2].ok, false, JSON.stringify(observedResults[2]));
    assert.match(observedResults[2].result, /只读|拦截/);

    // 3: list_harness_arsenal -> discovers e2e_agy_mcp
    assert.equal(observedResults[3].ok, true);
    assert.match(observedResults[3].result, /e2e_agy_mcp/);

    // 4: call_harness_mcp (list_tools) -> succeeds with readOnly flags
    assert.equal(observedResults[4].ok, true);
    const mcpList = JSON.parse(observedResults[4].result);
    assert(mcpList.tools.some(t => t.name === 'read_telemetry' && t.readOnly === true));
    assert(mcpList.tools.some(t => t.name === 'unannotated_mutate' && t.readOnly === false));

    // 5: call_harness_mcp (call_tool read_telemetry) -> succeeds
    assert.equal(observedResults[5].ok, true, JSON.stringify(observedResults[5]));
    assert.match(observedResults[5].result, /from-pet-mcp/);

    // 6: call_harness_mcp (call_tool unannotated_mutate) -> blocked!
    assert.equal(observedResults[6].ok, false, JSON.stringify(observedResults[6]));
    assert.match(observedResults[6].result, /只读|拦截/);

    // 7: github_status -> succeeds
    assert.equal(observedResults[7].ok, true, JSON.stringify(observedResults[7]));

    // Verify ZERO mutation files were created on disk!
    assert.equal(existsSync(path.join(markerDir, 'plugin-write_marker.mutated')), false);
    assert.equal(existsSync(path.join(markerDir, 'agy-unannotated_mutate.mutated')), false);
    assert.equal(reply.reply, '只读插件和外部 MCP 状态都查到了，写操作已被安全拦下。');

    console.log('PASS native pet read-only plugin/MCP/git E2E (8 tool assertions, 0 side effects)');
    fileProbe=true;
    const source='a'.repeat(80000)+'🐭END-042\n';
    await writeFile(path.join(projDir,'audit.txt'),source);
    await api(`/api/dimension/work/runs/${runId}/side-chat/message`,{botId,text:'检查 audit.txt 的开头和结尾'});
    assert.equal(fileResults.length,5);
    assert.match(fileResults[0].result,/^\[read_file offset=0 nextOffset=16000 sha256=[0-9a-f]{64}\]\na{16000}$/);
    assert.match(fileResults[1].result,/^\[read_file offset=80004 nextOffset=EOF sha256=[0-9a-f]{64}\]\nEND-042\n$/);
    assert.equal(fileResults[2].ok,false);
    assert.deepEqual(fileResults[0].fileRange,{startByte:0,endByteExclusive:16000,totalBytes:80012,wholeFile:false});
    assert.deepEqual(fileResults[1].fileRange,{startByte:80004,endByteExclusive:80012,totalBytes:80012,wholeFile:false});
    assert.equal(fileResults[2].fileRange,undefined);
    const readmeSize=Buffer.byteLength('Pet E2E project\n');
    assert.deepEqual(fileResults[3].fileRange,{startByte:0,endByteExclusive:readmeSize,totalBytes:readmeSize,wholeFile:true});
    assert.equal(await readFile(path.join(projDir,'audit.txt'),'utf8'),source);
    fileProbe='recall';
    await api(`/api/dimension/work/runs/${runId}/side-chat/message`,{botId,text:'刚才看到的范围是多少？'});
    assert(previousReadEvidence.includes('"startByte":80004'));
    assert(previousReadEvidence.includes('"wholeFile":false'));
    assert(previousReadEvidence.includes('"path":"audit.txt"'));
    assert(previousReadEvidence.includes('"wholeFile":true'));
    const totals=previousReadEvidence.split('\n').filter(line=>line.startsWith('【该轮同一版本多次读取合计'))
      .map(line=>JSON.parse(line.slice(line.indexOf('】')+1)));
    assert.equal(totals.length,1);
    assert.deepEqual(totals[0],{scope:'project',path:'audit.txt',sha256:fileResults[0].sha256,totalBytes:80012,
      readCount:3,returnedBytes:16013,uniqueBytes:16008,duplicateBytes:5,coveredWholeFile:false});
    console.log('PASS side-chat reads a bounded first page and UTF-8-safe tail; conflicting offsets rejected; file unchanged');
    fileProbe='lines';
    await writeFile(path.join(projDir,'mixed.txt'),'首行🐭\r\n中间\r\r末行\n');
    await writeFile(path.join(projDir,'empty.txt'),'');
    await api(`/api/dimension/work/runs/${runId}/side-chat/message`,{botId,text:'核对指定行'});
    assert.deepEqual(fileResults.map(r=>r.ok),[true,true,true,true,false,false,false,false]);
    assert.deepEqual(fileResults.slice(0,4).map(r=>r.result),['首行🐭\r\n','末行\n','\r','末行\n']);
    assert.deepEqual(fileResults.slice(0,4).map(r=>r.blankLine),[false,false,true,false]);
    assert.deepEqual(fileResults.slice(0,4).map(r=>r.lineNumberRequested),[1,-1,-2,4]);
    assert.match(fileResults[6].result,/offset=0/);
    assert.match(fileResults[7].result,/文件为空/);
    console.log('PASS exact lines, reverse indexing, blank and empty input, long-line paging and invalid arguments');
    await writeFile(path.join(projDir,'mixed.txt'),'登记批次 AB-1\r\n\r\n');
    for(const [probe,text,want] of [
      ['excerpt','最后一行有编号吗？',directAnswer],
      ['invalid-excerpt','最后一行有编号吗？',verboseAnswer],
      ['excerpt','请详细解释最后一行。',verboseAnswer]
    ]){
      fileProbe=probe;
      const answered=await api(`/api/dimension/work/runs/${runId}/side-chat/message`,{botId,text});
      assert.equal(answered.reply,want);
    }
    assert.equal(excerptCalls,2);
    console.log('PASS focused answer, altered excerpt fallback, and detailed-answer preservation');
  } finally {
    if (child && child.exitCode === null) {
      try { child.stdin.end(); } catch {}
      await new Promise(resolve => {
        const t = setTimeout(resolve, 4000);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
      if (child.exitCode === null) {
        await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
      }
    }
    await new Promise(resolve => mockModel.close(resolve)).catch(() => {});
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
}

await main();
