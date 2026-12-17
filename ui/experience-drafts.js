const LOCAL_PREFIX = 'dimension.conversation-draft.v1.';
const MAX_LOCAL_DRAFTS = 16;
const MAX_LOCAL_TOTAL_BYTES = 256 * 1024;
const MAX_DRAFT_BYTES = 64 * 1024;
const WINDOW_LOCK = 'dimension.draft-window.';
let windowIdentity;

function draftWindow() {
  if (windowIdentity) return windowIdentity;
  windowIdentity = {id:'',ready:null};
  try {
    windowIdentity.id = sessionStorage.getItem('dimension.draft-window') || crypto.randomUUID();
    sessionStorage.setItem('dimension.draft-window',windowIdentity.id);
    if (navigator.locks) {
      windowIdentity.ready = new Promise(resolve => {
        const claim = () => navigator.locks.request(WINDOW_LOCK + windowIdentity.id,{ifAvailable:true},lock => {
          if (!lock) {
            // Duplicating a tab can also duplicate its sessionStorage.
            windowIdentity.id = crypto.randomUUID();
            sessionStorage.setItem('dimension.draft-window',windowIdentity.id);
            return claim();
          }
          resolve();
          return new Promise(done => window.addEventListener('pagehide',done,{once:true}));
        });
        claim().catch(resolve);
      });
      windowIdentity.ready.then(() => { windowIdentity.ready = null; });
    }
  } catch { /* Storage and Web Locks are optional. */ }
  return windowIdentity;
}

function normalizedContext(context) {
  if (!context) return null;
  const mode = context.mode === 'work' ? 'work' : 'chat';
  const groupId = String(context.groupId || '');
  const botId = groupId ? '' : String(context.botId || '');
  if (!botId && !groupId) return null;
  const runId = mode === 'work' && !groupId ? String(context.runId || '') : '';
  return { mode, botId, groupId, ...(runId ? {runId, channel:context.channel === 'advisor' ? 'advisor' : 'main'} : {}) };
}

function contextKey(context) {
  const value = normalizedContext(context);
  return value ? JSON.stringify([value.mode, value.botId, value.groupId, ...(value.runId ? [value.runId,value.channel] : [])]) : '';
}

function utf8Bytes(text) {
  return new TextEncoder().encode(String(text || '')).byteLength;
}

export function updateDraftComparison(anchor, conflict) {
  let button = anchor.previousElementSibling;
  if (!button?.classList.contains('draft-compare-button')) button = null;
  if (!conflict) { button?.remove(); return; }
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'draft-compare-button keyboard-help-btn';
    button.textContent = '比较草稿';
    anchor.before(button);
  }
  button.onclick = () => {
    const dialog = document.createElement('dialog');
    dialog.className = 'draft-comparison';
    dialog.setAttribute('aria-label','比较草稿');
    const title = document.createElement('h2');
    title.textContent = '选择要保留的草稿';
    dialog.append(title);
    for (const [label,text,local] of [['本机版本',conflict.localText,true],['服务端版本',conflict.remoteText,false]]) {
      const heading = document.createElement('h3');
      heading.textContent = label;
      const preview = document.createElement('pre');
      preview.textContent = text || '（空草稿）';
      const choose = document.createElement('button');
      choose.type = 'button';
      choose.textContent = '采用' + label;
      choose.onclick = () => { dialog.close(); conflict.choose(local); };
      dialog.append(heading,preview,choose);
    }
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '稍后处理';
    cancel.onclick = () => dialog.close();
    dialog.append(cancel);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  };
}

/**
 * Versioned server drafts with a small, explicit local outbox. The outbox is
 * only a failure fallback; it never submits a message and never evicts unsent
 * text to make room for another context.
 */
