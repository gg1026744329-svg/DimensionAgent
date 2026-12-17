// Local, read-only adapters for Codex skill folders. Never load JavaScript from
// the inventory, start a service, or copy a host's configuration into a prompt.
import path from 'node:path';
import os from 'node:os';
import {lstat, open, readdir, realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const user = os.homedir();
const home = process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME) ?
  path.resolve(process.env.CODEX_HOME) : path.join(user,'.codex');
const label = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
const inside = (base,p) => {
  const rel=path.relative(base,p);
  return rel && !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);
};
async function folder(file) {
  const st=await lstat(file).catch(()=>null);
  return !!st && st.isDirectory() && !st.isSymbolicLink();
}
async function directories(file) {
  if (!await folder(file)) return [];
  const items=await readdir(file,{withFileTypes:true}).catch(()=>[]);
  return items.filter(i=>i.isDirectory()&&!i.isSymbolicLink()&&label.test(i.name)).map(i=>i.name).sort();
}
// Read the same local configuration for both skills and MCP. TOML supports
// quoted names, inline tables, multiline arrays and comments inside arrays.
// Never include the parse exception or config contents in a tool response.
export async function localCodexConfig() {
  if(!await folder(home))return {};
  const file=path.join(home,'config.toml');
  const st=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
  if(!st)return {};
  const invalid=()=>Error('Codex settings unavailable. Cannot check which tools and skills are enabled.');
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>1024*1024)throw invalid();
  const input=await open(file,'r');
  try {
    const current=await input.stat();
    if(st.ino!==current.ino||st.dev!==current.dev||current.nlink!==1||current.size>1024*1024)throw invalid();
    const bytes=await input.readFile();
    if(bytes.length>1024*1024)throw invalid();
    const {parse}=await import('smol-toml');
    const {plugins,skills,mcp_servers}=parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes),
      {unsafeKeyBehaviour:'throw',maxDepth:64});
    return {plugins,skills,mcp_servers};
  }catch{throw invalid();}
  finally{await input.close();}
}
async function config(){
  const settings=await localCodexConfig();
  const plugins=new Map(),disabled=new Set();
  for(const [id,plugin] of Object.entries(settings.plugins||{})){
    if(typeof plugin?.enabled==='boolean')plugins.set(id.toLowerCase(),plugin.enabled);
  }
  const entries=settings.skills?.config??[];
  if(!Array.isArray(entries))throw Error('Invalid skills.config in local Codex settings.');
  for(const item of entries){
    if(item?.enabled===false&&typeof item.path==='string'&&path.isAbsolute(item.path))
      disabled.add(path.resolve(item.path).toLowerCase());
  }
  return {plugins,disabled};
}

export async function codexRoots() {
  const {plugins,disabled}=await config();
  const roots=[];
  if(await folder(home))roots.push({base:path.join(home,'skills'),source:'codex',disabled});
  const agents=path.join(user,'.agents');
  if(await folder(agents))roots.push({base:path.join(agents,'skills'),source:'codex',origin:'agents',disabled});
  // A cached old or disabled bundle must not silently replace an active one.
  if(!await folder(path.join(home,'plugins')))return roots;
  const cache=path.join(home,'plugins','cache');
  for(const provider of await directories(cache)){
    const group=path.join(cache,provider);
    for(const plugin of await directories(group)){
      if(!plugins.get((plugin+'@'+provider).toLowerCase()))continue;
      const dir=path.join(group,plugin);
      const versions=(await directories(dir)).filter(s=>/^\d+(?:\.\d+)*(?:[-+][\w.-]+)?$/.test(s))
        .sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
      for(const version of versions){
        const base=path.join(dir,version,'skills');
        if(!await folder(base))continue;
        roots.push({base,source:'codex',plugin,version,origin:'plugin',disabled});
        break;
      }
    }
  }
  return roots;
}

