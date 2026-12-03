// Native Windows regression. Run with --bundle <client payload> --output <isolated test directory>.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const bundle = path.resolve(args.get('--bundle'));
const output = path.resolve(args.get('--output'));
const exe = path.resolve(args.get('--host') || path.join(bundle, 'DImensionagent.exe'));
const source = JSON.parse(await readFile(path.join(bundle, 'native-client.json'), 'utf8'));
const liveConfig = Object.fromEntries(Object.entries(source).map(([key, value]) => [key, path.resolve(bundle, value)]));
if (args.has('--backend')) liveConfig.backend = path.resolve(args.get('--backend'));
if (args.has('--ui')) liveConfig.ui = path.resolve(args.get('--ui'));
await mkdir(output, { recursive: true });
const run = await mkdtemp(path.join(output, 'takeover-'));
const config = path.join(run, 'native-client.json');
await mkdir(path.join(run, 'runtime/webview2'), { recursive: true });
await copyFile(liveConfig.loader, path.join(run, 'runtime/webview2/WebView2Loader.dll'));

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function waitFor(check, label) {
  const deadline = Date.now() + 25000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) { lastError = error; }
    await delay(120);
  }
  throw new Error(`Timed out waiting for ${label}`, { cause: lastError });
}
const reservation = createServer();
const debugPort = await listen(reservation);
await new Promise(resolve => reservation.close(resolve));
await writeFile(config, JSON.stringify({ ...liveConfig, data: path.join(run, 'data'), debugPort }));
let pageLoads = 0;
const fixture = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  if (request.url !== '/agent') {
    response.end('<!doctype html><title>Other browser tab</title><p>Another tab</p>');
    return;
  }
  pageLoads++;
  response.end(`<!doctype html><title>Agent browser takeover fixture</title>
    <input id="draft"><p id="scroll"></p><div style="height:4000px"></div>
    <script>
      document.querySelector('#draft').value = 'unsent fixture draft';
      scrollTo(0, 480);
      const showScroll = () => document.querySelector('#scroll').textContent = 'scrollY=' + scrollY;
      addEventListener('scroll', showScroll);
      showScroll();
    </script>`);
});
const fixtureOrigin = 'http://127.0.0.1:' + await listen(fixture);
const launch = mode => spawn(exe, [mode, '--config', config], { cwd: run, windowsHide: true, stdio: 'ignore' });
const client = launch('--background');
await once(client, 'spawn');
const clientExit = once(client, 'exit');
let ws;
try {
  const debugOrigin = 'http://127.0.0.1:' + debugPort;
  const target = await waitFor(async () => {
    const targets = await fetch(debugOrigin + '/json/list').then(response => response.json());
    return targets.find(target => target.type === 'page' && target.url.startsWith('http://127.0.0.1:'));
  }, 'the actual desktop WebView2');
  const origin = new URL(target.url).origin;
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, 'open');
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const result = JSON.parse(event.data);
    pending.get(result.id)?.(result);
  });
  async function evaluate(expression) {
    const id = ++sequence;
    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error('CDP timed out')); }, 5000);
      pending.set(id, message => { clearTimeout(timeout); pending.delete(id); resolve(message); });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    assert(!result.error && !result.result.exceptionDetails, JSON.stringify(result));
    return result.result.result.value;
  }
  async function browserApi(route, body, expectedStatus = 200) {
    const response = await fetch(origin + '/api/dimension/browser-engine/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    assert.equal(response.status, expectedStatus, await response.clone().text());
    return response.json();
  }
  await waitFor(() => evaluate('typeof window.__dimensionSyncBrowser === "function"'), 'the Work browser bridge');
  const sessionId = 'work-takeover-fixture';
  const url = fixtureOrigin + '/agent';
  const pane = command => browserApi('pane', { sessionId, command });
  assert.equal((await browserApi('navigate', { sessionId, url })).ok, true);
  const display = payload => evaluate(`window.__dimensionSyncBrowser(${JSON.stringify({ ...payload, autoReveal: true })})`);
  await display({ sessionId, url });
  const takeover = '.wb-tool-btn.is-takeover';
  const button = () => evaluate(`document.querySelector('${takeover}')?.textContent`);
  const click = () => evaluate(`document.querySelector('${takeover}').click(); true`);
  await waitFor(async () => (await pane('state')).ok, 'the embedded agent page');
  await waitFor(() => evaluate(`!document.querySelector('${takeover}').disabled`), 'enabled takeover');
  await delay(350);
  const captureBefore = await pane('capture-context');
  const field = context => context.interactive.find(item => item.selector === '#draft').text;
  const scroll = context => Number(context.text.match(/scrollY=([\d.]+)/)?.[1]);
  const initialScroll = scroll(captureBefore);
  assert.equal(field(captureBefore), 'unsent fixture draft');
  assert(initialScroll >= 400, `Fixture had not scrolled: ${initialScroll}`);
  await click();
  await waitFor(async () => /交还代理|Return control/.test(await button()), 'manual control');
  const whileManual = await browserApi('navigate', { sessionId, url: fixtureOrigin + '/blocked' }, 400);
  assert.equal(whileManual.ok, false);
  assert.match(whileManual.error, /接管/);
  const during = await pane('capture-context');
  assert.equal(field(during), field(captureBefore));
  assert.equal(scroll(during), initialScroll, 'Taking over must preserve the current scroll position');
  await click();
  await waitFor(async () => (await pane('state')).manualControl === false, 'returning control');
  await waitFor(async () => /接管此页|Take over this page/.test(await button()), 'the toolbar acknowledges hand-back');
  await display({ url: fixtureOrigin + '/ordinary' });
  await waitFor(async () => !(await pane('state')).ok, 'leaving the agent tab');
  await click();
  await display({ sessionId, url });
  await waitFor(async () => (await pane('state')).ok, 'returning to the same agent page');
  await delay(350);
  const after = await pane('capture-context');
  assert.equal(field(after), field(captureBefore));
  assert(Math.abs(scroll(after) - initialScroll) <= 1, 'Returning to the tab must preserve scrolling');
  assert.equal(pageLoads, 1, 'Takeover and tab switching must preserve the existing document');
  assert.equal((await browserApi('navigate', { sessionId, url: fixtureOrigin + '/after-release' })).ok, true);
  console.log('PASS native embedded takeover, retained draft and scroll, ordinary tab, and hand-back');
} finally {
  ws?.close();
  fixture.closeAllConnections();
  fixture.close();
  if (client.exitCode === null) await once(launch('--quit'), 'exit');
  await clientExit;
}
