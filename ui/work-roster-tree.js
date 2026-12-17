// Work 左侧极简会话栏控制器（对标图五）：
// 仅展示单人 Work 会话；
// 默认每条会话只出现一次。按时间查看时平铺所有会话，置顶优先。
import { openMessageMenu, messageActionNotice } from './message-context-ui.js';
import { svgIcon } from './ui-icons.js';
import { workUserText } from './work-attachment-drafts.js';

const VIEW_MODE_KEY = 'dimension-work-sidebar-view';
const EXPANDED_KEY = 'dimension-work-sidebar-expanded';

const ACTIVE_STATUSES = new Set(['queued', 'planning', 'running', 'waiting', 'waiting-approval', 'stopping']);
const ATTENTION = new Map([
  ['waiting-approval', '待批准'], ['interrupted', '已中断'], ['blocked', '受阻'],
  ['failed', '执行出错'], ['partial', '阶段交付'],
]);

function taskStatus(status) {
  const label = document.createElement('span');
  label.className = 'wrt-task-status';
  label.dataset.status = status;
  label.textContent = ATTENTION.get(status);
  return label;
}

const PROCESS_STATUSES = new Set([
  'queued', 'planning', 'running', 'waiting-approval', 'stopping',
  'completed', 'partial', 'failed', 'cancelled', 'interrupted', 'blocked', 'waiting',
]);
const EMPTY_DRAFT_STATUSES = new Set(['draft', 'idle', 'empty']);

const SPINNER_SVG = `<svg class="wrt-spinner-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
  <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-opacity="0.18" stroke-width="1.6"/>
  <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
</svg>`;

const TRASH_SVG = `<svg class="ui-svg-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <path d="M2.75 4.25h10.5M6 4.25V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.25M4.25 4.25l.6 8.2a1.25 1.25 0 0 0 1.25 1.15h3.8a1.25 1.25 0 0 0 1.25-1.15l.6-8.2"/>
</svg>`;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function isGroupWorkItem(item) {
  return Boolean(item?.groupId || item?.legacyGroupReadOnly);
}

// 仅保留已有实际提问或执行过程的单人工作会话，过滤尚未产生过程的空壳/草稿占位记录
function hasWorkProcess(item) {
  if (!item || !item.id || isGroupWorkItem(item)) return false;
  if (item.isDraft || item.draft) return false;
  const statusStr = String(item.status || '').trim();
  const hasText = Boolean(String(item.text || '').trim() || String(item.customTitle || '').trim());
  const hasOutput = Number(item.artifactCount || 0) > 0 || Number(item.memberCount || 0) > 0;
  const hasEvents = Array.isArray(item.events) ? item.events.length > 0 : Number(item.lastSeq || 0) > 0;
  if (EMPTY_DRAFT_STATUSES.has(statusStr) && !hasEvents && !hasOutput) return false;
  if (!hasText && !hasOutput && !hasEvents) return false;
  if (!hasText && !PROCESS_STATUSES.has(statusStr)) return false;
  return true;
}

function isRealLocalProjectCwd(cwd, managed) {
  if (managed) return false;
  const raw = String(cwd || '').trim();
  if (!raw) return false;
  if (raw.startsWith('\\\\') || raw.includes('/var/lib/dimension/managed')) return false;
  return true;
}

function normalizeProjectKey(cwd) {
  const raw = String(cwd || '').trim().replace(/\//g, '\\');
  const trimmed = raw.replace(/\\+$/, '');
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed.toLowerCase()}\\`;
  return trimmed.toLowerCase();
}

function formatProjectLabel(cwd) {
  const raw = String(cwd || '').trim();
  if (!raw) return '';
  const trimmed = raw.replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed.toUpperCase()}\\`;
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || trimmed;
}

