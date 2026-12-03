// Read-only API/lifecycle acceptance for the explicitly deployed native root.
// Preparing this file does not run it. Never launch an old rollback entry here.
// Example (all three hashes are mandatory and must name the deployed bytes):
// node tests/installed-client-smoke.mjs --install-root L:/DimensionAgent
//   --expected-native-sha <64hex> --expected-host-sha <64hex>
//   --expected-manifest-sha <64hex> --output <P>/outputs/installed-client-smoke/<fresh-id>
import path from 'node:path';
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, lstat, open, readdir } from 'node:fs/promises';

const project = path.resolve(import.meta.dirname, '..');
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  if (!process.argv[i]?.startsWith('--') || !process.argv[i + 1]) throw Error('Expected explicit option/value pairs');
  const key = process.argv[i].slice(2);
  if (options.has(key)) throw Error('Duplicate option');
  options.set(key, process.argv[i + 1]);
}
const allowed = new Set(['install-root', 'expected-native-sha', 'expected-host-sha', 'expected-manifest-sha', 'output']);
for (const key of options.keys()) if (!allowed.has(key)) throw Error('Unknown option');
for (const key of allowed) if (!options.has(key)) throw Error('Missing required option: ' + key);
const requireThat = (condition, code) => { if (!condition) throw Error(code); };
const absolute = key => { const value = options.get(key); requireThat(path.isAbsolute(value), key + ' must be absolute'); return path.resolve(value); };
const installRoot = absolute('install-root'), output = absolute('output');
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const within = (child, parent) => { const rel = path.relative(parent, child); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
requireThat(process.platform === 'win32', 'This acceptance script requires Windows');
requireThat(same(installRoot, 'L:/DimensionAgent'), 'Only the explicitly approved production root is accepted');
requireThat(within(output, path.join(project, 'outputs')), 'Output must be a fresh directory under this project outputs');
requireThat(!same(output, path.join(project, 'outputs/release-candidate')) && !within(output, path.join(project, 'outputs/release-candidate')), 'Output cannot modify the release candidate');
const expected = {};
for (const kind of ['native', 'host', 'manifest']) {
  expected[kind] = options.get('expected-' + kind + '-sha').toLowerCase();
  requireThat(/^[0-9a-f]{64}$/.test(expected[kind]), 'Expected SHA256 must have 64 hexadecimal characters');
}
requireThat(await lstat(output).catch(error => { if (error.code === 'ENOENT') return null; throw error; }) === null, 'Output directory already exists');
await mkdir(output, { recursive: true });
await mkdir(path.join(output, 'temp'));
const exec = promisify(execFile), pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hashFile = async file => sha(await readFile(file));
const host = path.join(installRoot, 'DImensionagent.exe');
const configFile = path.join(installRoot, 'native-client.json');
const initialPointer = JSON.parse(await readFile(configFile, 'utf8'));
const pointerMatch = /^app\/native-release\/([^/\\]+)\//.exec(String(initialPointer.backend || '').replaceAll('\\', '/'));
requireThat(Boolean(pointerMatch), 'native-client.json backend must reside under app/native-release/<version>');
requireThat(pointerMatch[1].includes(expected.native.slice(0, 8)), 'Active release directory must contain expected native hash prefix');
const releaseRelative = 'app/native-release/' + pointerMatch[1];
const payload = path.join(installRoot, releaseRelative);
const data = path.join(installRoot, 'data');
const logFile = path.join(data, 'native-client.log');
const report = { ok: false, startedAt: new Date().toISOString(), installRoot, payload, output,
  expected, checks: [], failures: [], processes: [], processObservations: [], api: [], cycles: [], logEvents: [],
  privacy: 'Only counts, hashes, fixed routes and process/file paths are recorded. No persona, memory, provider body, message or account content is written.',
  actions: 'Two hidden native launches, duplicate background launch and normal --quit only. API requests are GET only. No identities/messages/tasks/config/data writes are submitted.',
  productionDataRead: 'Bootstrap identity metadata is read in memory only for exact count/hash; no SQLite or old data read.',
  globalInputUsed: false, oldClientLaunched: false };
const launchers = [], owned = new Map();
let config, configHash, manifest, current, interrupted = false;
process.on('SIGINT', () => { interrupted = true; });
process.on('SIGTERM', () => { interrupted = true; });
const check = name => { report.checks.push({ name, ok: true }); console.log('PASS ' + name); };
function json(bytes, label) { try { return JSON.parse(bytes.toString('utf8')); } catch { throw Error(label + ' did not contain valid JSON'); } }
async function plain(file, directory = false) {
  const info = await lstat(file);
  requireThat(!info.isSymbolicLink() && (directory ? info.isDirectory() : info.isFile()), 'Expected a normal installed ' + (directory ? 'directory' : 'file'));
  return info;
}
async function desktopCount() {
  const entries = await readdir(path.join(data, 'desktop-data', 'desktops'), { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  requireThat(entries.every(entry => !entry.isSymbolicLink()), 'Unexpected link in the new desktop directory');
  return entries.filter(entry => entry.isDirectory()).length;
}
async function until(fn, label, milliseconds = 30000, allowInterrupted = false) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (interrupted && !allowInterrupted) throw Error('Acceptance interrupted');
    const value = await fn(); if (value) return value;
    await pause(100);
  }
  throw Error('Timeout: ' + label);
}
async function bounded(promise, milliseconds, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Timeout: ' + label)), milliseconds); })]); }
  finally { clearTimeout(timer); }
}
const quotePs = value => "'" + String(value).replaceAll("'", "''") + "'";
async function inventory() {
  // Filter in PowerShell. Never return or persist process command lines.
  const hostPids = launchers.filter(item => item.kind === 'host' && item.child.exitCode === null).map(item => item.child.pid).filter(Number.isInteger);
  const tracked = [...new Map([...owned.values()].map(row => [row.pid, row.created]))]
    .map(([pid, created]) => quotePs(pid) + '=' + quotePs(created)).join(';');
  const script = `$root=${quotePs(installRoot)};$data=${quotePs(data)};$ui=${quotePs(path.join(payload, 'ui'))};` +
    `$all=@(Get-CimInstance Win32_Process);$ids=@(${hostPids.join(',')});$tracked=@{${tracked}};foreach($p in $all){$key=[string]$p.ProcessId;if($tracked.ContainsKey($key) -and $p.CreationDate.ToUniversalTime().ToString('o') -eq $tracked[$key]){$ids+=[int]$p.ProcessId}};` +
    `do{$added=$false;foreach($p in $all){if(($ids -contains [int]$p.ParentProcessId) -and -not($ids -contains [int]$p.ProcessId)){$ids+=[int]$p.ProcessId;$added=$true}}}while($added);` +
    `$rows=@($all|Where-Object{($_.ProcessId -ne ${process.pid}) -and (($ids -contains [int]$_.ProcessId) -or ($_.ExecutablePath -and ($_.ExecutablePath -eq ($root+'\\DImensionagent.exe') -or $_.ExecutablePath.StartsWith($root+'\\',[StringComparison]::OrdinalIgnoreCase))) -or ($_.Name -ieq 'msedgewebview2.exe' -and $_.CommandLine -like ('*'+$data+'*')))}|ForEach-Object{[pscustomobject]@{pid=[int]$_.ProcessId;parent=[int]$_.ParentProcessId;name=$_.Name;path=$_.ExecutablePath;created=$_.CreationDate.ToUniversalTime().ToString('o');dataBound=($_.CommandLine -like ('*'+$data+'*'));uiBound=($_.CommandLine -like ('*'+$ui+'*'));forbiddenArguments=($_.CommandLine -match '--provider-file|--remote-debugging-port')}});ConvertTo-Json -InputObject $rows -Compress`;
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { cwd: output, windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, TEMP: path.join(output, 'temp'), TMP: path.join(output, 'temp') } });
  return json(Buffer.from(stdout || '[]'), 'Process inventory');
}
function observe(rows, label) {
  const children = new Set(launchers.filter(item => item.kind === 'host').map(item => item.child.pid));
  let changed;
  do { changed = false; for (const row of rows) if (children.has(row.parent) && !children.has(row.pid)) { children.add(row.pid); changed = true; } } while (changed);
  for (const row of rows) if (children.has(row.pid)) owned.set(row.pid + ':' + row.created, { ...row });
  report.processObservations.push({ label, rows });
}
async function verifyEntrypoint() {
  requireThat(await hashFile(host) === expected.host, 'Installed root host changed');
  requireThat(await hashFile(configFile) === configHash, 'Installed root configuration changed');
}
function launch(kind, args) {
  const child = spawn(host, args, { cwd: installRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TEMP: path.join(output, 'temp'), TMP: path.join(output, 'temp') } });
  const entry = { child, kind, args, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), spawnError: false };
  launchers.push(entry);
  for (const stream of ['stdout', 'stderr']) child[stream].on('data', bytes => { entry[stream] = Buffer.concat([entry[stream], bytes]).subarray(-65536); });
  entry.ended = new Promise(resolve => {
    child.once('error', () => { entry.spawnError = true; resolve(null); });
    child.once('close', (code, signal) => { entry.code = code; entry.signal = signal; resolve(code); });
  });
  return entry;
}
async function logOffset() { const info = await lstat(logFile).catch(error => { if (error.code === 'ENOENT') return null; throw error; }); if (!info) return 0; requireThat(info.isFile() && !info.isSymbolicLink(), 'Host log must be a normal file'); return info.size; }
async function newLog(offset) {
  const handle = await open(logFile, 'r').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!handle) return '';
  try { const info = await handle.stat(); requireThat(info.size >= offset && info.size - offset <= 1024 * 1024, 'Host log changed unexpectedly'); const bytes = Buffer.alloc(info.size - offset); await handle.read(bytes, 0, bytes.length, offset); return bytes.toString('utf8'); }
  finally { await handle.close(); }
}
function retainLog(text, cycle) {
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    const match = /^(\d+) (Native service ready on 127\.0\.0\.1:\d+|Frontend loaded|Complete exit requested by launcher|Complete exit requested|Backend emitted a startup diagnostic|Backend did not stop within deadline|Client startup or backend connection failed|Blocked ungranted WebView resource before network dispatch|Blocked preview navigation outside its granted resources)$/.exec(line);
    report.logEvents.push(match ? { cycle, tick: match[1], event: match[2] } : { cycle, omittedBytes: Buffer.byteLength(line), sha256: sha(line) });
  }
}
async function ready(offset) {
  const port = await until(async () => {
    requireThat(!current.spawnError && current.child.exitCode === null, 'Owned host exited before readiness');
    const text = await newLog(offset); if (!text.includes('Frontend loaded')) return false;
    const matches = [...text.matchAll(/Native service ready on 127\.0\.0\.1:(\d+)/g)];
    return matches.length ? Number(matches.at(-1)[1]) : false;
  }, 'new host log reports backend and real WebView2 frontend ready', 45000);
  requireThat(port > 0 && port <= 65535, 'Invalid new service port');
  const rows = await inventory(); observe(rows, 'frontend-ready');
  const backend = rows.filter(row => same(row.path || '.', path.resolve(installRoot, config.backend)));
  requireThat(backend.length === 1 && backend[0].parent === current.child.pid && backend[0].dataBound && backend[0].uiBound, 'Backend process source/parent/data/UI mismatch');
  requireThat(rows.some(row => row.pid === current.child.pid && same(row.path || '.', host)), 'Owned Win32 host path mismatch');
  const webviews = rows.filter(row => row.name.toLowerCase() === 'msedgewebview2.exe');
  requireThat(webviews.length > 0 && webviews.every(row => row.path && path.isAbsolute(row.path)), 'Actual WebView2 process paths are required');
  requireThat(rows.every(row => !row.forbiddenArguments), 'A legacy provider or debug argument is present');
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `ConvertTo-Json -InputObject @(Get-NetTCPConnection -State Listen -LocalPort ${port} | Select-Object -ExpandProperty OwningProcess) -Compress`],
    { cwd: output, windowsHide: true, timeout: 15000 });
  const listeners = json(Buffer.from(stdout), 'Loopback listener inventory');
  requireThat(listeners.length > 0 && listeners.every(pid => pid === backend[0].pid), 'Ready port does not belong exclusively to the owned native backend');
  return { port, origin: 'http://127.0.0.1:' + port, backendPid: backend[0].pid,
    webViewExecutables: await Promise.all([...new Set(webviews.map(row => row.path))].map(async file => ({ path: file, sha256: await hashFile(file) }))) };
}
function get(port, route) {
  requireThat(route.startsWith('/') && !route.startsWith('//'), 'Only fixed local HTTP routes are accepted');
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname: '127.0.0.1', port, path: route, timeout: 15000 }, response => {
      const chunks = []; let length = 0;
      response.on('data', bytes => { length += bytes.length; if (length > 32 * 1024 * 1024) request.destroy(Error('Local response exceeds test read limit')); else chunks.push(bytes); });
      response.once('error', reject);
      response.once('end', () => { const body = Buffer.concat(chunks); report.api.push({ route, status: response.statusCode, bytes: body.length, sha256: sha(body) }); if (response.statusCode !== 200) reject(Error('Local GET failed at ' + route)); else resolve(body); });
    });
    request.once('error', reject); request.once('timeout', () => request.destroy(Error('Local GET timeout at ' + route)));
  });
}
async function state(port) {
  const info = json(await get(port, '/api/native/info'), 'Native info');
  requireThat(info.version === '0.4.0' && info.language === 'C++20', 'Native version or implementation mismatch');
  const boot = json(await get(port, '/api/dimension/bootstrap'), 'Bootstrap');
  requireThat(Array.isArray(boot.bots) && boot.bots.length === 598, 'Imported identity count is not 598');
  requireThat(boot.bot === null, 'Fresh installation must not select or initialize the first imported Bot');
  requireThat(boot.features?.persistentBotRosters === true && boot.features?.persistentGroupRosters === true, 'Authoritative roster capabilities missing');
  requireThat(boot.bots.every(bot => typeof bot.chat === 'boolean' && typeof bot.work === 'boolean'), 'Roster flags must be authoritative booleans');
  const providers = json(await get(port, '/api/providers'), 'Provider list');
  const groups = json(await get(port, '/api/dimension/groups'), 'Group list');
  const sessions = json(await get(port, '/api/dimension/work/sessions?limit=50'), 'Work sessions');
  const plugins = json(await get(port, '/api/dimension/plugins'), 'Plugin list');
  for (const [label, rows] of [['providers', providers], ['groups', groups.groups], ['runs', sessions.runs], ['plugins', plugins.plugins]])
    requireThat(Array.isArray(rows) && rows.length === 0, 'Expected empty ' + label);
  const software = json(await get(port, '/api/dimension/work/software'), 'Software list');
  requireThat(Array.isArray(software.apps) && software.apps.some(app => app.id === 'chrome' && app.executable === '/usr/bin/google-chrome'), 'Public Chrome registration missing');
  const apps = json(await get(port, '/api/dimension/app-bridge'), 'Application list');
  requireThat(Array.isArray(apps.apps) && Array.isArray(apps.jobs) && apps.jobs.length === 0, 'Application list or empty job contract mismatch');
  const botsHash = sha(JSON.stringify([...boot.bots].sort((a, b) => String(a.id).localeCompare(String(b.id)))));
  const desktops = await desktopCount();
  requireThat(desktops === 0, 'Read-only startup must not create imported Bot desktop directories');
  return { version: info.version, identities: boot.bots.length, identityMetadataSha256: botsHash,
    selectedBot: false, botDesktopDirectories: desktops,
    chatRoster: boot.bots.filter(bot => bot.chat).length, workRoster: boot.bots.filter(bot => bot.work).length,
    providers: providers.length, groups: groups.groups.length, runs: sessions.runs.length, plugins: plugins.plugins.length,
    softwareCount: software.apps.length, softwareSha256: sha(JSON.stringify(software.apps)),
    applicationCount: apps.apps.length, applicationJobs: apps.jobs.length, applicationsSha256: sha(JSON.stringify(apps.apps)) };
}
async function normalQuit() {
  if (!current || current.child.exitCode !== null || current.spawnError) return;
  await verifyEntrypoint();
  const rows = await inventory();
  requireThat(rows.some(row => row.pid === current.child.pid && same(row.path || '.', host)), 'Refusing to signal an unowned or replaced host');
  observe(rows, 'before-normal-quit');
  const quit = launch('quit', ['--quit']);
  requireThat(await bounded(quit.ended, 15000, 'normal quit launcher') === 0, 'Normal quit launcher failed');
  requireThat(await bounded(current.ended, 30000, 'owned host shutdown') === 0, 'Owned host did not exit cleanly');
  await until(async () => {
    const remaining = await inventory();
    return remaining.length === 0;
  }, 'owned backend/WebView2/plugin descendants exit', 30000, true);
  current = null;
}
try {
  await plain(installRoot, true); await plain(host); await plain(configFile); await plain(data, true); await plain(payload, true);
  const bytes = await readFile(configFile); configHash = sha(bytes); config = json(bytes, 'Root configuration');
  const configKeys = new Set(['backend', 'ui', 'data', 'loader', 'icon', 'splash', 'node', 'pluginHost', 'desktopHelper', 'sandboxDistribution', 'desktopHomeRoot']);
  requireThat(config && typeof config === 'object' && !Array.isArray(config) && Object.keys(config).every(key => configKeys.has(key)), 'Unexpected root configuration fields or debugging/provider configuration');
  requireThat(config.data === 'data' && config.desktopHomeRoot === '/home/dimension' && config.sandboxDistribution === 'dimension-sandbox', 'Installed data/Linux home/distribution contract mismatch');
  for (const key of ['backend', 'ui', 'loader', 'icon', 'splash', 'node', 'pluginHost', 'desktopHelper']) {
    const value = config[key]; requireThat(typeof value === 'string' && !path.isAbsolute(value), 'Installed paths must be relative payload paths');
    const normalized = value.replaceAll('\\', '/');
    requireThat(normalized.startsWith(releaseRelative + '/') && !normalized.split('/').some(part => !part || part === '.' || part === '..'), 'Installed path escapes the expected release payload');
    await plain(path.resolve(installRoot, value), key === 'ui');
  }
  requireThat(config.backend.replaceAll('\\', '/') === releaseRelative + '/native/DImensionagent-native.exe', 'Unexpected installed backend location');
  requireThat(config.ui.replaceAll('\\', '/') === releaseRelative + '/ui', 'Unexpected installed UI location');
  requireThat(await hashFile(path.resolve(installRoot, config.backend)) === expected.native, 'Installed native SHA mismatch');
  requireThat(await hashFile(host) === expected.host && await hashFile(path.join(payload, 'DImensionagent.exe')) === expected.host, 'Root/payload host SHA mismatch');
  const manifestBytes = await readFile(path.join(payload, 'package-manifest.json'));
  requireThat(sha(manifestBytes) === expected.manifest, 'Installed manifest SHA mismatch');
  manifest = json(manifestBytes, 'Installed manifest');
  requireThat(manifest.format === 'dimension-native-release-candidate' && manifest.status === 'frozen' && Array.isArray(manifest.files) && manifest.fileCount === manifest.files.length, 'Installed manifest is not a frozen package');
  requireThat(manifest.files.some(file => file.path === 'native/DImensionagent-native.exe' && file.sha256 === expected.native), 'Native entry missing from manifest');
  requireThat(manifest.files.some(file => file.path === 'DImensionagent.exe' && file.sha256 === expected.host), 'Host entry missing from manifest');
  report.configurationSha256 = configHash; report.manifestFiles = manifest.fileCount;
  const before = await inventory();
  requireThat(before.length === 0, 'Existing installation client/backend/WebView2 or other installation executable detected; refusing to launch or stop it');
  requireThat(await desktopCount() === 0, 'Expected new native data without Bot desktop directories');
  check('Exact installed root/config/native/host/manifest and Linux home are validated; no pre-existing installation process is touched');

  for (let cycle = 0; cycle < 2; ++cycle) {
    const offset = await logOffset(); await verifyEntrypoint();
    current = launch('host', ['--background']);
    try {
      const service = await ready(offset); const observed = await state(service.port);
      if (cycle === 1) requireThat(JSON.stringify(observed) === JSON.stringify(report.cycles[0].state), 'Read-only counts/metadata hashes changed across restart');
      report.cycles.push({ cycle, hostPid: current.child.pid, ...service, state: observed });
      check('Cycle ' + (cycle + 1) + ': hidden Win32/WebView2 uses the expected payload and exposes 598 identities with empty providers/groups/tasks/plugins');
      if (cycle === 0) {
        const uiEntries = manifest.files.filter(file => file.path.startsWith('ui/') && /\.(?:html|js|css|png|ico|svg|webp|jpg|jpeg|gif|woff2?)$/i.test(file.path));
        requireThat(uiEntries.some(file => file.path === 'ui/index.html') && uiEntries.some(file => file.path === 'ui/app.js'), 'Manifest must name the real entry UI');
        for (const item of uiEntries) {
          const rel = item.path.slice(3), file = path.resolve(payload, item.path);
          requireThat(within(file, path.join(payload, 'ui')), 'UI manifest entry escapes payload'); await plain(file);
          const installedBytes = await readFile(file), served = await get(service.port, '/dimension-ui/' + rel.split('/').map(encodeURIComponent).join('/'));
          requireThat(sha(installedBytes) === item.sha256 && served.equals(installedBytes), 'HTTP UI bytes do not match the installed manifest');
        }
        report.uiFilesCompared = uiEntries.length;
        check('HTTP UI entry, scripts and visual assets match the installed payload bytes and manifest hashes');
        await verifyEntrypoint(); const duplicate = launch('duplicate', ['--background']);
        requireThat(await bounded(duplicate.ended, 15000, 'duplicate background launcher') === 0, 'Duplicate background launcher failed');
        const rows = await inventory(); observe(rows, 'duplicate-background');
        requireThat(rows.filter(row => same(row.path || '.', host)).length === 1 && rows.some(row => row.pid === current.child.pid), 'Duplicate startup changed the owned host instance');
        requireThat(rows.filter(row => same(row.path || '.', path.resolve(installRoot, config.backend))).length === 1 && rows.some(row => row.pid === service.backendPid), 'Duplicate startup changed the owned backend instance');
        check('Repeated background startup reuses the same host/backend without creating another client');
      }
      await normalQuit();
      check('Cycle ' + (cycle + 1) + ': normal --quit clears the owned host, backend, WebView2 and plugin children');
    } finally { retainLog(await newLog(offset), cycle); }
  }
  await verifyEntrypoint();
  requireThat(await hashFile(path.resolve(installRoot, config.backend)) === expected.native && await hashFile(path.join(payload, 'package-manifest.json')) === expected.manifest, 'Installed binaries or manifest changed during smoke');
  report.ok = true;
} catch (error) {
  report.failures.push({ name: error.name || 'Error', message: error.message || 'Installed smoke failed' }); process.exitCode = 1;
} finally {
  // Normal quit only for the exact child we launched. No taskkill, forced kill,
  // rollback, configuration rewrite or signalling an unrelated existing client.
  if (current?.child.exitCode === null && !current.spawnError) {
    try { await normalQuit(); }
    catch (error) { report.ok = false; process.exitCode = 1; report.failures.push({ name: 'CleanupFailure', message: error.message }); }
  }
  report.processes = launchers.map(entry => ({ kind: entry.kind, pid: entry.child.pid, args: entry.args,
    exitCode: entry.child.exitCode, signal: entry.child.signalCode, spawnError: entry.spawnError,
    stdoutBytes: entry.stdout.length, stdoutSha256: sha(entry.stdout), stderrBytes: entry.stderr.length, stderrSha256: sha(entry.stderr) }));
  report.ownedProcessCount = owned.size;
  try { const rows = await inventory(); report.remainingInstallationProcessCount = rows.length; if (rows.length && launchers.some(entry => entry.kind === 'host')) { report.ok = false; process.exitCode = 1; report.failures.push({ name: 'ResidualProcesses', message: 'Installation process remains; no unowned process was killed' }); } }
  catch { report.ok = false; process.exitCode = 1; report.failures.push({ name: 'InventoryFailure', message: 'Final process state could not be verified' }); }
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(output, 'diagnostics.json'), JSON.stringify({ api: report.api, logEvents: report.logEvents, processes: report.processes, failures: report.failures }, null, 2));
  console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, failures: report.failures.length, output }));
}