// Project guides are separate from user-installed skills. A repository cannot
// shadow codex: or dimension: entries. Never walk parents, linked roots or a
// provider-selected directory. The native host supplies the bound project.
export async function projectSkillRoots(project) {
  if (typeof project!=='string' || !path.isAbsolute(project) || /^[\\/]{2}/.test(project)) return [];
  const root=path.resolve(project);
  if (root===path.parse(root).root || !await folder(root) || path.relative(root,await realpath(root))) return [];
  const {disabled}=await config();
  const roots=[];
  for (const origin of ['.agents','.codex']) {
    const parent=path.join(root,origin), base=path.join(parent,'skills');
    if (!await folder(parent) || !await folder(base) || path.relative(base,await realpath(base))) continue;
    roots.push({base,source:'project',origin,disabled,depth:0});
  }
  return roots;
}

// Include the package location and entry bytes so an old draft cannot silently
// resolve a same-name skill in another checkout or a newly replaced SKILL.md.
export function projectSkillVersion(dir,bytes) {
  const abs=path.resolve(dir);
  return createHash('sha256').update(process.platform==='win32'?abs.toLowerCase():abs)
    .update('\0').update(bytes).digest('hex').slice(0,16);
}

// Only expose text resources inside the selected package. Binary media remain
// usable through an authorized local workflow but never leak into model input.
const supported=/\.(?:md|mdx|txt|rst|csv|tsv|json|jsonc|yaml|yml|xml|toml|py|ps1|js|cjs|mjs|ts|jsx|tsx|css|html|sh|lua|rb|rs|cpp|h|hpp|sql|svg)$/i;
const resourceFolder=/^(scripts|references|docs|assets|examples|templates|resources|agents)$/i;
const part=s=>s&&s.length<=168&&!s.startsWith('.')&&!/[<>:"/\\|?*\x00-\x1f]/.test(s)&&
  !/[ .]$/.test(s)&&!/(?:^|[-_. ])(?:secret|secrets|token|tokens|credentials?|password|passwords|auth|apikey|api[-_]key|private[-_]key|node_modules|__pycache__)(?:[-_. ]|$)/i.test(s)&&
  !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s);

