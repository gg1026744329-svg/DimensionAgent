// A real native host, an isolated Chrome profile and synthetic records only.
// node tests/desktop-interface-browser.mjs --exe ... --ui ... --output ...
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { delay, parseOptions, startNative, until } from './archive-export-api.mjs';
import { startBrowser } from './native-browser-fixture.mjs';

const args = parseOptions();
for (const key of ['exe', 'ui', 'output']) assert(args.get(key), 'Missing --' + key);
const out = path.resolve(args.get('output'));
await mkdir(out, { recursive: true });
const output = await mkdtemp(path.join(out, 'desktop-'));
const cfg = { executable: path.resolve(args.get('exe')), ui: path.resolve(args.get('ui')),
  label: 'desktop', processes: [], output, data: path.join(output, 'state') };
const pass = message => console.log('PASS', message);
const app = await startNative(cfg);
let page;
try {
  page = await startBrowser(cfg, app.origin, args.get('chrome'));
  const { cdp, click, evaluate: ev, replace } = page;
  const wait = (expr, label) => until(() => ev(expr), label || expr, 12000);
  const visible = sel => wait(`!!document.querySelector(${JSON.stringify(sel)})?.getClientRects().length`, sel);
  const view = (width, height) => cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const key = async (key, code, keyCode, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await cdp.call('Input.dispatchKeyEvent', { type, key, code, modifiers, windowsVirtualKeyCode: keyCode });
    }
  };
  await wait('window.__dimensionAppStarted && !document.querySelector("#bootSplashCurtain:not(.is-leaving)")', 'native UI ready');
  await visible('#brandModeBtn');
  assert.equal(await ev('brandModeMenu.hidden'), true);
  await click('#brandModeBtn');
  await visible('[data-brand-target=chat]');
  await key('End', 'End', 35);
  assert.equal(await ev('document.activeElement.dataset.brandTarget'), 'work');
  await key('Escape', 'Escape', 27);
  assert.equal(await ev('brandModeMenu.hidden && document.activeElement === brandModeBtn'), true);
  await click('#brandModeBtn');
  await click('[data-brand-target=chat]');
  await wait("brandModeTitle.textContent === 'DimensionChat' && brandModeMenu.hidden", 'chat dropdown');
  await wait("document.querySelector('.home-wordmark img')?.naturalWidth > 0", 'wordmark loaded');
  assert.equal(await ev('document.querySelectorAll(".mode-picker :is(img,svg), .home-tools :is(img,svg), #sidebarNewChatBtn svg").length'), 0);
  pass('Text-only mode picker, keyboard dismissal and installed wordmark');
  await visible('.home-person');
  await click('[data-home-action=group]');
  await visible('#createGroupName');
  await key('Escape', 'Escape', 27);
  await wait('!document.querySelector("#createGroupName")?.getClientRects().length', 'group editor closed');
  await click('#sidebarCollapseBtn');
  await click('[data-home-action=search]');
  await wait('document.activeElement.id === "sidebarSearchInput"', 'home search focus');
  await replace('#sidebarSearchInput', 'GPT');
  await wait('document.querySelectorAll("#botList [data-id]").length === 1', 'filtered list');
  await key('Escape', 'Escape', 27);
  await wait('document.querySelectorAll("#botList [data-id]").length > 1', 'filter cleared');
  pass('Group creation can be cancelled and home search expands and focuses the sidebar');

  // A failed load must be recoverable, without showing another conversation's messages.
  page.failNext(req => new URL(req.url).pathname.endsWith('/bots/ai-gpt/history'));
  await click('.home-person[data-id=ai-gpt]');
  await visible('.chat-history-more');
  assert.equal(await ev('document.querySelectorAll("#transcript .bubble").length'), 0);
  assert.match(await ev('document.querySelector(".chat-history-more").textContent'), /重试|retry/i);
  // Only emulate the history payload. Rendering, selection, retry and scrolling run in the client.
  await ev(`(() => {
    const native = window.fetch;
    window.fetch = async (input, options) => {
      const url = new URL(input.url || input, location.href);
      if (!url.pathname.endsWith('/bots/ai-gpt/history')) return native.call(window, input, options);
      const hi = Number(url.searchParams.get('before') || 301) - 1;
      const messages = Array.from({ length: 30 }, (_, i) => {
        const n = hi - 29 + i;
        return { text: '合成消息 ' + n, role: n % 2 ? 'user' : 'assistant', messageId: String(n), botId: 'ai-gpt',
          from: n % 2 ? 'user' : 'GPT', sourceRef: {messageId:String(n)}, mode: 'chat', type:'msg' };
      });
      return Response.json({messages, hasMore: hi > 30});
    };
    window.restoreHistory = () => { window.fetch = native; };
  })()`);
  // Request the next page as soon as the first page mounts. An outstanding
  // scroll-to-bottom animation frame must not win while the request is pending.
  await ev(`(() => {
    const root = document.querySelector('#transcript');
    window.readEarlier = () => {
      root.scrollTop = 0;
      const n = root.querySelector('.bubble');
      const before = [n.dataset.messageId, n.getBoundingClientRect().top];
      root.querySelector('.chat-history-more').click();
      return before;
    };
    const mounted = new MutationObserver(() => {
      if (root.querySelectorAll('.bubble').length !== 30) return;
      mounted.disconnect();
      window.firstReadingPosition = window.readEarlier();
    });
    mounted.observe(root, {childList: true});
  })()`);
  await click('.chat-history-more');
  await wait('!!window.firstReadingPosition','retry succeeds');
  pass('Initial history failure has a working inline retry');

  for (let count = 60; count <= 300; count += 30) {
    const before = await ev(count === 60 ? 'window.firstReadingPosition' : 'window.readEarlier()');
    await wait('document.querySelectorAll("#transcript .bubble").length === ' + count, 'history ' + count);
    const pageState = await ev(`(async () => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const root = document.querySelector('#transcript');
      return {
        ids: Array.from(root.querySelectorAll('.bubble'), el => Number(el.dataset.messageId)),
        buttons: Array.from(root.querySelectorAll('.chat-regen-bar'), el => el.parentElement.dataset.messageId),
        y: root.querySelector('[data-message-id="${before[0]}"]').getBoundingClientRect().top,
        animations: root.getAnimations({subtree:true}).filter(a => a.effect.getTiming().duration > 1 && a.effect.getTiming().iterations !== Infinity).length
      };
    })()`);
    assert.deepEqual(pageState.ids, Array.from({ length: count }, (_, i) => 301 - count + i));
    assert.deepEqual(pageState.buttons, ['300']);
    assert(Math.abs(pageState.y - before[1]) <= 1, 'Reader position must stay within a CSS pixel');
    assert(pageState.animations <= 1, 'Restoring a batch must not animate every bubble');
  }
  await ev('window.restoreHistory(); delete window.firstReadingPosition; delete window.readEarlier');
  pass('Ten pages stay ordered, anchored and limited to one transition with one retry on the newest reply');

  // Exercise the same scrolling surface as the real sidebar at a larger scale.
  const listStats = await ev(`(async () => {
    const {createVirtualList} = await import('/dimension-ui/group-work-ui.js');
    const view = document.createElement('div'), list = document.createElement('nav');
    view.className='sidebar-roster';
    view.style.cssText = 'position:fixed;height:400px;width:250px;top:0;left:0;overflow:auto;visibility:hidden';
    view.appendChild(list);
    document.body.appendChild(view);
    const items = Array.from({length:1200},(_,i)=>({bot:{id:String(i)}}));
    let clicks=0, binds=0;
    const virtual = createVirtualList(list, {
      rowHeight:50,
      renderRow: row => '<button data-id="'+row.bot.id+'">person</button>',
      bind: el => {binds++; el.querySelector('button').onclick=()=>clicks++;}
    });
    try {
      virtual.setRows(items);
      const first = list.querySelector('button');
      for(let i=0;i<20;i++) virtual.setRows(items);
      const same = first === list.querySelector('button');
      first.click();
      const initial = binds;
      virtual.reveal('1199');
      const last = list.querySelector('[data-id="1199"]');
      const found = last && last.getBoundingClientRect().bottom <= view.getBoundingClientRect().bottom+1;
      virtual.setRows(items.slice(0,3));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return {same,clicks,initial,found,size:list.querySelectorAll('button').length,top:view.scrollTop};
    } finally {
      virtual.destroy(); view.remove();
    }
  })()`);
  assert(listStats.same && listStats.found && listStats.initial <= 24, JSON.stringify(listStats));
  assert.equal(listStats.clicks, 1);
  assert.equal(listStats.size, 3);
  assert.equal(listStats.top, 0);
  pass('1,200 rows keep the same button across 20 refreshes, reach the end and shrink after search');

  await replace('#composerInput','尚未发出的草稿');
  await click('#identityBtn');
  await visible('#drawer');
  for (const [width,height,expected] of [[1280,820,'rail'],[740,620,'rail'],[720,620,'rail'],[320,480,'rail'],[1280,820,'rail']]) {
    await view(width,height);
    await wait(`document.querySelector('#workspace').classList.contains('drawer-${expected}')`, 'drawer at '+width);
    await delay(350);
    const layout = await ev(`(() => {
      const rect = s=>document.querySelector(s).getBoundingClientRect();
      const drawer=rect('#drawer'), main=rect('.main-shell');
      const hit = sel=>{const r=rect(sel);return document.querySelector(sel).contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))};
      return [drawer.left>=main.right-1&&drawer.top===main.top&&drawer.height===main.height, hit('#composerInput'),hit('#sendBtn'),hit('#chromeDrawerClose')];
    })()`);
    assert.deepEqual(layout,[true,true,true,true], 'separate and clickable at '+width);
    if (width === 320) {
      const fit = await ev(`(() => {
        const r = id => document.getElementById(id).getBoundingClientRect();
        const input = document.getElementById('composerInput');
        return r('identityPill').right <= r('chromeDrawerClose').left &&
          (!CSS.supports('field-sizing: content') || input.scrollHeight <= input.clientHeight + 1);
      })()`);
      assert(fit, 'Profile and close button are distinct and the wrapped draft is visible');
    }
  }
  await view(740,620);
  await wait("document.querySelector('#workspace').classList.contains('drawer-compact')", 'expanded sidebar takes space');
  await click('#sidebarCollapseBtn');
  await wait("document.querySelector('#workspace').matches('.drawer-rail:not(.drawer-compact)')", 'room after collapse');
  await click('#sidebarExpandBtn');
  await wait("document.querySelector('#workspace').classList.contains('drawer-compact')", 'reflow after expanding again');
  await view(1280,820);
  await delay(340);
  await click('#chromeDrawerClose');
  await wait('document.querySelector("#drawer").hidden');
  assert.equal(await ev('document.querySelector("#composerInput").value'), '尚未发出的草稿');
  pass('Inspector changes orientation without covering the draft or send control');

  await click('#clientSettingsBtn');
  await click('[data-cs-pane=appearance]');
  await click('.cs-motion-opt[data-motion=off]');
  await wait('document.documentElement.dataset.motion === "off"');
  await click('#clientSettingsClose');
  const count = await ev(`(async () => {
    const root=document.querySelector('#transcript'), sample=document.createElement('div');
    sample.className='bubble assistant';root.append(sample);
    await new Promise(r=>requestAnimationFrame(r));
    const n=sample.getAnimations().filter(a=>a.effect.getTiming().duration>1).length;
    sample.remove();return n;
  })()`);
  assert.equal(count,0);
  pass('Motion settings take effect before the next message');
  const folders = await ev(`(async () => {
    const {isRunWorkspace} = await import('/dimension-ui/work-task-groups.js');
    const id='run-123-1';
    return [isRunWorkspace('D:/workspaces/'+id, id), isRunWorkspace('D:/myprojects/'+id,id),
      isRunWorkspace('D:/workspaces/existing',id),isRunWorkspace('D:/workspaces/'+id,'run-123-2')];
  })()`);
  assert.deepEqual(folders,[true,false,false,false]);
  pass('Temporary workspaces must match both the run and the parent path');

  // Replay the WebView2 host protocol. No external page is actually loaded.
  await ev("localStorage.setItem('dimension-agent-shell-mode','work')");
  await cdp.call('Page.addScriptToEvaluateOnNewDocument',{ source:`(() => {
 const bridge = new EventTarget();
 window.boundsCalls = [];
 bridge.postMessage = payload => {
   if (payload.source !== 'dimension-browser') return;
   if (payload.action === 'hello') queueMicrotask(() => bridge.dispatchEvent(new MessageEvent('message',
     {data:{source:'dimension-browser',action:'ready',native:true}})));
   if (payload.action === 'set-bounds') window.boundsCalls.push(payload);
 };
 window.chrome.webview = bridge;
})()` });
  await cdp.call('Page.reload',{ignoreCache:true});
  await wait('window.boundsCalls && window.__dimensionAppStarted && !document.querySelector("#bootSplashCurtain:not(.is-leaving)")','reloaded with native bridge');
  await click('#brandModeBtn');
  await visible('[data-brand-target=work]');
  await click('[data-brand-target=work]');
  await wait("brandModeTitle.textContent === 'DimensionWork' && brandModeMenu.hidden", 'work dropdown');
  await click('#sidebarNewChatBtn');
  await click('#workPlusBtn');
  await click('[data-wplus="browser"]');
  await visible('.wb-url-input');
  await replace('.wb-url-input',app.origin+'/dimension-ui/');
  await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
  await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  const bounds = async (show, label) => {
    await wait(`(() => {
      const entry = boundsCalls.at(-1), box = document.querySelector('.wb-viewport').getBoundingClientRect();
      return entry?.visible === ${show} && entry.id && (!entry.visible || (entry.width>50 && entry.height>50 &&
        ['x','y','width','height'].every(key=>Math.abs(entry[key]-box[key]*devicePixelRatio)<=1)));
    })()`, label);
  };
  await bounds(true,'native viewport matches visible pane');
  await click('#workPlusBtn');
  await bounds(false,'menu covers native page');
  await key('Escape','Escape',27);
  await bounds(true,'unblocked native page');
  await click('#clientSettingsBtn');
  await bounds(false,'settings cover native page');
  await click('#clientSettingsClose');
  await bounds(true,'native page restored after settings');
  await view(560,670);
  await wait("document.querySelector('#workspace').classList.contains('work-dock-compact')");
  await bounds(true,'compact viewport remains visible');
  assert(!page.responses.some(r => r.pathname.endsWith('/draft-inbox') && r.status>=400));
  pass('WebView2 bounds follow menu, settings and compact layout. No draft recovery against a placeholder bot.');
  assert.deepEqual(page.exceptions, []);
  assert.deepEqual(page.blockedExternal, []);
  assert(!page.requests.some(r => r.method === 'POST' && /\/(runs|completions|send|use)$/.test(r.pathname)));
  pass('No uncaught errors, external services or unintended sends');
} finally {
  try { await page?.stop(); } finally { await app.stop(); }
}
