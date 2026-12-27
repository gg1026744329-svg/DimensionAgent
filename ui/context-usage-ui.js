// A view of the server's current request estimate, not a tokenizer or a billing
// counter. Keep one scoped request in flight; never reuse another Bot's result.
export function bindContextUsage({ api, getScope, onSettings } = {}) {
  const button = document.getElementById('contextUsageBtn');
  const value = document.getElementById('contextUsageValue');
  const progress = document.getElementById('contextUsageProgress');
  if (!button || !value || !progress) return { refresh: async () => {}, chatReply() {}, clear() {}, destroy() {} };
  if (typeof api !== 'function' || typeof getScope !== 'function')
    throw new TypeError('Context usage requires api and getScope callbacks');
  button.dataset.dimTipDetail = '1';

  const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
  let ticket = 0, currentKey = '', request, pollTimer, requestTimer, destroyed = false;
  const scopeOf = () => {
    let scope;
    try { scope = getScope(); } catch { return null; }
    if (!scope || scope.active === false || !['work', 'chat'].includes(scope.mode)) return null;
    const botId = typeof scope.botId === 'string' ? scope.botId : '';
    const groupId = typeof scope.groupId === 'string' ? scope.groupId : '';
    if (!botId && !groupId) return null;
    const runId=scope.mode==='work'&&typeof scope.runId==='string'?scope.runId:'';
    const newThread=scope.mode==='work'&&scope.newThread===true&&!runId;
    return { mode: scope.mode, botId, groupId, runId, newThread, botName: typeof scope.botName === 'string' ? scope.botName : '' };
  };
  const keyOf = scope => scope ? JSON.stringify([scope.mode, scope.botId, scope.groupId, scope.runId, scope.newThread]) : '';
  const heading = (scope, botId = '', reportedName = '') => {
    if (!scope) return '';
    const id = botId || scope.botId;
    const name = reportedName || (scope.botName && id === scope.botId ? scope.botName : id);
    return `${scope.mode === 'work' ? 'Work' : 'Chat'}${name ? ` · Bot：${name}` : ' · 当前群'}\n`;
  };
  const unknown = (reason, scope = null, compacting = false) => {
    value.textContent = '—';
    progress.setAttribute('stroke-dasharray', '0 100');
    button.dataset.state = 'unknown';
    button.dataset.compacting = String(compacting);
    button.removeAttribute('aria-busy');
    const tail = scope?.mode === 'work'
      ? '\n点击按 API 线路和模型调整上下文窗口。'
      : '\n点击自定义 Chat 上下文容量。';
    button.title = heading(scope) + reason + (compacting ? '\n正在压缩上下文，等待用量更新。' : '') + tail;
    button.setAttribute('aria-label', '上下文用量未知。' + button.title);
  };
  const invalidate = () => {
    ++ticket;
    clearTimeout(pollTimer); clearTimeout(requestTimer);
    pollTimer = requestTimer = undefined;
    request?.controller.abort(); request = undefined;
  };
  const schedule = () => {
    clearTimeout(pollTimer);
    if (!destroyed && !document.hidden && scopeOf()) pollTimer = setTimeout(() => { void refresh(); }, 4000);
  };
  const paint = (data, scope) => {
    if ((scope.runId&&data?.runId!==scope.runId)||(scope.newThread&&data?.runId!=='')) {
      unknown('等待读取当前任务的上下文用量。',scope);return;
    }
    const valid = data?.available === true && Number.isFinite(data.inputTokens) && data.inputTokens >= 0 &&
      Number.isFinite(data.contextWindow) && data.contextWindow > 0 && Number.isFinite(data.percent) && data.percent >= 0 &&
      typeof data.botId === 'string' && data.botId.length > 0 && (!scope.botId || data.botId === scope.botId);
    if (!valid) {
      const reason = typeof data?.reason === 'string' && data.reason.length <= 240 && data.reason.trim()
        ? data.reason : '当前会话暂无可用的上下文记录。';
      unknown(data?.available === true ? '上下文用量暂不可用，等待有效的当前会话数据。' : reason,
        scope, data?.compacting === true);
      return;
    }
    const percent = Math.round(data.percent);
    const labelPercent = percent >= 1000 ? '>999%' : data.percent>0 && data.percent<1 ? '<1%' :
      data.percent<100 && percent===100 ? '<100%' : `${percent}%`;
    value.textContent = labelPercent;
    const filled = Math.min(100, data.percent);
    progress.setAttribute('stroke-dasharray', `${filled} ${100 - filled}`);
    button.dataset.state = 'available';
    button.dataset.compacting = String(data.compacting === true);
    button.removeAttribute('aria-busy');
    const estimated = data.estimated !== false;
    const localEstimate=scope.mode==='chat' && data.windowEstimated===true;
    const estimatedWindow=estimated || localEstimate;
    const name = typeof data.botName === 'string' ? data.botName : '';
    const isWorkMode = scope.mode === 'work' || data.windowSource === 'model';
    const engineStr = typeof data.engine === 'string' ? data.engine.trim() : '';
    const modelStr = typeof data.model === 'string' ? data.model.trim() : '';
    const lines = [heading(scope, data.botId, name).trimEnd()];
    if ((isWorkMode || !estimated) && (engineStr || modelStr)) {
      const label=!isWorkMode?'上次请求':data.windowSource==='recorded'?'任务模型':'当前模型';
      lines.push(`${label}：${[engineStr, modelStr].filter(Boolean).join(' · ')}`);
    }
    lines.push(
      `${estimatedWindow ? '估算已用' : '已用'} ${number.format(data.usedTokens ?? data.inputTokens)} / ${isWorkMode ? '工作窗口' : 'Chat 自定义窗口'} ${number.format(data.contextWindow)} tokens（${labelPercent}）`,
      data.compacting === true ? '正在压缩上下文，完整记录仍保留。' : '当前未在压缩上下文。'
    );
    if(localEstimate && !estimated) {
      lines.push('CLI 实报输入 '+number.format(data.inputTokens)+' tokens，含 CLI 自带内容。');
      lines.push('窗口占比按客户端提交的对话估算，缓存命中率按 CLI 实报输入计算。');
    }
    const codex=data.usageScope==='codex-last-request';
    if(codex||data.usageScope==='hermes-last-prompt'){
      if(codex){
        lines.push('窗口占用按 Codex 最近一次请求的输入与输出合计。');
        lines.push('最近一次输入 '+number.format(data.inputTokens)+' tokens，缓存命中 '+(Number.isFinite(data.cachedInputTokens)?number.format(data.cachedInputTokens)+' tokens':'未提供'));
      }else lines.push('窗口占用按 Hermes 最近一次请求计算。');
      const period=codex?'本会话':'本轮执行';
      const detail=codex?null:data.workUsage;
      const partial=Number.isSafeInteger(detail?.missingInput) && detail.missingInput>0;
      const total=data.sessionInputTokens, hit=data.sessionCachedInputTokens;
      if(Number.isFinite(total))lines.push(period+(partial?'已知输入 ':'累计输入 ')+number.format(total)+' tokens');
      if(detail && Number.isSafeInteger(detail.rejected) && detail.rejected>0 &&
         detail.rejected<=detail.requests && Number.isSafeInteger(detail.rejectedInput) &&
         detail.rejectedInput>=0 && detail.rejectedInput<=total){
        const count=number.format(detail.rejected);
        const extra=number.format(detail.rejectedInput);
        lines.push(detail.rejectedInput>0
          ? '其中 '+count+' 次工具指令未执行，已计入 '+extra+' 个输入 tokens。'
          : '有 '+count+' 次工具指令未执行，未收到对应的输入用量。');
      }
      if(partial)lines.push('有 '+number.format(detail.missingInput)+' 次回复未提供输入用量，累计值不完整。');
      const reported=!partial && !(detail?.missingCache>0) && Number.isSafeInteger(hit) && hit>=0;
      lines.push(period+'累计缓存命中 '+(reported?number.format(hit)+' tokens':'未提供'));
      // These are sums across requests. Never divide by the latest prompt size.
      if(reported && Number.isSafeInteger(total) && total>0 && hit<=total){
        const tenths=Math.round(hit/total*1000);
        const rate=tenths===0 && hit>0 ? '<0.1' : tenths===1000 && hit<total ? '>99.9' : String(tenths/10);
        lines.push('累计命中率 '+rate+'%');
      }
    }else {
      const hit=data.cachedInputTokens;
      const known=Number.isSafeInteger(hit)&&hit>=0&&hit<=data.inputTokens;
      const recentRate=scope.mode==='chat' && !estimated && known ? hitRate(data.inputTokens,hit) : '';
      lines.push('最近一次缓存命中 '+(known?number.format(hit)+' tokens':'未提供')+(recentRate?'（'+recentRate+'）':''));
      const stats=data.nativeUsage;
      if(scope.mode==='work' && Number.isSafeInteger(stats?.requests) && stats.requests>0) {
        const total=stats.input,cached=stats.cached;
        lines.push('已记录 '+number.format(stats.requests)+' 次主模型回复');
        if(Number.isSafeInteger(total)&&total>=0)
          lines.push((stats.missingInput?'已知输入 ':'累计输入 ')+number.format(total)+' tokens');
        if(Number.isSafeInteger(stats.output)&&stats.output>=0)
          lines.push((stats.missingOutput?'已知输出 ':'累计输出 ')+number.format(stats.output)+' tokens');
        if(!stats.missingInput&&!stats.missingCache&&Number.isSafeInteger(total)&&total>0&&
           Number.isSafeInteger(cached)&&cached>=0&&cached<=total){
          const tenths=Math.round(1000*cached/total);
          const rate=tenths===0&&cached>0?'<0.1':tenths===1000&&cached<total?'>99.9':String(tenths/10);
          lines.push('累计缓存命中 '+number.format(cached)+' tokens，未命中 '+number.format(total-cached)+' tokens');
          lines.push('累计命中率 '+rate+'%');
        }else lines.push('部分请求未提供完整用量，累计命中率未知。');
      }
    }
    if (typeof data.updatedAt === 'string' || typeof data.updatedAt === 'number') {
      const date = new Date(data.updatedAt);
      if (Number.isFinite(date.getTime())) lines.push('更新于 ' + date.toLocaleTimeString('zh-CN'));
    }
    lines.push(isWorkMode ? '点击按 API 线路和模型调整上下文窗口。' : '点击自定义 Chat 上下文容量。');
    button.title = lines.join('\n');
    button.setAttribute('aria-label', `上下文${estimatedWindow ? '估算' : ''}占用 ${labelPercent}。${button.title}`);
  };

  async function refresh() {
    if (destroyed) return;
    const scope = scopeOf(), key = keyOf(scope);
    if (key !== currentKey) {
      invalidate(); currentKey = key;
      unknown(scope ? '正在读取当前会话的上下文用量…' : '先选择一个 Bot 或群，再查看上下文占用。', scope);
    }
    if (!scope || document.hidden) {
      invalidate();
      if (!scope) unknown('先选择一个 Bot 或群，再查看上下文占用。');
      return;
    }
    if (request) return request.promise;
    clearTimeout(pollTimer);
    const generation = ++ticket, controller = new AbortController();
    const query = new URLSearchParams({ mode: scope.mode });
    if (scope.botId) query.set('botId', scope.botId);
    if (scope.groupId) query.set('groupId', scope.groupId);
    if (scope.runId) query.set('runId',scope.runId);
    if (scope.newThread) query.set('newThread','1');
    button.setAttribute('aria-busy', 'true');
    requestTimer = setTimeout(() => controller.abort(), 10000);
    const pending = { controller, promise: null };
    request = pending;
    pending.promise = (async () => {
      try {
        const data = await api('/api/dimension/context-usage?' + query, { signal: controller.signal });
        if (destroyed || generation !== ticket || controller.signal.aborted || document.hidden) return;
        if (keyOf(scopeOf()) !== key) { void refresh(); return; }
        paint(data, scope);
      } catch (error) {
        if (destroyed || generation !== ticket || document.hidden) return;
        if (keyOf(scopeOf()) !== key) { void refresh(); return; }
        unknown(controller.signal.aborted ? '读取上下文用量超时，稍后自动重试。' : '上下文用量暂不可用，稍后自动重试。', scope);
      } finally {
        if (generation === ticket) {
          clearTimeout(requestTimer); requestTimer = undefined;
          request = undefined; button.removeAttribute('aria-busy'); schedule();
        }
      }
    })();
    return pending.promise;
  }
  // A response to an older poll can carry the empty, still-running turn.
  // Invalidate it immediately, then coalesce a burst of live bubbles. Ignore
  // replayed history and background conversations at the caller and here.
  function chatReply(botId = '', groupId = '') {
    if (destroyed || document.hidden) return;
    const scope = scopeOf();
    if (scope?.mode !== 'chat' || scope.botId !== botId || scope.groupId !== groupId) return;
    invalidate();
    pollTimer = setTimeout(() => { void refresh(); }, 45);
  }
  function clear() {
    invalidate(); currentKey = '';
    unknown('先选择一个 Bot 或群，再查看上下文占用。');
  }
  const settings = () => {
    if (typeof onSettings === 'function') onSettings();
    else document.getElementById('contextLimitsBtn')?.click();
  };
  const visibility = () => {
    if (document.hidden) { invalidate(); button.removeAttribute('aria-busy'); }
    else void refresh();
  };
  button.addEventListener('click', settings);
  document.addEventListener('visibilitychange', visibility);
  unknown('先选择一个 Bot 或群，再查看上下文占用。');
  void refresh();
  return { refresh, chatReply, clear, destroy() {
    if (destroyed) return;
    destroyed = true; clear();
    button.removeEventListener('click', settings);
    document.removeEventListener('visibilitychange', visibility);
  } };
}

