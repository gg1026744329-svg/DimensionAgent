import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, writeFile, link, symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL,fileURLToPath} from 'node:url';

const root=await mkdtemp(path.join(os.tmpdir(),'codex-skills-'));
const codex=path.join(root,'custom');
Object.assign(process.env,{HOME:root,USERPROFILE:root,LOCALAPPDATA:root,APPDATA:root,CODEX_HOME:codex});
const runtime=process.env.DIMENSION_TEST_RUNTIME||fileURLToPath(new URL('../runtime/',import.meta.url));
const {executeOneshotAction:run}=await import(pathToFileURL(path.join(runtime,'cross-harness-mcp.mjs')));
const local=path.join(codex,'skills'), cache=path.join(codex,'plugins','cache','curated');
async function skill(base,name,text='text',alias=name) {
  const dir=path.join(base,name); await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'SKILL.md'),'---\nname: '+alias+'\ndescription: 本地示例\n---\n'+text);
  return dir;
}
const notes=await skill(local,'handbook','测🐟试','handbook');
await skill(path.join(local,'.system'),'built-in');
await skill(path.join(root,'.agents','skills'),'user-defined');
const disabled=await skill(local,'disabled');
const disabledMd=await skill(local,'disabled-md');
const projectA=path.join(root,'工作目录 A'),projectB=path.join(root,'project-b');
const projectBase=(project,origin='.agents')=>path.join(project,origin,'skills');
const projectDisabled=await skill(projectBase(projectA),'off','not-available');
const disabledInline=await skill(projectBase(projectA),'inline-disabled','must-not-load');
await skill(path.join(cache,'handbook','1.9.0','skills'),'handbook','stale');
await skill(path.join(cache,'handbook','1.10.0','skills'),'handbook','latest');
await skill(path.join(cache,'unconfigured','2','skills'),'hidden');
await skill(path.join(cache,'off','9.1','skills'),'plugin-off');
await skill(path.join(root,'.claude','skills'),'handbook');
await writeFile(path.join(codex,'config.toml'),[
  'private_value = "private-marker"', '[plugins."handbook@curated"] # enabled plugin','enabled = true',
  '[plugins."off@curated"]','enabled=false',
  '[[skills.config]]','path='+JSON.stringify(disabled),'enabled = false # local',
  '[[skills.config]]',"path='"+path.join(disabledMd,'SKILL.md')+"'","enabled=false",
  '[[skills.config]]','path='+JSON.stringify(projectDisabled),'enabled=false',
  '[[skills.config]] # disabled project guide','path='+JSON.stringify(disabledInline)+' # absolute','enabled=false',
].join('\n'));
const rel=path.join(notes,'references');await mkdir(rel);
await writeFile(path.join(rel,'tips.md'),'前🐟后');
await writeFile(path.join(rel,'secret.txt'),'private-marker');
await writeFile(path.join(rel,'binary.txt'),Buffer.of(0,65));
await writeFile(path.join(rel,'large.txt'),'x'.repeat(524289));
await writeFile(path.join(rel,'bad.txt'),Buffer.of(0xfe,0xff,0xef));
await writeFile(path.join(root,'foreign.md'),'private-marker');
await link(path.join(root,'foreign.md'),path.join(rel,'linked.txt'));
const aliasDir=path.join(local,'linked-entry'); await mkdir(aliasDir);
await link(path.join(root,'foreign.md'),path.join(aliasDir,'SKILL.md'));
const outside=path.join(root,'outside');await mkdir(outside);
await writeFile(path.join(outside,'foreign.md'),'private-marker');
await symlink(outside,path.join(rel,'junction'),process.platform==='win32'?'junction':'dir');
const list=opts=>run({op:'arsenal.list',query:'codex:',...opts});
const read=opts=>run({op:'skill.read',skillId:'codex:handbook',...opts});

