import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

// Only loopback HTTP is used. No installed application source or live model
// configuration is read; this artificial credential exists only in this test.
const executable = process.argv[2];
if (!executable) throw new Error('Usage: node model-http-fixture.mjs <model_test.exe> [output-directory]');
const outputDirectory = process.argv[3] && path.resolve(process.argv[3]);
if (outputDirectory) await mkdir(outputDirectory, { recursive: true });
const credential = 'fixture-key-never-echo-4b72';
const errors = [];
const requests = {};
const sockets = new Set();
let redirectedRequests = 0;
let largestRequest = 0;
let largestTextRequest = 0;
let largestChatRequest = 0;
let largestWorkRequest = 0;
let largestWorkTextRequest = 0;
const imageEvidence = [];
const uploadEvidence = [];
const workPayloadEvidence = [];

function inspectImage(url, index, scenario, protocol) {
  assert.equal(typeof url, 'string');
  assert.match(url, /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/);
  const encoded = url.slice('data:image/png;base64,'.length);
  const png = Buffer.from(encoded, 'base64');
  assert.equal(png.toString('base64'), encoded, 'Image is not canonical base64');
  assert.ok(png.length <= 5 * 1024 * 1024, 'Image binary exceeded its limit');
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  assert.equal(png.readUInt32BE(16), 3);
  assert.equal(png.readUInt32BE(20), 2);
  assert.deepEqual(png.subarray(24, 29), Buffer.from([8, 2, 0, 0, 0]));
  const compressed = [];
  let offset = 8;
  let ended = false;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    assert.ok(offset + 12 + length <= png.length, 'PNG chunk was truncated');
    if (type === 'IDAT') compressed.push(png.subarray(offset + 8, offset + 8 + length));
    if (type === 'IEND') { assert.equal(offset + 12, png.length); ended = true; }
    offset += length + 12;
  }
  assert.ok(ended && compressed.length);
  const pixels = inflateSync(Buffer.concat(compressed), { maxOutputLength: 1024 });
  const expected = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 255,
    0, 255, 255, 255, 0, 0, 0, 255, 0, 255]);
  if (index % 2) for (let i = 0; i < expected.length; ++i) if (i % 10) expected[i] ^= 255;
  assert.deepEqual(pixels, expected, 'Actual PNG pixels changed in transport');
  if (scenario.endsWith('vision-large')) assert.equal(png.length, 5 * 1024 * 1024);
  if (scenario === 'vision-near-limit') assert.equal(png.length, 4 * 1024 * 1024);
  imageEvidence.push({ scenario, protocol, index, width: 3, height: 2, binaryBytes: png.length,
    sha256: createHash('sha256').update(png).digest('hex'),
    decodedScanlines: [...pixels], actualPixelsVerified: true });
}

const delta = (value, finish = null) => ({ choices: [{ index: 0, delta: value, finish_reason: finish }] });
const data = (value) => `data: ${JSON.stringify(value)}\r\n\r\n`;
const jsonReply = {
  error: null,
  choices: [{ index: 0, message: { role: 'assistant', content: 'JSON答复😀', reasoning_content: '非流式思考',
    tool_calls: [{ id: 'json_call', type: 'function', function: { name: 'search', arguments: '{"q":"猫"}' } }] },
    finish_reason: 'tool_calls' }], usage: { prompt_tokens: 7, completion_tokens: 4, completion_tokens_details:{reasoning_tokens:1.5} },
};
const responsesReply = { status: 'completed', error: null, output: [
  { type: 'reasoning', summary: [{ type: 'summary_text', text: '摘要🧠' }] },
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '响应🙂' }] },
  { type: 'function_call', id: 'item_2', call_id: 'response_call', name: 'search', arguments: '{"q":"猫"}' },
], usage: { input_tokens: 8, output_tokens: 9, output_tokens_details:{reasoning_tokens:5} } };

