// DimensionAgent 全 Windows 原生工坊 · WebView2 浏览器 · 单人蓝图 · 旁聊参谋端到端真机验收脚本
// 用法：
//   node tests/native-work-browser-blueprint-e2e.mjs --exe build/DImensionagent-native.exe --ui ui --output build/stage-verify-tests/native-e2e
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { collectWorkOperations, retainWorkEvents } from '../ui/work-operation-receipts.js';

const execFileAsync = promisify(execFile);
const project = path.resolve(import.meta.dirname, '..');

function parseOptions(argv) {
    const options = new Map();
    for (let i = 2; i < argv.length; i += 2) {
        const key = argv[i];
        const val = argv[i + 1];
        assert(key?.startsWith('--') && val !== undefined, `无效命令行参数: ${key}`);
        options.set(key.slice(2), val);
    }
    return options;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(fn, label, timeout = 30000) {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
        try {
            const value = await fn();
            if (value) return value;
        } catch (error) {
            if (error?.fatal) throw error;
            lastError = error;
        }
        await delay(50);
    }
    throw new Error(`Timeout: ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

function requestHttp(origin, route, payload, method = payload === undefined ? 'GET' : 'POST', headers = {}, timeoutMs = 45000) {
    const encoded = payload === undefined ? undefined : (typeof payload === 'string' ? payload : JSON.stringify(payload));
    return new Promise((resolve, reject) => {
        const req = http.request(origin + route, {
            method,
            headers: {
                ...(encoded === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(encoded) }),
                ...headers,
            },
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('error', reject);
            res.on('end', () => {
                const buffer = Buffer.concat(chunks);
                const text = buffer.toString('utf8');
                let value;
                try { value = JSON.parse(text); } catch {}
                resolve({ status: res.statusCode, headers: res.headers, buffer, text, value });
            });
        });
        req.on('error', reject);
        req.setTimeout(timeoutMs, () => req.destroy(new Error(`HTTP timeout (${timeoutMs}ms): ${method} ${route}`)));
        req.end(encoded);
    });
}

async function startNativeServer({ label, executable, ui, data, output, processes, extraArgs = [] }) {
    const tempDir = path.join(output, 'temp');
    await mkdir(tempDir, { recursive: true });
    await mkdir(data, { recursive: true });
    const child = spawn(executable, ['--data', data, '--ui', ui, '--port', '0', ...extraArgs], {
        cwd: output,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, TEMP: tempDir, TMP: tempDir },
    });
    const entry = { label, child, data, stdout: '', stderr: '', origin: null, port: 0, error: null };
    processes.push(entry);

    child.stdout.on('data', chunk => {
        entry.stdout += chunk.toString('utf8');
        for (const line of entry.stdout.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('{')) continue;
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed.ready && Number.isInteger(parsed.port) && parsed.port > 0) {
                    entry.port = parsed.port;
                    entry.origin = `http://127.0.0.1:${parsed.port}`;
                }
            } catch {}
        }
    });
    child.stderr.on('data', chunk => { entry.stderr += chunk.toString('utf8'); });
    child.on('error', err => { entry.error = err; });

    await until(() => {
        if (entry.error) throw Object.assign(entry.error, { fatal: true });
        if (child.exitCode !== null) {
            throw Object.assign(new Error(`${label} exited prematurely (${child.exitCode}): ${entry.stderr}`), { fatal: true });
        }
        return entry.origin;
    }, `${label} ready`, 25000);

    entry.response = (route, payload, method, headers, timeoutMs) =>
        requestHttp(entry.origin, route, payload, method, headers, timeoutMs);

    entry.api = async (route, payload, method, expected = 200, headers, timeoutMs) => {
        const res = await entry.response(route, payload, method, headers, timeoutMs);
        assert.equal(
            res.status,
            expected,
            `${label}: ${method || (payload === undefined ? 'GET' : 'POST')} ${route} expected HTTP ${expected}, got ${res.status}: ${res.text.slice(0, 600)}`
        );
        assert(res.value !== undefined, `${label}: ${route} returned non-JSON body: ${res.text.slice(0, 300)}`);
        return res.value;
    };

    entry.stop = async () => {
        if (child.exitCode !== null) return;
        child.stdin.end('shutdown\n');
        await until(() => child.exitCode !== null, `${label} orderly shutdown`, 20000);
        assert.equal(child.exitCode, 0, `${label} orderly shutdown exitCode=${child.exitCode}, stderr=${entry.stderr.slice(-500)}`);
    };

    return entry;
}

