// Work 左侧极简会话栏控制器（对标图五）：
// 仅展示单人 Work 会话；
// 默认视图上下分为「项目」（按真实本机项目目录归组）与「最近」（按活跃时间倒序单行平铺）。
import { openMessageMenu, messageActionNotice } from './message-context-ui.js';
import { svgIcon } from './ui-icons.js';

const VIEW_MODE_KEY = 'dimension-work-sidebar-view';
const EXPANDED_KEY = 'dimension-work-sidebar-expanded';

const ACTIVE_STATUSES = new Set(['queued', 'planning', 'running', 'waiting-approval', 'stopping']);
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
  return [...map.values()];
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
  const firstLine = String(item?.text || '').replace(/\s+/g, ' ').trim();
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

  let viewMode = 'all'; // 'all' | 'project'
  try {
    const saved = localStorage.getItem(VIEW_MODE_KEY);
    viewMode = saved === 'project' ? 'project' : 'all';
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
  let catalogFingerprint = '';
  let lastRenderKey = '';
  let loading = false;
  let refreshTimer = 0;
  let filterQuery = '';

  host.innerHTML = '';
  const treeBody = document.createElement('div');
  treeBody.className = 'wrt-body';
  host.append(treeBody);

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
    const normalized = mode === 'project' ? 'project' : 'all';
    if (viewMode !== normalized) {
      viewMode = normalized;
      try { localStorage.setItem(VIEW_MODE_KEY, viewMode); } catch {}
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

  async function refresh() {
    if (loading) return;
    loading = true;
    try {
      const res = await api('/api/dimension/work/catalog');
      if (Array.isArray(res?.items)) {
        // 彻底过滤所有群聊记录与尚无实际过程的空会话占位条目，仅保留真实单人 Work 会话
        const soloOnly = res.items.filter(hasWorkProcess);
        const nextFp = JSON.stringify(soloOnly.map(it => [
          it.id,
          it.status,
          it.updatedAt,
          it.customTitle,
          it.text,
          it.createdAt,
          it.projectCwd,
          it.managedWorkspace,
          it.botId,
          it.pinned,
        ]));
        catalogItems = soloOnly;
        if (nextFp !== catalogFingerprint) {
          catalogFingerprint = nextFp;
          render(true);
        }
      }
    } catch {
      // 网络短暂抖动时保留上次缓存目录
    } finally {
      loading = false;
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
          message: `将移除「${title}」的会话记录（如有运行中任务将一并停止），但工作区内的本地项目文件会安全保留。`,
          confirmLabel: '删除会话',
        })
      : true;
    if (!ok) return;
    const res = await api(`/api/dimension/work/runs/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    const removedIds = new Set(res?.deletedIds || [item.id]);
    catalogItems = catalogItems.filter(row => !removedIds.has(row.id));
    onThreadDeleted?.(item.id, [...removedIds]);
    render(true);
    messageActionNotice('已删除工作会话');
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
    const isRunning = ACTIVE_STATUSES.has(item.status);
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
    mainBtn.className = 'wrt-thread-btn wrt-v5-btn';
    mainBtn.title = hasCustomProj ? `${title}\n${item.projectCwd}` : title;
    mainBtn.innerHTML = `<span class="wrt-thread-title">${esc(title)}</span>${isRunning ? `<span class="wrt-spinner" role="status" aria-label="运行中" title="任务进行中">${SPINNER_SVG}</span>` : ''}`;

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
      headBtn.onclick = () => {
        if (collapsedProjects.has(closedKey)) collapsedProjects.delete(closedKey);
        else collapsedProjects.add(closedKey);
        saveCollapsed();
        render(true);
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
    const projectGroups = buildProjectGroups(soloItems);

    // 第一区块：项目（仅当存在绑定了真实本机项目目录的会话时展示）
    const projectSection = renderProjectSection(projectGroups, activeState, hasQuery);
    if (projectSection) frag.append(projectSection);

    // 第二区块：最近（按最近活跃时间倒序平铺全部单人会话，置顶项排最前）
    const recentSection = document.createElement('section');
    recentSection.className = 'wrt-section wrt-v5-section is-recent';
    recentSection.setAttribute('aria-label', '最近');

    const recentHeading = document.createElement('h3');
    recentHeading.className = 'wrt-v5-heading';
    recentHeading.textContent = '最近';
    recentSection.append(recentHeading);

    const listWrap = document.createElement('div');
    listWrap.className = 'wrt-flat-list wrt-v5-list';

    if (!soloItems.length) {
      const empty = document.createElement('p');
      empty.className = 'wrt-empty-hint';
      empty.textContent = hasQuery
        ? '没有匹配的会话或项目记录'
        : '发送任务后将自动记入会话列表';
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

    const prevScroll = treeBody.scrollTop;
    treeBody.replaceChildren(
      viewMode === 'project'
        ? renderProjectOnly(soloItems, activeState, hasQuery)
        : renderAllV5(soloItems, activeState, hasQuery)
    );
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
    if (visible) {
      render(false);
      void refresh().finally(scheduleNextRefresh);
    }
  }

  return {
    refresh,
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
