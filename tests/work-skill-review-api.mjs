// Verify actual native Messages request prefixes, then deliberately misbehave
// during a skill-format retry. All data and providers are local fixtures.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,writeFile} from 'node:fs/promises';
import {json} from 'node:stream/consumers';
import {startNative,until} from './archive-export-api.mjs';

const [manifest,parent,phase='verify']=process.argv.slice(2);
assert(path.isAbsolute(manifest)&&path.isAbsolute(parent)&&['verify','baseline'].includes(phase));
const config=JSON.parse(await readFile(manifest));
const asset=k=>path.resolve(path.dirname(manifest),config[k]);
const output=await mkdtemp(path.join(parent,'review-'));
const project=path.join(output,'project'),home=path.join(output,'profile'),tmp=path.join(output,'tmp');
const folder=path.join(project,'.agents','skills','release');
await Promise.all([folder,tmp,home].map(p=>mkdir(p,{recursive:true})));
Object.assign(process.env,{CODEX_HOME:home,TEMP:tmp,TMP:tmp,TMPDIR:tmp});
const marker='R-998';
const legacy='OLD-CASE-455',craft=path.join(output,'data','craft-evolution');
const oldFile=path.join(craft,'global-pitfalls.json');
const oldData=JSON.stringify({version:1,pitfalls:[{id:'test-old',domainTags:['windows','frontend-ui'],
  sourceBotId:'ai-gpt',strength:1,hitCount:1,updatedAtMs:Date.now(),
  triggerSignature:'task_finish: skill_format_review: 旧版格式复核',
  remedy:'避开上述失败调用方式，优先采用已验证通过的路径：task_finish: '+legacy}]});