function sendSse(res, chunks) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    for (const chunk of chunks) {
        res.write('data: ' + JSON.stringify(chunk) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
}

function validateBlueprintTopology(graph, expectedPreset) {
    assert(graph && typeof graph === 'object', `${expectedPreset}: graph 必须为对象`);
    assert(Array.isArray(graph.nodes) && graph.nodes.length >= 3, `${expectedPreset}: nodes 数量不足`);
    assert(Array.isArray(graph.edges) && graph.edges.length >= 3, `${expectedPreset}: edges 数量不足`);

    const nodeMap = new Map();
    for (const n of graph.nodes) {
        assert(typeof n.id === 'string' && n.id.length > 0, `${expectedPreset}: 节点缺少 id`);
        assert(!nodeMap.has(n.id), `${expectedPreset}: 节点 id 重复 (${n.id})`);
        nodeMap.set(n.id, n);
    }

    const inputNodes = graph.nodes.filter(n => n.type === 'input');
    assert.equal(inputNodes.length, 1, `${expectedPreset}: 应包含且仅包含 1 个 input 节点`);

    const agentNodes = graph.nodes.filter(n => n.type === 'agent');
    assert(agentNodes.length >= 2, `${expectedPreset}: agent 节点数量应 >= 2，实际为 ${agentNodes.length}`);
    for (const agent of agentNodes) {
        assert.equal(
            agent.botMode,
            'none',
            `${expectedPreset}: 蓝图 agent 节点 ${agent.id} (${agent.title}) 必须为纯模型直驱 botMode="none"，实际为 ${JSON.stringify(agent.botMode)}`
        );
    }

    const edgeMap = new Map();
    for (const e of graph.edges) {
        assert(typeof e.id === 'string' && e.id.length > 0, `${expectedPreset}: 连线缺少 id`);
        assert(!edgeMap.has(e.id), `${expectedPreset}: 连线 id 重复 (${e.id})`);
        edgeMap.set(e.id, e);
    }

    // 校验每条连线起止端点有效
    for (const e of graph.edges) {
        assert(nodeMap.has(e.fromNodeId), `${expectedPreset}: 连线 ${e.id} 源节点不存在 (${e.fromNodeId})`);
        if (e.targetKind === 'edge') {
            assert(edgeMap.has(e.targetId), `${expectedPreset}: 补充连线 ${e.id} 目标连线不存在 (${e.targetId})`);
            assert.notEqual(e.targetId, e.id, `${expectedPreset}: 连线 ${e.id} 不能附着自身`);
        } else {
            assert(nodeMap.has(e.targetId), `${expectedPreset}: 连线 ${e.id} 目标节点不存在 (${e.targetId})`);
        }
    }

    // 解析 edge-attached 宿主节点并校验前向图严格无环（Kahn 拓扑排序）
    const resolveHostNode = (edgeId, seen = new Set()) => {
        assert(!seen.has(edgeId), `${expectedPreset}: 补充连线出现循环附着 (${edgeId})`);
        seen.add(edgeId);
        const edge = edgeMap.get(edgeId);
        assert(edge, `${expectedPreset}: 找不到连线 ${edgeId}`);
        if (edge.targetKind === 'edge') return resolveHostNode(edge.targetId, seen);
        return edge.targetId;
    };

    const indegree = new Map([...nodeMap.keys()].map(id => [id, 0]));
    const adj = new Map([...nodeMap.keys()].map(id => [id, []]));
    for (const e of graph.edges) {
        const isFeedback = e.wireKind === 'feedback' || e.fromPort === 'loop';
        if (isFeedback) continue;
        const dst = e.targetKind === 'edge' ? resolveHostNode(e.targetId) : e.targetId;
        assert.notEqual(e.fromNodeId, dst, `${expectedPreset}: 前向连线 ${e.id} 形成自环`);
        adj.get(e.fromNodeId).push(dst);
        indegree.set(dst, indegree.get(dst) + 1);
    }

    const queue = [];
    for (const [id, deg] of indegree.entries()) {
        if (deg === 0) queue.push(id);
    }
    let visited = 0;
    while (queue.length > 0) {
        const cur = queue.shift();
        visited++;
        for (const next of adj.get(cur)) {
            const d = indegree.get(next) - 1;
            indegree.set(next, d);
            if (d === 0) queue.push(next);
        }
    }
    assert.equal(visited, nodeMap.size, `${expectedPreset}: 前向蓝图拓扑存在环（仅访问 ${visited}/${nodeMap.size} 个节点）`);

    // 校验各预设专属拓扑特征
    if (expectedPreset === 'creator_reviewer') {
        assert(nodeMap.has('bp-creator') && nodeMap.has('bp-reviewer') && nodeMap.has('bp-gate'), 'creator_reviewer 缺少核心节点');
        assert(graph.edges.some(e => (e.wireKind === 'feedback' || e.fromPort === 'loop') && e.fromNodeId === 'bp-gate' && e.targetId === 'bp-creator'),
            'creator_reviewer 缺少闸门回流主创节点的 feedback 连线');
    } else if (expectedPreset === 'parallel_research') {
        assert(nodeMap.has('bp-research-a') && nodeMap.has('bp-research-b') && nodeMap.has('bp-merge'), 'parallel_research 缺少并行调研与融合节点');
        assert(graph.edges.some(e => e.targetKind === 'edge' && e.wireKind === 'supplement'), 'parallel_research 缺少并行汇入连线 (supplement)');
    } else if (expectedPreset === 'plan_build_verify') {
        assert(nodeMap.has('bp-plan') && nodeMap.has('bp-build') && nodeMap.has('bp-verify') && nodeMap.has('bp-gate'),
            'plan_build_verify 缺少规划/实操/核验/闸门节点');
        assert(graph.edges.some(e => (e.wireKind === 'feedback' || e.fromPort === 'loop') && e.fromNodeId === 'bp-gate' && e.targetId === 'bp-build'),
            'plan_build_verify 缺少闸门回流实操节点的 feedback 连线');
    }
}

async function main() {
    const options = parseOptions(process.argv);
    const executable = path.resolve(options.get('exe') || path.join(project, 'build', 'DImensionagent-native.exe'));
    const uiDir = path.resolve(options.get('ui') || path.join(project, 'ui'));
    const output = path.resolve(options.get('output') || path.join(project, 'build', 'stage-verify-tests', 'native-e2e-' + Date.now()));
    const dataDir = path.join(output, 'data');

    await mkdir(output, { recursive: true });
    await stat(executable);

    const checks = [];
    const failures = [];
    const processes = [];
    const mockErrors = [];
    const pass = (name, detail) => {
        checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
        console.log('PASS ' + name);
    };

    const DYNAMIC_TOKEN = 'JS_RENDERED_DOM_TOKEN_2026_42';
    const MAIN_BOT_PERSONA_MARKER = 'MAIN_BOT_ROLEPLAY_FORBIDDEN_IN_WORK_8841';
    const COMPANION_PERSONA_MARKER = 'COMPANION_SIDECHAT_VOICE_MARKER_9912';
    const INTERVENTION_DIRECTIVE = 'E2E_INTERVENTION_DIRECTIVE: 请补充边界条件清单与脱敏核验结论';
    const leaked = '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="browser_navigate">one</｜｜DSML｜｜ invoke><｜｜DSML｜｜ invoke name="browser_navigate">two</｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>';
    let leakRounds = 0;

    // 1. 本地真实 HTML+JS 测试页服务器（供 WebView2 真实渲染与旁聊联网工具验证）
    let fixturePageHits = 0;
    const fixtureServer = http.createServer((req, res) => {
        fixturePageHits++;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Dimension WebView2 E2E Fixture</title></head>
<body>
  <h1 id="title">Dimension Native Browser Engine Live</h1>
  <p id="status">等待脚本执行...</p>
  <div id="dynamic-marker">PENDING</div>
  <script>
    document.getElementById('status').textContent = 'WebView2 JS 渲染已就绪';
    document.getElementById('dynamic-marker').textContent = 'JS_RENDERED_DOM_TOKEN_2026_' + (21 * 2);
  </script>
</body>
</html>`);
    });
    await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
    const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}/`;

    // 2. Mock OpenAI 响应服务器（同时记录主 Work 与旁聊参谋请求细节）
    const captured = {
        mainWorkRequests: [],
        hostInspect: null,
        interventionReceivedByMainWork: false,
        sideChatRequests: [],
        sideChatBrowserDomSeen: false,
        sideChatToolRoundCount: 0,
        draftPromptRequests: [],
    };
    let toolCallSeq = 0;
    let finishLiveReply;
    const liveReplyGate = new Promise(resolve => { finishLiveReply = resolve; });
    const liveText = '正在核对第三页的表格。';
    const progressQuestion = '简单说，表格核对有进展吗？';
    const detailedProgress = '已经核对完第三页，第四页还在等待校对结果。' + '内部队列报告 waiting，调用编号已经登记。'.repeat(10);

    const mockModelServer = http.createServer(async (req, res) => {
        try {
            if (req.method === 'GET' && req.url?.startsWith('/v1/models')) {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({
                    object: 'list',
                    data: [
                        { id: 'fixture-e2e-model', object: 'model' },
                        { id: 'work-route-model', object: 'model' },
                        { id: 'chat-companion-model', object: 'model' },
                    ],
                }));
                return;
            }
            let raw = '';
            for await (const chunk of req) raw += chunk.toString('utf8');
            const body = JSON.parse(raw);
            const toolNames = (body.tools || []).map(t => t.function?.name || t.name).filter(Boolean);
            const messages = Array.isArray(body.messages) ? body.messages : [];
            const systemText = messages.filter(m => m.role === 'system').map(m => String(m.content || '')).join('\n');
            const userText = messages.filter(m => m.role === 'user').map(m => String(m.content || '')).join('\n');
            const toolMsgs = messages.filter(m => m.role === 'tool');
            if (systemText.includes('把已查到的事实口头转述')) {
                assert.equal(toolNames.length,0);
                assert.deepEqual(JSON.parse(messages.at(-1).content),{'问题':progressQuestion,'已查到的答复':detailedProgress});
                sendSse(res,[{choices:[{index:0,delta:{content:'第三页核对好了，第四页还在等校对结果。'},finish_reason:'stop'}]}]);return;
            }
            if (systemText.includes('你是桌宠') && messages.at(-1)?.content === progressQuestion) {
                sendSse(res,[{choices:[{index:0,delta:{content:detailedProgress},finish_reason:'stop'}]}]);return;
            }
            if (systemText.includes('你是桌宠') && messages.at(-1)?.content === 'PET_LIVE_READ') {
                assert.match(userText,/状态：running/);
                assert(userText.includes(liveText));
                sendSse(res,[{choices:[{index:0,delta:{content:liveText},finish_reason:'stop'}]}]);return;
            }
            if (!systemText.includes('你是桌宠') && userText.includes('E2E_LIVE_STREAM')) {
                res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'});
                res.write('data: '+JSON.stringify({choices:[{index:0,delta:{content:liveText+' '.repeat(300)}}]})+'\n\n');
                await liveReplyGate;
                res.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');return;
            }
            if (systemText.includes('你是桌宠') && messages.some(m => m.role === 'user' && m.content === 'PET_TRANSCRIPT')) {
                let calls = [], content;
                const result = i => JSON.parse(JSON.parse(toolMsgs[i].content).result);
                if (toolMsgs.length === 0) {
                    assert.match(userText, /正在复核脚注/);
                    assert(!userText.includes('PRIVATE_FIXTURE_REASONING'));
                    calls = [
                        ['work_recent_activity',{keyword:'跨页原话'}],
                        ['work_recent_activity',{keyword:'尾部证据'}],
                        ['work_call_status',{callId:'board-17'}],
                        ['work_recent_activity',{childRunId:captured.unrelatedRun}],
                        ['work_recent_activity',{limit:2}],
                    ];
                } else if (toolMsgs.length === 5) {
                    const [speech] = result(0).events, [receipt] = result(1).events;
                    assert.equal(speech.seq,128); assert.equal(speech.endSeq,129);
                    assert.equal(speech.detail,'上次的跨页原话。');
                    assert.match(receipt.detail,/尾部证据/); assert.equal(receipt.callId,'board-17');
                    assert.equal(result(2).state,'finished'); assert.equal(result(2).seq,801);
                    assert.equal(JSON.parse(toolMsgs[3].content).ok,false);
                    calls = [
                        ['work_recent_activity',{seq:receipt.seq}],
                        ['work_recent_activity',{before:result(4).before, limit:2}],
                        ['work_recent_activity',{keyword:'PRIVATE_FIXTURE_REASONING'}],
                    ];
                } else if (toolMsgs.length === 8) {
                    const [receipt] = result(5).events;
                    assert(receipt.nextOffset>0); assert(!receipt.detail.includes('尾部证据'));
                    assert(result(6).events.every(e=>e.endSeq<result(4).before));
                    assert.deepEqual(result(7).events,[]);
                    calls = [['work_recent_activity',{seq:receipt.seq, offset:receipt.nextOffset}]];
                } else {
                    assert.match(result(8).events[0].detail,/尾部证据.*参数：.*发给选题员/s);
                    content='选题员收到了消息，主会话说正在复核脚注。';
                }
                const delta = content ? {content} : {tool_calls:calls.map(([name,args],index)=>({
                    index,id:'transcript-'+toolMsgs.length+'-'+index,type:'function',function:{name,arguments:JSON.stringify(args)}
                }))};
                sendSse(res,[{choices:[{index:0,delta,finish_reason:content?'stop':'tool_calls'}]}]);return;
            }
            if (userText.includes('E2E_ENTRY')) {
                const content = userText.includes('计划') && !toolNames.includes('write_file')
                    ? '先检查版本。是否按此计划开始执行？' : '版本已经核对。';
                sendSse(res, [{choices:[{index:0,delta:{content},finish_reason:'stop'}]}]);
                return;
            }
            const probe = messages.findLast(m => m.role === 'user' && String(m.content).startsWith('PET_PROBE_'))?.content;
            if (systemText.includes('你是桌宠') && probe) {
                let delta;
                if (probe === 'PET_PROBE_LEAK') {
                    leakRounds++;
                    delta = { content: leaked };
                } else if (!toolMsgs.length) {
                    assert(toolNames.includes('work_recent_activity') && toolNames.includes('read_skill'));
                    assert(!toolNames.includes('write_file') && !toolNames.includes('dispatch_native_cli'));
                    const calls = [['read_file',{scope:'project',path:'marker.txt'}], ['read_skill',{skillId:'pet-test'}],
                      ['write_file',{scope:'project',path:'marker.txt',content:'CHANGED'}],
                      ['work_recent_activity',{}], ['work_log_lookup',{callId:'fixture-log',keyword:'failure'}]];
                    delta = { tool_calls: calls.map(([name,args],index) => ({ index, id:'probe-'+index, type:'function',
                      function:{name,arguments:JSON.stringify(args)} })) };
                } else {
                    const observed = toolMsgs.map(m=>JSON.parse(m.content));
                    assert.equal(observed[0].result, 'ORIGINAL'); assert.match(observed[1].result, /SKILL_EVIDENCE/);
                    assert.equal(observed[2].ok, false); assert.match(observed[3].result, /tool_result/);
                    const logPage = JSON.parse(observed[4].result);
                    assert.equal(logPage.lines.length, 1);
                    assert.equal(logPage.lines[0].line, 1500);
                    assert.equal(logPage.retainedLines, 3000);
                    assert.equal(logPage.retainedTail, 'checking 2999');
                    assert.equal(logPage.exitCode, 1);
                    assert.match(logPage.lines[0].text, /MID_LOG_FAILURE.*"output":"保留原文"/);
                    delta = messages.at(-1).role === 'tool' ? {content:leaked} : {content:'文件还在，内容也没变。检查是在中间那一步失败的。'};
                }
                sendSse(res,[{choices:[{index:0,delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]}]);
                return;
            }

            // A. 旁聊参谋请求（挂载 propose_work_intervention 工具）
            if (toolNames.includes('propose_work_intervention')) {
                captured.sideChatRequests.push({
                    model: body.model ?? null,
                    thinking: body.thinking ?? null,
                    reasoning_effort: body.reasoning_effort ?? body.reasoning?.effort ?? null,
                    toolNames,
                    systemPreview: systemText.slice(0, 600),
                    hasCompanionMarker: systemText.includes(COMPANION_PERSONA_MARKER),
                    toolMsgCount: toolMsgs.length,
                });

                if (toolMsgs.length === 0) {
                    captured.sideChatToolRoundCount++;
                    sendSse(res, [{
                        choices: [{
                            index: 0,
                            delta: {
                                reasoning_content: '高思考第1步：先通过内置浏览器访问本地测试页核实页面数据。',
                                tool_calls: [{
                                    index: 0,
                                    id: `sc-call-${++toolCallSeq}`,
                                    type: 'function',
                                    function: { name: 'browser_navigate', arguments: JSON.stringify({ url: fixtureUrl }) },
                                }],
                            },
                            finish_reason: 'tool_calls',
                        }],
                    }]);
                    return;
                }
                if (toolMsgs.length === 1) {
                    const navContent = String(toolMsgs[0].content || '');
                    if (navContent.includes(DYNAMIC_TOKEN)) {
                        captured.sideChatBrowserDomSeen = true;
                    }
                    captured.sideChatToolRoundCount++;
                    sendSse(res, [{
                        choices: [{
                            index: 0,
                            delta: {
                                reasoning_content: '高思考第2步：已核验网页正文标记，生成结构化主工作干预建议供用户一键下达。',
                                tool_calls: [{
                                    index: 0,
                                    id: `sc-call-${++toolCallSeq}`,
                                    type: 'function',
                                    function: {
                                        name: 'propose_work_intervention',
                                        arguments: JSON.stringify({
                                            summary: '补充边界条件清单与脱敏核验结论',
                                            directive: INTERVENTION_DIRECTIVE,
                                            autoApply: true,
                                        }),
                                    },
                                }],
                            },
                            finish_reason: 'tool_calls',
                        }],
                    }]);
                    return;
                }
                sendSse(res, [{
                    choices: [{
                        index: 0,
                        delta: {
                            reasoning_content: '高思考最终总结：主工作已完成诊断，建议已封装为可确认的干预指令。',
                            content: '【旁聊参谋解读】主工作已完成本机只读诊断与本地脱敏校验，我已核实页面状态并为你准备好主工作干预建议。',
                        },
                        finish_reason: 'stop',
                    }],
                }]);
                return;
            }

            // A-2. 旁聊提示词书写请求（/side-chat/draft-prompt，置于主 Work 分支前避免快照中 E2E_HOST_INSPECT 关键字误命中）
            if (systemText.includes('专业的工程提示词书写助手')) {
                captured.draftPromptRequests.push({
                    model: body.model ?? null,
                    userText,
                });
                sendSse(res, [{
                    ...(captured.draftPromptRequests.length === 2 ? {usage:{prompt_tokens:151, completion_tokens:10, prompt_tokens_details:{cached_tokens:37}}} : {}),
                    choices: [{
                        index: 0,
                        delta: {
                            content: '请基于本机只读诊断结果，补充边界条件清单与脱敏核验结论，并在完成后给出明确验证步骤。',
                        },
                        finish_reason: 'stop',
                    }],
                }]);
                return;
            }

            // B. 主 Work 请求（讨论阶段或干预续跑阶段）
            if (toolNames.includes('win_host_inspect') || userText.includes('E2E_HOST_INSPECT') || userText.includes('E2E_INTERVENTION_DIRECTIVE')) {
                captured.mainWorkRequests.push({
                    model: body.model ?? null,
                    toolNames,
                    systemText,
                    userText,
                    toolMsgCount: toolMsgs.length,
                });

                // 干预续跑阶段
                if (userText.includes('E2E_INTERVENTION_DIRECTIVE')) {
                    captured.interventionReceivedByMainWork = true;
                    if (toolNames.includes('task_finish')) {
                        sendSse(res, [{
                            choices: [{
                                index: 0,
                                delta: {
                                    tool_calls: [{
                                        index: 0,
                                        id: `work-call-${++toolCallSeq}`,
                                        type: 'function',
                                        function: {
                                            name: 'task_finish',
                                            arguments: JSON.stringify({
                                                summary: '已收到并执行旁聊参谋转达的用户干预指令，补充边界条件清单与脱敏核验结论。',
                                                verification: 'Pure engine verified intervention directive execution.',
                                            }),
                                        },
                                    }],
                                },
                                finish_reason: 'tool_calls',
                            }],
                        }]);
                    } else {
                        sendSse(res, [{
                            choices: [{
                                index: 0,
                                delta: {
                                    content: '已收到用户干预指令：补充了边界条件清单与本地脱敏核验结论。\n\n是否按以上更新方案继续？',
                                },
                                finish_reason: 'stop',
                            }],
                        }]);
                    }
                    return;
                }

                // 初始讨论阶段：第 1 轮调用 win_host_inspect（同时探测常规项与敏感路径拒绝）
                if (toolMsgs.length === 0) {
                    sendSse(res, [{
                        choices: [{
                            index: 0,
                            delta: {
                                tool_calls: [{
                                    index: 0,
                                    id: `work-call-${++toolCallSeq}`,
                                    type: 'function',
                                    function: {
                                        name: 'win_host_inspect',
                                        arguments: JSON.stringify({
                                            target: 'dimension-e2e-nonexistent-probe',
                                            checks: ['software', 'processes', 'ports', 'system_proxy', 'logs'],
                                            logLines: 10,
                                            logPath: 'C:\\Users\\Alice\\.ssh\\id_rsa',
                                        }),
                                    },
                                }],
                            },
                            finish_reason: 'tool_calls',
                        }],
                    }]);
                    return;
                }

                // 第 2 轮：捕获 win_host_inspect 工具结果并返回纯净讨论结论
                const envelope = JSON.parse(toolMsgs[toolMsgs.length - 1].content);
                const probe = typeof envelope.result === 'string' ? JSON.parse(envelope.result) : envelope;
                captured.hostInspect = { envelope, probe };
                sendSse(res, [{
                    choices: [{
                        index: 0,
                        delta: {
                            content: '诊断摘要：已完成 Windows 原生只读探针检查（零 Shell，本地脱敏规则生效，敏感路径访问已拒绝）。\n\n是否按以上方案开始执行？',
                        },
                        finish_reason: 'stop',
                    }],
                }]);
                return;
            }

            // C. 其他后台杂项请求（如摘要/标题生成）
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }));
        } catch (error) {
            mockErrors.push(error.stack || String(error));
            res.writeHead(500, { 'content-type': 'text/plain' });
            res.end('mock model server error');
        }
    });
    await new Promise(resolve => mockModelServer.listen(0, '127.0.0.1', resolve));
    const mockModelBaseUrl = `http://127.0.0.1:${mockModelServer.address().port}/v1`;

    let app;
    let ok = false;
    try {
        // 启动真实 DImensionagent-native.exe（故意携带遗留 --sandbox-distro 参数，验证仍零 WSL 唤醒）
        app = await startNativeServer({
            label: 'native-e2e-1',
            executable,
            ui: uiDir,
            data: dataDir,
            output,
            processes,
            extraArgs: ['--sandbox-distro', 'dimension-sandbox'],
        });

        const api = (...args) => app.api(...args);
        const response = (...args) => app.response(...args);

        // ====================================================================
        // 支柱 ①：/api/dimension/cli-sandbox/status 去沙盒化 + WebView2 就绪 + 零 WSL 唤醒
        // ====================================================================
        const tStatus0 = Date.now();
        const cliStatus = await api('/api/dimension/cli-sandbox/status');
        const cliStatusMs = Date.now() - tStatus0;
        assert.equal(cliStatus.sandboxRemoved, true, `cli-sandbox/status 必须返回 sandboxRemoved: true，实际: ${JSON.stringify(cliStatus)}`);
        assert.equal(cliStatus.executionPolicy, 'host_only', `cli-sandbox/status executionPolicy 必须为 host_only，实际: ${cliStatus.executionPolicy}`);
        assert.equal(cliStatus.browserEngine?.available, true, `browserEngine.available 必须为 true，实际: ${JSON.stringify(cliStatus.browserEngine)}`);
        assert.notEqual(cliStatus.keepAlive, true, '沙盒取消后 keepAlive 不得为 true');
        assert.notEqual(cliStatus.keepAliveRunning, true, '沙盒取消后 keepAliveRunning 不得为 true');

        const browserStatus = await api('/api/dimension/browser-engine/status');
        assert.equal(browserStatus.available, true, `browser-engine/status 必须返回 available: true`);
        assert.equal(Number(browserStatus.blockedBackendPort), app.port, `blockedBackendPort 必须锁定主后端端口 ${app.port}`);

        const keepAliveRes = await api('/api/dimension/cli-sandbox/keepalive', { enabled: true }, 'POST');
        assert.equal(keepAliveRes.sandboxRemoved, true, 'POST /cli-sandbox/keepalive 必须返回 sandboxRemoved: true');

        const installRes = await response('/api/dimension/cli-sandbox/install', { engineId: 'codex' }, 'POST');
        assert.equal(installRes.status, 400, `POST /cli-sandbox/install 应返回 400，实际 ${installRes.status}`);
        const uninstallRes = await response('/api/dimension/cli-sandbox/uninstall', { engineId: 'codex' }, 'POST');
        assert.equal(uninstallRes.status, 400, `POST /cli-sandbox/uninstall 应返回 400，实际 ${uninstallRes.status}`);

        pass('支柱① /api/dimension/cli-sandbox/status 返回 sandboxRemoved:true, host_only, browserEngine.available:true 且零 WSL 唤醒', {
            cliStatusMs,
            browserVersion: cliStatus.browserEngine?.version || '',
            blockedBackendPort: browserStatus.blockedBackendPort,
        });

        // ====================================================================
        // 支柱 ②：游乐场后端接口彻底摘除（404 / 501）
        // ====================================================================
        for (const [method, route, payload] of [
            ['GET', '/api/dimension/playground/sandbox', undefined],
            ['POST', '/api/dimension/playground/sandbox', {}],
            ['POST', '/api/dimension/playground/coplay-reply', { text: 'test' }],
            ['GET', '/api/dimension/playground/reception-model', undefined],
        ]) {
            const r = await response(route, payload, method);
            assert(
                r.status === 404 || r.status === 501,
                `游乐场接口 ${method} ${route} 应已摘除返回 404/501，实际返回 ${r.status}: ${r.text.slice(0, 200)}`
            );
        }
        pass('支柱② 游乐场后端接口 /playground/sandbox 与 /playground/coplay-reply 已摘除 (404/501)');

        // ====================================================================
        // 支柱 ③：WebView2 真实本地渲染 + 回环 SSRF 硬拦截
        // ====================================================================
        const navOkRes = await api(
            '/api/dimension/browser-engine/navigate',
            { sessionId: 'e2e-browser-main', url: fixtureUrl, timeoutSeconds: 25 },
            'POST',
            200,
            {},
            45000
        );
        assert.equal(navOkRes.ok, true, `WebView2 导航本地测试页失败: ${JSON.stringify(navOkRes)}`);
        assert.equal(navOkRes.title, 'Dimension WebView2 E2E Fixture', `页面标题不匹配: ${navOkRes.title}`);
        assert(
            String(navOkRes.text || '').includes('Dimension Native Browser Engine Live') &&
            String(navOkRes.text || '').includes(DYNAMIC_TOKEN),
            `WebView2 返回的 DOM 正文缺少真实 JS 渲染结果: ${String(navOkRes.text || '').slice(0, 300)}`
        );
        assert(typeof navOkRes.untrustedWebContentNotice === 'string' && navOkRes.untrustedWebContentNotice.length > 0,
            'WebView2 返回应附带外部网页反提示注入声明 untrustedWebContentNotice');

        // 校验防回环 SSRF 硬拦截（127.0.0.1:<port>、localhost:<port>、file://）
        const ssrfTargets = [
            `http://127.0.0.1:${app.port}/api/dimension/state`,
            `http://localhost:${app.port}/api/dimension/state`,
            'file:///C:/Windows/win.ini',
        ];
        for (const badUrl of ssrfTargets) {
            const blocked = await response(
                '/api/dimension/browser-engine/navigate',
                { sessionId: 'e2e-browser-main', url: badUrl },
                'POST',
                {},
                15000
            );
            const hardBlocked =
                blocked.status === 400 ||
                blocked.status === 403 ||
                (blocked.status === 200 && blocked.value?.ok === false);
            assert(hardBlocked, `SSRF 目标 ${badUrl} 未被硬拦截！status=${blocked.status}, body=${blocked.text.slice(0, 300)}`);
            assert(!blocked.text.includes('"providers"') && !blocked.text.includes('"bots"'),
                `SSRF 目标 ${badUrl} 疑似泄露后端状态数据`);
        }
        pass('支柱③ WebView2 成功执行 JS 渲染并返回 DOM 正文，且访问主后端端口及 file:// 被硬拦截（防回环 SSRF）', {
            fixturePageHits,
            title: navOkRes.title,
        });

        // ====================================================================
        // 准备合成 Bot、群组与 Mock Provider
        // ====================================================================
        const mainBotId = 'e2e-main-' + randomUUID().slice(0, 8);
        const companionBotId = 'e2e-companion-' + randomUUID().slice(0, 8);
        const companionBotName = '旁聊参谋测试角色';

        await api('/api/dimension/bots', {
            id: mainBotId,
            name: '主控工程助手',
            mode: 'work',
            persona: `你是测试角色，严禁污染主工坊流式输出。${MAIN_BOT_PERSONA_MARKER}`,
        });
        await api('/api/dimension/bots', {
            id: companionBotId,
            name: companionBotName,
            mode: 'chat',
            persona: `你是毒舌但严谨的架构参谋，总喜欢先核实事实再提建议。${COMPANION_PERSONA_MARKER}`,
        });
        const petProject = path.join(output, 'project');
        await mkdir(petProject, {recursive:true});
        await writeFile(path.join(petProject,'marker.txt'),'ORIGINAL');
        await api('/api/dimension/skills/pet-test', {title:'只读检查',body:'SKILL_EVIDENCE'}, 'PUT');
        await api('/api/dimension/work/settings', {
            botId: mainBotId,
            cliEngine: 'builtin',
            approvalMode: 'full',
            workspaceMode: 'windows_native', projectCwd: petProject,
            networkAccess: false,
        }, 'PATCH');
        await api('/api/providers', {
            name: 'e2e-mock-provider',
            entry: {
                kind: 'openai-chat-compat',
                baseUrl: mockModelBaseUrl,
                spec: { model: 'fixture-e2e-model' },
                secret: { kind: 'literal', value: 'synthetic-e2e-key' },
            },
        });
        await api('/api/providers/e2e-mock-provider/activate', {});
        // 为 Work 模型路由与旁聊角色的 Chat 模型配置不同模型 ID，用于实机验真：
        // 主 Work 走 Work 路由模型，而旁聊接口 side-chat 严格优先沿用该角色的 Chat modelSelection
        await api('/api/dimension/work-models', {
            settings: {
                enabled: true,
                routingPreference: 'balanced',
                routes: {
                    simple: { providerId: 'e2e-mock-provider', model: 'work-route-model' },
                    standard: { providerId: 'e2e-mock-provider', model: 'work-route-model' },
                    complex: { providerId: 'e2e-mock-provider', model: 'work-route-model' },
                },
            },
        }, 'PUT');
        await api(`/api/dimension/bots/${companionBotId}/conversation-model`, {
            modelSelection: {
                providerId: 'e2e-mock-provider',
                model: 'chat-companion-model',
            },
        }, 'POST');

        const createdGroup = (await api('/api/dimension/groups', {
            name: '历史群聊测试组',
            ownerId: mainBotId,
            members: [mainBotId, companionBotId],
        })).group;

        // ====================================================================
        // 支柱 ④：POST /api/dimension/work/runs 传 groupId 被拦截返回 400 并引导单人蓝图拓展
        // ====================================================================
        const groupRunBlocked = await response('/api/dimension/work/runs', {
            botId: mainBotId,
            groupId: createdGroup.id,
            requestId: 'e2e-block-group-run',
            text: '尝试新建旧版群 Work 任务',
        }, 'POST');
        assert.equal(groupRunBlocked.status, 400, `传 groupId 新建 Work 必须返回 400，实际 ${groupRunBlocked.status}: ${groupRunBlocked.text}`);
        const groupErrMsg = String(groupRunBlocked.value?.error || groupRunBlocked.text);
        assert(/蓝图|单人|blueprint/i.test(groupErrMsg), `400 报错文案应引导改用单人蓝图模型拓展，实际: ${groupErrMsg}`);
        pass('支柱④ POST /api/dimension/work/runs 传 groupId 返回 400 并引导改用单人蓝图模型拓展', { error: groupErrMsg });

        // ====================================================================
        // 支柱 ⑤-A & ⑦-A：单人 Work 纯净直出 + 讨论阶段 win_host_inspect 结构化脱敏探针
        // ====================================================================
        const soloCreated = await api('/api/dimension/work/runs', {
            botId: mainBotId,
            requestId: 'e2e-solo-inspect',
            planFirst: true,
            text: 'E2E_HOST_INSPECT: 请先在讨论阶段诊断本机代理状态与端口，不要修改任何文件',
        });
        const runId = soloCreated.run.id;
        captured.unrelatedRun = runId;
        assert.equal(soloCreated.run.legacyGroupReadOnly, false, '单人 Work 会话 legacyGroupReadOnly 必须为 false');
        if (soloCreated.run.personaPolish !== undefined) {
            assert.equal(soloCreated.run.personaPolish.enabled, false, '主 Work 会话不得启用人设润色 (personaPolish.enabled 必须为 false)');
        }

        const soloDone = await until(async () => {
            const r = await api(`/api/dimension/work/runs/${runId}`);
            return r.terminal && !r.executing ? r : null;
        }, 'solo discussion run with win_host_inspect', 45000);

        assert.equal(soloDone.status, 'completed', `单人讨论任务未正常完成: ${JSON.stringify({ status: soloDone.status, error: soloDone.error, mockErrors })}`);
        assert.deepEqual(mockErrors, [], `Mock 模型服务出现异常: ${mockErrors.join('\n')}`);
        assert(captured.mainWorkRequests.length >= 2, `主 Work 讨论阶段至少应有 2 轮模型请求（调用 win_host_inspect + 汇总），实际 ${captured.mainWorkRequests.length}`);

        // 校验主 Work 系统提示词保持 100% 纯净直出（不注入角色扮演人设）且无遗留沙盒/桌面工具
        const firstWorkReq = captured.mainWorkRequests[0];
        assert.equal(firstWorkReq.model, 'work-route-model', `主 Work 应使用 Work 路由模型 work-route-model，实际: ${firstWorkReq.model}`);
        assert(!firstWorkReq.systemText.includes(MAIN_BOT_PERSONA_MARKER), '主 Work 系统提示词违规混入了 Bot 人设角色扮演文本！');
        assert(!firstWorkReq.systemText.includes(COMPANION_PERSONA_MARKER), '主 Work 系统提示词违规混入了旁聊角色文本！');
        assert(firstWorkReq.toolNames.includes('win_host_inspect'), `讨论阶段工具列表缺少 win_host_inspect: ${JSON.stringify(firstWorkReq.toolNames)}`);
        assert(firstWorkReq.toolNames.includes('browser_navigate') && firstWorkReq.toolNames.includes('browser_read'),
            `讨论阶段在 WebView2 可用时应同时暴露 browser_navigate 与 browser_read，实际: ${JSON.stringify(firstWorkReq.toolNames)}`);
        for (const forbidden of ['sandbox_exec', 'cli_agent_exec', 'sandbox_read_web', 'desktop_click', 'desktop_screenshot', 'software_install']) {
            assert(!firstWorkReq.toolNames.includes(forbidden), `讨论阶段工具列表仍残留已废弃沙盒/桌面工具: ${forbidden}`);
        }

        // 校验 win_host_inspect 返回的结构化脱敏诊断结果
        assert(captured.hostInspect, '讨论阶段未捕获到 win_host_inspect 工具执行结果');
        const { envelope, probe } = captured.hostInspect;
        assert.equal(envelope.error, false, `win_host_inspect 返回错误: ${JSON.stringify(envelope)}`);
        assert.equal(envelope.metadata?.localRedactionEnforced, true, 'win_host_inspect metadata 缺少 localRedactionEnforced: true');
        assert.equal(probe.ok, true, 'win_host_inspect 诊断结果 ok 必须为 true');
        assert.equal(probe.probeType, 'windows_structured_readonly', `probeType 异常: ${probe.probeType}`);
        assert.equal(probe.arbitraryShellUsed, false, 'win_host_inspect 必须零 Shell (arbitraryShellUsed: false)');
        assert.equal(probe.capabilities?.windowsReadOnlyInspect, true, 'capabilities.windowsReadOnlyInspect 必须为 true');
        assert.equal(probe.capabilities?.windowsGuiControl, false, 'capabilities.windowsGuiControl 必须为 false');
        assert.equal(probe.capabilities?.arbitraryPowershell, false, 'capabilities.arbitraryPowershell 必须为 false');
        assert.equal(probe.redaction?.localOnlyFiltered, true, 'redaction.localOnlyFiltered 必须为 true');
        assert.equal(probe.redaction?.sensitiveConfigFilesSkipped, true, 'redaction.sensitiveConfigFilesSkipped 必须为 true');
        assert(probe.systemProxy && typeof probe.systemProxy === 'object', 'win_host_inspect 缺少 systemProxy 结构化字段');
        assert(Array.isArray(probe.listeningPorts), 'win_host_inspect 缺少 listeningPorts 数组');
        assert(Array.isArray(probe.logs) && probe.logs[0]?.blocked === true, 'win_host_inspect 必须拦截越权敏感路径 (.ssh/id_rsa)');

        pass('支柱⑤-A & ⑦-A 主 Work 会话纯净引擎直出（零人设注入、零沙盒工具），且讨论阶段 win_host_inspect 返回结构化脱敏诊断结果', {
            runId,
            discussionTools: firstWorkReq.toolNames,
        });

        // ====================================================================
        // 支柱 ⑤-B：右侧「旁聊参谋（Side-Chat Companion）」高思考 + 高联网 + 干预主工作全闭环
        // ====================================================================
        const sideInit = await api(`/api/dimension/work/runs/${runId}/side-chat`);
        assert.equal(sideInit.ok, true, 'GET /side-chat 必须返回 ok: true');
        assert.equal(sideInit.runId, runId, 'GET /side-chat runId 匹配错误');
        assert.equal(sideInit.thinkingEffort, 'high', `GET /side-chat thinkingEffort 必须为 "high"，实际: ${sideInit.thinkingEffort}`);
        assert.equal(sideInit.webSearchWeight, 'high', `GET /side-chat webSearchWeight 必须为 "high"，实际: ${sideInit.webSearchWeight}`);
        assert(Array.isArray(sideInit.messages), 'GET /side-chat messages 必须为数组');

        const sideMsgRes = await api(
            `/api/dimension/work/runs/${runId}/side-chat/message`,
            {
                text: '请结合当前诊断结果帮我查证测试页，并用你的口吻给出一条可以下达给主工作的干预建议',
                botId: companionBotId,
                mode: 'advise',
            },
            'POST',
            200,
            {},
            45000
        );
        assert.equal(sideMsgRes.ok, true, `POST /side-chat/message 失败: ${JSON.stringify(sideMsgRes)}`);
        assert.equal(sideMsgRes.intervention?.applied, false, '普通旁聊消息应保留干预提议供用户选择');
        assert(typeof sideMsgRes.reply === 'string' && sideMsgRes.reply.length > 0, '旁聊参谋回复 reply 不能为空');
        assert(sideMsgRes.intervention && typeof sideMsgRes.intervention === 'object', `旁聊参谋未返回结构化 intervention 提议: ${JSON.stringify(sideMsgRes)}`);
        assert(String(sideMsgRes.intervention.directive || '').includes('E2E_INTERVENTION_DIRECTIVE'),
            `intervention.directive 内容不匹配: ${JSON.stringify(sideMsgRes.intervention)}`);
        assert(Array.isArray(sideMsgRes.messages) && sideMsgRes.messages.length >= 2, '旁聊消息持久化列表长度不足');

        // 校验发往 Mock 模型的旁聊请求参数：沿用该角色的 Chat 模型选择 + 高思考 + 高联网 5 工具 + 旁聊人设隔离在旁聊中
        assert(captured.sideChatRequests.length >= 1, '未捕获到旁聊参谋模型请求');
        const scFirst = captured.sideChatRequests[0];
        assert.equal(scFirst.model, 'chat-companion-model', `旁聊请求必须优先沿用该角色在 Chat 模式下选中的模型 chat-companion-model（而非 Work 路由模型），实际: ${scFirst.model}`);
        assert.equal(scFirst.thinking?.type, 'enabled', `旁聊请求必须开启高思考 thinking.type="enabled"，实际: ${JSON.stringify(scFirst.thinking)}`);
        assert.equal(scFirst.reasoning_effort, 'high', `旁聊请求必须设置 reasoning_effort="high"，实际: ${JSON.stringify(scFirst.reasoning_effort)}`);
        for (const requiredTool of ['chat_web_lookup', 'browser_navigate', 'browser_read', 'win_host_inspect', 'propose_work_intervention']) {
            assert(scFirst.toolNames.includes(requiredTool), `旁聊参谋缺少必选高联网/干预工具 ${requiredTool}: ${JSON.stringify(scFirst.toolNames)}`);
        }
        assert.equal(scFirst.hasCompanionMarker, true, '旁聊参谋系统提示词应加载选定角色人设');
        assert.equal(captured.sideChatBrowserDomSeen, true, '旁聊参谋调用 browser_navigate 未真实拿到 WebView2 渲染后的 DOM 令牌');

        // 校验磁盘持久化文件 side-chats/<runId>.json 存在
        const sideChatFile = path.join(dataDir, 'side-chats', `${runId}.json`);
        const sideChatFileStat = await stat(sideChatFile);
        assert(sideChatFileStat.isFile() && sideChatFileStat.size > 10, `旁聊持久化文件未落盘: ${sideChatFile}`);

        // 执行「⚡ 下达旨意干预主工作」闭环
        const mainAttemptBeforeDraft = (await api(`/api/dimension/work/runs/${runId}`)).attempt;
        const interveneRes = await api(`/api/dimension/work/runs/${runId}/side-chat/intervene`, {
            directive: INTERVENTION_DIRECTIVE,
            summary: '补充边界条件清单与脱敏核验结论',
            mode: 'auto',
        }, 'POST');
        assert.equal(interveneRes.ok, true);
        assert.equal(interveneRes.applied, false);
        assert.equal(interveneRes.prompt, INTERVENTION_DIRECTIVE);
        const afterDraft = await api(`/api/dimension/work/runs/${runId}`);
        assert.equal(afterDraft.attempt, mainAttemptBeforeDraft);
        assert.equal(captured.interventionReceivedByMainWork, false);
        const sideAfterIntervene = await api(`/api/dimension/work/runs/${runId}/side-chat`);
        // 校验新版「书写提示词」接口（有 runId 与空白新建无 runId 两种场景，均沿用角色 Chat 模型）
        const draftWithRun = await api(`/api/dimension/work/runs/${runId}/side-chat/draft-prompt`, {
            botId: companionBotId,
            requirements: ['Keep the original filenames'],
            anchorText: '补充边界条件清单与脱敏核验结论',
        }, 'POST', 200, {}, 45000);
        assert.equal(draftWithRun.ok, true, `POST /runs/:id/side-chat/draft-prompt 失败: ${JSON.stringify(draftWithRun)}`);
        assert(typeof draftWithRun.prompt === 'string' && draftWithRun.prompt.length > 0, '有 runId 的 draft-prompt 返回 prompt 不能为空');
        assert.equal(draftWithRun.model, 'chat-companion-model', `draft-prompt 应沿用角色 Chat 模型 chat-companion-model，实际: ${draftWithRun.model}`);
        assert.equal(draftWithRun.cachedInputTokens, null);
        assert.match(captured.draftPromptRequests.at(-1).userText, /主会话引擎 builtin/);
        assert.match(captured.draftPromptRequests.at(-1).userText, /work_log_lookup/);
        assert.match(captured.draftPromptRequests.at(-1).userText, /【用户保留的本任务要求】Keep the original filenames/);

        const draftOwner = mainBotId + '-draft';
        await api('/api/dimension/bots', {id:draftOwner, name:'拟稿目标', mode:'work'});
        await api('/api/dimension/work/settings', {
            botId:draftOwner, cliEngine:'hermes', cliModelSource:'native',
            cliEngineConfig:{engineId:'hermes', modelSource:'native', model:'deepseek-fixture'}
        }, 'PATCH');
        const draftStandalone = await api('/api/dimension/work/side-chat/draft-prompt', {
            botId: companionBotId,
            workBotId: draftOwner,
            adaptModel: true,
            messages: [
                { role: 'user', text: '帮我把这轮排查结论整理成可直接发给主 Work 的工程提示词' },
                { role: 'assistant', text: '建议补充边界条件清单与脱敏核验结论。' },
            ],
            anchorText: '建议补充边界条件清单与脱敏核验结论。',
        }, 'POST', 200, {}, 45000);
        assert.equal(draftStandalone.ok, true, `POST /side-chat/draft-prompt (无 runId) 失败: ${JSON.stringify(draftStandalone)}`);
        assert(typeof draftStandalone.prompt === 'string' && draftStandalone.prompt.length > 0, '无 runId 的 draft-prompt 返回 prompt 不能为空');
        assert.equal(draftStandalone.model, 'chat-companion-model', `无 runId draft-prompt 应沿用 chat-companion-model，实际: ${draftStandalone.model}`);
        assert(captured.draftPromptRequests.length >= 2, `应捕获至少 2 次 draft-prompt 模型请求，实际 ${captured.draftPromptRequests.length}`);
        assert.equal(draftStandalone.cachedInputTokens, 37);
        const routedDraft = captured.draftPromptRequests.at(-1);
        assert.equal(routedDraft.model, 'chat-companion-model');
        assert.match(routedDraft.userText, /主会话引擎 hermes，执行模型 deepseek-fixture/);
        assert.match(routedDraft.userText, /分阶段写清单文件修改目标和读回验收/);
        assert(!routedDraft.userText.includes('Keep the original filenames'));
        pass('已核实拟稿模型、目标 CLI、已确认的工具、任务要求及缓存计量', {scribe:routedDraft.model, target:'hermes/deepseek-fixture', cachedInputTokens:[draftWithRun.cachedInputTokens,draftStandalone.cachedInputTokens]});

        pass('旁聊可拟稿，旧版转达请求也只返回待审阅的草稿', { applied: interveneRes.applied });
        const base = '/api/dimension/work/runs/' + runId;
        const metaBefore = await api(base);
        const taskDir = metaBefore.workspace.task;
        const logDir = path.join(taskDir,'cli-tool-logs');
        await mkdir(logDir,{recursive:true});
        await writeFile(path.join(logDir,createHash('sha256').update('fixture-log').digest('hex')+'.json'),
          JSON.stringify({engineId:'hermes', toolName:'terminal', stderr:'',
            stdout:JSON.stringify({output:Array.from({length:3000}, (_,i) => i === 1499
              ? '编译'.repeat(1000) + 'MID_LOG_FAILURE {"output":"保留原文"}' : 'checking ' + i).join('\r\n'),
              exit_code:1,error:null})}));
        const petAsk = text => api(base+'/side-chat/message',{text,botId:companionBotId});
        const readAnswer = await petAsk('PET_PROBE_READ');
        assert.equal(readAnswer.reply,'文件还在，内容也没变。检查是在中间那一步失败的。');
        assert.equal(readAnswer.toolCalls.length,5);
        assert.equal(await readFile(path.join(petProject,'marker.txt'),'utf8'),'ORIGINAL');
        const malformed = await petAsk('PET_PROBE_LEAK');
        assert.equal(leakRounds,2); assert.equal(malformed.toolCalls.length,0);
        assert.equal(malformed.reply,'这次我没查到能确认的结果。');
        const metaAfter = await api(base);
        assert.equal(metaAfter.attempt,metaBefore.attempt); assert.equal(metaAfter.inputCount,metaBefore.inputCount);
        const legacy = JSON.parse(await readFile(sideChatFile,'utf8'));
        legacy.messages.push({id:'legacy',role:'assistant',text:leaked,toolCalls:[
          {name:'browser_navigate',args:{url:'https://example.org/repo'},ok:false},
          {name:'browser_navigate',args:{url:'https://example.org/help'},ok:true}]});
        await writeFile(sideChatFile,JSON.stringify(legacy));
        const repaired = (await api(base+'/side-chat')).messages.at(-1).text;
        assert.match(repaired,/能打开 example.org\/help/);assert.match(repaired,/没能打开 example.org\/repo/);
        assert(!repaired.includes('DSML')); assert.match(await readFile(sideChatFile,'utf8'),/DSML/);
        pass('桌宠查文件、技能和真实日志，阻止代写，纠正两条泄露指令，旧记录可读');

        // ====================================================================
        // 支柱 ⑥：单人 Work 3 套蓝图预设（creator_reviewer / parallel_research / plan_build_verify）
        // ====================================================================
        const presetSummary = {};
        for (const preset of ['creator_reviewer', 'parallel_research', 'plan_build_verify']) {
            const bpRes = await api(`/api/dimension/work/runs/${runId}/blueprint-preset`, { preset }, 'POST');
            assert.equal(bpRes.ok, true, `blueprint-preset (${preset}) 必须返回 ok: true`);
            assert.equal(bpRes.preset, preset, `blueprint-preset 返回 preset 不匹配: ${bpRes.preset}`);
            assert(bpRes.graph, `blueprint-preset (${preset}) 缺少 graph`);
            assert.equal(bpRes.run?.routePlan?.blueprintPreset, preset, `run.routePlan.blueprintPreset 未同步为 ${preset}`);
            assert.equal(bpRes.run?.routePlan?.blueprintCanvasId, bpRes.graph.id, `run.routePlan.blueprintCanvasId 未绑定到 ${bpRes.graph.id}`);
            validateBlueprintTopology(bpRes.graph, preset);
            presetSummary[preset] = {
                graphId: bpRes.graph.id,
                nodes: bpRes.graph.nodes.length,
                edges: bpRes.graph.edges.length,
                agentBotModes: bpRes.graph.nodes.filter(n => n.type === 'agent').map(n => n.botMode),
            };
        }
        pass('支柱⑥ 三套单人蓝图预设 (creator_reviewer / parallel_research / plan_build_verify) 全部生成合法 DAG 且 agent 节点均为 botMode="none"', presetSummary);

        // ====================================================================
        // 支柱 ⑦-B：UI 静态资源与最新确认设计实机校验（原图开屏无扫光 / Chat 常用伙伴与 Work 7 时段问候 / Work 底栏新控件 / 16 张透明 PNG 精灵图 / A/B/C/D 选项模板 / 零 is-draft 假新会话）
        // ====================================================================
        const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const assertValidTransparentPng = (buf, label, expectedDims) => {
            assert(
                buf && buf.length > 100 && buf.subarray(0, 8).equals(pngMagic),
                `${label} 不是有效的非空 PNG 图片 (size=${buf?.length || 0})`
            );
            assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `${label} 缺少 PNG IHDR 头`);
            const width = buf.readUInt32BE(16);
            const height = buf.readUInt32BE(20);
            const colorType = buf[25];
            assert(width > 0 && height > 0, `${label} PNG 尺寸异常 (${width}x${height})`);
            const hasAlpha = colorType === 6 || colorType === 4 || (colorType === 3 && buf.includes(Buffer.from('tRNS')));
            assert(hasAlpha, `${label} 必须为带透明通道的 PNG (colorType=${colorType})`);
            if (expectedDims) {
                assert.equal(width, expectedDims.width, `${label} 宽度应为 ${expectedDims.width}，实际 ${width}`);
                assert.equal(height, expectedDims.height, `${label} 高度应为 ${expectedDims.height}，实际 ${height}`);
            }
        };

        const indexHtmlRes = await response('/', undefined, 'GET');
        assert.equal(indexHtmlRes.status, 200, `GET / 返回非 200: ${indexHtmlRes.status}`);
        assert(!indexHtmlRes.text.includes('playground-ui.js'), 'index.html 仍挂载 playground-ui.js');
        assert(!indexHtmlRes.text.includes('playground-ui.css'), 'index.html 仍加载 playground-ui.css');
        assert(!indexHtmlRes.text.includes('data-shell-target="playground"'), 'index.html 仍包含游乐场模式切换按钮');
        assert(!indexHtmlRes.text.includes('playgroundSidebarHost') && !indexHtmlRes.text.includes('playgroundStageHost'), 'index.html 仍残留游乐场宿主容器');
        assert(!indexHtmlRes.text.includes('游乐场'), 'index.html 仍残留「游乐场」文案');
        assert(!indexHtmlRes.text.includes('pixel-theater-stage.js') && !indexHtmlRes.text.includes('pixel-theater-stage.css'), 'index.html 仍残留像素剧场资源引用');
        assert(!indexHtmlRes.text.includes('像素剧场'), 'index.html 仍残留「像素剧场」文案');
        assert(!indexHtmlRes.text.includes('modeSegPill'), 'index.html 仍残留旧分段药丸 modeSegPill');
        assert(!indexHtmlRes.text.includes('你的 Dot'), 'index.html 不得包含「你的 Dot」');
        assert(!indexHtmlRes.text.includes('接待模型'), 'index.html 仍残留「接待模型」文案');
        assert(!/cortico|cotico/i.test(indexHtmlRes.text), 'index.html 仍残留 Cortico/cotico 字样');
        assert(indexHtmlRes.text.includes('id="brandModeMenu"') &&
            indexHtmlRes.text.includes('data-brand-target="chat"') &&
            indexHtmlRes.text.includes('data-brand-target="work"'), 'Chat 与 Work 须可分别一键切换');
        assert(indexHtmlRes.text.includes('chatHeaderSwitchBtn'), 'index.html 顶部浮动胶囊缺少双箭头角色切换按钮 #chatHeaderSwitchBtn');
        assert(
            indexHtmlRes.text.includes('bootBrandImg') && indexHtmlRes.text.includes('startup-wordmark.png'),
            'index.html 启动画面缺少软件原图开屏 #bootBrandImg + startup-wordmark.png'
        );
        assert(!indexHtmlRes.text.includes('dimSplashSweep'), 'index.html 仍残留已取消的开屏扫光动画 dimSplashSweep');
        assert(indexHtmlRes.text.includes('work-pet-companion.js') && indexHtmlRes.text.includes('workPetHost'), 'index.html 缺少输入框上沿像素桌宠挂载');
        assert(
            indexHtmlRes.text.includes('workEngineToggleBtn') &&
            indexHtmlRes.text.includes('workEngineBar') &&
            indexHtmlRes.text.includes('reviewBtn') &&
            indexHtmlRes.text.includes('modelTrigger') &&
            indexHtmlRes.text.includes('contextUsageBtn'),
            'index.html 缺少 Work 输入底栏核心控件（#workEngineToggleBtn / #workEngineBar / #reviewBtn / #modelTrigger / #contextUsageBtn）'
        );

        const wordmarkRes = await response('/dimension-ui/startup-wordmark.png', undefined, 'GET');
        assert.equal(wordmarkRes.status, 200, `GET /dimension-ui/startup-wordmark.png 应返回 200，实际 ${wordmarkRes.status}`);
        assertValidTransparentPng(wordmarkRes.buffer, 'ui/startup-wordmark.png');

        const appJsRes = await response('/dimension-ui/app.js', undefined, 'GET');
        assert.equal(appJsRes.status, 200, `GET /dimension-ui/app.js 返回非 200: ${appJsRes.status}`);
        assert(!appJsRes.text.includes('playground-ui.js'), 'ui/app.js 仍导入 playground-ui.js');
        assert(!appJsRes.text.includes('createPlaygroundController'), 'ui/app.js 仍包含 createPlaygroundController 引用');
        assert(!appJsRes.text.includes('pixel-theater'), 'ui/app.js 仍残留 pixel-theater 引用');
        assert(!appJsRes.text.includes('接待模型'), 'ui/app.js 仍残留「接待模型」文案');
        assert(!/cortico|cotico/i.test(appJsRes.text), 'ui/app.js 仍残留 Cortico/cotico 字样');
        assert(appJsRes.text.includes('chatWelcome(homePeople(), onboarding)') &&
            appJsRes.text.includes('onHomeShortcut'), 'Chat 首页缺少常用伙伴与操作入口');
        assert(appJsRes.text.includes('workWelcome(false)'), 'Work 首页缺少新建任务入口');
        assert(appJsRes.text.includes('createWorkPetCompanion'), 'ui/app.js 未挂载 createWorkPetCompanion');
        assert(
            appJsRes.text.includes('workEngineToggleBtn') &&
            appJsRes.text.includes('workEngineBar') &&
            appJsRes.text.includes('chatHeaderSwitchBtn') &&
            appJsRes.text.includes('wpmSearchToggleBtn'),
            'ui/app.js 未完整接入 Work 底栏折叠引擎切换与角色检索控件（#workEngineToggleBtn / #workEngineBar / #chatHeaderSwitchBtn / #wpmSearchToggleBtn）'
        );

        const animeFxJsRes = await response('/dimension-ui/anime-fx.js', undefined, 'GET');
        assert.equal(animeFxJsRes.status, 200, `GET /dimension-ui/anime-fx.js 返回非 200: ${animeFxJsRes.status}`);
        assert(
            animeFxJsRes.text.includes('chatWelcome(') && animeFxJsRes.text.includes('home-people') &&
            animeFxJsRes.text.includes("shortcuts('search', 'group')") &&
            animeFxJsRes.text.includes("shortcuts('attach', 'cwd', 'templates')"),
            '首页缺少伙伴、群聊、附件、目录或模板快捷入口'
        );
        assert(
            animeFxJsRes.text.includes('getWorkTimeSlotGreeting'),
            'ui/anime-fx.js 应保留 Work 7 时段极简问候 getWorkTimeSlotGreeting'
        );
        assert(!/cortico|cotico/i.test(animeFxJsRes.text), 'ui/anime-fx.js 仍残留 Cortico/cotico 字样');

        const petJsRes = await response('/dimension-ui/work-pet-companion.js', undefined, 'GET');
        assert.equal(petJsRes.status, 200, `GET /dimension-ui/work-pet-companion.js 返回非 200: ${petJsRes.status}`);
        assert(petJsRes.text.includes('side-chat'), 'ui/work-pet-companion.js 未发现旁聊参谋接口对接');
        assert(!/allowAutoIntervene\s*:\s*true/.test(petJsRes.text), '普通旁聊消息不能自动授权模型干预 Work');
        assert(!petJsRes.text.includes('wpet-hands'), 'ui/work-pet-companion.js 仍残留已删除的像素小手 wpet-hands');
        assert(
            petJsRes.text.includes('wpet-draft-arrow-btn') &&
            petJsRes.text.includes('draft-prompt') &&
            petJsRes.text.includes('onDraftPrompt'),
            'ui/work-pet-companion.js 缺少消息右侧向下箭头提示词书写控件（wpet-draft-arrow-btn / draft-prompt / onDraftPrompt）'
        );
        assert(petJsRes.text.includes('setBotId') && petJsRes.text.includes('getSelectedBotId'), 'ui/work-pet-companion.js 缺少 setBotId / getSelectedBotId 联动接口');
        assert(petJsRes.text.includes('pet-sprites') && petJsRes.text.includes('-sheet.png'), 'ui/work-pet-companion.js 缺少 Q 版像素化头像及 10 帧全身精灵表 pet-sprites 接入');
        assert(
            petJsRes.text.includes('multiSelect') && petJsRes.text.includes('wpet-choice-card'),
            'ui/work-pet-companion.js 缺少 A/B/C/D 交互选项卡片模板（multiSelect / wpet-choice-card）'
        );
        assert(!/cortico|cotico/i.test(petJsRes.text), 'ui/work-pet-companion.js 仍残留 Cortico/cotico 字样');

        const rollupJsRes = await response('/dimension-ui/work-rollup-stream.js', undefined, 'GET');
        assert.equal(rollupJsRes.status, 200, `GET /dimension-ui/work-rollup-stream.js 返回非 200: ${rollupJsRes.status}`);
        assert(
            rollupJsRes.text.includes('createChoicePromptCard') &&
            rollupJsRes.text.includes('wrs-choice-card') &&
            rollupJsRes.text.includes('multiSelect'),
            'ui/work-rollup-stream.js 缺少主会话 A/B/C/D 单选/多选选项模板（createChoicePromptCard / wrs-choice-card / multiSelect）'
        );
        assert(!/cortico|cotico/i.test(rollupJsRes.text), 'ui/work-rollup-stream.js 仍残留 Cortico/cotico 字样');

        const petCssRes = await response('/dimension-ui/work-pet-companion.css', undefined, 'GET');
        assert.equal(petCssRes.status, 200, `GET /dimension-ui/work-pet-companion.css 返回非 200: ${petCssRes.status}`);
        assert(petCssRes.text.includes('.wpet-popover') && /\b\d+vh\b/.test(petCssRes.text), 'ui/work-pet-companion.css 缺少约 2/3 对话区高度的 .wpet-popover 视口高度样式');
        assert(!petCssRes.text.includes('wpet-hands'), 'ui/work-pet-companion.css 仍残留已删除的像素小手样式 wpet-hands');
        assert(petCssRes.text.includes('.wpet-draft-arrow-btn'), 'ui/work-pet-companion.css 缺少消息右侧向下箭头按钮样式 .wpet-draft-arrow-btn');
        assert(!/cortico|cotico/i.test(petCssRes.text), 'ui/work-pet-companion.css 仍残留 Cortico/cotico 字样');

        const petSpriteRoles = ['claude', 'deepseek', 'gemini', 'glm', 'gpt', 'grok', 'kimi', 'qwen'];
        let verifiedPetSprites = 0;
        for (const role of petSpriteRoles) {
            const portraitRes = await response(`/dimension-ui/pet-sprites/${role}.png`, undefined, 'GET');
            assert.equal(portraitRes.status, 200, `GET /dimension-ui/pet-sprites/${role}.png 应返回 200，实际 ${portraitRes.status}`);
            assertValidTransparentPng(portraitRes.buffer, `ui/pet-sprites/${role}.png`);
            verifiedPetSprites++;

            const sheetRes = await response(`/dimension-ui/pet-sprites/${role}-sheet.png`, undefined, 'GET');
            assert.equal(sheetRes.status, 200, `GET /dimension-ui/pet-sprites/${role}-sheet.png 应返回 200，实际 ${sheetRes.status}`);
            assertValidTransparentPng(sheetRes.buffer, `ui/pet-sprites/${role}-sheet.png`, { width: 640, height: 80 });
            verifiedPetSprites++;
        }
        assert.equal(verifiedPetSprites, 16, `应校验全部 16 张桌宠透明 PNG 素材，实际 ${verifiedPetSprites}`);

        const workSessionJsRes = await response('/dimension-ui/work-session-ui.js', undefined, 'GET');
        assert.equal(workSessionJsRes.status, 200, `GET /dimension-ui/work-session-ui.js 返回非 200: ${workSessionJsRes.status}`);
        assert(
            !/className\s*=\s*['"][^'"]*claude-thread-bar|classList\.(?:add|toggle)\(\s*['"]claude-thread-bar['"]|class\s*=\s*['"][^'"]*claude-thread-bar/.test(workSessionJsRes.text),
            'ui/work-session-ui.js 仍残留已移除的 .claude-thread-bar 顶部工具横栏渲染'
        );
        assert(workSessionJsRes.text.includes('workWelcome()'), '新建任务应复用 Work 问候和快捷入口');
        assert(!workSessionJsRes.text.includes('历史群 Work'), 'ui/work-session-ui.js 仍残留已取消的「历史群 Work」横幅或文案');
        assert(!/cortico|cotico/i.test(workSessionJsRes.text), 'ui/work-session-ui.js 仍残留 Cortico/cotico 字样');

        const workRosterJsRes = await response('/dimension-ui/work-roster-tree.js', undefined, 'GET');
        assert.equal(workRosterJsRes.status, 200, `GET /dimension-ui/work-roster-tree.js 返回非 200: ${workRosterJsRes.status}`);
        assert(!workRosterJsRes.text.includes('历史群 Work'), 'ui/work-roster-tree.js 仍残留已取消的「历史群 Work」侧栏归档区');
        assert(!workRosterJsRes.text.includes('is-draft'), 'ui/work-roster-tree.js 仍残留已移除的 is-draft 假「新会话」占位');
        assert(workRosterJsRes.text.includes('hasWorkProcess'), 'ui/work-roster-tree.js 缺少空会话过滤函数 hasWorkProcess');
        assert(workRosterJsRes.text.includes('项目') && workRosterJsRes.text.includes('最近'), 'ui/work-roster-tree.js 缺少「项目」+「最近」极简双区排布');
        assert(!/cortico|cotico/i.test(workRosterJsRes.text), 'ui/work-roster-tree.js 仍残留 Cortico/cotico 字样');

        const cliModalJsRes = await response('/dimension-ui/cli-reception-modal.js', undefined, 'GET');
        assert.equal(cliModalJsRes.status, 200, `GET /dimension-ui/cli-reception-modal.js 返回非 200: ${cliModalJsRes.status}`);
        assert(!cliModalJsRes.text.includes('接待模型'), 'ui/cli-reception-modal.js 仍残留「接待模型」过时字样');
        assert(!/cortico|cotico/i.test(cliModalJsRes.text), 'ui/cli-reception-modal.js 仍残留 Cortico/cotico 字样');

        const dockJsRes = await response('/dimension-ui/work-artifacts-dock.js', undefined, 'GET');
        assert.equal(dockJsRes.status, 200, `GET /dimension-ui/work-artifacts-dock.js 返回非 200: ${dockJsRes.status}`);
        assert(!dockJsRes.text.includes('wb-pane-sidechat'), 'ui/work-artifacts-dock.js 仍残留旧右侧旁聊大面板');
        assert(!/cortico|cotico/i.test(dockJsRes.text), 'ui/work-artifacts-dock.js 仍残留 Cortico/cotico 字样');

        pass('支柱⑦-B 实机 UI 静态资源对齐确认设计（原图开屏无扫光、Chat 常用伙伴与 Work 7 时段问候、Work 底栏折叠控件、16 张透明 PNG 精灵图、主/旁聊 A/B/C/D 选项模板、零 is-draft 假新会话）', {
            verifiedPetSprites,
        });

        // ====================================================================
        const entry = (requestId, text, options = {}) => api('/api/dimension/work/runs', {
            botId: mainBotId, requestId, text, ...options,
        });
        const waitEntry = id => until(async () => {
            const r = await api('/api/dimension/work/runs/' + id);
            return r.terminal && !r.executing ? r : null;
        }, 'work entry settled');
        const plain = await entry('e2e-entry-direct', 'E2E_ENTRY 版本是多少？');
        assert.equal((await waitEntry(plain.run.id)).planPhase, '');
        const live = (await entry('e2e-pet-live','E2E_LIVE_STREAM')).run;
        const livePath='/api/dimension/work/runs/'+live.id;
        try {
            await until(async()=>{
                const view=await api(livePath+'?view=1');
                return view.executing && view.events.some(e=>e.kind==='commentary' && e.text.includes(liveText));
            },'streamed text before completion');
            const read=await api(livePath+'/side-chat/message',{text:'PET_LIVE_READ',botId:companionBotId});
            assert.equal(read.reply,liveText);
            assert.equal((await api(livePath)).executing,true);
        } finally { finishLiveReply(); }
        await waitEntry(live.id);
        pass('主任务还在流式输出时，桌宠能当场读回原文，查询后主任务继续运行');
        for (const useButton of [false, true]) {
            const plan = await entry('e2e-entry-plan-' + useButton, 'E2E_ENTRY 请拟定检查版本的计划。', {planFirst:true});
            const ready = await waitEntry(plan.run.id);
            assert.equal(ready.planPhase, 'ready');
            const resumed = await api('/api/dimension/work/runs/' + ready.id + '/resume', {
                text:useButton ? '按此计划开始' : '可以', requestId:'e2e-entry-resume-' + useButton,
                ...(useButton ? {planAttempt:String(ready.attempt)} : {}),
            });
            assert.equal(resumed.run.planPhase, useButton ? 'approved' : '');
            await waitEntry(ready.id);
        }
        pass('普通提问直接开始，旧计划下输入「可以」继续对话，只有带版本的按钮批准蓝图');

        // 持久化与重启验证 + DELETE /side-chat + 有序停机退出码 0
        // ====================================================================
        await app.stop();

        // Use the same segmented history layout as a long-lived persisted task.
        const historyRoot = path.join(dataDir, 'work-runs', 'runs', plain.run.id);
        const history = Array.from({length:2036}, (_, i) => ({
            runId:plain.run.id, seq:i+1, attempt:1, status:'running', time:new Date().toISOString(),
            type:'model_thinking_delta', data:{text:'sample'},
        }));
        for (const i of [4, 13, 35, 41]) {
            history[i].type='browser_sync';
            history[i].data={url:'https://example.org/api/'+i, title:'PAGE_TITLE', text:'PAGE_BODY'};
        }
        const cliEvent = (index, kind, fields) => Object.assign(history[index], {
            type:'cli_stream_event', data:{kind,sessionId:'fixture-session',...fields},
        });
        cliEvent(6,'tool_start',{toolName:'write_file',actionCategory:'edit',toolCallId:'early-edit',args:'{"path":"probe.mjs","content":"PRIVATE_OLD_FILE_BODY"}'});
        cliEvent(7,'tool_end',{toolName:'write_file',actionCategory:'edit',toolCallId:'early-edit',isError:true,exitCode:0,output:'{"error":"Edit denied"}'});
        Object.assign(history[9],{type:'tool_result',data:{call:{name:'verify_file',id:'early-verify',arguments:'{"path":"note.txt","expected":"PRIVATE_EXPECTED_BYTES"}'},execution:{result:'Exact UTF-8 content verified: note.txt',error:false}}});
        cliEvent(33,'tool_start',{toolName:'terminal',toolCallId:'across-window',actionCategory:'command',args:'{"command":"node --test"}'});
        cliEvent(45,'tool_end',{toolName:'terminal',toolCallId:'across-window',actionCategory:'command',output:'{"exit_code":0,"output":"pass 1, fail 0"}'});
        cliEvent(127,'commentary',{text:'上次的跨'});
        cliEvent(128,'commentary',{text:'页原话。'});
        cliEvent(800,'tool_end',{toolName:'read_board',toolCallId:'board-17',
            args:'{"text":"发给选题员"}',output:'板'.repeat(4500)+'尾部证据'});
        cliEvent(1800,'thinking',{text:'PRIVATE_FIXTURE_REASONING'});
        cliEvent(1810,'commentary',{text:'正在复核'});
        cliEvent(1811,'commentary',{text:'脚注'});
        Object.assign(history.at(-1), {type:'run_completed',status:'completed',data:{response:'历史任务已完成'}});
        for (let start=0; start<history.length; start+=128) {
            const segment=String(start+1).padStart(20,'0')+'.jsonl';
            await writeFile(path.join(historyRoot,'events',segment), history.slice(start,start+128).map(e=>JSON.stringify(e)).join('\n')+'\n');
        }
        for (const file of ['snapshot.json','brief-index.json']) {
            const filename=path.join(historyRoot,file), stored=JSON.parse(await readFile(filename,'utf8'));
            stored.sequence=history.length;
            await writeFile(filename,JSON.stringify(stored));
        }

        app = await startNativeServer({
            label: 'native-e2e-restart',
            executable,
            ui: uiDir,
            data: dataDir,
            output,
            processes,
            extraArgs: ['--sandbox-distro', 'dimension-sandbox'],
        });
        const sideAfterRestart = await app.api(`/api/dimension/work/runs/${runId}/side-chat`);
        const archived=await app.api('/api/dimension/work/runs/'+plain.run.id+'?view=1');
        const visits=archived.events.filter(e=>e.kind==='browser-sync');
        assert.equal(archived.historyTruncated,true);
        assert.equal(visits.length,4);
        assert.equal(visits[0].text,undefined);
        assert(archived.events.every((e,i,rows)=>!i || e.seq>rows[i-1].seq));
        const operations=collectWorkOperations([{...archived,events:retainWorkEvents(archived.events)}]);
        assert(!JSON.stringify(archived.events).match(/PRIVATE_OLD_FILE_BODY|PRIVATE_EXPECTED_BYTES/));
        assert(operations.some(s=>s.target==='probe.mjs'&&s.status==='failed'&&s.output==='Edit denied'&&s.exitCode===null));
        assert(operations.some(s=>s.target==='note.txt'&&s.output==='Exact UTF-8 content verified: note.txt'));
        assert(operations.some(s=>s.target==='node --test'&&s.status==='completed'&&s.output==='pass 1, fail 0'&&s.exitCode===0));
        pass('超过 2000 条事件后，早期编辑、核验和跨越历史窗口的命令均能重建独立回执，文件正文不随回执返回');
        pass('重打开超过 2000 条事件的旧任务，四次网页访问都保留，早期网页正文未载入');
        const consulted=await app.api('/api/dimension/work/runs/'+plain.run.id+'/side-chat/message',
            {text:'PET_TRANSCRIPT',botId:companionBotId});
        assert.equal(consulted.reply,'选题员收到了消息，主会话说正在复核脚注。');
        assert.equal(consulted.toolCalls.length,9);
        pass('桌宠直接看到 CLI 原话，可跨事件分段检索和续读长回执，其他会话及私有思考隔离');
        const spoken=await app.api('/api/dimension/work/runs/'+plain.run.id+'/side-chat/message',
            {text:progressQuestion,botId:companionBotId});
        assert.equal(spoken.reply,'第三页核对好了，第四页还在等校对结果。');
        pass('随口问进度时，过长的技术回答按已查到的事实转成白话');
        assert.equal(sideAfterRestart.ok, true);
        assert(sideAfterRestart.messages.length >= 2, '重启后端后旁聊历史消息未持久保留');

        const delRes = await app.api(`/api/dimension/work/runs/${runId}/side-chat`, undefined, 'DELETE');
        assert.equal(delRes.ok, true, 'DELETE /side-chat 应返回 ok: true');
        const sideAfterDelete = await app.api(`/api/dimension/work/runs/${runId}/side-chat`);
        assert.equal(sideAfterDelete.messages.length, 0, 'DELETE /side-chat 后 messages 应清空为空数组');

        await app.stop();
        assert.deepEqual(mockErrors, [], `Mock 模型服务存在错误: ${mockErrors.join('\n')}`);
        pass('重启持久化校验、DELETE /side-chat 清空与后端有序停机 (exitCode=0) 通过');

        ok = true;
    } catch (error) {
        failures.push(error.stack || String(error));
        console.error('FAIL:', error.stack || error);
        process.exitCode = 1;
    } finally {
        if (app && app.child.exitCode === null) {
            await app.stop().catch(err => failures.push(err.message));
        }
        for (const p of processes) {
            if (p.child.pid && p.child.exitCode === null) {
                await execFileAsync('taskkill', ['/PID', String(p.child.pid), '/T', '/F'], { cwd: output, windowsHide: true }).catch(() => {});
            }
            await writeFile(path.join(output, `${p.label}.log`), `STDOUT\n${p.stdout}\n\nSTDERR\n${p.stderr}\n`, 'utf8').catch(() => {});
        }
        await new Promise(resolve => mockModelServer.close(resolve)).catch(() => {});
        await new Promise(resolve => fixtureServer.close(resolve)).catch(() => {});

        const nativeSha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
        const report = {
            ok: ok && failures.length === 0 && mockErrors.length === 0,
            executable,
            nativeSha256,
            checks,
            failures,
            mockErrors,
            capturedSummary: {
                mainWorkRequestCount: captured.mainWorkRequests.length,
                sideChatRequestCount: captured.sideChatRequests.length,
                sideChatBrowserDomSeen: captured.sideChatBrowserDomSeen,
                interventionReceivedByMainWork: captured.interventionReceivedByMainWork,
                fixturePageHits,
            },
            processes: processes.map(p => ({ label: p.label, pid: p.child.pid, port: p.port, exitCode: p.child.exitCode })),
        };
        await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2), 'utf8').catch(() => {});
        console.log('RESULT', JSON.stringify({ ok: report.ok, passedChecks: checks.length, output }));
        if (!report.ok) process.exitCode = 1;
    }
}

await main();
