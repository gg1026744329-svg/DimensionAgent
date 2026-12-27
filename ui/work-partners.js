import {partnerSkill,partnerEvidence,appendCalculations} from './partner-skills.js';
import {createPartnerSpaces} from './partner-spaces.js';
import {renderRichMessage} from './markdown-lite.js';
import {petRequestError} from './work-pet-review.js';

const $ = id => document.getElementById(id);
function node(type, cls, label) {
  const e = document.createElement(type);
  if (cls) e.className = cls;
  if (label != null) e.textContent = label;
  return e;
}
function button(label, action, cls) {
  const b = node('button', cls, label);
  b.type = 'button';
  b.onclick = action;
  return b;
}
const post = (api, url, body) => api(url, {method:'POST',body:JSON.stringify(body)});
const storageKey = (bot,run,thread) => JSON.stringify([bot,run,thread]);

// Both surfaces hold the same channel. Capture it before any asynchronous work,
// even when the first conversation ID is still being allocated by the server.
function conversations(api, onChange) {
  const channels = new Map(), active = new Map();
  const command = body => post(api, '/api/dimension/partners',body);
  function get(botId,runId='',id='') {
    if (runId) id='task';
    if (!id && active.has(botId)) return active.get(botId);
    const key=storageKey(botId,runId,id);
    if (!channels.has(key)) channels.set(key,{
      key,botId,runId,id,rows:[],draft:'',quote:null,files:[],busy:false,loading:false,
      ready:false,uploads:0,version:0,error:'',top:null,
    });
    const channel=channels.get(key);
    if (!id) active.set(botId,channel);
    return channel;
  }
  function accept(ch,doc) {
    if (doc.botId!==ch.botId || (doc.runId||'')!==ch.runId || (ch.id && doc.id!==ch.id))
      throw new Error('对话已切换，请重新打开。');
    if (!ch.id) {
      channels.delete(ch.key);
      ch.id=doc.id;
      channels.set(storageKey(ch.botId,'',doc.id),ch);
    }
    ch.rows=doc.messages||[];
    ch.title=doc.title||ch.title;
    ch.ready=true;
    ch.error='';
    ch.otherBusy=Boolean(doc.busy);
    clearTimeout(ch.timer);
    if (ch.otherBusy && !ch.dead) ch.timer=setTimeout(()=>void load(ch),1200);
  }
  async function load(ch,force=false) {
    if (ch.dead || ch.busy || (ch.ready && !force && !ch.otherBusy)) return;
    if (ch.loading) return ch.request;
    const version=++ch.version;
    ch.loading=true;
    ch.request=command({action:'open',botId:ch.botId,runId:ch.runId,id:ch.id})
      .then(data=>{ if(ch.version===version) accept(ch,data); })
      .catch(err=>{ if(ch.version===version) ch.error=petRequestError(err,'暂时读不到对话，请重试。'); })
      .finally(()=>{ if(ch.version===version) { ch.loading=false; onChange(ch); } });
    return ch.request;
  }
  async function send(ch,text,options={},{preserveDraft=false,original=ch.draft,restoreDraft=true}={}) {
    if(ch.dead || ch.busy || ch.otherBusy || ch.sending) return false;
    ch.sending=true;
    const {regenerate,files}=options;
    const draft=original;
    const pending={id:'pending',role:'user',text,files,quote:options.lookup?null:ch.quote,lookup:options.lookup,skillId:options.skillId};
    try {
      if(!ch.ready) await load(ch);
      if(!ch.ready || ch.dead || ch.otherBusy) return false;
      ++ch.version;
      ch.loading=false;
      ch.busy=true;
      ch.error='';
      if(!regenerate) {
        ch.pending=pending;
        if(!preserveDraft && ch.draft===draft)ch.draft='';
      }
      onChange(ch);
      const endpoint=ch.runId?'/api/dimension/work/runs/'+encodeURIComponent(ch.runId)+'/side-chat/message'
        :'/api/dimension/work/side-chat/message';
      const data=await post(api,endpoint,{...options,botId:ch.botId,partnerThread:ch.id,text});
      if(ch.dead)return false;
      accept(ch,data);
      return true;
    } catch(err) {
      ch.error=petRequestError(err,'没有收到回复，你可以重试。');
      if(restoreDraft && !regenerate && !preserveDraft && !ch.draft)ch.draft=draft;
      return false;
    } finally {
      ch.busy=ch.sending=false;
      ch.pending=null;
      onChange(ch);
    }
  }
  function select(doc) {
    const ch=get(doc.botId,'',doc.id);
    if (!ch.busy && !ch.sending) {
      ++ch.version;
      ch.loading=false;
      accept(ch,doc);
    }
    active.set(doc.botId,ch);
    return ch;
  }
  function forget(ids) {
    for (const ch of channels.values()){
      if(ids.has(ch.focus?.runId))ch.focus=null;
      for(const draft of ch.unsent||[])if(ids.has(draft.focus?.runId))draft.focus=null;
    }
    for (const [key,ch] of channels) if(ids.has(ch.runId)) {
      clearTimeout(ch.timer);ch.dead=true;
      channels.delete(key);
    }
  }
  return {get,load,send,command,select,forget,peek:id=>active.get(id)};
}

