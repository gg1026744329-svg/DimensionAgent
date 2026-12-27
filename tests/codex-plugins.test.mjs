// Isolated catalogs and a real stdio server. No host session or API key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,readFile,link,symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
const root=await mkdtemp(path.join(os.tmpdir(),'plugin-routing-')),home=path.join(root,'.codex');
Object.assign(process.env,{LOCALAPPDATA:root,APPDATA:root,USERPROFILE:root,HOME:root,CODEX_HOME:home});
const runtime=process.env.DIMENSION_TEST_RUNTIME||fileURLToPath(new URL('../runtime/',import.meta.url));
const {executeOneshotAction:run}=await import(pathToFileURL(path.join(runtime,'cross-harness-mcp.mjs')));
const stash=path.join(home,'plugins','cache'),config=[],privateTag='PRIVATE_TEST_SENTINEL';
const put=async(file,content)=>{await mkdir(path.dirname(file),{recursive:true});await writeFile(file,content)};
const add=async(provider,name,version,doc={},enabled=true)=>{
 const base=path.join(stash,provider,name,version);
 if(enabled!==null)config.push('[plugins."'+name+'@'+provider+'"]','enabled='+enabled);
 await put(path.join(base,'.codex-plugin','plugin.json'),JSON.stringify({name,...doc}));
 return base;
};
const make=async(dir,name,content)=>put(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: 验证目录\n---\n'+content);
const a=await add('one','test','1.1.0',{skills:['./catalog/single','./nested/collection/'],mcpServers:'./.mcp.json'});
await make(path.join(a,'catalog/single'),'draft','active');
await make(path.join(a,'catalog/hidden'),'unauthorized',privateTag);
await make(path.join(a,'nested/collection/info'),'flash','x');
await make(path.join(a,'skills/default'),'extra',privateTag);
await put(path.join(a,'catalog/single/references/input.md'),'local sample');
await make(path.join(await add('one','test','1.1.0-rc.2',{},null),'skills/old'),'stale',privateTag);
await put(path.join(a,'.mcp.json'),JSON.stringify({mcpServers:{
  fixture:{command:privateTag,env:{SECRET:privateTag}},off:{command:privateTag},missing:{command:privateTag},
  node_repl:{command:privateTag},cua_repl:{command:privateTag}}}));
const disabled=await add('off','test','1.2.0',{},false);
await make(path.join(disabled,'skills/draft'),'draft',privateTag);
const outside=path.join(root,'outside');await make(outside,'foreign',privateTag);
const b=await add('one','opaque','2.0.0',{skills:['../../outside','./linked',outside],mcpServers:{remote:{url:privateTag}}});
await symlink(outside,path.join(b,'linked'),process.platform==='win32'?'junction':'dir');
await make(path.join(await add('one','bad','3.0.0',{name:'different'}),'skills/foreign'),'foreign',privateTag);
const c=await add('one','badlink','1.0.0',{skills:'./collection'});
await link(path.join(c,'.codex-plugin/plugin.json'),path.join(root,'hardname'));
await make(path.join(c,'collection/foreign'),'foreign',privateTag);
await add('openai-bundled','browser','9.0.0');
// Having the same official package name and version never grants access to
// unlinked skills, and a different body invalidates a pinned desktop guide.
const cached=await add('openai-curated-remote','pages','0.1.50',{},null);
await make(path.join(cached,'skills/write-page'),'write-page',privateTag);
await make(path.join(cached,'skills/extra'),'extra',privateTag);
await add('openai-bundled','codex-app-tools','9.0.0',{mcpServers:'./.mcp.json'});
const sheet=await add('openai-primary-runtime','spreadsheets','1.0.0');
await make(path.join(sheet,'skills/import'),'spreadsheets','books');
await make(path.join(sheet,'skills/live'),'excel-live-control','online only');
for(const provider of ['first','second']){
 const twin=await add(provider,'sample','3.0.0');
 await make(path.join(twin,'skills/red'),'red',provider);
}
const exe=JSON.stringify(process.execPath),script=JSON.stringify(fileURLToPath(new URL('work-mcp-resources-fixture.mjs',import.meta.url)));
config.push('[mcp_servers.fixture]','command='+exe,'args=['+script+']','disabled_tools=["change"]',
 '[mcp_servers.off]','enabled=false','command='+exe,'args=['+script+']');
await put(path.join(home,'config.toml'),config.join('\n'));
async function query(q,params={}){
 const result=await run({op:'arsenal.list',query:q,...params});
 assert(result.ok,result.error);
 const publicFields=JSON.stringify(result);
 assert(!publicFields.includes(privateTag)&&!publicFields.includes(JSON.stringify(root).slice(1,-1)));
 return result;
}
const read=(id,params={})=>run({op:'skill.read',skillId:id,...params});
test('only current, enabled, in-package roots and explicitly declared skills',async()=>{
 const data=await query('codex:');
 assert.deepEqual(data.skills.map(r=>r.skillId).sort(),['codex:first/sample/red','codex:second/sample/red',
  'codex:spreadsheets','codex:spreadsheets/excel-live-control','codex:test/draft','codex:test/flash'].sort());
 assert.equal((await read('test:draft')).skills[0].skillId,'codex:test/draft');
 assert.equal((await read('codex:test:draft',{resource:'references/input.md'})).skills[0].content,'local sample');
 assert(!(await read('sample:red')).ok);
 assert(!(await read('codex:sample/red')).ok);
 for(const id of ['first','second'])assert((await read('codex:'+id+'/sample/red')).skills[0].content.endsWith(id));
 assert.equal((await query('codex:spreadsheets:excel-live-control')).totalSkills,1);
 assert.equal((await query('codex:电子表格')).totalSkills,2);
});
test('plugin search, provider qualification, version, paging and guide-only host capabilities',async()=>{
 const all=await query('plugin:');
 const pages=[];
 for(let i=0;i!==null;){
   const r=await query('plugin:',{offset:i,limit:2});pages.push(...r.plugins);i=r.nextOffset;
 }
 assert.deepEqual(pages,all.plugins);
 assert.equal(all.totalPlugins,7);
 const p=all.plugins.find(p=>p.id==='test@one');assert.equal(p.version,'1.1.0');assert.equal(p.skillCount,2);
 assert(!all.plugins.some(p=>p.id.endsWith('@off')||p.plugin.startsWith('bad')));
 assert.equal((await query('plugin:codex-app-tools')).plugins[0].status,'host');
 const only=(await query('plugin:opaque')).plugins[0];assert.equal(only.status,'host');assert(!only.route.probe);
 assert.equal((await query('plugin:网页 动画')).plugins[0].id,'browser@openai-bundled');
 assert.equal((await query('plugin:不存在')).totalPlugins,0);
 assert.equal((await query('plugin:pages')).totalPlugins,0);
 assert.equal((await read('codex:host/pages/write-page')).ok,false);
 assert.equal((await query('plugin:browser')).totalPlugins,1);
});
test('session-restricted routes narrow names and never report a live Excel connection',async()=>{
 const scoped={sessionTools:['browser_read','read_document']};
 const [web]=(await query('plugin:browser',scoped)).plugins;
 assert.deepEqual(web.route.nativeTools,['browser_read']);assert(web.route.checked);assert.equal(web.status,'local');
 assert.equal((await query('plugin:browser',{sessionTools:[]})).plugins[0].status,'restricted');
 assert.equal((await query('plugin:browser')).plugins[0].route.checked,false);
 const x=(await read('spreadsheets:excel-live-control',scoped)).skills[0];assert.equal(x.route.mode,'host');
 const book=(await read('spreadsheets:spreadsheets',scoped)).skills[0];
 assert.deepEqual(book.route.nativeTools,['read_document']);assert.equal(book.route.guide,'dimension:work-office');
 assert((await read(book.route.guide)).skills[0].content.includes('read_document'));
 assert((await read(web.route.guide)).skills[0].content.includes('motionState'));
});
test('declared server resolves only to independently configured stdio with original tool restrictions',async()=>{
 const [plugin]=(await query('plugin:test@one',{sessionTools:['call_harness_mcp']})).plugins;
 const {route}=plugin;assert.equal(route.mode,'mcp');assert.deepEqual(route.mcpServers,['fixture']);
 assert.deepEqual(route.probe,{serverName:'fixture',action:'list_tools'});
 const mcp=arg=>run({op:'mcp.call',...route.probe,readOnly:true,...arg});
 const first=await mcp({});assert(first.ok&&first.nextCursor==='T2');assert.deepEqual(first.tools,[]);
 const tools=await mcp({cursor:first.nextCursor});assert(tools.ok&&tools.tools[0].name==='inspect');
 const observed=await mcp({action:'call_tool',toolName:'inspect',cursor:first.nextCursor});
 assert(observed.ok&&observed.result[0].text==='inspected');
 assert((await mcp({action:'call_tool',toolName:'change'})).configurationBlocked);
 assert(!(await mcp({serverName:'off'})).ok);
 const session=(await read('test:draft',{sessionTools:[]})).skills[0];
 assert(!session.route.probe&&!session.route.nativeTools.length);
});
test('newly disabled packages and replaced manifests invalidate previous results',async()=>{
 await put(path.join(home,'config.toml'),config.join('\n').replace('[plugins."test@one"]\nenabled=true','[plugins."test@one"]\nenabled=false'));
 assert.equal((await query('plugin:test@one')).totalPlugins,0);
 assert.equal((await read('codex:test/draft')).ok,false);
 await put(path.join(sheet,'.codex-plugin/plugin.json'),'{');
 assert.equal((await read('codex:spreadsheets')).ok,false);
});
