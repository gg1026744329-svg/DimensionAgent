// Isolated headless Chrome. CDP input targets this test page only; no host input.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { until } from './archive-export-api.mjs';

export class Cdp {
  constructor(socket, exceptions) {
    this.socket = socket; this.sequence = 0; this.pending = new Map(); this.listeners = new Map();
    socket.addEventListener('message', event => {
      const value = JSON.parse(event.data);
      if (value.id) {
        const item = this.pending.get(value.id); if (!item) return;
        this.pending.delete(value.id); clearTimeout(item.timer);
        if (value.error) item.reject(Error(JSON.stringify(value.error))); else item.resolve(value.result);
      } else for (const handler of this.listeners.get(value.method) || [])
        Promise.resolve(handler(value.params)).catch(error => exceptions.push(error.message));
    });
    socket.addEventListener('close', () => {
      for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(Error('CDP closed')); }
      this.pending.clear();
    });
  }
  static async connect(url, exceptions) { const socket = new WebSocket(url); await once(socket, 'open'); return new Cdp(socket, exceptions); }
  on(method, handler) { const list = this.listeners.get(method) || []; list.push(handler); this.listeners.set(method, list); }
  call(method, params = {}) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 15000);
      this.pending.set(id, { resolve, reject, timer }); this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
}

// Pause a single settings PATCH in this test page, without changing the native server.
export async function holdPermissionSave(browser, botId, mode) {
  const evaluate = browser.evaluate;
  const id = JSON.stringify(randomUUID());
  await evaluate(`(() => {
    const original = window.fetch;
    const gates = window.__testPermissionGates ??= {};
    const gate = gates[${id}] = {held:false};
    window.fetch = function(input, options = {}) {
      const url = new URL(input, location.href);
      if (url.pathname === '/api/dimension/work/settings' && options.method === 'PATCH') {
        const value = JSON.parse(options.body);
        if (value.botId === ${JSON.stringify(botId)} && value.approvalMode === ${JSON.stringify(mode)}) {
          window.fetch = original;
          gate.held = true;
          return new Promise(resolve => {
            const unavailable = () => Response.json({error:'Test permission save failed'}, {status:503});
            gate.release = outcome => resolve(outcome === 'lost-response'
              ? original.call(window, input, options).then(async r => { await r.text(); return unavailable(); })
              : outcome ? original.call(window, input, options) : unavailable());
          });
        }
      }
      return original.call(window, input, options);
    };
  })()`);
  return {
    held: () => until(() => evaluate(`window.__testPermissionGates[${id}].held`), 'permission save held'),
    release: outcome => evaluate(`window.__testPermissionGates[${id}].release(${JSON.stringify(outcome)})`),
  };
}