test('catalog respects enabled plugins, skill disables and sorted versions',async()=>{
  // A hard link to an unrelated file should never appear as an entry.
  const c=await list();assert(c.ok);assert(!JSON.stringify(c).includes('private-marker'));
  assert.deepEqual(c.skills.map(x=>x.skillId).sort(),['codex:built-in','codex:handbook','codex:handbook/handbook','codex:user-defined']);
  const plugin=c.skills.find(x=>x.plugin);assert(plugin.guideOnly);assert.equal(plugin.version,'1.10.0');
  const r=await read({skillId:plugin.skillId});assert(r.ok);assert(r.skills[0].content.endsWith('latest'));
  assert(r.skills[0].dependency.includes('guide'));
  assert.equal((await read({skillId:'handbook'})).ok,false);
  assert.equal((await read({skillId:'codex:hand'})).ok,false);
  assert.equal((await read({skillIds:['codex:handbook','fake']})).ok,false);
});
test('stable pages and input limits',async()=>{
  const one=await list({limit:2});const two=await list({offset:one.nextOffset,limit:2});
  assert.equal(one.nextOffset,2);assert.equal(two.nextOffset,null);
  assert.deepEqual((await list()).skills,one.skills.concat(two.skills));
  for(const opts of [{limit:0},{offset:-1},{limit:1.5},{limit:101}])assert.equal((await list(opts)).ok,false);
});
test('skill pages preserve Unicode, detect changes and never split characters',async()=>{
  const entry=(await read()).skills[0];
  assert(entry.resources.includes('references/tips.md'));
  assert(!entry.resources.some(f=>/secret|linked|junction|large/.test(f)));
  const req={resource:'references/tips.md',limit:1};
  let row=(await read(req)).skills[0], content=row.content;
  assert.equal(row.nextOffset,1);
  while(row.nextOffset!=null){
    row=(await read({...req,offset:row.nextOffset,sha256:row.sha256})).skills[0]; content+=row.content;
  }
  assert.equal(content,'前🐟后');
  assert.equal((await read({...req,offset:2})).ok,false);
  await writeFile(path.join(rel,'tips.md'),'新文件');
  assert.equal((await read({...req,sha256:row.sha256})).ok,false);
});
test('resource confinement, no linked, invalid, oversized or secret files',async()=>{
  const names=['../config.toml','references/../../foreign.md','references\\tips.md','references//tips.md',
    'references/secret.txt','references/linked.txt','references/binary.txt','references/bad.txt',
    'references/large.txt','references/junction/foreign.md','references/CON.txt','references/tips.md:other.txt',
    'C:/etc.txt','.env','/notes.md','scripts/.git/a.txt','references/password.txt','references/private_key.txt'];
  for(const resource of names){
    const r=await read({resource});assert(!r.ok,resource);assert(!JSON.stringify(r).includes('private-marker'));
  }
  for(const opts of [{limit:0},{limit:32769},{offset:-1},{offset:500000}])assert.equal((await read(opts)).ok,false);
});
test('builtin guides are addressable by exact ID',async()=>{
  for(const id of ['work-file-verification','work-visual-review','work-local-tools']){
    const item=await read({skillId:'dimension:'+id});assert(item.ok);assert(item.skills[0].content.includes(id));
  }
});
test('project references bind the directory and version, never shadow global guides',async()=>{
  const homes=[projectBase(projectA),projectBase(projectA,'.codex'),projectBase(projectB)];
  const dirs=await Promise.all(homes.map(base=>skill(base,'handbook','PROJECT_BODY_NOT_DESCRIPTION')));
  const noDesc=await skill(homes[0],'示例');
  await writeFile(path.join(noDesc,'SKILL.md'),'---\r\nname: 封面校验\r\n---\r\nBODY_MUST_NOT_APPEAR');
  const bare=await skill(homes[0],'bare');
  await writeFile(path.join(bare,'SKILL.md'),'BODY_MUST_NOT_APPEAR');
  const mistaken=await skill(homes[0],'bad');
  await writeFile(path.join(mistaken,'SKILL.md'),Buffer.of(0xff,0,1));
  await skill(path.join(homes[0],'.hidden'),'nested');
  await skill(path.join(homes[0],'wrapper'),'not-at-root');
  await symlink(notes,path.join(homes[0],'junction'),process.platform==='win32'?'junction':'dir');
  const hard=path.join(homes[0],'hard');await mkdir(hard);
  await link(path.join(root,'foreign.md'),path.join(hard,'SKILL.md'));
  const search=(projectRoot,query='project:')=>list({query,projectRoot});
  const first=await search(projectA),other=await search(projectB);
  assert(first.ok);assert.equal(first.totalSkills,4);assert.equal(other.totalSkills,1);
  assert.deepEqual(first.skills.map(s=>s.name).sort(),['bare','handbook','handbook','封面校验']);
  assert(!JSON.stringify(first).includes('BODY_'));assert(!JSON.stringify(first).includes('工作目录'));
  assert.equal((await search(projectA,'project:封面')).totalSkills,1);
  assert.equal((await search(projectA,'project:本地示例')).totalSkills,2);
  const picks=first.skills.filter(s=>s.name==='handbook');
  assert.deepEqual(picks.map(s=>s.origin),['.agents','.codex']);
  const skillId=picks[0].skillId;
  assert.match(skillId,/^project:handbook\/[a-f0-9]{16}$/);
  assert.equal(new Set([...picks,other.skills[0]].map(s=>s.skillId)).size,3);
  assert.deepEqual((await search(projectA)).skills,first.skills);
  assert.equal((await search(undefined)).totalSkills,0);
  assert.equal((await search('relative')).totalSkills,0);
  assert.equal((await search(path.parse(root).root)).totalSkills,0);
  const alias=path.join(root,'alias');
  await symlink(projectA,alias,process.platform==='win32'?'junction':'dir');
  assert.equal((await search(alias)).totalSkills,0);
  assert.equal((await search(root)).skills.some(s=>s.skillId===skillId),false);
  for(const opts of [{skillId},{skillId,projectRoot:projectB},{skillId:'project:handbook',projectRoot:projectA},
     {skillId:'project:handbook/0000000000000000',projectRoot:projectA}]){
    const denied=await read(opts);assert(!denied.ok);assert(!JSON.stringify(denied).includes('PROJECT_BODY'));
  }
  const ref=path.join(dirs[0],'references');await mkdir(ref);await writeFile(path.join(ref,'note.md'),'当前项目');
  const args={projectRoot:projectA,skillId};
  const entry=(await read(args)).skills[0];
  assert.equal(entry.sourceHarness,'project');assert(!entry.directory);
  assert(entry.content.endsWith('PROJECT_BODY_NOT_DESCRIPTION'));assert.match(entry.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(entry.resources,['references/note.md']);
  const resource={...args,resource:'references/note.md'};
  const note=(await read(resource)).skills[0];
  assert.equal(note.content,'当前项目');
  await writeFile(path.join(ref,'note.md'),'内容有更新');
  assert(!(await read({...resource,sha256:note.sha256})).ok);
  assert(!(await read({...args,resource:'../SKILL.md'})).ok);
  const global=await read({projectRoot:projectA,skillId:'codex:handbook'});
  assert(global.skills[0].content.endsWith('测🐟试'));
  assert(!(await list({projectRoot:projectA})).skills.some(s=>s.sourceHarness==='project'));
  await skill(homes[0],'handbook','NEW_BODY');
  assert(!(await read(args)).ok);assert(!(await read(resource)).ok);
  const current=(await search(projectA,'project:handbook')).skills[0];
  assert.notEqual(current.skillId,skillId);
  assert((await read({...args,skillId:current.skillId})).skills[0].content.endsWith('NEW_BODY'));
});
test('large resource indexes page independently of SKILL.md and Ruby text',async()=>{
  const fixture=await skill(local,'library');
  const scripts=path.join(fixture,'scripts','examples','ruby','model');
  await mkdir(scripts,{recursive:true});
  const names=Array.from({length:119},(_,i)=>'scripts/examples/ruby/model/sample-'+String(i).padStart(3,'0')+'.rb');
  for(const name of names)await writeFile(path.join(fixture,name),'raise "read only" # 🐟 '+name);
  await writeFile(path.join(scripts,'token.rb'),'private-marker');
  await link(path.join(root,'foreign.md'),path.join(scripts,'linked.rb'));
  const skillId='codex:library';
  const first=(await read({skillId,limit:5})).skills[0],files=[...first.resources];
  assert.equal(first.nextOffset,5);assert.equal(first.nextResourcePage.offset,56);
  assert.notEqual(first.nextResourcePage.sha256,first.sha256);
  const {resource,...implicit}=first.nextResourcePage;
  assert.equal(resource,'.');
  assert.deepEqual((await read(implicit)).skills,(await read(first.nextResourcePage)).skills);
  assert(!(await read({...implicit,resource:'SKILL.md'})).ok);
  assert(!(await read({...implicit,resource:names[0]})).ok);
  assert(!(await read({...implicit,offset:0})).ok);
  assert(!(await read({...implicit,offset:119})).ok);
  const stale=await read({...implicit,sha256:'0'.repeat(64)});
  assert(!stale.ok);assert.match(stale.error,/Skill changed/);
  assert(!(await read({...implicit,resource:null})).ok);
  assert(!(await read({...implicit,offset:1024})).ok);
  assert.equal((await read({skillId,offset:first.nextOffset,sha256:first.sha256})).skills[0].resource,'SKILL.md');
  let cursor=first.nextResourcePage;
  for(let i=0;cursor;i++){
    assert(i<3);
    const response=await read(cursor);
    assert(response.ok);assert(!JSON.stringify(response).includes('private-marker'));
    const page=response.skills[0];
    assert.equal(page.totalResources,119);
    assert.equal(page.sha256,cursor.sha256);assert.equal(page.offset,files.length);
    assert.equal(page.resourcesTruncated,!!page.nextResourcePage);
    files.push(...page.resources);cursor=page.nextResourcePage;
  }
  assert.deepEqual(files,names);
  const ruby=await read({skillId,resource:files.at(-1)});
  assert.equal(ruby.skills[0].content,'raise "read only" # 🐟 '+names.at(-1));
  for(const resource of ['scripts/examples/ruby/model/token.rb','scripts/examples/ruby/model/linked.rb','../','./','..'])
    assert(!(await read({skillId,resource})).ok);
  assert(!(await read({...first.nextResourcePage,offset:999})).ok);
  await writeFile(path.join(scripts,'new.rb'),'updated');
  assert(!(await read(first.nextResourcePage)).ok);
  assert(!(await read(implicit)).ok);
  const fresh=await read({skillId,resource:'.',offset:0,limit:2});
  assert.equal(fresh.skills[0].nextOffset,2);
  assert.notEqual(fresh.skills[0].sha256,first.nextResourcePage.sha256);
});
