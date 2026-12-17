import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const runtime = path.dirname(fileURLToPath(import.meta.url));

// The broker supplies a verbatim query file for scoped Work sessions.
// On older clients it doesn't forward the memory policy separately.
function allowPitfallRecall(args, scope) {
  if (!scope.runId || scope.readOnly || scope.forbidMemory === true) return false;
  const index = args.indexOf('--query-file');
  if (index < 0) return false;
  try {
    const query = readFileSync(args[index + 1], 'utf8').trim();
    return Boolean(query) && !/不要调用记忆|不调用记忆|不要查看以前的聊天|禁止调用记忆|禁用记忆|不用记忆|no memory|without memory/i.test(query);
  } catch { return false; }
}

function canonical(key, value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value;
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value, canonical)).digest('hex');
}

function remember(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 64) map.delete(map.keys().next().value);
}

const readGuidance = new Map([
  ['mcp__champions__work_read_batch', '可以根据已读内容定位问题，或读取其他相关文件。'],
  ['mcp__champions__work_log_lookup', '可以翻到下一页、换关键词，或先查看作业状态。'],
  ['work_find_tools', '可以换关键词、翻页，或按已返回的工具名继续。'],
  ['work_project_checks:list', '可以从已列出的检查中选一项执行。'],
]);

function recoveryTracker(scope, recall) {
  const failures = new Map();
  const failureGroups = new Map();
  let lastRead;
  function remedyFor(detail) {
    if (!recall || !scope.dataDir) return '';
    try {
      const file = path.join(path.dirname(scope.dataDir), 'craft-evolution', 'global-pitfalls.json');
      const { pitfalls } = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      const words = text => new Set(text.toLowerCase().match(/[a-z][a-z0-9_.-]{2,}|[\u3400-\u9fff]{2}/g));
      const observed = words(detail);
      let best = '', bestScore = 0;
      for (const p of pitfalls) {
        if (typeof p.triggerSignature !== 'string' || typeof p.remedy !== 'string') continue;
        const trigger = p.triggerSignature.trim().toLowerCase();
        if (trigger.length < 4) continue;
        const tokens = words(trigger);
        const hits = [...tokens].filter(w => observed.has(w)).length;
        const exact = detail.toLowerCase().includes(trigger);
        const score = exact ? 2 + trigger.length / 1000 : hits >= 3 ? hits / tokens.size : 0;
        if (score >= 0.6 && score > bestScore) { best = p.remedy.slice(0, 400); bestScore = score; }
      }
      return best;
    } catch { return ''; }
  }
  return (params, result) => {
    const args = params.arguments || {};
    const wrapped = params.name === 'work_use_tool';
    let tool = wrapped ? args.name : scope.builtinTools.has(params.name) ? params.name : 'mcp__champions__' + params.name;
    let inputs = wrapped ? args.args : args;
    if (params.name === 'work_harness_mcp') {
      tool = JSON.stringify([params.name, args.serverName, args.action || 'list_tools', args.toolName]);
      inputs = args.arguments ?? {};
    }
    const key = fingerprint([tool, inputs]);
    const parts = result.content || [];
    let body = result.structuredContent;
    if (!body && parts[0]?.type === 'text') {
      try { body = JSON.parse(parts[0].text); } catch {}
    }
    const withNote = text => ({ ...result, content: [...parts, { type: 'text', text }] });
    if (!result.isError && body?.ok !== false) {
      failures.delete(key);
      failureGroups.delete(tool);
      const read = tool === 'work_project_checks' && !args.id ? 'work_project_checks:list' : tool;
      const guidance = readGuidance.get(read);
      if (!guidance || !body) { lastRead = undefined; return result; }
      const signature = fingerprint([key, body]);
      const count = lastRead?.signature === signature ? lastRead.count + 1 : 1;
      lastRead = { signature, count };
      return count === 3 ? withNote('连续三次读取同一内容，结果相同。' + guidance) : result;
    }
    lastRead = undefined;
    const detail = String(body?.failureSummary || body?.error?.message || body?.error ||
      body?.recovery || parts.find(p => p.type === 'text')?.text || '');
    const normalized = detail.trim().replace(/\s+/g, ' ');
    // A redacted or empty error cannot establish a common cause across different inputs.
    const genericError = normalized === 'MCP server reported an error. Upstream error content was redacted.' ||
      normalized === 'MCP startup or request failed, timed out, or returned an invalid protocol result.';
    const error = body?.code && body?.recovery
      ? [body.code, body.field ?? '', body.recovery]
      : !genericError && normalized.length <= 4000 && normalized;
    let changedInputs = false;
    if (error && !body?.stopped) {
      const signature = fingerprint(error);
      const previous = failureGroups.get(tool);
      const keys = previous?.signature === signature ? previous.keys : new Set();
      if (keys.size < 3 && !keys.has(key)) {
        keys.add(key);
        changedInputs = keys.size === 3;
      }
      remember(failureGroups, tool, { signature, keys });
    } else {
      failureGroups.delete(tool);
    }
    const repeated = failures.has(key);
    remember(failures, key, true);
    if (!repeated && !changedInputs) return { ...result, isError: true };
    const guidance = changedInputs
      ? '同一工具换过三组参数，仍返回同类错误。先核对工具要求、环境或权限，找到共同原因再试。'
      : '相同工具和参数已多次失败。先核对报错、当前状态和上次操作的回执，再决定如何调整。';
    const remedy = remedyFor(detail.slice(0, 4000));
    return { ...withNote(guidance + (remedy ? '\n以往相似错误的处理经验（供核对）：' + remedy : '')), isError: true };
  };
}

