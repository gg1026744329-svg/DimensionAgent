import assert from 'node:assert/strict';
import { createConversationDrafts } from '../ui/experience-drafts.js';

const context = { mode: 'chat', botId: 'alpha', groupId: '' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
class Storage {
  constructor() { this.values = new Map(); }
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

function remoteApi(remote, calls, failPut = false) {
  return async (route, options = {}) => {
    const method = options.method || 'GET';
    calls.push({ route, method, body: options.body ? JSON.parse(options.body) : null });
    if (method === 'GET') return { draft: remote ? { ...context, ...remote, revision: String(remote.revision) } : null };
    if (method === 'PUT') {
      if (failPut) throw Object.assign(Error('offline'), { status: 503 });
      const body = JSON.parse(options.body);
      remote = { text: body.text, revision: Number(body.baseRevision) + 1 };
      return { draft: { ...context, ...remote, revision: String(remote.revision) } };
    }
    if (method === 'DELETE') { remote = null; return { cleared: true }; }
    throw Error('unexpected command');
  };
}

const tests = [];
async function test(name, run) {
  await run(); tests.push(name); console.log(`PASS ${name}`);
}

await test('Manual emptying deletes only the matching server draft', async () => {
  const calls = [], storage = new Storage();
  let currentRemote = null;
  const api = async (route, options = {}) => {
    const method = options.method || 'GET'; calls.push({ method });
    if (method === 'GET') return { draft: currentRemote ? { ...context, ...currentRemote, revision: String(currentRemote.revision) } : null };
    if (method === 'PUT') {
      const body = JSON.parse(options.body); currentRemote = { text: body.text, revision: Number(body.baseRevision) + 1 };
      return { draft: { ...context, ...currentRemote, revision: String(currentRemote.revision) } };
    }
    currentRemote = null; return { cleared: true };
  };
  const actual = createConversationDrafts(api, { storage });
  await actual.activate(context);
  actual.capture('delete me'); actual.flushAll(); await sleep(20);
  assert.equal(currentRemote.text, 'delete me');
  actual.capture(''); actual.flushAll(); await sleep(20);
  assert.equal(currentRemote, null);
  assert(calls.some(call => call.method === 'DELETE'));
});

await test('Failed backend saves restore from bounded local outbox without submitting', async () => {
  const storage = new Storage(), calls = [];
  const offline = createConversationDrafts(remoteApi(null, calls, true), { storage });
  await offline.activate(context);
  offline.capture('离线草稿'); offline.flushAll(); await sleep(20);
  assert.equal(storage.length, 1);
  assert(calls.every(call => call.route === '/api/dimension/draft' || call.route.startsWith('/api/dimension/draft?')));

  let remote = null; const retryCalls = [];
  const api = async (route, options = {}) => {
    const method = options.method || 'GET'; retryCalls.push({ route, method });
    if (method === 'GET') return { draft: null };
    const body = JSON.parse(options.body); remote = { text: body.text, revision: 1 };
    return { draft: { ...context, ...remote, revision: '1' } };
  };
  const reopened = createConversationDrafts(api, { storage });
  let visible = '';
  await reopened.activate(context, { apply: text => { visible = text; } });
  await sleep(20);
  assert.equal(visible, '离线草稿');
  assert.equal(remote.text, '离线草稿');
  assert.equal(storage.length, 0);
  assert(retryCalls.every(call => call.route.startsWith('/api/dimension/draft')));
});

await test('Typing during send cleanup preserves the new draft', async () => {
  const storage = new Storage(); let resolveFirst, currentRemote = null, deletes = 0;
  const puts = [];
  const api = async (route, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET') return { draft: null };
    if (method === 'DELETE') { ++deletes; currentRemote = null; return { cleared: true }; }
    const body = JSON.parse(options.body); puts.push(body);
    if (puts.length === 1) await new Promise(resolve => { resolveFirst = resolve; });
    currentRemote = { text: body.text, revision: puts.length };
    return { draft: { ...context, ...currentRemote, revision: String(puts.length) } };
  };
  const drafts = createConversationDrafts(api, { storage });
  await drafts.activate(context);
  drafts.capture('submitted'); drafts.flushAll(); await sleep(5);
  const clearing = drafts.clearAfterSend();
  drafts.capture('new input'); drafts.flushAll();
  resolveFirst(); await clearing; await sleep(20);
  assert.equal(deletes, 0);
  assert.equal(currentRemote.text, 'new input');
  assert.equal(puts.length, 2);
});

await test('Slow reads cannot resurrect text sent before their response', async () => {
  const storage = new Storage(); let resolveRead, deletes = 0, visible = 'initial';
  const api = async (route, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET') {
      await new Promise(resolve => { resolveRead = resolve; });
      return { draft: { ...context, text: 'already sent', revision: '7' } };
    }
    if (method === 'DELETE') {
      const body = JSON.parse(options.body);
      assert.equal(body.revision, '7'); ++deletes; return { cleared: true };
    }
    throw Error('no save expected');
  };
  const drafts = createConversationDrafts(api, { storage });
  const loading = drafts.activate(context, { apply: text => { visible = text; } });
  const clearing = drafts.clearAfterSend();
  resolveRead(); await Promise.all([loading, clearing]);
  assert.equal(visible, '');
  assert.equal(deletes, 1);
});

await test('Reopening older edits and deletions preserves a concurrent remote revision', async () => {
  for (const text of ['local edit','']) {
    const storage = new Storage(), key = JSON.stringify(['chat','alpha','']);
    // Old releases did not store the revision on which the offline edit was based.
    storage.setItem('dimension.conversation-draft.v1.' + encodeURIComponent(key),
      JSON.stringify({key,text,mutation:1,updatedAt:5}));
    const writes = [];
    let status,visible;
    const drafts = createConversationDrafts(remoteApi({text:'newer',revision:8},writes),
      {storage,onStatus:value=>{status=value;}});
    await drafts.activate(context,{apply:value=>{visible=value;}});
    assert.equal(visible,text);
    assert.equal(status.conflict.remoteText,'newer');
    assert.deepEqual(writes.map(row=>row.method),['GET']);
    status.conflict.choose(false);
    assert.equal(visible,'newer');
    assert.equal(storage.length,0);
    assert.deepEqual(writes.map(row=>row.method),['GET']);
  }
});

await test('A rejected Work send restores only its own draft and keeps subsequent typing', async () => {
  const a={mode:'work',botId:'alpha'}, b={mode:'work',botId:'beta'}, calls=[];
  const drafts=createConversationDrafts(remoteApi(null,calls),{storage:new Storage()});
  let visible='';
  const editor={readCurrent:()=>visible,apply:t=>{visible=t;}};
  await drafts.activate(a,editor);
  await drafts.activate(b,editor);visible='later in B';drafts.capture(visible);
  assert.equal(await drafts.restoreUnsent(a,'unsent from A'),true);
  assert.equal(visible,'later in B');
  assert.equal(await drafts.restoreUnsent(b,'older rejected B'),false);
  assert.equal(visible,'later in B');
  await drafts.activate(a,editor);
  assert.equal(visible,'unsent from A');
});

await test('A confirmed send deletion uses the empty server revision for text typed during its response',async()=>{
  let began,finish,saved=null;
  const started=new Promise(ok=>began=ok),gate=new Promise(ok=>finish=ok),puts=[];
  const storage=new Storage();
  const drafts=createConversationDrafts(async(route,opts={})=>{
    if(!opts.method) return {draft:{...context,text:'submitted',revision:'7'}};
    if(opts.method==='DELETE'){began();await gate;return {cleared:true};}
    const b=JSON.parse(opts.body);puts.push(b.baseRevision);
    if(b.baseRevision!=='0')throw Object.assign(Error('own deletion was ignored'),{status:409});
    saved=b.text;return {draft:{...context,text:saved,revision:'8'}};
  },{storage});
  await drafts.activate(context);const cleanup=drafts.clearAfterSend();await started;
  drafts.capture('next message');drafts.flushAll();finish();await cleanup;await sleep(20);
  assert.deepEqual(puts,['0']);assert.equal(saved,'next message');assert.equal(storage.length,0);
});

await test('Reopening while our committed write awaits its reply does not invent a second writer',async()=>{
  let stored=null,ack,begin,status;const puts=[];
  const gate=new Promise(ok=>ack=ok),started=new Promise(ok=>begin=ok);
  const d=createConversationDrafts(async(route,opts={})=>{
    if(!opts.method)return {draft:route.includes('alpha')?stored:null};
    const b=JSON.parse(opts.body);const base=stored?.revision||'0';
    if(b.baseRevision!==base)throw Object.assign(Error('stale'),{status:409});
    stored={...context,text:b.text,revision:String(+base+1)};const response={draft:stored};
    puts.push(b.text);if(puts.length===1){begin();await gate;}return response;
  },{storage:new Storage(),onStatus:s=>status=s});
  await d.activate(context);d.capture('1');d.flushAll();await started;d.capture('2');d.flushAll();
  await d.activate({...context,botId:'beta'});const reopening=d.activate(context);await sleep(15);
  ack();await reopening;await sleep(35);assert.equal(stored.text,'2');assert.deepEqual(puts,['1','2']);assert(!status.conflict);
});
await test('A third-party edit after our own save is never silently used as the base for different visible text',async()=>{
  let first=true,open,started,status,stored=null;const writes=[];
  const startedRead=new Promise(ok=>started=ok),gate=new Promise(ok=>open=ok),storage=new Storage();
  const d=createConversationDrafts(async(route,opts={})=>{
    if(!opts.method){const snapshot=stored;if(first){first=false;started();await gate;}return {draft:snapshot};}
    const b=JSON.parse(opts.body);writes.push(b);
    assert.equal(b.baseRevision,stored?.revision||'0');stored={...context,text:b.text,revision:'1'};return {draft:stored};
  },{storage,onStatus:s=>status=s});
  const opening=d.activate(context);await startedRead;d.capture('mine');d.flushAll();await sleep(15);
  assert.equal(stored.text,'mine');stored={...context,text:'their later edit',revision:'2'};open();await opening;
  assert.deepEqual([status.conflict?.localText,status.conflict?.remoteText],['mine','their later edit']);
  d.capture('still typing mine');d.flushAll();await sleep(20);assert.equal(writes.length,1);
  assert.equal(stored.text,'their later edit');assert(storage.length>0);
});
await test('deleted run ignores delayed save failure without losing unrelated local drafts', async()=>{
  const storage=new Storage(), a={mode:'work',botId:'alpha',runId:'A'}, b={...a,runId:'AB'};
  storage.setItem('dimension.conversation-draft.v1.broken','{');
  let begin, fail;
  const started=new Promise(ok=>begin=ok);
  const d=createConversationDrafts(async(route,options={})=>{
    if(!options.method)return {draft:null};
    begin();return new Promise((_,reject)=>{fail=reject});
  },{storage});
  await d.activate(a);d.capture('remove me');d.flushAll();await started;
  await d.activate(b);d.capture('preserve me');
  d.forgetRuns(new Set(['A']));
  fail(Error('offline'));await sleep(10);
  assert.equal(await d.restoreUnsent(a,'late'),false);
  assert.equal(storage.length,2);
  assert([...storage.values.values()].some(v=>v.includes('preserve me')));
  d.forgetRuns(new Set(['AB']));
});
await test('advisor answers clear only the exact originating draft across task switches', async()=>{
  const a={mode:'work',botId:'alpha',runId:'one',channel:'advisor'};
  const b={...a,runId:'two'};
  const rows=new Map();
  const d=createConversationDrafts(async(route,opts={})=>{
    if(!opts.method)return {draft:rows.get(new URL(route,'http://localhost').searchParams.get('runId'))||null};
    const body=JSON.parse(opts.body);
    assert.equal(body.channel,'advisor');
    if(opts.method==='DELETE'){
      assert.equal(rows.get(body.runId).revision,body.revision);
      rows.delete(body.runId);
      return {cleared:true};
    }
    const draft={...body,revision:String(Number(body.baseRevision)+1)};
    rows.set(body.runId,draft);
    return {draft};
  },{storage:new Storage()});
  await d.activate(a);
  const first=d.beginAdvisorSend(a,'one');
  await first.ready;
  await d.activate(b);
  assert.equal(d.beginAdvisorSend(a,'wrong scope'),null);
  const second=d.beginAdvisorSend(b,'two');
  await second.ready;
  await first.acknowledge();
  assert.equal(rows.has('one'),false);
  assert.equal(rows.get('two').text,'two');
  d.capture('changed');
  d.capture('two');
  await second.acknowledge();
  const third=d.beginAdvisorSend(b,'two');
  await third.ready;
  assert.equal(rows.get('two').text,'two');
  await third.acknowledge();
  assert.equal(rows.size,0);
});
console.log(JSON.stringify({ passed: true, checks: tests.length }));