export async function startBrowser(config, origin, chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe') {
  const profile = path.join(config.output, 'chrome-profile');
  await mkdir(profile, { recursive: true });
  const debuggerFile=path.join(profile,'DevToolsActivePort');
  const previous=await readFile(debuggerFile,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
  const child = spawn(chromePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--window-size=1440,1300', '--force-device-scale-factor=1', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-default-apps', '--disable-extensions', '--disable-client-side-phishing-detection',
    '--disable-breakpad', '--disable-features=OptimizationHints,MediaRouter', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', 'about:blank'],
    { cwd: config.output, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TEMP: path.join(config.output, 'temp'), TMP: path.join(config.output, 'temp') } });
  const processEntry = { label: 'chrome', child, stdout: '', stderr: '' }; config.processes.push(processEntry);
  child.stdout.on('data', bytes => { processEntry.stdout += bytes; }); child.stderr.on('data', bytes => { processEntry.stderr += bytes; });
  child.on('error', error => { processEntry.error = error; });
  const {pages,browser} = await until(async () => {
    if (processEntry.error) throw Object.assign(processEntry.error, { fatal: true });
    if (child.exitCode!==null) throw Object.assign(Error('Test Chrome exited before opening its debugger'),{fatal:true});
    const announced = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)(\/devtools\/browser\/[a-zA-Z0-9-]+)/.exec(processEntry.stderr);
    const record=announced ? null : await readFile(debuggerFile,'utf8');
    if(!announced && (!record.trim()||record===previous))return false;
    const [port,endpoint]=announced ? announced.slice(1) : record.trim().split(/\r?\n/);
    if(!/^\d+$/.test(port)||!endpoint?.startsWith('/devtools/browser/'))return false;
    const origin='http://127.0.0.1:'+port;
    const browser=await (await fetch(origin+'/json/version',{signal:AbortSignal.timeout(3000)})).json();
    if(new URL(browser.webSocketDebuggerUrl).pathname!==endpoint)return false;
    const pages=await (await fetch(origin+'/json/list',{signal:AbortSignal.timeout(3000)})).json();
    return pages.some(p=>p.type==='page')&&{pages,browser};
  }, 'Chrome debugging port',45000).catch(async error=>{
    // This child has its own fixture profile. startBrowser cannot hand it back on a failed launch.
    if(child.pid && child.exitCode===null && child.signalCode===null)
      await promisify(execFile)('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true}).catch(()=>{});
    throw error;
  });
  const page = pages.find(value => value.type === 'page'); assert(page);
  const exceptions = [], requests = [], responses = [], blockedExternal = [], screenshots = [];
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl, exceptions), browserCdp = await Cdp.connect(browser.webSocketDebuggerUrl, exceptions);
  cdp.on('Runtime.exceptionThrown', value => exceptions.push(value.exceptionDetails.exception?.description || value.exceptionDetails.text));
  cdp.on('Network.requestWillBeSent', value => {
    const url = new URL(value.request.url), request = value.request;
    let body; try { body = request.postData ? JSON.parse(request.postData) : undefined; } catch {}
    requests.push({ id: value.requestId, pathname: url.pathname, query: url.search, method: request.method, body });
  });
  cdp.on('Network.responseReceived', value => responses.push({ id: value.requestId, pathname: new URL(value.response.url).pathname, status: value.response.status }));
  let failNextRequest = null;
  cdp.on('Fetch.requestPaused', async value => {
    const url = new URL(value.request.url);
    if (failNextRequest?.(value.request)) {
      failNextRequest = null;
      await cdp.call('Fetch.failRequest', { requestId: value.requestId, errorReason: 'Failed' });
    } else if (['http:', 'https:'].includes(url.protocol) && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
      blockedExternal.push(url.origin); await cdp.call('Fetch.failRequest', { requestId: value.requestId, errorReason: 'BlockedByClient' });
    } else {
      try { await cdp.call('Fetch.continueRequest', { requestId: value.requestId }); }
      catch (error) {
        // Chrome withdraws pending requests when the live preview replaces its iframe.
        if (error.message !== '{"code":-32602,"message":"Invalid InterceptionId."}') throw error;
      }
    }
  });
  await cdp.call('Runtime.enable'); await cdp.call('Network.enable'); await cdp.call('Page.enable');
  await cdp.call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await cdp.call('Page.navigate', { url: origin + '/dimension-ui/' });
  const evaluate = expression => cdp.evaluate(expression);
  async function click(selector, button = 'left', { scroll = true } = {}) {
    let previous;
    const point = await until(async () => {
      const current = await evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)});if(!el||el.hidden||el.disabled)return null;
        const hit=()=>{const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,top=document.elementFromPoint(x,y);return r.width>0&&r.height>0&&top&&(top===el||el.contains(top))?{x,y}:null};
        const visible=hit();if(visible||!${!!scroll})return visible;el.scrollIntoView({block:'center',inline:'nearest'});return hit()})()`);
      const stable = current && previous && Math.abs(current.x - previous.x) < 0.5 && Math.abs(current.y - previous.y) < 0.5;
      if(current&&!stable)await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',...current});
      previous = current; return stable ? current : null;
    }, 'clickable ' + selector);
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button, clickCount: 1, ...point });
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button, clickCount: 1, ...point });
  }
  async function replace(selector, text) {
    await click(selector);
    await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await cdp.call('Input.insertText', { text });
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`), text);
  }
  async function screenshot(name) {
    const result = await cdp.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(config.output, name + '.png'); await writeFile(file, Buffer.from(result.data, 'base64')); screenshots.push(file);
  }
  async function closeEditor() {
    if (await evaluate('!document.querySelector("#modal").hidden')) {
      await click('#modal [data-close]'); await until(() => evaluate('document.querySelector("#modal").hidden'), 'editor closed');
    }
  }
  async function openMemory() {
    await closeEditor();
    if (await evaluate('document.querySelector("#drawer").hidden')) await click('#identityBtn');
    await click('[data-open="memory"]'); await until(() => evaluate('!!document.querySelector("#saveMidMemory")'), 'native memory editor');
  }
  async function stop() {
    if (child.exitCode === null) {
      await browserCdp.call('Browser.close').catch(() => {});
      await until(() => child.exitCode !== null, 'Chrome shutdown', 10000);
    }
    cdp.socket.close(); browserCdp.socket.close();
    const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$ErrorActionPreference='Stop'; $timer=[Diagnostics.Stopwatch]::StartNew();
       do {
         $left=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:DIMENSION_TEST_CHROME_PROFILE) });
         if(!$left.Count){exit 0}; Start-Sleep -Milliseconds 150
       } while($timer.Elapsed.TotalSeconds -lt 8);
       $left | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress`],
      { cwd: config.output, windowsHide: true, timeout: 15000, env: { ...process.env, DIMENSION_TEST_CHROME_PROFILE: profile } });
    assert.equal(result.stdout.trim(), '', 'No residual test Chrome processes');
    assert.equal(child.exitCode, 0, 'Chrome exits normally');
  }
  return { cdp, evaluate, click, replace, screenshot, closeEditor, openMemory, stop, exceptions, requests, responses, blockedExternal, screenshots,
    failNext: predicate => { failNextRequest = predicate; } };
}
