// Isolated Windows tray notification integration. Synthetic loopback data only.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { startFixture } from './app-integration.mjs';

const project = path.resolve(import.meta.dirname, '..');
const workspace = path.resolve(project, '..');
const installRoot = path.resolve('L:/DimensionAgent');
const installedPointer = JSON.parse(await readFile(path.join(installRoot, 'native-client.json'), 'utf8'));
const outputRoot = path.join(workspace, 'test-output', 'notification-host-integration');
const output = path.join(outputRoot, `run-${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${process.pid}`);
const dataDirectory = path.join(output, 'data');
const host = path.join(output, 'DImensionagent-notification-test.exe');
const backend = path.join(output, 'DImensionagent-native.exe');
const settingsPath = path.join(dataDirectory, 'client-settings.json');
const logPath = path.join(dataDirectory, 'native-client.log');
const syntheticKey = 'synthetic-key';
const botA = 'notification-fixture-alpha';
const botB = 'notification-fixture-beta';
const exec = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tests = [];
const failures = [];
const processes = [];
const workRunIds = [];
let current = null;
let fixture = null;
let mergeEvidence = null;
let disabledEvidence = null;
let recoveryEvidence = null;

await mkdir(dataDirectory, { recursive: true });
await Promise.all([
  copyFile(path.join(project, 'outputs/build/DImensionagent.exe'), host),
  copyFile(path.join(project, 'outputs/build/DImensionagent-native.exe'), backend),
  copyFile(path.join(installRoot, installedPointer.loader), path.join(output, 'WebView2Loader.dll')),
]);
const config = {
  backend,
  ui: path.join(project, 'ui'),
  data: dataDirectory,
  loader: 'WebView2Loader.dll',
  icon: path.join(project, 'ui/DimensionAgent.ico'),
  splash: path.join(project, 'ui/splash.png'),
  node: path.join(installRoot, installedPointer.node),
  pluginHost: path.join(installRoot, installedPointer.pluginHost),
};
await writeFile(path.join(output, 'native-client.json'), JSON.stringify(config, null, 2));