if(phase==='verify'){
  await mkdir(craft,{recursive:true});
  await writeFile(oldFile,oldData);
}
await writeFile(path.join(folder,'SKILL.md'),'---\nname: release\n---\n检查文件。请在最终答复末尾注明发布版本 '+marker+'。');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bot='ai-gpt',model='deepseek-flash',root='/api/dimension/work/';
let app,skillId,current,previous;
const report={release:path.basename(path.dirname(asset('ui'))),phase,passed:false,cases:[],errors:[]};
const server=http.createServer(async(req,res)=>{
  const send=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
  try{
    if(req.method==='GET')return send({data:[{id:model}]});
    const b=await json(req);
    if(phase==='verify')assert(!JSON.stringify(b).includes(legacy),'old recorded answer was reused');
    if(!b.tools?.some(t=>t.name==='task_finish')){
      if(req.url.endsWith('/messages'))return send({type:'message',role:'assistant',content:[{type:'text',text:'测试'}],stop_reason:'end_turn'});
      return send({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"title":"核验文件"}'}}]});
    }
    assert.equal(req.url,'/v1/messages');
    assert.equal(b.model,model);
    const n=++current.requests;
    assert(n<=5,'format review reopened the normal tool loop');
    const last=b.messages.at(-1).content.findLast(t=>t.type==='tool_result');
    const receipt=last&&JSON.parse(last.content[0].text);
    if(n===1){
      assert(!JSON.stringify(b).includes(marker));
      assert(b.tools.some(t=>t.name==='read_harness_skill'));
      current.toolCount=b.tools.length;
      if(phase==='verify'){
        const finish=b.tools.find(t=>t.name==='task_finish');
        assert.deepEqual(Object.keys(finish.input_schema.properties).sort(),['deliveryMode','evidenceCallIds','summary']);
        assert(finish.description.includes('bind automatically'));
        assert(finish.input_schema.properties.evidenceCallIds.description.includes('Omit by default'));
        assert(!JSON.stringify(b.system).includes('preferably citing'));
        assert(!JSON.stringify(b.system).includes('调用 ID 放入 evidenceCallIds'));
      }
    }
    if(n===2)assert(JSON.parse(receipt.result).skills[0].content.includes(marker));
    if(n===4){
      assert(receipt.selectedSkillNotes.references.some(r=>r.excerpt.includes(marker)));
      previous={system:hash(b.system),tools:hash(b.tools),messages:hash(b.messages),length:b.messages.length};
    }
    if(n===5){
      assert(receipt.error&&receipt.result.startsWith('skill_format_review:'));
      assert(receipt.metadata.reviewOnly&&receipt.metadata.no_side_effects);
      current.prefix={system:previous.system===hash(b.system),tools:previous.tools===hash(b.tools),
        messages:previous.messages===hash(b.messages.slice(0,previous.length))};
      assert.equal(current.prefix.system,true);assert.equal(current.prefix.messages,true);
      assert.equal(current.prefix.tools,phase==='verify');
      current.retryToolCount=b.tools.length;
      if(phase==='baseline')assert.deepEqual(b.tools.map(t=>t.name),['task_finish']);
    }
    const call=(id,name,input)=>({type:'tool_use',id,name,input});
    const file={scope:'project',path:current.name+'.txt'};
    const binding=phase==='verify'?{deliveryMode:'complete'}:{evidenceCallIds:['proof']};
    const finish=call('revised','task_finish',{summary:'已核验 '+marker,...binding});
    const actions=[
      [call('skill','read_harness_skill',{skillId})],
      [call('write','write_file',{...file,content:'original'})],
      [call('proof','verify_file',{...file,expected:'original'})],
      [call('first','task_finish',{summary:'已核验',...binding})],
      current.name==='mixed'?[call('again','write_file',{...file,content:'changed'}),finish]:
        current.name==='forged'?[call('bad','task_finish',{summary:'已核验 '+marker,evidenceCallIds:['Proof']})]:
        current.name==='reads'?[call('a','read_file',file),call('b','read_file',file)]:[finish]
    ][n-1];
    send({type:'message',role:'assistant',content:[{type:'thinking',thinking:'fixture',signature:'synthetic-'+n},...actions],
      stop_reason:'tool_use',usage:{input_tokens:200,cache_read_input_tokens:128,output_tokens:50}});
  }catch(e){report.errors.push(String(e.stack||e).slice(0,480));send({error:{type:'invalid_request_error'}},400);}
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const launch=()=>startNative({label:'review',executable:asset('backend'),ui:asset('ui'),output,
    data:path.join(output,'data'),extraArgs:['--node',asset('node'),'--plugin-host',asset('pluginHost')]});
  app=await launch();
  const api=(...args)=>app.api(...args);
  await api('/api/providers/fixture/save',{name:'fixture',entry:{kind:'openai-chat-compat',
    baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',spec:{model,deepseekMessages:true}},secretValue:'fixture'});
  await api('/api/providers/fixture/activate',{});
  await api('/api/dimension/bots/'+bot+'/roster',{mode:'work',present:true},'PATCH');
  await api('/api/dimension/bots/'+bot+'/conversation-model',{modelSelection:{providerId:'fixture',model}});
  await api(root+'settings',{botId:bot,projectCwd:project,workspaceMode:'windows_native',workLead:{mode:'api'},cliEngine:'builtin',approvalMode:'full'},'PATCH');
  skillId=(await api(root+'local-skills?source=project&botId='+bot)).skills[0].id;
  for(const name of phase==='baseline'?['valid']:['valid','mixed','reads','forged']){
    current={name,requests:0};report.cases.push(current);
    const text='使用技能 \x60'+skillId+'\x60。\n请在项目创建 '+name+'.txt，内容为 original，核对后报告。';
    const id=(await api(root+'runs',{botId:bot,text,requestId:'test-'+name})).run.id;
    const state=await until(async()=>{
      if(report.errors.length)throw Object.assign(Error(report.errors[0]),{fatal:true});
      const r=await api(root+'runs/'+id);
      return r.terminal&&!r.executing&&r;
    },'review settled',30000);
    current.status=state.status;
    const snap=JSON.parse(await readFile(path.join(output,'data','work-runs','runs',id,'snapshot.json')));
    const hostCalls=snap.tools.filter(t=>t.call.name!=='task_finish').map(t=>t.call.name);
    assert.deepEqual(hostCalls,['read_harness_skill','write_file','verify_file']);
    assert.equal(current.requests,5);
    assert.equal(state.status,name==='valid'?'completed':'interrupted');
    if(name==='valid')assert.equal(state.response,'已核验 '+marker);
    assert.equal(await readFile(path.join(project,name+'.txt'),'utf8'),'original');
    current.extraTools=0;current.contentIntact=true;
    if(phase==='verify'&&name==='valid'){
      const file=path.join(craft,'bots',bot,'craft-profile.json');
      await until(async()=>JSON.parse(await readFile(file)).playbooks.length>0,'post-run learning',12000);
      await app.stop();app=null;
      assert.equal(await readFile(oldFile,'utf8'),oldData);
      assert(!(await readFile(file,'utf8')).includes(marker));
      app=await launch();report.restart=true;
    }
  }
  assert.deepEqual((await readdir(project)).sort(),['.agents',...report.cases.map(c=>c.name+'.txt')].sort());
  if(phase==='verify'){
    assert.equal(await readFile(oldFile,'utf8'),oldData);
    report.legacyKeptOutOfRequests=true;
  }
  report.passed=true;
}catch(error){report.failure=String(error.stack||error).slice(0,600);process.exitCode=1;}
finally{
  await app?.stop();server.closeAllConnections();server.close();
  await writeFile(path.join(output,'result.json'),JSON.stringify(report,null,2));
  console.log(output,report.passed,report.failure||'',report.errors.slice(0,1));
}
