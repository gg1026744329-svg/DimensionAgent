import {partnerSkills} from './partner-skills.js';

// Personal spaces are local UI records. Only an explicit insert can put
// their contents in the composer. No space action starts a model turn.
const builtins = new Map([
  ['chat','主聊天'], ['feed','动态'], ['ideas','灵感'], ['goals','目标'], ['library','资料库'],
  ['reminders','提醒'], ['basket','购物清单'], ['vault','密码库']
]);
const normalize = s => String(s ?? '').normalize('NFKC').toLowerCase().trim();
const localDay = date => new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'long'}).format(date);

function el(type, cls, text) {
  const n=document.createElement(type);
  if(cls)n.className=cls;
  if(text!=null)n.textContent=text;
  return n;
}
function action(label, click, cls='') {
  const b=el('button',cls,label);
  b.type='button'; b.onclick=click;
  return b;
}
function line(title, subtitle, click) {
  const n=click?action('',click,'pt-line'):el('div','pt-line');
  n.append(el('span','',title));
  if(subtitle)n.append(el('small','',subtitle));
  return n;
}
function field(label, max, area=false) {
  const n=el(area?'textarea':'input','pt-field');
  n.setAttribute('aria-label',label);
  n.autocomplete='off'; n.placeholder=label; n.maxLength=max;
  if(area)n.rows=4;
  return n;
}
function report(err, fallback='暂时无法保存，请稍后重试。') {
  return [400,404,409].includes(err?.status) && err.message?.length<96 ? err.message : fallback;
}

