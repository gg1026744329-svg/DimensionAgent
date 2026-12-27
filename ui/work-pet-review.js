// One companion shares a composer across Work threads. Keep the destination captured at request time.
export function createPetReview({ perch, panel, composer, scope, runId, botId, request, commit, pose, acknowledge }) {
  const storage = 'dimension.workPet.review.v1';
  let saved;
  try { saved = JSON.parse(localStorage.getItem(storage)) || {}; } catch { saved = {}; }
  const tickets = new Set(), removed = new Set();
  const sessions = new Map(Object.entries(saved.sessions || {}));
  let translation = saved.translation || null;
  let submittedAt = Number.isFinite(saved.submittedAt) ? saved.submittedAt : 0;
  if (translation && sessions.get(translation.run)?.dismissed) translation.dismissed = true;
  for (const session of sessions.values()) delete session.dismissed;
  let revision = 0, epoch = 0, lastScope = scope(), timer = 0, pending = null;
  const controller = new AbortController();
  const listen = { signal: controller.signal };
  const writable = field => Boolean(field && !field.disabled && !field.readOnly);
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
  speech.tabIndex = 0;
  function showSpeech(open) {
    speech.hidden = !open;
    translate.setAttribute('aria-expanded', String(open));
    if (open) speech.scrollTop = 0;
  }
  function closeOnEscape(event) {
    if (event.key !== 'Escape' || speech.hidden) return;
    event.stopPropagation();
    showSpeech(false);
    translate.focus({ preventScroll: true });
  }
  speech.onkeydown = translate.onkeydown = closeOnEscape;
  bar.append(translate, dismiss);
  const tray = make('div', 'wpet-draft-tray');
  const pins = make('div', 'wpet-pins');
  const draftReview = make('div', 'wpet-draft-review');
  draftReview.setAttribute('role', 'status');
  panel.prepend(pins);
  const messages = make('div', 'wpet-review-messages');
  messages.append(speech, draftReview);
  perch.append(bar, tray, messages);

  // All offsets are local to the perch. Never move the character to make room for its controls.
  let frame = 0;
  function placeReview() {
    frame = 0;
    if (bar.hidden && tray.hidden && speech.hidden && draftReview.hidden) return;
    const pet = perch.getBoundingClientRect();
    if (!pet.width) return;
    const shell = perch.closest('.main-shell')?.getBoundingClientRect();
    const left = Math.max(0, shell?.left || 0) + 6;
    const right = Math.min(innerWidth, shell?.right || innerWidth) - 6;
    const width = Math.max(bar.offsetWidth, tray.offsetWidth);
    const flip = pet.left - left < width + 6 && right - pet.right > pet.left - left;
    for (const control of [bar, tray]) {
      control.style.left = flip ? 'calc(100% + 6px)' : 'auto';
      control.style.right = flip ? 'auto' : 'calc(100% + 6px)';
    }
    tray.style.bottom = (bar.hidden ? 5 : bar.offsetHeight + 10) + 'px';
    if (speech.hidden && draftReview.hidden) return;
    const upper = Math.min(pet.top, tray.hidden ? pet.top : tray.getBoundingClientRect().top);
    const chat = perch.closest('.main-shell')?.querySelector('#transcript')?.getBoundingClientRect();
    const card = perch.closest('#composerCard')?.getBoundingClientRect();
    const above = upper - (chat?.top || 0) - 12;
    const below = (card?.top || innerHeight) - pet.bottom - 12;
    messages.style.maxWidth = Math.max(0, right - left) + 'px';
    messages.style.maxHeight = Math.max(0, above, below) + 'px';
    const x = Math.max(left, Math.min(pet.right - messages.offsetWidth, right - messages.offsetWidth));
    messages.style.left = (x - pet.left) + 'px';
    const down = above < messages.offsetHeight && below > above;
    messages.style.top = down ? 'calc(100% + 6px)' : 'auto';
    messages.style.bottom = down ? 'auto' : (pet.bottom - upper + 6) + 'px';
  }
  function schedulePlacement() {
    if (!frame) frame = requestAnimationFrame(placeReview);
  }
  const motion = new MutationObserver(schedulePlacement);
  motion.observe(perch, { attributes: true, attributeFilter: ['class', 'style'] });
  const sizing = new ResizeObserver(schedulePlacement);
  for (const node of [perch, bar, tray, messages, perch.closest('.main-shell')]) {
    if (node) sizing.observe(node);
  }
  window.addEventListener('resize', schedulePlacement, listen);
  controller.signal.addEventListener('abort', () => {
    motion.disconnect();
    sizing.disconnect();
    cancelAnimationFrame(frame);
  }, { once: true });

  function state(key = scope()) {
    if (!sessions.has(key)) sessions.set(key, { pins: [], drafts: [] });
    return sessions.get(key);
  }
  const nonemptyPins = st => st.pins.filter(text => text.trim());
  // Each window owns only its edits. Never flush a cached copy of every session.
  const draftText = d => typeof d === 'string' ? d : d.text;
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const unsaved = make('div','wpet-review-unsaved');
  unsaved.setAttribute('role','status');
  unsaved.hidden = true;
  pins.after(unsaved);
  let fallback = null, persisted = structuredClone(saved);
  function latest() {
    let data;
    try { data = JSON.parse(localStorage.getItem(storage)) || {}; }
    catch { return structuredClone(fallback || persisted); }
    if (!fallback) {
      persisted = structuredClone(data);
      return data;
    }
    // Rebase only unsaved changes after a quota failure. Do not replay a
    // complete stale snapshot over another window's successful writes.
    const rows = new Map(Object.entries(data.sessions || {}));
    const prior = new Map(Object.entries(persisted.sessions || {}));
    const pendingRows = new Map(Object.entries(fallback.sessions || {}));
    for (const key of new Set([...prior.keys(), ...pendingRows.keys()])) {
      const before = prior.get(key) || blank();
      const local = pendingRows.get(key) || blank();
      if (same(local,before)) continue;
      const row = rows.get(key) || blank();
      const choices = [...(row.alternatives || []), ...(local.alternatives || [])];
      if (!same(local.pins,before.pins)) {
        if (!same(row.pins,before.pins) && !same(row.pins,local.pins)) choices.push(row.pins);
        row.pins = local.pins;
      }
      row.alternatives = choices.filter((v,i) => !same(v,row.pins) && choices.findIndex(x=>same(x,v))===i);
      const drafts = new Map(row.drafts.map(d=>[draftText(d),d]));
      for (const item of before.drafts) {
        if (!local.drafts.some(d => draftText(d) === draftText(item))) drafts.delete(draftText(item));
      }
      for (const item of local.drafts) {
        if (!before.drafts.some(d => same(d,item))) drafts.set(draftText(item),item);
      }
      row.drafts = [...drafts.values()];
      if (row.pins.length || row.drafts.length || row.alternatives.length) rows.set(key,row);
      else rows.delete(key);
    }
    data.sessions = Object.fromEntries(rows);
    if (same(data.translation,persisted.translation)) data.translation = fallback.translation;
    data.submittedAt = Math.max(data.submittedAt || 0,fallback.submittedAt || 0);
    return data;
  }
  function store(data) {
    try {
      localStorage.setItem(storage, JSON.stringify(data));
      fallback = null;
      persisted = structuredClone(data);
      unsaved.hidden = true;
    } catch {
      fallback = data;
      unsaved.textContent = window.DimI18n?.getLanguage?.()==='en'
        ? 'Local save failed. Copy your changes before closing.'
        : '本地保存失败，关闭前请复制要保留的内容。';
      unsaved.hidden = false;
    }
  }
  function save() {
    const data = latest();
    data.submittedAt = Math.max(submittedAt, data.submittedAt || 0);
    const other = data.translation;
    const time = row => row?.completedAt ?? row?.receivedAt ?? 0;
    if (!translation && time(other) > submittedAt) return;
    if (translation && (time(translation) < data.submittedAt || time(other) > time(translation))) return;
    data.translation = translation;
    store(data);
  }
  function blank() { return {pins:[],drafts:[]}; }
  function change(key, mutate) {
    const data = latest();
    const all = new Map(Object.entries(data.sessions || {}));
    const row = all.get(key) || blank();
    const result = mutate(row,all);
    if (row.pins.length || row.drafts.length || row.alternatives?.length) all.set(key,row);
    else all.delete(key);
    data.sessions = Object.fromEntries(all);
    store(data);
    if (!same(state(key).drafts,row.drafts)) state(key).drafts = row.drafts;
    return result;
  }
  function savePins(st, before, discard) {
    const values = nonemptyPins(st);
    change(scope(), row => {
      const alternatives = (row.alternatives || []).filter(v => !same(v,discard) && !same(v,values));
      if (!same(row.pins,before) && !same(row.pins,values) && !alternatives.some(v=>same(v,row.pins)))
        alternatives.push(row.pins);
      row.pins = values;
      st.alternatives = row.alternatives = alternatives;
    });
    render();
  }
  // A single tray button may represent matching drafts from multiple
  // requests. Keep the original owner and task for each acknowledgement.
  function mergeDraft(previous, draft) {
    const receipts = new Map();
    for (const item of [previous,draft]) {
      if (!Array.isArray(item?.receipts)) continue;
      for (const r of item.receipts) if (r?.id) receipts.set(r.id,r);
    }
    if (!receipts.size) return draft;
    return {text:draftText(draft),notes:draft.notes||[],receipts:[...receipts.values()].slice(-64)};
  }
  function consume(draft, insert) {
    const accepted = change(scope(),row => {
      const index = row.drafts.findIndex(item=>draftText(item)===draftText(draft));
      if (index < 0) return false;
      // Check the latest stored row first, then insert before retiring it.
      // A failed editor write leaves the draft available for another try.
      if (insert) {
        try { insert(); } catch { return false; }
      }
      return row.drafts.splice(index,1)[0];
    });
    if (!accepted) render();
    else if (Array.isArray(accepted.receipts)) {
      for (const receipt of accepted.receipts) acknowledge?.(receipt);
    }
    return !!accepted;
  }
  function refreshSession() {
    const st=state(), data=latest();
    const row = Object.hasOwn(data.sessions || {}, scope()) ? data.sessions[scope()] : blank();
    if (!pins.contains(document.activeElement)) {
      st.pins=row.pins;
      st.alternatives=row.alternatives;
    }
    st.drafts=row.drafts;
    render();
  }
  // Older clients kept an explanation for every output of the latest session.
  if (translation && (!translation.cache || Object.keys(translation.cache).some(id => id !== translation.id))) {
    const text = translation.cache?.[translation.id];
    translation.cache = typeof text === 'string' ? { [translation.id]: text } : {};
    save();
  }
  function pin(text) {
    const st = state();
    if (!text || st.pins.includes(text) || st.pins.length >= 64) return;
    const before = nonemptyPins(st);
    st.pins.push(text);
    savePins(st,before);
  }
  let renderedPins;
  const conflicts = make('div','wpet-pin-conflicts');
  pins.after(conflicts);
  function renderConflicts(st) {
    conflicts.replaceChildren();
    const en = window.DimI18n?.getLanguage?.()==='en';
    for (const values of st.alternatives || []) {
      const row = make('div','wpet-pin-conflict');
      row.append(make('div','', (en?'Other version':'另一版任务要求')+'\n'+
        (values.join('\n') || (en?'All removed':'已全部撤回'))));
      const use = make('button','wpet-pin-restore',en?'Use this version':'改用这版');
      const keep = make('button','wpet-pin-keep',en?'Keep current':'保留当前');
      const resolve = replace => {
        if (!conflicts.contains(row) || state() !== st) return;
        const before = nonemptyPins(st);
        if (replace) st.pins = [...values];
        savePins(st,before,values);
      };
      use.onclick = () => resolve(true);
      keep.onclick = () => resolve(false);
      row.append(use,keep);
      conflicts.append(row);
    }
    conflicts.hidden = !conflicts.childElementCount;
  }
  let preview = null;
  const english = () => window.DimI18n?.getLanguage?.()==='en';
  function closePreview() {
    const dialog=preview?.dialog;
    preview=null;
    if (dialog) { dialog.close(); dialog.remove(); }
  }
  function openPreview(st,index) {
    if (st!==state() || !st.drafts[index]) return;
    closePreview();
    const en=english(), dialog=make('dialog','wpet-draft-preview');
    const top=make('header',''), title=make('h2','',en?'Draft preview':'草稿预览');
    dialog.setAttribute('aria-label',title.textContent);
    const close=make('button','wpet-preview-close','×');
    close.setAttribute('aria-label',en?'Close':'关闭');
    close.onclick=closePreview;
    top.append(title,close);
    const body=make('pre',''), notes=make('div','wpet-preview-notes');
    body.tabIndex=0;
    const bottom=make('footer',''), back=make('button','wpet-prev',en?'Previous':'上一份');
    const count=make('span',''), next=make('button','wpet-next',en?'Next':'下一份');
    count.setAttribute('aria-live','polite');
    const insert=make('button','wpet-preview-insert',en?'Insert draft':'插入草稿');
    bottom.append(back,count,next,insert);
    dialog.append(top,body,notes,bottom);
    const show=i=>{
      const draft=st.drafts[i];
      if (st!==state() || !draft) return closePreview();
      index=i;
      preview={dialog,st,text:draftText(draft),insert,show};
      if (body.textContent!==preview.text) {
        body.textContent=preview.text;
        body.scrollTop=notes.scrollTop=0;
      }
      notes.textContent=Array.isArray(draft.notes)?draft.notes.join('\n'):'';
      notes.hidden=!notes.textContent;
      count.textContent=(index+1)+' / '+st.drafts.length;
      back.disabled=index===0;next.disabled=index===st.drafts.length-1;
      insert.disabled=!writable(composer());
    };
    back.onclick=()=>show(index-1);
    next.onclick=()=>show(index+1);
    insert.onclick=()=>{
      if (preview?.dialog!==dialog || st!==state() || !writable(composer())) return;
      const i=st.drafts.findIndex(d=>draftText(d)===preview.text);
      const target=tray.querySelectorAll('.wpet-draft-insert')[i];
      closePreview();
      target?.click();
    };
    dialog.oncancel=e=>{e.preventDefault();closePreview();};
    document.body.append(dialog);
    show(index);dialog.showModal();
  }
  function render() {
    const st = state();
    if (preview) {
      const index=st.drafts.findIndex(d=>draftText(d)===preview.text);
      if (preview.st!==st || index<0) closePreview();
      else preview.show(index);
    }
    draftReview.hidden = !st.review?.length;
    draftReview.replaceChildren(...(st.review || []).map(note => make('div', '', note)));
    const visible = Boolean(translation?.id) && !translation.dismissed;
    translate.textContent = visible && translation.run !== runId() ? '翻译上次任务' : '翻译';
    bar.hidden = !visible;
    if (!visible) showSpeech(false);
    renderConflicts(st);
    tray.replaceChildren();
    st.drafts.forEach((draft, index) => {
      const { text, notes } = typeof draft === 'string' ? { text: draft, notes: [] } : draft;
      const label=english()?'Preview':'预览';
      const open=make('button','wpet-draft-open',label+(st.drafts.length>1?' '+(index+1)+'/'+st.drafts.length:''));
      open.setAttribute('aria-haspopup','dialog');
      open.onclick=()=>{if(tray.contains(open)&&st.drafts[index]===draft)openPreview(st,index);};
      const insert = make('button', 'wpet-draft-insert', '插入草稿');
      insert.title = text;
      insert.disabled = !writable(composer());
      insert.onclick = () => {
        const field = composer();
        if (!writable(field) || !scope() || st !== state() || !tray.contains(insert) || st.drafts[index] !== draft) return;
        // Inserting a suggestion never grants permission to replace a selection.
        const end = field.selectionEnd ?? field.value.length;
        const prefix = end > 0 && field.value[end - 1] !== '\n' ? '\n' : '';
        const suffix = end < field.value.length && field.value[end] !== '\n' && !text.endsWith('\n') ? '\n' : '';
        if (!consume(draft,()=>field.setRangeText(prefix + text + suffix, end, end, 'end'))) return;
        // Consume before dispatch. Input listeners may synchronously rerender the tray.
        st.review = notes;
        render();
        field.dispatchEvent(new Event('input', { bubbles: true })); field.focus();
      };
      const remove = make('button', 'wpet-draft-remove', '×');
      remove.title = '丢弃这份草稿'; remove.onclick = () => {
        if (!tray.contains(remove) || st !== state() || st.drafts[index] !== draft) return;
        if (consume(draft)) render();
      };
      remove.setAttribute('aria-label',english()?'Discard draft':'丢弃草稿');
      tray.append(open,insert,remove);
    });
    tray.hidden = !st.drafts.length;
    // CLI completions, parked drafts and translation updates must not detach
    // a focused textarea or interrupt an in-progress IME composition.
    if (renderedPins === st && pins.childElementCount === st.pins.length &&
        st.pins.every((value, i) => pins.children[i].firstElementChild.value === value)) return;
    renderedPins = st;
    pins.replaceChildren();
    st.pins.forEach((text, index) => {
      const row = make('div', 'wpet-pin-row');
      const field = make('textarea', 'wpet-pin-text'); field.rows = 1; field.value = text;
      field.setAttribute('aria-label', '本任务要求'); field.maxLength = 4000;
      const active = () => pins.contains(row) && renderedPins === st && st === state();
      const update = () => {
        if (!active() || st.pins[index] === field.value) return;
        const before = nonemptyPins(st);
        st.pins[index] = field.value;
        savePins(st,before);
      };
      const drop = () => {
        if (!active()) return;
        const before = nonemptyPins(st);
        st.pins.splice(index, 1); savePins(st,before);
      };
      field.oninput = update;
      field.onchange = () => { if (field.value.trim()) update(); else drop(); };
      const remove = make('button', 'wpet-pin-remove', '撤回'); remove.onclick = drop;
      row.append(field, remove); pins.append(row);
    });
    pins.hidden = !st.pins.length;
  }
  function take(key = scope()) {
    const ticket = { key, revision, value: composer()?.value ?? '', epoch };
    tickets.add(ticket); return ticket;
  }
  function safe(ticket) {
    return tickets.has(ticket) && writable(composer()) && ticket.key && ticket.key === scope() && ticket.revision === revision && ticket.epoch === epoch &&
      ticket.value === (composer()?.value ?? '') && !ticket.value;
  }
  function park(ticket, text, notes = []) {
    if (!tickets.delete(ticket)) return;
    change(ticket.key, row => {
      const index = row.drafts.findIndex(item=>draftText(item)===text);
      const item = mergeDraft(row.drafts[index],{text,notes,...(ticket.receipt?{receipts:[ticket.receipt]}:{})});
      if (index < 0) row.drafts.push(item);
      else row.drafts[index] = item;
    });
    render();
  }
  function deliver(ticket, text, notes = []) {
    if (safe(ticket) && commit(text) !== false) {
      tickets.delete(ticket);
      if (ticket.receipt) acknowledge?.(ticket.receipt);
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
      showSpeech(false); stopPose();
      return refreshSession();
    }
    render();
  }
  function completed(event) {
    const { run, id, eventSeq, sequence, completedAt } = event.detail || {};
    if (!id || !run || removed.has(run) || run !== runId() || !scope()) return;
    const sameRun = translation?.run === run;
    if (Number.isFinite(completedAt) && (completedAt < submittedAt ||
        (!sameRun && completedAt < (translation?.completedAt ?? translation?.receivedAt)))) return;
    if (sameRun && Number.isSafeInteger(sequence) && sequence < translation.sequence) return;
    if (translation?.run === run && translation.id === id) { render(); return; }
    const dismissed = sameRun && translation.dismissed === true;
    translation = { run, id, eventSeq, sequence, cache: {}, dismissed, receivedAt: Date.now(),
      completedAt: Number.isFinite(completedAt) ? completedAt : undefined };
    pending = null; translate.disabled = false; showSpeech(false); stopPose(); render(); save();
    if (dismissed) return;
    bar.classList.add('is-placed'); pose(true); timer = setTimeout(stopPose, 5000);
  }
  function hideTranslation() {
    pending = null; translate.disabled = false; showSpeech(false); stopPose(); save(); render();
  }
  function taskStarted(event) {
    const start = event.detail?.submittedAt;
    if (!Number.isFinite(start) || start < submittedAt) return;
    submittedAt = start;
    if (!translation || (translation.completedAt ?? translation.receivedAt) > start) { save(); return; }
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
    if (!speech.hidden && Object.hasOwn(row.cache, id)) {
      showSpeech(false);
      return;
    }
    showSpeech(true);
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
    change(to,(row,all) => {
      const previous = all.get(from);
      if (!previous) return;
      row.pins = [...new Set([...row.pins,...previous.pins])];
      const merged = new Map();
      for (const draft of [...previous.drafts,...row.drafts]) {
        const text = draftText(draft);
        merged.set(text,mergeDraft(merged.get(text),draft));
      }
      row.drafts = [...merged.values()];
      row.alternatives = [...(row.alternatives || []),...(previous.alternatives || [])];
      all.delete(from);
    });
    sessions.delete(from); sessions.delete(to); refreshSession();
  }
  window.addEventListener('storage',event => {
    if (event.key === storage && !controller.signal.aborted) refreshSession();
  }, listen);
  composer()?.addEventListener('input', () => {
    revision++;
    if (!composer()?.value && state().review?.length) { state().review = []; render(); }
  }, listen);
  const field = composer();
  const fieldObserver = new MutationObserver(() => {
    if (preview) preview.insert.disabled=!writable(composer());
    for (const button of tray.querySelectorAll('.wpet-draft-insert')) button.disabled = !writable(composer());
  });
  if (field) fieldObserver.observe(field, { attributes: true, attributeFilter: ['disabled', 'readonly'] });
  controller.signal.addEventListener('abort', () => fieldObserver.disconnect(), { once: true });
  window.addEventListener('dimension:cli-reply-complete', completed, listen);
  window.addEventListener('dimension:work-task-started', taskStarted, listen);
  showSpeech(false); render();
  function forgetRuns(ids) {
    for (const id of ids) { removed.add(id); sessions.delete(id); }
    for (const ticket of tickets) if (ids.has(ticket.key)) tickets.delete(ticket);
    if (ids.has(translation?.run)) {
      translation = pending = null;
      translate.disabled = false;
      showSpeech(false);
      speech.textContent = '';
      stopPose();
    }
    // Preserve changes to unrelated sessions made by another window.
    const data = latest();
    for (const id of ids) if (data.sessions) delete data.sessions[id];
    if (ids.has(data.translation?.run)) data.translation = null;
    store(data);
    render();
  }
  return { forgetRuns, take, safe, park, deliver, select, migrate, pin, abandon: ticket => tickets.delete(ticket), adapted: () => saved.adapt === true, requirements: () => nonemptyPins(state()),
    destroy() { closePreview(); pending = null; controller.abort(); clearTimeout(timer); tickets.clear();  messages.remove(); bar.remove(); tray.remove(); pins.remove(); conflicts.remove(); unsaved.remove(); } };
}
export function petRequestError(error, fallback) {
  const detail = String(error?.message || '');
  if (/401|unauthorized|invalid.api.key|鉴权/i.test(detail)) return '模型连接验证失败。请到模型设置里检查登录状态或接口配置。';
  if (/403|forbidden|access denied/i.test(detail)) return '当前账号没有这个模型的使用权限。可以在设置里换一个模型。';
  if (/429|rate.limit|too many requests/i.test(detail)) return '请求太频繁，稍等一会儿再试。';
  if (/timed?.?out|timeout|超时/i.test(detail)) return '这次等得有点久，还没收到回复。可以再试一次。';
  if (/Model provider interrupted generation|Model stream ended before a complete response/i.test(detail)) return '模型中途停止了，这次没有收到完整内容。可以再试一次。';
  if (/Model output token limit reached/i.test(detail)) return '模型用完了这次的输出额度，内容没写完。可以缩小范围后再试。';
  if (detail.includes('给出完整解读前已用完输出额度')) return '这次解读用完了模型的输出额度，没能说完。';
  if (/network|fetch|connect|连接|502|503|504/i.test(detail)) return '我这次没连上模型，你可以稍后再试。';
  if (/模型设置|选择 API/.test(detail)) return '还没有可用的模型。请先在模型设置里选一个。';
  if (/这项技能|重新选用技能|伙伴主聊天/.test(detail)) return '技能暂时用不了。移除输入框上的技能后，就能直接发送。';
  if (/附件还没上传|附件已不可用/.test(detail)) return '附件还没准备好，等上传完成或重新添加后再试。';
  return fallback;
}
