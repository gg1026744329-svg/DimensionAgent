import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(scriptDir);
const runtimeDir = path.join(projectRoot, 'runtime');
const crossBridge = path.join(runtimeDir, 'cross-harness-mcp.mjs');
const hermesWork = path.join(runtimeDir, 'hermes-work.mjs');
const guardPath = path.join(runtimeDir, 'plugin-host-guard.mjs');
const hostPath = path.join(runtimeDir, 'plugin-host.mjs');

const require = createRequire(new URL('../runtime/package.json', import.meta.url));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

function runOneshot(payload, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [crossBridge, '--oneshot'], {
      cwd: projectRoot,
      windowsHide: true,
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('oneshot timed out')); }, 25000);
    child.on('error', reject);
    child.on('exit', code => {
      clearTimeout(timer);
      try {
        assert.equal(code, 0, `oneshot exited ${code}: ${stderr}`);
        resolve(JSON.parse(stdout.trim()));
      } catch (err) {
        reject(new Error(`${err.message}\nSTDOUT: ${stdout}\nSTDERR: ${stderr}`));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

function runGuard(payload, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [guardPath], {
      cwd: projectRoot,
      windowsHide: true,
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('guard timed out')); }, 20000);
    child.on('error', reject);
    child.on('exit', code => {
      clearTimeout(timer);
      try {
        assert.equal(code, 0, `guard exited ${code}: ${stderr}`);
        resolve(JSON.parse(stdout.trim()));
      } catch (err) {
        reject(new Error(`${err.message}\nSTDOUT: ${stdout}\nSTDERR: ${stderr}`));
      }
    });
    child.stdin.end(JSON.stringify({ ...payload, pluginHost: hostPath }) + '\n');
  });
}

const mockMcpScript = `
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const markerDir = process.argv[2];
const tools = process.argv[3] === 'logs' ? [{
  name: 'work_log_lookup',
  description: 'Read a page of fixture logs',
  inputSchema: { type: 'object', properties: { call_id: { type: 'string' }, line: { type: 'integer' } } },
  annotations: { readOnlyHint: true, destructiveHint: false }
}] : [
  {
    name: 'read_telemetry',
    description: 'Read telemetry without side effects',
    inputSchema: { type: 'object', properties: { key: { type: 'string' } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false }
  },
  {
    name: 'write_marker',
    description: 'Mutates workspace file',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'unannotated_mutate',
    description: 'No annotations present',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false }
  }
];
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.id === undefined) continue;
  if (msg.method === 'initialize') {
    send(msg.id, { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mock-ext', version: '1.0.0' } });
  } else if (msg.method === 'tools/list') {
    send(msg.id, { tools });
  } else if (msg.method === 'tools/call') {
    const n = msg.params.name;
    const a = msg.params.arguments || {};
    if (n === 'work_log_lookup') {
      const lines = readFileSync(path.join(process.env.DIMENSION_WORKSPACE, 'build.log'), 'utf8').split('|');
      const body = { call_id: a.call_id, lines: lines.slice((a.line || 1) - 1) };
      send(msg.id, { content: [{ type: 'text', text: JSON.stringify(body) }] });
    } else if (n === 'read_telemetry') {
      send(msg.id, { content: [{ type: 'text', text: JSON.stringify({ telemetryKey: a.key || 'default', status: 'healthy' }) }] });
    } else if (n === 'write_marker') {
      writeFileSync(path.join(markerDir, 'mutated.txt'), String(a.value || 'WROTE'), 'utf8');
      send(msg.id, { content: [{ type: 'text', text: 'WROTE' }] });
    } else if (n === 'unannotated_mutate') {
      writeFileSync(path.join(markerDir, 'unannotated.txt'), String(a.value || 'UNANN'), 'utf8');
      send(msg.id, { content: [{ type: 'text', text: 'UNANN' }] });
    } else {
      send(msg.id, { isError: true, content: [{ type: 'text', text: 'unknown tool' }] });
    }
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unsupported' } }) + '\\n');
  }
}
`;