export function createPartnerSpaces({
  view,rail,api,command,notify,dialog,tool,compose,visit,refreshApproval,clearOverlays,credentialText,ownerName,statusLabel,cardTitle,stamp
}) {
  const page=el('section','pt-page thin-scroll');
  page.id='partnerPage';page.hidden=true;page.tabIndex=-1;
  const desktop=el('nav','pt-nav pt-nav-rail');
  const mobile=el('nav','pt-nav pt-nav-strip');
  desktop.id='partnerNavigation';mobile.id='partnerStrip';
  for(const nav of [desktop,mobile])nav.setAttribute('aria-label','伙伴空间');
  rail.prepend(desktop);view.append(page,mobile);
  let scope=null, active='chat', ticket=0;
  const board=id=>scope?.data?.boards.find(b=>b.id===id);
  const label=id=>builtins.get(id) || board(id)?.title || '空间';
  const isChat=()=>active==='chat';
  const marker=(s,id)=>s?.data?.saved.some(x=>x.thread===s.ch.id && x.message===id);
  function markButton(b,id) {
    const on=!!marker(scope,id);
    b.textContent=on?'已收藏':'收藏';
    b.setAttribute('aria-pressed',String(on));
    b.setAttribute('aria-label',on?'取消收藏':'收藏');
    b.disabled=!scope?.data || scope.pending;
  }
  function refreshMarkers() {
    for(const b of view.querySelectorAll('.pt-review-todos'))markChecklist(b);
    for(const b of view.querySelectorAll('.pt-bookmark'))markButton(b,b.dataset.mid);
  }
  function navItems() {
    const tabs=scope?.data?.tabs ?? ['feed','ideas','goals','library'];
    for(const nav of [desktop,mobile]){
      if(scope?.ch.runId){
        nav.replaceChildren(action('返回伙伴聊天',()=>tool('personal')));
        continue;
      }
      const buttons=['chat',...tabs].map(id=>{
        const name=label(id);
        const b=action(name,()=>go(id));
        b.dataset.tab=id;b.title=name;
        if(id===active)b.setAttribute('aria-current','page');
        return b;
      });
      const more=action(nav===desktop?'全部空间':'更多',()=>manage(),'pt-all-spaces');
      more.setAttribute('aria-haspopup','dialog');
      more.setAttribute('aria-label','全部空间和常用入口');
      if(!tabs.includes(active) && !isChat())more.setAttribute('aria-current','page');
      nav.replaceChildren(...buttons,more);
    }
  }
  function reset() {
    ++ticket;active='chat';page.hidden=true;page.replaceChildren();
    view.classList.remove('pt-on-page');
    view.querySelector('.pt-log').inert=false;
    view.querySelector('.pt-bottom').inert=false;
  }
  function attach(ch) {
    reset();
    const s=scope=ch?{ch,data:null,pending:false,librarySearch:'',sequence:0}:null;
    navItems();
    if(s && !ch.runId)void read(s);
  }
  async function read(s) {
    const seq=++s.sequence;
    try{
      const fresh=await command({botId:s.ch.botId,action:'desk'});
      if(s!==scope || seq!==s.sequence || fresh.botId!==s.ch.botId)return false;
      s.data=fresh;
      navItems();refreshMarkers();
      return true;
    }catch(err){
      if(s===scope && seq===s.sequence)notify(report(err,'暂时读不到空间。可以继续聊天，稍后再试。'));
      return false;
    }
  }
  // Do not replay a stale edit or delete against a newer revision. Refresh
  // the visible board, keep modal text, and leave the decision to its author.
  async function change(s,patch,problem=notify) {
    if(s!==scope || !s.data || s.ch.dead)return false;
    if(s.pending){problem('上一处更改还在保存，请稍后重试。');return false;}
    const {revision}=s.data;
    ++s.sequence;s.pending=true;refreshMarkers();
    try{
      const fresh=await command({botId:s.ch.botId,action:'changeDesk',revision,...patch});
      if(s!==scope || fresh.botId!==s.ch.botId)return false;
      s.data=fresh;
      if(['tabs','create','rename','delete'].includes(patch.operation))navItems();
      return true;
    }catch(err){
      if(s===scope){
        problem(report(err));
        if(err.status===409 && await read(s) && s===scope && !isChat())render(true);
      }
      return false;
    }finally{
      s.pending=false;
      if(s===scope)refreshMarkers();
    }
  }
  function bookmark(ch,row) {
    const b=action('收藏',async()=>{
      const s=scope;
      if(!s || ch!==s.ch || ch.runId || !ch.id || !b.isConnected)return;
      const on=!marker(s,row.id);
      if(await change(s,{operation:'bookmark',thread:ch.id,message:row.id,on}))
        notify(on?'已收藏到资料库':'已取消收藏');
    },'pt-bookmark');
    b.dataset.mid=row.id;
    markButton(b,row.id);
    return b;
  }
  function go(id='chat',examples=true) {
    if(!scope)return;
    clearOverlays();
    if(id==='chat'){
      reset();navItems();refreshApproval();
      view.querySelector('#partnerInput').focus({preventScroll:true});
      return;
    }
    if(['basket','vault'].includes(id)){tool(id);return;}
    if(id==='ideas')scope.examples=examples;
    active=id;page.hidden=false;
    view.classList.add('pt-on-page');
    view.querySelector('.pt-log').inert=true;
    view.querySelector('.pt-bottom').inert=true;
    navItems();refreshApproval();render();
    page.focus({preventScroll:true});
  }
  function insert(text,job) {
    const ch=scope.ch;
    if(ch.runId){notify('请先返回伙伴的主聊天，任务旁聊里的草稿会保留。');return;}
    if(credentialText(text)){notify('请勿把密码放入对话。');return;}
    go();
    compose(ch,text,job);
  }
  function render(keep=false) {
    if(!scope || isChat())return;
    const s=scope,seq=++ticket,id=active,offset=keep?page.scrollTop:0;
    const valid=()=>s===scope && seq===ticket && !s.ch.dead;
    const body=el('div','pt-page-body');
    const title=el('header','pt-page-head');
    const main=el('div','pt-page-main');
    const heading=el('h2','',label(id));
    const sub=el('p','pt-subtitle',ownerName(s.ch.botId));
    const group=el('div','pt-page-actions');
    const captions=el('div');
    captions.append(heading,sub);title.append(captions,group);
    body.append(title,main);page.replaceChildren(body);
    page.setAttribute('aria-label',heading.textContent);
    function retry(){
      if(!valid())return;
      main.replaceChildren(line('暂时读不到内容','点这里重新读取',async()=>{if(await read(s) && valid())render();}));
    }
    if(!s.data){
      main.textContent='正在读取…';
      void read(s).then(ok=>{if(valid()){if(ok)render();else retry();}});
      return;
    }
    const args={s,main,sub,group,valid,retry};
    if(id==='ideas')void ideas(args);
    else if(id==='feed')void feed(args).catch(retry);
    else if(id==='library')void library(args).catch(retry);
    else if(id==='reminders')void schedule(args).catch(retry);
    else if(board(id))boardPage(board(id),args);
    else{go();return;}
    page.scrollTop=offset;
  }
  function section(main,name) {
    const group=el('section','pt-section');
    const list=el('div','pt-stack');
    group.append(el('h3','',name),list);
    main.append(group);
    return list;
  }
  const reminderPath='/api/native/proactive-reminders';
  const personal=(rules,botId)=>(rules||[]).filter(r=>r.scope?.botId===botId && !r.scope?.groupId && !r.scope?.runId);
  const byTime=(a,b)=>+new Date(a.nextTriggerAt)-new Date(b.nextTriggerAt);
  function refreshSchedule(){
    if(active==='reminders' || active==='feed')render();
  }
  async function schedule({s,main,sub,group,valid}){
    sub.textContent=ownerName(s.ch.botId)+'  ·  仅这位伙伴的个人提醒';
    group.append(action('新提醒',()=>tool('reminders')),action('全部设置',()=>tool('rules')));
    main.textContent='正在读取提醒…';
    const {rules}=await api(reminderPath);
    if(!valid())return;
    const rows=personal(rules,s.ch.botId);
    main.replaceChildren();
    if(!rows.length)main.append(el('p','pt-nothing','还没有个人提醒。点「新提醒」，写下要做的事和时间。'));
    function toggle(rule){
      const enabled=rule.enabled;
      const text=el('p','pt-delete-text',rule.message||rule.name);
      const hint=el('p','',enabled?'暂停期间不会收到通知，之后可以重新启用。':
        '将从现在起重新计时，约 '+rule.intervalMinutes+' 分钟后提醒。已过期的提醒请重新设置。');
      formDialog(enabled?'暂停提醒？':'重新启用？',[text,hint],enabled?'确认暂停':'确认启用',async fail=>{
        if(!valid())return false;
        try{
          await api(reminderPath+'/'+encodeURIComponent(rule.id)+(enabled?'/pause':'/resume'),
            {method:'POST',body:JSON.stringify({revision:rule.revision})});
          if(valid())render(true);
          return true;
        }catch(err){
          fail(report(err,'没有修改提醒。请刷新后再试。'));return false;
        }
      });
    }
    for(const [heading,list] of [
      ['即将提醒',rows.filter(r=>r.status!=='completed' && r.enabled).sort(byTime)],
      ['已暂停',rows.filter(r=>r.status!=='completed' && !r.enabled)],
      ['已结束',rows.filter(r=>r.status==='completed')]
    ]){
      if(!list.length)continue;
      const stack=section(main,heading);
      for(const r of list){
        const when=r.enabled && r.nextTriggerAt?stamp(r.nextTriggerAt):r.status==='completed'?'已结束':'暂停中';
        const editable=r.status!=='completed' && r.kind==='interval' && r.budget===1 &&
          r.scope?.source==='scheduler' && r.delivery==='notification' && Number.isFinite(r.intervalMinutes);
        const row=line(r.message||r.name,when+(editable?r.enabled?'  ·  点此暂停':'  ·  重新启用':''),editable?()=>toggle(r):null);
        row.dataset.rule=r.id;stack.append(row);
      }
    }
  }
  async function feed({s,main,sub,group,valid}) {
    const {botId}=s.ch;
    sub.textContent=localDay(new Date())+'  ·  '+ownerName(botId);
    group.append(action('刷新',async e=>{
      e.currentTarget.disabled=true;
      await read(s);
      if(valid())render();
    }));
    main.append(el('p','pt-subtitle','正在读取近况…'));
    const [jobs,rules,cart]=await Promise.allSettled([
      api('/api/dimension/work/catalog'),api(reminderPath),command({botId,action:'basket'})
    ]);
    if(!valid())return;
    main.replaceChildren();
    const reminders=personal(rules.value?.rules,botId).filter(r=>r.enabled && r.nextTriggerAt).sort(byTime);
    const todos=s.data.boards.flatMap(b=>b.items.filter(i=>i.kind==='todo' && !i.done).map(i=>({b,i})));
    const upcoming=section(main,'接下来');
    for(const r of reminders.slice(0,4))upcoming.append(line(r.message||r.name,stamp(r.nextTriggerAt)+'  ·  提醒',()=>go('reminders')));
    for(const {b,i} of todos.slice(0,4))upcoming.append(line(i.text,b.title+'  ·  待办',()=>go(b.id)));
    if(!reminders.length && !todos.length)
      upcoming.append(line('定个提醒','选好时间，我会在客户端运行时提醒你。',()=>tool('reminders')));
    if(personal(rules.value?.rules,botId).length>Math.min(4,reminders.length))
      upcoming.append(line('查看全部个人提醒',null,()=>go('reminders')));
    if(todos.length>4)upcoming.append(line('查看全部空间',null,manage));
    const items=(jobs.value?.items||[]).filter(j=>j.botId===botId && j.id && !j.groupId && !j.legacyGroupReadOnly && !j.isDraft && !j.draft)
      .sort((a,b)=>(b.updatedAt||b.createdAt||'').localeCompare(a.updatedAt||a.createdAt||''));
    if(items.length){
      const work=section(main,'最近的工作');
      for(const j of items.slice(0,5)){
        const at=j.updatedAt||j.createdAt;
        const b=line(cardTitle(j),[statusLabel(j.status),at&&stamp(at),'放入聊天'].filter(Boolean).join('  ·  '),
          ()=>insert('',{mode:'view',botId,runId:j.id,title:cardTitle(j)}));
        b.dataset.job=j.id;work.append(b);
      }
    }
    const kept=section(main,'留在这里的内容');
    const n=cart.value?.items?.length;
    if(n!=null)kept.append(line('购物清单',n?n+' 件商品':'还没有加入商品',()=>tool('basket')));
    kept.append(line('收藏的消息',s.data.saved.length+' 条',()=>go('library')));
    const missing=[jobs,rules,cart].flatMap((r,i)=>r.status==='rejected'?[['工作','提醒','购物清单'][i]]:[]);
    if(missing.length)main.append(el('p','pt-subtitle',missing.join('、')+'暂时无法读取，可以稍后刷新。'));
  }
  async function ideas({s,main,sub,valid,group}){
    sub.textContent='选一项技能，只用于下一条消息。';
    const search=field('按用途搜索，比如查证、排期、分摊',90);
    search.setAttribute('aria-label','搜索技能或用途');
    search.type='search';search.classList.add('pt-skill-search');
    const example=el('input');example.type='checkbox';example.checked=s.examples!==false;
    const opt=el('label','pt-example-toggle');
    opt.append(example,el('span','','带上示例'));
    example.onchange=()=>{s.examples=example.checked;};
    group.append(opt);
    const results=el('div','pt-skill-results');
    const info=el('p','pt-subtitle','正在读取技能…');info.setAttribute('role','status');
    main.append(search,results,info);
    const tools=[
      ['shopping','去商店查价','按预算和规格查商品'],
      ['info','查公开资料','输入关键词，查看来源'],
      ['link','查看伙伴的工作','选择任务，再决定是否接手'],
      ['reminders','到点提醒我','选好时间，确认后生效']
    ];
    let skills=[],ready=false,failed=false;
    function draw(){
      if(!valid())return;
      const words=normalize(search.value).split(/\s+/).filter(Boolean);
      const hit=items=>words.every(w=>normalize(items.join(' ')).includes(w));
      const visible=skills.filter(r=>hit([r.title,r.summary,r.tags,r.id]));
      const practical=tools.filter(x=>hit(x));
      results.replaceChildren();
      if(visible.length){
        const grid=section(results,'伙伴技能');
        grid.classList.add('pt-skill-grid');
        for(const row of visible){
          const use=line(row.title,row.summary,()=>{
            if(!valid())return;
            if(s.ch.focus){notify('输入框里还关联着工作。请先取消关联，再选技能。');return;}
            go();
            compose(s.ch,example.checked?row.example:'',null,row);
          });
          use.dataset.skill=row.id;
          use.setAttribute('aria-pressed',String(s.ch.skill?.id===row.id));
          grid.append(use);
        }
      }
      if(practical.length){
        const list=section(results,'直接用工具');
        list.classList.add('pt-use-tools');
        for(const [id,title,hint] of practical)list.append(line(title,hint,()=>{go();tool(id);}));
      }
      info.replaceChildren();
      if(!ready)info.textContent='正在读取技能…';
      else if(failed || !skills.length){
        info.append(el('span','','暂时读不到内置技能。'),action('重新读取',()=>{s.catalog=null;render();}));
      }else if(!visible.length && !practical.length){
        info.append(el('span','','没找到相符的技能或工具。'),action('清空搜索',()=>{search.value='';draw();search.focus();}));
      }
      info.hidden=!info.childElementCount&&!info.textContent;
    }
    search.oninput=draw;
    search.onkeydown=e=>{
      if(e.isComposing || e.keyCode===229)return;
      if(e.key==='Escape'&&search.value){
        e.preventDefault();e.stopPropagation();search.value='';draw();
      }else if(e.key==='Enter'||e.key==='ArrowDown'){
        e.preventDefault();e.stopPropagation();
        const first=results.querySelector('button');
        if(e.key==='ArrowDown')first?.focus();
        else if(!e.repeat&&ready)first?.click();
      }
    };
    results.onkeydown=e=>{
      if(!['ArrowDown','ArrowUp'].includes(e.key)||e.isComposing)return;
      const list=[...results.querySelectorAll('button')],i=list.indexOf(e.target);
      if(i<0)return;
      e.preventDefault();
      if(i===0&&e.key==='ArrowUp')search.focus();
      else list[Math.min(list.length-1,i+(e.key==='ArrowDown'?1:-1))]?.focus();
    };
    if(!s.catalog)s.catalog=command({action:'skills',botId:s.ch.botId}).catch(()=>null);
    const catalog=await s.catalog;
    if(!valid())return;
    failed=!Array.isArray(catalog?.ids);
    skills=failed?[]:partnerSkills.filter(r=>catalog.ids.includes(r.id));
    ready=true;draw();
  }
  // Selection and edits are local to this dialog. The model has no save
  // endpoint. A reply ID + original line protects against regeneration.
  const fromProposal=(item,ch,mid)=>item.sourceThread===ch.id && item.sourceMessage===mid;
  function markChecklist(button){
    const s=scope;
    if(!s)return;
    const mid=button.dataset.mid;
    const count=Number(button.dataset.count);
    // Index once per immutable space revision, not once per reply.
    if(s.data && (s.indexed!==s.data || s.indexedThread!==s.ch.id)){
      s.indexedThread=s.ch.id;
      s.indexed=s.data;s.savedLines=new Map();
      for(const b of s.data.boards)for(const item of b.items){
        if(item.sourceThread!==s.ch.id||!item.sourceMessage)continue;
        if(!s.savedLines.has(item.sourceMessage))s.savedLines.set(item.sourceMessage,new Set());
        s.savedLines.get(item.sourceMessage).add(item.sourceIndex);
      }
    }
    const done=s.savedLines?.get(mid)??new Set();
    button.textContent=done.size?(done.size===count?'已保存 '+count+' 项':'已保存 '+done.size+' / '+count+' 项'):'挑选并保存';
    button.disabled=!s.data||s.pending;
  }
  function checklist(ch,row){
    const lines=row.checklist.items;
    const card=el('section','pt-checklist');
    const top=el('div','pt-checklist-head');
    const review=action('',()=>reviewChecklist(ch,row),'pt-review-todos');
    review.dataset.mid=row.id;review.dataset.count=lines.length;
    markChecklist(review);
    top.append(el('strong','','待办 · '+lines.length+' 项'),review);
    card.append(top);
    const list=el('ol');
    for(const text of lines)list.append(el('li','',text));
    if(lines.length>4){
      const more=el('details','pt-more-todos'),less=el('ol');less.start=5;
      more.dataset.id=row.id+'-todos';
      more.append(el('summary','','其余 '+(lines.length-4)+' 项'),less);
      while(list.childElementCount>4)less.append(list.children[4]);
      card.append(list,more);
    }else card.append(list);
    return card;
  }
  function reviewChecklist(ch,row){
    const s=scope;
    if(s?.ch!==ch||!s.data||s.pending||ch.runId||ch.dead)return;
    const mid=row.id,formRows=[];
    const destination=el('select','pt-field');
    destination.setAttribute('aria-label','保存到空间');
    const prior=s.data.boards.find(b=>b.items.some(item=>fromProposal(item,ch,mid)));
    for(const b of s.data.boards)destination.append(new Option(b.title,b.id));
    if(prior)destination.value=prior.id;
    const title=el('label','pt-destination',ownerName(ch.botId)+' · 保存到');
    title.append(destination);
    const items=el('div','pt-review-list thin-scroll');
    const total=el('p','pt-review-count');
    total.setAttribute('role','status');
    for(const [index,original] of row.checklist.items.entries()){
      const box=el('input');box.type='checkbox';box.checked=true;
      box.setAttribute('aria-label','选择第 '+(index+1)+' 项');
      const edit=field('第 '+(index+1)+' 项待办',360,true);edit.rows=2;edit.value=original;
      const line=el('div','pt-review-line'),status=el('small');
      line.append(box,edit,status);items.append(line);
      formRows.push({box,edit,status,original,index});
    }
    const selected=()=>formRows.filter(r=>!r.box.disabled&&r.box.checked);
    const dlg=formDialog('确认待办',[title,items,total],'确认保存',async fail=>{
      if(s!==scope||ch.dead||!ch.rows.some(x=>x.id===mid)){fail('回复有变化，请重新打开清单。');return;}
      const boardId=destination.value;
      const chosen=selected().map(({original,index,edit})=>({original,index,text:edit.value.trim()}));
      if(!chosen.length){fail('先勾选一项待办。');return;}
      if(chosen.some(x=>!x.text||[...x.text].length>180||/[\r\n\t]/.test(x.text))){
        fail('每条待办请写成一行，最多 180 个字。');return;
      }
      if(chosen.some(x=>credentialText(x.text))){fail('请不要把密码写进待办。');return;}
      destination.disabled=items.inert=true;
      const ok=await change(s,{operation:'addChecklist',thread:ch.id,message:mid,board:boardId,items:chosen},fail);
      if(ok)notify('已将 '+chosen.length+' 项待办存入「'+board(boardId).title+'」');
      else if(s===scope){
        destination.disabled=items.inert=false;
        destination.replaceChildren(...s.data.boards.map(b=>new Option(b.title,b.id)));
        destination.value=boardId;
        if(!board(boardId))fail('原空间已删除，请重新选择保存位置。');
        refresh();
      }
      return ok;
    });
    dlg.classList.add('pt-review');
    const save=dlg.querySelector('[type=submit]');
    const open=action('查看空间',()=>{
      if(destination.disabled||s!==scope)return;
      dlg.close();go(destination.value);
    });
    save.before(open);
    function update(){
      const n=selected().length;
      total.textContent=n?'已选 '+n+' 项，保存前可以改写。':formRows.some(r=>!r.box.disabled)?'勾选想保存的待办。':'这些待办已经保存在这里。';
      save.dataset.blocked=String(n===0);save.disabled=n===0;
      save.textContent=n?'保存 '+n+' 项':'确认保存';
    }
    function refresh(){
      const target=board(destination.value);
      open.disabled=!target;
      for(const r of formRows){
        const done=target?.items.find(it=>fromProposal(it,ch,mid)&&it.sourceIndex===r.index);
        r.box.disabled=r.edit.disabled=!!done||!target;
        r.box.checked=!r.box.disabled && (r.chosen??true);
        r.status.textContent=done?'已保存到这里':'';
        r.status.hidden=!done;
        r.box.onchange=()=>{r.chosen=r.box.checked;update();};
      }
      update();
    }
    destination.onchange=refresh;
    refresh();
  }
  async function library({s,main,sub,group,valid,retry}) {
    sub.textContent=ownerName(s.ch.botId)+'  ·  收藏的消息';
    group.append(action('对话记录',()=>{go();tool('history');}));
    const search=field('搜索收藏',120);
    search.type='search';search.value=s.librarySearch;
    const list=el('div','pt-saved');
    list.textContent='正在读取收藏…';
    main.append(search,list);
    const res=await command({botId:s.ch.botId,action:'savedMessages'});
    if(!valid())return;
    if(res.botId!==s.ch.botId)return retry();
    if(res.revision!==s.data.revision && !await read(s))return retry();
    if(!valid())return;
    if(res.revision!==s.data.revision)return retry();
    function filter(){
      s.librarySearch=search.value;
      const q=normalize(search.value);
      list.replaceChildren();
      for(const row of res.items){
        if(q && !normalize(row.text).includes(q))continue;
        const note=el('article','pt-saved-row');
        const who=row.role==='user'?'我':ownerName(s.ch.botId);
        const when=stamp(row.added);
        note.append(el('small','pt-subtitle',row.text?[who,when,row.archived?'已归档':''].filter(Boolean).join('  ·  '):when));
        note.append(el('p','',row.text||'原消息已不可用。'));
        const foot=el('div','pt-page-actions');
        if(row.text && !row.archived)foot.append(action('查看原文',()=>visit(s.ch,row.thread,row.message)));
        if(row.text && row.archived)foot.append(action('查看归档',()=>{go();tool('archive');}));
        if(row.text)foot.append(action('放入草稿',()=>insert(row.text)));
        foot.append(action('取消收藏',async()=>{
          if(await change(s,{operation:'bookmark',thread:row.thread,message:row.message,on:false}) && valid()){
            res.items=res.items.filter(a=>a!==row);filter();
          }
        }));
        note.append(foot);list.append(note);
      }
      if(!list.childElementCount)list.append(el('p','pt-nothing',q?'没有匹配的收藏。':'在聊天消息下点「收藏」，以后在这里就能找到原话。'));
    }
    search.oninput=filter;filter();
  }
  function formDialog(title,content,submitLabel,save) {
    const dlg=dialog(title),form=el('form'),problem=el('p','pt-subtitle');
    const footer=el('div','pt-dialog-actions');
    const submit=el('button','pt-primary',submitLabel);
    submit.type='submit';problem.setAttribute('role','status');
    const cancel=action('取消',()=>dlg.close());
    footer.append(cancel,submit);form.append(...content,problem,footer);dlg.append(form);
    form.onsubmit=async e=>{
      e.preventDefault();
      if(submit.disabled || !dlg.open)return;
      problem.textContent='';cancel.disabled=submit.disabled=true;
      try{
        const done=await save(t=>{problem.textContent=t;});
        if(done && dlg.open)dlg.close();
      }finally{cancel.disabled=false;submit.disabled=submit.dataset.blocked==='true';}
    };
    dlg.oncancel=e=>{if(submit.disabled)e.preventDefault();};
    dlg.showModal();
    return dlg;
  }
  function titleDialog(b=null,after) {
    const s=scope;
    const name=field('空间名称',32);
    name.value=b?.title||'';name.required=true;
    const hint=el('p','',b?'修改后，已固定的入口会同步更新。':'例如旅行准备、读书笔记。每位伙伴的空间单独保存。');
    formDialog(b?'重命名空间':'新建空间',[name,hint],b?'保存':'创建',async fail=>{
      const title=name.value.trim();
      if(!title)return fail('写个名称吧。');
      if(credentialText(title))return fail('这里用于空间名称。密码请单独保存在本机密码库。');
      if([...builtins.values(),'全部空间','更多'].includes(title))
        return fail('这是内置入口的名字，请换一个。');
      const ok=await change(s,b?{operation:'rename',board:b.id,title}:{operation:'create',title},fail);
      if(ok){
        after?.();
        go(b?b.id:s.data.boards.at(-1).id);
      }
      return ok;
    });
    name.focus();name.select();
  }
  function manage(){
    const s=scope;
    if(!s || s.ch.runId)return;
    clearOverlays();
    const dlg=dialog('全部空间',true);
    dlg.classList.add('pt-organize');
    const head=el('div','pt-space-top');
    const create=action('新建空间',()=>titleDialog(null,()=>dlg.close()),'pt-primary');
    create.disabled=!s.data;
    head.append(el('p','',ownerName(s.ch.botId)+'  ·  主聊天外可固定四个入口。'),create);
    const list=el('div','pt-space-picker thin-scroll');
    const foot=el('div','pt-dialog-actions');
    const tip=el('span','pt-subtitle');tip.setAttribute('role','status');
    foot.append(tip,action('完成',()=>dlg.close()));
    dlg.append(head,list,foot);
    function draw(focus){
      if(s!==scope || !dlg.open)return;
      const offset=list.scrollTop;
      const pinned=s.data.tabs;
      const extra=s.data.boards.filter(b=>b.id!=='goals').map(b=>b.id);
      const rest=[...builtins.keys(),...extra].filter(id=>id!=='chat' && !pinned.includes(id));
      list.replaceChildren();create.disabled=false;
      async function update(tabs,id){
        tip.textContent='';
        list.inert=true;
        try {
          if(await change(s,{operation:'tabs',tabs},msg=>{tip.textContent=msg;}))
            tip.textContent='已保存';
        }finally{list.inert=false;draw(id);}
      }
      for(const [heading,ids] of [['常用入口',pinned],['其他入口和空间',rest]]){
        if(!ids.length)continue;
        list.append(el('h3','',heading));
        for(const id of ids){
          const name=label(id),i=pinned.indexOf(id);
          const row=el('div','pt-pick-row');
          const open=action(name,()=>{dlg.close();go(id);},'pt-pick-name');
          open.dataset.space=id;open.title=name;
          row.append(open);
          if(i>=0){
            for(const [dir,word] of [[-1,'上移'],[1,'下移']]){
              const move=action(word,()=>{
                const tabs=pinned.slice();
                tabs.splice(i,1);tabs.splice(i+dir,0,id);void update(tabs,id);
              });
              move.disabled=i+dir<0 || i+dir>=pinned.length;
              move.setAttribute('aria-label',word+name);row.append(move);
            }
          }
          const pin=action(i>=0?'取消固定':'固定',()=>{
            if(i<0 && pinned.length>=4){tip.textContent='已固定四个，请先取消一个。';return;}
            void update(i>=0?pinned.filter(x=>x!==id):[...pinned,id],id);
          });
          pin.setAttribute('aria-label',pin.textContent+name);
          row.append(pin);list.append(row);
        }
      }
      list.scrollTop=offset;
      if(focus)[...list.querySelectorAll('[data-space]')].find(n=>n.dataset.space===focus)?.focus({preventScroll:true});
    }
    dlg.showModal();
    if(s.data)draw();
    else{
      list.textContent='正在读取…';
      void read(s).then(ok=>{if(ok)draw();else list.textContent='暂时读不到空间，请稍后再试。';});
    }
  }
  function itemDialog(b,kind,item=null) {
    const s=scope,what=kind==='todo'?'待办':'笔记';
    const content=field(what+'内容',1200,true);
    content.value=item?.text||'';content.required=true;
    const hint=el('p','',b.title+'  ·  保存在本机，只有你放进草稿并发送的内容才会交给伙伴。');
    formDialog((item?'编辑':'添加')+what,[content,hint],'保存',async fail=>{
      const text=content.value.trim();
      if(!text)return fail('请先写点内容。');
      if(credentialText(text))return fail('请把密码存入本机密码库。');
      if(item && board(b.id)?.items.find(i=>i.id===item.id)?.text!==item.text){
        return fail('这条内容已被其他窗口改动。请先复制你的文字，取消后核对新版。');
      }
      const op=item?{operation:'edit',item:item.id}:{operation:'add',kind};
      const ok=await change(s,{...op,board:b.id,text},fail);
      if(ok && active===b.id){
        render(true);
        if(!item)page.scrollTop=page.scrollHeight;
      }
      return ok;
    });
    content.focus();
  }
  function removeDialog(b,item=null){
    const s=scope;
    const cancelText=el('p','pt-delete-text',item?item.text:'「'+b.title+'」里的 '+b.items.length+' 条内容也会删除。这个操作无法撤销。');
    const revision=s.data.revision;
    const dlg=formDialog(item?'删除这条内容？':'删除空间？',[cancelText],'确认删除',async fail=>{
      if(revision!==s.data.revision)return fail('内容有变化。请取消后重新核对。');
      const patch=item?{operation:'remove',item:item.id}:{operation:'delete',confirm:b.title};
      const ok=await change(s,{...patch,board:b.id},fail);
      if(ok && active===b.id){if(item)render(true);else go();}
      return ok;
    });
    dlg.querySelector('button')?.focus();
  }
  function boardPage(b,{s,main,sub,group,valid}){
    const todo=b.items.filter(i=>i.kind==='todo');
    const done=todo.filter(i=>i.done);
    const noteCount=b.items.length-todo.length;
    sub.textContent=[ownerName(s.ch.botId),'完成 '+done.length+' / '+todo.length,noteCount?noteCount+' 条笔记':''].filter(Boolean).join('  ·  ');
    if(b.id!=='goals'){
      group.append(action('改名',()=>titleDialog(b)),action('删除空间',()=>removeDialog(b)));
    }
    if(todo.length){
      const progress=el('progress','pt-progress');
      progress.max=todo.length;progress.value=done.length;progress.setAttribute('aria-label','待办完成进度');
      main.append(progress);
    }
    const tools=el('div','pt-page-actions pt-board-actions');
    tools.append(action('添加待办',()=>itemDialog(b,'todo'),'pt-strong'),action('写笔记',()=>itemDialog(b,'note')));
    main.append(tools);
    if(!b.items.length)main.append(el('p','pt-nothing','把要做的事、想记下的话放在这里。想和伙伴商量时，点「放入草稿」。'));
    const items=el('div','pt-board-items');main.append(items);
    for(const item of b.items){
      const entry=el('article','pt-board-row');
      entry.dataset.item=item.id;
      const row=el('div','pt-board-text');
      if(item.kind==='todo'){
        const box=el('input');box.type='checkbox';box.checked=item.done;
        box.setAttribute('aria-label',(item.done?'取消完成':'完成')+item.text.slice(0,40));
        box.onchange=async()=>{
          box.disabled=true;
          try {
            const ok=await change(s,{operation:'check',board:b.id,item:item.id,done:box.checked});
            if(ok && valid()){
              render(true);
              [...page.querySelectorAll('[data-item]')].find(n=>n.dataset.item===item.id)?.querySelector('input')?.focus({preventScroll:true});
            }else box.checked=item.done;
          }finally{box.disabled=false;}
        };
        row.append(box);
      }else row.append(el('small','pt-subtitle','笔记'));
      row.append(el('p',item.done?'is-done':'',item.text));
      const foot=el('div','pt-page-actions');
      foot.append(action('放入草稿',()=>insert(item.text)),action('编辑',()=>itemDialog(b,item.kind,item)),action('删除',()=>removeDialog(b,item)));
      entry.append(row,foot);items.append(entry);
    }
  }
  return {attach,bookmark,checklist,go,manage,isChat,refreshSchedule};
}
