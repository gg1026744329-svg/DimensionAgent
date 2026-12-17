import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const project = fileURLToPath(new URL('../', import.meta.url));
const runtime = process.argv[3] || path.join(project, 'runtime');
const output = process.argv[2] || path.join(project, 'outputs', 'harness-protocol-tests');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
await mkdir(path.join(profile, '.codex'));
const dsh=path.join(profile,'.dsh','profiles','desktop');
await mkdir(dsh,{recursive:true});
const node=JSON.stringify(process.execPath.replaceAll('\\','/'));
const fixture=JSON.stringify(path.join(project,'tests','work-mcp-resources-fixture.mjs').replaceAll('\\','/'));
await writeFile(path.join(dsh,'cordis.patch.yml'),[
  '- name: "@deepseek-ai/dsh-mcp-client"','  config:','    serverName: same',
  '    command: '+node,'    args: ['+fixture+']',
].join('\n'));
await writeFile(path.join(profile, '.codex', 'config.toml'), [
  '[mcp_servers.disabled_fixture]', 'enabled = false # explicitly disabled',
  'command = "node"', '[mcp_servers.missing_fixture]', 'command = "node"',
  'args = [' + JSON.stringify(path.join(profile, 'absent.mjs')) + ']', '',
  '[mcp_servers.resources_fixture]','command = '+JSON.stringify(process.execPath.replaceAll('\\','/')),
  'args = ['+JSON.stringify(path.join(project,'tests','work-mcp-resources-fixture.mjs').replaceAll('\\','/'))+']','',
  '[mcp_servers."same"] # also configured in another client','command = '+node,
  'args = [',fixture+', # server','"one # argument",',']',
  'enabled_tools = [ "inspect", "change", ]','disabled_tools = [','"change", # wins',']',
  'env = { DIMENSION_FIXTURE = "private_setting_830" }',
  '[mcp_servers."allow-only"]','command = '+node,'args = ['+fixture+']','enabled_tools = ["inspect"]',
  '[mcp_servers.deny_all]','command = '+node,'args = ['+fixture+']','enabled_tools = []',
  '[mcp_servers.invalid]','command = '+node,'args = ['+fixture+']','disabled_tools = "change"',
  '[mcp_servers.per_tool]','command = '+node,'args = ['+fixture+']','[mcp_servers.per_tool.tools.change]','enabled = false',
].join('\n'));
const env={ ...process.env, HOME: profile, USERPROFILE: profile, CODEX_HOME:path.join(profile,'.codex'), LOCALAPPDATA: profile, APPDATA: profile };