const validCount = n => Number.isSafeInteger(n) && n >= 0;
const tokenNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits:0 });
const countText = n => validCount(n) ? tokenNumber.format(n) : '未提供';
function hitRate(input,cached) {
  if (!validCount(input) || !input || !validCount(cached) || cached>input) return '';
  const tenths=Math.round(cached/input*1000);
  return (tenths===0 && cached ? '<0.1' : tenths===1000 && cached<input ? '>99.9' : String(tenths/10))+'%';
}

// The dock may repaint on each streamed step. Reuse the same disclosure for
// this task and fetch bounded numeric details only when the user expands it.
export function createWorkUsageSection({api,makeSection,el}) {
  let state=null;
  const clear=()=>{
    state?.request?.abort();
    state=null;
  };
  function row(sample) {
    const item=el('li','work-token-row');
    item.dataset.reply=String(sample.number);
    const top=el('div','work-token-line');
    top.append(el('strong','','#'+sample.number),el('span','','第 '+sample.attempt+' 次执行'));
    if (validCount(sample.ms)) top.append(el('span','work-token-time',sample.ms<1000 ?
      sample.ms+' ms' : (sample.ms/1000).toFixed(2)+' s'));
    item.append(top);
    const rate=hitRate(sample.input,sample.cached);
    const parts=el('div','work-token-line');
    parts.append(el('span','','输入 '+countText(sample.input)),el('span','','输出 '+countText(sample.output)),
      el('span','','含思考 '+countText(sample.thinking)));
    item.append(parts);
    const hits=el('div','work-token-line');
    if (rate) {
      const bar=el('meter','work-token-bar');
      bar.min=0;bar.max=sample.input;bar.value=sample.cached;
      bar.setAttribute('aria-label','缓存命中率 '+rate);
      hits.append(bar,el('span','','命中 '+countText(sample.cached)+' · '+rate),
        el('span','','未命中 '+countText(sample.input-sample.cached)));
    } else hits.append(el('span','','缓存命中 未提供'));
    item.append(hits);
    const tags=[sample.blocked&&'已拦截',sample.gatewayRetry&&'网关重试',sample.compacted&&'已压缩',sample.changedModel&&'切换线路或模型',
      sample.visionFallback&&'图片被拒，改用文字',sample.images>0&&sample.images+' 张图',sample.formatRetry&&'补交格式'].filter(Boolean);
    if (tags.length) {
      const labels=el('div','work-token-line');
      for (const tag of tags) labels.append(el('span','work-token-tag',tag));
      item.append(labels);
    }
    return item;
  }
  function paint(s,data) {
    const stats=data.nativeUsage;
    const rows=data.nativeReplies;
    const output=el('div','work-token-summary');
    const complete=!stats.missingCache && !stats.missingInput && hitRate(stats.input,stats.cached);
    const pair=(label,n)=>{
      const cell=el('div');
      cell.append(el('span','',label),el('strong','',countText(n)));
      output.append(cell);
    };
    pair(stats.missingInput?'已知输入':'累计输入',stats.missingInput===stats.requests?null:stats.input);
    pair(stats.missingOutput?'已知输出':'累计输出',stats.missingOutput===stats.requests?null:stats.output);
    pair('未命中',complete?stats.input-stats.cached:null);
    const list=el('ol','work-token-history thin-scroll');
    list.setAttribute('aria-label','主模型回复明细');
    list.tabIndex=0;
    for (const entry of [...rows].reverse()) list.append(row(entry));
    const old=s.body.querySelector('.work-token-history');
    const scroll=old?.scrollTop || 0,focused=old===document.activeElement;
    s.body.replaceChildren(el('div','work-token-model','最近使用 '+data.model),output);
    if (rows.length) s.body.append(list);
    if (rows.length<stats.requests) s.body.append(el('div','work-token-note',rows.length
      ? '仅列出最近 '+rows.length+' 次有明细的回复，累计值包含此前的记录。'
      : '该任务只有累计用量，没有逐次记录。'));
    s.body.append(el('div','work-token-note','只计主模型返回的回复。思考已含在输出中。耗时为本次调用用时，未含工具执行。'));
    list.scrollTop=scroll;
    if (focused) list.focus({preventScroll:true});
  }
  async function load(s) {
    if (state!==s || !s.det.open || s.request || s.loaded>=s.total) return;
    const target=s.total;
    const controller=new AbortController();
    s.request=controller;
    const timer=setTimeout(()=>controller.abort(),10000);
    s.body.setAttribute('aria-busy','true');
    if (!s.loaded) s.body.textContent='正在读取用量…';
    let success=false;
    try {
      const params=new URLSearchParams({mode:'work',botId:s.botId,runId:s.runId,details:'1'});
      if (s.groupId) params.set('groupId',s.groupId);
      const data=await api('/api/dimension/context-usage?'+params,{signal:controller.signal});
      if (state!==s || controller.signal.aborted) return;
      if (data?.runId!==s.runId || data.botId!==s.botId || data.groupId!==s.groupId ||
          !validCount(data.nativeUsage?.requests) || data.nativeUsage.requests<target || !Array.isArray(data.nativeReplies) ||
          data.nativeReplies.length>64) throw new Error('Usage scope changed');
      paint(s,data);
      s.loaded=data.nativeUsage.requests;
      success=true;
    } catch {
      if (state===s) {
        s.loaded=0;
        s.body.textContent='用量暂时不可用，重新展开可再试。';
      }
    } finally {
      clearTimeout(timer);
      s.request=null;
      s.body.removeAttribute('aria-busy');
      if (success && state===s && s.total>s.loaded) void load(s);
    }
  }
  function render(record) {
    if (!api || !record?.botId || !record.runId || !validCount(record.stats?.requests) || !record.stats.requests) {
      clear();return null;
    }
    const {runId,botId,groupId='',stats}=record;
    if (state?.runId!==runId || state.botId!==botId || state.groupId!==groupId) {
      clear();
      const {det,body}=makeSection('主模型用量','model-usage');
      det.open=false;
      const badge=el('span','work-tri-run-state');
      det.firstElementChild.append(badge);
      const s=state={runId,botId,groupId,det,body,badge,request:null,total:0,loaded:0};
      det.addEventListener('toggle',()=>{if (det.open) void load(s);});
    }
    state.total=stats.requests;
    const rate=!stats.missingCache && !stats.missingInput && hitRate(stats.input,stats.cached);
    state.badge.textContent=countText(stats.requests)+' 次回复'+(rate?' · 命中 '+rate:'');
    if (state.det.open) void load(state);
    return state.det;
  }
  return {render,clear};
}
