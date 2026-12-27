// 维度工坊统一程序化推流组件（批次动作自动合并 + 垂直图标步骤树 + 群聊轻量传信路标与选项确认卡）
import { renderRichMessage } from './markdown-lite.js';
import { createChangeDiff } from './change-diff-ui.js';
import { iconNode } from './ui-icons.js';
import { notifyStreamRendered } from './typing-fx.js';
import { describeWorkLookup } from './work-operation-receipts.js';

export function mergeMemberStep(entry, st, turnCount = entry.turnCount) {
  if (!st || typeof st !== 'object') return;
  const id = String(st.id || 'step-' + (entry.stepSerial = (entry.stepSerial || 0) + 1));
  const turn = Number(st.turn || turnCount) || 1;
  const key = JSON.stringify([turn,id]);
  const old = entry.stepIndex.get(key);
  const status = st.isError ? 'failed' : String(st.status ||
    (st.kind === 'tool_end' ? 'completed' : st.kind === 'tool_start' ? 'running' : 'unconfirmed'));
  if (old && !['running','unconfirmed'].includes(old.status) && ['running','unconfirmed'].includes(status)) return;
  const row = old || {id, turn, toolName:'', actionCategory:'tool', verb:'', target:'', output:''};
  for (const key of ['kind','toolName','actionCategory','verb','target','output','read_scope']) {
    if (st[key]) row[key] = String(st[key]);
  }
  row.status = status;
  row.isError = status === 'failed' || status === 'error';
  if (old) return;
  entry.steps.push(row);
  entry.stepIndex.set(key, row);
  if (entry.steps.length > 120) {
    const first = entry.steps.shift();
    entry.stepIndex.delete(JSON.stringify([first.turn,first.id]));
    entry.stepsTrimmed = true;
  }
}

export function subagentNeedsReview(status, handoff) {
  if (handoff && !['running','working','queued'].includes(status) &&
      (handoff.budget_exhausted || handoff.unsettled_call ||
       ['blocked','unfinished','interrupted'].includes(handoff.outcome))) return true;
  return ['errored', 'failed', 'incomplete', 'needs_review', 'unconfirmed'].includes(status);
}