// 仅收集绑定了真实本机项目目录的单人会话，按路径规范化归组并保留活跃倒序
function buildProjectGroups(soloItems) {
  const map = new Map();
  for (const item of soloItems) {
    if (!isRealLocalProjectCwd(item.projectCwd, item.managedWorkspace)) continue;
    const rawPath = String(item.projectCwd).trim();
    const key = normalizeProjectKey(rawPath);
    if (!map.has(key)) {
      map.set(key, {
        key,
        fullPath: rawPath,
        label: formatProjectLabel(rawPath),
        items: [],
      });
    }
    map.get(key).items.push(item);
  }
  const groups = [...map.values()];
  // Add only enough ancestry to tell identically named folders apart.
  const siblings = new Map();
  for (const group of groups) {
    const label = group.label.toLowerCase();
    if (!siblings.has(label)) siblings.set(label, []);
    siblings.get(label).push(group);
  }
  for (const matches of siblings.values()) {
    if (matches.length < 2) continue;
    const parts = matches.map(g => g.fullPath.split(/[\\/]/).filter(Boolean));
    for (let depth = 2; ; depth++) {
      const labels = parts.map(p => p.slice(-depth).join(' / '));
      if (new Set(labels.map(s => s.toLowerCase())).size === labels.length ||
          parts.every(p => p.length <= depth)) {
        matches.forEach((g, i) => { g.label = labels[i]; });
        break;
      }
    }
  }
  return groups;
}

function sortedRosterBots(bots, byBot, isBotPinned) {
  const ranked = bots.map(bot => {
    const latest = byBot.get(bot.id)?.[0];
    return { bot, pinned: Boolean(isBotPinned?.(bot)), time: latest?.updatedAt || latest?.createdAt || '' };
  });
  return ranked.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.time.localeCompare(a.time));
}

function deriveThreadTitle(item) {
  const custom = String(item?.customTitle || '').trim();
  if (custom) return custom;
  const firstLine = String(item?.titleText ?? workUserText(item?.text)).trim().replace(/\s+/g, ' ');
  if (!firstLine) return '未命名会话';
  return firstLine.length > 48 ? `${firstLine.slice(0, 48)}…` : firstLine;
}

function compareThreadsDesc(a, b) {
  const pinDiff = Number(Boolean(b?.pinned)) - Number(Boolean(a?.pinned));
  if (pinDiff !== 0) return pinDiff;
  const tb = String(b?.updatedAt || b?.createdAt || '');
  const ta = String(a?.updatedAt || a?.createdAt || '');
  return tb.localeCompare(ta);
}