export function createConversationDrafts(api, { storage, onStatus = () => {} } = {}) {
  let local = storage;
  if (!local) {
    try { local = globalThis.localStorage; } catch { local = null; }
  }
  const records = new Map(), removed = new Set();
  let activeKey = '', activation = 0;
  const writer = draftWindow();

  const recordFor = context => {
    const key = contextKey(context);
    if (!key || removed.has(normalizedContext(context)?.runId)) return null;
    if (!records.has(key)) records.set(key, {
      key, context: normalizedContext(context), text: '', revision: 0,
      mutation: 0, sendVersion: 0, committedWrites: 0, lastActivation: 0,
      timer: 0, queue: Promise.resolve(), loading: Promise.resolve(), loaded: false,
    });
    return records.get(key);
  };

  const localKey = key => LOCAL_PREFIX + encodeURIComponent(key) + (writer.id ? '.' + writer.id : '');
  const readLocal = key => {
    if (!local) return null;
    try {
      const value = JSON.parse(local.getItem(localKey(key)) || 'null');
      if (!value || value.key !== key || typeof value.text !== 'string' || typeof value.mutation !== 'number') return null;
      return value;
    } catch { return null; }
  };
  const localEntries = () => {
    const rows = [];
    if (!local) return rows;
    try {
      for (let index = 0; index < local.length; ++index) {
        const key = local.key(index);
        if (!key?.startsWith(LOCAL_PREFIX)) continue;
        let value;
        try { value = JSON.parse(local.getItem(key) || 'null'); } catch { continue; }
        if (value && typeof value.text === 'string') rows.push({...value,storageKey:key});
      }
    } catch { /* A blocked/corrupt store must not clear the visible editor. */ }
    return rows;
  };
  const writeLocal = record => {
    if (!local || record.deleted) return false;
    const value = {
      key: record.key, context: record.context, text: record.text,
      mutation: record.mutation, updatedAt: Date.now(),
      baseRevision: record.revision,
      writer:writer.id,
    };
    const serialized = JSON.stringify(value);
    const others = localEntries().filter(row => row.storageKey !== localKey(record.key));
    if (utf8Bytes(record.text) > MAX_DRAFT_BYTES || others.length >= MAX_LOCAL_DRAFTS ||
        utf8Bytes(serialized) + others.reduce((sum, row) => sum + utf8Bytes(JSON.stringify(row)), 0) > MAX_LOCAL_TOTAL_BYTES) {
      onStatus({ state: 'error', message: '本机草稿空间已满；输入仍保留，请恢复服务后保存。' });
      return false;
    }
    try { local.setItem(localKey(record.key), serialized); return true; }
    catch { return false; }
  };
  const removeLocal = (record, mutation) => {
    if (!local) return;
    try {
      const existing = readLocal(record.key);
      if (existing && existing.mutation === mutation) local.removeItem(localKey(record.key));
      const source = record.recovered;
      if (source) {
        const saved = JSON.parse(local.getItem(source.storageKey) || 'null');
        if (saved && saved.mutation === source.mutation && saved.text === source.text &&
            saved.updatedAt === source.updatedAt && record.text === source.text) local.removeItem(source.storageKey);
        record.recovered = null;
      }
    } catch { /* The server copy remains authoritative. */ }
  };

  function capture(text, record = records.get(activeKey)) {
    if (!record || record.deleted) return;
    const next = String(text ?? '');
    if (record.text === next) return;
    record.text = next;
    ++record.mutation;
    writeLocal(record);
    if (record.conflict) { showConflict(record); return; }
    if (record.key === activeKey) onStatus({ state: 'saving' });
    clearTimeout(record.timer);
    record.timer = setTimeout(() => { void flush(record); }, 220);
  }

  function showConflict(record) {
    if (activeKey !== record.key) return;
    const remote = record.conflict;
    onStatus({state:'local', message:'另一窗口已修改草稿，本机文字已保留。', conflict:{
      localText:record.text, remoteText:remote.text,
      choose(useLocal) {
        if (activeKey !== record.key || record.conflict !== remote) return;
        record.revision = remote.revision;
        record.conflict = null;
        if (useLocal) {
          writeLocal(record);
          void flush(record);
        } else {
          removeLocal(record,record.mutation);
          record.text = remote.text;
          ++record.mutation;
          record.apply?.(record.text);
          onStatus({state:record.text ? 'restored' : 'empty'});
        }
      },
    }});
  }

  async function readRemote(record) {
    const result = await api('/api/dimension/draft?' + new URLSearchParams(record.context));
    const remote = result?.draft;
    if (remote && contextKey(remote) !== record.key) throw new Error('草稿服务返回了其他上下文');
    return {text:remote?.text || '', revision:remote ? Number(remote.revision) : 0};
  }

  async function handleFailure(record,error) {
    if (record.deleted) return;
    writeLocal(record);
    if (error.status === 409) {
      try {
        record.conflict = await readRemote(record);
        showConflict(record);
        return;
      } catch { /* Keep the original base revision for the next recovery. */ }
    }
    if (activeKey === record.key) onStatus({state:'local',message:'草稿保留在本机，尚未同步。'});
  }

  // The queue can include cleanup waiting for an initial read. Track just the
  // write currently being acknowledged, so a reopening never waits on itself.
  async function writing(record, fn) {
    let release;
    record.writeAck = new Promise(resolve => { release = resolve; });
    try { return await fn(); }
    finally { record.writeAck = null; release(); }
  }

  function flush(record) {
    clearTimeout(record.timer);
    record.timer = 0;
    record.queue = record.queue.then(() => writing(record, async () => {
      if (record.deleted || record.conflict) return;
      const mutation = record.mutation, text = record.text, baseRevision = record.revision;
      if (!text) {
        if (!baseRevision) {
          removeLocal(record, mutation);
          if (activeKey === record.key) onStatus({ state: 'empty' });
          return;
        }
        try {
          await api('/api/dimension/draft', {
            method: 'DELETE',
            body: JSON.stringify({ ...record.context, revision: String(baseRevision) }),
          });
          ++record.committedWrites;
          if (record.revision === baseRevision) record.revision = 0;
          if (record.mutation === mutation) {
            removeLocal(record, mutation);
            if (activeKey === record.key) onStatus({ state: 'empty' });
          } else writeLocal(record);
        } catch (error) {
          // Keep even an intentionally empty outbox entry. Otherwise an older
          // server draft would reappear after reopening the conversation.
          await handleFailure(record,error);
        }
        return;
      }
      try {
        const result = await api('/api/dimension/draft', {
          method: 'PUT',
          body: JSON.stringify({ ...record.context, text, baseRevision: String(baseRevision) }),
        });
        const saved = result?.draft;
        if (!saved || contextKey(saved) !== record.key || saved.text !== text) throw new Error('草稿服务返回了不匹配的上下文');
        ++record.committedWrites;
        // A newer response updates only the base version. Newer visible text is
        // kept and will be saved by the next queued operation.
        if (record.mutation === mutation || record.revision === baseRevision) {
          record.revision = Number(saved.revision);
        }
        if (record.mutation === mutation) {
          removeLocal(record, mutation);
          if (activeKey === record.key) onStatus({ state: 'saved' });
        } else {
          writeLocal(record);
        }
      } catch (error) {
        await handleFailure(record,error);
      }
    }));
    return record.queue;
  }

  async function activate(context, { readCurrent, apply } = {}) {
    if (activeKey && readCurrent) capture(readCurrent());
    const next = normalizedContext(context), key = contextKey(next);
    if (key === activeKey) return;
    activeKey = key;
    const ticket = ++activation;
    const record = recordFor(next);
    if (!record) { apply?.(''); onStatus({ state: 'empty' }); return; }
    record.lastActivation = ticket;
    let pending = writer.ready ? null : readLocal(key);
    record.recovered = null;
    record.apply = apply;
    if (pending) {
      record.revision = Number.isSafeInteger(pending.baseRevision) ? pending.baseRevision : 0;
      record.text = pending.text;
      record.mutation = Math.max(record.mutation, pending.mutation);
    }
    apply?.(record.text);
    onStatus({ state: record.text ? 'restored' : 'empty' });
    let startingMutation = record.mutation;
    const startingSendVersion = record.sendVersion;
    record.loading = (async () => {
      try {
        if (writer.ready) await writer.ready;
        if (!pending && record.mutation === startingMutation && record.sendVersion === startingSendVersion) {
          const candidates = localEntries().filter(row => row.key === key);
          if (candidates.length) {
            let held;
            try { held = (await navigator.locks.query()).held; } catch {}
            if (ticket !== activation || record.mutation !== startingMutation || record.sendVersion !== startingSendVersion) return;
            pending = candidates.filter(row => !row.writer || row.writer === writer.id ||
              (held && !held.some(lock => lock.name === WINDOW_LOCK + row.writer)))
              .sort((a,b)=>b.updatedAt-a.updatedAt)[0];
            if (pending) {
              record.recovered = pending;
              record.text = pending.text;
              record.revision = Number.isSafeInteger(pending.baseRevision) ? pending.baseRevision : 0;
              record.mutation = Math.max(record.mutation,pending.mutation);
              startingMutation = record.mutation;
              apply?.(record.text);
            }
          }
        }
        let remote;
        for (;;) {
          while (record.writeAck) await record.writeAck;
          if (record.lastActivation !== ticket) return;
          const before = record.committedWrites;
          remote = await readRemote(record);
          if (record.lastActivation !== ticket) return;
          // The server may have accepted our write before it returned the new
          // revision to this window. Re-read across either order of the replies.
          if (!record.writeAck && record.committedWrites === before) break;
        }
        record.loaded = true;
        const latestLocal = readLocal(key) || record.recovered;
        if (pending && record.sendVersion !== startingSendVersion && remote.revision !== record.revision) {
          record.conflict = remote;
          return;
        }
        // Our own save can empty the local outbox while this view is loading.
        // A different later server version still needs an explicit choice.
        if ((latestLocal || record.mutation !== startingMutation) && record.sendVersion === startingSendVersion &&
            remote.revision !== record.revision && record.text !== remote.text) {
          record.conflict = remote;
          if (!latestLocal) writeLocal(record);
          showConflict(record);
          return;
        }
        record.conflict = null;
        record.revision = remote.revision;
        const unchanged = record.mutation === startingMutation && record.sendVersion === startingSendVersion;
        // Pending local input or anything typed/sent while this request was in
        // flight is newer than the response and must not be overwritten by it.
        if (unchanged) {
          if (!latestLocal) record.text = remote?.text || '';
          if (ticket === activation && activeKey === key) {
            apply?.(record.text);
            onStatus({ state: record.text ? (latestLocal ? 'local' : 'restored') : 'empty' });
          }
        }
        if (latestLocal && record.sendVersion === startingSendVersion) {
          if (record.text === remote.text) removeLocal(record,record.mutation);
          else void flush(record);
        }
      } catch {
        if (ticket === activation && activeKey === key && record.sendVersion === startingSendVersion)
          onStatus({ state: record.text ? 'local' : 'error' });
      }
    })();
    await record.loading;
  }

  // Only an answer to this exact draft can clear it, even after a task switch.
  function beginAdvisorSend(context, text) {
    const record = records.get(activeKey);
    if (!record || record.deleted || record.context.channel !== 'advisor' ||
        contextKey(context) !== activeKey) return null;
    capture(text,record);
    const {mutation,sendVersion} = record;
    return {
      ready: record.timer ? flush(record) : record.queue,
      acknowledge() {
        if (!record.deleted && record.mutation === mutation && record.sendVersion === sendVersion &&
            record.text === text) return clearAfterSend(record);
      }
    };
  }

  function clearAfterSend(record = records.get(activeKey)) {
    if (!record || record.deleted) return;
    clearTimeout(record.timer);
    const mutation = record.mutation;
    ++record.sendVersion;
    record.text = '';
    removeLocal(record, mutation);
    if (record.key===activeKey) onStatus({ state: 'empty' });
    // This operation is chained after older saves. If the user types again
    // while waiting, the mutation check preserves the new draft.
    record.queue = record.queue.then(async () => {
      await record.loading;
      if (record.conflict) { record.conflict = null; return; }
      if (record.mutation !== mutation || record.text !== '') return;
      if (!record.revision) return;
      const revision = record.revision;
      await writing(record, async () => {
        try {
          await api('/api/dimension/draft', {
            method: 'DELETE',
            body: JSON.stringify({ ...record.context, revision: String(revision) }),
          });
          ++record.committedWrites;
          if (record.revision === revision) record.revision = 0;
          if (record.mutation !== mutation) writeLocal(record);
        } catch (error) {
          // A conflict means another/newer draft exists. Never restore the sent
          // text over it and never retry an unconditional delete.
          if (activeKey === record.key && error.status !== 409) onStatus({ state: 'error', message: '消息已提交；服务端草稿清理失败，不会自动重发。' });
        }
      });
    });
    return record.queue;
  }

  function flushAll() {
    if (activeKey) {
      const record = records.get(activeKey);
      if (record?.timer) void flush(record);
    }
  }

  async function restoreUnsent(context, text, confirm = () => true, allowSame = false) {
    const record = recordFor(context);
    if (!record) return false;
    await record.loading;
    if (record.deleted || record.conflict || (record.text && !(allowSame && record.text===text)) || !confirm()) return false;
    capture(text, record);
    if (record.key === activeKey) record.apply?.(text);
    return true;
  }
  function takeForCreatedTask(context) {
    const record = records.get(contextKey(context)), text = record?.text || '';
    if (text && !record.conflict) {
      if (record.key===activeKey) record.apply?.('');
      clearAfterSend(record);
      return text;
    }
    return '';
  }
  function placeInTask(context, text) {
    const record = recordFor(context);
    if (!text || !record || record.conflict || (record.text && record.text !== text)) return false;
    capture(text, record);
    if (activeKey === record.key) record.apply?.(text);
    return true;
  }
  function forgetRuns(ids) {
    for (const id of ids) if (id) removed.add(id);
    for (const [key, record] of records) {
      if (!removed.has(record.context.runId)) continue;
      clearTimeout(record.timer);
      record.deleted = true;
      record.lastActivation = 0;
      records.delete(key);
      if (activeKey === key) {
        activeKey = '';
        ++activation;
        record.apply?.('');
        onStatus({state:'empty'});
      }
    }
    for (const row of localEntries()) {
      if (removed.has(normalizedContext(row.context)?.runId) && contextKey(row.context) === row.key) {
        try { local.removeItem(row.storageKey); } catch {}
      }
    }
  }
  return { forgetRuns, activate, capture, beginAdvisorSend, clearAfterSend, restoreUnsent, takeForCreatedTask, placeInTask, flushAll, contextKey };
}