function invoke(input) {
  const result = spawnSync(process.execPath, [path.join(runtime, 'cross-harness-mcp.mjs'), '--oneshot'], {
    cwd:profile,env,
    input, encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^[^\r\n]+\n$/);
  assert(!result.stdout.includes('private_setting_830'));
  return JSON.parse(result.stdout);
}

const catalog = invoke(JSON.stringify({ op: 'arsenal.list' }));
assert.equal(catalog.ok, true);
assert.equal(catalog.mcpServers.some(row => row.serverName === 'disabled_fixture'), false);
assert.match(catalog.mcpServers.find(row => row.serverName === 'missing_fixture').configurationError, /absent\.mjs/);
assert.equal(invoke(JSON.stringify({ op: 'mcp.call', serverName: 'disabled_fixture', action: 'list_tools' })).ok, false);
const missing=invoke(JSON.stringify({op:'mcp.call',serverName:'missing_fixture',action:'list_tools'}));
assert(!missing.ok&&missing.configurationError===missing.error);
assert.match(missing.error,/absent\.mjs/);assert(!JSON.stringify(missing).includes(profile));
assert.equal(invoke('{').ok, false);
const mcp=(action,data={})=>invoke(JSON.stringify({op:'mcp.call',action,serverName:'resources_fixture',readOnly:true,...data}));
const first=mcp('list_resources');
assert(first.ok,first.error);
assert.equal(first.nextCursor,'R2');
assert.equal(mcp('list_resources',{cursor:first.nextCursor}).resources[0].name,'second');
assert.equal(mcp('list_resource_templates').resourceTemplates[0].uriTemplate,'notes://work/{id}');
const uri=first.resources[0].uri;
const page=mcp('read_resource',{uri,limit:2});
assert.equal(page.text,'前');
assert.equal(mcp('read_resource',{uri,offset:page.nextOffset,limit:1,sha256:page.sha256}).text,'🐟');
const binary=mcp('read_resource',{uri,index:1});
assert(binary.binary&&binary.bytes===5&&!('blob' in binary));
for(const opts of [{uri,offset:2},{uri,sha256:'old'},{uri,index:5},{uri,limit:0},{uri:'file:///out-of-scope'}]){
  assert(!mcp('read_resource',opts).ok);
}
assert.equal(mcp('list_tools').nextCursor,'T2');
assert.equal(mcp('list_tools',{cursor:'T2'}).tools[0].readOnly,true);
assert(mcp('call_tool',{toolName:'inspect',cursor:'T2'}).ok);
assert(mcp('call_tool',{toolName:'inspect'}).ok);
assert(mcp('call_tool',{toolName:'change'}).readOnlyBlocked);
assert(!mcp('unsupported',{toolName:'inspect',cursor:'T2'}).ok);
const services=invoke(JSON.stringify({op:'arsenal.list',query:'mcp:codex'}));
assert.equal(services.harnesses,null);assert.equal(services.totalSkills,0);
assert(services.mcpServers.every(s=>s.sourceHarness==='codex'));
assert(services.mcpServers.some(s=>s.serverName==='codex:same'));
assert(!services.mcpServers.some(s=>['disabled_fixture','invalid','same'].includes(s.serverName)));
assert.equal(catalog.mcpServers.find(s=>s.serverName==='same').sourceHarness,'deepseek-harness');
assert.equal(mcp('list_tools',{serverName:'same'}).tools[0].name,'change');
for(const serverName of ['codex:same','allow-only','deny_all','per_tool']){
  const first=mcp('list_tools',{serverName});
  assert(first.ok);assert.deepEqual(first.tools,[]);assert.equal(first.nextCursor,'T2');
  for(const readOnly of [true,false]){
    const blocked=mcp('call_tool',{serverName,toolName:'change',readOnly});
    assert(!blocked.ok&&blocked.configurationBlocked);
  }
}
assert(mcp('call_tool',{serverName:'codex:same',toolName:'inspect'}).ok);
assert(mcp('call_tool',{serverName:'deny_all',toolName:'inspect'}).configurationBlocked);
const require=createRequire(path.join(runtime,'package.json'));
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const client=new Client({name:'client-test',version:'1'},{capabilities:{}});
const transport=new StdioClientTransport({command:process.execPath,args:[path.join(runtime,'cross-harness-mcp.mjs')],cwd:profile,env});
try{
  await client.connect(transport);
  const bridge=args=>client.callTool({name:'call_host_mcp_tool',arguments:{serverName:'codex:same',...args}});
  const denied=await bridge({action:'call_tool',toolName:'change'});
  assert(denied.isError);assert(!JSON.stringify(denied).includes('write_called'));
  const page=await bridge({action:'list_tools'});
  assert(!page.isError);assert.equal(JSON.parse(page.content[0].text).nextCursor,'T2');
  const result=await bridge({action:'call_tool',toolName:'inspect'});
  assert(!result.isError);assert(JSON.stringify(result).includes('inspected'));
}finally{await client.close();}
await writeFile(path.join(profile,'.codex','config.toml'),'broken = [\n"private_setting_830"');
const corrupt=invoke(JSON.stringify({op:'arsenal.list',query:'codex:'}));
assert(!corrupt.ok);assert(!JSON.stringify(corrupt).includes(profile));
assert(!mcp('call_tool',{serverName:'codex:same',toolName:'inspect'}).ok);
console.log('PASS TOML multiline parsing, same-name services, tool restrictions on both transports, invalid settings');
console.log('PASS worker framing, disabled discovery and invocation, missing script diagnosis');
console.log('PASS MCP resources, templates, cursor, Unicode, version, binary and consultation isolation');