const mk = (tag, className = '', text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const STEP_ICONS = {
  read: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.25h5.6L12.75 5.4v8.35a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1Z"/><path d="M9.25 2.4v3.1h3.1M5.5 8.25h5M5.5 10.75h3.5"/></svg>',
  edit: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="m10.8 2.9 2.3 2.3-7.6 7.6-2.9.6.6-2.9 7.6-7.6Z"/><path d="M9.5 4.2 11.8 6.5"/></svg>',
  think: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12.25h4M6.6 14h2.8M8 2.25a4.25 4.25 0 0 0-2.45 7.72c.48.35.8.88.88 1.48h3.14c.08-.6.4-1.13.88-1.48A4.25 4.25 0 0 0 8 2.25Z"/></svg>',
  command: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.75" width="12" height="10.5" rx="1.6"/><path d="m5 6.25 2.25 1.75L5 9.75M8.5 10h2.75"/></svg>',
  search: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="4.25"/><path d="m10.2 10.2 3.3 3.3"/></svg>',
  notify: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M2.75 4A1.5 1.5 0 0 1 4.25 2.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5.25a1.5 1.5 0 0 1-1.5 1.5H6.2L3.25 13v-2.25h-.5a1.5 1.5 0 0 1-1.5-1.5V4Z"/></svg>',
  subagent: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><circle cx="4" cy="3.5" r="1.75"/><circle cx="12" cy="4.5" r="1.75"/><circle cx="12" cy="12" r="1.75"/><path d="M4 5.25v3.25a3.5 3.5 0 0 0 3.5 3.5h2.75"/><path d="M4 5.25V6a2 2 0 0 0 2 2h2.25A2 2 0 0 0 10.25 6V4.5"/></svg>',
  other: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v11M2.5 8h11"/></svg>',
  chevron: '<svg class="wrs-chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 6.25 3.5 3.5 3.5-3.5"/></svg>',
};

function cleanBasename(rawPath) {
  const s = String(rawPath || '').trim().replace(/[\\/]+$/, '');
  if (!s) return '';
  const idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

/**
 * 程序化工具分类器（跨所有模型与所有 CLI 100% 统一归一化）
 */
export function classifyToolAction(toolName, rawArgs, receipt) {
  const rawName = String(toolName || '').trim();
  const low = rawName.toLowerCase();
  let parsed = {};
  if (rawArgs) {
    try {
      parsed = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
    } catch {}
  }
  if (!parsed || typeof parsed !== 'object') parsed = {};
  const lookup = describeWorkLookup(low, parsed, receipt);
  if (lookup) return {category:'lookup',verb:lookup.verb,target:lookup.target,fileKey:'',parsed};

  // 若后端已预分类（cli_step），直接使用
  if (parsed.__actionCategory && parsed.__displayVerb) {
    return {
      category: parsed.__actionCategory,
      verb: parsed.__displayVerb,
      target: parsed.__displayTarget || '',
      fileKey: parsed.__actionCategory === 'edit' || parsed.__actionCategory === 'read'
        ? (parsed.__displayTarget || rawName) : '',
      parsed,
    };
  }

  const pathVal = parsed.path || parsed.file_path || parsed.filePath || parsed.target_file || parsed.filename || '';
  const descVal = parsed.description || parsed.explanation || parsed.summary || parsed.toolSummary || '';
  const cmdVal = parsed.command || parsed.cmd || (Array.isArray(parsed.argv) ? parsed.argv.join(' ') : '');
  const queryVal = parsed.pattern || parsed.query || parsed.regex || '';

  if (low==='read_document') return {category:'read',verb:'查看文档',target:cleanBasename(pathVal)||'文档',fileKey:pathVal,parsed};
  if (low==='view_image') return {category:'read',verb:'查看图片',target:cleanBasename(pathVal)||'图片',fileKey:pathVal,parsed};
  if (low==='write_stdin') return {category:'other',verb:'继续命令',target:'',fileKey:'',parsed,privateInput:true};
  if (low==='work_more_tools') return {category:'other',verb:'展开可用工具',target:'',fileKey:'',parsed};
  if (['read_file', 'read', 'view_file', 'cat', 'read_many_files', 'read_work_artifact'].includes(low)) {
    const file = cleanBasename(pathVal) || '文件';
    return { category: 'read', verb: '阅读', target: file, fileKey: pathVal || file, parsed };
  }
  if ([
    'write_file', 'edit_file', 'write', 'edit', 'multiedit', 'patch',
    'apply_patch', 'replace_in_file', 'str_replace_editor', 'file_change',
  ].includes(low)) {
    const file = cleanBasename(pathVal) || '文件';
    return { category: 'edit', verb: '编辑', target: file, fileKey: pathVal || file, parsed };
  }
  if ([
    'terminal', 'bash', 'shell', 'run_command', 'run_in_vm', 'sandbox_exec',
    'host_exec', 'exec_command', 'execute_command', 'command_execution', 'run_shell_command', 'cli_agent_exec',
  ].includes(low)) {
    const label = String(descVal || (cmdVal ? String(cmdVal).split('\n')[0].trim() : '') || '').slice(0, 72);
    return { category: 'command', verb: '运行命令', target: label, fileKey: '', parsed };
  }
  if ([
    'grep', 'grep_files', 'search_files', 'glob', 'list_files', 'ls',
    'find_files', 'search_content', 'web_fetch',
  ].includes(low)) {
    const verb = ['list_files', 'ls', 'glob', 'find_files'].includes(low) ? '浏览目录' : '内容检索';
    const target = String(queryVal || cleanBasename(pathVal) || parsed.url || '').slice(0, 56);
    return { category: 'search', verb, target, fileKey: '', parsed };
  }
  if ([
    'ratkin', 'swarm', 'subagent', 'spawn_agent', 'send_input', 'wait_agent', 'close_agent', 'resume_agent',
    'spawn_subagent', 'invoke_subagent', 'call_subagent', 'run_subagent',
    'sub_agent', 'agent', 'task',
    'delegate_task', 'dispatch_agent', 'collab_tool_call', 'run_workflow',
  ].includes(low)) {
    let verb = (low === 'ratkin' || low === 'swarm') ? '蜂群协作' : '轻量子代理';
    if ((low === 'ratkin' || low === 'swarm')) {
      const act = String(parsed.action || '');
      if (act === 'add') verb = '招募蜂群成员';
      else if (act === 'post') verb = '蜂群留言板发言';
      else if (act === 'wait') verb = '等待蜂群汇报';
      else if (act === 'status') verb = '查看蜂群状态';
      else if (act === 'kill') verb = '解散蜂群成员';
      else if (act === 'title') verb = '命名蜂群';
    } else if (low === 'send_input') verb = '向子智能体发送指令';
    else if (low === 'wait_agent') verb = '等待子智能体';
    else if (low === 'close_agent') verb = '关闭子智能体';
    else if (low === 'resume_agent') verb = '恢复子智能体';
    const target = Array.isArray(parsed.tasks) && parsed.tasks.length > 1
      ? `${parsed.tasks.length} 个并行成员`
      : (Array.isArray(parsed.ids) && parsed.ids.length
        ? `${parsed.ids.length} 个子线程`
        : String(parsed.name || parsed.nickname || parsed.role || parsed.agent_type || parsed.subagent_type || parsed.id || parsed.title || parsed.description || parsed.message || parsed.task || parsed.prompt || '').slice(0, 64));
    return { category: 'subagent', verb, target, fileKey: '', parsed };
  }
  if (['send_member_task', 'delegate_work', 'team_status', 'notify', 'message_teammate'].includes(low)) {
    const target = parsed.botName || parsed.botId
      || (Array.isArray(parsed.jobs) ? `${parsed.jobs.length} 项成员分工` : '');
    return { category: 'notify', verb: low === 'team_status' ? '收到成员回执' : '派发协作通知', target, fileKey: '', parsed };
  }
  if (low === 'verify_file' || low === 'task_finish' || low === 'finish_work') {
    const target = cleanBasename(pathVal) || '';
    return { category: 'other', verb: '核验成果', target, fileKey: '', parsed };
  }

  return { category: 'other', verb: '使用工具', target: rawName || '操作', fileKey: '', parsed };
}

/**
 * 根据批次内统计计数自动合成一行极简中文摘要（如“已编辑 1 个文件和运行 2 个命令”）
 */
export function formatBatchRollupSummary(stats, isRunning = false) {
  const editCnt = stats.editedFiles.size;
  const readCnt = stats.readFiles.size;
  const cmdCnt = stats.commands;
  const searchCnt = stats.searches;
  const subCnt = stats.subagents || 0;
  const lookupCnt = stats.lookups || 0;
  const notifyCnt = stats.notifications;
  const otherCnt = stats.others;

  const clauses = [];
  const primaryPair = [];
  if (editCnt > 0) primaryPair.push(`已编辑 ${editCnt} 个文件`);
  else if (readCnt > 0) primaryPair.push(`已阅读 ${readCnt} 个文件`);

  if (cmdCnt > 0) primaryPair.push(`运行 ${cmdCnt} 个命令`);

  if (primaryPair.length === 2 && searchCnt === 0 && subCnt === 0 && lookupCnt === 0 && notifyCnt === 0 && otherCnt === 0) {
    return `${primaryPair[0]}和${primaryPair[1]}`;
  }

  if (subCnt > 0) clauses.push(`协作操作 ${subCnt} 次`);
  if (lookupCnt > 0) clauses.push(`技能与外部工具 ${lookupCnt} 次`);
  if (editCnt > 0) clauses.push(`已编辑 ${editCnt} 个文件`);
  if (readCnt > 0 && editCnt === 0) clauses.push(`已阅读 ${readCnt} 个文件`);
  else if (readCnt > 0 && editCnt > 0) clauses.push(`阅读 ${readCnt} 个文件`);
  if (searchCnt > 0) clauses.push(`检索 ${searchCnt} 次`);
  if (otherCnt > 0) clauses.push(`使用了 ${otherCnt} 个工具`);
  if (cmdCnt > 0) clauses.push(`运行 ${cmdCnt} 个命令`);
  if (notifyCnt > 0) clauses.push(`收到 ${notifyCnt} 条通知`);

  if (!clauses.length) {
    if (stats.thoughts > 0) return isRunning ? '正在深度思考…' : '思考已完成';
    return isRunning ? '正在准备执行步骤…' : '已完成步骤处理';
  }
  if (clauses.length === 2 && !clauses[1].startsWith('收到') && !clauses[0].startsWith('使用了')) {
    return `${clauses[0]}和${clauses[1]}`;
  }
  return clauses.join('，');
}

function formatDurationClock(ms, active, setupFailed) {
  if (!active && (ms == null || !Number.isFinite(ms) || ms <= 0)) {
    return setupFailed ? '连接未成功' : '已完成工作';
  }
  const totalSec = Math.max(1, Math.floor(Math.max(0, ms || 0) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  let timeStr = '';
  if (hours > 0) {
    timeStr = mins > 0 ? `${hours}小时${mins}分钟` : `${hours}小时`;
  } else if (mins > 0) {
    timeStr = `${mins}分钟${secs}秒`;
  } else {
    timeStr = `${secs}秒`;
  }
  if (setupFailed) return `连接等待 ${timeStr}`;
  return active ? `正在工作 ${timeStr}` : `工作了 ${timeStr}`;
}

/**
 * 创建统一程序化推流视图（适用于单人 Work 主流 & 群聊非群主 Bot 独立工位面板）
 */
export function createWorkRollupStream({ overview = null, avatarHtml = '', initialCreatedAt = '', initialEndedAt = '' } = {}) {
  const root = mk('div', 'wrs-turn-container');

  // 1. 顶部工作时长折叠头（头像 + “工作了 X秒 ⌄”）
  const headBar = mk('button', 'wrs-work-header');
  headBar.type = 'button';
  headBar.hidden = true;
  const headAvatar = mk('span', 'wrs-head-orb');
  if (avatarHtml) headAvatar.innerHTML = avatarHtml;
  const headLabel = mk('span', 'wrs-head-clock', '正在工作 1秒');
  const headChev = mk('span', 'wrs-head-chev');
  headChev.innerHTML = STEP_ICONS.chevron;
  const memberSummary = mk('span', 'wrs-member-summary');
  memberSummary.hidden = true;
  headBar.append(headAvatar, headLabel, memberSummary, headChev);

  const bodyWrap = mk('div', 'wrs-body');
  const setCollapsed = collapsed => {
    root.classList.toggle('is-body-collapsed', collapsed);
    bodyWrap.hidden = collapsed;
    headBar.setAttribute('aria-expanded', String(!collapsed));
  };
  setCollapsed(false);
  headBar.onclick = () => setCollapsed(!bodyWrap.hidden);
  let finished = false;

  // 2. 任务交接内容（可选展示）
  const brokerZone = mk('div', 'wrs-broker-zone');
  brokerZone.hidden = true;

  // 3. 交替叙事与动作批次流容器
  const feed = mk('div', 'wrs-feed');
  const rulesZone = mk('details', 'wrs-broker-pill');
  rulesZone.hidden = true;
  rulesZone.append(mk('summary', 'wrs-broker-pill-sum', '项目规范'));
  const shownRules = new Set();
  function showProjectInstructions(info) {
    const key = JSON.stringify([info.workspace, info.directory, info.engine, info.revision]);
    if (shownRules.has(key)) return;
    shownRules.add(key);
    ensureHeaderVisible();
    rulesZone.hidden = false;
    const block = mk('div', 'wrs-broker-pill-body');
    block.append(mk('div', '', `${info.botId} · ${info.engine === 'builtin' ? '内置 Work' : info.engine} · ${info.workspace}`));
    block.append(mk('div', '', `规范基准：${info.base} · 适用目录：${info.directory || '.'}`));
    for (const file of info.files || []) {
      const native = file.delivery === 'native';
      const row = mk('div', '', `${file.path} · ${native ? '由 CLI 自行读取（未确认）' : '客户端已加载'} · ${file.sha256.slice(0, 12)}`);
      row.title = file.sha256;
      block.append(row);
    }
    if (!info.files?.length) block.append(mk('div', '', '此目录未发现项目规范'));
    rulesZone.append(block);
  }
  bodyWrap.append(rulesZone, brokerZone, feed);
  if (overview) {
    const line = mk('div','wrs-heading');
    line.append(headBar,overview);
    root.append(line, bodyWrap);
  } else root.append(headBar, bodyWrap);

  const parseValidMs = iso => {
    const v = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(v) && v > 0 ? v : null;
  };

  let turnStartMs = parseValidMs(initialCreatedAt);
  let fallbackEndMs = parseValidMs(initialEndedAt);
  let firstEventMs = null;
  let lastEventMs = null;
  let explicitDurationMs = null;
  let settledDurationMs = null;
  let previousAttemptsMs = 0;
  let liveStartedWallMs = null;
  let clockTimer = null;
  let isTurnActive = false;
  let hasAnyProcessActivity = false;

  let currentBatch = null;
  let activeThoughtRow = null;
  let activeCommentary = null;
  let lastSettledCommentary = null;
  // A tool batch breaks stream merging, but leaves the preceding public note
  // eligible for a pending display edit. Only a change to that note invalidates it.
  const publicNotes = new WeakMap();
  const forgetNote = block => {
    publicNotes.get(block)?.restore?.();
    publicNotes.delete(block);
  };
  const settleNote = (block, text) => {
    lastSettledCommentary = { block, text };
    publicNotes.set(block, lastSettledCommentary);
    return block;
  };
  const stepMap = new Map(); // callId -> stepEntry
  const webQueries = new Map();

  const flushCommentaryDom = cur => {
    if (!cur) return;
    if (cur.rafId) {
      cancelAnimationFrame(cur.rafId);
      cur.rafId = 0;
    }
    cur.block.textContent = cur.text;
  };

  const ensureHeaderVisible = () => {
    if (!hasAnyProcessActivity) {
      hasAnyProcessActivity = true;
      headBar.hidden = false;
    }
  };

  const noteEventTime = isoStr => {
    const ms = parseValidMs(isoStr);
    if (ms == null) return;
    if (firstEventMs == null || ms < firstEventMs) firstEventMs = ms;
    if (lastEventMs == null || ms > lastEventMs) lastEventMs = ms;
    if (!isTurnActive && explicitDurationMs == null) {
      settledDurationMs = computeSettledDurationMs();
      refreshClockText();
    }
  };

  const computeLiveElapsedMs = () => {
    const now = Date.now();
    const MAX_LIVE_WINDOW = 6 * 3600 * 1000;
    if (firstEventMs != null && now >= firstEventMs && (now - firstEventMs) < MAX_LIVE_WINDOW) {
      return now - firstEventMs;
    }
    if (turnStartMs != null && now >= turnStartMs && (now - turnStartMs) < MAX_LIVE_WINDOW) {
      return now - turnStartMs;
    }
    if (liveStartedWallMs != null) {
      return Math.max(1000, now - liveStartedWallMs);
    }
    return 1000;
  };

  const computeSettledDurationMs = () => {
    if (explicitDurationMs != null && explicitDurationMs > 0) return explicitDurationMs;
    if (firstEventMs != null && lastEventMs != null && lastEventMs >= firstEventMs) {
      return Math.max(1000, lastEventMs - firstEventMs);
    }
    const anchorStart = firstEventMs ?? turnStartMs;
    if (anchorStart != null && fallbackEndMs != null && fallbackEndMs >= anchorStart) {
      // Only trust run-level updatedAt - createdAt if within a single turn (< 4 hours)
      const span = fallbackEndMs - anchorStart;
      if (span <= 4 * 3600 * 1000) return Math.max(1000, span);
    }
    if (liveStartedWallMs != null) {
      return Math.max(1000, Date.now() - liveStartedWallMs);
    }
    return 0;
  };

  let setupFailed = false;
  const refreshClockText = () => {
    const elapsed = isTurnActive
      ? computeLiveElapsedMs()
      : (settledDurationMs != null ? settledDurationMs : computeSettledDurationMs());
    headLabel.textContent = formatDurationClock((setupFailed ? 0 : previousAttemptsMs) + elapsed, isTurnActive, setupFailed);
  };

  const setActiveState = (active, endedIso = '') => {
    const nextActive = Boolean(active);
    if (nextActive && finished) { finished = false; setCollapsed(false); }
    const endParsed = parseValidMs(endedIso);
    if (endParsed != null) {
      fallbackEndMs = endParsed;
      if (lastEventMs == null || endParsed > lastEventMs) lastEventMs = endParsed;
    }
    isTurnActive = nextActive;
    root.classList.toggle('is-working', isTurnActive);
    if (isTurnActive) {
      if (liveStartedWallMs == null) liveStartedWallMs = Date.now();
      settledDurationMs = null;
      if (!clockTimer) {
        refreshClockText();
        clockTimer = setInterval(refreshClockText, 1000);
      }
    } else {
      if (clockTimer) {
        clearInterval(clockTimer);
        clockTimer = null;
      }
      settledDurationMs = computeSettledDurationMs();
      liveStartedWallMs = null;
      refreshClockText();
      sealActiveThought();
      sealCurrentBatch();
      sealCommentary();
    }
  };

  const createActionBatch = () => {
    ensureHeaderVisible();
    const details = mk('details', 'wrs-batch');
    details.dataset.userToggled = '0';

    const summary = mk('summary', 'wrs-batch-summary');
    const summaryText = mk('span', 'wrs-batch-title', '正在执行步骤…');
    const summaryChev = mk('span', 'wrs-batch-chev');
    summaryChev.innerHTML = STEP_ICONS.chevron;
    summary.append(summaryText, summaryChev);

    summary.addEventListener('click', () => {
      details.dataset.userToggled = '1';
    });

    const tree = mk('div', 'wrs-step-tree');
    details.append(summary, tree);
    feed.append(details);

    const batch = {
      details,
      summaryText,
      tree,
      stats: {
        editedFiles: new Set(),
        readFiles: new Set(),
        commands: 0,
        searches: 0,
        subagents: 0,
        lookups: 0,
        notifications: 0,
        others: 0,
        thoughts: 0,
      },
      runningCount: 0,
      refreshSummary() {
        const activeNow = batch.runningCount > 0;
        details.classList.toggle('is-batch-running', activeNow);
        summaryText.textContent = formatBatchRollupSummary(batch.stats, activeNow);
      },
    };
    return batch;
  };

  const ensureBatch = () => {
    if (!currentBatch) currentBatch = createActionBatch();
    return currentBatch;
  };

  const sealCurrentBatch = () => {
    if (!currentBatch) return;
    currentBatch.runningCount = 0;
    currentBatch.refreshSummary();
    if (currentBatch.details.dataset.userToggled !== '1') {
      currentBatch.details.open = false;
    }
    currentBatch = null;
  };

  const thoughtSeconds = t => {
    const evMs = (t.startEventMs != null && lastEventMs != null) ? lastEventMs - t.startEventMs : 0;
    const wallMs = Date.now() - t.startWallMs;
    const ms = t.sealed ? Math.max(evMs, t.sealedWallMs ?? 0) : wallMs;
    return Math.max(1, Math.round(ms / 1000));
  };

  const refreshThoughtLabel = t => {
    if (!t) return;
    t.verbEl.textContent = t.sealed ? `思考了 ${thoughtSeconds(t)}s` : `思考中 · ${thoughtSeconds(t)}s`;
  };

  const stopThoughtTicker = t => {
    if (t?.tickId) {
      clearInterval(t.tickId);
      t.tickId = 0;
    }
  };

  const startThoughtTicker = t => {
    stopThoughtTicker(t);
    let detachedTicks = 0;
    t.tickId = setInterval(() => {
      if (!t.row.isConnected) {
        // Stage got discarded / replaced: stop ticking instead of leaking.
        if (++detachedTicks > 5) stopThoughtTicker(t);
        return;
      }
      detachedTicks = 0;
      refreshThoughtLabel(t);
    }, 1000);
  };

  // Full text is only written while the row is expanded; collapsed rows just
  // keep their summary fresh. Opening the row back-fills the text once.
  const flushThoughtBody = t => {
    if (!t || t.writtenLen === t.text.length) return;
    t.body.textContent = t.text.trim();
    t.writtenLen = t.text.length;
    if (!t.sealed) notifyStreamRendered(t.body);
  };

  const sealActiveThought = () => {
    if (!activeThoughtRow || activeThoughtRow.sealed) return;
    if (activeThoughtRow.rafId) {
      cancelAnimationFrame(activeThoughtRow.rafId);
      activeThoughtRow.rafId = 0;
    }
    stopThoughtTicker(activeThoughtRow);
    activeThoughtRow.sealedWallMs = Date.now() - activeThoughtRow.startWallMs;
    activeThoughtRow.sealed = true;
    if (activeThoughtRow.row.open) flushThoughtBody(activeThoughtRow);
    activeThoughtRow.row.classList.remove('is-thinking-live');
    refreshThoughtLabel(activeThoughtRow);
    if (activeThoughtRow.row.dataset.userToggled !== '1') {
      activeThoughtRow.row.open = false;
    }
  };

  const resetStageThought = () => {
    sealActiveThought();
    activeThoughtRow = null;
  };

  const pushThinking = deltaText => {
    const clean = String(deltaText || '');
    if (!clean.trim() && !activeThoughtRow) return;
    ensureHeaderVisible();

    // 关键修复：同一阶段内即使模型交错吐出 thinking_delta 与 text_delta，
    // 绝不调用 sealCommentary() 拦腰斩断正在流式输出的话语，也绝不重复创建多个“思考已完成”！
    if (!activeThoughtRow) {
      const host = currentBatch ? currentBatch.tree : feed;
      const row = mk('details', `wrs-step is-think is-thinking-live${currentBatch ? '' : ' is-standalone-think'}`);
      // P1：思考过程默认折叠，只在 summary 上显示计时。
      row.open = false;
      const sum = mk('summary', 'wrs-step-line');
      sum.addEventListener('click', () => {
        row.dataset.userToggled = '1';
      });
      const ico = mk('span', 'wrs-step-icon');
      ico.innerHTML = STEP_ICONS.think;
      sum.append(ico);
      if (currentBatch) {
        currentBatch.stats.thoughts += 1;
        currentBatch.refreshSummary();
      }
      const verbEl = mk('span', 'wrs-step-verb', '思考中 · 1s');
      sum.append(verbEl);
      const body = mk('pre', 'wrs-step-detail');
      row.append(sum, body);
      if (!currentBatch && activeCommentary?.block?.parentNode === host) {
        host.insertBefore(row, activeCommentary.block);
      } else {
        host.append(row);
      }
      const t = {
        row, verbEl, body, text: '', rafId: 0, tickId: 0, writtenLen: 0,
        sealed: false, sealedWallMs: null, startWallMs: Date.now(), startEventMs: lastEventMs,
      };
      row.addEventListener('toggle', () => {
        if (!row.open) return;
        flushThoughtBody(t);
        if (!t.sealed) t.body.scrollTop = t.body.scrollHeight;
      });
      activeThoughtRow = t;
      startThoughtTicker(t);
    } else if (activeThoughtRow.sealed && clean.trim()) {
      // Same stage resumed thinking after a commentary burst: revive the row.
      activeThoughtRow.sealed = false;
      activeThoughtRow.row.classList.add('is-thinking-live');
      refreshThoughtLabel(activeThoughtRow);
      startThoughtTicker(activeThoughtRow);
    }
    activeThoughtRow.text += clean;
    if (!activeThoughtRow.rafId && activeThoughtRow.row.open) {
      const targetRow = activeThoughtRow;
      targetRow.rafId = requestAnimationFrame(() => {
        targetRow.rafId = 0;
        if (!targetRow.row.open) return;
        flushThoughtBody(targetRow);
        if (targetRow.row.classList.contains('is-thinking-live')) {
          targetRow.body.scrollTop = targetRow.body.scrollHeight;
        }
      });
    }
  };

  const endsWithSentenceStop = s => /[。！？.!?\n…—:;：；]$/.test(String(s || '').trim());

  const ensureCommentary = () => {
    if (activeCommentary) return activeCommentary;
    sealActiveThought();
    sealCurrentBatch();
    // 关键修复：若中间没有任何可见工具步骤批次（feed 末尾正是上一块正文），
    // 直接重新激活并合流同一正文块，彻底杜绝一句话被拆成上下两段！
    if (lastSettledCommentary && lastSettledCommentary.block?.parentNode === feed && lastSettledCommentary.block === feed.lastElementChild) {
      const prev = lastSettledCommentary.text || '';
      const sep = prev && endsWithSentenceStop(prev) ? '\n\n' : '';
      const reused = lastSettledCommentary.block;
      forgetNote(reused);
      reused.classList.add('is-streaming');
      activeCommentary = { block: reused, text: prev + sep, rafId: 0 };
      lastSettledCommentary = null;
      return activeCommentary;
    }
    const block = mk('div', 'wrs-commentary is-streaming');
    feed.append(block);
    activeCommentary = { block, text: '', rafId: 0 };
    return activeCommentary;
  };

  const pushCommentaryDelta = (delta, verbatim = false, completeMessage = false) => {
    if (completeMessage) {
      sealCommentary();
      // A whole CLI message starts a new block even without an intervening tool.
      lastSettledCommentary = null;
    }
    const str = String(delta || '');
    if (!str) return;
    ensureHeaderVisible();
    sealActiveThought();
    const cur = ensureCommentary();
    if (verbatim) cur.block.classList.add('work-cli-original');
    cur.text += str;
    if (!cur.rafId) {
      cur.rafId = requestAnimationFrame(() => {
        cur.rafId = 0;
        if (activeCommentary === cur) {
          cur.block.textContent = cur.text;
          notifyStreamRendered(cur.block);
        }
      });
    }
  };

  const completeCommentaryBlock = fullText => {
    const text = String(fullText ?? '').trim();
    if (!text) {
      sealCommentary();
      sealActiveThought();
      return null;
    }
    ensureHeaderVisible();
    sealActiveThought();
    if (activeCommentary) {
      const cur = activeCommentary;
      if (cur.rafId) {
        cancelAnimationFrame(cur.rafId);
        cur.rafId = 0;
      }
      const existing = cur.text.trim();
      if (!existing || text.startsWith(existing)) {
        cur.text = text;
      } else if (!existing.endsWith(text)) {
        const sep = endsWithSentenceStop(existing) ? '\n\n' : '';
        cur.text = existing + sep + text;
      }
      cur.block.classList.remove('is-streaming');
      renderRichMessage(cur.block, cur.text);
      activeCommentary = null;
      return settleNote(cur.block, cur.text);
    }
    if (lastSettledCommentary && lastSettledCommentary.block?.parentNode === feed && lastSettledCommentary.block === feed.lastElementChild) {
      const prev = lastSettledCommentary.text || '';
      if (prev === text || prev.endsWith(text)) {
        return lastSettledCommentary.block;
      }
      const merged = text.startsWith(prev)
        ? text
        : (prev + (endsWithSentenceStop(prev) ? '\n\n' : '') + text);
      const block = lastSettledCommentary.block;
      forgetNote(block);
      renderRichMessage(block, merged);
      return settleNote(block, merged);
    }
    sealCurrentBatch();
    const block = mk('div', 'wrs-commentary');
    renderRichMessage(block, text);
    feed.append(block);
    return settleNote(block, text);
  };

  const sealCommentary = () => {
    if (!activeCommentary) return;
    const cur = activeCommentary;
    flushCommentaryDom(cur);
    cur.block.classList.remove('is-streaming');
    const trimmed = cur.text.trim();
    if (trimmed) {
      if (cur.block.classList.contains('work-cli-original')) cur.block.textContent = cur.text;
      else renderRichMessage(cur.block, trimmed);
      settleNote(cur.block, trimmed);
    } else {
      cur.block.remove();
    }
    activeCommentary = null;
  };

  const consumeTrailingAnswerPreview = finalAnswerText => {
    const target = String(finalAnswerText ?? '').trim();
    if (!target) return;
    if (activeCommentary) {
      const cur = activeCommentary;
      if (cur.rafId) {
        cancelAnimationFrame(cur.rafId);
        cur.rafId = 0;
      }
      const streamed = cur.text.trim();
      if (!streamed || target === streamed || target.startsWith(streamed) || streamed.startsWith(target)) {
        cur.block.remove();
        activeCommentary = null;
      } else {
        sealCommentary();
      }
    } else if (lastSettledCommentary && lastSettledCommentary.text === target && lastSettledCommentary.block === feed.lastElementChild) {
      forgetNote(lastSettledCommentary.block);
      lastSettledCommentary.block.remove();
      lastSettledCommentary = null;
    }
    resetStageThought();
    if (!feed.children.length && brokerZone.hidden && rulesZone.hidden) {
      headBar.hidden = true;
      hasAnyProcessActivity = false;
    }
  };

  const upsertToolStep = (tool, keyPrefix = '') => {
    if (!tool) return;
    ensureHeaderVisible();
    sealCommentary();
    resetStageThought();
    lastSettledCommentary = null;

    const key = JSON.stringify([keyPrefix,tool.callId||'',tool.name||'']);
    let entry = stepMap.get(key);
    const info = classifyToolAction(tool.name, tool.args, tool.lookup);

    if (!entry) {
      const batch = ensureBatch();
      if (info.category === 'edit') batch.stats.editedFiles.add(info.fileKey || info.target);
      else if (info.category === 'read') batch.stats.readFiles.add(info.fileKey || info.target);
      else if (info.category === 'command') batch.stats.commands += 1;
      else if (info.category === 'search') batch.stats.searches += 1;
      else if (info.category === 'subagent') batch.stats.subagents += 1;
      else if (info.category === 'lookup') batch.stats.lookups += 1;
      else if (info.category === 'notify') batch.stats.notifications += 1;
      else batch.stats.others += 1;

      const row = mk('details', `wrs-step is-${info.category}`);
      const sum = mk('summary', 'wrs-step-line');
      const ico = mk('span', 'wrs-step-icon');
      ico.innerHTML = STEP_ICONS[info.category==='lookup'?'read':info.category] || STEP_ICONS.other;
      const verbEl = mk('span', 'wrs-step-verb', info.verb);
      const targetEl = mk('span', 'wrs-step-target', info.target);
      targetEl.hidden = !info.target;
      const statusDot = mk('span', 'wrs-step-state');
      sum.append(ico, verbEl, targetEl, statusDot);

      const detailBox = mk('div', 'wrs-step-detail-wrap');
      const argsPre = mk('pre', 'wrs-step-detail is-args');
      const outPre = mk('pre', 'wrs-step-detail is-out');
      detailBox.append(argsPre, outPre);
      row.append(sum, detailBox);
      batch.tree.append(row);

      entry = { row, verbEl, targetEl, statusDot, detailBox, argsPre, outPre, batch, wasRunning: false };
      stepMap.set(key, entry);
    }

    const st = tool.status || 'running';
    // Some providers reuse a call id in a later round. A completed step is a
    // historical receipt, never a placeholder for that future invocation.
    if (st !== 'running') stepMap.delete(key);
    entry.row.dataset.status = st;
    const nowRunning = st === 'running';
    if (nowRunning && !entry.wasRunning) {
      entry.batch.runningCount += 1;
      entry.wasRunning = true;
    } else if (!nowRunning && entry.wasRunning) {
      entry.batch.runningCount = Math.max(0, entry.batch.runningCount - 1);
      entry.wasRunning = false;
    }

    if (info.category==='lookup' && st!=='running') entry.verbEl.textContent=info.verb;
    if (info.target && !entry.targetEl.textContent) {
      entry.targetEl.textContent = info.target;
      entry.targetEl.hidden = false;
    }

    entry.statusDot.textContent = st === 'running'
      ? '执行中…'
      : st === 'failed'
        ? '失败'
        : (tool.durationMs != null && tool.durationMs > 0 ? `${(tool.durationMs / 1000).toFixed(1)}s` : '');

    if (info.category==='lookup' || info.privateInput) {
      entry.argsPre.hidden = true;
      entry.argsPre.textContent = '';
      entry.outPre.textContent = info.category==='lookup' ? '可在任务概览查看读取记录。' : '可在任务概览查看命令回执。';
      entry.outPre.hidden = false;
      entry.batch.refreshSummary();
      return;
    }
    // 若为编辑操作且包含修改前后文本，直接挂载内联红绿 Diff
    if (info.parsed?.oldText !== undefined && info.parsed?.newText !== undefined && !entry.detailBox.querySelector('.change-diff')) {
      entry.argsPre.hidden = true;
      entry.detailBox.prepend(createChangeDiff(info.parsed.oldText, info.parsed.newText));
    } else {
      const cleanArgs = typeof tool.args === 'string' ? tool.args : JSON.stringify(tool.args || '');
      entry.argsPre.textContent = cleanArgs.slice(0, 2400);
      entry.argsPre.hidden = !cleanArgs || cleanArgs === '{}';
    }

    const resTxt = String(tool.result || '');
    entry.outPre.textContent = resTxt.slice(0, 4000);
    entry.outPre.hidden = !resTxt;

    entry.batch.refreshSummary();
  };

  /**
   * 渲染 Bot 代理人接单语与可展开的交接详情
   */
  const renderBrokerEnrichment = ({ directDispatch = false, platform = '', workspace = '', botName = '伙伴', greeting = '', enrichedPrompt = '', hardConstraints = [], engineName = '', modelLabel = '' } = {}) => {
    brokerZone.replaceChildren();
    brokerZone.hidden = false;

    if (greeting) {
      const greetEl = mk('div', 'wrs-broker-greeting', greeting);
      brokerZone.append(greetEl);
    }

    if (enrichedPrompt) {
      const pill = mk('details', 'wrs-broker-pill');
      const sum = mk('summary', 'wrs-broker-pill-sum');
      const engineBadge = engineName ? ` · 幕后工匠：${engineName}${modelLabel ? ` (${modelLabel})` : ''}` : '';
      sum.append(
        iconNode(directDispatch ? 'terminal' : 'sparkles', 'wrs-broker-ico', 13),
        mk('span', '', directDispatch ? `原始任务已直达 CLI${engineBadge}` : `查看「${botName}」的任务交接内容${engineBadge}`)
      );
      const body = mk('div', 'wrs-broker-pill-body');
      if (Array.isArray(hardConstraints) && hardConstraints.length) {
        const lockBox = mk('div', 'wrs-broker-locks');
        lockBox.append(mk('strong', '', '已原样锁定的硬边界：'));
        for (const c of hardConstraints) lockBox.append(mk('span', 'wrs-lock-chip', c));
        body.append(lockBox);
      }
      if (platform) body.append(mk('div', '', `执行环境：${platform}${workspace ? ' · ' + workspace : ''}`));
      const pre = mk('pre', 'wrs-broker-brief', enrichedPrompt);
      body.append(pre);
      pill.append(sum, body);
      brokerZone.append(pill);
    }
  };

  const subagentCards = new Map();
  const formatSubDur = ms => {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1000) return `${Math.round(n)}ms`;
    if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
    return `${Math.floor(n / 60000)}m ${Math.round((n % 60000) / 1000)}s`;
  };
  const upsertSubagentCard = (sub, onOpen) => {
    if (!sub || !sub.id) return;
    ensureHeaderVisible();
    sealActiveThought();
    sealCommentary();
    sealCurrentBatch();
    let card = subagentCards.get(sub.id);
    if (!card) {
      const btn = mk('button', 'wrs-subagent-card');
      btn.type = 'button';
      btn.dataset.subagentId = sub.id;
      const dot = mk('span', 'wrs-subagent-dot');
      const ico = mk('span', 'wrs-subagent-ico');
      ico.innerHTML = STEP_ICONS.subagent;
      const main = mk('span', 'wrs-subagent-main');
      const top = mk('span', 'wrs-subagent-top');
      const roleEl = mk('span', 'wrs-subagent-role');
      const srcEl = mk('span', 'wrs-subagent-src');
      const statusEl = mk('span', 'wrs-subagent-status');
      top.append(roleEl, srcEl, statusEl);
      const sublineEl = mk('span', 'wrs-subagent-subline');
      main.append(top, sublineEl);
      const cta = mk('span', 'wrs-subagent-cta', '子任务面板 ↗');
      btn.append(dot, ico, main, cta);
      btn.onclick = () => onOpen?.(sub.id);
      feed.append(btn);
      card = { btn, roleEl, srcEl, statusEl, sublineEl };
      subagentCards.set(sub.id, card);
    }
    const st = sub.status || 'running';
    const review = subagentNeedsReview(st, sub.handoff);
    if (card.status !== st || card.review !== review) {
      card.review = review;
      card.status = st;
      const count = Array.from(subagentCards.values()).filter(c => c.review).length;
      memberSummary.hidden = false;
      memberSummary.classList.toggle('has-issues', count > 0);
      memberSummary.textContent = subagentCards.size + ' 个子任务' + (count ? ' · ' + count + ' 项需核对' : '');
    }
    card.btn.className = `wrs-subagent-card status-${st}`;
    card.roleEl.textContent = sub.nickname || sub.role || '子智能体';
    const typeTag = sub.agentType && sub.agentType !== 'cli' ? ` · ${sub.agentType}` : '';
    card.srcEl.textContent = `${sub.sourceLabel || (sub.source === 'builtin' ? '内置子智能体' : (sub.source || '子智能体'))}${typeTag}`;
    const stLabels = {
      pending_init: '初始化中',
      working: '工作中',
      running: '运行中',
      waiting: '待命',
      completed: '已完成',
      incomplete: '未完成',
      needs_review: '待复核',
      unconfirmed: '未确认',
      errored: '异常',
      failed: '异常',
      killed: '已解散',
      offline: '已离线',
      shutdown: '已关闭',
      cancelled: '已取消',
    };
    card.statusEl.textContent = review && st === 'waiting' ? '待命 · 需核对' : stLabels[st] || '运行中';

    const lastStep = Array.isArray(sub.steps) && sub.steps.length ? sub.steps[sub.steps.length - 1] : null;
    const stepCount = Math.max(Number(sub.toolCount) || 0, Array.isArray(sub.steps) ? sub.steps.length : 0);
    const dur = formatSubDur(sub.durationMs);
    let line = '';
    if (st === 'running' || st === 'working' || st === 'pending_init') {
      if (lastStep) {
        line = `${lastStep.verb || lastStep.toolName || '执行中'}${lastStep.target ? ` · ${lastStep.target}` : ''}`;
      } else if (sub.progress) {
        line = String(sub.progress).replace(/\s+/g, ' ').slice(0, 96);
      } else if (sub.prompt) {
        line = String(sub.prompt).replace(/\s+/g, ' ').slice(0, 96);
      } else {
        line = '正在执行子任务…';
      }
    } else if (['errored','failed','cancelled','incomplete','needs_review','unconfirmed'].includes(st)) {
      line = String(sub.error || (st === 'cancelled' ? '子任务已取消' : '执行异常')).replace(/\s+/g, ' ').slice(0, 96);
    } else if (st === 'shutdown' || st === 'killed') {
      const parts = [st === 'killed' ? '成员已解散' : '线程已关闭'];
      if (stepCount > 0) parts.push(`${stepCount} 步操作`);
      if (dur) parts.push(dur);
      line = parts.join(' · ');
    } else {
      const parts = [];
      if (stepCount > 0) parts.push(`${stepCount} 步操作`);
      if (dur) parts.push(dur);
      const preview = String(sub.text || '').replace(/\s+/g, ' ').trim().slice(0, 72);
      if (preview) parts.push(preview);
      line = parts.join(' · ') || (st === 'offline' ? '已离线' : '子任务已完成');
    }
    card.sublineEl.textContent = line;
  };

  return {
    node: root,
    showAdvisorProgress(display, source, original) {
      if (!isTurnActive || finished || (!source && activeCommentary)) return null;
      // The stream's own commentary and tool bookkeeping stay untouched. A
      // second delta may have extended the same node while the advisor worked.
      const note=source && publicNotes.get(source);
      if (source && (!display.changed || source.parentNode!==feed || note?.restore ||
          note?.text!==original.trim() || source.contains(document.activeElement) ||
          window.getSelection()?.containsNode(source,true))) return null;
      const block=mk('div','wrs-commentary wrs-advisor-progress');
      block.title=display.botName+' · 旁聊润色';
      renderRichMessage(block,display.text,{stickers:false});
      if (!source) {
        feed.append(block);
        return ()=>block.remove();
      }
      // Leave the source last so a new stream delta can still resume the block.
      source.hidden=true;
      source.before(block);
      const restore=()=>{
        if(note.restore!==restore)return;
        block.remove();
        source.hidden=false;
        note.restore=null;
      };
      note.restore=restore;
      return restore;
    },
    setActiveState,
    markActivity: ensureHeaderVisible,
    resumeTurn(startedIso) {
      // Each attempt contributes its observed work time. Time between attempts
      // and engine durations that may span more than one attempt stay out.
      if (!setupFailed) previousAttemptsMs += settledDurationMs ?? computeSettledDurationMs();
      setupFailed = false;
      const started = parseValidMs(startedIso);
      turnStartMs = started;
      firstEventMs = started;
      lastEventMs = started;
      fallbackEndMs = null;
      explicitDurationMs = null;
      settledDurationMs = null;
      setActiveState(true);
    },
    finishTurn(endedIso = '', unavailable = false) {
      if (unavailable) setupFailed = true;
      setActiveState(false, endedIso);
      if (!finished) setCollapsed(true);
      finished = true;
    },
    recordWebQuery(rawUrl, open) {
      let url;
      try { url = new URL(rawUrl); } catch { return; }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
      ensureHeaderVisible();
      sealActiveThought(); sealCommentary(); sealCurrentBatch();
      let site = webQueries.get(url.host);
      if (!site) {
        const details = mk('details', 'wrs-web-query');
        const summary = mk('summary');
        details.append(summary); feed.append(details);
        site = { details, summary, urls: new Set(), count: 0 };
        webQueries.set(url.host, site);
      }
      site.count++;
      site.summary.textContent = '查询了 ' + url.host + (site.count > 1 ? '（' + site.count + ' 次）' : '');
      if (site.urls.has(url.href)) return;
      site.urls.add(url.href);
      const link = mk('button', 'work-query-url', url.href);
      link.type = 'button';
      link.onclick = () => open(url.href);
      site.details.append(link);
    },
    setStartedAt(isoStr) {
      const parsed = parseValidMs(isoStr);
      if (parsed != null) {
        turnStartMs = parsed;
        refreshClockText();
      }
    },
    resetClock(isoStr) {
      const parsed = parseValidMs(isoStr);
      turnStartMs = parsed ?? Date.now();
      fallbackEndMs = null;
      firstEventMs = parsed;
      lastEventMs = parsed;
      explicitDurationMs = null;
      settledDurationMs = null;
      liveStartedWallMs = isTurnActive ? Date.now() : null;
      refreshClockText();
    },
    noteEventTime,
    setDurationMs(ms) {
      if (previousAttemptsMs === 0 && Number.isFinite(ms) && ms > 0) {
        explicitDurationMs = ms;
        settledDurationMs = ms;
        refreshClockText();
      }
    },
    pushThinking,
    sealActiveThought,
    pushCommentaryDelta,
    completeCommentaryBlock,
    sealCommentary,
    consumeTrailingAnswerPreview,
    upsertToolStep,
    upsertSubagentCard,
    sealCurrentBatch,
    showProjectInstructions,
    renderBrokerEnrichment,
    get lastCommentaryText() {
      return activeCommentary?.text || '';
    },
  };
}

/**
 * 群聊主面板轻量级跨智能体传信路标（如图 3 & 图 4：“已发消息给 [头像] 主程” / “消息来自 [头像] 主程”）
 */
export function createWhisperMarker({ direction = 'to', botId = '', botName = '成员', avatarHtml = '', onClick } = {}) {
  const wrap = mk('div', `wrs-whisper-row is-${direction}`);
  const btn = mk('button', 'wrs-whisper-pill');
  btn.type = 'button';
  btn.dataset.botId = botId;
  btn.title = `点击查看「${botName}」的独立原生会话工作面板`;

  const prefix = mk('span', 'wrs-whisper-prefix', direction === 'from' ? '消息来自' : '已发消息给');
  const av = mk('span', 'wrs-whisper-avatar');
  if (avatarHtml) av.innerHTML = avatarHtml;
  const name = mk('span', 'wrs-whisper-name', botName);

  btn.append(prefix, av, name);
  if (typeof onClick === 'function') {
    btn.onclick = () => onClick(botId);
  }
  wrap.append(btn);
  return wrap;
}

/**
 * 群聊/单聊主面板极简高级交互式 A/B/C/D 选项确认卡
 * 支持单选直点提交与 multiSelect 多选切换 + 底部确认提交
 */
export function createChoicePromptCard({ question = '', subtitle = '', multiSelect = false, options = [], onSelect } = {}) {
  const isMulti = Boolean(multiSelect);
  const card = mk('div', `wrs-choice-card${isMulti ? ' is-multi' : ''}`);
  card.setAttribute('role', 'group');

  if (question) {
    card.append(mk('div', 'wrs-choice-title', question));
  }

  const subText = String(subtitle || '').trim() || (isMulti ? '选择所有适用项' : '选择一项');
  card.append(mk('div', 'wrs-choice-subtitle', subText));

  const list = mk('div', 'wrs-choice-list');
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const entries = [];
  const pickedSet = new Set();

  let confirmBtn = null;
  const syncMultiConfirm = () => {
    if (!confirmBtn) return;
    const count = pickedSet.size;
    confirmBtn.disabled = count === 0 || card.dataset.resolved === '1';
    confirmBtn.textContent = count > 0 ? `确认选择 (${count})` : '确认选择';
  };

  (options || []).forEach((opt, idx) => {
    const label = typeof opt === 'string' ? opt : (opt?.label || opt?.text || '');
    const value = typeof opt === 'string' ? opt : (opt?.value || label);
    if (!label) return;

    const item = mk('button', 'wrs-choice-btn');
    item.type = 'button';
    if (isMulti) item.setAttribute('aria-pressed', 'false');

    const keyText = letters[idx] || String(idx + 1);
    const keyBadge = mk('span', 'wrs-choice-key', keyText);
    const textSpan = mk('span', 'wrs-choice-label', label);
    item.append(keyBadge, textSpan);

    const entry = { item, value, label, key: keyText };
    entries.push(entry);

    item.onclick = () => {
      if (card.dataset.resolved === '1') return;
      if (isMulti) {
        if (pickedSet.has(entry)) {
          pickedSet.delete(entry);
          item.classList.remove('is-picked');
          item.setAttribute('aria-pressed', 'false');
        } else {
          pickedSet.add(entry);
          item.classList.add('is-picked');
          item.setAttribute('aria-pressed', 'true');
        }
        syncMultiConfirm();
        return;
      }
      card.dataset.resolved = '1';
      card.classList.add('is-resolved');
      item.classList.add('is-picked');
      list.querySelectorAll('button').forEach(b => { b.disabled = true; });
      onSelect?.(value, label);
    };
    list.append(item);
  });

  card.append(list);

  if (isMulti) {
    const footer = mk('div', 'wrs-choice-footer');
    confirmBtn = mk('button', 'wrs-choice-confirm', '确认选择');
    confirmBtn.type = 'button';
    confirmBtn.disabled = true;
    confirmBtn.onclick = () => {
      if (card.dataset.resolved === '1' || pickedSet.size === 0) return;
      card.dataset.resolved = '1';
      card.classList.add('is-resolved');
      const orderedPicked = entries.filter(e => pickedSet.has(e));
      list.querySelectorAll('button').forEach(b => { b.disabled = true; });
      confirmBtn.disabled = true;
      confirmBtn.textContent = `已确认 (${orderedPicked.length})`;
      const values = orderedPicked.map(e => e.value);
      const labels = orderedPicked.map(e => e.label);
      onSelect?.(values.join('、'), labels, values);
    };
    footer.append(confirmBtn);
    card.append(footer);
  }

  return card;
}