export function createWorkRosterTree({
  api,
  host,
  getBots,
  getGroups,          // 保留参数签名兼容
  getQuery,
  getActiveState,     // () => ({ botId, groupId, runId, isNewThread })
  botAvatarOf,        // 保留参数签名兼容
  groupAvatarOf,      // 保留参数签名兼容
  botDisplayNameOf,
  isBotPinned,
  onSelectThread,     // ({ kind: 'bot', id, runId, projectCwd })
  onNewThread,        // ({ kind: 'bot', id, projectCwd })
  onBotContextMenu,   // 保留参数签名兼容
  onGroupContextMenu, // 保留参数签名兼容
  promptText,         // ({ title, value, placeholder, confirmLabel }) => Promise<string|null>
  confirmDanger,      // ({ title, message, confirmLabel }) => Promise<boolean>
  onViewModeChange,
  onFocusedSnapshot,
  onThreadDeleted,    // (runId, deletedIds) => void
} = {}) {
  // 保持未使用回调参数的向后兼容性引用
  void getGroups;
  void botAvatarOf;
  void groupAvatarOf;
  void onBotContextMenu;
  void onGroupContextMenu;

  if (!host) {
    return {
      refresh: async () => {},
      syncRunStates: () => {},
      render: () => {},
      setVisible: () => {},
      items: () => [],
      latestFor: () => null,
      setViewMode: () => 'all',
      getViewMode: () => 'all',
      cycleViewMode: () => 'all',
      setFilter: () => {},
      newSoloThread: () => {},
    };
  }

  const validMode = mode => ['recent', 'project', 'attention'].includes(mode) ? mode : 'all';
  let viewMode = 'all';
  try {
    const saved = localStorage.getItem(VIEW_MODE_KEY);
    viewMode = validMode(saved);
  } catch {}

  let collapsedProjects = new Set();
  try {
    const savedExp = JSON.parse(localStorage.getItem(EXPANDED_KEY) || '[]');
    if (Array.isArray(savedExp)) collapsedProjects = new Set(savedExp);
  } catch {}

  const saveCollapsed = () => {
    try { localStorage.setItem(EXPANDED_KEY, JSON.stringify([...collapsedProjects].slice(-120))); } catch {}
  };

  let catalogItems = [];
  const catalogById = new Map();
  const awaitingCatalog = new Map();
  let catalogFingerprint = '';
  let lastRenderKey = '';
  let loading = false;
  let refreshPending = false;
  let refreshTimer = 0;
  let filterQuery = '';

  host.innerHTML = '';
  const treeBody = document.createElement('div');
  treeBody.className = 'wrt-body';
  host.append(treeBody);

  // A catalog reply can move a new run into its project while the user is
  // clicking it. Keep the hit target mounted through the browser's click.
  // State still advances immediately. Repaint once from the newest snapshot.
  let pressedPointer=null, stableUntil=0, redrawPending=false, redrawTimer=0;
  function flushAfterPointer() {
    clearTimeout(redrawTimer);
    redrawTimer=0;
    if(!redrawPending || pressedPointer!==null)return;
    redrawTimer=setTimeout(()=>{
      redrawTimer=0;
      if(redrawPending)render();
    },Math.max(0,Math.ceil(stableUntil-performance.now())));
  }
  function endPointer(event) {
    if(event?.pointerId!=null && event.pointerId!==pressedPointer)return;
    pressedPointer=null;
    stableUntil=0;
    flushAfterPointer();
  }
  treeBody.addEventListener('pointermove',event=>{
    if(pressedPointer!==null || event.buttons || !event.target.closest('button'))return;
    stableUntil=performance.now()+200;
  });
  treeBody.addEventListener('pointerdown',event=>{
    if(event.isPrimary && event.target.closest('button'))pressedPointer=event.pointerId;
  },true);
  treeBody.addEventListener('pointerleave',()=>{
    if(pressedPointer===null)endPointer();
  });
  window.addEventListener('pointerup',endPointer,true);
  window.addEventListener('pointercancel',endPointer,true);
  window.addEventListener('blur',()=>endPointer());

  function pickDefaultSoloBotId(bots, activeState) {
    const validIds = new Set(bots.map(b => b.id));
    if (activeState?.botId && (!validIds.size || validIds.has(activeState.botId))) {
      return activeState.botId;
    }
    const soloSorted = [...catalogItems].sort(compareThreadsDesc);
    for (const it of soloSorted) {
      if (it.botId && (!validIds.size || validIds.has(it.botId))) return it.botId;
    }
    const byBot = new Map();
    for (const it of soloSorted) {
      if (!it.botId) continue;
      if (!byBot.has(it.botId)) byBot.set(it.botId, []);
      byBot.get(it.botId).push(it);
    }
    const ranked = sortedRosterBots(bots, byBot, isBotPinned);
    if (ranked[0]?.bot?.id) return ranked[0].bot.id;
    return bots[0]?.id || activeState?.botId || 'ai-claude';
  }

  function triggerNewSoloThread(projectCwd = '') {
    const bots = getBots?.() || [];
    const activeState = getActiveState?.() || {};
    const targetBotId = pickDefaultSoloBotId(bots, activeState);
    onNewThread?.({
      kind: 'bot',
      id: targetBotId,
      ...(projectCwd ? { projectCwd } : {}),
    });
  }

  function setViewMode(mode) {
    const normalized = validMode(mode);
    if (viewMode !== normalized) {
      viewMode = normalized;
      try { localStorage.setItem(VIEW_MODE_KEY, viewMode); } catch {}
      onViewModeChange?.(viewMode);
    }
    render(true);
    return viewMode;
  }

  function getViewMode() {
    return viewMode;
  }

  function cycleViewMode() {
    return setViewMode(viewMode === 'project' ? 'all' : 'project');
  }

  function setFilter(query) {
    const next = String(query ?? '').trim();
    if (next === filterQuery) return;
    filterQuery = next;
    render(true);
  }

  function paintCatalog() {
    const nextFp = JSON.stringify(catalogItems.map(it => [
      it.id, it.status, it.updatedAt, it.customTitle, it.titleText, it.text, it.createdAt,
      it.projectCwd, it.managedWorkspace, it.botId, it.pinned,
    ]));
    if (nextFp === catalogFingerprint) return;
    catalogFingerprint = nextFp;
    render(true);
  }

  // Session snapshots and SSE can overtake a slow catalog read. Project only
  // versioned run state, leaving titles, visibility and ownership to the catalog.
  function syncRunStates(runs) {
    let changed = false, started = false;
    for (const run of runs) {
      if (!run?.id || !Number.isSafeInteger(run.lastSeq) || run.lastSeq <= 0 ||
          !PROCESS_STATUSES.has(run.status) || isGroupWorkItem(run)) continue;
      const item = catalogById.get(run.id);
      const known = item || awaitingCatalog.get(run.id);
      if (known && (known.botId !== run.botId || known.lastSeq >= run.lastSeq)) continue;
      if (!item) {
        // The first receipt of a new task can arrive before its directory entry.
        awaitingCatalog.set(run.id, {botId:run.botId, status:run.status, lastSeq:run.lastSeq});
        if (awaitingCatalog.size > 1000) awaitingCatalog.delete(awaitingCatalog.keys().next().value);
        continue;
      }
      item.lastSeq = run.lastSeq;
      if (item.status === run.status) continue;
      started ||= !ACTIVE_STATUSES.has(item.status) && ACTIVE_STATUSES.has(run.status);
      item.status = run.status;
      changed = true;
    }
    if (changed) paintCatalog();
    if (started) scheduleNextRefresh();
  }

  async function refresh() {
    if (loading) {
      refreshPending = true;
      return;
    }
    loading = true;
    try {
      const res = await api('/api/dimension/work/catalog');
      if (Array.isArray(res?.items)) {
        // 彻底过滤所有群聊记录与尚无实际过程的空会话占位条目，仅保留真实单人 Work 会话
        const soloOnly = res.items.filter(hasWorkProcess);
        for (const item of soloOnly) {
          const known = catalogById.get(item.id) || awaitingCatalog.get(item.id);
          if (known && known.botId === item.botId && known.lastSeq > item.lastSeq) {
            item.lastSeq = known.lastSeq;
            item.status = known.status;
          }
          awaitingCatalog.delete(item.id);
        }
        const started = !catalogItems.some(it => ACTIVE_STATUSES.has(it.status)) &&
          soloOnly.some(it => ACTIVE_STATUSES.has(it.status));
        catalogItems = soloOnly;
        catalogById.clear();
        for (const item of catalogItems) catalogById.set(item.id,item);
        if (started) scheduleNextRefresh();
        paintCatalog();
        const active = getActiveState?.();
        const focused = active?.runId && !active.isNewThread && catalogById.get(active.runId);
        if (focused) onFocusedSnapshot?.(focused);
      }
    } catch {
      // 网络短暂抖动时保留上次缓存目录
    } finally {
      loading = false;
      if (refreshPending) {
        refreshPending = false;
        if (!host.hidden) void refresh();
      }
    }
  }

  async function togglePinThread(item) {
    const nextPinned = !item.pinned;
    await api('/api/dimension/work/catalog', {
      method: 'POST',
      body: JSON.stringify({ action: 'pin', runId: item.id, pinned: nextPinned }),
    });
    item.pinned = nextPinned;
    render(true);
    await refresh();
  }

  async function renameThread(item) {
    if (!promptText) return;
    const title = deriveThreadTitle(item);
    const next = await promptText({
      title: '重命名会话标题',
      placeholder: '留空可恢复默认首句标题',
      value: item.customTitle || title,
      confirmLabel: '保存',
      allowEmpty: true,
    });
    if (next === null || next === undefined) return;
    const trimmed = String(next).trim();
    await api('/api/dimension/work/catalog', {
      method: 'POST',
      body: JSON.stringify({ action: 'rename', runId: item.id, title: trimmed }),
    });
    item.customTitle = trimmed;
    render(true);
    messageActionNotice(trimmed ? '会话标题已更新' : '已恢复默认标题');
  }

  async function deleteThread(item) {
    const title = deriveThreadTitle(item);
    const ok = confirmDanger
      ? await confirmDanger({
          title: '删除这条工作会话？',
          message: `将停止「${title}」中运行的任务，删除会话记录、旁聊和草稿。工作区内的项目文件会保留。`,
          confirmLabel: '删除会话',
        })
      : true;
    if (!ok) return;
    const res = await api(`/api/dimension/work/runs/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    const removedIds = new Set(res?.deletedIds || [item.id]);
    catalogItems = catalogItems.filter(row => !removedIds.has(row.id));
    onThreadDeleted?.(item.id, [...removedIds]);
    render(true);
    messageActionNotice(res?.draftCleanupFailed ? '会话已删除，部分草稿或旁聊文件未能清理' : '已删除工作会话');
  }

  function openThreadMenu(item, anchor, event) {
    openMessageMenu({
      anchor,
      ...(event?.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : {}),
      items: [
        {
          id: 'pin',
          label: item.pinned ? '取消置顶会话' : '置顶此会话',
          run: () => togglePinThread(item),
        },
        {
          id: 'rename',
          label: '重命名标题',
          run: () => renameThread(item),
        },
        {
          id: 'delete',
          label: '删除此会话',
          danger: true,
          run: () => deleteThread(item),
        },
      ],
    });
  }

  function matchesSearch(item, ownerName, queries) {
    if (!queries.length) return true;
    const haystack = [
      ownerName || '',
      deriveThreadTitle(item),
      item.text || '',
      item.projectCwd || '',
      formatProjectLabel(item.projectCwd),
    ].join(' ').toLowerCase();
    return queries.every(q => haystack.includes(q));
  }

  function renderThreadRow(item, activeState, { indented = false } = {}) {
    const isCurrent = !activeState.isNewThread && activeState.runId === item.id;
    const isRunning = ACTIVE_STATUSES.has(item.status) && !ATTENTION.has(item.status);
    const title = deriveThreadTitle(item);
    const hasCustomProj = isRealLocalProjectCwd(item.projectCwd, item.managedWorkspace);

    const row = document.createElement('div');
    row.className = [
      'wrt-thread',
      'wrt-v5-row',
      isCurrent ? 'is-active' : '',
      item.pinned ? 'is-pinned' : '',
      isRunning ? 'is-running' : '',
      indented ? 'is-indented' : '',
    ].filter(Boolean).join(' ');
    row.dataset.runId = item.id;

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    if (isCurrent) mainBtn.setAttribute('aria-current', 'page');
    mainBtn.className = 'wrt-thread-btn wrt-v5-btn';
    mainBtn.title = hasCustomProj ? `${title}\n${item.projectCwd}` : title;
    mainBtn.innerHTML = `<span class="wrt-thread-title">${esc(title)}</span>${isRunning ? `<span class="wrt-spinner" role="status" aria-label="运行中" title="任务进行中">${SPINNER_SVG}</span>` : ''}`;

    if (ATTENTION.has(item.status)) mainBtn.append(taskStatus(item.status));
    mainBtn.onclick = () => {
      onSelectThread?.({
        kind: 'bot',
        id: item.botId,
        runId: item.id,
        projectCwd: hasCustomProj ? item.projectCwd : '',
      });
    };
    mainBtn.oncontextmenu = event => {
      event.preventDefault();
      event.stopPropagation();
      openThreadMenu(item, row, event);
    };
    mainBtn.onkeydown = event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        openThreadMenu(item, row, event);
      }
    };

    const actions = document.createElement('div');
    actions.className = 'wrt-row-actions';

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = `wrt-row-action-btn${item.pinned ? ' is-pinned' : ''}`;
    pinBtn.title = item.pinned ? '取消置顶' : '置顶会话';
    pinBtn.setAttribute('aria-label', item.pinned ? '取消置顶' : '置顶会话');
    pinBtn.innerHTML = svgIcon('pin', 12);
    pinBtn.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      void togglePinThread(item);
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'wrt-row-action-btn is-danger';
    delBtn.title = '删除会话';
    delBtn.setAttribute('aria-label', '删除会话');
    delBtn.innerHTML = TRASH_SVG;
    delBtn.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      void deleteThread(item);
    };

    actions.append(pinBtn, delBtn);
    row.append(mainBtn, actions);
    return row;
  }

  function renderProjectSection(projectGroups, activeState, hasQuery, { showHeader = true } = {}) {
    if (!projectGroups.length) return null;
    const section = document.createElement('section');
    section.className = 'wrt-section wrt-v5-section is-projects';
    section.setAttribute('aria-label', '项目');

    if (showHeader) {
      const heading = document.createElement('h3');
      heading.className = 'wrt-v5-heading';
      heading.textContent = '项目';
      section.append(heading);
    }

    for (const proj of projectGroups) {
      const closedKey = `closed:proj:${proj.key}`;
      const isOpen = hasQuery || !collapsedProjects.has(closedKey);
      const current = !activeState.isNewThread && proj.items.find(it => it.id === activeState.runId);
      const running = proj.items.some(it => ACTIVE_STATUSES.has(it.status) && !ATTENTION.has(it.status));

      const groupBox = document.createElement('div');
      groupBox.className = `wrt-v5-proj-group${isOpen ? ' is-open' : ''}`;
      groupBox.dataset.projectPath = proj.fullPath;

      const headRow = document.createElement('div');
      headRow.className = 'wrt-v5-proj-head-row';

      const headBtn = document.createElement('button');
      headBtn.type = 'button';
      headBtn.className = 'wrt-v5-proj-head';
      headBtn.setAttribute('aria-expanded', String(isOpen));
      headBtn.title = proj.fullPath;
      headBtn.innerHTML = `
        <span class="wrt-v5-proj-ico" aria-hidden="true">${svgIcon('folder', 14)}</span>
        <span class="wrt-v5-proj-name">${esc(proj.label)}</span>
      `;
      if (hasQuery) headBtn.setAttribute('aria-disabled', 'true');
      if (!isOpen) {
        if (current) {
          headBtn.classList.add('is-current');
          headBtn.setAttribute('aria-current', 'location');
          headBtn.title += '\n' + deriveThreadTitle(current);
        }
        const count = document.createElement('span');
        count.className = 'wrt-project-count';
        count.textContent = String(proj.items.length);
        headBtn.append(count);
        const status = [...ATTENTION.keys()].find(key => proj.items.some(it => it.status === key));
        if (status) headBtn.append(taskStatus(status));
        if (running) {
          const spinner = document.createElement('span');
          spinner.className = 'wrt-spinner';
          spinner.setAttribute('role', 'status');
          spinner.setAttribute('aria-label', '运行中');
          spinner.innerHTML = SPINNER_SVG;
          headBtn.append(spinner);
        }
      }
      headBtn.onclick = () => {
        if (hasQuery) return;
        if (collapsedProjects.has(closedKey)) collapsedProjects.delete(closedKey);
        else collapsedProjects.add(closedKey);
        saveCollapsed();
        render(true);
        [...treeBody.querySelectorAll('.wrt-v5-proj-group')]
          .find(group => group.dataset.projectPath === proj.fullPath)
          ?.querySelector('.wrt-v5-proj-head')?.focus({preventScroll:true});
      };

      const quickNew = document.createElement('button');
      quickNew.type = 'button';
      quickNew.className = 'wrt-proj-quick-new wrt-v5-proj-new';
      quickNew.innerHTML = svgIcon('plus', 12);
      quickNew.title = `在「${proj.label}」新建会话`;
      quickNew.setAttribute('aria-label', `在 ${proj.label} 新建会话`);
      quickNew.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        triggerNewSoloThread(proj.fullPath);
      };

      headRow.append(headBtn, quickNew);
      groupBox.append(headRow);

      if (isOpen) {
        const list = document.createElement('div');
        list.className = 'wrt-v5-proj-threads';
        for (const it of proj.items) {
          list.append(renderThreadRow(it, activeState, { indented: true }));
        }
        groupBox.append(list);
      }

      section.append(groupBox);
    }

    return section;
  }

  function renderAllV5(soloItems, activeState, hasQuery) {
    const frag = document.createDocumentFragment();
    const attentionOnly = viewMode === 'attention';
    if (attentionOnly) {
      soloItems = soloItems.filter(it => ATTENTION.has(it.status));
      soloItems.sort((a,b) => Number(b.status === 'waiting-approval') - Number(a.status === 'waiting-approval'));
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'wrt-mode-chip';
      reset.textContent = '返回全部';
      reset.onclick = () => setViewMode('all');
      frag.append(reset);
    }
    const projectGroups = viewMode === 'all' ? buildProjectGroups(soloItems) : [];

    // 第一区块：项目（仅当存在绑定了真实本机项目目录的会话时展示）
    const projectSection = renderProjectSection(projectGroups, activeState, hasQuery);
    if (projectSection) frag.append(projectSection);

    // Collapsing a folder must not move its children into the flat list.
    if (projectSection) {
      soloItems = soloItems.filter(it => !isRealLocalProjectCwd(it.projectCwd, it.managedWorkspace));
      if (!soloItems.length) return frag;
    }
    const heading = attentionOnly ? '需要关注' : projectSection ? '其他会话' : '最近';
    const recentSection = document.createElement('section');
    recentSection.className = 'wrt-section wrt-v5-section is-recent';
    recentSection.setAttribute('aria-label', heading);

    const recentHeading = document.createElement('h3');
    recentHeading.className = 'wrt-v5-heading';
    recentHeading.textContent = heading;
    recentSection.append(recentHeading);

    const listWrap = document.createElement('div');
    listWrap.className = 'wrt-flat-list wrt-v5-list';

    if (!soloItems.length) {
      const empty = document.createElement('p');
      empty.className = 'wrt-empty-hint';
      empty.textContent = hasQuery
        ? '没有匹配的会话或项目记录'
        : attentionOnly ? '暂时没有需要关注的任务' : '发送任务后将自动记入会话列表';
      listWrap.append(empty);
    } else {
      for (const item of soloItems) {
        listWrap.append(renderThreadRow(item, activeState, { indented: false }));
      }
    }

    recentSection.append(listWrap);
    frag.append(recentSection);
    return frag;
  }

  function renderProjectOnly(soloItems, activeState, hasQuery) {
    const frag = document.createDocumentFragment();
    const projectGroups = buildProjectGroups(soloItems);

    const modeChip = document.createElement('button');
    modeChip.type = 'button';
    modeChip.className = 'wrt-mode-chip';
    modeChip.title = '当前仅显示已绑定本地项目的会话，点击返回完整视图';
    modeChip.innerHTML = `
      <span class="wrt-mode-chip-ico" aria-hidden="true">${svgIcon('folder', 12)}</span>
      <span class="wrt-mode-chip-text">项目</span>
      <span class="wrt-mode-chip-back">返回全部</span>
    `;
    modeChip.onclick = () => setViewMode('all');
    frag.append(modeChip);

    const projectSection = renderProjectSection(projectGroups, activeState, hasQuery, { showHeader: false });
    if (projectSection) {
      frag.append(projectSection);
    } else {
      const empty = document.createElement('p');
      empty.className = 'wrt-empty-hint';
      empty.textContent = hasQuery
        ? '没有匹配的本地项目会话'
        : '暂无已绑定本地项目目录的会话';
      frag.append(empty);
    }

    return frag;
  }

  function render(force = true) {
    if (host.hidden) return;
    if(pressedPointer!==null || performance.now()<stableUntil) {
      redrawPending=true;
      if(!redrawTimer)flushAfterPointer();
      return;
    }
    redrawPending=false;
    clearTimeout(redrawTimer);
    redrawTimer=0;
    const bots = getBots?.() || [];
    const extQuery = String(getQuery?.() || '').trim();
    const queries = [filterQuery, extQuery]
      .filter(Boolean)
      .map(q => q.toLowerCase());
    const hasQuery = queries.length > 0;
    const activeState = getActiveState?.() || {};

    const renderKey = JSON.stringify([
      viewMode,
      filterQuery,
      extQuery,
      { botId: activeState.botId || '', runId: activeState.runId || '', isNewThread: Boolean(activeState.isNewThread) },
      [...collapsedProjects],
      bots.map(b => [b.id, b.name]),
      catalogFingerprint,
    ]);
    if (!force && renderKey === lastRenderKey && treeBody.childElementCount > 0) return;
    lastRenderKey = renderKey;

    const botMap = new Map(bots.map(b => [b.id, botDisplayNameOf ? botDisplayNameOf(b) : (b.name || b.id)]));

    const soloItems = [];
    for (const item of catalogItems) {
      if (!hasWorkProcess(item)) continue;
      const bName = botMap.get(item.botId) || item.botId || '';
      if (matchesSearch(item, bName, queries)) soloItems.push(item);
    }
    soloItems.sort(compareThreadsDesc);

    // The shortcut is independent of filters and folder expansion. It only navigates.
    const approvals = catalogItems.filter(it => it.status === 'waiting-approval' &&
      (activeState.isNewThread || it.id !== activeState.runId)).sort(compareThreadsDesc);
    const queue = document.createElement('div');
    queue.className = 'wrt-approval-queue';
    const oldQueue = treeBody.querySelector('.wrt-approval-queue');
    const queueScroll = oldQueue?.scrollTop || 0;
    const focusedJump = oldQueue?.contains(document.activeElement) && document.activeElement.dataset.targetRun;
    const focused = treeBody.contains(document.activeElement) ? document.activeElement : null;
    const focusedRun = focused?.closest('.wrt-thread')?.dataset.runId;
    const focusedProject = focused?.closest('.wrt-v5-proj-head-row')?.parentElement.dataset.projectPath;
    const prevScroll = treeBody.scrollTop;
    treeBody.replaceChildren(
      viewMode === 'project'
        ? renderProjectOnly(soloItems, activeState, hasQuery)
        : renderAllV5(soloItems, activeState, hasQuery)
    );
    for (const target of approvals) {
      const jump = document.createElement('button');
      jump.dataset.targetRun = target.id;
      jump.type = 'button';
      jump.className = 'wrt-approval-jump';
      const label = document.createElement('span');
      label.textContent = '待你批准';
      const title = document.createElement('span');
      title.className = 'wrt-approval-title';
      const owner = botMap.get(target.botId) || target.botId;
      const project = isRealLocalProjectCwd(target.projectCwd, target.managedWorkspace)
        ? formatProjectLabel(target.projectCwd) : '';
      const context = document.createElement('span');
      context.className = 'wrt-approval-context';
      context.textContent = [owner, project].filter(Boolean).join(' · ');
      title.textContent = deriveThreadTitle(target);
      jump.title = [title.textContent, target.projectCwd].filter(Boolean).join('\n');
      jump.append(label, context, title);
      jump.onclick = () => onSelectThread?.({
        kind: 'bot', id: target.botId, runId: target.id, projectCwd: target.projectCwd || '',
      });
      queue.append(jump);
    }
    if (approvals.length) {
      treeBody.prepend(queue);
      queue.scrollTop = queueScroll;
      if (focusedJump) [...queue.children].find(btn => btn.dataset.targetRun === focusedJump)?.focus({preventScroll:true});
    }
    // Refreshes can reorder projects. Restore the same action on the same
    // task, never the action now occupying its old screen position.
    if (focusedRun) {
      const row = treeBody.querySelector('.wrt-thread[data-run-id="' + CSS.escape(focusedRun) + '"]');
      const action = focused.matches('.is-danger') ? '.is-danger' :
        focused.matches('.wrt-row-action-btn') ? '.wrt-row-action-btn:not(.is-danger)' : '.wrt-thread-btn';
      row?.querySelector(action)?.focus({preventScroll:true});
    } else if (focusedProject) {
      const group = treeBody.querySelector('.wrt-v5-proj-group[data-project-path="' + CSS.escape(focusedProject) + '"]');
      group?.querySelector(focused.matches('.wrt-v5-proj-new') ? '.wrt-v5-proj-new' : '.wrt-v5-proj-head')?.focus({preventScroll:true});
    } else if (focused?.matches('.wrt-mode-chip')) {
      treeBody.querySelector('.wrt-mode-chip')?.focus({preventScroll:true});
    }
    treeBody.scrollTop = prevScroll;
  }

  function scheduleNextRefresh() {
    clearTimeout(refreshTimer);
    if (host.hidden || document.hidden) return;
    const hasActive = catalogItems.some(it => ACTIVE_STATUSES.has(it.status));
    const delay = hasActive ? 5000 : 18000;
    refreshTimer = setTimeout(async () => {
      if (!document.hidden && !host.hidden) await refresh();
      scheduleNextRefresh();
    }, delay);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !host.hidden) {
      void refresh().finally(scheduleNextRefresh);
    } else {
      clearTimeout(refreshTimer);
    }
  });

  function setVisible(visible) {
    host.hidden = !visible;
    clearTimeout(refreshTimer);
    if(!visible){
      redrawPending=false;
      endPointer();
    }
    if (visible) {
      render(false);
      void refresh().finally(scheduleNextRefresh);
    }
  }

  return {
    refresh,
    syncRunStates,
    render,
    setVisible,
    setViewMode,
    getViewMode,
    cycleViewMode,
    setFilter,
    newSoloThread: triggerNewSoloThread,
    items: () => catalogItems.filter(hasWorkProcess),
    latestFor(kind, id) {
      if (kind === 'group') return null;
      return catalogItems.find(it => hasWorkProcess(it) && it.botId === id) || null;
    },
  };
}