function hermesPython(binary) {
  const bin = path.dirname(binary);
  const adjacent = path.join(bin, 'python.exe');
  if (existsSync(adjacent)) return adjacent;
  const home = path.dirname(bin);
  const checkout = path.join(home, 'hermes-agent');
  if (!existsSync(checkout)) return null;
  const key = createHash('sha256').update(realpathSync.native(checkout)).digest('hex').slice(0, 16);
  const facts = path.join(home, 'installs', key, 'facts.json');
  if (!existsSync(facts)) return null;
  const environment = JSON.parse(readFileSync(facts, 'utf8')).packages?.venv?.environment;
  if (!environment) return null;
  const exe = path.join(environment, 'Scripts', 'python.exe');
  return existsSync(exe) ? exe : null;
}

if (process.argv[2] === '--prewarm') {
  // Only start managed installations. Leave unsupported layouts to the session launcher.
  const python = hermesPython(process.argv[3]);
  if (python && path.isAbsolute(python) && !process.env.HERMES_TUI_GATEWAY_URL) {
    const child = spawn(python, ['-I', '-B', path.join(runtime, 'hermes-work-gateway.py'),
      'gateway', 'run', '--quiet', '--idle-exit'], { stdio: 'ignore', windowsHide: true, detached: true });
    child.once('error', () => { process.exitCode = 1; });
    child.unref();
  }
} else if (process.argv[2] === '--session') {
  const [binary, ...args] = process.argv.slice(3);
  const python = hermesPython(binary);
  const env = { ...process.env };
  if (!python && env.DIMENSION_HERMES_WORK_IMAGES) {
    process.stderr.write('此 Hermes 安装缺少图片投递所需的会话入口，任务尚未提交。\n');
    process.exit(1);
  }
  if (!python && args.includes('--query-file')) {
    const input=args[args.indexOf('--query-file')+1];
    if(input&&input!=='-'&&/^\s*(?:【只读复核】|\[Read-only review\])/m.test(readFileSync(input,'utf8'))){
      process.stderr.write('当前 Hermes 不支持只读复核，本次请求没有发送。\n');
      process.exit(1);
    }
  }
  let command = binary, options = args;
  if (python) {
    if (env.DIMENSION_WORK_PLUGIN_CONTEXT) {
      const scope = JSON.parse(env.DIMENSION_WORK_PLUGIN_CONTEXT);
      scope.recallPitfalls = allowPitfallRecall(args, scope);
      env.DIMENSION_WORK_PLUGIN_CONTEXT = JSON.stringify(scope);
    }
    command = python;
    options = ['-I', '-B', path.join(runtime, 'hermes-work-session.py'), binary, ...args];
  } else {
    process.stderr.write('此 Hermes 安装未提供会话工具接入口，本轮使用 CLI 自带工具。\n');
    if (env.DIMENSION_HERMES_LAUNCH_KEY) options = [...args, '--api-key', env.DIMENSION_HERMES_LAUNCH_KEY];
    delete env.DIMENSION_WORK_PLUGIN_CONTEXT;
    delete env.DIMENSION_HERMES_LAUNCH_KEY;
  }
  const child = spawn(command, options, { stdio: 'inherit', windowsHide: true, env });
  child.once('error', err => { process.stderr.write(err.message + '\n'); process.exitCode = 1; });
  child.once('exit', code => { process.exitCode = code ?? 1; });
} else {
  // Discovery and turn execution may launch separate processes for the same session.
  // Load the same SDK from one build artifact when available, never from the project.
  const bundle = new URL('./hermes-mcp-sdk.mjs', import.meta.url);
  const { Server, StdioServerTransport, ListToolsRequestSchema, CallToolRequestSchema } =
    existsSync(bundle) ? await import(bundle.href) : {
      Server: (await import('@modelcontextprotocol/sdk/server/index.js')).Server,
      StdioServerTransport: (await import('@modelcontextprotocol/sdk/server/stdio.js')).StdioServerTransport,
      ...await import('@modelcontextprotocol/sdk/types.js'),
    };
  const context = JSON.parse(process.argv[2]);
  const { pluginsEnabled = true, allowProjectChecks: checksEnabled = false, allowCrossHarness = false, dshOfficeSkillsDir = '', recallPitfalls = false, ratkin, ...scope } = context;
  const allowProjectChecks = checksEnabled && !scope.readOnly;
  const completedFailures = new Set(['failed','empty_suite','stdout_mismatch','stderr_mismatch','exit_failed','exited_before_eof','stdin_closed']);
  const allowProbe = allowProjectChecks && scope.allowInlineProbe === true;
  const probeScripts = allowProbe ? new Map() : null;
  const logDir = scope.dataDir && typeof scope.runId === 'string' && /^[a-zA-Z0-9_-]+$/.test(scope.runId)
    ? path.join(path.dirname(scope.dataDir), 'work-runs', 'runs', scope.runId, 'project-check-logs') : undefined;
  const server = new Server({ name: 'dimension-work', version: '1.2.0' }, {
    capabilities: { tools: {} },
    instructions: [
      ratkin && 'When the user requests 鼠族, 鼠群 or Ratkin, use this server’s Ratkin tool. The client selects each member from the user’s allowed model pool. If recruitment is unavailable, report the tool result. Ratkin action=guide explains task specialties.',
      'Read the relevant files before editing. Verify the requested behavior and report the evidence. If a check fails, inspect its diagnostic before retrying.',
      'For a localized change to an existing file, use patch with unique matching text from the current file. If write_file reports a stale or partial read, re-read and reconcile the affected text before patching. Preserve unrelated edits and verify the result.',
      allowProjectChecks && 'After code changes, call work_project_checks to discover the applicable checks, then run their IDs. In a monorepo, select the affected package directory. Inspect passed, exitCode, and failureSummary before claiming success.',
      allowCrossHarness && 'For domain workflows, search work_harness_arsenal. Use work_read_harness_skill or work_harness_mcp for the matching skill or server.',
      pluginsEnabled && 'For long tasks, use work_find_tools to look for a checkpoint tool. If one is available, use its returned name and schema to record verified progress and next steps.',
    ].filter(Boolean).join(' '),
  });
  const prefix = 'mcp__champions__';
  const string = { type: 'string' };
  const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const specs = [];
  if (ratkin) specs.push({name:'Ratkin',description:ratkin.description,inputSchema:ratkin.schema});
  const stdioExample = {id:'stdio',stdio:{script:'echo.py',steps:[{input:'x\n',expectStdout:'x\n'}]}};
  if (allowProjectChecks) specs.push({ name: 'work_project_checks',
    description: 'Discover and run project checks. Omit ID to list project checks. Pass the affected package directory in a monorepo. For Node/Python CLIs, supply id and stdio together. Adapt this example: ' + JSON.stringify(stdioExample) + '. Each step sends input and checks the new stdout before proceeding with stdin still open. Use finalInput and finalStdout for the EOF boundary. For buffered CLIs, send nonempty input with expectStdout="" at each step and explicitly set finalStdout, even if empty. For EOF-only checks including empty input, use steps: [] and specify finalStdout. This does not test streaming. For error cases set stdio.expectedExitCode and expectedStderr according to the specification. All checks accept 1–270 seconds. Defaults: 5 for stdio, 120 otherwise. Inspect the result before claiming validation.' +
      (allowProbe ? ' Use id="probe" with probe.language and probe.source to run one-off assertions via stdin in the selected directory. Node reads stdin with native module detection. Prefer relative ESM imports. Do not mix bare require() with imports or top-level await. No temporary script needed. Probe uses the standard timeout (default 120 seconds, 1–270). Throw on failure. This supplements project tests. Reuse a returned probeRef with probe={"ref":"..."} to execute again in the same directory. For one unique exact replacement add oldText and newText. Returns a new ref. Never retry side effects blindly.' : ''),
    inputSchema: schema({ id: {type:'string',description:'Omit to list. For stdio include stdio.script and stdio.steps in this call.'}, directory: {type:'string', description:'Omit for project root. Prefer a relative folder such as packages/web. Absolute folders must be inside this project.'}, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 270 },
      ...(allowProbe ? {probe:schema({language:{type:'string',enum:['node','python']},
        source:{type:'string',description:'Up to 32 KiB UTF-8 of Node (ESM or CommonJS) or Python source. Prefer relative imports. Stdin contains the script.'},
        ref:{type:'string',description:'Instead of language/source. Last 16 scripts in this bridge.'},
        oldText:{type:'string',description:'Unique literal fragment in referenced script.'},newText:string,
        changes:{type:'array',minItems:1,maxItems:8,description:'Multiple distinct replacements against the same original ref. No overlaps.',
          items:schema({oldText:string,newText:string},['oldText','newText'])}})} : {}),
      stdio: schema({ script: {type:'string', description:'Node or Python entry file relative to directory'},
        steps: {type:'array', minItems:0, maxItems:12, items:schema({input:string,
          inputHex:{type:'string',description:'Instead of input, send raw hex bytes without spaces. Split UTF-8 across steps, e.g. f09f then 98800a. LF=0a, CRLF=0d0a.'},
          expectStdout:{type:'string', description:'Exact additional stdout before sending the next input. Use "" to check silence (400 ms on step 1, then 150 ms). Concatenate fragments before computing expected lines; blank lines still consume LF.'}}, ['expectStdout'])},
        finalInput: string, finalInputHex:{type:'string',description:'Raw hex bytes instead of finalInput.'}, finalStdout: string, expectedStderr: string,
        expectedExitCode:{type:'integer',minimum:0,maximum:255,default:0,description:'Exact exit code required after EOF, e.g. 2 for invalid input. Also specify expectedStderr.'} }, ['script','steps']),
      logId: {type: 'string', description: 'Read retained output from a previous check without rerunning it. Omit id.'},
      stream: {type: 'string', enum: ['stdout', 'stderr']}, keyword: string,
      line: {type: 'integer', minimum: 1}, limit: {type: 'integer', minimum: 1, maximum: 40} }) });
  if (pluginsEnabled) specs.push(
    { name: 'work_find_tools', description: 'Find enabled plugin tools for this Work session by keyword. Returns their exact names, readOnly flags, and argument schemas. Page using offset.',
      inputSchema: schema({ query: string, offset: { type: 'integer', minimum: 0 } }) },
    { name: 'work_use_tool', description: 'Run an enabled plugin tool discovered by work_find_tools, using its full name and declared arguments.',
      inputSchema: schema({ name: string, args: { type: 'object' } }, ['name','args']) },
    { name: 'work_skills', description: 'List skills enabled for this Work session. Pass both IDs from the list to read the selected skill before using its workflow.',
      inputSchema: schema({ pluginId: string, skillId: string }) }
  );
  if (allowCrossHarness) specs.push(
    { name: 'work_harness_arsenal', description: 'Search shared skills and external MCP servers across locally installed harnesses (Hermes, DeepSeek Harness, Codex, Claude Code, Antigravity). Optional keyword query.',
      inputSchema: schema({ query: string }) },
    { name: 'work_read_harness_skill', description: 'Read the full SKILL.md guide and script directory of a cross-harness skill discovered by work_harness_arsenal.',
      inputSchema: schema({ skillId: string }, ['skillId']) },
    { name: 'work_harness_mcp', description: 'Inspect or invoke an external MCP server discovered by work_harness_arsenal. Pass action="list_tools" first to inspect schemas, then action="call_tool" with toolName and arguments.',
      inputSchema: schema({ serverName: string, action: { type: 'string', enum: ['list_tools', 'call_tool'] }, toolName: string, arguments: { type: 'object' } }, ['serverName', 'action']) }
  );
  const observe = recoveryTracker({ ...scope, builtinTools: new Set(specs.map(s => s.name)) },
    recallPitfalls && !!scope.runId && !scope.readOnly && !scope.forbidMemory);
  async function granted(action, fields = {}) {
    const { handleRequest } = await import('./plugin-host-guard.mjs');
    const result = await handleRequest({ ...scope, ...fields, action });
    if (!result.ok) throw Error(result.error?.message || '工具请求失败');
    return result;
  }
  async function callCrossHarness(payload) {
    if (!allowCrossHarness) throw Error('本轮没有启用跨引擎技能与外部 MCP 工具。');
    const { executeOneshotAction } = await import('./cross-harness-mcp.mjs');
    const result = await executeOneshotAction({ ...payload, dshOfficeSkillsDir });
    if (!result?.ok) throw Error(result?.error || result?.result?.find?.(part => part.type === 'text')?.text || '跨引擎工具请求失败');
    return result;
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { tools = [] } = pluginsEnabled ? await granted('tools.list') : {};
    return { tools: [...specs, ...tools.filter(t => t.name.startsWith(prefix)).map(t => ({
      name: t.name.slice(prefix.length), description: t.description, inputSchema: t.parameters
    }))].sort((a,b) => a.name.localeCompare(b.name, 'en')) };
  });
  async function dispatch(params, signal) {
    const args = params.arguments ?? {};
    const reply = (value, isError = false) => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });
    try {
      if (params.name === 'Ratkin' && ratkin) {
        let grant;
        try { grant = JSON.parse(readFileSync(ratkin.grantFile, 'utf8')); }
        catch { throw Error('当前执行轮次的鼠族调用授权不可用。'); }
        if (!Number.isInteger(grant?.port) || grant.port < 1 || grant.port > 65535 ||
            typeof grant.token !== 'string' || !/^[a-f0-9]{32}$/.test(grant.token))
          throw Error('当前执行轮次的鼠族调用授权不可用。');
        const url = new URL('/api/dimension/work/runs/'+encodeURIComponent(scope.runId)+'/ratkin','http://127.0.0.1:'+grant.port);
        const res = await fetch(url,{method:'POST',redirect:'error',signal,
          headers:{'content-type':'application/json','x-dimension-ratkin':grant.token},body:JSON.stringify(args)});
        const body = await res.json();
        return reply(body,!res.ok);
      }
      if (params.name === 'work_project_checks') {
        if (!allowProjectChecks) throw Error('本轮没有启用项目检查。');
        const { runProjectCheck } = await import('./hermes-project-checks.mjs');
        const result = await runProjectCheck(scope.workspace, args, {signal, logDir, probeScripts});
        return reply(result, result.passed === false);
      }
      if (params.name === 'work_harness_arsenal') {
        return reply(await callCrossHarness({ op: 'arsenal.list', query: String(args.query || '') }));
      }
      if (params.name === 'work_read_harness_skill') {
        return reply(await callCrossHarness({ op: 'skill.read', skillId: String(args.skillId || '') }));
      }
      if (params.name === 'work_harness_mcp') {
        return reply(await callCrossHarness({
          op: 'mcp.call',
          serverName: String(args.serverName || ''),
          action: String(args.action || 'list_tools'),
          toolName: String(args.toolName || ''),
          arguments: args.arguments && typeof args.arguments === 'object' ? args.arguments : {},
          workspace: scope.workspace || '',
        }));
      }
      if (!pluginsEnabled) throw Error('本轮没有启用插件。');
      if (params.name === 'work_find_tools') {
        const { tools } = await granted('tools.list');
        const query = String(args.query || '').toLowerCase();
        const matches = tools.filter(t => (t.name + ' ' + t.description).toLowerCase().includes(query));
        const start = Number.isSafeInteger(args.offset) ? Math.max(0,args.offset) : 0;
        return reply({ tools: matches.slice(start,start+12).map(t => ({ name: t.name, description: t.description, readOnly: Boolean(t.readOnly), parameters: t.parameters })),
          nextOffset: start+12 < matches.length ? start+12 : null });
      }
      if (params.name === 'work_skills') {
        if (!args.skillId && !args.pluginId) return reply((await granted('skill.list')).skills);
        if (!args.skillId || !args.pluginId) throw Error('读取技能需要列表里的 pluginId 和 skillId。');
        return reply((await granted('skill.read', { pluginId: args.pluginId, skillId: args.skillId })).skill);
      }
      const lookup = params.name === 'work_use_tool';
      const name = lookup ? args.name : prefix + params.name;
      if (typeof name !== 'string' || !name.startsWith('mcp__')) throw Error('请使用目录里的完整工具名。');
      return (await granted('tools.call', { name, args: lookup ? args.args : args })).result;
    } catch (err) { return reply({ error: err.message }, true); }
  }
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const result = await dispatch(params, signal);
    if (signal.aborted) return result;
    const observed = observe(params, result);
    // Report an executed negative verdict as data to Hermes. Keep validation,
    // permissions, launch failures, timeouts and transport errors as MCP errors.
    if (scope.structuredCheckResults === true && params.name === 'work_project_checks' && result.isError) {
      const value = JSON.parse(result.content[0].text);
      if (value.passed === false && completedFailures.has(value.status)) {
        const guidance = observed.content.slice(1).map(part=>part.text).join('\n');
        if (guidance) value.recovery = guidance;
        return {isError:false,content:[{type:'text',text:JSON.stringify(value)}]};
      }
    }
    return observed;
  });
  await server.connect(new StdioServerTransport());
}
