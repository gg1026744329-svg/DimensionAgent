// Run with absolute paths to the backend, UI folder and an isolated output folder.
// A loopback fixture supplies all replies, including a deliberately stalled call.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { startNative, until, delay } from './archive-export-api.mjs';
import { startBrowser } from './native-browser-fixture.mjs';
import { startFixture } from './app-integration.mjs';
const [exe, ui, root] = process.argv.slice(2);
assert([exe, ui, root].every((p) => path.isAbsolute(p)));
await mkdir(root, { recursive: true });
const output = await mkdtemp(path.join(root, 'screen-'));
await mkdir(path.join(output, 'temp'));
const cfg = { output, executable: exe, ui, data: path.join(output, 'data'), processes: [], label: 'chat-ui' };
const test = {
  exe: createHash('sha256')
    .update(await readFile(exe))
    .digest('hex'),
  calls: [],
  checks: [],
  passed: false,
};
console.log(output);
const pass = (name) => {
  test.checks.push(name);
  console.log('PASS', name);
};
const bots = ['chatred', 'chatgreen', 'chatblue'],
  names = ['云安', '小野', '阿栗'],
  models = ['deepseek-flash', 'fixture-green', 'fixture-blue'];
let release,
  started = false,
  block = new Promise((r) => {
    release = r;
  }),
  phase = 'private',
  app,
  browser;
