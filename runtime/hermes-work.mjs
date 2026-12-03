import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const runtime = path.dirname(fileURLToPath(import.meta.url));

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

if (process.argv[2] === '--session') {
  const [binary, ...args] = process.argv.slice(3);
  const python = hermesPython(binary);
  const env = { ...process.env };
  let command = binary, options = args;
  if (python) {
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
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const { handleRequest } = await import('./plugin-host-guard.mjs');
  const { checkProject } = await import('./hermes-project-checks.mjs');
  const context = JSON.parse(process.argv[2]);
  const { pluginsEnabled = true, allowProjectChecks = false, allowCrossHarness = false, dshOfficeSkillsDir = '', ...scope } = context;
  const server = new Server({ name: 'dimension-work', version: '1.2.0' }, {
    capabilities: { tools: {} },
    instructions: 'Follow a strict read -> edit -> verify loop: inspect relevant files first (prefer batched/verified reads and edits when available), then call work_project_checks after code edits to discover and run declared project checks. Inspect non-zero exit codes and failureSummary/output, fix the root cause, and rerun until passing. For domain workflows or external software MCP tools, use work_harness_arsenal, work_read_harness_skill, and work_harness_mcp when enabled. Use work_checkpoint to record verified receipts and next steps on long tasks, and avoid repeating failed attempts without a new hypothesis.'
  });
  const prefix = 'mcp__champions__';
  const string = { type: 'string' };
  const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const specs = [];
  if (allowProjectChecks) specs.push({ name: 'work_project_checks',
    description: 'After editing code, call without arguments to discover checks declared by this project. Pass one returned id to run it and get the real exit code, output, and failureSummary. Investigate any failure before retrying or reporting completion.',
    inputSchema: schema({ id: string }) });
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
  async function granted(action, fields = {}) {
    const result = await handleRequest({ ...scope, ...fields, action });
    if (!result.ok) throw Error(result.error?.message || '工具请求失败');
    return result;
  }
  async function callCrossHarness(payload) {
    if (!allowCrossHarness) throw Error('本轮没有启用跨引擎技能与外部 MCP 工具。');
    const { executeOneshotAction } = await import('./cross-harness-mcp.mjs');
    const result = await executeOneshotAction({ ...payload, dshOfficeSkillsDir });
    if (!result?.ok) throw Error(result?.error || '跨引擎工具请求失败');
    return result;
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { tools = [] } = pluginsEnabled ? await granted('tools.list') : {};
    return { tools: [...specs, ...tools.filter(t => t.name.startsWith(prefix)).map(t => ({
      name: t.name.slice(prefix.length), description: t.description, inputSchema: t.parameters
    }))].sort((a,b) => a.name.localeCompare(b.name, 'en')) };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const args = params.arguments ?? {};
    const reply = (value, isError = false) => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });
    try {
      if (params.name === 'work_project_checks') {
        if (!allowProjectChecks) throw Error('本轮没有启用项目检查。');
        const result = await checkProject(scope.workspace, args.id, signal);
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
  });
  await server.connect(new StdioServerTransport());
}