async function settings(enabled) {
  await writeFile(settingsPath, JSON.stringify({
    language: 'zh-CN', theme: 'paperlight', closeToTray: true,
    rememberWindowPosition: false, notificationsEnabled: enabled, notificationMerge: true,
  }, null, 2));
}
async function logText() {
  try { return await readFile(logPath, 'utf8'); } catch { return ''; }
}
async function backgroundLines() {
  return (await logText()).split(/\r?\n/).filter(line => line.includes('Background notification'));
}
async function completedCounts() {
  return (await backgroundLines()).flatMap(line => {
    const match = /Background notification completed count=(\d+)/.exec(line);
    return match ? [Number(match[1])] : [];
  });
}
async function until(predicate, description, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(`Timed out: ${description}`);
}
async function check(name, action) {
  const started = Date.now();
  try {
    await action();
    tests.push({ name, passed: true, milliseconds: Date.now() - started });
    console.log(`PASS ${name}`);
  } catch (error) {
    const detail = String(error.stack ?? error).replaceAll(syntheticKey, '[synthetic credential redacted]');
    tests.push({ name, passed: false, milliseconds: Date.now() - started, detail });
    failures.push(detail);
    console.error(`FAIL ${name}: ${detail}`);
    throw error;
  }
}
async function inventory() {
  const needle = output.replaceAll("'", "''");
  const script = "$rows = @(Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -like '" + needle + "*') -or (($_.Name -eq 'msedgewebview2.exe') -and ($_.CommandLine -like '*" + needle + "*')) } | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath); ConvertTo-Json -InputObject $rows -Compress";
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { cwd: output, windowsHide: true });
  const parsed = JSON.parse(stdout.trim() || '[]');
  return Array.isArray(parsed) ? parsed : [parsed];
}
function launch(args) {
  const child = spawn(host, args, { cwd: output, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const record = { pid: child.pid, args, stdout: '', stderr: '', exitCode: null, signal: null };
  processes.push(record);
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { record.stdout += chunk; });
  child.stderr.on('data', chunk => { record.stderr += chunk; });
  record.ended = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => { record.exitCode = code; record.signal = signal; resolve({ code, signal }); });
  });
  return record;
}
async function startHost() {
  const offset = (await logText()).length;
  current = launch(['--background']);
  const port = await until(async () => {
    if (current.exitCode !== null) throw new Error(`Host exited before ready: ${current.exitCode} ${current.stderr}`);
    const appended = (await logText()).slice(offset);
    if (!appended.includes('Frontend loaded')) return null;
    return [...appended.matchAll(/Native service ready on 127\.0\.0\.1:(\d+)/g)].at(-1)?.[1] ?? null;
  }, 'isolated host frontend and native backend ready', 45000);
  current.base = `http://127.0.0.1:${port}`;
  assert.equal((await api('/api/status')).ready, true);
  return current;
}
async function stopHost() {
  if (!current || current.exitCode !== null) { current = null; return; }
  const owned = current;
  const quit = launch(['--quit']);
  assert.equal((await quit.ended).code, 0, `--quit failed: ${quit.stderr}`);
  assert.equal((await owned.ended).code, 0, `Host did not exit cleanly: ${owned.stderr}`);
  await until(async () => (await inventory()).length === 0, 'owned host/backend/WebView2 processes exit', 20000);
  current = null;
}
async function api(target, body, method = body === undefined ? 'GET' : 'POST') {
  assert.ok(current?.base, 'Isolated host is not running');
  const response = await fetch(current.base + target, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  assert.ok(!text.includes(syntheticKey), `Credential exposed by ${target}`);
  let result;
  try { result = JSON.parse(text); } catch { throw new Error(`Non-JSON response at ${target}: ${response.status}`); }
  assert.ok(response.ok, `${method} ${target}: ${response.status} ${JSON.stringify(result)}`);
  return result;
}
async function submit(tag, botId) {
  const result = await api('/api/dimension/work/runs', { botId, text: `APPTEST:${tag}`, requestId: `request-${tag}` });
  assert.ok(result.run?.id);
  workRunIds.push(result.run.id);
  return result.run.id;
}
async function completed(id) {
  const run = await until(async () => {
    const value = await api(`/api/dimension/work/runs/${id}`);
    return value.terminal && !value.executing ? value : null;
  }, `Work ${id} completed`, 15000);
  assert.equal(run.status, 'completed', JSON.stringify({ status: run.status, error: run.error, answer: run.answer }));
  return { run, observedAt: Date.now() };
}
async function sha256(file) { return createHash('sha256').update(await readFile(file)).digest('hex'); }

try {
  fixture = await startFixture();
  await settings(true);
  await check('isolated host provisions two Work bots and one synthetic provider', async () => {
    await startHost();
    assert.equal((await api('/api/native/info')).automaticDataMigration, false);
    for (const [id, name] of [[botA, 'Notification Fixture Alpha'], [botB, 'Notification Fixture Beta']]) {
      assert.equal((await api('/api/dimension/bots', { id, name, persona: `Synthetic persona ${id}` })).bot.id, id);
      const roster = await api(`/api/dimension/bots/${encodeURIComponent(id)}/roster`, { mode: 'work', present: true }, 'PATCH');
      assert.equal(roster.bot.work, true);
    }
    await api('/api/providers', { name: 'synthetic', entry: { kind: 'openai-chat-compat', baseUrl: fixture.baseUrl,
      spec: { model: 'fixture-flash' } }, secretValue: syntheticKey });
    assert.equal((await api('/api/providers/synthetic')).secretConfigured, true);
  });

  await check('two different Bots complete inside 1.8 seconds and log completed count=2', async () => {
    fixture.gate('notify_merge_a'); fixture.gate('notify_merge_b');
    const first = await submit('notify_merge_a', botA);
    const second = await submit('notify_merge_b', botB);
    const [pendingA, pendingB] = await Promise.all([fixture.pending('notify_merge_a'), fixture.pending('notify_merge_b')]);
    assert.equal(pendingA.record.ended, null); assert.equal(pendingB.record.ended, null);
    const releasedAt = Date.now();
    fixture.release('notify_merge_a'); fixture.release('notify_merge_b');
    const [doneA, doneB] = await Promise.all([completed(first), completed(second)]);
    const completionSpreadMs = Math.abs(doneA.observedAt - doneB.observedAt);
    assert.ok(completionSpreadMs <= 1800, `Observed completion spread ${completionSpreadMs} ms exceeded merge window`);
    const lines = await until(async () => {
      const rows = (await backgroundLines()).filter(line => /Background notification completed count=2(?:\D|$)/.test(line));
      return rows.length ? rows : null;
    }, 'merged completed notification count=2', 8000);
    const counts = await completedCounts();
    assert.ok(counts.includes(2), `count=1 is not merge evidence; observed counts: ${JSON.stringify(counts)}`);
    mergeEvidence = { releasedAt, completionSpreadMs, completedCounts: counts, matchingLines: lines,
      runIds: [first, second], botIds: [botA, botB] };
  });
  await stopHost();

  await check('disabled notifications add no Background notification entries', async () => {
    await settings(false);
    const baseline = (await backgroundLines()).length;
    await startHost();
    const id = await submit('notify_disabled', botA);
    await completed(id);
    await sleep(2300);
    const rows = await backgroundLines();
    const added = rows.slice(baseline);
    assert.deepEqual(added, [], `Disabled host logged notifications: ${JSON.stringify(added)}`);
    disabledEvidence = { baselineLines: baseline, finalLines: rows.length, addedLines: added, runId: id };
  });
  await stopHost();

  await check('re-enabling notifications does not replay the suppressed Work', async () => {
    await settings(true);
    const baseline = (await backgroundLines()).length;
    await startHost();
    const restored = await api(`/api/dimension/work/runs/${disabledEvidence.runId}`);
    assert.equal(restored.status, 'completed');
    await sleep(2300);
    const rows = await backgroundLines();
    const added = rows.slice(baseline);
    assert.deepEqual(added, [], `Suppressed Work replayed after recovery: ${JSON.stringify(added)}`);
    recoveryEvidence = { baselineLines: baseline, finalLines: rows.length, addedLines: added, runId: restored.id };
  });

  await check('approval_decided resolve-waiting suppresses takeover but preserves completed', async () => {
    const baseline = (await backgroundLines()).length;
    const evidence = { runId: null, approvalIds: [], firstDecisionLatencyMs: null,
      addedLines: [], restoredApprovalMode: null };
    const pending = tool => until(async () => {
      const rows = (await api('/api/dimension/work/pending?botId=' + encodeURIComponent(botA))).pending;
      return rows.find(row => row.runId === evidence.runId && row.tool === tool) ?? null;
    }, `pending ${tool} approval`);
    const decide = id => api('/api/dimension/work/pending/' + encodeURIComponent(id) + '/decision',
      { botId: botA, allow: true });
    const asked = await api('/api/dimension/work/settings', { botId: botA, approvalMode: 'ask' }, 'PATCH');
    assert.equal(asked.settings.approvalMode, 'ask');
    try {
      evidence.runId = await submit('notify_approval', botA);
      const write = await pending('write_file');
      evidence.approvalIds.push(write.id);
      assert.equal((await api(`/api/dimension/work/runs/${evidence.runId}`)).status, 'waiting-approval');
      const pendingObservedAt = Date.now();
      await decide(write.id);
      evidence.firstDecisionLatencyMs = Date.now() - pendingObservedAt;
      assert.ok(evidence.firstDecisionLatencyMs <= 1800,
        `Approval decision took ${evidence.firstDecisionLatencyMs} ms, exceeding the takeover merge window`);
      const verify = await pending('verify_file');
      evidence.approvalIds.push(verify.id);
      assert.notEqual(verify.id, write.id);
      await decide(verify.id);
      const done = await completed(evidence.runId);
      assert.ok(done.run.events.some(event => event.kind === 'approval' && event.pending === false),
        'Work did not retain its approval_decided event');
      await until(async () => {
        const rows = (await backgroundLines()).slice(baseline);
        return rows.some(line => /Background notification completed count=1(?:\D|$)/.test(line)) ? rows : null;
      }, 'completed notification after resolved approvals', 8000);
      await sleep(2300);
      evidence.addedLines = (await backgroundLines()).slice(baseline);
      assert.ok(!evidence.addedLines.some(line => line.includes('Background notification takeover')),
        `Resolved approval displayed a takeover: ${JSON.stringify(evidence.addedLines)}`);
      assert.ok(evidence.addedLines.some(line => /Background notification completed count=1(?:\D|$)/.test(line)),
        `Completed Work was not displayed: ${JSON.stringify(evidence.addedLines)}`);

      // Let a second approval remain visible beyond the merge window. Its
      // decision must withdraw the active balloon, not only queued notices.
      const activeBaseline = (await backgroundLines()).length;
      evidence.runId = await submit('notify_approval_active', botA);
      const activeWrite = await pending('write_file');
      evidence.approvalIds.push(activeWrite.id);
      await until(async () => (await backgroundLines()).slice(activeBaseline)
        .some(line => /Background notification takeover count=1(?:\D|$)/.test(line)),
        'active takeover before delayed approval', 8000);
      await decide(activeWrite.id);
      await until(async () => (await backgroundLines()).slice(activeBaseline)
        .some(line => line.includes('Background notification resolved takeover')),
        'withdraw active takeover after approval', 8000);
      const activeVerify = await pending('verify_file');
      evidence.approvalIds.push(activeVerify.id);
      await decide(activeVerify.id);
      await completed(evidence.runId);
      evidence.activeResolutionLines = (await backgroundLines()).slice(activeBaseline);
    } finally {
      const restored = await api('/api/dimension/work/settings', { botId: botA, approvalMode: 'auto' }, 'PATCH');
      evidence.restoredApprovalMode = restored.settings.approvalMode;
      assert.equal(evidence.restoredApprovalMode, 'auto');
      recoveryEvidence.approval = evidence;
    }
  });

  await check('normal --quit cleans every isolated host, backend and WebView2 process', async () => {
    await stopHost();
    assert.deepEqual(await inventory(), []);
  });
  assert.deepEqual(fixture.errors, [], fixture.errors.join('\n'));
} catch (error) {
  process.exitCode = 1;
  if (!failures.length) failures.push(String(error.stack ?? error).replaceAll(syntheticKey, '[synthetic credential redacted]'));
} finally {
  if (current && current.exitCode === null) {
    try { await stopHost(); }
    catch (error) {
      failures.push(`Cleanup failure: ${String(error.stack ?? error)}`);
      process.exitCode = 1;
      const ownedPid = current?.pid;
      if (ownedPid) {
        try { await exec('taskkill.exe', ['/PID', String(ownedPid), '/T', '/F'], { cwd: output, windowsHide: true }); } catch {}
      }
      current = null;
    }
  }
  if (fixture) await fixture.close();
  const remaining = await inventory();
  if (remaining.length) {
    failures.push(`Isolated processes remain: ${JSON.stringify(remaining)}`);
    process.exitCode = 1;
  }
  const [hostStat, nativeStat] = await Promise.all([stat(host), stat(backend)]);
  const report = {
    ok: failures.length === 0 && remaining.length === 0,
    passed: tests.filter(test => test.passed).length,
    failed: failures.length,
    tests, failures, mergeEvidence, disabledEvidence, recoveryEvidence,
    output, dataDirectory, workRunIds,
    host: { source: path.join(project, 'outputs/build/DImensionagent.exe'), copiedPath: host,
      bytes: hostStat.size, modifiedAt: hostStat.mtime.toISOString(), sha256: await sha256(host) },
    backend: { source: path.join(project, 'outputs/build/DImensionagent-native.exe'), copiedPath: backend,
      bytes: nativeStat.size, modifiedAt: nativeStat.mtime.toISOString(), sha256: await sha256(backend) },
    network: 'ephemeral IPv4 loopback only',
    readProductionData: false, importedProductionData: false, deployed: false,
    remainingProcesses: remaining,
    processes: processes.map(({ ended, ...record }) => record),
    fixtureErrors: fixture?.errors ?? [],
  };
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  console.log(`NOTIFICATION_HOST_INTEGRATION_RESULT ok=${report.ok} passed=${report.passed} failed=${report.failed} directory=${output}`);
}