// Keep the first tool receipt short. For a large package return the next
// read_harness_skill arguments, pinned to the ordered directory listing.
// The directory digest and each individual file digest are independent.
async function inventory(skill,offset=0,limit=56,expected,implicit=false){
  const names=[]; let scanned=0,limited=false;
  const bundled=skill.sourceHarness==='dimension';
  async function walk(dir,prefix,depth){
    const entries=await readdir(dir,{withFileTypes:true}).catch(()=>[]);
    for(const item of entries.sort((a,b)=>a.name.localeCompare(b.name,'en'))){
      if(scanned++>=1024){limited=true;return;}
      if(!part(item.name)||item.isSymbolicLink()||prefix.length+item.name.length>480)continue;
      const file=path.join(dir,item.name);
      if(item.isDirectory() && depth<6){
        if(depth>0 || resourceFolder.test(item.name))
          await walk(file,prefix+item.name+'/',depth+1);
        if(limited)return;
      }else if(item.isFile() && supported.test(item.name) && item.name.toLowerCase()!=='skill.md'){
        const st=await lstat(file).catch(()=>null);
        if(st && st.isFile() && (bundled || st.nlink===1) && st.size<=512*1024)names.push(prefix+item.name);
      }
    }
  }
  await walk(skill.directory,'',0);
  const sha256=createHash('sha256').update(JSON.stringify([skill.skillId,names,limited])).digest('hex');
  if(implicit && (expected!==sha256 || offset>=names.length))return null;
  if(expected!=null && expected!==sha256)throw Error('Skill resource list changed. Read the first page again.');
  if(offset>names.length)throw Error('Use the offset in nextResourcePage.');
  let end=offset,bytes=0;
  while(end<names.length && end-offset<Math.min(56,limit)){
    bytes+=Buffer.byteLength(names[end])+4;
    if(bytes>8192)break;
    end++;
  }
  const nextOffset=end<names.length?end:null;
  const fields={resources:names.slice(offset,end),resourcesTruncated:nextOffset!==null||limited};
  if(nextOffset!==null)fields.nextResourcePage={skillId:skill.skillId,resource:'.',offset:nextOffset,sha256};
  if(limited)fields.resourceScanLimited=true;
  return {fields,sha256,nextOffset,totalResources:names.length};
}
export async function skillPage(skill,request){
  const resource=request.resource??'SKILL.md', offset=request.offset??0, limit=request.limit??16000;
  // "." is a virtual, read-only index, never a filesystem path argument.
  const listing=resource==='.';
  if(typeof resource!=='string'||!resource||resource.length>480||(!listing&&!supported.test(resource))||
     !Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>32768)
    throw Error('Invalid skill resource or page. Use a relative text path and optional offset/limit (1–32768).');
  const base=skill.directory;
  if(!await folder(base))throw Error('Skill is no longer available.');
  if(skill.sourceHarness==='project' && path.relative(base,await realpath(base)))
    throw Error('Project skill directory changed. Select the skill again.');
  if(listing){
    const {fields,sha256,nextOffset,totalResources}=await inventory(skill,offset,limit,request.sha256);
    return {resource,offset,sha256,nextOffset,totalResources,...fields};
  }
  const parts=resource.split('/'),entry=resource==='SKILL.md';
  if(parts.length>7||!parts.every(part) || (parts.length>1&&!resourceFolder.test(parts[0])))
    throw Error('Invalid skill-relative resource.');
  // Bundled resources can be shared by immutable local releases. A user
  // skill must never expose a different file through a hard link.
  const bundled=skill.sourceHarness==='dimension';
  const root=await realpath(base);
  let file=base;
  for(let i=0;i<parts.length;i++){
    file=path.join(file,parts[i]);
    const st=await lstat(file).catch(()=>null);
    if(!st||st.isSymbolicLink()||(i<parts.length-1?!st.isDirectory():!st.isFile()||st.size>512*1024||(!bundled&&st.nlink!==1)))
      throw Error('Skill resource missing, linked, or too large.');
  }
  if(!inside(root,await realpath(file)))throw Error('Invalid skill-relative resource.');
  const handle=await open(file,'r');
  let bytes;
  try {
    const st=await handle.stat(), current=await lstat(file);
    if(!st.isFile()||st.size>512*1024||(!bundled&&st.nlink!==1)||st.ino!==current.ino||st.dev!==current.dev||
        current.isSymbolicLink()||!inside(root,await realpath(file)))throw Error('Skill file changed. Read it again.');
    bytes=await handle.readFile();
  } finally {await handle.close();}
  if(bytes.includes(0)||bytes.length>512*1024)throw Error('Unsupported skill text.');
  if(entry && skill.sourceHarness==='project' && projectSkillVersion(base,bytes)!==skill.version)
    throw Error('Project skill changed. Select the skill again.');
  const digest=createHash('sha256').update(bytes).digest('hex');
  if(request.sha256!=null && request.sha256!==digest){
    // The guide and its reference index have separate cursors. Some clients
    // copy the index digest and offset but omit the virtual resource ".".
    // Only the exact, current index for this skill can disambiguate that case.
    // An explicit file request or a stale version must never switch targets.
    if(!Object.hasOwn(request,'resource') && offset>0 && offset<1024 &&
       typeof request.sha256==='string' && /^[a-f0-9]{64}$/.test(request.sha256)){
      const page=await inventory(skill,offset,limit,request.sha256,true);
      if(page)
        return {resource:'.',offset,sha256:page.sha256,nextOffset:page.nextOffset,
          totalResources:page.totalResources,...page.fields};
    }
    throw Error('Skill changed. Read again from offset 0.');
  }
  const content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(offset>content.length||/[\uDC00-\uDFFF]/.test(content.charAt(offset)))throw Error('Use nextOffset from the previous page.');
  let end=Math.min(content.length,offset+limit);
  if(/[\uDC00-\uDFFF]/.test(content.charAt(end)))end+=end-offset===1?1:-1;
  const page={resource,content:content.slice(offset,end),sha256:digest,offset,
              nextOffset:end<content.length?end:null,totalChars:content.length};
  if(entry && offset===0)Object.assign(page,(await inventory(skill)).fields);
  if(skill.plugin)Object.assign(page,{plugin:skill.plugin,version:skill.version,
    dependency:'Local guide only. Check required tools and service access with the current client before use.'});
  return page;
}
