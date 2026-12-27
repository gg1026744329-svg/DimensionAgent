// End-to-end coverage for casual Chat. Use a fresh data directory and only
// local, synthetic provider replies. Call as node tests/chat-turns-api.mjs
// <absolute-backend> <absolute-ui-dir> <absolute-output-dir>.

import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { startNative, until } from './archive-export-api.mjs';
import { startFixture } from './app-integration.mjs';

const [exe, ui, dest] = process.argv.slice(2);
assert([exe, ui, dest].every((p) => path.isAbsolute(p)));
await mkdir(dest, { recursive: true });
const output = await mkdtemp(path.join(dest, 'natural-'));
const bots = ['chatan', 'chatye', 'chatli'],
  names = ['云安', '小野', '阿栗'];
const models = bots.map((id) => 'fixture-' + id);
const hash = (f) => readFile(f).then((b) => createHash('sha256').update(b).digest('hex'));
let answer = async (index) => '发言 ' + index;
let app, ws;
const fixture = await startFixture({
  models: [...models, 'deepseek-flash'],
  chatReply: async ({ body }) => {
    const ret = await answer(models.indexOf(body.model), body);
    return typeof ret === 'string' ? { text: ret } : ret;
  },
});
const log = { checks: [], backend: await hash(exe), completed: false };
const check = (name, observed, expected) => {
  const ok = JSON.stringify(observed) === JSON.stringify(expected);
  log.checks.push({ name, ok, observed, expected });
  console.log(ok ? 'PASS' : 'FAIL', name, ...(ok ? [] : [observed, expected]));
};
try {
  app = await startNative({ label: 'natural-chat', executable: exe, ui, output, data: path.join(output, 'data') });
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
      persona:
        '【SELF.md】\n好友 ' +
        names[i] +
        '\n【SPEECH.md】\n' +
        ['话不多，偶尔冷幽默', '喜欢骑车，心直口快', '细心的画家'][i],
    });
    await api('/api/dimension/bots/' + id + '/conversation-model', {
      modelSelection: { providerId: 'fixture', model: models[i] },
    });
  }
  const newGroup = async () => {
    const { group } = await api('/api/dimension/groups', {
      name: '临时小组' + ++serial,
      ownerId: bots[0],
      members: bots,
    });
    return '/api/dimension/groups/' + group.id;
  };
  let serial = 0;
  const say = async (g, text, opts = {}) => {
    const resp = await fetch(app.origin + g + '/say', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, mode: 'discuss', ...opts }),
      signal: AbortSignal.timeout(30000),
    });
    assert.equal(resp.status, 200);
    return (await resp.text())
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)));
  };
  const history = async (g) => (await api(g + '?mode=chat&limit=99')).messages;
  const speeches = (events) => events.filter((m) => m.kind === 'say' && m.from !== 'user');
  const route = async (name, first, next, target, quote = false, failOld = false) => {
    const g = await newGroup();
    let extra = {};
    if (quote) {
      answer = async (i) => '原话' + i;
      const seed = speeches(await say(g, '@小野 说一句'))[0];
      assert(seed.messageId);
      extra = { quote: { messageId: seed.messageId } };
    }
    let unblock,
      entered = false;
    const blocked = new Promise((resolve) => {
      unblock = resolve;
    });
    let routed = [];
    answer = async (i) => {
      if (!entered) {
        entered = true;
        await blocked;
        return failOld ? { status: 400, error: 'Superseded turn' } : '过时的回复';
      }
      routed.push(i);
      return '实际接话的是' + names[i];
    };
    const old = say(g, first);
    await until(() => entered, 'first chat started');
    const current = say(g, next, extra);
    try {
      await until(async () => (await history(g)).some((m) => m.text === next), 'latest turn recorded');
    } finally {
      unblock();
    }
    const events = (await Promise.all([old, current]))[1];
    check(name + ' response roster', routed.sort(), target);
    check(
      name + ' saved speakers',
      speeches(events)
        .map((m) => bots.indexOf(m.from))
        .sort(),
      target
    );
    check(
      name + ' no old reply or stale error',
      events.some((e) => e.kind === 'error') || (await history(g)).some((m) => m.text === '过时的回复'),
      false
    );
  };
  await route('retarget', '@云安 帮我挑个颜色', '等等，@小野 你来选', [1]);
  await route('narrow', '中午吃什么呀', '@阿栗 你说就好', [2]);
  await route('reopen', '@阿栗 早啊', '大家都来报个到', [0, 1, 2]);
  await route('quote', '@云安 你怎么看', '那你说的是啥？', [1], true);
  await route('superseded-error', '@小野 能聊聊吗', '@云安 换个话题', [0], false, true);
  // Group speakers must not receive the private raw transcript as a prompt.
  ws = new WebSocket(app.origin.replace('http:', 'ws:') + '/ws/providers/world:console/panels/chat');
  const frames = [];
  ws.addEventListener('message', (e) => frames.push(JSON.parse(e.data)));
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'hello', botId: bots[0], historyLimit: 10 }));
  answer = async () => '我记下了。';
  ws.send(
    JSON.stringify({
      type: 'msg',
      botId: bots[0],
      text: '这个私下跟你说。纸条上写着 PRIVATE_TEST_NOTE_812。',
      requestId: 'private-note',
    })
  );
  await until(
    () => frames.some((f) => !f.history && f.role === 'assistant' && f.text === '我记下了。'),
    'private answer'
  );

  // An explicit no-reply in the desktop app is completed on the user ack.
  // Resending the same ID after a lost acknowledgement must not make a run.
  const sendPrivate = (text, requestId, optIn = true) =>
    ws.send(
      JSON.stringify({
        type: 'msg',
        botId: bots[0],
        text,
        requestId,
        ...(optIn ? { canAckSilent: true } : {}),
      })
    );
  const quietText = '我只是记一下，不用回复。';
  const pre = fixture.records.length;
  const silentFrames = () => frames.filter((m) => m.requestId === 'private-hold' && m.silent && m.role === 'user');
  for (let i = 0; i < 2; i++) {
    sendPrivate(quietText, 'private-hold');
    await until(() => silentFrames().length === i + 1, 'silent message ack ' + i);
  }
  check('replayed reply-free delivery returns same message', silentFrames()[0].messageId, silentFrames()[1].messageId);
  check('private quiet mode skips provider', fixture.records.length, pre);
  const privateHistory = async () => (await api('/api/dimension/bots/' + bots[0] + '/history?limit=99')).messages;
  check('private silent message saved once', (await privateHistory()).filter((m) => m.text === quietText).length, 1);
  const finishText = '先别接话，让我说完。';
  sendPrivate(finishText, 'private-finish');
  await until(() => frames.some((m) => m.requestId === 'private-finish' && m.silent && m.role === 'user'),
    'the speaker keeps the floor');
  check('explicitly holding the floor skips provider', fixture.records.length, pre);
  check('the held turn stays in the conversation', (await privateHistory()).filter((m) => m.text === finishText).length, 1);
  let privateCalls = [];
  answer = async (i, b) => {
    privateCalls.push(b);
    return '正常对话' + privateCalls.length;
  };
  sendPrivate('他说“不用回复”，什么意思呀？', 'private-quote');
  await until(() => frames.some((f) => f.role === 'assistant' && f.text === '正常对话1'), 'next private answer');
  check(
    'later input retains intentionally unanswered message',
    privateCalls[0].messages.some((m) => m.role === 'user' && m.content.includes(quietText)),
    true
  );
  check('next private question can refer to the held turn',
    privateCalls[0].messages.some((m) => m.role === 'user' && m.content.includes(finishText)), true);
  sendPrivate('不用回复。', 'no-capability', false);
  await until(
    () => frames.some((f) => f.role === 'assistant' && f.text === '正常对话2'),
    'legacy transport still completes'
  );
  check(
    'legacy bridge has no new silent frame',
    frames.some((m) => m.requestId === 'no-capability' && m.silent),
    false
  );
  sendPrivate('给这条小船取名，只许三个字。', 'private-shape');
  await until(() => frames.some((f) => f.role === 'assistant' && f.text === '正常对话3'), 'strict request');
  const formatPrompt = privateCalls[2].messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('');
  check(
    'brief format retains persona and avoids mood instructions',
    formatPrompt.includes('云安') && formatPrompt.includes('字数') && !formatPrompt.includes('[mood:'),
    true
  );
  answer = async () => '周末和谁出去？';
  sendPrivate('周末我要去散步。', 'private-first-question');
  await until(() => frames.some((f) => f.role === 'assistant' && f.text === '周末和谁出去？'), 'prior question');
  let priorPrompt = '';
  answer = async (i, body) => {
    priorPrompt = body.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('');
    return '一个人走也挺自在。';
  };
  sendPrivate('就一个人。', 'private-follow-up');
  await until(() => frames.some((f) => f.role === 'assistant' && f.text === '一个人走也挺自在。'), 'answer follow-up');
  check('private prior question triggers breathing room', priorPrompt.includes('上条已经问过'), true);
  check('previous private question not promoted to instructions', priorPrompt.includes('周末和谁出去？'), false);
  const g = await newGroup();
  let calls = [];
  answer = async (i, body) => {
    calls.push(body);
    return '先去吃饭吧';
  };
  await say(g, '@云安 中午见。');
  check(
    'private raw history not copied into group request',
    JSON.stringify(calls).includes('PRIVATE_TEST_NOTE_812'),
    false
  );
  check('ordinary group routed once', calls.length, 1);
  check(
    'repeated direct answer on later turn remains visible',
    speeches(await say(g, '@云安 没听清，再说一次？')).map((m) => m.text),
    ['先去吃饭吧']
  );
  calls = [];
  const noReply = await say(g, '我去开会，不用回复。', { requestId: 'g-notify' });
  check('no reply did not generate', calls.length, 0);
  check('no uninvited message', speeches(noReply).length, 0);
  await say(g, '我去开会，不用回复。', { requestId: 'g-notify' });
  check(
    'quiet input persisted exactly once',
    (await history(g)).filter((m) => m.text === '我去开会，不用回复。').length,
    1
  );
  check('quoted phrase is not silence', speeches(await say(g, '@云安 “不用回复”这几个字怎么解释？')).length, 1);
  calls = [];
  answer = async (i, body) => {
    calls.push(body);
    return '晚安，' + names[i];
  };
  check('natural close only one response', speeches(await say(g, '今天就聊到这儿，大家晚安。')).length, 1);
  check(
    'no stop-and-reopen cue',
    calls.some((b) => JSON.stringify(b).includes('把球抛给用户')),
    false
  );
  calls = [];
  check('listen only one response', speeches(await say(g, '先别给我支招，我只想吐槽。')).length, 1);
  check(
    'no competing suggestion prompt',
    calls.some((b) => JSON.stringify(b).includes('把球抛给用户')),
    false
  );
  calls = [];
  answer = async (i, body) => {
    calls.push(body);
    return '我选' + names[i];
  };
  check('round explicitly asks each member', speeches(await say(g, '大家每人选一个，别重复')).length, 3);
  check('receives distinct voices', calls.map((b) => b.model).sort(), [...models].sort());
  check(
    'following speakers received peer context',
    calls.slice(1).every((b) => JSON.stringify(b.messages).includes('[群友 ')),
    true
  );
  check(
    'each perspective distinguishes the current user line from older topics',
    calls.every(({ messages }) => {
      const chat = messages
        .filter((m) => m.role !== 'system')
        .map((m) => m.content)
        .join('\n');
      return (
        chat.split('【本轮开始】').length === 2 &&
        chat.includes('【本轮开始】\n[用户]: 大家每人选一个，别重复') &&
        !messages.some((m) => m.role === 'system' && m.content.includes('大家每人选一个，别重复'))
      );
    }),
    true
  );
  await api(g + '/activity-level', { level: 'quiet' }, 'PUT');
  calls = [];
  await say(g, '这周吃什么？');
  check('quiet still one', calls.length, 1);
  const small = '/api/dimension/groups/' +
    (await api('/api/dimension/groups', { name:'小组独立测试', ownerId:bots[0], members:[bots[0]] })).group.id;
  await api(small + '/activity-level', {level:'quiet'},'PUT');
  await say(small,'@云安 快来看看。');
  calls=[];
  check('quiet group still has an opener after a topic change with every member on cooldown',
    speeches(await say(small,'换个话题，今天喝点什么？')).map(t=>t.from),[bots[0]]);
  check('one request only to the quiet opener',calls.length,1);
  calls=[];
  await say(small,'换个话题，不用回复。');
  check('user silence overrides score fallback',calls.length,0);
  await api(g + '/activity-level', { level: 'custom', customLimit: 0 }, 'PUT');
  calls = [];
  await say(g, '诶？');
  check('custom zero still quiet', calls.length, 0);
  await api(g + '/activity-level', { level: 'party' }, 'PUT');
  answer = async (i) => ['[mood:playful]  我也同意！', '[mood:happy] [[SILENT]]。', '那我去拿伞。'][i];
  const tiny = speeches(await say(g, '说到雨季有什么想法呢？'));
  check(
    'metadata, silent and bare agreement not echoed',
    tiny.map((v) => v.text),
    ['那我去拿伞。']
  );
  answer = async () => '同意';
  check(
    'directed poll answer not stripped',
    speeches(await say(g, '@小野 只答同意或不同意')).map((v) => v.text),
    ['同意']
  );
  answer = async (i) => ['去小公园吧。', '  去小公园吧！', '[mood:gentle] 去小公园吧'][i];
  check('punctuation or mood alone is not a new idea', speeches(await say(g, '去哪儿晒太阳呀')).length, 1);
  answer = async (i) => ['选 5 号', '选 6 号', '不选 5 号'][i];
  check('numbers and negation survive', speeches(await say(g, '选哪个日子')).length, 3);

  let roundSerial = 0;
  answer = async (i) => ['雨声落在伞上。', '烤栗子的香味。', '门铃响了。'][i] + (++roundSerial);
  check('a new request after someone else’s idea addresses the whole group',
    speeches(await say(g, '刚才有人提议猜车牌。现在我想听听大家各自的看法。')).length, 3);
  check('explicitly stop the chorus without silently swallowing the user’s message',
    speeches(await say(g, '你们别一人一句了。')).length, 1);
  check('new invitation opens the floor again',
    speeches(await say(g, '每个人给小猫取一个外号。')).length, 3);
  check('one acknowledgement when the user asks people not to compete',
    speeches(await say(g, '先听我说，别抢答。')).length, 1);

  const beforeHold = fixture.records.length;
  const holdText = '等她回来再轮流说，现在先安静。';
  check('a deferred discussion does not start now', speeches(await say(g, holdText)).length, 0);
  check('a quiet group never needs a provider response', fixture.records.length, beforeHold);
  check('a quiet turn is still in group history', (await history(g)).filter((m) => m.text === holdText).length, 1);
  check('a quote after a quiet turn can be discussed by exactly two people',
    speeches(await say(g, '你们俩都说说，「先安静」该怎么理解？')).length, 2);
  check('a distributive request resumes the whole group', speeches(await say(g, '一人说一句，周末怎么过？')).length, 3);
  check('one volunteer is distinct from one sentence per person',
    speeches(await say(g, '只来一人说一句，明天见。')).length, 1);

  // A quoted mention cannot re-route the live addressee. The original text
  // still belongs in the user message, never in a generated system instruction.
  const scoped = await newGroup();
  calls = [];
  answer = async (i, b) => {
    calls.push(b);
    return '试答' + i;
  };
  const all = speeches(await say(scoped, '每人提一个适合停电时做的事，不能重复。'));
  check('each member has an individual turn when asked for an idea',
    [calls.length,all.length,new Set(all.map(x=>x.from)).size],[3,3,3]);
  for (const text of ['我有句话没想好怎么讲。','不用追问，我想先安静一下。',
    '我有话想说，就是还没想好怎么讲。','先别问我了。','不过我现在还没想好怎么说。']) {
    calls = [];
    check('give the speaker space ' + text, speeches(await say(scoped,text)).length,1);
    check('no unsolicited follow-ups ' + text, calls.length,1);
  }
  calls = [];
  const pair = speeches(await say(scoped, '如果只留一句呢？挑两个人聊聊，别都同意。'));
  check('two distinct invited voices', [calls.length,pair.length,new Set(pair.map(t=>t.from)).size],[2,2,2]);
  calls = [];
  const original = '“@小野 有空吗”这句话，@云安 你怎么理解？';
  const quoted = speeches(await say(scoped, original));
  check(
    'quoted handle does not redirect current addressee',
    quoted.map((x) => x.from),
    [bots[0]]
  );
  check(
    'literal quotation remains in user history',
    calls[0].messages.some((m) => m.role === 'user' && m.content.includes(original)),
    true
  );
  check(
    'no raw turn copied into system channel',
    calls[0].messages.some((m) => m.role === 'system' && m.content.includes(original)),
    false
  );
  check('reported speech does not mute group', speeches(await say(scoped, '@小野 他跟我说，不用回复。')).length, 1);
  check(
    'group can respond to a question about a quoted closing',
    speeches(await say(scoped, '@小野 “晚安”算不算客气话？')).length,
    1
  );
  calls = [];
  check('closing topic does not force three new ones', speeches(await say(scoped, '这个话题大家别再提了。')).length, 1);
  check(
    'no prompt to change topics during a pause',
    calls.some((p) => JSON.stringify(p).includes('新点子')),
    false
  );
  for (const note of ['我只想给你们展示一下。','不要替我猜怎么想的，我自己也不知道。','嗯。']) {
    let tries = 0;
    answer = async i => { ++tries;return ['嗯，听着呢。','好，知道了。','我看到了。'][i]; };
    check('let a small acknowledgement stand on its own '+note, speeches(await say(scoped, note)).length, 1);
    check('avoid asking additional members after a reply '+note,tries,1);
  }
  answer = async i => ['南窗','树影','三更'][i];
  const titles = speeches(await say(scoped,'大家各说一个名字，最多四个字。'));
  check('a length constraint still lets every invited guest reply',titles.map(t=>t.from).sort(),[...bots].sort());
  answer = async () => '同意';
  const votes = speeches(await say(scoped, '每人一票，只答同意或不同意。'));
  check('individual ballots are preserved even when unanimous', votes.map((v) => v.from).sort(), [...bots].sort());
  answer = async (i) => ['A', 'B', 'C'][i];
  check(
    'multi-mention retains the named pair',
    speeches(await say(scoped, '@小野 @阿栗 你们两位答就好'))
      .map((v) => v.from)
      .sort(),
    [bots[2], bots[1]].sort()
  );
  calls = [];
  answer = async (i, b) => {
    calls.push(b);
    return calls.length === 1 ? '你们想去哪儿？' : calls.length === 2 ? '我也看看周边。' : '我带相机。';
  };
  await say(scoped, '明天可以出去走走啦');
  check(
    'question remains visible to all later speakers',
    calls.length === 3 &&
      calls.slice(1).every((b) => b.messages.some((m) => m.role === 'user' && m.content.includes('你们想去哪儿？'))),
    true
  );
  check(
    'one user cue per round after a question',
    calls.slice(1).some((b) => b.messages.some((m) => m.role === 'system' && m.content.includes('把球抛给用户'))),
    false
  );
  await api(scoped + '/activity-level', { level: 'custom', customLimit: 9 }, 'PUT');
  calls = [];
  answer = async (i, b) => {
    calls.push(i);
    return i === 1 ? '[[silent]]' : '选' + i;
  };
  await say(scoped, '大家每人选一个。');
  check('custom cap does not retry a silent guest in one-person-one-vote mode', calls.sort(), [0, 1, 2]);

  const focus = await newGroup();
  answer = async (i) => '有空，我是' + names[i];
  check(
    'full-width at and mixed case ID route one person',
    speeches(await say(focus, '＠CHATye 有空吗？')).map((m) => m.from),
    [bots[1]]
  );
  answer = async () => '同意';
  check(
    'dyad keeps an explicit short vote',
    speeches(await say(focus, '那你也同意吗？')).map((v) => v.from),
    [bots[1]]
  );
  let fallbacks = 0;
  answer = async (i) => {
    fallbacks++;
    return i === 1 ? '[[silent]]' : '不该被叫到';
  };
  await say(focus, '那你还想说点什么吗？');
  check('an explicitly silent dyad is not handed to another member', fallbacks, 1);
  // Continue a directed exchange, then let a topic change or a new question
  // bring the rest of the room back in.
  const chain = await newGroup();
  answer = async (i) => ['我拿相机', '我带扳手', '我装一壶茶'][i];
  await say(chain, '@阿栗 你带什么？');
  check(
    'singular follow-up waits for the same person',
    speeches(await say(chain, '那你打算放哪儿呢？')).map((v) => v.from),
    [bots[2]]
  );
  check('switching subjects releases the dyad', speeches(await say(chain, '换个话题，你对晚饭有什么想法？')).length, 3);
  check('plural invitation re-opens the group', speeches(await say(chain, '你们几个说说看呢？')).length, 3);
  let spoken = 0;
  answer = async () => ['那你什么时候有空？', '不该插话。', '更不用追问。'][spoken++];
  check(
    'a direct first question immediately leaves the floor to the user',
    speeches(await say(chain, '我周末也想出门。')).length,
    1
  );
  check('no unused model calls after handing back the floor', spoken, 1);
  spoken = 0;
  answer = async () => ['我去看看。', '那你想几点出发？', '没人叫我。'][spoken++];
  check(
    'two voices then a direct question leaves a pause',
    speeches(await say(chain, '要不去河边散个步吧。')).length,
    2
  );
  spoken = 0;
  check(
    'a direct question cannot preempt an invitation to everyone',
    speeches(await say(chain, '每个人选个时间。')).length,
    3
  );
  spoken = 0;
  answer = async () => ['我带相机', '你们想拍什么？', '我拍日落！'][spoken++];
  check('a question to the group can still get an answer', speeches(await say(chain, '黄昏去散步吧。')).length, 3);

  spoken = 0;
  answer = async () => ['我来准备点心。', '准备几点见面？', '别忘了带水。'][spoken++];
  check(
    'a question without a pronoun after two voices leaves space',
    speeches(await say(chain, '明早可以野餐。')).length,
    2
  );
  spoken = 0;
  answer = async () => [
    '那窗户当镜子用还挺好，操场直接搬进宿舍了。',
    '一整片操场映在窗户上，那你们宿舍晚上就跟住在操场边上似的。',
    '这又是一条复述。'
  ][spoken++];
  check('a plural noun after two complete reactions is not a peer invitation',
    speeches(await say(chain, '第一次发现宿舍的窗户晚上能映出一整片操场。')).length, 2);
  check('no third request after the non-invitation',spoken,2);
  const repeating = [
    '山顶看日落确实漂亮，回来的小路得记得带灯。',
    '上山看日落确实漂亮，回来的路要记得带好灯。',
    '还有一条平路。',
  ];
  spoken = 0;
  answer = async () => repeating[spoken++];
  check(
    'two substantial overlapping observations stop the uninvited queue',
    speeches(await say(chain, '山顶的晚霞挺好看的。')).length,
    2
  );
  check('redundant third request avoided', spoken, 2);
  spoken = 0;
  check(
    'a plural request keeps the whole room open even for similar answers',
    speeches(await say(chain, '你们怎么看山上的晚霞？')).length,
    3
  );
  spoken = 0;
  answer = async () => ['我问一下。', '你们想不想今晚一起吃个饭？', '行啊。'][spoken++];
  check('a peer asking everyone does not end the round', speeches(await say(chain, '刚下班。')).length, 3);

  spoken = 0;
  answer = async () => ['照片是在哪儿拍的？', '拍照的地方是哪儿？', '同问。'][spoken++];
  check(
    'an implicit question from the first speaker leaves space immediately',
    speeches(await say(chain, '今天拍了一张很满意的照片。')).length,
    1
  );
  check('a second member is not invited to ask the same thing', spoken, 1);
  spoken = 0;
  answer = async () => ['我们要不要野餐？', '我带水。', '我想吃面包。'][spoken++];
  check(
    'an open proposal to the group can still get several replies',
    speeches(await say(chain, '明天一整天都晴。')).length,
    3
  );

  spoken=0;
  answer = async () => [
    '这间一把椅子的店，老板大概很有自信来吃面的客人都赶时间。',
    '有一把椅子，等菜的时候坐下来歇一会儿，倒也不用着急了。',
    '排队半个小时也甘心。'
  ][spoken++];
  check('two full replies dwelling on the same detail leave room for the storyteller',
    speeches(await say(chain,'我今天去的面馆只摆了一把椅子。')).length,2);
  check('avoids an extra unsolicited call after repeated detail',spoken,2);
  spoken=0;
  check('same detail in a requested round still invites every member',
    speeches(await say(chain,'我今天去的面馆只摆了一把椅子。大家各说一句。')).length,3);
  const hold = await newGroup();
  let unblock,
    waiting = false,
    arrived = false;
  const gate = new Promise((res) => {
    unblock = res;
  });
  answer = async () => {
    if (!waiting) {
      waiting = true;
      await gate;
      return '迟到的回答';
    }
    arrived = true;
    return '我接着说';
  };
  const old = say(hold, '@云安 我还没说完');
  await until(() => waiting, 'waiting on superseded response');
  const newer = say(hold, '@阿栗 换你来');
  try {
    await until(() => arrived, 'fresh input before old answer is released', 3500).catch(() => {});
    check('fresh addressee starts before held HTTP reply completes', arrived, true);
  } finally {
    unblock();
  }
  await Promise.all([old, newer]);
  check(
    'old completion never saved',
    (await history(hold)).some((x) => x.text === '迟到的回答'),
    false
  );
  const end = await newGroup();
  let active = false,
    stopOld;
  const waitingEnd = new Promise((res) => {
    stopOld = res;
  });
  answer = async () => {
    active = true;
    await waitingEnd;
    return '不该发出的回复';
  };
  const first = say(end, '@小野 原来的问题');
  await until(() => active, 'old request about to be interrupted');
  const cancel = say(end, '先别回复。');
  try {
    await until(async () => (await history(end)).some((m) => m.text === '先别回复。'), 'quiet request stored');
  } finally {
    stopOld();
  }
  await Promise.all([first, cancel]);
  check(
    'explicit silence interrupts old response',
    (await history(end)).some((x) => x.text === '不该发出的回复'),
    false
  );

  // The group must consume the same Chat thinking switch as private messages.
  // Inspect the provider payload, not the UI label, with a synthetic DeepSeek model.
  const dg = await newGroup();
  await api('/api/dimension/bots/' + bots[0] + '/conversation-model', {
    modelSelection: { providerId: 'fixture', model: 'deepseek-flash' },
  });
  const revised = [];
  answer = async (i, body) => {
    revised.push(body);
    return revised.length === 1 ? '雨夜晚归的人' : '夜归';
  };
  check('bounded group name retries once and presents one complete answer',
    speeches(await say(dg, '@云安 每人一个，最多四个字。')).map(m=>m.text), ['夜归']);
  check('length correction uses the same model privately without any tools',
    revised.map(r=>[r.model,r.tools?.length || 0, JSON.stringify(r).includes('雨夜晚归的人')]),
    [['deepseek-flash',revised[0].tools?.length||0,false],['deepseek-flash',0,false]]);
  check('the first draft stays out of history',(await history(dg)).some(m=>m.text.includes('雨夜晚归的人')),false);
  let shorter=0;
  answer=async()=>{++shorter;return shorter===1?'河边那条路':'[[silent]]';};
  check('invalid revision leaves the original uncut',
    speeches(await say(dg,'@云安 一人一个，不超过两字。')).map(m=>m.text),['河边那条路']);
  check('exactly one retry even if the second answer fails',shorter,2);
  shorter=0;
  answer=async()=>{++shorter;return '月光下的大树';};
  await say(dg,'@云安 逐字照抄“月光下的大树”，一人一个，最多四个字。');
  check('an explicit quote is never length-retried',shorter,1);
  // A speaker who skipped the previous exchange must see the current
  // question beside the turn cue. The previous user text stays at user level.
  const reset = await newGroup();
  answer=async()=>'旧话题是折纸船。';
  await say(reset,'@小野 上次折的是什么？');
  let boundary;
  answer=async(i,body)=>{boundary=body.messages;return '说个和前面无关的笑话。';};
  await say(reset,'@云安 换个话题，讲个很短的冷笑话。');
  check('a skipped group turn does not bury the current topic below old messages',
    [boundary.at(-2).role,boundary.at(-1).role,boundary.at(-1).content.includes('讲个很短的冷笑话'),
     boundary.at(-1).content.includes('折纸船'),boundary.some(m=>m.role==='user' && m.content.includes('折纸船'))],
    ['system','user',true,false,true]);
  const submissions=[];
  answer=async(i,body)=>{
    submissions.push(body);
    return ['灯火','《灯火》','夜行','南窗'][submissions.length-1] || '超额';
  };
  const brainstorm=speeches(await say(reset,'大家各说一个适合这张照片的名字，最多四个字。'));
  check('matching creative titles receive a single replacement, three voices remain',
    brainstorm.map(t=>t.text),['灯火','夜行','南窗']);
  check('only the duplicate is retried, by the original member without tools',
    [submissions.length,submissions[1].model===submissions[2]?.model,submissions[2]?.tools?.length || 0],[4,true,0]);
  check('rejected duplicate draft not persisted',(await history(reset)).some(m=>m.text==='《灯火》'),false);
  let counted=0;
  answer=async()=>{counted++;return '灯火';};
  check('unanimous title vote keeps all votes and makes exactly three calls',
    [speeches(await say(reset,'给这张照片的名字投票，每人一票，只选灯火或夜行。')).map(t=>t.text),counted],
    [['灯火','灯火','灯火'],3]);
  // An earlier report does not swallow a later request. Keep the cue
  // separate from the quoted words, and never shorten a model reply.
  const afterReport = await newGroup();
  const captureRound = async (question) => {
    const requests = [];
    answer=async (i,body) => {
      requests.push(body);
      return ['铺张毯子看云。','去河边画一张速写。','我打算去听听树顶传来的那一小阵蝉声，难得有整个下午可以慢慢待着，带上一瓶冰水，坐在长椅上就好。'][requests.length-1];
    };
    const out=speeches(await say(afterReport, question));
    const cues=requests.flatMap(b=>b.messages.filter(x=>x.role==='system').map(x=>x.content));
    return {out,requests,cues};
  };
  for (const line of ['刚才有人提议猜车牌。大家各想一个别的消遣，别重样。','有人说用粉色拍立得比赛。你们呢，大家各提一个公园里的活动，别重复。']) {
    const round=await captureRound(line);
    check('individual requests survive a report '+line,
      [round.requests.length,round.out.length,new Set(round.out.map(r=>r.from)).size],[3,3,3]);
    check('casual cue only on the adapted model '+line,
      round.requests.map(b=>b.messages.some(x=>x.role==='system' && x.content.includes('贴着题目'))),
      round.requests.map(b=>b.model==='deepseek-flash'));
    check('no quote in system cue or clipping of original reply '+line,
      [round.cues.some(x=>/粉色拍立得|猜车牌/.test(x)),round.out.some(a=>a.text.endsWith('坐在长椅上就好。'))],[false,true]);
  }
  const guarded=await captureRound('每人提一个不一样的活动，别重复，详细讲讲规则。');
  check('detailed request is not shortened', [guarded.out.length,guarded.cues.some(x=>x.includes('贴着题目'))],[3,false]);
  const explicit=await captureRound('只挑两个人接着聊聊你们的意见。');
  check('named number takes priority on a follow-up',[explicit.requests.length,new Set(explicit.out.map(r=>r.from)).size],[2,2]);
  check('no system cue in the group transcript',
    (await history(afterReport)).some(m=>/贴着题目|直接对那位朋友/.test(m.text)),false);
  const night=await captureRound('咱们明天再说，我困啦。');
  check('tired farewell receives only one acknowledgement',[night.out.length,night.requests.length],[1,1]);
  const next=await captureRound('回来了。每人推荐一首歌。');
  check('farewell does not mute a new group request',[next.out.length,next.requests.length],[3,3]);
  const policy = [];
  answer = async (i, body) => {
    policy.push({
      model: body.model,
      thinking: body.thinking?.type,
      effort: body.reasoning_effort || '',
      temperature: body.temperature,
      tools: body.tools?.map((t) => t.function?.name) || [],
    });
    return '收到' + policy.length;
  };
  for (const enabled of [false, true, false]) {
    await api('/api/dimension/chat/thinking', { enabled }, 'PUT');
    const result = await say(dg, '@云安 说个小细节。');
    check('group delivers one reply for thinking setting ' + policy.length, speeches(result).length, 1);
    // With the switch on, synthetic reasoning belongs only to the dedicated
    // collapsible field. No reasoning may appear in a visible message body.
    check(
      'assistant content stays clean ' + policy.length,
      speeches(result).map((row) => row.text),
      ['收到' + policy.length]
    );
    check('optional reasoning field follows toggle ' + policy.length, Boolean(speeches(result)[0]?.reasoning), enabled);
  }
  check(
    'deep thinking toggles without changing chat model',
    policy.map((p) => p.model),
    Array(3).fill('deepseek-flash')
  );
  check(
    'ordinary / high / ordinary restored in group',
    policy.map((p) => [p.thinking, p.effort]),
    [
      ['disabled', ''],
      ['enabled', 'high'],
      ['disabled', ''],
    ]
  );
  check(
    'off temperatures in group',
    policy.filter((p) => p.thinking === 'disabled').map((p) => p.temperature),
    [0.85, 0.85]
  );
  check(
    'same tool inventory across thinking settings',
    policy.map((p) => p.tools),
    Array(3).fill(policy[0].tools)
  );
  check(
    'Work tools not available in casual chat',
    policy.some((p) => p.tools.some((name) => name?.startsWith('work_'))),
    false
  );
  const intimate = [];
  const sayPrivate = async (requestId, input, response) => {
    answer = async (_, body) => { intimate.push(body.messages); return response; };
    sendPrivate(input, requestId);
    await until(() => frames.some(f => !f.history && f.role === 'assistant' && f.text === response), requestId);
    return intimate.at(-1).filter(x => x.role === 'system').map(x=>x.content).join('\n');
  };
  await sayPrivate('curious1', '一颗紫色的小石头，想分你一半。', '小石头？我以为是玻璃呢。');
  const firstPrompt = await sayPrivate('curious2','湖边捡到的，做个书镇。','湖边？那我收下啦。');
  const twice = await sayPrivate('curious3','你会放在哪儿？','压住桌上的地图。');
  check('two unquoted private echo questions trigger a one-turn change, one does not',
    [firstPrompt.includes('连着问'),twice.includes('连着问'),twice.includes('小石头？'),twice.includes('湖边？')],[false,true,false,false]);
  check('two previous questions remain unchanged as assistant turns',
    intimate.at(-1).filter(m=>m.role==='assistant').slice(-2).map(m=>m.content),['小石头？我以为是玻璃呢。','湖边？那我收下啦。']);
  const slipPrompt = await sayPrivate('slip1','我排练了三周，刚开场就忘词。','三周呢，真够久的。');
  const notePrompt = await sayPrivate('slip2','我下台了，别劝我，也先别问了。','听到了。');
  const qa = await sayPrivate('slip3','换个话题。你来采访我吧。','雨天喜欢做什么？');
  check('prepared setback, single acknowledgement, and invited question get separate cues',
    [slipPrompt.includes('准备这件事'),notePrompt.includes('别给他加任何期待'),qa.includes('邀请你换个主题提问'),qa.includes('别给他加任何期待')],
    [true,true,true,false]);
  check('cues are ephemeral and absent from the saved exchange',
    [intimate.length, (await privateHistory()).some(m=>/准备这件事|别给他加任何期待|连着问|邀请你换个主题提问/.test(m.text))], [6,false]);

  await api('/api/dimension/bots/' + bots[0] + '/conversation-model', {
    modelSelection: { providerId: 'fixture', model: models[0] },
  });

  // A counted batch is scoped to the room, independent of the current view.
  // A replay confirms delivery without advancing the count or replaying a stale hint.
  const silentPrivate = async (input, key, left) => {
    const saved = () => frames.filter(f => f.requestId === key && f.role === 'user' && !f.history);
    const i = saved().length, before = fixture.records.length;
    sendPrivate(input, key);
    await until(() => saved().length === i + 1, 'receipt ' + key);
    const ack = saved().at(-1);
    check('counted private receipt ' + key + '/' + i, [ack.silent, ack.listenRemaining, fixture.records.length - before],
      [true, left, 0]);
    return ack.messageId;
  };
  const batchRoom = await newGroup(), otherRoom = await newGroup();
  const holdGroup = async (input, key, left) => {
    const before = fixture.records.length;
    const events = await say(batchRoom, input, { requestId: key });
    const receipts = events.filter(f => f.listenRemaining !== undefined);
    check('counted group receipt ' + key, [receipts.map(f => [f.from, f.listenRemaining]), speeches(events).length,
      fixture.records.length - before], [[['user', left]], 0, 0]);
    return receipts[0]?.messageId;
  };
  const note = '第一段在候车室，门牌是桃子。';
  const last = '第二段在河边，门牌是红豆。';
  await silentPrivate('接下来两段先不要回复。', 'hold-two', 2);
  const savedPart = await silentPrivate(note, 'part-red', 1);
  check('duplicate private receipt identifies the same message',
    await silentPrivate(note, 'part-red', undefined), savedPart);
  await holdGroup('我分三条发，大家先别回。', 'group-batch', 3);
  await holdGroup('开场是下雨的早上。', 'group-part-1', 2);
  const repeated = await say(batchRoom, '开场是下雨的早上。', { requestId: 'group-part-1' });
  check('duplicate group receipt never consumes the next item',
    [repeated.filter(f => f.listenRemaining !== undefined).length, speeches(repeated).length], [0, 0]);
  answer = async () => '别的房间照常。';
  check('a second room stays live', speeches(await say(otherRoom, '@阿栗 给我一个颜色。')).length, 1);
  await holdGroup('纸条上写着“可以回了，谁在门外？”', 'group-part-2', 1);
  await silentPrivate(last, 'part-blue', 0);
  await sayPrivate('after-parts', '我喜欢第二段的桥。', '嗯，我也喜欢那座桥。');
  const privateMessages = intimate.at(-1).filter(m => m.role === 'user').map(m => m.content);
  // Chat providers may combine adjacent user turns in one message.
  const contents = privateMessages.join('\n');
  check('the next request can read both parts in order, just once',
    [contents.split(note).length - 1, contents.split(last).length - 1, contents.indexOf(note) < contents.indexOf(last)], [1, 1, true]);
  await holdGroup('有人敲了三次门。', 'group-part-3', 0);
  check('group holds all three messages once', (await history(batchRoom)).filter(m => m.from === 'user').length, 4);
  let batchCalls = 0;
  answer = async i => ['星星', '树影', '雪地'][i] + (++batchCalls);
  const opened = speeches(await say(batchRoom, '我想听听大家各自对结局的看法。'));
  check('a new all-member invitation opens the floor', new Set(opened.map(x => x.from)).size, 3);
  await holdGroup('我先发三条，请暂时别接话。', 'until-mention', 3);
  check('a direct mention ends the wait for the addressed member',
    speeches(await say(batchRoom, '@小野 和你打声招呼。')).map(m => m.from), [bots[1]]);
  await holdGroup('接下来 3 条先别回。', 'until-quote', 3);
  check('a quote of a member ends the wait',
    speeches(await say(batchRoom, '我喜欢这个。', { quote: { messageId: opened[0].messageId } })).map(m => m.from), [opened[0].from]);
  await holdGroup('我分两段发，你们都先不要回答。', 'until-done', 2);
  check('explicit release ends the group wait', speeches(await say(batchRoom, '可以回了。')).length > 0, true);
  await holdGroup('接下来两条先别回。', 'until-stop', 2);
  await api(batchRoom + '/chat/stop', {});
  check('stop also releases the group', speeches(await say(batchRoom, '今天多买了两串糖葫芦。')).length > 0, true);
  await silentPrivate('我分两段发，你先不要回答。', 'until-question', 2);
  await sayPrivate('early-question', '后来呢？', '车站到了。');
  await silentPrivate('接下来三条别回复，我先发图。', 'until-done-private', 3);
  await sayPrivate('early-done', '我发完了。', '一共三张。');
  await silentPrivate('我分十条发，先别接话。', 'replacing', 10);
  await silentPrivate('下面两段先别回。', 'replace', 2);
  const origin = await silentPrivate('接下来两条别回复。', 'until-remove', 2);
  await silentPrivate('第一句没有说完。', 'until-remove-part', 1);
  assert.equal((await api('/api/dimension/bots/' + bots[0] + '/messages/' + origin, {}, 'DELETE')).deleted, true);
  await sayPrivate('after-remove', '今天路上好安静。', '天色晚了。');
  await silentPrivate('接下来两条别回复。', 'until-legacy', 2);
  answer = async () => '兼容旧端。';
  sendPrivate('第一条是清晨。', 'batch-legacy', false);
  await until(() => frames.some(f => !f.history && f.role === 'assistant' && f.text === '兼容旧端。'), 'old client always answers');
  await sayPrivate('reported', '他问我，先别接话。', '那你当时说了什么？');
  check('transient counter is absent from both histories',
    [...await history(batchRoom), ...await privateHistory()].some(m => 'listenRemaining' in m), false);

  const addressedRoom = await newGroup();
  await api(addressedRoom + '/activity-level', { level: 'quiet' }, 'PUT');
  answer = async i => ['车站的风有点凉。', '我想去买杯茶。', '树叶又落了一地。'][i] + (++batchCalls);
  for (const phrase of ['剧里她说，大家每人都说一句。', '我没有让大家各自评价那盘菜。', '爸爸讲过，想听听各位的意见。']) {
    check('quiet room keeps its normal ceiling on ' + phrase, speeches(await say(addressedRoom, phrase)).length, 1);
  }
  check('a direct invitation still respects the configured quiet ceiling',
    speeches(await say(addressedRoom, '想听听大家各自对这次演出的看法。')).length, 2);
  await api(addressedRoom + '/activity-level', { level: 'custom', customLimit: 0 }, 'PUT');
  check('a new invitation cannot override an explicit zero ceiling',
    speeches(await say(addressedRoom, '大家各自怎么看？')).length, 0);

  for (const bid of bots)
    check('chat never creates Work ' + bid, (await api('/api/dimension/work/sessions?botId=' + bid)).runs.length, 0);
  check('fixture clean', fixture.errors.length, 0);
  log.completed = true;
} finally {
  ws?.close();
  await fixture.close();
  await app?.stop();
  log.ok = log.completed && log.checks.length > 0 && log.checks.every((t) => t.ok);
  await writeFile(path.join(output, 'result.json'), JSON.stringify(log, null, 2));
  console.log('RESULT', log.checks.filter((t) => t.ok).length, '/', log.checks.length, output);
  if (!log.ok) process.exitCode = 1;
}