export function createPartners({api,bots,nameOf,avatarOf,pet,work,upload,notify,openRules,checkApprovals,prepareWork,modelChoices}) {
  const entry=$('sidebarPartnerBtn'),app=$('app'),workspace=$('workspace');
  const view=node('section','partners');
  view.id='partnerView';
  view.hidden=true;
  view.setAttribute('aria-label','伙伴');
  view.innerHTML='<header class="pt-header">'+
    '<button type="button" id="partnerRole" aria-haspopup="dialog" aria-controls="partnerChooser" aria-expanded="false"></button>'+
    '<button type="button" id="partnerModel" aria-haspopup="dialog">跟随角色</button>'+
    '<div class="pt-actions"><button type="button" id="partnerHistory" aria-expanded="false">记录</button>'+
    '<button type="button" id="partnerMini" title="快速聊天（Ctrl+Shift+K）" aria-keyshortcuts="Control+Shift+K">小窗</button>'+
    '<button type="button" id="partnerBack">返回工作</button></div></header>'+
    '<div class="pt-popup pt-chooser" id="partnerChooser" role="dialog" aria-label="切换伙伴" hidden>'+
    '<label class="pt-search"><input type="search" id="partnerFilter" autocomplete="off" placeholder="搜索伙伴" aria-label="搜索伙伴" maxlength="80"></label>'+
    '<div class="thin-scroll" id="partnerOptions" role="listbox" aria-label="可选伙伴"></div></div>'+
    '<div class="pt-log thin-scroll" id="partnerLog" role="log" aria-live="polite"></div>'+
    '<div class="pt-bottom"><button type="button" id="partnerApproval" hidden>工作有待确认的操作，返回查看</button><div id="partnerNotice" role="status" hidden></div>'+
    '<form class="pt-composer" id="partnerComposer"><div class="pt-files" id="partnerFiles" hidden></div>'+
    '<span id="partnerMode" hidden></span><input type="file" id="partnerPick" multiple hidden>'+
    '<button type="button" id="partnerPlus" aria-label="更多功能" aria-haspopup="menu" aria-controls="partnerMore" aria-expanded="false"><span aria-hidden="true">+</span></button>'+
    '<textarea id="partnerInput" rows="1" aria-label="给伙伴发消息" placeholder="和伙伴聊聊…" autocomplete="off"></textarea>'+
    '<button type="button" id="partnerMic" aria-label="语音输入" title="语音输入" aria-pressed="false">'+
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">'+
    '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6"/></svg></button>'+
    '<button type="submit" id="partnerSend" disabled hidden>发送</button></form></div>'+
    '<div class="pt-popup pt-more thin-scroll" role="menu" aria-label="更多功能" id="partnerMore" hidden>'+
    '<button type="button" role="menuitem" id="partnerFile">添加附件</button><button type="button" role="menuitem" id="partnerVoice">语音</button>'+
    '<button type="button" role="menuitem" id="partnerReminder">设置提醒</button><hr>'+
    '<button type="button" role="menuitem" id="partnerLookup">联网查询</button>'+
    '<button type="button" role="menuitem" id="partnerShop">购物比价</button>'+
    '<button type="button" role="menuitem" id="partnerBasket">购物清单</button>'+
    '<hr><button type="button" role="menuitem" id="partnerLink">查看伙伴的任务</button>'+
    '<button type="button" role="menuitem" id="partnerVault">本机密码库</button>'+
    '<button type="button" role="menuitem" id="partnerSkills">选用技能</button>'+
    '<button type="button" role="menuitem" id="partnerSpaces">全部空间</button>'+
    '<button type="button" role="menuitem" id="partnerScope" hidden></button></div>'+
    '<aside id="partnerLibrary" class="pt-library" hidden aria-label="伙伴对话记录">'+
    '<div class="pt-search"><input id="partnerSearch" type="search" aria-label="搜索对话" placeholder="搜索标题或对话内容" maxlength="120">'+
    '<button id="partnerArchive">已归档</button></div><div class="thin-scroll" id="partnerItems"></div></aside>';
  const shade=node('div','pt-shade');
  shade.hidden=true;shade.setAttribute('aria-hidden','true');
  workspace.append(shade,view);
  const approvalSlot=node('div','pt-approval-slot');
  view.append(approvalSlot);
  const role=$('partnerRole'),log=$('partnerLog'),input=$('partnerInput'),library=$('partnerLibrary');
  let current=null,archived=false,queryTicket=0,searchTimer,nav=0,recorder=null,previousFocus;
  let lastPartner='',approvalTimer=0,quick=false;
  try{lastPartner=localStorage.getItem('dimension.partner.active')||'';}catch{}
  // A manual request outside the current task stream has no matching SSE event.
  // Poll only while the Work partner is visible. Review stays in the work shell.
  async function checkPending() {
    if(view.hidden || work().mode!=='work')return;
    clearTimeout(approvalTimer);
    if(!document.hidden)await checkApprovals();
    clearTimeout(approvalTimer);
    if(!view.hidden && work().mode==='work')approvalTimer=setTimeout(checkPending,5000);
  }
  let lastScroll=null,previousInert=[],lastRun='',opening=false;
  const repo=conversations(api,ch=>{
    if(ch.dead) return;
    if(ch===current && !view.hidden) paint();
    if(!view.hidden)paintRail();
    pet()?.refreshPartner?.(ch);
  });
  const message=(err,fallback='操作没有完成，请重试。')=>notify(petRequestError(err,fallback));
  const plus=$('partnerPlus'),actions=$('partnerMore'),chooser=$('partnerChooser'),filter=$('partnerFilter');
  let popup=null;
  const roleName=bot=>nameOf(bot)||bot.name||bot.id;
  const rail=node('section','pt-rail');
  rail.setAttribute('aria-label','伙伴列表');
  const railSearch=node('input'),railList=node('div','pt-rail-list thin-scroll');
  railSearch.type='search';railSearch.placeholder='搜索伙伴';railSearch.setAttribute('aria-label','在侧栏搜索伙伴');
  railSearch.maxLength=80;railSearch.autocomplete='off';
  rail.append(railSearch,railList);
  $('sidebarRoster').before(rail);
  let recent=[],railNote='';
  const peerNote=ch=>ch?.busy||ch?.sending?'回复中':ch?.draft||ch?.files?.length||ch?.skill||ch?.unsent?.length?'草稿':ch?.quote?'引用':'';

  try {
    const ids=JSON.parse(localStorage.getItem('dimension.partner.recent')||'[]');
    if(Array.isArray(ids))recent=ids.filter(id=>typeof id==='string').slice(0,6);
  }catch{}
  function paintRail(){
    if(view.hidden || !current)return;
    const scroll=rail.scrollTop;
    railNote=peerNote(repo.peek(current.botId));
    const q=normal(railSearch.value);
    const list=bots().filter(b=>[roleName(b),b.id,b.name].some(s=>normal(s).includes(q)));
    const picked=recent.map(id=>list.find(b=>b.id===id)).filter(Boolean);
    const others=list.filter(b=>!recent.includes(b.id));
    const names=new Set(),dupes=new Set();
    for(const bot of list){const name=roleName(bot);if(names.has(name))dupes.add(name);names.add(name);}
    railList.replaceChildren();
    function section(title,items){
      if(!items.length)return;
      railList.append(node('h3','',title));
      for(const bot of items){
        const b=button('',()=>show(repo.get(bot.id)));
        b.dataset.peer=bot.id;
        if(bot.id===current.botId)b.setAttribute('aria-current','true');
        const name=roleName(bot),ch=repo.peek(bot.id);
        b.append(node('span','',name));
        const note=peerNote(ch) || (dupes.has(name)?bot.id:'');
        if(note)b.append(node('small','',note));
        b.title=name+' · '+bot.id;
        railList.append(b);
      }
    }
    section('最近聊过',picked);section('其他伙伴',others);
    if(!list.length)railList.append(node('p','pt-muted','没找到这位伙伴'));
    rail.scrollTop=scroll;
  }
  railSearch.oninput=paintRail;
  railSearch.onkeydown=e=>{
    if(e.isComposing || e.keyCode===229)return;
    if(e.key==='Escape'){e.stopPropagation();railSearch.value='';paintRail();input.focus();}
    if(e.key==='Enter')railList.querySelector('button')?.click();
  };
  function avatar(bot) {
    const wrap=node('span','pt-avatar');
    wrap.setAttribute('aria-hidden','true');
    wrap.innerHTML=avatarOf(bot,24);
    return wrap;
  }
  function chooseOptions(bid) {
    const list=bots(),selected=list.find(b=>b.id===bid)||list[0];
    role.disabled=!selected;
    role.value=selected?.id||'';
    if(!selected)return;
    const name=roleName(selected);
    role.setAttribute('aria-label','切换伙伴，当前为'+name);
    role.replaceChildren(avatar(selected),node('span','pt-role-label',name),node('span','pt-chevron'));
    if(popup===chooser)renderOptions();
  }
  function renderOptions() {
    const q=filter.value.trim().toLowerCase();
    const results=$('partnerOptions');
    results.replaceChildren();
    for(const bot of bots()) {
      const name=roleName(bot);
      if(q && ![name,bot.id,bot.name].some(x=>x?.toLowerCase().includes(q)))continue;
      const item=button('',()=> {
        closePopup();
        if(current)show(repo.get(bot.id));
      });
      item.dataset.partner=bot.id;
      item.setAttribute('role','option');
      item.setAttribute('aria-selected',String(bot.id===role.value));
      item.append(avatar(bot),node('span','pt-role-label',name));
      results.append(item);
    }
    if (!results.childElementCount)results.append(node('p','pt-muted','没找到这位伙伴'));
  }
  function closePopup(focus=false) {
    if(!popup)return;
    const trigger=popup===chooser?role:plus;
    popup.hidden=true;popup=null;
    trigger.setAttribute('aria-expanded','false');
    if(focus)trigger.focus({preventScroll:true});
  }
  function placePopup() {
    if(!popup)return;
    const box=view.getBoundingClientRect(),above=popup===actions;
    const rect=(above?plus:role).getBoundingClientRect();
    const inset=above?box.bottom-rect.top+7:rect.bottom-box.top+7;
    popup.style[above?'bottom':'top']=inset+'px';
    popup.style.maxHeight=Math.min(above?440:420,Math.max(60,box.height-inset-(above?36:9)))+'px';
    popup.style.left=Math.max(8,Math.min(rect.left-box.left,box.width-popup.offsetWidth-8))+'px';
  }
  function togglePopup(panel) {
    if(popup===panel){closePopup(true);return;}
    closeLibrary();closePopup();
    popup=panel;
    const pick=popup===chooser;
    (pick?role:plus).setAttribute('aria-expanded','true');
    if(pick){filter.value='';renderOptions();}
    popup.hidden=false;placePopup();
    (pick?filter:actions.querySelector('button')).focus({preventScroll:true});
    if(pick)$('partnerOptions').querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});
  }
  role.onclick=()=>togglePopup(chooser);
  plus.onclick=()=>togglePopup(actions);
  filter.oninput=renderOptions;
  actions.addEventListener('click',e=>{if(e.target.closest('button'))closePopup(true);},true);
  for(const event of ['pointerdown','focusin'])document.addEventListener(event,e=>{
    if(popup && !popup.contains(e.target) && !(popup===chooser?role:plus).contains(e.target))closePopup();
  },true);
  const reposition=new ResizeObserver(placePopup);
  for(const el of [view,role,plus,view.querySelector('.pt-header'),$('partnerComposer')])reposition.observe(el);
  view.addEventListener('keydown',e=>{
    if(e.isComposing || e.keyCode===229 || e.target.closest('dialog'))return;
    if(!popup && e.key==='ArrowDown' && (e.target===role || e.target===plus)){
      e.preventDefault();e.target.click();return;
    }
    if(!popup)return;
    if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();closePopup(true);return;}
    const list=[...popup.querySelectorAll('button:not([hidden]):not(:disabled)')];
    if(e.key==='Enter'){
      e.preventDefault();e.stopPropagation();
      if(!e.repeat)(e.target===filter?list[0]:e.target.closest('button'))?.click();
      return;
    }
    if(!['ArrowDown','ArrowUp'].includes(e.key)||!list.length)return;
    e.preventDefault();
    const i=list.indexOf(e.target);
    if(i===0 && popup===chooser && e.key==='ArrowUp'){filter.focus();return;}
    list[e.key==='ArrowDown'?(i+1)%list.length:(i<=0?list.length:i)-1].focus();
  },true);

  function closeLibrary(){
    library.hidden=true;
    $('partnerHistory').setAttribute('aria-expanded','false');
    ++queryTicket;clearTimeout(searchTimer);
  }
  function stopVoice() {
    const old=recorder;recorder=null;
    try{old?.abort();}catch{}
    $('partnerVoice').textContent='语音';
    $('partnerMic').setAttribute('aria-pressed','false');
    $('partnerMic').setAttribute('aria-label','语音输入');
    $('partnerMic').title='语音输入';
    if(current && !view.hidden)resize();
  }
  function remember() {
    if(!current || current.dead)return;
    current.top=log.scrollHeight-log.scrollTop-log.clientHeight<40?null:log.scrollTop;
    current.draft=input.value;
  }
  function show(ch) {
    closePopup();
    if(ch && ch===current && !ch.dead){spaces.go();return;}
    ++nav;opening=false;
    stopVoice();closeLibrary();remember();
    current=ch;
    spaces.attach(ch);
    if (!ch) return;
    $('partnerSpaces').hidden=$('partnerSkills').hidden=!!ch.runId;
    chooseOptions(ch.botId);
    if(!ch.runId){
      lastPartner=ch.botId;
      recent=[ch.botId,...recent.filter(id=>id!==ch.botId)].slice(0,6);
      try{
        localStorage.setItem('dimension.partner.active',lastPartner);
        localStorage.setItem('dimension.partner.recent',JSON.stringify(recent));
      }catch{}
    }
    paintRail();void syncModel(ch);
    input.value=ch.draft;
    paint(true);
    input.focus({preventScroll:true});
    void repo.load(ch,true);
  }
  function layout(compact) {
    quick=compact;
    const toWork=work().mode==='work';
    const tail=log.scrollHeight-log.scrollTop-log.clientHeight<60;
    const anchor=!tail && [...log.querySelectorAll('[data-message]')].find(n=>n.getBoundingClientRect().bottom>=log.getBoundingClientRect().top);
    const dy=anchor?anchor.getBoundingClientRect().top-log.getBoundingClientRect().top:0;
    app.classList.toggle('pt-quick',quick);
    shade.hidden=!quick;
    $('partnerMini').textContent=quick?'展开':'小窗';
    $('partnerMini').title=quick?'展开到完整伙伴页面':'快速聊天（Ctrl+Shift+K）';
    $('partnerBack').textContent=quick?'关闭':toWork?'返回工作':'返回聊天';
    entry.setAttribute('aria-pressed',String(!quick));
    if(current && !view.hidden){
      resize();
      if(anchor)log.scrollTop+=anchor.getBoundingClientRect().top-log.getBoundingClientRect().top-dy;
      else if(tail)log.scrollTop=log.scrollHeight;
      (spaces.isChat()?input:$('partnerPage')).focus({preventScroll:true});
    }
  }
  function toggleQuick(){
    if(view.hidden){enter({compact:true});return;}
    if(quick){leave();return;}
    closeLibrary();closePopup();layout(true);
  }
  entry.title='打开伙伴 · Ctrl+Shift+K 快速聊天';
  entry.setAttribute('aria-keyshortcuts','Control+Shift+K');
  shade.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();e.stopPropagation();
    leave();
  };
  $('partnerMini').onclick=()=>{closePopup();closeLibrary();layout(!quick);};
  function enter({botId,runId,messageId,compact=false}={}) {

    if(!view.hidden) { leave();return; }
    const info=work();
    lastRun=runId??info.runId;
    layout(compact);
    const preferred=bots().some(b=>b.id===lastPartner)?lastPartner:'';
    chooseOptions(botId||preferred||(info.mode==='work'?pet()?.getSelectedBotId():info.botId)||info.botId);
    if(!role.value){notify('请先添加一个聊天角色');return;}
    railSearch.value='';
    previousFocus=document.activeElement;
    const main=$('transcript');
    if(main)lastScroll={y:main.scrollTop,tail:main.scrollHeight-main.clientHeight-main.scrollTop<=36};
    pet()?.close();
    previousInert=[...workspace.children].filter(n=>n!==view && n!==shade).map(n=>[n,n.inert]);
    for(const [n] of previousInert)n.inert=true;
    app.classList.add('in-partners');
    view.hidden=false;
    if(!compact && window.matchMedia('(max-width: 960px)').matches && !app.classList.contains('is-sidebar-collapsed'))
      $('sidebarCollapseBtn')?.click();
    // Only expanding a task popover opens a task-scoped channel.
    show(repo.get(role.value,runId||''));
    if(messageId) {
      const ch=current;
      void ch.request?.then(()=>{
        if(ch!==current || view.hidden)return;
        const row=[...log.querySelectorAll('[data-message]')].find(el=>el.dataset.message===messageId);
        (row?.querySelector('.pt-findings')||row)?.scrollIntoView({block:'center'});
      });
    }
    void checkPending();
  }
  function leave(restore=true) {
    if(view.hidden)return;
    ++nav;opening=false;
    remember();stopVoice();closeLibrary();closePopup();
    for(const dlg of view.querySelectorAll('dialog[open]'))dlg.close();
    for(const [e,before] of previousInert)e.inert=before;
    previousInert=[];
    view.hidden=true;
    clearTimeout(approvalTimer);
    spaces.attach(null);
    quick=false;shade.hidden=true;
    app.classList.remove('in-partners','pt-quick');
    entry.setAttribute('aria-pressed','false');
    if(current && !current.dead) {
      pet()?.refreshPartner?.(current);
    }
    current=null;
    if(restore && lastScroll && !lastScroll.tail && $('transcript'))$('transcript').scrollTop=lastScroll.y;
    if(restore) (previousFocus?.isConnected && previousFocus.getClientRects().length?previousFocus:entry).focus({preventScroll:true});
  }
  // Only observe width changes. A height change is often caused by resize() itself.
  let oldWidth;
  new ResizeObserver(([entry])=>{
    if(view.hidden || oldWidth===entry.contentRect.width)return;
    oldWidth=entry.contentRect.width;resize();
  }).observe(input);
  function resize() {
    if(current && !current.runId && !view.hidden && railNote!==peerNote(current))paintRail();
    input.style.height='auto';
    input.style.height=Math.min(168,input.scrollHeight)+'px';
    const recover=$('partnerNotice').querySelector('.pt-recover');
    if(recover)recover.disabled=!!(current?.busy||current?.sending||current?.uploads);
    const hasText=!!(input.value.trim() || current?.files.length);
    $('partnerMic').hidden=hasText && !recorder;
    $('partnerSend').hidden=!hasText || !!recorder;
    $('partnerSend').disabled=!current || current.busy || current.sending || current.otherBusy || !!current.uploads ||
      (!input.value.trim() && !current.files.length);
  }
  function refreshApproval() {
    const approval=$('partnerApproval');
    approval.hidden=view.hidden || !work().approval;
    const container=spaces.isChat()?view.querySelector('.pt-bottom'):view.querySelector('.pt-approval-slot');
    if(approval.parentNode!==container)container.prepend(approval);
  }
  $('partnerApproval').onclick=()=>leave();
  function preview() {
    const ch=current,files=$('partnerFiles');
    files.replaceChildren();
    if(ch.skill){
      const selected=button(ch.skill.title+'　×',()=>{
        if(ch!==current)return;
        ch.skill=null;preview();input.focus();
      },'pt-skill-chip');
      selected.setAttribute('aria-label','移除技能 '+ch.skill.title);
      selected.title='只用于这次提问，点此移除并保留文字';
      files.append(selected);
    }
    if(ch.focus){
      const job=ch.focus;
      const chip=button((job.mode==='takeover'?'接手':'查看')+' · '+ownerName(job.botId)+' · '+cardTitle(job)+'　×',
        ()=>pinReference(ch,null),'pt-reference');
      chip.title='取消关联这项工作';files.append(chip);
    }
    if(ch.quote) files.append(button('引用　'+ch.quote.text.slice(0,55)+'　×',()=>{ch.quote=null;preview();}));
    for(const file of ch.files) files.append(button(file.name+'　×',()=>{
      ch.files=ch.files.filter(f=>f!==file);preview();
    }));
    if(ch.uploads)files.append(node('span','','正在添加 '+ch.uploads+' 个附件…'));
    files.hidden=!files.childElementCount;
    resize();
  }
  // Reveal just the opened receipt without jumping to the latest message.
  // Do this on a real summary activation, never when repaint restores state.
  log.addEventListener('click',event=>{
    const summary=event.target.closest('summary');
    if(!summary)return;
    const details=summary.parentElement;
    if(details.open || !details.matches('.pt-calc,.pt-evidence,.pt-trace,.pt-more-todos'))return;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(!details.isConnected||!details.open||!spaces.isChat()||view.hidden)return;
      const box=log.getBoundingClientRect(),item=details.getBoundingClientRect();
      const rowEnd=details.closest('.pt-row')?.getBoundingClientRect().bottom??item.bottom;
      const reveal=rowEnd-item.bottom<=65?rowEnd:item.bottom;
      const shift=Math.min(reveal-box.bottom+12,item.top-box.top-8);
      if(shift>0)log.scrollBy({top:shift,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
    }));
  });
  function paint(fresh=false) {
    if(!current || view.hidden)return;
    const ch=current;
    const tail=fresh?ch.top===null:log.scrollHeight-log.scrollTop-log.clientHeight<75;
    const y=fresh?ch.top:log.scrollTop;
    const body=node('div','pt-body');
    const scope=$('partnerScope');
    scope.hidden=!lastRun;
    scope.textContent=ch.runId?'返回伙伴聊天':'当前任务的旁聊';
    $('partnerMode').textContent=ch.runId?'当前任务旁聊':'';
    $('partnerMode').hidden=!ch.runId;
    input.placeholder='和 '+($('partnerRole').querySelector('.pt-role-label')?.textContent||'伙伴')+' 聊聊…';
    const notice=$('partnerNotice');
    notice.replaceChildren();
    if(ch.unsent?.length){
      const recover=button('找回未发草稿',()=>{
        if(ch!==current||!ch.unsent.length||ch.busy||ch.sending||ch.uploads)return;
        const prior=ch.unsent.shift();
        if(input.value||ch.files.length||ch.skill||ch.quote||ch.focus){
          ch.unsent.push({draft:input.value,files:ch.files,skill:ch.skill,quote:ch.quote,focus:ch.focus});
        }
        Object.assign(ch,prior);input.value=ch.draft;paint();input.focus();
      });
      recover.className='pt-recover';notice.append(recover);
    }
    if(ch.error){
      notice.append(node('span','',ch.error),button('重新读取',()=>void repo.load(ch,true)));
    } else if(ch.otherBusy)notice.append('这位伙伴还在另一个窗口回复。');
    refreshApproval();
    notice.hidden=!notice.childNodes.length;
    const rows=ch.pending?[...ch.rows,ch.pending]:ch.rows;
    if(!rows.length){
      const empty=node('div','pt-welcome');
      const name=role.querySelector('.pt-role-label')?.textContent||'伙伴';
      empty.append(node('h2','',!ch.ready&&!ch.error?'正在读取对话…':ch.runId?'这份工作，想了解什么？':'我是 '+name));
      if(ch.ready){
        empty.append(node('p','',ch.runId?'我可以帮你查进度、读记录，或整理下一步。':'想聊点什么，还是一起把手头的事理一理？'));
        const suggest=node('div','pt-suggestions');
        for(const [title,prompt] of (ch.runId?
          [['看进展','刚才这个任务做到哪了？'],['解释报错','帮我看看最近的报错，用简单的话解释一下。'],['准备草稿','把这次任务下一步需要做的事整理成一份提示词草稿。']]:
          [['查点资料','lookup'],['接手工作','job'],['挑点东西','shop'],['定个提醒',''],['选用技能','skills']]))
          suggest.append(button(title,async()=>{
            if(prompt==='skills')return spaces.go('ideas',!input.value.trim());
            if(!prompt)return reminderDialog();
            if(prompt==='lookup'||prompt==='shop')return lookupDialog(prompt==='shop'?'shopping':'info');
            if(prompt==='job'){
              try {
                const job=await pickReference(ch,{mode:'takeover'},true);
                if(!job||current!==ch)return;
                pinReference(ch,job);
                if(!input.value)input.value='看看这项工作的进展，你来接手，先帮我准备好下一步。';
              }catch(err){message(err);return;}
            }else if(!input.value)input.value=prompt;
            ch.draft=input.value;resize();input.focus();
          }));
        empty.append(suggest);
      }
      body.append(empty);
    }
    const expanded=new Set([...log.querySelectorAll('details[open]')].map(x=>x.dataset.id));
    let lastTime;
    rows.forEach((row,i)=>{
      const when=row.ts && new Date(row.ts);
      if(when && Number.isFinite(+when)){
        if(!lastTime || +when-lastTime>=30*60000 || when.toDateString()!==lastTime.toDateString()){
          const today=when.toDateString()===new Date().toDateString();
          const time=node('time','pt-stamp',today?'今天 '+when.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):stamp(when));
          time.dateTime=when.toISOString();body.append(time);
        }
        lastTime=when;
      }
      const mine=row.role==='user';
      const line=node('article',mine?'pt-row pt-mine':'pt-row');
      line.dataset.message=row.id;
      if(row.quote)line.append(node('blockquote','',row.quote.text));
      if(row.files)for(const f of row.files) {
        const a=node('a','pt-attachment',f.name);
        a.href='/api/dimension/chat/attachments/'+encodeURIComponent(f.fileId);
        a.download=f.name;line.append(a);
      }
      if(row.toolCalls?.length){
        const record=partnerEvidence(row,expanded);
        const guide=partnerSkill(record.dataset.guide);
        if(guide && !ch.runId && !row.reference){
          record.append(button('再用一次「'+guide.title+'」',()=>{
            if(ch!==current || ch.dead)return;
            if(ch.focus){notify('请先取消关联工作，再选技能。');return;}
            ch.skill=guide;preview();input.focus();
          },'pt-reuse'));
        }
        line.append(record);
      }
      const content=node('div','pt-text');
      if(mine)content.textContent=row.text;
      else renderRichMessage(content,row.text||'');
      line.append(content);
      if(!mine){
        appendCalculations(line,row,expanded);
        if(!ch.runId && !row.reference && row.checklist?.items?.length){
          const draft=spaces.checklist(ch,row);
          for(const d of draft.querySelectorAll('details'))d.open=expanded.has(d.dataset.id);
          line.append(draft);
        }
        renderSources(line,row,ch,expanded);
      }
      if(!mine && row.reference)renderJob(line,ch,row);
      if(!mine && !row.reference && row.intervention?.directive && !ch.runId){
        const note=node('details','pt-calc pt-brief');
        note.dataset.id=row.id+'-brief';note.open=expanded.has(note.dataset.id);
        const copy=button('复制草稿',async()=>{
          try{await navigator.clipboard.writeText(row.intervention.directive);notify('已复制工作草稿');}
          catch{notify('复制失败，请选中文字复制');}
        });
        note.append(node('summary','','工作草稿 · 尚未发送'),node('p','',row.intervention.directive),copy);
        line.append(note);
      }
      if(row.id!=='pending'){
        const tools=node('div','pt-row-tools');
        tools.append(button('复制',async()=>{try{await navigator.clipboard.writeText(row.text);notify('已复制');}catch{notify('复制失败，请选中文字复制');}}),
          button('引用',()=>{ch.quote={id:row.id,text:row.text,role:row.role};preview();input.focus();}));
        if(mine && !ch.runId)tools.append(button('记住',()=>rememberNote(ch,row.text)));
        if(!mine && i===rows.length-1 && !ch.busy && !ch.otherBusy)tools.append(button('重新生成',()=>void submit(row.id)));
        if(!ch.runId && row.text)tools.append(spaces.bookmark(ch,row));
        if(!mine && !row.reference && work().scope && (row.intervention?.directive || ch.runId))tools.append(button('放入工作草稿',()=>{
          const context=work();
          if(!context.scope || (ch.runId && ch.runId!==context.runId)){notify('请回到原任务再放入草稿');return;}
          leave(false);
          void pet()?.playPromptAnimation(row.intervention?.directive||row.text);
        }));
        line.append(tools);
        if(row.reminder) {
          const card=node('div','pt-reminder-card');
          card.append(node('strong','',row.reminder.message),node('span','',new Date(row.reminder.when).toLocaleString()),
            button('查看并确认',()=>reminderDialog(row.reminder,row.id)));
          line.append(card);
        }
      }
      body.append(line);
    });
    if(ch.busy)body.append(node('div','pt-busy',ch.pending?.lookup?'正在查询…':ch.pending?.skillId?'正在用「'+(partnerSkill(ch.pending.skillId)?.title||'所选技能')+'」整理…':'正在回复…'));
    log.replaceChildren(body);
    log.classList.toggle('is-empty',!rows.length);
    preview();
    log.scrollTop=tail?log.scrollHeight:y||0;
  }
  // Resolve direct requests locally. Never let a model choose a person's
  // transcript or silently guess which of several jobs the user meant.
  const refFields=ref=>({runId:ref.runId,botId:ref.botId,mode:ref.mode});
  const ownerName=id=>{const bot=bots().find(item=>item.id===id);return bot?roleName(bot):'';};
  const normal=s=>String(s||'').normalize('NFKC').toLowerCase().trim();
  const statusLabel=s=>({running:'进行中',queued:'排队中',planning:'规划中',waiting:'等待中',
    'waiting-approval':'待确认',completed:'已完成',cancelled:'已取消',failed:'未完成',paused:'已暂停',stopped:'已停止',blocked:'受阻',partial:'部分完成',interrupted:'已中断',stopping:'正在停止'}[s]||s);
  const isHandoff=text=>/(继承|接手|接管|交接给你|接着做|接着来|接着干|替[他她它]继续|换你来|你来继续|take\s*over|pick up)/i.test(text)
    && !/(不|别|无需|不用|不要|不必|暂缓|没有让你|先别|不要你|无需你|不用你).{0,5}(继承|接手|接管|继续|接着|换你|take\s*over)/i.test(text);
  const vaultRequest=text=>/^(?:(?:麻烦|请|你|帮我|可以|我想|我要|在本机|把|给我|一下)*)(?:保存|管理|添加|设置|记住|存|生成|换)(?:一下|个|一个|随机|我的|账号|网站|新|登录|的)*(?:密码|口令)(?:吗|吧|好吗)?[？。！! ?]*$/.test(text) ||
    /^(?:(?:帮我|请|我想|我要|去|打开|查看|管理|进入|用|用下|使用|本机|我的|一下|找|下|个)*)(?:密码库|密码保存库|密码管理器)[。！! ]*$/.test(text);
  // Common accidental pastes. The vault has separate native controls and
  // intentionally has no getter, autofill or prompt interface.
  const credentialText=text=>/(?:密码|口令|pass(?:word|phrase|wd)|pwd)\s*(?:是(?!什么|怎么|如何|多少|否)|为(?!什么)|[:=：])\s*['"“”]?\S{3,}/i.test(text.normalize('NFKC')) ||
    /(?:^|\s)(?:api[_ -]?key|access[_ -]?token|secret[_ -]?key)\s*[:=]\s*['"]?[a-z0-9._+-]{12,}/i.test(text);
  function taskIntent(raw,receiver) {
    if(raw.includes('\n以下是我选取的对话节选，仅供参考。'))return;
    const text=normal(raw);
    const mode=isHandoff(text)?'takeover':'view';
    const requested=/(查看|看[下看一眼]|查[看一下查]|读[取一下]|帮我看|说说|跟进|复盘|进[展度]|做[完到]哪|怎么样了|完成了[吗没]|做到哪|show|check|review|status)/i.test(text);
    if(!requested && mode!=='takeover')return;
    if(/(?:不要|无需|别|不用|禁止).{0,4}(?:看|读|查|跟进|接手|接管|继承)/.test(text) && mode==='view' && !/只(?:要|是)?(?:看|查)/.test(text))return;
    const excerpt=/(之前聊|聊天|对话|聊的|聊过|讨论过|讨论的|商量的)/.test(text);
    if(!excerpt && !/(?:任务|工作|项目|进度|进展|交付|做到哪|work|task|progress)/i.test(text))return;
    const matches=[];
    for(const bot of bots()){
      const names=[roleName(bot),bot.name,bot.id,bot.id.replace(/^ai-/,'')].map(normal).filter(x=>x && x.length<=80);
      if(bot.id==='ai-gpt')names.push('chatgpt');
      // Prefer a name used as the owner ("Gemini 的任务") to a vocative.
      let score=0;
      for(const name of new Set(names)){
        let i=-1;
        while((i=text.indexOf(name,i+1))>=0){
          const end=i+name.length;
          if(/^[\w-]+$/.test(name) && (/\w/.test(text[i-1]||'')||/\w/.test(text[end]||'')))continue;
          const after=text.slice(end).trimStart();
          score=Math.max(score,/^(?:的|那|刚才|之前|上[次个]|负责|['’]s)/.test(after)?3:
            /^(?:任务|项目|工作|进[度展]|task)/.test(after)?2:bot.id!==receiver?1:0);
        }
      }
      if(score)matches.push({id:bot.id,score});
    }
    const best=Math.max(...matches.map(x=>x.score));
    const owners=matches.filter(x=>x.score===best).map(x=>x.id);
    if(!owners.length)return;
    return {owners,mode,excerpt};
  }
  function cardTitle(job){
    return (job.customTitle||job.titleText||job.title||job.text||'未命名任务').trim().replace(/\s+/g,' ').slice(0,100);
  }
  async function prepareExcerpt(ch,intent) {
    const ticket=nav,draft=input.value;
    const dlg=openDialog('选一段对话给 '+ownerName(ch.botId),true);
    const source=node('select'),list=node('div','pt-job-list thin-scroll');
    const label=node('p','','只会把选中的一问一答放到输入框，编辑后由你发送。不会附带文件或记忆。');
    source.setAttribute('aria-label','来源伙伴');
    const options=bots().filter(b=>b.id!==ch.botId && (!intent.owners || intent.owners.includes(b.id)));
    for(const b of options){
      const name=roleName(b);
      source.append(new Option(options.filter(x=>roleName(x)===name).length>1?name+' · '+b.id:name,b.id));
    }
    const sample=node('textarea','pt-excerpt');
    sample.rows=6;sample.readOnly=true;sample.hidden=true;sample.setAttribute('aria-label','将进入草稿的内容');
    const footer=node('div','pt-dialog-actions');
    const insert=button('放入输入框',()=>{
      if(ticket!==nav || current!==ch || input.value!==draft || ch.dead || !sample.value){
        notify('输入框有变化，已保留原文。');dlg.close();return;
      }
      ch.focus=null;
      input.value=ch.draft=[draft.trim()||'请根据下面这段对话，接着帮我处理这件事。',sample.value].join('\n\n');
      dlg.close();paintRail();preview();input.focus();
    },'pt-primary');
    const back=button('重新选',()=>{sample.value='';sample.hidden=back.hidden=true;list.hidden=false;insert.disabled=true;source.disabled=false;});
    back.hidden=true;insert.disabled=true;
    footer.append(button('取消',()=>dlg.close()),back,insert);
    dlg.append(label,source,list,sample,footer);
    let generation=0;
    async function browse(){
      const version=++generation;
      const botId=source.value;
      if(!botId){list.textContent='暂时没有其他伙伴';return;}
      list.textContent='正在读取…';
      try{
        const {items}=await repo.command({botId,action:'excerpts'});
        if(version!==generation || !dlg.open || ticket!==nav || current!==ch)return;
        list.replaceChildren();
        for(const item of items){
          const b=button('',()=>{
            sample.value=['以下是我选取的对话节选，仅供参考。','我说：'+item.question,ownerName(botId)+' 说：'+item.answer].join('\n');
            sample.hidden=back.hidden=false;list.hidden=true;source.disabled=true;insert.disabled=false;
            sample.scrollTop=0;
          },'pt-job');
          b.append(node('span','',item.question.slice(0,120)),node('small','',stamp(item.at)+' · '+item.answer.slice(0,80)));
          list.append(b);
        }
        if(!items.length)list.textContent='这个伙伴当前没有可以转接的对话。';
      }catch(err){if(version===generation)list.textContent=petRequestError(err,'暂时无法读取这位伙伴的记录。');}
    }
    source.onchange=browse;
    dlg.showModal();await browse();
  }


  function chooseJob(ch,jobs,intent){
    return new Promise(resolve=>{
      const dlg=openDialog(intent.mode==='takeover'?'接手哪一项工作？':'查看哪一项工作？',true);
      const find=node('input');find.type='search';find.placeholder='搜索伙伴、任务名称或编号';find.setAttribute('aria-label',find.placeholder);
      const list=node('div','pt-job-list thin-scroll');
      const foot=node('div','pt-dialog-actions');
      foot.append(button('取消',()=>dlg.close()),button('从伙伴对话选取',()=>{answer='excerpt';dlg.close();}));
      dlg.append(node('p','',intent.owners?.length?'只会读取选中的任务。':'选择后可继续输入问题，伙伴只会读取这项工作的资料。'),find,list,foot);
      let answer=null;
      dlg.onclose=()=>{dlg.remove();resolve(current===ch?answer:null);};
      function render(){
        list.replaceChildren();
        for(const job of jobs){
          const name=ownerName(job.botId);
          if(!normal([name,job.botId,cardTitle(job),job.id].join(' ')).includes(normal(find.value)))continue;
          const b=button('',()=>{answer=job;dlg.close();},'pt-job');
          b.dataset.run=job.id;
          b.append(node('span','',cardTitle(job)),node('small','',[name,statusLabel(job.status),
            stamp(job.updatedAt||job.createdAt),job.id.slice(-8)].join('  ·  ')));
          list.append(b);
        }
        if(!list.childElementCount)list.append(node('p','',jobs.length?'没有匹配的工作任务':'还没有独立工作任务，可以从伙伴对话选一段。'));
      }
      find.oninput=render;render();dlg.showModal();find.focus();
    });
  }
  async function pickReference(ch,intent,manual=false){
    const ticket=nav;
    if(intent.excerpt){await prepareExcerpt(ch,intent);return null;}
    const {items}=await api('/api/dimension/work/catalog');
    if(ticket!==nav || current!==ch || ch.dead)return null;
    const allowed=new Set(intent.owners||bots().map(b=>b.id));
    const jobs=items.filter(x=>allowed.has(x.botId) && x.id && !x.groupId && !x.legacyGroupReadOnly && !x.draft && !x.isDraft);
    if(!jobs.length && intent.owners?.length===1 && intent.owners[0]!==ch.botId){
      await prepareExcerpt(ch,intent);return null;
    }
    const job=jobs.length===1 && !manual?jobs[0]:await chooseJob(ch,jobs,intent);
    if(!job || ticket!==nav || current!==ch || ch.dead)return null;
    if(job==='excerpt'){await prepareExcerpt(ch,intent);return null;}
    return {botId:job.botId,runId:job.id,mode:intent.mode,title:cardTitle(job)};
  }
  function pinReference(ch,job) {
    if(job && ch.skill){ch.skill=null;notify('已关联工作，原文已保留。核对后再发送。');}
    ch.focus=job;
    if(ch===current){preview();input.focus();}
  }
  async function linkJob(){
    if(!current)return;
    if(current.runId)show(repo.get(current.botId));
    const ch=current;
    try{
      const job=await pickReference(ch,{mode:'view'},true);
      if(job && ch===current)pinReference(ch,job);
    }catch(err){message(err);}
  }
  function renderJob(line,ch,row) {
    const job=row.reference,who=ownerName(job.botId)||job.name;
    const card=node('section','pt-linked');
    const heading=node('div','pt-linked-heading');
    heading.append(node('span','',who+' 的工作'),node('span','',statusLabel(job.status)));
    card.append(heading,node('strong','',cardTitle(job)));
    const controls=node('div','pt-card-actions');
    const link=button('继续问这项工作',()=>pinReference(ch,{...job,mode:'view'}));
    controls.append(link);
    if(job.mode==='takeover'){
      const target=ownerName(ch.botId);
      const place=button('交给 '+target+' · 审阅草稿',async()=>{
        const ticket=nav;
        place.disabled=true;
        try {
          const {reference:live,project,review}=await repo.command({action:'reference',botId:ch.botId,reference:refFields(job)});
          if(ch!==current || ch.dead || ticket!==nav || !place.isConnected)return;
          if(live.seq!==job.seq || live.status!==job.status){
            pinReference(ch,{...job,mode:'takeover'});
            notify('原任务有新进展，请先问我最新情况，再准备接手。');return;
          }
          if(review.active){
            notify('原任务仍在运行或等待确认。请先在 Work 里停止或完成它，避免两边同时改文件。');return;
          }
          const details=row.intervention?.directive||row.text;
          const draft=['请接手 '+who+' 的工作「'+cardTitle(live)+'」。',
            '来源任务 '+live.runId+'，记录状态为'+statusLabel(live.status)+'。',
            project?'原工作目录 '+project:'',
            '请先核对当前文件和验收情况，保留已有改动，只继续未完成的部分。以下是交接资料，涉及权限和外部操作仍按我的要求处理。',
            review.initial?'最初要求（节选）\n'+review.initial:'',
            review.latest && review.latest!==review.initial?'最新要求（节选）\n'+review.latest:'',
            review.answer?'上次答复（节选，需核实）\n'+review.answer:'',
            review.artifacts?.length?'已记录的交付物（需检查）\n'+review.artifacts.join('\n'):'',
            '接手建议\n'+details].filter(Boolean).join('\n\n');
          leave(false);
          await prepareWork(ch.botId,draft);
        }catch(err){message(err,'暂时无法准备接手草稿，请回到原任务核对。');}
        finally{place.disabled=false;}
      },'pt-handoff');
      controls.append(place);
    }
    card.append(controls);line.append(card);
  }
  async function openVault(){
    stopVoice();
    try{await post(api,'/api/dimension/partners/vault',{});}
    catch(err){message(err,'无法打开本机密码库。');}
  }
  async function chooseModel(){
    const ch=current;
    if(!ch)return;
    const dlg=openDialog('切换伙伴模型');
    const list=node('div','pt-job-list thin-scroll');
    const status=node('p','','只更改 '+ownerName(ch.botId)+' 的伙伴对话。Chat 和 Work 保持原设置。');
    const filters=node('input');filters.type='search';filters.placeholder='搜索已配置的模型';
    filters.setAttribute('aria-label',filters.placeholder);
    const cancel=button('关闭',()=>dlg.close());
    const choices=[{label:'跟随角色设置'},...modelChoices()];
    function render(){
      list.replaceChildren();
      for(const item of choices) {
        if(filters.value && !normal(item.label+' '+(item.providerId||'')).includes(normal(filters.value)))continue;
        const option=button('',async()=>{
          if(ch!==current || ch.dead || ch.busy || ch.sending){status.textContent='请等当前回复完成。';return;}
          list.inert=true;
          try {
            const next=await repo.command({botId:ch.botId,action:'setModel',providerId:item.providerId||'',model:item.model||''});
            modelByBot.set(ch.botId,next);
            if(current?.botId===ch.botId)paintModel();
            dlg.close();
          }catch(err){status.textContent=petRequestError(err,'模型暂不可用。');}
          finally{list.inert=false;}
        },'pt-job');
        option.append(node('span','',item.label));
        if(item.providerId)option.append(node('small','',item.providerId));
        const currentModel=modelByBot.get(ch.botId);
        option.setAttribute('aria-pressed',String((currentModel?.providerId||'')===(item.providerId||'') && (currentModel?.model||'')===(item.model||'')));
        list.append(option);
      }
    }
    const footer=node('div','pt-dialog-actions');footer.append(cancel);
    filters.oninput=render;render();dlg.append(status,filters,list,footer);dlg.showModal();filters.focus();
  }
  const modelByBot=new Map();
  function paintModel(){
    const item=modelByBot.get(current?.botId),b=$('partnerModel');
    b.replaceChildren(node('span','',item?.model||'跟随角色'));
    b.title=item?.providerId?item.providerId+' · '+item.model:'模型跟随角色设置';
    b.setAttribute('aria-label','切换伙伴模型，'+b.title);
  }
  async function syncModel(ch){
    paintModel();
    const before=modelByBot.get(ch.botId);
    try {
      const model=await repo.command({botId:ch.botId,action:'model'});
      if(modelByBot.get(ch.botId)===before)modelByBot.set(ch.botId,model);
      if(ch===current)paintModel();
    }catch{}
  }


  async function submit(regenerate) {
    const ch=current;
    if(!ch||!spaces.isChat()||ch.busy||ch.sending||ch.otherBusy||ch.uploads||ch.resolving)return;
    closePopup();
    stopVoice();
    const text=input.value.trim();
    if(!regenerate && !text && !ch.files.length)return;
    if(!regenerate && vaultRequest(text)){
      input.value=ch.draft='';resize();void openVault();return;
    }
    if(!regenerate && credentialText(text)){notify('请在本机密码库里输入密码，这条内容没有发送。');void openVault();return;}
    let reference;
    if(!regenerate) {
      const intent=taskIntent(text,ch.botId);
      if(intent && ch.runId){
        const personal=repo.get(ch.botId);
        if(personal.draft || personal.skill || ch.files.length || ch.quote || ch.uploads || personal.files.length || personal.quote || personal.busy){
          notify('请先返回伙伴聊天。当前旁聊的文字和附件已保留。');return;
        }
        input.value='';ch.draft='';show(personal);input.value=personal.draft=text;preview();
        return submit();
      }
      const draft=input.value,ticket=nav;
      let chosen=ch.focus;
      const last=!text.includes('以下是我选取的对话节选，仅供参考。') && ch.rows.at(-1)?.reference;
      if(!intent && !ch.skill && !chosen && last && (isHandoff(text) || /^(那|所以|然后|现在|它|这个|这项|还|那它|那这个)?(还要多久|下一步|现在进度|做完了吗|进展如何|接下来|做到哪|还有什么|剩下什么|怎么继续)/.test(text)))
        chosen={...last,mode:'view'};
      if(intent){
        ch.resolving=true;
        try{
          chosen=await pickReference(ch,intent);
          if(!chosen || ticket!==nav || current!==ch || draft!==input.value || ch.busy || ch.sending || ch.uploads)return;
        }catch(err){message(err);return;}
        finally{ch.resolving=false;}
      }
      if(chosen) {
        if(ch.skill){pinReference(ch,chosen);return;}
        if(isHandoff(text))chosen={...chosen,mode:'takeover'};
        if(/只看|不要接手|先别接手|不用接手/.test(text))chosen={...chosen,mode:'view'};
        reference=refFields(chosen);
        ch.focus=chosen;
      }
    }
    const files=ch.files,quote=ch.quote,draft=input.value,skill=ch.skill,focus=ch.focus;
    if(!regenerate) { input.value='';ch.files=[];ch.quote=null;ch.skill=null;ch.focus=null; }
    input.focus();preview();
    const sent=await repo.send(ch,text,{regenerate,reference,skillId:regenerate?undefined:skill?.id,files:regenerate?undefined:files,quoteId:regenerate?undefined:quote?.id,mode:'chat'},
      {original:draft,restoreDraft:false});
    if(!sent && !regenerate && !ch.dead) {
      // A new draft belongs to the user. Never attach an earlier turn's
      // files, quotation, work reference or skill to it after a late failure.
      if((ch.draft&&ch.draft!==draft)||ch.skill||ch.focus||ch.files.length||ch.quote||ch.uploads){
        (ch.unsent??=[]).push({draft,files,quote,skill,focus});
        if(ch===current)paint();
      }else{
        Object.assign(ch,{draft,files,quote,skill,focus});
        if(ch===current && !input.value)input.value=ch.draft;
      }
    }
    if(ch===current){preview();if(sent)log.scrollTop=log.scrollHeight;}
  }
  async function addFiles(selected) {
    const ch=current;
    if(!ch || !selected.length)return;
    if(ch.error && ch.ready){ch.error='';paint();}
    if(ch.files.length+ch.uploads+selected.length>12){notify('每条消息最多 12 个附件');return;}
    ch.uploads+=selected.length;preview();
    for(const file of selected){
      try{
        if(!file.size || file.size>32*1024*1024)throw new Error('请选择非空且不超过 32 MB 的文件');
        const ref=await upload(file);
        if(!ch.dead)ch.files.push(ref);
      }catch(err){if(!ch.dead)ch.error=file.name+' · '+petRequestError(err,'添加失败');}
      finally{ch.uploads--;if(ch===current){if(ch.error)paint();else preview();}}
    }
  }
  async function navigate(action,id) {
    if(opening || !current)return;
    const ch=current,ticket=++nav;
    opening=true;
    try{
      const doc=await repo.command({action,id,botId:ch.botId});
      if(ticket!==nav || ch!==current)return;
      show(repo.select(doc));
    }catch(err){message(err);}
    finally{if(ticket===nav)opening=false;}
  }
  async function list(){
    if(library.hidden || !current)return;
    const seq=++queryTicket,ch=current,items=$('partnerItems');
    try{
      const {items:rows}=await repo.command({botId:ch.botId,action:'list',query:$('partnerSearch').value,archived});
      if(seq!==queryTicket || ch!==current)return;
      items.replaceChildren();
      if(!archived && lastRun)items.append(button('回到当前任务旁聊',()=>show(repo.get(ch.botId,lastRun)),'pt-task'));
      for(const doc of rows){
        const row=node('div','pt-item');
        const go=button(doc.title,()=>void navigate('select',doc.id),'pt-open');
        go.disabled=archived;
        go.dataset.thread=doc.id;
        if(doc.preview)go.append(node('small','',doc.preview));
        row.append(go);
        const update=async fields=>{
          try{
            const result=await repo.command({action:'update',id:doc.id,botId:ch.botId,...fields});
            if(current!==ch)return;
            if(doc.id===ch.id && fields.archived){
              const next=await repo.command({action:'open',botId:ch.botId});
              if(ch===current)show(repo.select(next));
            }else if(fields.archived===false)void navigate('select',result.id);
            else void list();
          }catch(err){message(err);}
        };
        if(!archived)row.append(button(doc.pinned?'取消置顶':'置顶',()=>void update({pinned:!doc.pinned})));
        row.append(button(archived?'恢复':'归档',()=>void update({archived:!archived})));
        items.append(row);
      }
      if(!rows.length)items.append(node('p','pt-muted',$('partnerSearch').value?'没有匹配的对话':archived?'还没有归档对话':'还没有日常对话'));
    }catch(err){if(seq===queryTicket)items.textContent=petRequestError(err,'暂时读不到对话记录');}
  }
  function voice() {
    if(recorder){stopVoice();return;}
    input.focus();
    const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
    const fallback=()=>notify('光标已放进输入框，按 Win + H 使用 Windows 语音输入。');
    if(!Speech)return fallback();
    const ch=current;
    try{
      const mic=new Speech();
      mic.lang=navigator.language||'zh-CN';mic.continuous=false;mic.interimResults=false;
      recorder=mic;
      mic.onresult=e=>{
        if(mic!==recorder||current!==ch || view.hidden)return;
        const text=e.results[0]?.[0]?.transcript||'';
        input.setRangeText(text,input.selectionStart,input.selectionEnd,'end');
        ch.draft=input.value;resize();
      };
      mic.onerror=()=>{if(mic===recorder){stopVoice();fallback();}};
      mic.onend=()=>{if(mic===recorder)stopVoice();};
      mic.start();$('partnerVoice').textContent='停止';
      $('partnerMic').setAttribute('aria-pressed','true');
      $('partnerMic').setAttribute('aria-label','停止语音输入');
      $('partnerMic').title='停止语音输入';
      resize();
    }catch{stopVoice();fallback();}
  }

  function merchantLink(raw,title,cls='') {
    try {
      const u=new URL(raw);
      if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.port||!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)||
         /\.(localhost|local|internal|test|invalid)$/.test(u.hostname))return null;
      const a=node('a',cls,title||u.hostname);
      a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';
      a.href=u.href;a.title=u.hostname;
      return a;
    }catch{return null;}
  }
  const money=fen=>'¥'+(fen/100).toLocaleString('zh-CN',{maximumFractionDigits:2});
  const stamp=at=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  function offerDetails(ch,row,group,item){
    if(!ch || ch!==current || ch.dead)return;
    const link=merchantLink(item.url,'打开商家页面');
    if(!link)return;
    const dlg=openDialog('商品详情');
    dlg.classList.add('pt-offer-detail');
    const heading=node('div','pt-price');
    heading.append(node('b','',item.priceFen?money(item.priceFen):'价格待确认'),node('span','',item.source));
    const caption=node('div','pt-product-name',item.title);
    const meta=node('dl','pt-product-meta');
    for(const [key,value] of [['商家',link.hostname],['查询时间',group.checkedAt?stamp(group.checkedAt):'未提供'],
      ['单件预算',group.maxYuan?money(Math.round(group.maxYuan*100)):'未设置']]){
      meta.append(node('dt','',key),node('dd','',value));
    }
    const info=node('p','','这里显示查询时的标价。规格、库存和实际支付金额以商家页面为准。');
    const foot=node('div','pt-dialog-actions');
    foot.append(button('返回',()=>dlg.close()),saveOffer(ch,row,item,dlg),link);
    dlg.append(heading,caption,meta,info,foot);dlg.showModal();
  }
  function offerCard(item,controls,preview) {
    const link=merchantLink(item.url,item.title,'pt-offer-title');
    if(!link)return null;
    const card=node('div','pt-offer');
    const p=node('div','pt-price');
    p.append(node('b','',item.priceFen?money(item.priceFen):'价格待确认'),node('span','',item.source));
    const title=preview?button(item.title,preview,'pt-offer-preview'):link;
    if(preview){title.setAttribute('aria-haspopup','dialog');title.title='查看商品详情';}
    card.append(p,title);
    const footer=node('div','pt-card-actions');
    footer.append(...controls,merchantLink(item.url,'去购买'));
    card.append(footer);
    return card;
  }
  function saveOffer(ch,row,item,modal){
    const add=button('加入清单',async()=>{
      if(ch.dead||ch!==current)return;
      add.disabled=true;
      try{
        await repo.command({action:'saveOffer',botId:ch.botId,runId:ch.runId,id:ch.id,messageId:row.id,url:item.url});
        add.textContent='查看清单';add.onclick=()=>{modal?.close();void basket(ch);};
        if(ch===current)notify('已存入这位伙伴的购物清单');
      }catch(err){message(err,'没能保存商品');}finally{add.disabled=false;}
    });
    return add;
  }
  function renderSources(line,row,ch,expanded) {
    const groups=[...(row.lookups||[])];
    if(row.webSources?.some(i=>i.url))groups.push({items:row.webSources,links:[],query:'参考来源'});
    groups.forEach((group,index)=>{
      const shopping=group.kind==='shopping',items=group.items||[];
      const panel=node('section','pt-findings');
      const title=node('div','pt-found-head');
      const caption=(shopping?'选购 · ':'')+group.query+(group.maxYuan?' · '+money(Math.round(group.maxYuan*100))+' 以内':'');
      title.append(node('strong','',caption));
      if(group.checkedAt)title.append(node('time','',stamp(group.checkedAt)+' 查询'));
      if(shopping)title.append(button('查看清单',()=>void basket(ch)));
      panel.append(title);
      const grid=node('div',shopping?'pt-offers':'pt-sources'),more=node('details','pt-more-results');
      more.dataset.id=row.id+'-results-'+index;more.open=expanded.has(more.dataset.id);
      const rest=node('div',grid.className),seen=new Set();
      let count=0;
      for(const item of items){
        let card;
        if(shopping)card=offerCard(item,[saveOffer(ch,row,item)],()=>offerDetails(ch,row,group,item));
        else {
          const a=merchantLink(item.url,item.title);
          if(a && !seen.has(a.href)){
            seen.add(a.href);card=node('div','pt-source');
            a.append(node('small','',a.hostname));
            card.append(a);
            if(item.snippet)card.append(node('p','',item.snippet));
          }else if(!item.url && item.source && item.title){
            card=node('div','pt-source');card.append(node('strong','',item.title),node('small','',item.source));
            if(item.snippet)card.append(node('p','',item.snippet));
          }
        }
        if(card)(count++<2?grid:rest).append(card);
      }
      if(count)panel.append(grid);
      else if(group.kind){
        const why=group.status==='disabled'?'还没启用搜索源。请在设置中启用必应或添加自定义搜索源。':
          group.status==='unavailable'?'暂时连不上查询服务，可以稍后重试。':
          shopping?'没有读到能核实的商品，试试换个关键词或直接去商家搜。':'暂时没有找到匹配的来源。';
        panel.append(node('p','pt-muted',why));
      }
      else return;
      if(count>2){
        more.append(node('summary','','还有 '+(count-2)+(shopping?' 件商品':' 条来源')),rest);
        panel.append(more);
      }
      const footer=node('div','pt-find-links');
      for(const ref of group.links||[]){
        const a=merchantLink(ref.url,ref.title);if(a)footer.append(a);
      }
      if(group.kind)footer.append(button(count?'重新查询':'修改后重查',()=>lookupDialog(group.kind,group),'pt-recheck'));
      if(footer.childElementCount)panel.append(footer);
      if(shopping && count)panel.append(node('small','','显示检索时的列表价，规格、库存与到手价请在商家确认。'));
      line.append(panel);
    });
  }
  function openDialog(title,wide=false) {
    const dlg=node('dialog',wide?'pt-dialog pt-basket':'pt-dialog');
    dlg.setAttribute('aria-label',title);
    dlg.append(node('h2','',title));
    dlg.onclose=()=>{if(!dlg.open)dlg.remove();};
    view.append(dlg);
    return dlg;
  }
  function lookupDialog(kind,prior={}) {
    const ch=current,shopping=kind==='shopping';
    if(!ch || ch.busy || ch.sending || ch.otherBusy){notify('等这条回复完成后再查询');return;}
    if(!spaces.isChat())spaces.go();
    stopVoice();
    const dlg=openDialog(shopping?'购物比价':'联网查询');
    const form=node('form');
    const field=node('input');field.id='partnerKeywords';field.required=true;field.maxLength=80;field.autocomplete='off';
    field.placeholder=shopping?'例如，静音无线鼠标':'例如，上海博物馆开放时间';
    field.value=prior.query||'';
    const label=node('label','',shopping?'想买什么？':'想查什么？');
    label.append(field);form.append(label);
    const cap=node('input');
    if(shopping){
      cap.value=prior.maxYuan||'';
      cap.id='partnerBudget';cap.type='number';cap.min='0.01';cap.max='1000000';cap.step='0.01';cap.placeholder='不限';
      const budget=node('label','','单件预算上限（元）');budget.append(cap);form.append(budget);
    }
    const info=node('p','',shopping?'向商家查询关键词，预算用于本地筛选。下单和付款由你在商家页面确认。':'只将关键词交给已启用的搜索源。请勿填写私人信息。');
    const buttons=node('div','pt-dialog-actions');
    const go=node('button','pt-primary',shopping?'帮我选':'查询');go.type='submit';
    buttons.append(button('取消',()=>dlg.close()),go);
    form.onsubmit=async e=>{
      e.preventDefault();
      if(ch!==current||ch.dead||go.disabled)return;
      const query=field.value.trim(),maxYuan=Number(cap.value)||0;
      if(credentialText(query)){info.textContent='请勿把密码交给搜索服务。';return;}
      if(!query||/^[\x00-\x7F]$/.test(query)||/[:][/][/]|[\\@\r\n\t]/.test(query)||query==='..'){
        info.textContent='请输入公开关键词。网址可以直接发到对话里。';return;
      }
      const prompt=shopping?'帮我挑选'+query+(maxYuan?'，单件不超过 '+maxYuan+' 元':'')+'，比较一下合适的选项。':'帮我查一下'+query+'。';
      go.disabled=true;
      dlg.close();input.focus();
      const ok=await repo.send(ch,prompt,{mode:'chat',lookup:{kind,query,maxYuan}},{preserveDraft:true});
      if(ch===current && !ok && !ch.dead && !view.hidden && spaces.isChat()){
        if(!view.querySelector('dialog[open]')){
          view.append(dlg);info.textContent=ch.error||'这次没能查询，请重试。';go.disabled=false;dlg.showModal();
        }else notify('本次查询未完成');
      }
    };
    form.append(info,buttons);dlg.append(form);dlg.showModal();field.focus();
  }
  async function basket(ch) {
    if(ch!==current||ch.dead)return;
    stopVoice();
    const dlg=openDialog('购物清单',true);
    const body=node('div','pt-basket-items thin-scroll'),status=node('p','','正在读取清单…'),buttons=node('div','pt-dialog-actions');
    const picks=new Set();
    let items=[],waiting=false;
    const compare=button('放入对话比较',()=>{
      if(ch!==current || ch.dead || waiting)return;
      const lines=items.filter(i=>picks.has(i.url)).map(i=>i.title+' · '+i.source+' · '+
        (i.priceFen?'当时标价 '+money(i.priceFen):'未标价')+' · '+i.url);
      if(lines.length<2)return;
      dlg.close();spaces.go();
      if(!ch.skill&&!ch.focus&&!ch.runId&&!input.value.trim()){
        ch.skill=partnerSkill('dimension:check-budget');preview();
      }
      insertComparison(lines);input.focus();
    },'pt-primary');
    function insertComparison(lines) {
      input.value+=(input.value.trim()?'\n\n':'')+'比较一下我购物清单里的这几件，看看规格和价格，告诉我哪件更合适。\n'+lines.join('\n');
      ch.draft=input.value;resize();input.scrollTop=input.scrollHeight;
    }
    compare.disabled=true;
    buttons.append(button('关闭',()=>dlg.close()),compare);
    dlg.append(body,status,buttons);dlg.showModal();
    function total(){
      const sum=items.reduce((n,item)=>n+(item.priceFen||0)*item.quantity,0);
      const unknown=items.filter(i=>!i.priceFen).length;
      status.textContent=items.length?'已知标价合计 '+money(sum)+(unknown?'，另有 '+unknown+' 款待确认价格':'')+'。勾选 2 至 6 款可放入草稿比较。':'清单还是空的。看到想买的商品，点「加入清单」就能留到这里。';
      compare.disabled=waiting||picks.size<2||picks.size>6;
    }
    async function update(item,quantity){
      if(waiting||ch!==current||ch.dead)return;
      waiting=true;compare.disabled=true;body.inert=true;
      try{
        const res=await repo.command({botId:ch.botId,...(item?{action:'changeOffer',url:item.url,quantity}:{action:'basket'})});
        if(!dlg.open || ch!==current)return;
        items=res.items;
        const scroll=body.scrollTop;
        body.replaceChildren();
        for(const key of picks)if(!items.find(i=>i.url===key))picks.delete(key);
        for(const it of items){
          const pick=node('input');pick.type='checkbox';pick.checked=picks.has(it.url);pick.setAttribute('aria-label','比较 '+it.title);
          pick.onchange=()=>{if(pick.checked)picks.add(it.url);else picks.delete(it.url);total();};
          const less=button('－',()=>void update(it,it.quantity-1)),more=button('＋',()=>void update(it,it.quantity+1));
          less.disabled=it.quantity<=1;more.disabled=it.quantity>=99;
          less.setAttribute('aria-label','减少数量');more.setAttribute('aria-label','增加数量');
          const card=offerCard(it,[pick,less,node('span','',it.quantity),more,button('移除',()=>void update(it,0))]);
          if(card){card.firstChild.append(node('small','',stamp(it.checkedAt)));body.append(card);}
        }
        body.scrollTop=scroll;
        waiting=false;total();
      }catch(err){status.textContent=petRequestError(err,'无法更新清单');}
      finally{waiting=false;body.inert=false;compare.disabled=picks.size<2||picks.size>6;}
    }
    await update();
  }


  function rememberNote(ch,text) {
    const dlg=node('dialog','pt-dialog');
    const field=node('textarea');
    field.rows=4;field.maxLength=600;field.value=text.slice(0,600);
    field.setAttribute('aria-label','要记住的内容');
    const status=node('p','','只记录你选中的内容。到这个角色的 Chat 记忆中确认后，伙伴才能使用。');
    const controls=node('div','pt-dialog-actions');
    const save=button('保存为待确认',async()=>{
      if(!field.value.trim())return;
      if(credentialText(field.value)){status.textContent='请把密码存入本机密码库。';return;}
      save.disabled=true;
      try{
        const {addedNote}=await post(api,'/api/dimension/memory',{botId:ch.botId,groupId:'',action:'add',text:field.value.trim()});
        if(addedNote.state==='rejected'){status.textContent='你曾忽略这条记忆，请修改后再保存。';return;}
        dlg.close();notify(addedNote.inserted?'已存入待确认记忆':'这条记忆已存在');
      }catch(err){status.textContent=petRequestError(err,'保存失败，请检查内容。');}
      finally{save.disabled=false;}
    },'pt-primary');
    controls.append(button('取消',()=>dlg.close()),save);
    dlg.append(node('h2','','让 '+role.querySelector('.pt-role-label').textContent+' 记住'),field,status,controls);
    dlg.onclose=()=>dlg.remove();
    document.body.append(dlg);dlg.showModal();
  }
  function reminderDialog(proposal={},source='') {
    if(!current)return;
    const owner=current.botId,dlg=node('dialog','pt-dialog');
    dlg.innerHTML='<h2>单次提醒</h2><label>提醒内容<input maxlength="300" id="partnerReminderText" placeholder="例如，带上门禁卡"></label>'+
      '<label>本地时间<input type="datetime-local" id="partnerReminderAt"></label>'+
      '<p>客户端运行时发送一次通知，按分钟计时。免打扰设置仍然生效。</p><div role="status"></div>';
    document.body.append(dlg);
    const field=$('partnerReminderText'),at=$('partnerReminderAt'),status=dlg.querySelector('[role=status]');
    const date=new Date(proposal.when||Date.now()+30*60000);
    at.value=new Date(+date-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
    field.value=proposal.message||'';
    const tools=node('div','pt-dialog-actions');
    const manage=button('管理提醒',()=>{
      dlg.close();
      if(current?.runId)openRules();
      else if(current?.botId===owner)spaces.go('reminders');
    });
    const cancel=button('取消',()=>dlg.close());
    const endpoint='/api/native/proactive-reminders';
    const ruleName='伙伴提醒'+(source?' · '+source.slice(-16):'');
    const save=button('确认提醒',async()=>{
      if(credentialText(field.value)){status.textContent='请不要在提醒中填写密码。';return;}
      const minutes=Math.ceil((new Date(at.value).getTime()-Date.now())/60000);
      if(!Number.isInteger(minutes)||minutes<1||minutes>525600||!field.value.trim()){
        status.textContent='请填写提醒内容，并选择一年内的未来时间。';return;
      }
      save.disabled=true;
      let created=false;
      try{
        if(source){
          const {rules}=await api(endpoint);
          if(rules.some(r=>r.name===ruleName && r.scope?.botId===owner && r.enabled)){
            status.textContent='这条提醒已经启用，可在「管理提醒」中调整。';return;
          }
        }
        const {rule}=await post(api,endpoint,{kind:'interval',intervalMinutes:minutes,budget:1,
          scope:{source:'scheduler',botId:owner},delivery:'notification',endAt:Date.now()+(minutes+1440)*60000,
          name:ruleName,message:field.value.trim()});
        created=true;
        const {rule:enabled}=await post(api,endpoint+'/'+encodeURIComponent(rule.id)+'/resume',{revision:rule.revision});
        if(!enabled.enabled)throw new Error('提醒未启用');
        notify('已设置提醒，'+new Date(enabled.nextTriggerAt).toLocaleString());
        dlg.close();
        if(current?.botId===owner)spaces.refreshSchedule();
      }catch(err){
        status.textContent=created?'已保存，请到「管理提醒」核对是否启用。':petRequestError(err,'保存失败，请先查看提醒列表。');
        save.disabled=created;
      }
    },'pt-primary');
    tools.append(manage,cancel,save);
    dlg.append(tools);
    dlg.onclose=()=>dlg.remove();
    dlg.showModal();field.focus();
  }
  async function visit(ch,thread,mid){
    if(ch!==current || ch.dead)return;
    if(ch.id!==thread){
      const ticket=nav;
      try{
        const doc=await repo.command({botId:ch.botId,id:thread,action:'select'});
        if(ticket!==nav || current!==ch || ch.dead || spaces.isChat())return;
        show(repo.select(doc));
      }catch(err){message(err,'这条消息暂时打不开，请刷新资料库。');return;}
    }else spaces.go();
    const target=current;
    await target.request;
    if(target!==current || !spaces.isChat())return;
    const hit=[...log.querySelectorAll('[data-message]')].find(row=>row.dataset.message===mid);
    if(!hit){notify('原消息暂时不可用。');return;}
    hit.scrollIntoView({block:'center'});
    hit.classList.add('pt-found');hit.tabIndex=-1;hit.focus({preventScroll:true});
    setTimeout(()=>hit.classList.remove('pt-found'),3000);
  }
  const spaces=createPartnerSpaces({
    view,rail,api,command:repo.command,notify,dialog:openDialog,visit,refreshApproval,
    ownerName,statusLabel,cardTitle,stamp,credentialText,
    clearOverlays(){stopVoice();closeLibrary();closePopup();},
    compose(ch,text,job,skill){
      if(ch!==current || ch.dead)return;
      if(job){
        if(ch.focus && ch.focus.runId!==job.runId){notify('输入框已关联另一项工作，请先取消关联。');return;}
        pinReference(ch,job);
      }
      if(skill){
        // Replace only an untouched example that this composer appended.
        // A user may have pasted the very same words independently.
        if(ch.skill?.id===skill.id && input.value.trim())text='';
        else if(text && ch.skill?.autoText===input.value)input.value=ch.skill.before;
        const before=input.value;
        ch.skill=text?{...skill,before,autoText:before+(before.trim()?'\n\n':'')+text}:skill;
        preview();
      }
      if(text){
        input.value+=(input.value.trim()?'\n\n':'')+text;
        ch.draft=input.value;resize();paintRail();
        input.scrollTop=input.scrollHeight;
      }
      input.focus({preventScroll:true});
    },
    tool(id){
      if(!current)return;
      if(id==='personal')show(repo.get(current.botId));
      else if(id==='reminders')reminderDialog();
      else if(id==='rules')openRules();
      else if(id==='basket')void basket(current);
      else if(id==='vault')void openVault();
      else if(id==='history' || id==='archive'){
        $('partnerHistory').click();
        if(id==='archive')$('partnerArchive').click();
      }else if(id==='link')void linkJob();
      else if(id==='shopping' || id==='info')lookupDialog(id);
    }
  });
  entry.onclick=e=>{if(quick)layout(false);else enter({compact:e.shiftKey});};
  $('partnerBack').onclick=()=>leave();
  $('partnerLookup').onclick=()=>lookupDialog('info');
  $('partnerShop').onclick=()=>lookupDialog('shopping');
  $('partnerBasket').onclick=()=>void basket(current);
  $('partnerModel').onclick=()=>void chooseModel();
  $('partnerLink').onclick=()=>void linkJob();
  $('partnerVault').onclick=()=>void openVault();
  $('partnerScope').onclick=()=>{if(current)show(repo.get(current.botId,current.runId?'':lastRun));};
  $('partnerHistory').onclick=()=>{
    if(!library.hidden){closeLibrary();return;}
    if(!spaces.isChat())spaces.go();
    closePopup();library.hidden=false;archived=false;
    $('partnerHistory').setAttribute('aria-expanded','true');
    $('partnerArchive').textContent='已归档';
    $('partnerSearch').value='';$('partnerSearch').focus();
    void list();
  };
  $('partnerArchive').onclick=()=>{
    archived=!archived;
    $('partnerArchive').textContent=archived?'全部对话':'已归档';
    void list();
  };
  $('partnerSearch').oninput=()=>{++queryTicket;clearTimeout(searchTimer);searchTimer=setTimeout(list,160);};
  $('partnerReminder').onclick=()=>reminderDialog();
  $('partnerVoice').onclick=$('partnerMic').onclick=voice;
  $('partnerSkills').onclick=()=>{if(current && !current.runId)spaces.go('ideas',!input.value.trim());};
  $('partnerSpaces').onclick=spaces.manage;
  $('partnerFile').onclick=()=>$('partnerPick').click();
  $('partnerPick').onchange=e=>{void addFiles([...e.target.files]);e.target.value='';};
  input.oninput=()=>{
    if(current)current.draft=input.value;
    resize();
  };
  input.onpaste=e=>{if(e.clipboardData?.files.length){e.preventDefault();void addFiles([...e.clipboardData.files]);}};
  view.ondragover=e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault();};
  view.ondrop=e=>{
    e.preventDefault();e.stopPropagation();
    if(!e.dataTransfer?.files.length)return;
    if(!spaces.isChat() || view.querySelector('dialog[open]')){notify('请先回到对话，再把附件拖进来。');return;}
    void addFiles([...e.dataTransfer.files]);
  };
  $('partnerComposer').onsubmit=e=>{e.preventDefault();void submit();};
  input.onkeydown=e=>{
    if(e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229){
      e.preventDefault();e.stopPropagation();if(!e.repeat)void submit();
    }
  };
  view.addEventListener('keydown',e=>{
    if(e.isComposing || e.keyCode===229 || e.target.closest('dialog'))return;
    if(e.key==='Escape'){
      e.stopPropagation();e.preventDefault();
      if(!library.hidden){closeLibrary();$('partnerHistory').focus();}
      else if(!spaces.isChat())spaces.go();
      else leave();
    }else if((e.ctrlKey||e.metaKey) && !e.shiftKey && ['n','o'].includes(e.key.toLowerCase())){
      e.preventDefault();e.stopPropagation();
      if(!e.repeat && e.key.toLowerCase()==='o')$('partnerHistory').click();
    }
  });
  view.addEventListener('pointerdown',e=>{
    if(!library.hidden && !library.contains(e.target) && !$('partnerHistory').contains(e.target))closeLibrary();
  });
  $('sidebar')?.addEventListener('click',e=>{
    if(!view.hidden && e.target.closest('#sidebarNewChatBtn, #sidebarRoster button, #sidebarRoster [data-id], [data-brand-target]'))leave(false);
  },true);
  return {...repo,enter,leave,toggleQuick,isOpen:()=>!view.hidden,
    routeRequest(botId,text){
      if(vaultRequest(text)){void openVault();return true;}
      if(credentialText(text)){notify('请在本机密码库里输入密码，这条内容没有发送。');void openVault();return true;}
      if(!taskIntent(text,botId))return false;
      const target=repo.get(botId);
      if(target.draft && target.draft!==text || target.skill || target.files.length || target.quote || target.busy || target.sending){
        notify('伙伴聊天里还有草稿或回复，请先处理。');return true;
      }
      enter({botId});
      if(current===target){input.value=target.draft=text;preview();void submit();}
      return true;
    },
    forgetRuns(ids){repo.forget(ids);if(ids.has(lastRun))lastRun='';if(current?.dead)leave(false);else paint();},
    syncRun(id){
      if(view.hidden || id===lastRun)return;
      if(current?.runId)leave(false);
      else {lastRun=id||'';paint();}
    },
    refreshApproval,
    refreshRoster(){if(current){paintRail();chooseOptions(current.botId);if(role.value!==current.botId)leave(false);}},
  };
}
