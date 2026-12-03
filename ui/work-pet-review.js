// One companion shares a composer across Work threads. Keep the destination captured at request time.
export function createPetReview({ perch, panel, composer, scope, runId, botId, request, commit, pose }) {
  const storage = 'dimension.workPet.review.v1';
  let saved;
  try { saved = JSON.parse(localStorage.getItem(storage)) || {}; } catch { saved = {}; }
  const tickets = new Set();
  const sessions = new Map(Object.entries(saved.sessions || {}));
  let translation = saved.translation || null;
  if (translation && sessions.get(translation.run)?.dismissed) translation.dismissed = true;
  for (const session of sessions.values()) delete session.dismissed;
  let revision = 0, epoch = 0, lastScope = scope(), timer = 0, pending = null;
  const controller = new AbortController();
  const listen = { signal: controller.signal };
  const make = (tag, cls, label = '') => {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = label;
    if (tag === 'button') node.type = 'button';
    return node;
  };
  const bar = make('div', 'wpet-review-bar');
  const translate = make('button', 'wpet-translate', '翻译');
  const dismiss = make('button', 'wpet-translate-close', '×');
  dismiss.title = '收起翻译'; dismiss.setAttribute('aria-label', dismiss.title);
  const speech = make('div', 'wpet-translation-bubble');
  speech.setAttribute('role', 'status');
  bar.append(translate, dismiss); perch.append(bar, speech);
  const tray = make('div', 'wpet-draft-tray');
  const pins = make('div', 'wpet-pins');
  const draftReview = make('div', 'wpet-draft-review');
  draftReview.setAttribute('role', 'status');
  panel.prepend(pins);
  perch.append(draftReview);
  perch.append(tray);

  function state(key = scope()) {
    if (!sessions.has(key)) sessions.set(key, { pins: [], drafts: [] });
    return sessions.get(key);
  }
  function save() {
    const records = [...sessions].filter(([, v]) => v.pins.length || v.drafts.length);
    try { localStorage.setItem(storage, JSON.stringify({ adapt: saved.adapt === true, sessions: Object.fromEntries(records), translation })); } catch {}
  }
  function pin(text) {
    const list = state().pins;
    if (text && !list.includes(text) && list.length < 64) list.push(text);
    save(); render();
  }
  function render() {
    const st = state();
    draftReview.hidden = !st.review?.length;
    draftReview.replaceChildren(...(st.review || []).map(note => make('div', '', note)));
    const visible = Boolean(translation?.id) && !translation.dismissed;
    bar.hidden = !visible;
    if (!visible) speech.hidden = true;
    tray.replaceChildren();
    st.drafts.forEach((draft, index) => {
      const { text, notes } = typeof draft === 'string' ? { text: draft, notes: [] } : draft;
      const insert = make('button', 'wpet-draft-insert', '插入草稿');
      insert.title = text;
      insert.onclick = () => {
        const field = composer();
        if (!field || !scope()) return;
        const start = field.selectionStart ?? field.value.length;
        const end = field.selectionEnd ?? start;
        const prefix = start > 0 && field.value[start - 1] !== '\n' ? '\n' : '';
        field.setRangeText(prefix + text, start, end, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true })); field.focus();
        st.review = notes;
        st.drafts.splice(index, 1); save(); render();
      };
      const remove = make('button', 'wpet-draft-remove', '×');
      remove.title = '丢弃这份草稿'; remove.onclick = () => { st.drafts.splice(index, 1); save(); render(); };
      tray.append(insert, remove);
    });
    tray.hidden = !st.drafts.length;
    pins.replaceChildren();
    st.pins.forEach((text, index) => {
      const row = make('div', 'wpet-pin-row');
      const field = make('textarea', 'wpet-pin-text'); field.rows = 1; field.value = text;
      field.setAttribute('aria-label', '本任务要求'); field.maxLength = 4000;
      field.onchange = () => { if (field.value.trim()) st.pins[index] = field.value; else st.pins.splice(index, 1); save(); render(); };
      const remove = make('button', 'wpet-pin-remove', '撤回'); remove.onclick = () => { st.pins.splice(index, 1); save(); render(); };
      row.append(field, remove); pins.append(row);
    });
    pins.hidden = !st.pins.length;
  }
  function take() {
    const ticket = { key: scope(), revision, value: composer()?.value ?? '', epoch };
    tickets.add(ticket); return ticket;
  }
  function safe(ticket) {
    return ticket.key && ticket.key === scope() && ticket.revision === revision && ticket.epoch === epoch &&
      ticket.value === (composer()?.value ?? '') && !ticket.value;
  }
  function park(ticket, text, notes = []) {
    tickets.delete(ticket);
    const drafts = state(ticket.key).drafts;
    const index = drafts.findIndex(draft => (typeof draft === 'string' ? draft : draft.text) === text);
    if (index < 0) drafts.push({ text, notes });
    else drafts[index] = { text, notes };
    save(); render();
  }
  function deliver(ticket, text, notes = []) {
    if (safe(ticket) && composer()) {
      tickets.delete(ticket);
      commit(text);
      state(ticket.key).review = notes;
      render();
      return true;
    }
    park(ticket, text, notes); return false;
  }
  function stopPose() { clearTimeout(timer); timer = 0; bar.classList.remove('is-placed'); pose(false); }
  function select() {
    const next = scope();
    if (next !== lastScope) {
      lastScope = next; epoch++; revision = 0; pending = null; translate.disabled = false;
      speech.hidden = true; stopPose();
    }
    render();
  }
  function completed(event) {
    const { run, id, eventSeq } = event.detail || {};
    if (!id || !run || run !== runId() || !scope()) return;
    if (translation?.run === run && translation.id === id) { render(); return; }
    const sameRun = translation?.run === run;
    const cache = sameRun ? translation.cache : {};
    const dismissed = sameRun && translation.dismissed === true;
    translation = { run, id, eventSeq, cache, dismissed, receivedAt: Date.now() };
    pending = null; translate.disabled = false; speech.hidden = true; stopPose(); render(); save();
    if (dismissed) return;
    bar.classList.add('is-placed'); pose(true); timer = setTimeout(stopPose, 5000);
  }
  function hideTranslation() {
    pending = null; translate.disabled = false; speech.hidden = true; stopPose(); save(); render();
  }
  function taskStarted(event) {
    if (!translation || translation.receivedAt > event.detail?.submittedAt) return;
    translation = null;
    hideTranslation();
  }
  dismiss.onclick = () => {
    if (!translation) return;
    translation.dismissed = true;
    hideTranslation();
  };
  translate.onclick = async () => {
    if (!translation || bar.hidden || pending) return;
    const row = translation, id = row.id, token = {};
    speech.hidden = false;
    if (Object.hasOwn(row.cache, id)) { speech.textContent = row.cache[id]; return; }
    speech.textContent = '正在解读…'; pending = token; translate.disabled = true;
    try {
      const res = await request('/api/dimension/work/runs/' + encodeURIComponent(row.run) + '/side-chat/explain',
        { method: 'POST', body: JSON.stringify({ ...(row.eventSeq ? { eventSeq: row.eventSeq } : { callId: id }), botId: botId() }) });
      if (pending !== token || row !== translation || row.dismissed) return;
      if ((row.eventSeq ? res.eventSeq !== row.eventSeq : res.callId !== id) || res.runId !== row.run || !res.text) throw new Error('解释与这轮输出不匹配');
      row.cache[id] = res.text; speech.textContent = res.text; save();
    } catch (err) {
      if (pending === token) speech.textContent = petRequestError(err, '这次没能解释清楚，点一下翻译可以重试。');
    } finally { if (pending === token) { pending = null; translate.disabled = false; } }
  };
  function migrate(from, to) {
    if (!from || !to || from === to) return;
    for (const ticket of tickets) if (ticket.key === from) ticket.key = to;
    if (!sessions.has(from)) return;
    const previous = state(from), next = state(to);
    next.pins = [...new Set([...next.pins, ...previous.pins])];
    next.drafts = [...new Set([...next.drafts, ...previous.drafts])];
    sessions.delete(from); save(); render();
  }
  composer()?.addEventListener('input', () => {
    revision++;
    if (!composer()?.value && state().review?.length) { state().review = []; render(); }
  }, listen);
  window.addEventListener('dimension:cli-reply-complete', completed, listen);
  window.addEventListener('dimension:work-task-started', taskStarted, listen);
  speech.hidden = true; render();
  return { take, safe, park, deliver, select, migrate, pin, abandon: ticket => tickets.delete(ticket), adapted: () => saved.adapt === true, requirements: () => [...state().pins],
    destroy() { pending = null; controller.abort(); clearTimeout(timer); tickets.clear();  draftReview.remove(); bar.remove(); speech.remove(); tray.remove(); pins.remove(); } };
}
export function petRequestError(error, fallback) {
  const detail = String(error?.message || '');
  if (/401|unauthorized|invalid.api.key|鉴权/i.test(detail)) return '桌宠的模型登录失效了。可以在模型设置里重新连接。';
  if (/403|forbidden|access denied/i.test(detail)) return '当前账号没有这个模型的使用权限。可以在设置里换一个模型。';
  if (/429|rate.limit|too many requests/i.test(detail)) return '模型这会儿太忙了，过一会儿再试就行。';
  if (/timed?.?out|timeout|超时/i.test(detail)) return '我等了一会儿，还没收到回复。你可以再试一次。';
  if (/network|fetch|connect|连接|502|503|504/i.test(detail)) return '我这次没连上模型，你可以稍后再试。';
  if (/模型设置|选择 API/.test(detail)) return '桌宠还没连上可用的模型。可以在模型设置里选一个。';
  return fallback;
}

