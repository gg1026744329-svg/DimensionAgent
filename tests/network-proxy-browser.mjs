import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { startNative, until } from './archive-export-api.mjs';
import { startBrowser } from './native-browser-fixture.mjs';

const [executable, ui, root] = process.argv.slice(2);
await mkdir(root, {recursive: true});
const output = await mkdtemp(path.join(root, 'proxy-browser-'));
await mkdir(path.join(output, 'temp'));
const requests = [];
const proxy = createServer((req, res) => {
  requests.push(req.url);
  res.writeHead(200, {'content-type': 'application/json'});
  res.end(JSON.stringify({data: [{id: 'via-test-proxy'}]}));
});
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
const address = 'http://127.0.0.1:' + proxy.address().port;
const open = () => startNative({label: 'proxy', executable, ui, output, data: path.join(output, 'data')});
let app, browser;
try {
  app = await open();
  await app.api('/api/dimension/network-proxy', {mode: 'none', applyToSandbox: false}, 'PUT');
  browser = await startBrowser({output, processes: []}, app.origin);
  await browser.click('#clientSettingsBtn');
  await browser.click('button[data-cs-pane="network-proxy"]');
  const waitFor = (expression, label) => until(() => browser.evaluate(expression), label);
  await waitFor("document.querySelector('.np-mode-btn:nth-child(3)[aria-checked=true]') !== null", 'read direct mode');
  await browser.click('.np-mode-btn:nth-child(2)');
  const saved = () => waitFor("document.querySelector('.np-status.is-ok') !== null", 'proxy settings applied');
  await saved();
  await browser.replace('#npProxyUrlInput', address);
  await browser.click('.np-card-head .np-btn');
  await saved();
  assert.equal(await browser.evaluate("document.querySelector('#npProxyUrlInput').value"), address,
    'Refreshing computer proxy status preserves the typed address');
  await browser.click('.np-btn.is-primary');
  await saved();
  await app.api('/api/providers', {name: 'gray-proxy', entry: {kind: 'openai-chat-compat',
    baseUrl: 'http://gray-target.invalid/v1', spec: {model: 'fixture'}}, secretValue: 'synthetic'});
  const catalog = () => app.api('/api/providers/gray-proxy/models', {});
  assert((await catalog()).models.includes('via-test-proxy'));
  assert(requests.includes('http://gray-target.invalid/v1/models'));
  await browser.replace('#npProxyUrlInput', 'http://127.0.0.1:99999');
  await browser.click('.np-btn.is-primary');
  await waitFor("document.querySelector('.np-status.is-error') !== null", 'invalid port feedback');
  assert.equal((await app.api('/api/dimension/network-proxy')).effective.activeProxyUrl, address);
  await browser.click('.np-mode-btn:nth-child(3)');
  await saved();
  const count = requests.length;
  assert.equal((await catalog()).catalog.status, 'error');
  assert.equal(requests.length, count);
  await browser.stop();
  browser = null;
  await app.stop();
  app = await open();
  assert.equal((await app.api('/api/dimension/network-proxy')).settings.mode, 'none');
  console.log('PASS browser proxy refresh, save, model traffic, invalid input, direct mode and restart');
} finally {
  try { if (browser) await browser.stop(); }
  finally { try { if (app) await app.stop(); } finally { proxy.close(); } }
}