const fixture = await startFixture({
  models,
  chatReply: async ({ body }) => {
    const who = models.indexOf(body.model);
    test.calls.push({ index: who, phase, thinking: body.thinking?.type, effort: body.reasoning_effort });
    if (phase === 'hold') {
      started = true;
      await block;
      return { text: '这条旧回答不应该显示' };
    }
    if (phase === 'switch') return { text: '[mood:playful] 小野选了橙色。再看 `flag || photo[content]`。[/playful]' };
    if (phase === 'private') return { text: '[gentle] 私下说的蓝色，我记着。\n[gloomy] 昨天没看见。[content] 今天拍到了。[/content][平静] 这是原图。\n[tone:gentle] 还没修过。【语气：content】那行标记是 [tone:RGB] 和 [constructor]。\n\n`blue || red[content]`' };
    if (phase === 'private-continuation') return { text: '冰汽水留给我啦？' };
    if (phase === 'room-continuation') return { text: '我投松林一票。' };
    if (phase === 'close') return { text: '回头见。' };
    if (phase === 'deep') return { text: '我画海边那片蓝。' };
    return { text: '额外消息' + who };
  },
});
try {
  app = await startNative(cfg);
  const api = app.api;
  await api('/api/providers/fixture/save', {
    name: 'fixture',
    entry: { kind: 'openai-chat-compat', baseUrl: fixture.baseUrl, spec: { model: models[0], maxTokens: 1024 } },
    secretValue: 'synthetic-key',
  });
  for (const [i, id] of bots.entries()) {
    await api('/api/dimension/bots', {
      id,
      name: names[i],
      persona: '【SELF.md】\n' + names[i] + '，这是一名虚构好友。',
    });
    await api('/api/dimension/bots/' + id + '/conversation-model', {
      modelSelection: { providerId: 'fixture', model: models[i] },
    });
  }
  await api('/api/dimension/chat/thinking', { enabled: false }, 'PUT');
  await api('/api/dimension/lorebook', { action: 'settings', chatAutoWebLookup: false, loreAutoLearn: false });
  const group = (await api('/api/dimension/groups', { name: '海边的朋友', ownerId: bots[0], members: bots })).group.id;
  const history = async () => (await api('/api/dimension/groups/' + group + '?mode=chat&limit=99')).messages;
  browser = await startBrowser(cfg, app.origin);
  const { click, replace, evaluate: ev, screenshot: snap } = browser;
  const has = (txt) => ev('document.querySelector("#transcript").innerText.includes(' + JSON.stringify(txt) + ')');
  const transcript = () => ev('document.querySelector("#transcript").innerText');
  const getrows = () =>
    ev('Array.from(document.querySelectorAll("#transcript .gmsg-bubble")).map(el=>el.innerText.trim())');
  const waitFor = async (text) => until(() => has(text), text, 13000);
  const bot = '#botList [data-id="chatred"]',
    room = '#groupList [data-group-id="' + group + '"]';
  const enter = async (text) => {
    await replace('#composerInput', text);
    await click('#sendBtn');
    await until(() => ev('!document.querySelector("#composerInput").value'), 'sent ' + text, 3000);
  };
  await click('#brandModeBtn');
  await click('[data-brand-target=chat]');
  await until(() => ev('document.querySelector("[data-brand-target=chat]")?.getAttribute("aria-checked") === "true"'), 'Chat mode');
  await until(() => ev('!!document.querySelector(' + JSON.stringify(bot) + ')'), 'private persona visible');
  const probe = await ev(`(async () => {
    const { stripMoodTag, parsePerformanceBeats, extractSegmentMoodInfo } = await import('/dimension-ui/galgame-stage.js');
    const wrapped = '[content]留着吧。[/content]';
    const line = '【语气：gentle】保留 ' + String.fromCharCode(96) + 'map[content]' + String.fromCharCode(96) + ' 和 x[content]，再看 [happy](#demo)。';
    const literals = ['[/content]', '[note]蓝色[/note]', '[constructor]', 'git[content]', '[tone:RGB]', '[happy](#blue)', 'arr[content] [/content]'];
    return {
      text: stripMoodTag(wrapped),
      partial: stripMoodTag(wrapped.slice(0,-2)),
      performance: parsePerformanceBeats(wrapped).beats.map(x=>x.text).join(''),
      clean: stripMoodTag(line),
      cues: extractSegmentMoodInfo(line).tagCount,
      latest: extractSegmentMoodInfo(line).latestMood,
      literal: literals.every(x => stripMoodTag(x) === x),
      spaced: stripMoodTag('[gentle]Hello[/gentle] world'),
      consecutive: stripMoodTag('[happy]嗨[/happy]，[content]收好啦[/content]'),
    };
  })()`);
  assert.deepEqual(probe, { text: '留着吧。', partial: '留着吧。', performance: '留着吧。',
    clean: '保留 `map[content]` 和 x[content]，再看 [happy](#demo)。', cues: 1, latest: 'gentle',
    literal: true, spaced: 'Hello world', consecutive: '嗨，收好啦' });
  pass('paired moods, unfinished stream, speech playback, unmatched brackets, code, link and array literals');
  await click(bot);
  await delay(500);
  await enter('我只是记一下，不用回复。');
  await waitFor('我只是记一下，不用回复。');
  await until(
    () =>
      ev(
        '!document.querySelector("#pendingBubble") && !document.querySelector("#sendBtn").classList.contains("is-waiting")'
      ),
    'silent turn resolved',
    4500
  );
  const pendingHistory = (await api('/api/dimension/bots/chatred/history?limit=10')).messages;
  assert.equal(pendingHistory.filter((m) => m.text === '我只是记一下，不用回复。').length, 1);
  assert.equal(test.calls.length, 0);
  pass('deliberate private silence immediately finishes the pending UI with no model call');
  await enter('悄悄问一句，刚才我们说的蓝色你还记得吗？');
  await waitFor('私下说的蓝色，我记着。');
  await waitFor('blue || red[content]');
  assert(!(await has('[/content]')));
  assert.equal(test.calls[0].index, 0);
  assert(!(await has('[gentle]')));
  for (const bracket of ['[gloomy]', '[content] 今天', '[平静]']) assert(!(await has(bracket)));
  for (const line of ['昨天没看见。', '今天拍到了。', '这是原图。', '还没修过。', '[tone:RGB]', '[constructor]']) assert(await has(line));
  for (const tag of ['[tone:gentle]', '【语气：content】']) assert(!(await has(tag)));
  assert(await has('blue || red[content]'));
  // A stream can paint its last token just before native commits the reply.
  const rendered = Date.now();
  await until(
    async () =>
      (await api('/api/dimension/bots/chatred/history?limit=10')).messages.some(
        (m) => m.text.startsWith('[gentle]') && ['[gloomy]', '[content] 今天', '[/content]', '[平静]', '[tone:gentle]', '【语气：content】', '[tone:RGB]', '[constructor]', 'blue || red[content]'].every(tag => m.text.includes(tag))
      ),
    'private original committed after last streamed token',
    3000
  );
  test.historyReadAfterMs = Date.now() - rendered;
  pass('private mood hidden in UI, raw marker in history, code and brackets preserved');
  await snap('1-private');
  pass('private reply delivered in the selected session');
  await click(room);
  await delay(320);
  assert(!(await has('私下说的蓝色')));
  phase = 'hold';
  await enter('@云安 你选哪种颜色？');
  await until(() => started, 'first speaker pending');
  phase = 'switch';
  await enter('等等，@小野 你先来。');
  await waitFor('小野选了橙色。');
  assert.equal(test.calls.at(-1).index, 1);
  release();
  await delay(400);
  await snap('2-switch');
  assert(!(await has('[mood:playful]')));
  assert(await has('flag || photo[content]'));
  assert(!(await has('[/playful]')));
  assert((await history()).some((m) => m.text.startsWith('[mood:playful]') && m.text.endsWith('[/playful]')));
  pass('group mood hidden in UI; raw history, backticks and logical OR survive');
  const after = await getrows();
  assert.equal(after.length, 3, JSON.stringify(after));
  assert(!(await has('这条旧回答不应该显示')));
  assert.equal((await history()).length, 3);
  pass('interjection while HTTP response is pending, three distinct messages in history and screen');
  phase = 'quiet';
  const count = test.calls.length;
  await enter('我去拿水，不用回复。');
  await until(async () => (await history()).length === 4, 'silent saved once');
  await delay(430);
  assert.equal(count, test.calls.length);
  assert.equal((await getrows()).length, 4);
  pass('quiet message stays visible without a model call');
  phase = 'close';
  await enter('好了，晚安。');
  await waitFor('回头见。');
  await delay(200);
  assert.equal(test.calls.length, count + 1);
  assert.equal((await getrows()).length, 6);
  pass('one farewell, composer usable after quiet turn');
  await click('#chatThinkingToggle');
  await until(async () => (await api('/api/dimension/chat/thinking')).enabled, 'thinking enabled');
  phase = 'deep';
  await enter('@云安 那你会画什么？');
  await waitFor('我画海边那片蓝。');
  assert.equal(test.calls.at(-1).effort, 'high');
  assert.equal(test.calls.at(-1).thinking, 'enabled');
  assert(!(await transcript()).includes('THINKING_ONLY_'));
  await snap('3-deep');
  await click('#chatThinkingToggle');
  await until(async () => !(await api('/api/dimension/chat/thinking')).enabled, 'thinking disabled');
  pass('high reasoning toggle on and off; hidden fixture reasoning never becomes visible body text');
  await click(bot);
  await waitFor('私下说的蓝色');
  assert(!(await has('小野选了橙色。')));
  assert(!(await has('[/content]')));
  for (const bracket of ['[gloomy]', '[content] 今天', '[平静]']) assert(!(await has(bracket)));
  assert(await has('blue || red[content]'));
  for (const tag of ['[tone:gentle]', '【语气：content】']) assert(!(await has(tag)));
  assert(await has('[tone:RGB]'));
  pass('known Chinese, tone and bare mood marks stay out of reloaded chat bubbles while code stays intact');
  await click(room);
  await waitFor('小野选了橙色。');
  assert(!(await has('私下说的蓝色')));
  assert(!(await has('[mood:playful]')));
  assert(await has('flag || photo[content]'));
  assert(!(await has('[/playful]')));
  const rows = await getrows();
  assert.equal(rows.length, 8, JSON.stringify(rows));
  assert.equal((await history()).length, 8);
  pass('switching private/group restores eight messages once; histories remain separate');
  const currentHints = () => ev('Array.from(document.querySelectorAll("#composerCard #chatListeningHint:not([hidden])"), node => node.innerText).filter(Boolean)');
  const waitHint = async (input, remaining) => {
    await enter(input);
    const expected = remaining ? '还等你发 ' + remaining + ' 条' : '收齐了';
    await until(async () => (await currentHints()).some(t => t.includes(expected)), 'listening ' + expected, 4500);
    assert.equal((await currentHints()).length, 1);
    assert(await ev('(()=>{const el=document.querySelector("#chatListeningHint"), rect=el.getBoundingClientRect();return rect.width>0 && rect.height>0 && el.scrollWidth<=el.clientWidth+1 && rect.bottom<=document.querySelector("#composerRow").getBoundingClientRect().top+1;})()'));
    assert(await ev('Array.from(document.getElementById("composerCard").childNodes).every(node => node.nodeType !== 3 || !node.textContent.trim())'));
    assert(!(await transcript()).includes(expected));
    assert(!(await ev('!!document.querySelector("#pendingBubble")')));
  };
  // Let the previous mode change finish before capturing the composer at rest.
  await until(() => ev('!document.querySelector("#dimensionToastHost .dimension-toast")'), 'mode notice settled', 6000);
  const beforeParts = test.calls.length;
  await waitHint('我分三段发，大家先别回。', 3);
  await waitHint('第一段写海。', 2);
  await delay(370);
  await snap('4-room-listening');
  await click(bot);
  await waitFor('私下说的蓝色');
  assert.equal((await currentHints()).length, 0);
  await waitHint('接下来两条别回复。', 2);
  await waitHint('夕阳下有个小摊。', 1);
  await waitHint('我买了冰汽水。', 0);
  await delay(370);
  await snap('5-private-complete');
  phase = 'private-continuation';
  await enter('我把汽水也带给你了。');
  await waitFor('冰汽水留给我啦？');
  assert.equal((await currentHints()).length, 0);
  assert.equal(test.calls.length, beforeParts + 1);
  pass('private countdown ends automatically, no stale pending bubble, no hidden transcript text');
  await click(room);
  await waitFor('第一段写海。');
  await waitHint('第二段写松林。', 1);
  phase = 'room-continuation';
  await enter('@小野 可以回了。');
  await waitFor('我投松林一票。');
  assert.equal((await currentHints()).length, 0);
  assert.equal(test.calls.length, beforeParts + 2);
  assert.equal(test.calls.at(-1).index, 1);
  assert(!(await transcript()).includes('冰汽水'));
  await delay(370);
  await snap('6-room-resumed');
  pass('room countdown remains separate, replaces prior hint, survives switching and releases on mention');
  for (const bid of bots) assert.equal((await api('/api/dimension/work/sessions?botId=' + bid)).runs.length, 0);
  assert.equal(browser.exceptions.length, 0);
  assert.equal(fixture.errors.length, 0);
  pass('no JS exceptions, fixture errors or Work sessions');
  test.passed = true;
} catch (e) {
  if (browser) {
    await browser.screenshot('debug').catch(() => {});
    console.log(
      'state',
      await browser.evaluate('document.querySelector("#transcript")?.innerText.slice(-480)').catch(() => 'unavailable')
    );
  }
  console.log('calls', test.calls);
  throw e;
} finally {
  release();
  if (browser) await browser.stop();
  await fixture.close();
  await app?.stop();
  await writeFile(path.join(output, 'proof.json'), JSON.stringify(test, null, 2));
  console.log('UI RESULT', test.passed);
}