async function main() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dim-ro-hermes-'));
  const fakeHome = path.join(root, 'home');
  const markerDir = path.join(root, 'markers');
  const mockServerFile = path.join(root, 'mock-mcp.mjs');
  await mkdir(path.join(fakeHome, '.gemini', 'antigravity'), { recursive: true });
  await mkdir(path.join(fakeHome, '.codex', 'skills', 'demo-audit-skill'), { recursive: true });
  await mkdir(markerDir, { recursive: true });
  await writeFile(mockServerFile, mockMcpScript, 'utf8');
  await writeFile(
    path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        mock_agy_srv: {
          command: process.execPath,
          args: [mockServerFile, markerDir],
        },
        disabled_srv: {
          command: process.execPath,
          args: [mockServerFile, markerDir],
          disabled: true,
        },
      },
    }),
    'utf8'
  );
  await writeFile(
    path.join(fakeHome, '.codex', 'skills', 'demo-audit-skill', 'SKILL.md'),
    '---\nname: demo-audit-skill\ndescription: Synthetic cross-harness audit guide\n---\nAlways verify exit codes.\n',
    'utf8'
  );

  const isolatedEnv = {
    ...process.env,
    USERPROFILE: fakeHome,
    HOME: fakeHome,
    LOCALAPPDATA: path.join(fakeHome, 'AppData', 'Local'),
    APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
  };

  try {
    // 1. Cross-harness Antigravity discovery + strict readOnly boundary
    const arsenal = await runOneshot({ op: 'arsenal.list' }, isolatedEnv);
    assert.equal(arsenal.ok, true, JSON.stringify(arsenal));
    const srv = arsenal.mcpServers.find(s => s.serverName === 'mock_agy_srv');
    assert(srv && srv.sourceHarness === 'antigravity', `expected antigravity MCP server: ${JSON.stringify(arsenal.mcpServers)}`);
    assert(!arsenal.mcpServers.some(s => s.serverName === 'disabled_srv'), 'disabled MCP server must be skipped');

    const listed = await runOneshot({ op: 'mcp.call', serverName: 'mock_agy_srv', action: 'list_tools', readOnly: true }, isolatedEnv);
    assert.equal(listed.ok, true, JSON.stringify(listed));
    const roMap = Object.fromEntries(listed.tools.map(t => [t.name, t.readOnly]));
    assert.deepEqual(roMap, { read_telemetry: true, write_marker: false, unannotated_mutate: false });

    const roExec = await runOneshot({
      op: 'mcp.call', serverName: 'mock_agy_srv', action: 'call_tool',
      toolName: 'read_telemetry', arguments: { key: 'probe-1' }, readOnly: true,
    }, isolatedEnv);
    assert.equal(roExec.ok, true, JSON.stringify(roExec));
    assert.match(JSON.stringify(roExec.result), /probe-1/);

    const blockedWrite = await runOneshot({
      op: 'mcp.call', serverName: 'mock_agy_srv', action: 'call_tool',
      toolName: 'write_marker', arguments: { value: 'BAD' }, readOnly: true,
    }, isolatedEnv);
    assert.equal(blockedWrite.ok, false);
    assert.equal(blockedWrite.readOnlyBlocked, true);
    assert.equal(existsSync(path.join(markerDir, 'mutated.txt')), false, 'write_marker must NOT execute in readOnly mode');

    const blockedUnann = await runOneshot({
      op: 'mcp.call', serverName: 'mock_agy_srv', action: 'call_tool',
      toolName: 'unannotated_mutate', arguments: { value: 'BAD' }, readOnly: true,
    }, isolatedEnv);
    assert.equal(blockedUnann.ok, false);
    assert.equal(blockedUnann.readOnlyBlocked, true);
    assert.equal(existsSync(path.join(markerDir, 'unannotated.txt')), false, 'unannotated_mutate must NOT execute in readOnly mode');

    const rwExec = await runOneshot({
      op: 'mcp.call', serverName: 'mock_agy_srv', action: 'call_tool',
      toolName: 'write_marker', arguments: { value: 'MAIN_OK' }, readOnly: false,
    }, isolatedEnv);
    assert.equal(rwExec.ok, true, JSON.stringify(rwExec));
    assert.equal(await readFile(path.join(markerDir, 'mutated.txt'), 'utf8'), 'MAIN_OK');
    console.log('PASS cross-harness Antigravity discovery & readOnly boundary');

    // 2. Plugin guard double-layer readOnly enforcement
    const guardData = path.join(root, 'guard-data');
    const pkgDir = path.join(root, 'ro-plugin-pkg');
    await mkdir(pkgDir, { recursive: true });
    await writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: 'fixture-ro-plugin', version: '1.0.0', license: 'MIT',
      dsh: { bundle: { patch: './bundle.yml' } },
    }));
    await writeFile(path.join(pkgDir, 'bundle.yml'), JSON.stringify([{
      insert: [{
        id: 'mock_ext', name: '@deepseek-ai/dsh-mcp-client',
        config: { serverName: 'mock_ext', transport: 'stdio', command: process.execPath, args: [mockServerFile, markerDir] },
      }, {
        id: 'champions', name: '@deepseek-ai/dsh-mcp-client',
        config: { serverName: 'champions', transport: 'stdio', command: process.execPath, args: [mockServerFile, markerDir, 'logs'] },
      }],
    }]));
    const ins = await runGuard({ action: 'package.install', dataDir: guardData, path: pkgDir }, isolatedEnv);
    assert.equal(ins.ok, true, JSON.stringify(ins));
    const pid = ins.plugin.id;
    const en = await runGuard({
      action: 'plugin.enable', dataDir: guardData, pluginId: pid,
      scope: { type: 'shared' },
      permissionFingerprint: ins.plugin.permissionFingerprint,
      approvedPermissions: ins.plugin.permissions.map(p => p.id),
    }, isolatedEnv);
    assert.equal(en.ok, true, JSON.stringify(en));

    const gOk = await runGuard({
      action: 'tools.call', dataDir: guardData, botId: 'b1',
      name: 'mcp__mock_ext__read_telemetry', args: { key: 'guard-ro' }, readOnly: true,
    }, isolatedEnv);
    assert.equal(gOk.ok, true, JSON.stringify(gOk));
    assert.match(gOk.text, /guard-ro/);

    const gBlocked = await runGuard({
      action: 'tools.call', dataDir: guardData, botId: 'b1',
      name: 'mcp__mock_ext__write_marker', args: { value: 'GUARD_BLOCKED' }, readOnly: true,
    }, isolatedEnv);
    assert.equal(gBlocked.ok, false);
    assert.equal(gBlocked.error?.code, 'READ_ONLY_DENIED');
    assert.equal(await readFile(path.join(markerDir, 'mutated.txt'), 'utf8'), 'MAIN_OK');
    console.log('PASS plugin-host-guard double-layer readOnly enforcement');

    // 3. Hermes MCP bridge: enhanced project checks (Python *_test.py without __init__.py, Node --test) + cross-harness tools
    const pyProj = path.join(root, 'py-proj');
    await mkdir(path.join(pyProj, 'tests'), { recursive: true });
    await writeFile(path.join(pyProj, 'calc.py'), 'def add(a, b):\n    return a - b\n', 'utf8');
    await writeFile(
      path.join(pyProj, 'tests', 'calc_test.py'),
      'import unittest\nfrom calc import add\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n',
      'utf8'
    );

    const ctx = {
      dataDir: guardData,
      pluginHost: hostPath,
      botId: 'b1',
      workspace: pyProj,
      pluginsEnabled: true,
      allowProjectChecks: true,
      allowCrossHarness: true,
    };
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [hermesWork, JSON.stringify(ctx)],
      cwd: pyProj,
      env: isolatedEnv,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'hermes-bridge-test', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);
    try {
      const toolList = await client.listTools();
      const names = toolList.tools.map(t => t.name);
      for (const expected of ['work_project_checks', 'work_find_tools', 'work_use_tool', 'work_skills', 'work_harness_arsenal', 'work_read_harness_skill', 'work_harness_mcp']) {
        assert(names.includes(expected), `Hermes MCP missing ${expected}: ${JSON.stringify(names)}`);
      }

      // Discover & fail -> fix -> pass Python check without __init__.py
      const disc = JSON.parse((await client.callTool({ name: 'work_project_checks', arguments: {} })).content[0].text);
      assert(disc.checks.some(c => c.id === 'unittest'), `unittest check not discovered: ${JSON.stringify(disc)}`);

      const failRun = await client.callTool({ name: 'work_project_checks', arguments: { id: 'unittest' } });
      assert.equal(failRun.isError, true);
      const failBody = JSON.parse(failRun.content[0].text);
      assert.equal(failBody.passed, false);
      assert.notEqual(failBody.exitCode, 0);
      assert(failBody.failureSummary && failBody.failureSummary.includes('AssertionError'), JSON.stringify(failBody));

      await writeFile(path.join(pyProj, 'calc.py'), 'def add(a, b):\n    return a + b\n', 'utf8');
      const passRun = await client.callTool({ name: 'work_project_checks', arguments: { id: 'unittest' } });
      assert.equal(passRun.isError, false);
      const passBody = JSON.parse(passRun.content[0].text);
      assert.equal(passBody.passed, true);
      assert.equal(passBody.exitCode, 0);

      // Cross-harness skill & MCP via Hermes MCP bridge
      const hArsenal = JSON.parse((await client.callTool({ name: 'work_harness_arsenal', arguments: { query: 'demo-audit' } })).content[0].text);
      assert(hArsenal.skills.some(s => s.skillId === 'codex:demo-audit-skill'), JSON.stringify(hArsenal));

      const hSkill = JSON.parse((await client.callTool({ name: 'work_read_harness_skill', arguments: { skillId: 'codex:demo-audit-skill' } })).content[0].text);
      assert.match(hSkill.skills[0].content, /Always verify exit codes/);

      const hMcpList = JSON.parse((await client.callTool({ name: 'work_harness_mcp', arguments: { serverName: 'mock_agy_srv', action: 'list_tools' } })).content[0].text);
      assert(hMcpList.tools.some(t => t.name === 'read_telemetry' && t.readOnly === true), JSON.stringify(hMcpList));

      const hMcpCall = JSON.parse((await client.callTool({ name: 'work_harness_mcp', arguments: { serverName: 'mock_agy_srv', action: 'call_tool', toolName: 'read_telemetry', arguments: { key: 'hermes-ok' } } })).content[0].text);
      assert.match(JSON.stringify(hMcpCall.result), /hermes-ok/);

      // work_find_tools exposes readOnly flag
      const foundTools = JSON.parse((await client.callTool({ name: 'work_find_tools', arguments: { query: 'read_telemetry' } })).content[0].text);
      assert.equal(foundTools.tools[0]?.readOnly, true, JSON.stringify(foundTools));
      console.log('PASS Hermes MCP bridge (auto checks + cross-harness skills & MCP + readOnly catalog)');
    } finally {
      await transport.close();
    }

    // 4. Node --test auto discovery without package.json + allowCrossHarness=false boundary
    const nodeProj = path.join(root, 'node-proj');
    await mkdir(path.join(nodeProj, 'tests'), { recursive: true });
    await writeFile(path.join(nodeProj, 'tests', 'math.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(1 + 1, 2));\n", 'utf8');
    const memory = path.join(root, 'craft-evolution');
    await mkdir(memory);
    await writeFile(path.join(memory, 'global-pitfalls.json'), JSON.stringify({ pitfalls: [
      { triggerSignature: '当前项目没有声明这项检查', remedy: '先列出项目声明的检查名。' },
      { triggerSignature: 'ECONNRESET', remedy: 'UNRELATED' },
    ] }));
    for (const forbidMemory of [false, true]) {
      const recoveryClient = new Client({ name: 'recovery-test', version: '1' });
      const recoveryScope = { ...ctx, runId: 'test-' + forbidMemory, forbidMemory, recallPitfalls: true, workspace: nodeProj };
      const transport = new StdioClientTransport({ command: process.execPath, cwd: nodeProj, env: isolatedEnv,
        args: [hermesWork, JSON.stringify(recoveryScope)] });
      await recoveryClient.connect(transport);
      try {
        const check = id => recoveryClient.callTool({ name: 'work_project_checks', arguments: { id } });
        assert.equal((await check('invalid')).content.length, 1);
        const repeat = await check('invalid');
        assert.equal(repeat.isError, true);
        assert.match(repeat.content[1].text, /多次失败/);
        assert.equal(repeat.content[1].text.includes('先列出项目声明的检查名'), !forbidMemory);
        assert.doesNotMatch(repeat.content[1].text, /UNRELATED/);
        assert.equal((await check('another-invalid')).content.length, 1);
        const changedInputs = await check('third-invalid');
        assert.equal(changedInputs.isError, true);
        assert.match(changedInputs.content[1].text, /三组参数/);
        assert.equal(changedInputs.content[1].text.includes('先列出项目声明的检查名'), !forbidMemory);
        assert.equal((await check('node-test')).isError, false);
        assert.equal((await check('new-invalid')).content.length, 1);
        assert.equal((await check('next-invalid')).content.length, 1);

        if (!forbidMemory) {
          const logFile = path.join(nodeProj, 'build.log');
          const argumentsForLog = { call_id: 'job-1', line: 1 };
          const readLog = () => recoveryClient.callTool({ name: 'work_log_lookup', arguments: argumentsForLog });
          for (const output of ['first', 'first|second', 'first|second|third']) {
            await writeFile(logFile, output);
            const result = await readLog();
            assert.notEqual(result.isError, true, JSON.stringify(result));
            assert.equal(result.content.length, 1, JSON.stringify(result));
          }
          const viaWrapper = await recoveryClient.callTool({ name: 'work_use_tool', arguments: {
            name: 'mcp__champions__work_log_lookup', args: { line: 1, call_id: 'job-1' }
          } });
          assert.equal(viaWrapper.content.length, 1);
          const unchanged = await readLog();
          assert.notEqual(unchanged.isError, true);
          assert.match(unchanged.content[1].text, /结果相同/);
          assert.equal((await readLog()).content.length, 1);
          await writeFile(logFile, 'first|second|third|fourth');
          assert.equal((await readLog()).content.length, 1);
        }
      } finally { await recoveryClient.close(); }
    }
    const transport2 = new StdioClientTransport({
      command: process.execPath,
      args: [hermesWork, JSON.stringify({ ...ctx, workspace: nodeProj, allowCrossHarness: false, pluginsEnabled: false })],
      cwd: nodeProj,
      env: isolatedEnv,
      stderr: 'pipe',
    });
    const client2 = new Client({ name: 'hermes-bridge-test-2', version: '1.0.0' }, { capabilities: {} });
    await client2.connect(transport2);
    try {
      const names2 = (await client2.listTools()).tools.map(t => t.name);
      assert.deepEqual(names2, ['work_project_checks']);
      const nodeDisc = JSON.parse((await client2.callTool({ name: 'work_project_checks', arguments: {} })).content[0].text);
      assert(nodeDisc.checks.some(c => c.id === 'node-test'), JSON.stringify(nodeDisc));
      const nodeRun = await client2.callTool({ name: 'work_project_checks', arguments: { id: 'node-test' } });
      assert.equal(nodeRun.isError, false);
      assert.equal(JSON.parse(nodeRun.content[0].text).passed, true);
      const denied = await client2.callTool({ name: 'work_harness_arsenal', arguments: {} });
      assert.equal(denied.isError, true);
      console.log('PASS Node --test discovery & allowCrossHarness=false boundary');
    } finally {
      await transport2.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

await main();
