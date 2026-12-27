// node tests/group-history-browser.mjs --exe ... --ui ... --output ...
// Use an isolated native database and the actual history endpoint for every page.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { delay, excluded, parseOptions, rawImport, startNative, until } from './archive-export-api.mjs';
import { startBrowser } from './native-browser-fixture.mjs';

const args = parseOptions();
for (const key of ['exe', 'ui', 'output']) assert(args.get(key), 'Missing --' + key);
const out = path.resolve(args.get('output'));
await mkdir(out, { recursive: true });
const output = await mkdtemp(path.join(out, 'group-history-'));
const cfg = { executable: path.resolve(args.get('exe')), ui: path.resolve(args.get('ui')),
  label: 'group-history', processes: [], output, data: path.join(output, 'state') };
const app = await startNative(cfg);
let page;
try {
  const owner = 'reader-owner', groupId = 'reader-group', members = [owner, 'reader-guest'];
  const messages = Array.from({length: 90}, (_, i) => ({
    id: String(i + 1), text: '历史消息 ' + (i + 1), actor: i < 30 ? 'user' : 'bot',
    createdAtMs: String(1700000000000 + i)
  }));
  await rawImport(app, {
    format: 'dimension-conversation-archive', version: 3, coverage: 'conversation-and-group-data', excludedTypes: [...excluded],
    bots: members.map(id => ({id, name: id, persona: 'Synthetic conversation', inChat: true, inWork: false})),
    groups: [{id: groupId, name: '阅读位置测试', ownerId: owner, members, admins: [], historyMembers: members,
      inChat: true, inWork: false, deleted: false, revision: '1', seal: {shape: 'round-seal', color: 'persimmon'}}],
    conversations: [{ botId: owner, groupId, mode: 'chat', messages }], memories: [], midMemories: []
  }, 'group-history-test');
  page = await startBrowser(cfg, app.origin, args.get('chrome'));
  const {click, evaluate: ev} = page;
  const wait = (expr, label) => until(() => ev(expr), label, 12000);
  await wait('window.__dimensionAppStarted && !document.querySelector("#bootSplashCurtain:not(.is-leaving)")', 'native UI ready');
  if (await ev("modeSwitch.textContent.trim().toLowerCase() !== 'chat'")) {
    await click('#brandModeBtn');
    await click('[data-brand-target=chat]');
  }
  const selector = '#groupList [data-group-id="reader-group"]';
  await click(selector);
  await wait('transcript.querySelectorAll(".gmsg").length === 30 && transcript.scrollTop > 0 && Math.abs(transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop) <= 1', 'entry at latest message');
  console.log('PASS Group entry follows the newest message by default');
  await click('#botList [data-id="reader-owner"]');
  await wait('!transcript.querySelector(".gmsg")', 'exit group');

  // Click before the very first paint. Message headers may merge at the
  // page boundary, so compare the actual text bubble rather than the row.
  await ev(`(() => {
    const root = document.getElementById('transcript');
    window.readEarlier = () => {
      root.scrollTop = 0;
      const row = root.querySelector('.gmsg');
      const before = { id: row.dataset.messageId, y: row.querySelector('.gmsg-bubble').getBoundingClientRect().top };
      root.querySelector('.group-history-more').click();
      return before;
    };
    const mounted = new MutationObserver(() => {
      if (!root.querySelector('.group-history-more') || root.querySelectorAll('.gmsg').length !== 30) return;
      mounted.disconnect();
      window.firstPage = window.readEarlier();
    });
    mounted.observe(root, {childList: true});
  })()`);
  await click(selector);
  for (const count of [60, 90]) {
    await wait('transcript.querySelectorAll(".gmsg").length === ' + count, 'group page ' + count);
    const before = await ev('window.firstPage');
    // The old group-only timer used to fire 120 ms after entering the group.
    await delay(200);
    const rows = await ev(`Array.from(transcript.querySelectorAll('.gmsg'), row => ({
      id: row.dataset.messageId, text: row.querySelector('.gmsg-bubble').textContent.trim(),
      y: row.querySelector('.gmsg-bubble').getBoundingClientRect().top
    }))`);
    assert.deepEqual(rows.map(r => r.text), messages.slice(-count).map(m => m.text));
    assert.equal(new Set(rows.map(r => r.id)).size, count);
    const delta = rows.find(r => r.id === before.id).y - before.y;
    assert(Math.abs(delta) <= 1, 'Group history shifted by ' + delta + ' CSS pixels');
    assert.equal(await ev('!!transcript.querySelector(".group-history-more")'), count < 90);
    assert.equal(await ev('transcriptJumpBtn.hidden'), true);
    console.log('PASS', count, 'messages in order, reader movement', delta, 'px');
    if (count < 90) await ev('window.firstPage = window.readEarlier()');
  }
  assert.deepEqual(page.exceptions, []);
  assert.deepEqual(page.blockedExternal, []);
  assert(!page.requests.some(r => r.method === 'POST' && /\/(runs|completions|send|say)$/.test(r.pathname)));
  console.log('PASS No errors, external lookups or sends while reading history');
} finally {
  try { await page?.stop(); } finally { await app.stop(); }
}