function track(server) {
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function sseHeaders(res) {
  res.writeHead(200, { 'Content-Type': 'Text/Event-Stream; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.flushHeaders();
}

function pause(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function fragmented(res, text) {
  // Every UTF-8 multibyte scalar is necessarily split across writes. Delays
  // prevent all application writes from collapsing into a single network read.
  const bytes = Buffer.from(text);
  for (let index = 0; index < bytes.length && !res.destroyed;) {
    const length = bytes[index] >= 0x80 ? 1 : Math.min(7, bytes.length - index);
    res.write(bytes.subarray(index, index + length));
    index += length;
    await pause(1);
  }
  if (!res.destroyed) res.end();
}

async function largeWrites(res, parts, scenario, { end = true } = {}) {
  const entry = { scenario, kind: 'response', writtenBytes: 0, closed: false };
  workPayloadEvidence.push(entry);
  res.once('close', () => { entry.closed = true; });
  for (const part of parts) {
    if (res.destroyed) break;
    entry.writtenBytes += Buffer.byteLength(part);
    if (!res.write(part)) {
      await new Promise((resolve) => {
        const ready = () => { res.off('drain', ready); res.off('close', ready); resolve(); };
        res.once('drain', ready); res.once('close', ready);
      });
    }
  }
  if (end && !res.destroyed) res.end();
}

const redirectServer = http.createServer((req, res) => {
  ++redirectedRequests;
  req.resume();
  res.end('Redirect should never be followed');
});
track(redirectServer);
const redirectPort = await listen(redirectServer);

function messagesFixture(body, scenario, count, res) {
  assert.equal(body.stream,true);
  assert.equal(body.max_tokens,4096);
  assert.deepEqual(body.thinking,{type:'enabled'});
  if(scenario==='messages-catalog'){
    assert.equal(body.model,'deepseek-flash');
    assert.deepEqual(body.tools.map(t=>t.name),[1,9].includes(count)?
      ['search','work_more_tools']:['search','update_plan','work_more_tools']);
    const refs=body.messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result')
      .flatMap(b=>b.content.filter(c=>c.type==='tool_reference').map(c=>[b.tool_use_id,c.tool_name]));
    const loaded=count===2||count===10;
    assert.deepEqual(refs,loaded?[['catalog-id','update_plan']]:[]);
    assert.deepEqual(body.tools.filter(t=>t.defer_loading).map(t=>t.name),loaded?['update_plan']:[]);
    if(count===3)assert(!JSON.stringify(body.messages).includes('mock-signed'));
    const content=count===1?[{type:'thinking',thinking:'fixture',signature:'mock-signed'},
      {type:'tool_use',id:'catalog-id',name:'work_more_tools',input:{names:['update_plan']}}]:[{type:'text',text:'done'}];
    res.writeHead(200,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({type:'message',role:'assistant',content,usage:{input_tokens:60,output_tokens:17},stop_reason:count===1?'tool_use':'end_turn'}));
  }
  assert.deepEqual(body.tools.map(t=>[t.name,t.input_schema.type]),[['search','object']]);
  const [user,first,result,update,assistant,tools]=body.messages;
  assert.equal(user.content[0].text,'你好');
  assert.deepEqual(first.content,[{type:'tool_use',name:'search',id:'history_call',input:{q:'old'}}]);
  assert.deepEqual(result.content,[{type:'tool_result',tool_use_id:'history_call',content:[{type:'text',text:'historical result'}]}]);
  const done=()=>{
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({type:'message',role:'assistant',content:[{type:'text',text:'done'}],
      usage:{input_tokens:22,output_tokens:1},stop_reason:'end_turn'}));
  };
  if(scenario==='messages-pro'){
    assert.equal(body.model,'deepseek-v4-pro');
    assert.equal(body.system,'lead\n\nextra');
    assert.equal(body.output_config.effort,'low');
    assert.equal(user.content[1].source.media_type,'image/png');
    assert.ok(user.content[1].source.data.startsWith('iVBOR'));
    assert.equal(update,undefined);
    return done();
  }
  assert.equal(body.model,'deepseek-flash');
  assert.equal(body.system,'Test fixture only');
  assert.equal(body.output_config.effort,'max');
  if(scenario==='messages-retry-replay'){
    assert.deepEqual(body.messages.map(m=>m.role),['user','assistant','user','assistant','user','assistant','user']);
    assert.equal(update.content[0].text,'earlier plain reply');
    assert.match(assistant.content[0].text,/Runtime continuation/);
    assert.deepEqual(tools.content.map(b=>b.type),['thinking','tool_use']);
    assert.equal(tools.content[1].id,'second-check');
    assert.equal(body.messages.at(-1).content[0].tool_use_id,'second-check');
    return done();
  }
  if(scenario==='messages-repair'){
    assert.equal(update.role,'assistant');
    assert.equal(update.content[0].text,'original response');
    assert.equal(assistant.role,'user');
    assert.equal(assistant.content.at(-1).text,'missing evidence');
    return done();
  }
  if(scenario==='messages-moved'){
    assert.deepEqual(assistant.content.map(t=>t.type),['text','tool_use','tool_use']);
    assert(!JSON.stringify(assistant).includes('sig-'));
    return done();
  }
  if(scenario==='messages-round'){
    assert.deepEqual(update,{role:'system',content:[{type:'text',text:'after user'}]});
    if(count>1){
      if(count===2){
        assert.deepEqual(assistant.content.slice(0,3),[
          {type:'thinking',thinking:'第一',signature:'sig-one'},{type:'text',text:'继续'},
          {type:'thinking',thinking:'第二',signature:'sig-two'}]);
      }else{
        assert.equal(JSON.stringify(assistant).includes('sig-'),false);
        assert(!assistant.content.some(t=>t.type==='thinking'));
      }
      assert.deepEqual(assistant.content.at(-2),{type:'tool_use',id:'first',name:'search',input:{q:'测试'}});
      assert.deepEqual(assistant.content.at(-1),{type:'tool_use',id:'second',name:'search',input:{}});
      assert.deepEqual(tools.content.map(c=>c.type),['tool_result','tool_result','text']);
      assert.equal(tools.content[0].is_error,true);
      return done();
    }
  }
  const packets=[{type:'message_start',message:{type:'message',role:'assistant',content:[],
    usage:{input_tokens:10,cache_read_input_tokens:100,cache_creation_input_tokens:3,output_tokens:1}}},{type:'ping'}];
  const add=(index,content_block,deltas=[])=>{
    packets.push({type:'content_block_start',index,content_block});
    for(const delta of deltas)packets.push({type:'content_block_delta',index,delta});
    packets.push({type:'content_block_stop',index});
  };
  add(0,{type:'thinking',thinking:''},[{type:'thinking_delta',thinking:'第一'},{type:'signature_delta',signature:'sig-'},{type:'signature_delta',signature:'one'}]);
  add(1,{type:'text',text:'继'},[{type:'text_delta',text:'续'}]);
  add(2,{type:'thinking',thinking:'第二',signature:'sig-two'});
  add(3,{type:'tool_use',id:'first',name:'search',input:{}},[
    {type:'input_json_delta',partial_json:'{"q":'},{type:'input_json_delta',partial_json:scenario==='messages-truncated'?'"':'"测试"}'}]);
  add(4,{type:'tool_use',id:scenario==='messages-repeat'?'first':'second',name:'search',input:{}});
  packets.push({type:'message_delta',delta:{stop_reason:scenario==='messages-length'?'max_tokens':'tool_use'},
    usage:{output_tokens:79,output_tokens_details:{thinking_tokens:67},cache_read_input_tokens:100, input_tokens:scenario==='messages-usage'?2147483647:10}});
  if(scenario==='messages-garbage')packets[3].delta.type='text_delta';
  if(scenario==='messages-index')packets[3].index=3;
  if(scenario==='messages-twice')packets.push(packets.at(-1));
  if(!['messages-nostop','messages-done'].includes(scenario))packets.push({type:'message_stop'});
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  for(const p of packets)res.write('event: '+p.type+'\ndata: '+JSON.stringify(p)+'\n\n');
  res.end(scenario==='messages-done'?'data: [DONE]\n\n':'');
}

const server = http.createServer(async (req, res) => {
  req.on('error', () => {});
  res.on('error', () => {});
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const scenario = url.pathname.split('/')[1];
    const work = scenario.startsWith('work-') || scenario.startsWith('responses-work-');
    requests[scenario] = (requests[scenario] || 0) + 1;
    if (scenario === 'capture') {
      ++redirectedRequests;
      req.resume();
      res.end('Unexpected redirect');
      return;
    }
    assert.equal(req.method, 'POST');
    if (scenario.startsWith('messages-')) {
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-api-key'],credential);
      assert.equal(req.headers['anthropic-version'],'2023-06-01');
      assert.equal(url.pathname,'/'+scenario+'/v1/messages');
    } else assert.equal(req.headers.authorization, `Bearer ${credential}`);
    assert.match(req.headers['content-type'], /^application\/json/);
    if (scenario === 'vision-stalled-upload') {
      const entry = { scenario, declaredBytes: Number(req.headers['content-length']), bytesRead: 0,
        bytesReadWhilePaused: req.socket.bytesRead, closed: false };
      assert.ok(entry.declaredBytes > 4 * 1024 * 1024 && entry.declaredBytes <= 12 * 1024 * 1024);
      uploadEvidence.push(entry);
      req.pause();
      // A paused Node socket cannot observe a queued FIN until it reads again.
      // Resume after the client's 500 ms cancellation. TCP may already have
      // queued body bytes; this checks cancellation/closure, not send progress.
      let resumed = false;
      const resume = setTimeout(() => {
        entry.bytesReadWhilePaused = req.socket.bytesRead;
        resumed = true;
        req.resume();
      }, 750);
      req.socket.once('close', () => {
        entry.closed = true; entry.bytesRead = req.socket.bytesRead;
        if (!resumed) entry.bytesReadWhilePaused = entry.bytesRead;
        clearTimeout(resume);
      });
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    largestRequest = Math.max(largestRequest, bytes.length);
    if (work) {
      largestWorkRequest = Math.max(largestWorkRequest, bytes.length);
      workPayloadEvidence.push({ scenario, kind: 'request', bytes: bytes.length });
    } else largestChatRequest = Math.max(largestChatRequest, bytes.length);
    const body = JSON.parse(bytes.toString('utf8'));
    if(scenario.startsWith('messages-'))return messagesFixture(body,scenario,requests[scenario],res);
    if(scenario==='work-ds-max'){
      assert.equal(body.model,'deepseek-flash');
      assert.equal(body.reasoning_effort,'max');
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:'ok'},finish_reason:'stop'}]}));
    }
    assert.equal(body.model, 'fixture-model');
    assert.equal(body.stream, true);
    const responses = scenario.startsWith('responses-');
    const vision = scenario.includes('vision');
    assert.equal(url.pathname, `/${scenario}/v1/${responses ? 'responses' : 'chat/completions'}`);
    if (responses) {
      assert.equal(body.max_output_tokens, 4096);
      const output = body.input.find((item) => item.type === 'function_call_output');
      assert.equal(output.call_id, 'history_call');
      assert.equal(output.output, 'historical result');
      assert.equal(body.input.find((item) => item.type === 'function_call').name, 'search');
      assert.equal(body.tools[0].name, 'search');
      assert.equal(body.tools[0].strict, false);
    } else {
      assert.equal(body.max_tokens, 4096);
      const output = body.messages.find((item) => item.role === 'tool');
      assert.equal(output.tool_call_id, 'history_call');
      assert.equal(output.content, 'historical result');
      assert.equal(body.messages.find((item) => item.role === 'assistant').tool_calls[0].function.name, 'search');
      assert.equal(body.tools[0].function.name, 'search');
      assert.equal(body.stream_options.include_usage, true);
      if (scenario === 'chat-sampling') {
        assert.deepEqual(body.thinking, { type: 'disabled' });
        assert.equal(body.temperature, 0.8);
      } else if (scenario === 'work-reasoning') {
        assert.deepEqual(body.thinking, { type: 'enabled' });
        assert.equal(body.reasoning_effort, 'high');
        if (requests[scenario] === 2) {
          const generated = body.messages.find(message => message.role === 'assistant' &&
            message.tool_calls?.some(call => call.id === 'json_call'));
          assert.equal(generated?.reasoning_content, '非流式思考');
        }
      } else {
        assert.equal('thinking' in body, false, 'Default/Work request unexpectedly changed thinking mode');
        assert.equal('temperature' in body, false, 'Default/Work request unexpectedly changed temperature');
        assert.equal('reasoning_effort' in body, false, 'Unconfigured request unexpectedly changed reasoning effort');
      }
    }
    if (vision) {
      assert.ok(bytes.length <= (work ? 48 : 12) * 1024 * 1024, 'Image request exceeded wire bound');
      const messages = responses ? body.input : body.messages;
      const imageMessages = messages.filter((item) => Array.isArray(item.content));
      assert.ok(imageMessages.length >= 1 && imageMessages.length <= 2);
      let imageCount = 0;
      for (const message of imageMessages) {
        assert.equal(message.role, 'user');
        assert.equal(message.content[0].type, responses ? 'input_text' : 'text');
        assert.equal(typeof message.content[0].text, 'string');
        if (scenario === 'vision-empty') assert.equal(message.content[0].text, '');
        for (const part of message.content.slice(1)) {
          assert.equal(part.type, responses ? 'input_image' : 'image_url');
          inspectImage(responses ? part.image_url : part.image_url.url, imageCount++, scenario,
            responses ? 'responses' : 'chat-completions');
        }
      }
      assert.equal(imageCount, scenario.endsWith('-two') || scenario === 'vision-near-limit' ? 2 : 1);
      if (scenario.endsWith('vision-large') || scenario === 'vision-near-limit')
        assert.ok(bytes.length > 4 * 1024 * 1024, 'Large image did not exercise separate body limit');
    } else {
      if (work) largestWorkTextRequest = Math.max(largestWorkTextRequest, bytes.length);
      else largestTextRequest = Math.max(largestTextRequest, bytes.length);
      assert.ok(bytes.length <= (work ? 32 : 4) * 1024 * 1024, 'Text request exceeded profile bound');
    }
    switch (scenario) {
      case 'work-request':
      case 'responses-work-request':
      case 'work-escaped-request':
      case 'work-vision-two': {
        assert.ok(bytes.length > 4 * 1024 * 1024, 'Work did not send a real large request');
        const messages = responses ? body.input : body.messages;
        const text = messages[0].content;
        assert.equal(text, (scenario === 'work-escaped-request' ? '\u0001' : 'Q')
          .repeat(scenario === 'work-escaped-request' ? 1024 * 1024 : 5 * 1024 * 1024));
        if (vision) assert.ok(bytes.length > 12 * 1024 * 1024, 'Work did not exceed the old image body bound');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responses ? responsesReply : jsonReply));
        return;
      }
      case 'work-wire-overhead':
      case 'work-cancel-stream': {
        sseHeaders(res);
        const heartbeat = ':' + 'h'.repeat(8190) + '\n';
        const parts = Array(768).fill(heartbeat);
        parts.push(data(delta({ content: 'ok' }, scenario === 'work-cancel-stream' ? null : 'stop')));
        if (scenario !== 'work-cancel-stream') parts.push('data: [DONE]\n\n');
        await largeWrites(res, parts, scenario, { end: scenario !== 'work-cancel-stream' });
        return;
      }
      case 'work-large-stream':
      case 'responses-work-large-stream': {
        sseHeaders(res);
        const parts = [];
        const thinking = 'T'.repeat(64 * 1024), text = 'R'.repeat(64 * 1024);
        for (let i = 0; i < 80; ++i)
          parts.push(data(responses ? { type: 'response.reasoning_text.delta', delta: thinking } : delta({ reasoning_content: thinking })));
        for (let i = 0; i < 80; ++i)
          parts.push(data(responses ? { type: 'response.output_text.delta', delta: text } : delta({ content: text })));
        if (responses) parts.push(data({ type: 'response.completed', response: { status: 'completed', output: [
          { type: 'reasoning', summary: [{ type: 'summary_text', text: 'T'.repeat(5 * 1024 * 1024) }] },
          { type: 'message', content: [{ type: 'output_text', text: 'R'.repeat(5 * 1024 * 1024) }] },
        ] } }));
        else parts.push(data(delta({}, 'stop')), 'data: [DONE]\n\n');
        await largeWrites(res, parts, scenario);
        return;
      }
      case 'work-large-json':
      case 'responses-work-large-json': {
        const content = 'J'.repeat(5 * 1024 * 1024);
        const result = responses ? { status: 'completed', output: [
          { type: 'message', content: [{ type: 'output_text', text: content }] },
        ] } : { choices: [{ index: 0, message: { content }, finish_reason: 'stop' }] };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        await largeWrites(res, [JSON.stringify(result)], scenario);
        return;
      }
      case 'work-large-tools':
      case 'responses-work-large-tools': {
        const args = JSON.stringify({ q: 'A'.repeat(5 * 1024 * 1024) });
        sseHeaders(res);
        if (responses) {
          const item = { type: 'function_call', call_id: 'large_tool', name: 'search', arguments: args };
          await largeWrites(res, [data({ type: 'response.output_item.done', output_index: 0, item }),
            data({ type: 'response.completed', response: { status: 'completed', output: [item] } })], scenario);
        } else await largeWrites(res, [data(delta({ tool_calls: [{ index: 0, id: 'large_tool', type: 'function',
          function: { name: 'search', arguments: args } }] }, 'tool_calls')), 'data: [DONE]\n\n'], scenario);
        return;
      }
      case 'work-output-bound':
      case 'work-tool-bound': {
        sseHeaders(res);
        const content = 'x'.repeat(1536 * 1024);
        res.end(data(delta(scenario === 'work-output-bound' ? { reasoning_content: content } : {
          tool_calls: [{ index: 0, id: 'bounded', type: 'function', function: { name: 'search', arguments: JSON.stringify({ q: content }) } }],
        }, 'stop')));
        return;
      }
      case 'work-line-bound':
        sseHeaders(res);
        res.end(':' + 'x'.repeat(1024 * 1024 + 1));
        return;
      case 'work-event-bound':
        sseHeaders(res);
        res.end(('data: ' + ' '.repeat(128 * 1024) + '\n').repeat(9));
        return;
      case 'work-wire-bound':
        sseHeaders(res);
        res.end((':' + 'x'.repeat(8190) + '\n').repeat(129));
        return;
      case 'context-code':
      case 'context-message':
      case 'context-413':
      case 'generic-400':
      case 'generic-413':
      case 'malformed-400':
      case 'large-error-400':
      case 'negative-context-400': {
        const status = scenario.endsWith('413') ? 413 : 400;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        if (scenario === 'malformed-400') res.end('{');
        else if (scenario === 'large-error-400') res.end(JSON.stringify({ error: { message: 'x'.repeat(70 * 1024), code: 'context_length_exceeded' } }));
        else res.end(JSON.stringify({ error: {
          code: scenario === 'context-code' || scenario === 'context-413' ? 'context_length_exceeded' : 'invalid_request_error',
          message: scenario === 'context-message' ? "This model's maximum context length is 8192 tokens. However, you requested 9000 tokens. Please reduce the length of the messages or completion." :
            scenario === 'negative-context-400' ? 'Invalid tool schema. The context length was not exceeded.' : `Request body size or schema is invalid: ${credential}`,
        } }));
        return;
      }
      case 'context-json':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'context_window_exceeded', message: credential } }));
        return;
      case 'context-sse':
        sseHeaders(res);
        res.end('event: error\n' + data({ code: 'context_length_exceeded', message: credential }));
        return;
      case 'responses-context-sse':
        sseHeaders(res);
        res.end(data({ type: 'response.failed', response: { error: { code: 'context_length_exceeded', message: credential } } }));
        return;
      case 'sse': {
        sseHeaders(res);
        let text = '\uFEFF: heartbeat\r\n\r\n';
        text += data(delta({ reasoning_content: '先想🤔', content: '你' }));
        text += 'event: message\r\ndata: {"choices":\r\ndata: [{"index":0,"delta":{"content":"好🌏"}}]}\r\n\r\n';
        text += data(delta({ tool_calls: [
          { index: 1, id: 'call_', type: 'function', function: { name: 'se', arguments: '{"q":"' } },
          { index: 0, id: 'call_z', type: 'function', function: { name: 'other', arguments: '{}' } },
        ] }));
        text += data(delta({ tool_calls: [{ index: 1, id: 'a', function: { name: 'arch', arguments: '猫"}' } }] }));
        text += data(delta({}, 'tool_calls'));
        text += data({ choices: [], usage: { prompt_tokens: 123, completion_tokens: 45, completion_tokens_details:{reasoning_tokens:16} } });
        text += 'data: [DONE]\r\n\r\n';
        await fragmented(res, text);
        return;
      }
      case 'json':
      case 'work-reasoning':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        await fragmented(res, JSON.stringify(jsonReply));
        return;
      case 'no-usage':
      case 'chat-sampling':
        sseHeaders(res);
        res.end(data(delta({ content: 'ok' }, 'stop')));
        return;
      case 'chat-repeated-tools':
      case 'chat-one-no-index':
      case 'chat-ambiguous-index':
      case 'chat-repeated-id-conflict': {
        sseHeaders(res);
        const one=scenario==='chat-one-no-index';
        const chunk=(index,id,args,name='search')=>({index,id,type:'function',function:{name,arguments:args}});
        const send=calls=>res.write(data(delta({tool_calls:calls})));
        send(one?[chunk(undefined,'alpha','{"q":"')]:[chunk(1,'beta','{"q":"'),chunk(0,'alpha','{"q":"')]);
        if(scenario==='chat-ambiguous-index')send([{function:{arguments:'ambiguous'}}]);
        if(scenario==='chat-repeated-id-conflict')send([chunk(0,'alpha','conflict','other')]);
        for(let i=0;i<60;i++)send(one?[chunk(undefined,'alpha','猫')]:[chunk(0,'alpha','猫'),chunk(1,'beta','b')]);
        send(one?[{function:{arguments:'"}'}}]:[chunk(1,'beta','"}'),chunk(0,'alpha','"}')]);
        res.end(data(delta({},'tool_calls'))+'data: [DONE]\n\n');
        return;
      }
      case 'chat-usage-footer':
        sseHeaders(res);
        res.end(data(delta({content:'complete'},'stop'))+
          data({usage:{prompt_tokens:1200,prompt_cache_hit_tokens:1152,completion_tokens:17}})+'data: [DONE]\n\n');
        return;
      case 'responses-omitted-tool':
      case 'responses-swapped-id':
      case 'responses-swapped-name':
      case 'responses-swapped-item':
      case 'responses-swapped-args':
      case 'responses-unpaired-delta': {
        sseHeaders(res);
        const item=responsesReply.output[2],last={...item};
        if(scenario==='responses-swapped-id')last.call_id='different';
        if(scenario==='responses-swapped-name')last.name='other';
        if(scenario==='responses-swapped-item')last.id='different';
        if(scenario==='responses-swapped-args')last.arguments='{"q":"changed"}';
        const output=scenario==='responses-omitted-tool'?[]:[last];
        res.end(data({type:'response.output_item.added',output_index:0,item:{...item,arguments:''}})+
          data({type:'response.function_call_arguments.delta',output_index:0,
            item_id:scenario==='responses-unpaired-delta'?'unrelated':item.id,delta:item.arguments})+
          data({type:'response.completed',response:{status:'completed',output}}));
        return;
      }
      case 'responses-sse': {
        sseHeaders(res);
        const events = [
          { type: 'response.reasoning_summary_text.delta', delta: '摘要🧠' },
          { type: 'response.output_text.delta', output_index: 1, delta: '响应🙂' },
          { type: 'response.output_item.added', output_index: 2,
            item: { type: 'function_call', id: 'item_2', call_id: 'response_call', name: 'search', arguments: '' } },
          { type: 'response.function_call_arguments.delta', output_index: 2, item_id: 'item_2', delta: '{"q":' },
          { type: 'response.function_call_arguments.delta', output_index: 2, item_id: 'item_2', delta: '"猫"}' },
          { type: 'response.function_call_arguments.done', output_index: 2, arguments: '{"q":"猫"}' },
          { type: 'response.output_item.done', output_index: 2, item: responsesReply.output[2] },
          { type: 'response.completed', response: responsesReply },
        ];
        await fragmented(res, events.map((event) => `event: ${event.type}\n${data(event)}`).join(''));
        return;
      }
      case 'responses-json':
      case 'responses-vision':
      case 'responses-vision-two':
      case 'responses-vision-large':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responsesReply));
        return;
      case 'responses-tool-premature-done':
        sseHeaders(res);
        res.end(data({type: 'response.output_item.done', output_index: 2, item: responsesReply.output[2]}) + 'data: [DONE]\n\n');
        return;
      case 'responses-incomplete':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...responsesReply, status: 'incomplete' }));
        return;
      case 'chat-output-limit':
        sseHeaders(res);
        res.end(data(delta({ content: 'unfinished', tool_calls: [{ index: 0, id: 'partial', type: 'function', function: { name: 'search', arguments: '{' } }] }, 'length')) + 'data: [DONE]\n\n');
        return;
      case 'chat-output-limit-json':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ index: 0, message: { content: 'unfinished' }, finish_reason: 'length' }] }));
        return;
      case 'responses-output-limit':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...responsesReply, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }));
        return;
      case 'responses-output-limit-sse':
        sseHeaders(res);
        res.end(data({ type: 'response.function_call_arguments.delta', output_index: 0, delta: '{' }) +
          data({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }));
        return;
      case 'http-error':
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Do not echo ${credential}` } }));
        return;
      case 'redirect':
        res.writeHead(307, { Location: `http://127.0.0.1:${redirectPort}/capture` });
        res.end();
        return;
      case 'redirect-same':
        res.writeHead(302, { Location: '/capture' });
        res.end();
        return;
      case 'provider-error':
        sseHeaders(res);
        res.end(data({ error: { message: `Do not echo ${credential}` } }));
        return;
      case 'invalid-json':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`{"message":"${credential}",`);
        return;
      case 'duplicate-call-id':
        sseHeaders(res);
        res.end(data(delta({tool_calls:[0,1].map(index=>({index,id:'same',type:'function',
          function:{name:'search',arguments:'{}'}}))},'tool_calls'))+'data: [DONE]\n\n');
        return;
      case 'finish-error-tool':
        sseHeaders(res);
        res.end(data(delta({tool_calls:[{index:0,id:'valid',function:{name:'search',arguments:'{}'}}]}))
          +data(delta({},'insufficient_system_resource'))+'data: [DONE]\n\n');
        return;
      case 'finish-error-json':
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify({choices:[{index:0,message:{content:'partial'},finish_reason:'ERROR'}]}));
        return;
      case 'finish-error-text':
        sseHeaders(res);
        res.end(data(delta({content:'partial'},'cancelled'))+'data: [DONE]\n\n');
        return;
      case 'finish-error-choice':
        sseHeaders(res);
        res.end(data({choices:[{index:0,delta:{content:'partial'},error:{message:'redacted'},finish_reason:'stop'}]})+'data: [DONE]\n\n');
        return;
      case 'truncated':
        sseHeaders(res);
        res.end(data(delta({ content: 'unfinished' })));
        return;
      case 'invalid-tool':
        sseHeaders(res);
        res.end(data(delta({ tool_calls: [{ index: 0, id: 'bad', function: { name: 'search', arguments: '{' } }] }, 'tool_calls')) + 'data: [DONE]\n\n');
        return;
      case 'huge-line':
        sseHeaders(res);
        res.end('data: ' + 'x'.repeat(256 * 1024 + 1));
        return;
      case 'huge-body':
        sseHeaders(res);
        res.end((':' + 'x'.repeat(8190) + '\n').repeat(513));
        return;
      case 'huge-event':
        sseHeaders(res);
        res.end(('data: ' + 'x'.repeat(128 * 1024) + '\n').repeat(9));
        return;
      case 'huge-json':
      case 'vision-huge-json':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(' '.repeat(4 * 1024 * 1024 + 1));
        return;
      case 'html':
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<p>${credential}</p>`);
        return;
      case 'work-delayed-headers':
      case 'responses-work-delayed-first-body':
      case 'work-shared-first-budget': {
        if (scenario !== 'responses-work-delayed-first-body') await pause(350);
        if (res.destroyed) return;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.flushHeaders();
        if (scenario !== 'work-delayed-headers') await pause(350);
        if (!res.destroyed) res.end(JSON.stringify(responses ? responsesReply : jsonReply));
        return;
      }
      case 'work-accepted-without-headers':
        return;
      case 'slow-headers':
      case 'vision-slow-headers':
        // No timer or work outlives the client's cancellation.
        return;
      case 'slow-body':
      case 'responses-vision-slow-body':
        sseHeaders(res);
        res.write(': waiting\n\n');
        return;
      case 'work-continuous-progress': {
        sseHeaders(res);
        for (let i = 0; i < 9 && !res.destroyed; ++i) {
          res.write(data(delta({ content: 'a' })));
          await pause(55);
        }
        if (!res.destroyed) res.end(data(delta({}, 'stop')) + 'data: [DONE]\n\n');
        return;
      }
      case 'trickle': {
        sseHeaders(res);
        const timer = setInterval(() => { if (!res.destroyed) res.write(': ping\n\n'); }, 20);
        res.once('close', () => clearInterval(timer));
        return;
      }
      case 'callback':
        sseHeaders(res);
        res.write(data(delta({ content: 'callback' })));
        return;
      case 'disconnect':
        req.socket.destroy();
        return;
      case 'vision-chat':
      case 'vision-empty':
      case 'vision-two':
      case 'vision-large':
      case 'vision-near-limit':
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(jsonReply));
        return;
      default:
        throw new Error('Unknown fixture route');
    }
  } catch (error) {
    // Assertion payloads may include the synthetic key; retain no raw body.
    errors.push(String(error.message).replaceAll(credential, '[redacted]'));
    if (!res.headersSent) res.writeHead(422, { 'Content-Type': 'application/json' });
    if (!res.destroyed) res.end('{"error":{"message":"Fixture validation failed"}}');
  }
});
track(server);
const port = await listen(server);

let stdout = '';
let stderr = '';
let result = 1;
try {
  const child = spawn(path.resolve(executable), [`http://127.0.0.1:${port}`], {
    cwd: outputDirectory ?? process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { stdout += chunk; process.stdout.write(chunk); });
  child.stderr.on('data', (chunk) => { stderr += chunk; process.stderr.write(chunk); });
  const guard = setTimeout(() => child.kill(), 60000);
  try {
    result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code ?? 1));
    });
  } finally { clearTimeout(guard); }
  assert.equal(redirectedRequests, 0, 'A redirect was followed');
  assert.equal(requests['work-accepted-without-headers'], 1, 'Ambiguous model POST was replayed');
  assert.equal(errors.length, 0, errors.join('\n'));
  assert.ok(largestChatRequest > 10 * 1024 * 1024 && largestChatRequest <= 12 * 1024 * 1024,
    'Independent image request bound was not exercised');
  assert.ok(largestTextRequest <= 4 * 1024 * 1024, 'Oversized text body reached fixture');
  assert.ok(largestWorkTextRequest > 4 * 1024 * 1024 && largestWorkTextRequest <= 32 * 1024 * 1024,
    'Work did not send a request above the original 4 MiB bound');
  assert.ok(largestWorkRequest > 12 * 1024 * 1024 && largestWorkRequest <= 48 * 1024 * 1024,
    'Work did not send a request above the original 12 MiB image bound');
  assert.ok(workPayloadEvidence.some((entry) => entry.scenario === 'work-wire-overhead' && entry.writtenBytes > 4 * 1024 * 1024));
  assert.ok(workPayloadEvidence.some((entry) => entry.scenario === 'responses-work-large-stream' && entry.writtenBytes > 10 * 1024 * 1024));
  assert.ok(imageEvidence.some((entry) => entry.protocol === 'chat-completions'));
  assert.ok(imageEvidence.some((entry) => entry.protocol === 'responses'));
  await pause(50);
  assert.ok(workPayloadEvidence.some((entry) => entry.scenario === 'work-cancel-stream' &&
    entry.kind === 'response' && entry.writtenBytes > 4 * 1024 * 1024 && entry.closed), 'Large Work stream was not cancelled');
  assert.equal(uploadEvidence.length, 1, 'Cancelled image upload never reached fixture');
  assert.ok(uploadEvidence[0].closed && uploadEvidence[0].bytesReadWhilePaused < uploadEvidence[0].declaredBytes,
    'Paused-read image request was not cancelled and closed');
  assert.ok(Object.keys(requests).length >= 20, 'HTTP test suite did not run');
  if (outputDirectory) await writeFile(path.join(outputDirectory, 'model-http-result.json'), JSON.stringify({
    result, redirectedRequests, largestRequest, largestTextRequest, largestChatRequest, largestWorkRequest,
    largestWorkTextRequest, requests, errors, imageEvidence, uploadEvidence, workPayloadEvidence, stdout, stderr,
    network: 'ephemeral IPv4 loopback only', credentialSource: 'synthetic fixture constant',
  }, null, 2));
} finally {
  for (const socket of sockets) socket.destroy();
  await Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => redirectServer.close(resolve))]);
}
process.exitCode = result;
