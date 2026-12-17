import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { startBrowser } from './native-browser-fixture.mjs';

const ui = path.resolve(process.argv[2] || 'ui');
const output = path.resolve(process.argv[3]);
await mkdir(output, { recursive: true });
const server = http.createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice('/dimension-ui/'.length);
    if (!name) { res.setHeader('Content-Type','text/html; charset=utf-8'); res.end('<div id="app" class="is-work-shell"><div id="host"></div><textarea id="composerInput"></textarea><div id="clientSettings"></div></div>'); return; }
    const file = path.resolve(ui, name);
    if (!file.startsWith(ui + path.sep)) throw Error('path');
    const type = { '.js':'text/javascript', '.css':'text/css', '.webp':'image/webp', '.png':'image/png' };
    res.setHeader('Content-Type',type[path.extname(file)] || 'application/octet-stream'); res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const browsers = { output, processes: [] };
let browser;
try {
  browser = await startBrowser(browsers, 'http://127.0.0.1:'+server.address().port);
  if(process.argv[4]?.startsWith('preview')) {
    const {testPreview}=await import('./work-pet-editing.mjs');
    await testPreview(browser,output,process.argv[4]);
  } else if(process.argv[4]==='windows') {
    const {testReviewWindows}=await import('./work-pet-windows.mjs');
    await testReviewWindows(browser,output);
  } else if(process.argv[4]==='editing') {
    const {testReviewEditing}=await import('./work-pet-editing.mjs');
    await testReviewEditing(browser,output);
  } else if(process.argv[4]) {
    const {testPetEdges}=await import('./work-pet-edges.mjs');
    await testPetEdges(browser,output,process.argv[4]);
  } else {
  const result = await browser.evaluate(`(async () => {
    const { createWorkPetCompanion } = await import('/dimension-ui/work-pet-companion.js');
    const settings = await import('/dimension-ui/client-settings-ui.js');
    const link = document.createElement('link'); link.rel='stylesheet'; link.href='/dimension-ui/work-pet-companion.css'; document.head.append(link);
    const checks=[]; function check(v, label) { if (!v) throw Error(label); checks.push(label); }
    const {petRequestError} = await import('/dimension-ui/work-pet-review.js');
    check(petRequestError(Error('HTTP 502 模型在给出完整解读前已用完输出额度。'),'').includes('输出额度'),'解读截断时准确显示原因');
    const wait = ms => new Promise(r => setTimeout(r,ms));
    let run='A', bot='ai-claude', delayReply=null, explain=0, draftRequest=null;
    let finishStatus, queriedRun, savedStatus, explainUrl;
    const q = sel => document.querySelector(sel), field=q('#composerInput');
    const keys=['claude','gemini','deepseek','grok','gpt','glm','kimi','qwen'];
    const bots=keys.map(k=>({ id:'ai-'+k,name:k }));
    const pet=createWorkPetCompanion({hostEl:q('#host'),getRunId:()=>run,getComposerScope:()=>run,getBots:()=>bots,getActiveBotId:()=>bot,
      onDraftPrompt: text=>{field.value=text;field.dispatchEvent(new Event('input',{bubbles:true}));},
      apiFetch: async (url, opts) => {
        if (url.endsWith('/side-chat/message')) {
          queriedRun=url;
          await new Promise(resolve=>{finishStatus=resolve;});
          savedStatus={role:'assistant',text:'A 的第三页核对好了。'};
          return {messages:[savedStatus]};
        }
        if (url.endsWith('/explain')) { explain++; explainUrl=url; const body=JSON.parse(opts.body); if(delayReply) await new Promise(r=>delayReply=r);
          return {runId:url.split('/runs/')[1].split('/')[0],callId:body.callId,text:'程序已经完成这次检查。'}; }
        if (url.endsWith('/draft-prompt')) {
          draftRequest=JSON.parse(opts.body);
          return {prompt:'按保留的两条要求拟稿'};
        }
        return {messages:url.includes('/A/') && savedStatus ? [savedStatus] : url.includes('/A/') ? [
          {role:'user',text:'第一句。保留用户原句。最后一句。'},
          {role:'assistant',text:'说明。保留助理原句。结束。'}
        ] : []};
      }});
    pet.setRunId('A'); pet.renderPets(bots);
    const sizes=[];
    for (const k of keys) {
      pet.setBotId('ai-'+k,{persist:false});
      settings.writeClientSettings({petQuality:'original',motion:'full'});
      const canvas=q('.wpet-detail-canvas');
      for(let t=0; t<150 && (!q('.has-detail-atlas') || canvas.width!==320); t++) await wait(16);
      check(canvas.width===320 && canvas.height===400 && !!q('.has-detail-atlas'),k+' 原画 320×400');
      const raw = canvas.getContext('2d').getImageData(0,0,320,400).data;
      check(raw.some((c,i)=>i%4===3 && c>200) && raw[3]===0,k+' 透明底和有效前景');
      sizes.push(canvas.getBoundingClientRect().width);
      settings.writeClientSettings({petQuality:'medium'}); check(canvas.width===128 && canvas.height===160,k+' 中档 128×160');
      settings.writeClientSettings({petQuality:'pixel'}); check(!q('.has-detail-atlas'),k+' 像素原帧');
    }
    const active=pet.playPromptAnimation('归属 A 的草稿');
    await wait(35); settings.writeClientSettings({petQuality:'medium'});
    check(!!q('.is-prompt-writing'),'举纸期间切档');
    run='B'; pet.setRunId(run); await active;
    check(field.value==='' && q('.wpet-draft-tray').hidden,'A 到 B 不串框');
    run='A'; pet.setRunId(run); check(!q('.wpet-draft-tray').hidden,'返回 A 可插入');
    field.value='我先写的'; field.dispatchEvent(new Event('input',{bubbles:true})); field.setSelectionRange(4,4);
    q('.wpet-draft-insert').click(); check(field.value.includes('我先写的') && field.value.includes('归属 A 的草稿'),'显式插入保留原文');
    field.value=''; field.dispatchEvent(new Event('input',{bubbles:true})); const pending=pet.playPromptAnimation('新草稿');
    field.value='继续打的字';field.dispatchEvent(new Event('input',{bubbles:true})); await pending;
    check(field.value==='继续打的字' && !q('.wpet-draft-tray').hidden,'动画期间键入受保护');
    q('.wpet-draft-remove').click();
    for (const lock of ['disabled','readOnly']) {
      field.value=''; field.dispatchEvent(new Event('input',{bubbles:true}));
      const delivery=pet.playPromptAnimation('等输入框恢复后再插入');
      field[lock]=true;
      await delivery;
      const button=q('.wpet-draft-insert');
      check(field[lock] && field.value==='' && button?.disabled,lock+' 期间保留草稿并尊重输入框状态');
      button.click();
      check(field.value==='' && !q('.wpet-draft-tray').hidden,lock+' 期间无法误插入');
      field[lock]=false; await wait(0);
      check(!button.disabled,lock+' 解除后可插入');
      button.click();
      check(field.value==='等输入框恢复后再插入' && q('.wpet-draft-tray').hidden,lock+' 解除后只插入一次');
    }
    function complete(id, sequence, completedAt = Date.now()) {window.dispatchEvent(new CustomEvent('dimension:cli-reply-complete',{detail:{run,id,sequence,completedAt}}));}
    complete('cli-input-1');check(!q('.wpet-review-bar').hidden && explain===0 && !!q('.is-presenting-translation'),'翻译键可用并抱肩');
    q('.wpet-item').click(); await wait(50); check(explain===0,'点角色只打开旁聊');
    q('.wpet-translate').click(); await wait(15);q('.wpet-translate').click(); await wait(15);
    const bubble=q('.wpet-translation-bubble'), key=q('.wpet-translate');
    check(bubble.hidden && key.getAttribute('aria-expanded')==='false' && !q('.wpet-review-bar').hidden,'再点翻译仅收起气泡');
    key.click();
    check(explain===1 && !bubble.hidden && bubble.textContent.includes('完成'),'同一输出复用解释');
    bubble.focus(); bubble.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(bubble.hidden && document.activeElement===key,'Esc 收起气泡并返回翻译键');
    await wait(5050); check(!q('.is-presenting-translation') && !q('.wpet-review-bar').hidden,'五秒恢复且按钮常驻');
    complete('cli-input-2'); delayReply=true; q('.wpet-translate').click();
    run='B';pet.setRunId('B');delayReply();await wait(10);check(q('.wpet-translation-bubble').hidden,'迟到解释已丢弃');
    complete('cli-input-3');q('.wpet-translate-close').click();complete('cli-input-4');check(q('.wpet-review-bar').hidden,'关闭后本会话持续收起');
    run='A'; pet.setRunId(run); pet.open();
    for(let i=0;i<100 && !q('.wpet-msg-group.is-assistant .wpet-pin-action');i++) await wait(20);
    const pinValues=()=>Array.from(document.querySelectorAll('.wpet-pin-text'),el=>el.value);
    function pinQuote(role, quote) {
      const group=q('.wpet-msg-group.is-'+role), bubble=group.querySelector('.wpet-bubble');
      const walker=document.createTreeWalker(bubble,NodeFilter.SHOW_TEXT);
      let node;
      while ((node=walker.nextNode())) {
        const start=node.data.indexOf(quote);
        if(start<0) continue;
        const range=document.createRange();range.setStart(node,start);range.setEnd(node,start+quote.length);
        const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
        const pin=group.querySelector('.wpet-pin-action');
        pin.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
        selection.removeAllRanges();pin.click();return;
      }
      throw Error('Missing quote '+quote);
    }
    pinQuote('user','保留用户原句。');check(pinValues()[0]==='保留用户原句。','选中用户原句可保留');
    pinQuote('assistant','保留助理原句。');check(pinValues()[1]==='保留助理原句。','选中助理原句可保留');
    const firstPin=q('.wpet-pin-text');firstPin.value='修改后的要求';firstPin.dispatchEvent(new Event('change'));
    check(pinValues()[0]==='修改后的要求','已保留要求可修改');
    q('.wpet-msg-group.is-assistant .wpet-draft-arrow-btn').click();
    for(let i=0;i<50 && !draftRequest;i++) await wait(10);
    check(draftRequest?.runId==='A' && draftRequest.requirements.join('|')==='修改后的要求|保留助理原句。','拟稿请求携带本任务已修订的要求');
    run='B';pet.setRunId(run);check(!pinValues().length,'切换任务隔离已保留的要求');
    run='A';pet.setRunId(run);check(pinValues().length===2,'返回原任务恢复要求');
    q('.wpet-pin-remove').click();check(pinValues().length===1 && pinValues()[0]==='保留助理原句。','撤回只移除选中的要求');
    const question=q('.wpet-input');question.value='刚才做到哪儿了？';question.dispatchEvent(new Event('input',{bubbles:true}));
    q('.wpet-send-btn').click();
    for(let i=0;i<50 && !finishStatus;i++)await wait(10);
    check(queriedRun==='/api/dimension/work/runs/A/side-chat/message','点桌宠发送会查询当前主会话');
    complete('cli-before-refresh');
    run='B';pet.setRunId(run);finishStatus();await wait(20);
    check(!q('.wpet-review-bar').hidden,'切到其他消息区保留翻译入口');
    pet.refreshReview();
    check(!q('.wpet-review-bar').hidden,'消息区刷新保留翻译入口');
    window.dispatchEvent(new CustomEvent('dimension:work-task-started',{detail:{submittedAt:Date.now()}}));
    check(q('.wpet-review-bar').hidden,'新任务开始后清除旧翻译入口');
    complete('cli-input-2');
    check(!q('.wpet-review-bar').hidden,'新任务完成可显示翻译');
    q('.wpet-translate-close').click();pet.refreshReview();complete('cli-input-2');
    check(q('.wpet-review-bar').hidden,'手动关闭后旧结果重放不恢复入口');
    window.dispatchEvent(new CustomEvent('dimension:work-task-started',{detail:{submittedAt:Date.now()}}));
    complete('cli-input-3');
    check(!q('.wpet-review-bar').hidden,'下一项任务完成恢复翻译入口');
    check(!q('#host').textContent.includes('A 的第三页核对好了。'),'迟到的进度答复不会串到 B');
    run='A';pet.setRunId(run);
    for(let i=0;i<50 && !q('#host').textContent.includes('A 的第三页核对好了。');i++)await wait(10);
    check(q('#host').textContent.includes('A 的第三页核对好了。'),'回到 A 可看到对应的监工答复');
    check(q('.wpet-translate').textContent==='翻译上次任务','切换会话时显示翻译来源');
    delayReply=null;
    q('.wpet-translate').click();await wait(20);
    check(explainUrl==='/api/dimension/work/runs/B/side-chat/explain' && q('.wpet-translation-bubble').textContent.includes('完成'),'在 A 点击上次任务只解读 B 的输出');
    complete('older-result',50);q('.wpet-translate').click();await wait(20);
    complete('latest-result',75);q('.wpet-translate').click();await wait(20);
    complete('older-result',50);
    const latest=JSON.parse(localStorage.getItem('dimension.workPet.review.v1')).translation;
    check(latest.id==='latest-result' && Object.keys(latest.cache).join()==='latest-result','历史事件重放不替换最新解释，缓存仅保留当前输出');
    check(q('.wpet-translate').textContent==='翻译','回到输出所属任务后使用当前任务按钮');
    settings.writeClientSettings({petQuality:'original'});pet.destroy(); return checks;
  })()`);
  assert(Array.isArray(result)); assert.deepEqual(browser.exceptions,[]);
  await browser.cdp.call('Page.reload');
  let persisted='';
  for(let n=0;n<40 && persisted!=='original';n++) {
    try { persisted=await browser.evaluate("import('/dimension-ui/client-settings-ui.js').then(m=>m.readClientSettings().petQuality)"); } catch {}
    if(persisted!=='original') await new Promise(r=>setTimeout(r,50));
  }
  assert.equal(persisted,'original');result.push('刷新恢复已选清晰度');
  const restored=await browser.evaluate(`(async()=>{
    const {createPetReview}=await import('/dimension-ui/work-pet-review.js');
    const host=document.getElementById('host');let calls=0;
    const review=createPetReview({perch:host,panel:host,composer:()=>document.getElementById('composerInput'),scope:()=>'B',runId:()=>'B',request:()=>{calls++;},pose:()=>{}});
    const button=host.querySelector('.wpet-translate');button.click();
    const value=[button.textContent,host.querySelector('.wpet-translation-bubble').textContent,calls];
    const replay = () => window.dispatchEvent(new CustomEvent('dimension:cli-reply-complete',{
      detail:{run:'B',id:'old-B',sequence:99999,completedAt:Date.now()-60000}}));
    replay();
    value.push(button.textContent,JSON.parse(localStorage.getItem('dimension.workPet.review.v1')).translation.id);
    window.dispatchEvent(new CustomEvent('dimension:work-task-started',{detail:{submittedAt:Date.now()}}));
    replay();
    value.push(host.querySelector('.wpet-review-bar').hidden);
    review.destroy();return value;
  })()`);
  assert.equal(restored[0],'翻译上次任务');assert.match(restored[1],/完成/);assert.equal(restored[2],0);
  result.push('刷新后从另一任务查看最近解释无需再次调用模型');
  assert.deepEqual(restored.slice(3),['翻译上次任务','latest-result',true]);
  result.push('跨会话重放旧结果不会替换最新解读或在新任务开始后恢复按钮');
  await writeFile(path.join(output,'checks.json'),JSON.stringify(result,null,2));
  console.log(result.length+' checks passed');
  }
} finally { if(browser) await browser.stop(); server.closeAllConnections(); await new Promise(r=>server.close(r)); }
