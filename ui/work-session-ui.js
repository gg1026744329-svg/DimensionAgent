// DimensionAgent Work Session Controller:
// - Pure Solo Work: Focused continuous thread + inline tool rollup + right-side Artifacts & Diff dock + Blueprint presets.
import { changeTranscript } from './transcript-scroll.js';
import { decorateMessage } from './message-context-ui.js';
import { workTaskGroups, classifyWorkError } from './work-task-groups.js';
import { createChangeDiff } from './change-diff-ui.js';
import { renderRichMessage } from './markdown-lite.js';
import { svgIcon, iconNode } from './ui-icons.js';
import { createWorkRollupStream, createChoicePromptCard } from './work-rollup-stream.js';

const STATUS_LABELS = {
  queued: '排队中',
  waiting: '等待前置',
  blocked: '执行受阻',
  planning: '规划方案',
  running: '执行中',
  stopping: '正在停止',
  'waiting-approval': '待你批准',
  completed: '已完成',
  partial: '阶段交付',
  failed: '执行出错',
  cancelled: '已取消',
  interrupted: '已中断',
};

const TOOL_LABELS = {
  subagent: '轻量子代理',
  Ratkin: '鼠族协作',
  swarm: '蜂群协作',
  spawn_agent: '启动子智能体',
  send_input: '向子智能体发送指令',
  wait_agent: '等待子智能体完成',
  close_agent: '关闭子智能体',
  spawn_subagent: '调用子 Agent',
  delegate_work: '并行分派子任务',
  team_status: '汇总子任务进度与结论',
  delegate_app: '调用应用生成图片',
  app_job_status: '取回应用成果',
  list_apps: '检查可用应用',
  computer: '桌面辅助',
  desktop_status: '检查桌面状态',
  desktop_observe: '观察桌面画面',
  desktop_capture: '截取桌面画面',
  run_command: '运行命令',
  run_in_vm: '受控命令执行',
  sandbox_exec: '项目构建与执行',
  install_software: '安装软件依赖',
  configure_environment: '配置环境权限',
  environment_info: '读取环境信息',
  get_team_status: '查看成员进度',
  get_work_history: '查阅历史成果',
  read_work_artifact: '读取交付原文',
  import_work_artifacts: '引入历史成果',
  list_files: '浏览目录文件',
  read_file: '读取文件',
  write_file: '写入文件',
  edit_file: '编辑文件',
  verify_file: '核验生成文件',
  web_fetch: '抓取网页资料',
  todo_write: '更新步骤计划',
  task_finish: '完成验收存证',
  finish_work: '核验结果',
  call_plugin_tool: '调用插件工具',
  list_harness_arsenal: '检索跨引擎工具与技能库',
  read_harness_skill: '装载跨引擎技能',
  call_harness_mcp: '调用跨引擎 MCP 工具',
  win_host_inspect: 'Windows 只读诊断探针',
  browser_navigate: '打开网页',
  browser_read: '读取网页',
  browser_click: '点击页面元素',
  browser_type: '输入网页文本',
  browser_screenshot: '截取网页画面',
  browser_close: '关闭网页会话',
};

const WORK_SVG_PATHS = {
  pause: '<path d="M5.75 3.5v9M10.25 3.5v9"/>',
  play: '<path d="M5.25 3.5 12.25 8 5.25 12.5V3.5Z"/>',
  alert: '<path d="M8 2.4 13.75 13H2.25L8 2.4Z"/><path d="M8 6.25v3.25"/><circle cx="8" cy="11.35" r=".4" fill="currentColor"/>',
  info: '<circle cx="8" cy="8" r="5.75"/><path d="M8 7.25v3.5"/><circle cx="8" cy="5.1" r=".4" fill="currentColor"/>',
  globe: '<circle cx="8" cy="8" r="5.75"/><path d="M2.5 8h11M8 2.25c1.7 1.65 2.55 3.57 2.55 5.75S9.7 12.1 8 13.75C6.3 12.1 5.45 10.18 5.45 8S6.3 3.9 8 2.25Z"/>',
  clock: '<circle cx="8" cy="8" r="5.75"/><path d="M8 4.75V8l2.25 1.5"/>',
  search: '<circle cx="7.25" cy="7.25" r="4.5"/><path d="m10.6 10.6 3.15 3.15"/>',
  blueprint: '<rect x="2.25" y="2.75" width="4.25" height="4.25" rx="1"/><rect x="9.5" y="9" width="4.25" height="4.25" rx="1"/><path d="M6.5 4.9h2.25a1.5 1.5 0 0 1 1.5 1.5V9"/>',
  edit: '<path d="m10.8 2.9 2.3 2.3-7.6 7.6-2.9.6.6-2.9 7.6-7.6Z"/><path d="M9.5 4.2 11.8 6.5"/>',
  scales: '<path d="M8 2.5v11M4.5 13.5h7M3 5.25h10M4.5 5.25 2.75 9.25h3.5L4.5 5.25ZM11.5 5.25 9.75 9.25h3.5l-1.75-4Z"/>',
  branch: '<circle cx="4.5" cy="4" r="1.5"/><circle cx="11.5" cy="4" r="1.5"/><circle cx="8" cy="12" r="1.5"/><path d="M4.5 5.5v1.25A2.25 2.25 0 0 0 6.75 9h2.5a2.25 2.25 0 0 0 2.25-2.25V5.5M8 9v1.5"/>',
  compass: '<circle cx="8" cy="8" r="5.75"/><path d="m10.5 5.5-1.6 3.9-3.9 1.6 1.6-3.9 3.9-1.6Z"/>',
};

function workSvgIcon(name, size = 14) {
  const body = WORK_SVG_PATHS[name];
  if (!body) return svgIcon(name, size);
  return `<svg class="ui-svg-icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

function workIconNode(name, className = 'ui-icon-wrap', size = 14) {
  const span = document.createElement('span');
  if (className) span.className = className;
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = workSvgIcon(name, size);
  return span;
}

const SOLO_BLUEPRINT_PRESETS = [
  {
    id: 'creator_reviewer',
    icon: 'scales',
    title: '主创 + 异模型审校',
    desc: '主力实现 → 异模型挑刺 → 验收回流',
  },
  {
    id: 'parallel_research',
    icon: 'branch',
    title: '双模型并行调研 + 融合',
    desc: '双视角并跑 → 交叉融合',
  },
  {
    id: 'plan_build_verify',
    icon: 'compass',
    title: '规划 → 原生 CLI 实操 → 独立核验',
    desc: 'API 规划 → 原生 CLI → 审校',
  },
];

const isActive = status => ['queued', 'planning', 'running', 'waiting', 'waiting-approval'].includes(status);

// 统一 7 时段专属单句问候（按本机时间精准划分，用于空白新建会话页）
function getWorkGreeting(now = new Date()) {
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins < 5 * 60) return '夜深了，此刻想静静推进哪件事？';
  if (mins < 9 * 60) return '早安，今天先从哪项任务开始？';
  if (mins < 11 * 60 + 30) return '上午好，今天想一起推进什么工程任务？';
  if (mins < 14 * 60) return '中午好，趁着间隙想顺手搞定什么？';
  if (mins < 18 * 60) return '下午好，接下来想一起攻克哪项工作？';
  if (mins < 21 * 60) return '傍晚好，今晚还想把什么想法落地？';
  return '晚上好，收尾前还有什么要一并解决的？';
}

const el = (tag, className = '', text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const WORK_CONTINUE_TEXT = '请继续完成刚才的任务';

function isUnverifiedCompletion(text) {
  return /^unverified_text_completion(?:\s*:|$)/.test(String(text || '').trim());
}

function appendWorkErrorBanner(timeline, rawText, options) {
  if (!isUnverifiedCompletion(rawText)) timeline.append(buildWorkErrorBanner(rawText, options));
}

// P1：错误条 = 友好文案 + 可折叠原文 +（可继续类）「继续任务」按钮。
// 历史错误不再删除；新一轮开始时由调用方给旧错误条加 is-stale。
function buildWorkErrorBanner(rawText, { status = 'failed', fallback = '任务执行中断或出错', onContinue } = {}) {
  const raw = String(rawText || '').trim() || fallback;
  const info = classifyWorkError(raw, status);
  const box = el('div', `work-inline-error is-rich${status === 'blocked' ? ' is-blocked' : ''}`);
  box.setAttribute('role', 'alert');
  const head = el('div', 'work-error-head');
  head.append(workIconNode(status === 'blocked' ? 'pause' : 'alert', 'work-error-icon', 14), el('span', 'work-error-msg', info.message));
  box.append(head);
  if (info.detail && info.detail !== info.message) {
    const more = el('details', 'work-error-detail');
    more.append(el('summary', '', '查看详情'), el('pre', 'work-error-raw', info.detail));
    box.append(more);
  }
  if (info.resumable && typeof onContinue === 'function') {
    const actions = el('div', 'work-error-actions');
    const btn = el('button', 'work-error-continue');
    btn.type = 'button';
    btn.innerHTML = `${workSvgIcon('play', 12)}<span>继续任务</span>`;
    btn.title = `向伙伴发送「${WORK_CONTINUE_TEXT}」，在同一卷委托里接着做`;
    btn.onclick = async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = '正在唤回伙伴…';
      try {
        await onContinue(WORK_CONTINUE_TEXT);
        btn.innerHTML = `${svgIcon('check', 12)}<span>已继续</span>`;
        box.classList.add('is-stale');
      } catch {
        btn.disabled = false;
        btn.innerHTML = `${workSvgIcon('play', 12)}<span>继续任务</span>`;
      }
    };
    actions.append(btn);
    box.append(actions);
  }
  return box;
}

const markErrorsStale = scopeNode => {
  scopeNode?.querySelectorAll?.('.work-inline-error:not(.is-stale)').forEach(node => {
    node.classList.add('is-stale');
    node.querySelectorAll('.work-error-continue').forEach(b => { b.disabled = true; });
  });
};

function summarizeToolTarget(toolName, rawArgs) {
  if (!rawArgs) return '';
  try {
    const parsed = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
    if (!parsed || typeof parsed !== 'object') return '';
    if (toolName === 'spawn_agent') {
      const nick = parsed.nickname || parsed.agent_type || '';
      const msg = String(parsed.message || parsed.prompt || '').slice(0, 48);
      return [nick, msg].filter(Boolean).join(' · ') || '独立子线程';
    }
    if (toolName === 'send_input') {
      const target = parsed.id || '';
      const msg = String(parsed.message || '').slice(0, 48);
      return [target, msg].filter(Boolean).join(' ← ') || '追加指令';
    }
    if (toolName === 'wait_agent') {
      const ids = Array.isArray(parsed.ids) ? parsed.ids : (parsed.id ? [parsed.id] : []);
      return ids.length ? `等待 ${ids.length} 个子智能体` : '等待子智能体';
    }
    if (toolName === 'close_agent') {
      return String(parsed.id || '子智能体').slice(0, 48);
    }
    if (toolName === 'subagent') {
      return String(parsed.role || parsed.mode || parsed.prompt || '轻量子代理').slice(0, 64);
    }
    if (toolName === 'Ratkin' || toolName === 'swarm') {
      const act = String(parsed.action || '');
      const actMap = { add: '招募成员', post: '留言板发言', wait: '等待蜂群汇报', status: '查看蜂群状态', kill: '解散成员', title: '命名蜂群' };
      const detail = Array.isArray(parsed.tasks) && parsed.tasks.length > 1
        ? `${parsed.name || 'worker'} × ${parsed.tasks.length}`
        : String(parsed.name || parsed.title || parsed.message || '').slice(0, 48);
      return `${actMap[act] || act}${detail ? ` · ${detail}` : ''}`;
    }
    if (toolName === 'spawn_subagent') {
      if (Array.isArray(parsed.tasks) && parsed.tasks.length > 1) {
        return `${parsed.tasks.length} 个并行子 Agent`;
      }
      return String(parsed.role || parsed.task || '独立子任务').slice(0, 64);
    }
    if (toolName === 'delegate_work' && Array.isArray(parsed.jobs)) {
      return `${parsed.jobs.length} 项并行分工`;
    }
    if (toolName === 'win_host_inspect') {
      const targetName = parsed.target || parsed.logPath || '本机状态';
      return `${String(targetName).slice(0, 48)}（只读脱敏）`;
    }
    if (toolName === 'browser_navigate') {
      return String(parsed.url || parsed.target || '').slice(0, 72);
    }
    if (toolName === 'browser_read') {
      return String(parsed.url || parsed.selector || '当前页面正文').slice(0, 64);
    }
    if (toolName === 'browser_click') {
      return String(parsed.selector || parsed.text || parsed.label || '页面元素').slice(0, 64);
    }
    if (toolName === 'browser_type') {
      const sel = String(parsed.selector || '输入框').slice(0, 32);
      const txt = parsed.text ? ` ← ${String(parsed.text).slice(0, 24)}` : '';
      return `${sel}${txt}`;
    }
    if (toolName === 'browser_screenshot') {
      return String(parsed.url || (parsed.fullPage ? '整页截图' : '视口截图')).slice(0, 64);
    }
    if (toolName === 'browser_close') {
      return String(parsed.sessionId || '当前网页会话').slice(0, 48);
    }
    const target = parsed.path || parsed.relativePath || parsed.file || parsed.url || parsed.name || '';
    if (target) return String(target).slice(0, 64);
    if (Array.isArray(parsed.argv) && parsed.argv.length) {
      return parsed.argv.join(' ').slice(0, 64);
    }
    if (parsed.command) {
      return String(parsed.command).split('\n')[0].trim().slice(0, 64);
    }
  } catch {}
  return '';
}

function decorateToolForRollup(tool) {
  if (!tool || typeof tool !== 'object') return tool;
  const name = String(tool.name || '');
  const isSubTool = ['subagent', 'Ratkin', 'swarm', 'spawn_agent', 'send_input', 'wait_agent', 'close_agent', 'spawn_subagent'].includes(name);
  if (!name.startsWith('browser_') && name !== 'win_host_inspect' && !isSubTool) return tool;
  const displayVerb = TOOL_LABELS[name] || name;
  const displayTarget = summarizeToolTarget(name, tool.args);
  let baseArgs = {};
  try {
    if (typeof tool.args === 'string' && tool.args.trim()) {
      const parsed = JSON.parse(tool.args);
      if (parsed && typeof parsed === 'object') baseArgs = parsed;
    } else if (tool.args && typeof tool.args === 'object') {
      baseArgs = tool.args;
    }
  } catch {}
  return {
    ...tool,
    args: JSON.stringify({
      ...baseArgs,
      __actionCategory: isSubTool ? 'subagent' : (name === 'win_host_inspect' ? 'read' : 'search'),
      __displayVerb: displayVerb,
      __displayTarget: displayTarget,
    }),
  };
}

const CHAT_FILE_TAG_RE = /\[chat-file:([a-f0-9]{32}):([^\]]*)\]/g;
const CHAT_IMG_TAG_RE = /\[chat-image:([A-Za-z0-9_-]{4,80})\]/g;

function renderWorkUserTurnContent(container, rawText) {
  container.replaceChildren();
  const str = String(rawText || '');
  const imageIds = [];
  let m;
  CHAT_IMG_TAG_RE.lastIndex = 0;
  while ((m = CHAT_IMG_TAG_RE.exec(str)) !== null) {
    imageIds.push(m[1]);
  }
  const files = [...str.matchAll(CHAT_FILE_TAG_RE)];
  const cleanText = str.replace(CHAT_IMG_TAG_RE, '').replace(CHAT_FILE_TAG_RE, '').trim();
  if (imageIds.length > 0) {
    const gallery = el('div', 'work-user-images');
    for (const cid of imageIds) {
      const imgUrl = `/api/dimension/chat/images/${encodeURIComponent(cid)}`;
      const thumbBtn = el('button', 'work-user-img-btn');
      thumbBtn.type = 'button';
      thumbBtn.title = '点击放大查看参考图';
      const img = el('img', 'work-user-img');
      img.src = imgUrl;
      img.alt = '参考图片';
      thumbBtn.append(img);
      thumbBtn.onclick = e => {
        e.stopPropagation();
        const lb = document.getElementById('chatImageLightbox');
        const lbImg = document.getElementById('chatImageLightboxImg');
        if (lb && lbImg) {
          lbImg.src = imgUrl;
          lb.hidden = false;
        } else {
          window.open(imgUrl, '_blank', 'noopener');
        }
      };
      gallery.append(thumbBtn);
    }
    container.append(gallery);
  }
  if (files.length) {
    const list = el('div', 'work-user-files');
    for (const [, id, encodedName] of files) {
      let name = '附件';
      try { name = decodeURIComponent(encodedName); } catch {}
      const link = el('a', '', name);
      link.href = '/api/dimension/chat/attachments/' + id;
      link.download = '';
      list.append(link);
    }
    container.append(list);
  }
  if (cleanText) {
    container.append(el('div', 'work-user-prompt-body', cleanText));
  } else if (!imageIds.length) {
    container.textContent = '';
  }
}

function detectLocalDevUrl(rawText) {
  const s = String(rawText || '');
  if (!s) return '';
  const m = s.match(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})(?:\/[^\s"'<>)\]]*)?/i);
  if (!m) return '';
  const port = Number(m[1]);
  if (!Number.isFinite(port) || port < 80 || port > 65535 || port === 18788) return '';
  return m[0].replace(/[.,;]+$/, '');
}

function buildApprovalCard(row, { nameOf, handlers }) {
  const box = el('div', 'claude-approval-card');
  box.dataset.approvalId = row.id || '';
  const riskText = {
    write: '写入 / 修改代码文件',
    exec: '原生工作区执行命令',
    escape: '访问项目根以外路径',
    isolated: '访问工作区外部路径',
  }[row.action?.risk] || '执行受控操作';

  box.append(el('div', 'claude-approval-title', `需要你批准操作：${riskText}`));

  const summaryBits = [
    row.action?.computer ? `${nameOf(row.action.actorId || row.botId || 'Bot')} 的桌面辅助会话` : '',
    row.action?.tool,
    row.action?.path,
    row.action?.command,
    row.action?.query,
    row.action?.pattern,
  ].filter(Boolean).join(' · ');
  if (summaryBits) box.append(el('div', 'claude-approval-summary', summaryBits));

  if (typeof row.action?.content === 'string') {
    const extra = el('details', 'claude-approval-more');
    extra.append(el('summary', '', `查看待写入内容（${row.action.content.length} 字符）`));
    const pre = el('pre', '');
    pre.textContent = row.action.content.slice(0, 4000) + (row.action.content.length > 4000 ? '\n…（预览已截断）' : '');
    extra.append(pre);
    box.append(extra);
  }
  if (row.action?.tool === 'edit') {
    const extra = el('details', 'claude-approval-more');
    extra.open = true;
    extra.append(el('summary', '', '查看变更前后对比'));
    extra.append(createChangeDiff(row.action.oldText, row.action.newText));
    box.append(extra);
  }

  const actionsRow = el('div', 'claude-approval-actions');
  const allowBtn = el('button', 'claude-approval-btn is-primary', '批准执行');
  allowBtn.type = 'button';
  const denyBtn = el('button', 'claude-approval-btn', '拒绝');
  denyBtn.type = 'button';
  const autoBtn = el('button', 'claude-approval-btn is-link', '批准并切换为默契护航');
  autoBtn.type = 'button';
  autoBtn.title = '批准本次操作，并把这位伙伴的审批模式切换为「默契护航」：日常操作自动放行，高危操作仍会请示你';
  const statusText = el('span', 'claude-approval-status', '');
  statusText.hidden = true;
  const buttons = { allow: allowBtn, deny: denyBtn, auto: autoBtn };
  const approvalId = String(row.id || '');

  const paintLocked = picked => {
    box.dataset.decided = '1';
    for (const b of Object.values(buttons)) {
      b.disabled = true;
      b.classList.toggle('is-selected', b === picked);
    }
    statusText.textContent = '已提交，等待确认…';
    statusText.hidden = false;
  };
  const unlock = () => {
    delete box.dataset.decided;
    for (const b of Object.values(buttons)) {
      b.disabled = false;
      b.classList.remove('is-selected');
    }
    statusText.textContent = '';
    statusText.hidden = true;
  };

  const lockChoice = async (kind, fn) => {
    if (box.dataset.decided === '1') return;
    if (approvalId && approvalDecisionsInFlight.has(approvalId)) return;
    if (approvalId) approvalDecisionsInFlight.set(approvalId, kind);
    paintLocked(buttons[kind]);
    let failed = false;
    try {
      await fn?.();
    } catch {
      failed = true;
    }
    if (approvalId) approvalDecisionsInFlight.delete(approvalId);
    // 处理完成后（app 会先刷新待审批列表再 resolve），若卡片仍挂在页面上说明该审批依旧待处理（提交失败），恢复可点击。
    if (failed || box.parentNode) unlock();
  };

  allowBtn.onclick = () => lockChoice('allow', () => handlers.onDecide?.(row.id, true, row.botId));
  denyBtn.onclick = () => lockChoice('deny', () => handlers.onDecide?.(row.id, false, row.botId));
  autoBtn.onclick = async () => {
    if (box.dataset.decided === '1') return;
    const title = '批准并切换为默契护航';
    const message = '之后这位伙伴的日常操作将自动放行，仅高危操作会请示你，可随时在输入框左侧盾牌按钮改回。';
    const ok = window.__dimensionConfirm
      ? await window.__dimensionConfirm({ title, message, confirmLabel: '批准并切换', danger: false })
      : window.confirm(`${title}\n\n${message}`);
    if (!ok) return;
    await lockChoice('auto', () => handlers.onAuto?.(row.id, row.botId));
  };
  actionsRow.append(allowBtn, denyBtn, statusText, autoBtn);
  box.append(actionsRow);

  // 重建时（如卡片被移出后又出现）保持“处理中/已锁定”，不能变回可点击。
  const inFlight = approvalId ? approvalDecisionsInFlight.get(approvalId) : '';
  if (inFlight) paintLocked(buttons[inFlight]);
  return box;
}

// approvalId -> 'allow' | 'deny' | 'auto'：用户已点击、等待服务端确认的审批项。
const approvalDecisionsInFlight = new Map();

/**
 * 按审批项 id 做 keyed 更新：已存在的卡片原样保留（保留 details 展开状态与滚动），
 * 只新增新出现的、移除已消失的，并按 rows 顺序排列。
 */
function syncApprovalZone(zone, rows, build) {
  const list = rows || [];
  const existing = new Map();
  for (const card of [...zone.children]) {
    const id = card.dataset?.approvalId || '';
    if (id && !existing.has(id)) existing.set(id, card);
    else card.remove();
  }
  const wanted = new Set(list.map(row => String(row?.id || '')).filter(Boolean));
  for (const [id, card] of existing) {
    if (!wanted.has(id)) {
      card.remove();
      existing.delete(id);
    }
  }
  let prev = null;
  for (const row of list) {
    const id = String(row?.id || '');
    let card = id ? existing.get(id) : null;
    if (card) existing.delete(id);
    else card = build(row);
    const anchor = prev ? prev.nextSibling : zone.firstChild;
    if (card !== anchor) zone.insertBefore(card, anchor);
    prev = card;
  }
  return list.length > 0;
}

export function deliveryEvidenceLabel(files) {
  const names = files.map(file => file.name || '');
  const verified = files.filter(file => file.outputEvidence).length;
  if (verified) return `已核验 ${verified} 个命令输出快照`;
  if (names.some(name => /\.(?:dll|exe|apk|jar|wasm|so|dylib)$/i.test(name)))
    return '含二进制文件 · 构建与运行待核验';
  if (names.some(name => /\.(?:csproj|sln|cs|cpp|cc|cxx|rs|java|kt|vcxproj|fsproj)$/i.test(name)))
    return '含工程源码 · 暂无构建产物核验记录';
  return '';
}

function appendDeliveryEvidence(card, files) {
  const label = deliveryEvidenceLabel(files);
  if (!label) return;
  const verified = files.filter(file => file.outputEvidence);
  if (!verified.length) {
    card.append(el('p', 'deliverable-meta', label));
    return;
  }
  const details = el('details', 'deliverable-tree');
  details.append(el('summary', '', label));
  for (const file of verified) {
    const proof = file.outputEvidence;
    details.append(el('p', 'deliverable-meta', `${proof.output} · ${proof.command} 退出 0 · 执行时 SHA-256 ${proof.sha256}`));
  }
  details.append(el('p', 'deliverable-meta', '快照记录覆盖命令退出和输出文件；运行或宿主加载需单独验证。'));
  card.append(details);
}

function derivePackageTitle(run, deliverables) {
  const rels = deliverables.map(f => String(f.relativePath || f.name || '').replace(/\\/g, '/'));
  let commonTop = '';
  let allShareTop = rels.length > 0;
  for (const r of rels) {
    const idx = r.indexOf('/');
    if (idx <= 0) { allShareTop = false; break; }
    const top = r.slice(0, idx);
    if (!commonTop) commonTop = top;
    else if (commonTop !== top) { allShareTop = false; break; }
  }
  if (allShareTop && commonTop) return commonTop;
  const firstLine = String(run?.text || '').split(/\r?\n/).find(Boolean) || '项目成品';
  const cleaned = firstLine.replace(/^APPTEST:[A-Za-z0-9_-]+\s*/, '').trim().slice(0, 26);
  return cleaned || '项目成品';
}

function renderDeliveryActions({ run, files, changes, artifactStrip, api, fallbackCwd }) {
  artifactStrip.replaceChildren();
  const eligible = files.filter(f => f.available !== false && f.category !== 'byproduct');
  const taskFiles = eligible.filter(f => f.sourceScope !== 'project');
  const deliverables = taskFiles.length ? taskFiles : (changes.length ? [] : eligible);

  const runLocalExport = async ({ btn, statusRow, folderName = '', forceFolder = false }) => {
    const picker = window.__dimensionPickFolder;
    if (!picker || !api) return;
    const chosenDir = await picker({
      title: forceFolder ? `选择「${folderName || '成品文件夹'}」的保存位置` : '选择成品保存到电脑的位置',
    });
    if (!chosenDir) return;
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = '正在保存…';
    try {
      const res = await api(`/api/dimension/work/runs/${encodeURIComponent(run.id)}/export-deliverables`, {
        method: 'POST',
        body: JSON.stringify({ targetDir: chosenDir, folderName, forceFolder }),
      });
      statusRow.hidden = false;
      statusRow.replaceChildren();
      const okSpan = el('span', 'deliverable-saved-path');
      okSpan.innerHTML = `${svgIcon('check', 13)} `;
      okSpan.append(document.createTextNode(`已保存至：${res.savedPath}`));
      statusRow.append(okSpan);
      if (window.chrome?.webview?.postMessage) {
        const openExplorerBtn = el('button', 'deliverable-reveal-btn');
        openExplorerBtn.type = 'button';
        openExplorerBtn.innerHTML = `${svgIcon('folderOpen', 13)} <span>${res.kind === 'folder' ? '打开此文件夹' : '在文件夹中显示'}</span>`;
        openExplorerBtn.onclick = () => window.__dimensionRevealPath?.(res.savedPath);
        statusRow.append(openExplorerBtn);
      }
    } catch (err) {
      statusRow.hidden = false;
      statusRow.replaceChildren(el('span', 'deliverable-save-err', `保存失败：${err.message || '请重试'}`));
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  };

  const actions = el('div', 'deliverable-actions');
  const statusRow = el('div', 'deliverable-status-row');
  statusRow.hidden = true;
  if (deliverables.length) {
    const folder = deliverables.length > 1 || String(deliverables[0].relativePath || '').includes('/');
    const folderName = folder ? derivePackageTitle(run, deliverables) : '';
    const save = el('button', 'deliverable-btn is-primary', folder ? '保存为本地文件夹…' : '保存到电脑…');
    save.type = 'button';
    save.onclick = () => void runLocalExport({ btn: save, statusRow, folderName, forceFolder: folder });
    actions.append(save);
    if (folder) {
      const zip = el('a', 'deliverable-btn', '下载 .zip');
      zip.href = '/api/dimension/work/runs/' + encodeURIComponent(run.id) + '/deliverables.zip';
      zip.download = folderName + '.zip';
      actions.append(zip);
    }
  }
  const project = run.workspace?.project || fallbackCwd;
  if (changes.length && project && window.__dimensionRevealPath) {
    const reveal = el('button', 'deliverable-btn', '打开项目文件夹');
    reveal.type = 'button';
    reveal.onclick = () => window.__dimensionRevealPath(project);
    actions.append(reveal);
  }
  artifactStrip.hidden = !actions.childElementCount;
  artifactStrip.append(actions, statusRow);
  appendDeliveryEvidence(artifactStrip, deliverables);
}

/**
 * Pure Solo Work Thread View (Focused Single Thread + Continuous Stream; zero top thread bar)
 */
function createClaudeSoloThreadView(run, {
  api, transcript, nameOf, avatarOf, onArtifacts, onApproval, onDetails, onQuote, onSelectChoice, onContinue, showNotice, dock, fallbackCwd,
}) {
  const viewAbort = new AbortController();
  const root = el('section', 'claude-thread-stage work-run');
  root.dataset.runId = run.id;
  root.tabIndex = -1;

  // 连续对话流（顶部干干净净只留居中白色浮动人设气泡，零冗余横条）
  const stream = el('div', 'claude-stream');

  // Initial User Prompt Bubble
  const firstUserBubble = el('div', 'bubble user claude-user-turn work-run-title');
  const firstUserText = el('div', 'claude-user-text');
  let lastSoloTitle = String(run.text || '');
  renderWorkUserTurnContent(firstUserText, lastSoloTitle);
  firstUserBubble.append(firstUserText);
  decorateMessage(firstUserBubble, { ...run, from: 'user' }, { nameOf, onQuote });
  stream.append(firstUserBubble);

  // Lazy details loader button if historical run events weren't preloaded
  const lazyLoadBtn = el('button', 'claude-lazy-load');
  lazyLoadBtn.type = 'button';
  lazyLoadBtn.append(iconNode('chevronRight', 'ui-icon-wrap', 12), el('span', '', '点击展开历史思考与工具执行步骤'));
  lazyLoadBtn.hidden = run.detailsLoaded !== false;
  lazyLoadBtn.onclick = () => {
    lazyLoadBtn.disabled = true;
    lazyLoadBtn.textContent = '正在加载完整执行轨迹…';
    onDetails(run.id);
  };
  stream.append(lazyLoadBtn);

  // Active Timeline Container (events append chronologically here!)
  const timeline = el('div', 'claude-timeline');
  const approvalZone = el('div', 'claude-approval-zone');
  const artifactStrip = el('div', 'claude-artifact-strip');
  artifactStrip.hidden = true;

  stream.append(timeline, approvalZone);
  root.append(stream);

  let activeRollup = null;
  let currentTurnStartIso = run.createdAt || '';
  const ensureRollup = (startedIso = '') => {
    if (!activeRollup) {
      if (startedIso) currentTurnStartIso = startedIso;
      activeRollup = createWorkRollupStream({
        avatarHtml: avatarOf?.(run.botId, 22, 'thinking') || '',
        initialCreatedAt: startedIso || currentTurnStartIso,
        initialEndedAt: !isActive(status) ? (run.updatedAt || '') : '',
      });
      activeRollup.setActiveState(isActive(status));
      timeline.append(activeRollup.node);
    }
    if (startedIso) activeRollup.noteEventTime(startedIso);
    return activeRollup;
  };
  const sealRollup = (endedIso = '') => {
    if (activeRollup) {
      activeRollup.setActiveState(false, endedIso);
    }
  };

  let answerBlock = null, direct = false, engine = '', callId = '';
  let compactionBanner = null;
  let lastSeq = 0;
  let status = run.status || 'queued';
  let connected = true;
  let liveArtTimer = null;
  const seenDevUrls = new Set();
  const pendingWebTools = new Map();
  const unpairedWebSyncs = new Map();
  const openQueryUrl = url => dock?.syncAgentBrowser?.(url, '', { autoReveal: true });

  // Older browser-sync records have no call ID. Match their URL to the following
  // navigation receipt so redirects, identical requests and history count once.
  const recordWebTool = (name, id, args, result, status, ts, native) => {
    if (!['browser_navigate', 'web_fetch'].includes(String(name || '').split('__').pop().toLowerCase())) return false;
    const fields = value => {
      if (typeof value !== 'string') return value || {};
      try { return JSON.parse(value) || {}; } catch { return {}; }
    };
    const key = (native ? 'native:' : 'cli:') + id;
    const input = fields(args);
    const url = fields(result).url || input.url || pendingWebTools.get(key);
    if (status === 'running') {
      if (id && input.url) pendingWebTools.set(key, input.url);
      return true;
    }
    pendingWebTools.delete(key);
    if (status === 'failed' || !url) return false;
    const syncKey = unpairedWebSyncs.has(key) ? key : url;
    const count = native ? (unpairedWebSyncs.get(syncKey) || 0) : 0;
    if (count === 1) unpairedWebSyncs.delete(syncKey);
    else if (count > 1) unpairedWebSyncs.set(syncKey, count - 1);
    else ensureRollup(ts).recordWebQuery(url, openQueryUrl);
    return true;
  };

  const scheduleLiveArtifactSync = targetTaskId => {
    if (liveArtTimer) clearTimeout(liveArtTimer);
    liveArtTimer = setTimeout(() => {
      liveArtTimer = null;
      onArtifacts(targetTaskId || run.id);
    }, 420);
  };

  const announceDevUrl = rawUrl => {
    const clean = String(rawUrl || '').trim();
    if (!clean || seenDevUrls.has(clean)) return;
    seenDevUrls.add(clean);
    dock?.registerDevServerUrl?.(clean);
  };

  const appendAssistantTurn = (text, messageEvent) => {
    if (!String(text || '').trim()) return null;
    sealRollup();
    const block = el('article', 'claude-assistant-turn work-message');
    const author = el('div', 'claude-assistant-author', direct ? (engine || 'CLI') : nameOf(run.botId));
    const body = el('div', 'claude-assistant-body');
    if (direct) { body.classList.add('work-cli-original'); body.textContent = text; } else renderRichMessage(body, text);
    block.append(author, body);
    if (messageEvent) decorateMessage(block, messageEvent, { nameOf, onQuote });
    timeline.append(block);
    return block;
  };

  const update = next => {
    status = next;
    root.dataset.status = status;
    root.dataset.connected = connected ? '1' : '0';
    if (activeRollup) activeRollup.setActiveState(isActive(status));
    if (!isActive(status)) {
      activeRollup?.finishTurn();
    }
  };

  const subagentOrder = [];
  const subagentStates = new Map();
  const subagentParentCalls = new Set();
  const swarmBoardPosts = [];
  let swarmBoardTitle = '';
  const recordSubagentEvent = (sub, ts) => {
    if (!sub || typeof sub !== 'object') return;
    if (String(sub.phase || '') === 'board') {
      if (sub.boardTitle) swarmBoardTitle = String(sub.boardTitle);
      const bp = sub.boardPost;
      if (bp && typeof bp === 'object' && bp.message) {
        const pid = String(bp.id || `post-${bp.seq || swarmBoardPosts.length + 1}`);
        if (!swarmBoardPosts.some(x => x.id === pid)) {
          swarmBoardPosts.push({ ...bp, id: pid });
          if (swarmBoardPosts.length > 200) swarmBoardPosts.shift();
        }
      }
      return;
    }
    const id = String(sub.subagentId || sub.agentId || sub.id || '').trim();
    if (!id) return;
    if (sub.parentCallId) subagentParentCalls.add(String(sub.parentCallId));
    let cur = subagentStates.get(id);
    if (!cur) {
      cur = {
        id,
        runId: String(sub.runId || run.id || ''),
        parentCallId: String(sub.parentCallId || ''),
        kind: String(sub.kind || 'subagent'),
        rosterName: String(sub.rosterName || ''),
        workspaceMode: String(sub.workspaceMode || 'inherit'),
        worktreeBranch: String(sub.worktreeBranch || ''),
        worktreePath: String(sub.worktreePath || ''),
        nickname: String(sub.nickname || sub.role || '子智能体'),
        role: String(sub.nickname || sub.role || '子智能体'),
        agentType: String(sub.agentType || sub.mode || 'default'),
        source: String(sub.source || 'builtin'),
        sourceLabel: String(sub.sourceLabel || ''),
        mode: String(sub.agentType || sub.mode || 'default'),
        model: String(sub.model || ''),
        forkContext: Boolean(sub.forkContext),
        interactive: sub.interactive !== undefined ? Boolean(sub.interactive) : (String(sub.source || 'builtin') === 'builtin'),
        prompt: String(sub.prompt || ''),
        status: String(sub.status || (sub.kind === 'swarm' ? 'working' : 'running')),
        progress: '',
        text: '',
        error: '',
        durationMs: Number(sub.durationMs) || 0,
        toolCount: Number(sub.toolCount) || 0,
        turnCount: Number(sub.turnCount || sub.roundCount) || 1,
        artifacts: [],
        inputs: [],
        steps: [],
        stepIndex: new Map(),
      };
      subagentStates.set(id, cur);
      subagentOrder.push(id);
    }
    if (sub.runId) cur.runId = String(sub.runId);
    if (sub.kind) cur.kind = String(sub.kind);
    if (sub.rosterName) cur.rosterName = String(sub.rosterName);
    if (sub.workspaceMode) cur.workspaceMode = String(sub.workspaceMode);
    if (sub.worktreeBranch) cur.worktreeBranch = String(sub.worktreeBranch);
    if (sub.worktreePath) cur.worktreePath = String(sub.worktreePath);
    if (sub.parentCallId) cur.parentCallId = String(sub.parentCallId);
    if (sub.nickname || sub.role) {
      const nick = String(sub.nickname || sub.role);
      cur.nickname = nick;
      cur.role = nick;
    }
    if (sub.agentType) {
      cur.agentType = String(sub.agentType);
      cur.mode = cur.agentType;
    } else if (sub.mode) {
      cur.mode = String(sub.mode);
    }
    if (sub.source) cur.source = String(sub.source);
    if (sub.sourceLabel) cur.sourceLabel = String(sub.sourceLabel);
    if (sub.model) cur.model = String(sub.model);
    if (typeof sub.forkContext === 'boolean') cur.forkContext = sub.forkContext;
    if (typeof sub.interactive === 'boolean') cur.interactive = sub.interactive;
    if (sub.prompt && (!cur.prompt || sub.prompt.length >= cur.prompt.length)) cur.prompt = String(sub.prompt);
    if (Number.isFinite(Number(sub.durationMs)) && Number(sub.durationMs) > 0) cur.durationMs = Number(sub.durationMs);
    if (Number.isFinite(Number(sub.toolCount)) && Number(sub.toolCount) > cur.toolCount) cur.toolCount = Number(sub.toolCount);
    if (Number.isFinite(Number(sub.turnCount)) && Number(sub.turnCount) > cur.turnCount) cur.turnCount = Number(sub.turnCount);

    const phase = String(sub.phase || '');
    if (phase === 'started') {
      if (cur.status !== 'completed' && cur.status !== 'errored' && cur.status !== 'failed' && cur.status !== 'shutdown') cur.status = 'running';
    } else if (phase === 'input') {
      cur.status = 'running';
      cur.error = '';
      const msg = String(sub.inputMessage || sub.message || '').trim();
      if (msg) cur.inputs.push({ message: msg, fromUser: Boolean(sub.fromUser), turn: cur.turnCount });
    } else if (phase === 'progress') {
      if (sub.progress) cur.progress = String(sub.progress);
      if (cur.status !== 'completed' && cur.status !== 'errored' && cur.status !== 'failed' && cur.status !== 'shutdown') cur.status = 'running';
    } else if (phase === 'step' && sub.step && typeof sub.step === 'object') {
      const st = sub.step;
      const stepId = String(st.id || `step-${cur.steps.length + 1}`);
      const ex = cur.stepIndex.get(stepId);
      if (ex) {
        if (st.toolName) ex.toolName = String(st.toolName);
        if (st.actionCategory) ex.actionCategory = String(st.actionCategory);
        if (st.verb) ex.verb = String(st.verb);
        if (st.target) ex.target = String(st.target);
        if (st.status) ex.status = String(st.status);
        if (st.output) ex.output = String(st.output);
        if (typeof st.isError === 'boolean') ex.isError = st.isError;
      } else {
        const rec = {
          id: stepId,
          kind: String(st.kind || 'tool_start'),
          toolName: String(st.toolName || ''),
          actionCategory: String(st.actionCategory || 'tool'),
          verb: String(st.verb || '执行操作'),
          target: String(st.target || st.toolName || ''),
          status: String(st.status || (st.kind === 'tool_end' ? (st.isError ? 'failed' : 'completed') : 'running')),
          output: String(st.output || ''),
          isError: Boolean(st.isError),
        };
        cur.steps.push(rec);
        cur.stepIndex.set(stepId, rec);
        if (cur.steps.length > 120) {
          const dropped = cur.steps.shift();
          if (dropped) cur.stepIndex.delete(dropped.id);
        }
      }
      if (cur.steps.length > cur.toolCount) cur.toolCount = cur.steps.length;
    } else if (phase === 'completed') {
      cur.status = String(sub.status || (cur.kind === 'swarm' ? 'waiting' : 'completed'));
      if (sub.text) cur.text = String(sub.text);
      cur.error = '';
    } else if (phase === 'closed') {
      cur.status = String(sub.status || (cur.kind === 'swarm' ? 'killed' : 'shutdown'));
      cur.interactive = false;
    } else if (phase === 'failed') {
      cur.status = sub.status === 'cancelled' ? 'cancelled' : 'errored';
      if (sub.error) cur.error = String(sub.error);
      if (sub.text && !cur.text) cur.text = String(sub.text);
    } else if (sub.status) {
      cur.status = String(sub.status);
      if (cur.status === 'shutdown' || cur.status === 'killed') cur.interactive = false;
    }
    if (Array.isArray(sub.artifacts)) {
      for (const a of sub.artifacts) {
        const s = String(a || '').trim();
        if (s && !cur.artifacts.includes(s)) cur.artifacts.push(s);
      }
    }
    ensureRollup(ts).upsertSubagentCard(cur, targetId => dock?.openSubagents?.(targetId));
  };

  const accept = (event, { notifyTranslation = false } = {}) => {
    if (!Number.isSafeInteger(event.seq) || event.seq <= lastSeq) return false;
    changeTranscript(transcript, () => {
      lastSeq = event.seq;
      if (event.kind === 'think') {
        ensureRollup(event.ts).pushThinking(event.text);
      } else if (event.kind === 'status' || event.kind === 'process') {
        if (event.evidenceCallId && event.summarySource === 'cli') callId = event.evidenceCallId;
        if (event.text && !direct) ensureRollup(event.ts);
      } else if (event.kind === 'commentary') {
        ensureRollup(event.ts).pushCommentaryDelta(event.text);
      } else if (event.kind === 'project-instructions' && event.instructions) {
        ensureRollup(event.ts).showProjectInstructions(event.instructions);
      } else if (event.kind === 'broker-enriched' && event.broker) {
        direct = Boolean(event.broker.directDispatch); engine = event.broker.engineName || event.broker.engineId;
        if (!direct) ensureRollup(event.ts).renderBrokerEnrichment(event.broker);
      } else if (event.kind === 'subagent' && event.subagent) {
        recordSubagentEvent(event.subagent, event.ts);
      } else if (event.kind === 'cli-step' && event.step) {
        const rStream = ensureRollup(event.ts);
        const s = event.step;
        if (s.parentToolCallId || s.kind === 'subagent_event') {
          // 子 Agent 内部步骤与通知已归档到右侧「子任务」面板，不在主线对话流重复刷屏
        } else if (s.kind === 'thinking') {
          rStream.pushThinking(s.text);
        } else if (s.kind === 'commentary') {
          rStream.pushCommentaryDelta(s.text, direct);
        } else if (s.kind === 'tool_start' || s.kind === 'tool_end') {
          const stepStatus = s.kind === 'tool_start' ? 'running' : (s.isError ? 'failed' : 'completed');
          if (s.actionCategory === 'subagent') {
            // CLI 子 Agent 顶层调用已由标准化 subagent 卡片与子任务面板承载
          } else if (!recordWebTool(s.toolName, s.toolCallId, s.args, s.output, stepStatus, event.ts, false)) {
            rStream.upsertToolStep({
              name: s.toolName,
              callId: s.toolCallId,
              args: JSON.stringify({
                __actionCategory: s.actionCategory,
                __displayVerb: s.displayVerb,
                __displayTarget: s.displayTarget,
                raw: s.args || '',
              }),
              result: s.output || '',
              durationMs: s.durationMs || 0,
              status: stepStatus,
            }, event.taskId || run.id);
          }
          if (s.kind === 'tool_end' && !s.isError && s.actionCategory === 'edit') {
            scheduleLiveArtifactSync(event.taskId || run.id);
          }
          const devUrl = s.actionCategory === 'command' && (s.detectedDevUrl || detectLocalDevUrl(s.output));
          if (devUrl) announceDevUrl(devUrl);
        } else if (s.kind === 'result' && s.durationMs > 0) {
          rStream.setDurationMs(s.durationMs);
        }
      } else if (event.kind === 'choice-prompt' && event.choice) {
        sealRollup();
        timeline.append(createChoicePromptCard({
          question: event.choice.question,
          subtitle: event.choice.subtitle || '',
          multiSelect: Boolean(event.choice.multiSelect),
          options: event.choice.options,
          onSelect: value => onSelectChoice?.(value),
        }));
      } else if (event.kind === 'tool' && event.tool) {
        const t = event.tool;
        if (t.name === 'dispatch_native_cli' || t.name === 'ask_user_choice') {
          ensureRollup(event.ts);
        } else if ((t.name === 'subagent' || t.name === 'spawn_subagent' || t.name === 'spawn_agent') && t.callId && subagentParentCalls.has(t.callId)) {
          ensureRollup(event.ts);
        } else if (!recordWebTool(t.name, t.callId, t.args, t.result, t.status, event.ts, true)) {
          ensureRollup(event.ts).upsertToolStep(decorateToolForRollup(t), event.taskId || run.id);
          if (t.status === 'completed') {
            if (t.name === 'write_file' || t.name === 'edit_file') {
              scheduleLiveArtifactSync(event.taskId || run.id);
            }
            const devUrl = ['run_command','sandbox_exec','run_in_vm','host_exec'].includes(t.name) && detectLocalDevUrl(t.result);
            if (devUrl) announceDevUrl(devUrl);
          }
        }
      } else if (event.kind === 'browser-sync') {
        const key = event.callId ? 'native:' + event.callId : event.url;
        unpairedWebSyncs.set(key, (unpairedWebSyncs.get(key) || 0) + 1);
        ensureRollup(event.ts).recordWebQuery(event.url, openQueryUrl);
      } else if (event.kind === 'context-compaction') {
        const phaseLabel = {
          started: '正在自动精简早期上下文记录…',
          completed: event.modelCalls === 0 && event.prunedResults > 0 ? '已自动折叠超长工具输出' : '已自动摘要早期上下文，原始记录完整保留',
          failed: '上下文整理跳过',
          discarded: '需求更新，跳过旧上下文整理',
        }[event.phase];
        if (phaseLabel) {
          if (!compactionBanner) {
            compactionBanner = el('div', 'claude-system-divider');
            timeline.append(compactionBanner);
          }
          const tokenInfo = event.phase === 'completed' && Number.isSafeInteger(event.beforeTokens) && Number.isSafeInteger(event.afterTokens) && event.beforeTokens > event.afterTokens
            ? `（${event.beforeTokens.toLocaleString('zh-CN')} → ${event.afterTokens.toLocaleString('zh-CN')} tokens）`
            : '';
          compactionBanner.textContent = `${phaseLabel}${tokenInfo}`;
        }
      } else if (event.kind === 'input') {
        activeRollup?.finishTurn(event.ts);
        activeRollup = null;
        pendingWebTools.clear();
        unpairedWebSyncs.clear();
        answerBlock = null;
        compactionBanner = null;
        currentTurnStartIso = event.ts || new Date().toISOString();
        markErrorsStale(timeline);
        if (event.from === 'user') {
          const turn = el('div', 'bubble user claude-user-turn');
          renderWorkUserTurnContent(turn, event.text || '');
          decorateMessage(turn, event, { nameOf, onQuote });
          timeline.append(turn);
        } else if (event.text) {
          timeline.append(el('div', 'claude-system-divider', event.text));
        }
      } else if (event.kind === 'say') {
        if (event.from !== 'user' && String(event.text || '').trim()) {
          ensureRollup(event.ts).completeCommentaryBlock(event.text);
        }
      } else if (event.kind === 'plan' && event.dispatchPlan) {
        sealRollup(event.ts); appendAssistantTurn(event.text, event);
      } else if (event.kind === 'blueprint-started') {
        if (String(event.text || '').trim()) {
          ensureRollup(event.ts).completeCommentaryBlock(event.text);
        }
      } else if (event.kind === 'plan') {
        if (String(event.text || '').trim()) {
          ensureRollup(event.ts).completeCommentaryBlock(event.text);
        }
      } else if (event.kind === 'answer') {
        if (activeRollup) {
          if (event.ts) activeRollup.noteEventTime(event.ts);
          activeRollup.consumeTrailingAnswerPreview(event.text);
        }
        sealRollup(event.ts);
        if (String(event.text || '').trim()) {
          if (!answerBlock) {
            answerBlock = appendAssistantTurn(event.text, event);
          } else {
            const body = answerBlock.querySelector('.claude-assistant-body');
            if (body) { if (direct) body.textContent = event.text; else renderRichMessage(body, event.text); }
            decorateMessage(answerBlock, event, { nameOf, onQuote });
          }
        }
      } else if (event.kind === 'result' || event.kind === 'team-result') {
        const isTerminalFailure = event.kind === 'result'
          && event.status
          && event.status !== 'completed'
          && event.status !== 'partial';
        if (isTerminalFailure) {
          if (activeRollup && event.ts) activeRollup.noteEventTime(event.ts);
          sealRollup(event.ts);
          if (event.status !== 'cancelled' && String(event.text || '').trim()) {
            appendWorkErrorBanner(timeline, event.text, { status: event.status, onContinue });
          }
        } else {
          if (activeRollup) {
            if (event.ts) activeRollup.noteEventTime(event.ts);
            activeRollup.consumeTrailingAnswerPreview(event.text);
          }
          sealRollup(event.ts);
          if (String(event.text || '').trim()) {
            if (!answerBlock) {
              answerBlock = appendAssistantTurn(event.text, event);
            } else {
              const body = answerBlock.querySelector('.claude-assistant-body');
              if (body) { if (direct) body.textContent = event.text; else renderRichMessage(body, event.text); }
              decorateMessage(answerBlock, event, { nameOf, onQuote });
            }
          }
        }
        const eventSeq = event.sourceRef?.eventSeq;
        if (notifyTranslation) {
          const detail = isTerminalFailure && !isUnverifiedCompletion(event.text) && eventSeq && event.canExplainResult
            ? { run: run.id, id: 'event:' + eventSeq, eventSeq }
            : !isTerminalFailure && direct && callId && event.text ? { run: run.id, id: callId } : null;
          // A submission may return its terminal result before the companion has switched runs.
          if (detail) queueMicrotask(() => window.dispatchEvent(new CustomEvent('dimension:cli-reply-complete', { detail })));
        }
        if (event.kind === 'result') activeRollup?.finishTurn(event.ts);
        if (event.taskId || run.id) onArtifacts(event.taskId || run.id);
      } else if (event.kind === 'run-state') {
        if (event.ts && activeRollup) activeRollup.noteEventTime(event.ts);
        if (event.status === 'running') { answerBlock = null; callId = ''; direct = false; }
        update(event.status);
      } else if (event.kind === 'approval') {
        onApproval(event.botId);
      } else if (event.kind === 'error') {
        sealRollup();
        appendWorkErrorBanner(timeline, event.text, { status: event.status || 'failed', onContinue });
      }
    });
    return true;
  };

  // Render pre-existing snapshot answer/error when detailsLoaded is false
  if (run.detailsLoaded === false && (run.answer || run.error)) {
    if (run.error) appendWorkErrorBanner(timeline, run.error, { status: run.status, onContinue });
    else if (run.answer) answerBlock = appendAssistantTurn(run.answer, { text: run.answer, from: run.botId });
  }

  let deliveryKey = '';
  const renderArtifactChips = ({ files, changes }) => {
    const key = JSON.stringify([files, changes.length, run.workspace?.project, fallbackCwd]);
    if (deliveryKey !== key) {
      deliveryKey = key;
      renderDeliveryActions({ run, files, changes, artifactStrip, api, fallbackCwd });
    }
    return artifactStrip;
  };

  const presentApprovals = (rows, handlers = {}) => syncApprovalZone(
    approvalZone, rows, row => buildApprovalCard(row, { nameOf, handlers }),
  );

  update(status);

  return {
    root,
    accept,
    update: next => changeTranscript(transcript, () => update(next)),
    setTitle: text => {
      const nextRaw = String(text || '');
      if (nextRaw !== lastSoloTitle) {
        lastSoloTitle = nextRaw;
        renderWorkUserTurnContent(firstUserText, nextRaw);
      }
    },
    setTeam: () => {},
    setEmbedded: () => {},
    renderArtifactChips,
    presentApprovals,
    setConnected: val => { connected = val; update(status); },
    setHandoffAvailable: () => {},
    advanceCursor: seq => { if (Number.isSafeInteger(seq)) lastSeq = Math.max(lastSeq, seq); },
    getSubagents: () => subagentOrder.map(id => {
      const s = subagentStates.get(id);
      if (!s) return null;
      return {
        ...s,
        subagentId: s.id,
        steps: s.steps.map(st => ({ ...st })),
        artifacts: [...s.artifacts],
      };
    }).filter(Boolean),
    getSwarmBoard: () => ({ title: swarmBoardTitle, posts: swarmBoardPosts.map(p => ({ ...p })) }),
    dispose: () => {
      if (liveArtTimer) { clearTimeout(liveArtTimer); liveArtTimer = null; }
      viewAbort.abort();
    },
    get lastSeq() { return lastSeq; },
    get status() { return status; },
    get detailsLoaded() { return run.detailsLoaded !== false; },
  };
}

export function createWorkSessionUi({
  api,
  getTranscript,
  nameOf = id => id,
  avatarOf = () => '',
  groupMembersOf = () => [],
  getProjectCwd = () => '',
  onPickProjectCwd,
  dock,
  onBusy = () => {},
  onApproval = () => {},
  onDiscuss = () => {},
  onQuote = () => {},
  onChange = () => {},
  onThreadChanged = () => {},
}) {
  void groupMembersOf;
  void onPickProjectCwd;
  let scope = null; // { botId }
  let controller = null;
  let poll = undefined;
  let version = 0;
  let revealVersion = 0;
  let records = [];
  let rootViews = new Map();       // rootRunId -> SoloThreadView
  let streams = new Map();         // runId -> EventSource
  let loadingDetails = new Set();
  let deleted = new Set();
  let artifactMap = new Map();     // rootRunId -> { filesByTask: Map, changesByTask: Map }
  let focusedRootId = '';
  let newThreadMode = false;
  let handoffAvailable = false;
  let dismissHandoff = null;
  let refreshTask = null;
  let retrySubmission = null;
  let approvalRows = [];
  let approvalHandlers = {};

  const query = before => new URLSearchParams({
    botId: scope.botId,
    limit: '30',
    ...(before ? { before } : {}),
    cursors: JSON.stringify(Object.fromEntries(
      [...rootViews].map(([id, v]) => [id, v.lastSeq]),
    )),
  });

  const syncBusy = () => {
    // 只反映当前聚焦线程（根任务）是否在运行；其他线程在跑时不显示停止按钮，避免误停。
    const focused = !newThreadMode && focusedRootId ? records.find(r => r.id === focusedRootId) : null;
    if (focused && isActive(focused.status)) {
      onBusy(true, focused.id, focused.botId);
      return;
    }
    onBusy(false, null, null);
  };

  const syncConnection = ok => {
    connectionOk = ok;
    for (const view of rootViews.values()) view.setConnected(ok);
  };

  // P1：常驻轮询节流——后台跳过；连接正常且没有活动任务时降到 20s 一次。
  const POLL_BASE_MS = 4000;
  const POLL_IDLE_MS = 20000;
  let connectionOk = true;
  let lastRefreshAt = 0;
  const pollTick = () => {
    if (!scope || document.hidden) return;
    const hasActive = records.some(r => isActive(r.status)) || streams.size > 0;
    if (!hasActive && connectionOk && Date.now() - lastRefreshAt < POLL_IDLE_MS) return;
    void refresh();
  };

  const showNotice = (msg, level = 'error') => {
    if (!msg || isUnverifiedCompletion(msg)) return;
    // P1：优先走全局 toast（app.js 暴露），不再往 transcript 末尾塞红框。
    if (typeof window.__dimensionToast === 'function') {
      try {
        window.__dimensionToast(msg, { level });
        return;
      } catch {}
    }
    const transcript = getTranscript();
    if (!transcript) return;
    const banner = el('div', 'work-inline-error', msg);
    transcript.append(banner);
    setTimeout(() => { if (banner.isConnected) banner.remove(); }, 6000);
  };

  // Root views own document-level listeners; always dispose the one being replaced.
  const setRootView = (id, view) => {
    const prev = rootViews.get(id);
    if (prev && prev !== view) prev.dispose?.();
    rootViews.set(id, view);
  };
  const disposeAllRootViews = () => {
    for (const v of rootViews.values()) v.dispose?.();
  };

  // Handoff Package Export Dialog (kept 100% compatible with task_handoff backend)
  const showHandoff = id => {
    dismissHandoff?.();
    const record = records.find(row => row.id === id);
    if (!record) return;
    const previousFocus = document.activeElement;
    const dialog = el('dialog', 'work-model-dialog work-handoff-dialog');
    dialog.setAttribute('aria-label', '导出任务交接包');
    const head = el('header', '');
    head.append(el('h2', '', '导出对话交接包'));
    const closeBtn = el('button', 'work-action', '关闭'); closeBtn.type = 'button';
    head.append(closeBtn);
    const intro = el('p', '', '导出当前项目对话的要求、进度、步骤分工与最终结论，不含任何密钥或登录状态。');
    const choice = el('label', 'bot-archive-choice');
    const includeFiles = document.createElement('input');
    includeFiles.type = 'checkbox'; includeFiles.checked = true;
    const choiceText = el('span', 'bot-archive-choice-main');
    choiceText.append(el('strong', '', '附带成果文件'), el('small', '', '单文件最多 8 MiB，附件合计最多 16 MiB，完整交接包最多 24 MiB。'));
    choice.append(includeFiles, choiceText);
    const selection = el('p', 'wm-status', '正在统计附件…');
    selection.setAttribute('aria-live','polite');
    const status = el('p', 'wm-status'); status.hidden = true;
    status.setAttribute('role','status');
    const footer = el('footer', '');
    const cancel = el('button', 'work-action', '取消'); cancel.type = 'button';
    const download = el('button', 'work-action is-primary', '下载交接包'); download.type = 'button';
    footer.append(cancel, download);
    dialog.append(head, intro, choice, selection, status, footer);

    let disposed = false, reqCtrl = null;
    const preview = new AbortController();
    let files = null;
    const updateSelection = () => {
      if (!includeFiles.checked) { selection.textContent = '已选 0 个附件，仅导出任务资料。'; return; }
      if (!files) { selection.textContent = previewFailed ? '未取得附件统计，可重试导出。' : '正在统计附件…'; return; }
      const total = files.reduce((sum,f) => sum + Number(f.declaredBytes),0);
      const oversize = files.filter(f => Number(f.declaredBytes) > 8 * 1024 * 1024);
      const missing = files.filter(f => !f.availableAtSnapshot);
      const size = total < 1024 ? total + ' B' : total < 1048576 ? (total / 1024).toFixed(1) + ' KiB' : (total / 1048576).toFixed(2) + ' MiB';
      const parts = [`已选 ${files.length} 个附件，共 ${size}。`];
      if (oversize.length) parts.push('超过单文件上限：' + oversize.map(f=>f.name).join('、') + '。');
      if (total > 16 * 1048576) parts.push('附件合计超过 16 MiB。');
      if (missing.length) parts.push('文件缺失：' + missing.map(f=>f.name).join('、') + '。');
      selection.textContent = parts.join(' ');
    };
    let previewFailed = false;
    includeFiles.onchange = updateSelection;
    const requestPackage = (include,signal) => fetch(`/api/dimension/work/runs/${encodeURIComponent(id)}/handoff`, {
      method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json', Accept:'application/json'},
      body:JSON.stringify({includeFiles:include}), signal
    });
    requestPackage(false,preview.signal).then(async res => {
      if (!res.ok) throw new Error();
      const meta = await res.json();
      files = meta.artifacts.filter(f=>f.reason !== 'protected-runtime-or-account-material');
    }).catch(()=>{ previewFailed = true; }).finally(()=>{ if (!disposed) updateSelection(); });
    const dismiss = () => {
      if (disposed) return;
      disposed = true; preview.abort(); reqCtrl?.abort();
      if (dialog.open) dialog.close();
      dialog.remove();
      if (dismissHandoff === dismiss) dismissHandoff = null;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
    dismissHandoff = dismiss;
    closeBtn.onclick = dismiss; cancel.onclick = dismiss;
    dialog.addEventListener('cancel', e => { e.preventDefault(); dismiss(); });

    download.onclick = async () => {
      if (reqCtrl || disposed) return;
      reqCtrl = new AbortController();
      download.disabled = true; includeFiles.disabled = true;
      download.textContent = '正在导出…'; status.hidden = true;
      try {
        const res = await requestPackage(includeFiles.checked, reqCtrl.signal);
        if (!res.ok) {
          const detail = await res.json().catch(()=>({}));
          const reasons = {
            handoff_file_too_large:'单个附件超过 8 MiB，可取消附带文件后导出。',
            handoff_attachment_limit:'附件合计超过 16 MiB，可取消附带文件后导出。',
            handoff_package_limit:'完整交接包超过 24 MiB，请减少导出内容。',
            handoff_item_limit:'成果或子任务数量超过导出上限。',
            handoff_text_limit:'任务文本超过导出上限。',
            handoff_redaction_limit:'任务内容超过脱敏处理上限。',
            handoff_file_missing:'成果文件缺失，可取消附带文件后导出。',
            handoff_file_changed:'成果文件在导出时发生变化，请重试。'
          };
          throw new Error(reasons[detail.error] || `导出失败（HTTP ${res.status}），请稍后重试。`);
        }
        const filename = /filename="(dimension-task-[a-f0-9]{16}\.json)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `dimension-task-${id.slice(0, 8)}.json`;
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = filename;
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        dismiss();
      } catch (err) {
        if (!disposed && err.name !== 'AbortError') {
          status.textContent = err.message || '导出失败'; status.hidden = false;
        }
      } finally {
        reqCtrl = null;
        if (!disposed) { download.disabled = false; includeFiles.disabled = false; download.textContent = '下载交接包'; }
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  };

  // Sync artifacts, checkpoints & 0.4.2 file-changes into both inline chips and the right-side Work Dock
  const checkpointRequests = new Map();
  const taskRequests = new Map();
  const paintArtifacts = rootId => {
    if (rootId === focusedRootId && !newThreadMode) syncFocusedArtifactsToUi(rootId);
  };

  const refreshCheckpoints = (rootId, bucket) => {
    if (checkpointRequests.has(rootId)) return checkpointRequests.get(rootId);
    const request = api(`/api/dimension/work/runs/${encodeURIComponent(rootId)}/checkpoints`)
      .then(data => {
        if (!Array.isArray(data?.checkpoints)) throw new Error('检查点响应无效');
        bucket.checkpoints = data.checkpoints;
        bucket.errors.delete('checkpoints');
      }).catch(() => bucket.errors.set('checkpoints', '检查点'))
      .finally(() => {
        if (checkpointRequests.get(rootId) === request) checkpointRequests.delete(rootId);
        if (artifactMap.get(rootId) === bucket) paintArtifacts(rootId);
      });
    checkpointRequests.set(rootId, request);
    return request;
  };

  const loadArtifactsForTask = async (taskId) => {
    const { rootOf } = workTaskGroups(records);
    const rootId = rootOf.get(taskId) || taskId;
    if (!artifactMap.has(rootId)) {
      artifactMap.set(rootId, { filesByTask: new Map(), changesByTask: new Map(), sandboxByTask: new Map(), checkpoints: [], errors: new Map() });
    }
    const bucket = artifactMap.get(rootId);
    const token = Symbol();
    taskRequests.set(taskId, token);
    const checkpointsReady = refreshCheckpoints(rootId, bucket);
    const id = encodeURIComponent(taskId);
    const [files, changes, sandbox] = await Promise.allSettled([
      api(`/api/dimension/work/tasks/${id}/artifacts`),
      api(`/api/dimension/work/runs/${id}/file-changes`),
      api(`/api/dimension/work/runs/${id}/sandbox-diff`),
    ]);
    if (!scope || artifactMap.get(rootId) !== bucket || taskRequests.get(taskId) !== token) return;
    taskRequests.delete(taskId);
    const ownerName = '';
    const received = (result, valid, label) => {
      const key = `${taskId}:${label}`;
      if (result.status === 'fulfilled' && valid) {
        bucket.errors.delete(key);
        return true;
      }
      bucket.errors.set(key, label);
      return false;
    };
    if (received(files, Array.isArray(files.value?.files), '文件')) {
      bucket.filesByTask.set(taskId, files.value.files.map(f => ({ ...f, ownerName })));
    }
    if (received(changes, Array.isArray(changes.value?.changes), '变更')) {
      bucket.changesByTask.set(taskId, changes.value.changes);
    }
    const info = sandbox.value;
    if (received(sandbox, info && (info.checkout === null || Array.isArray(info.diff?.changes)), '工作区差异')) {
      if (info.checkout && info.diff?.changes?.length) {
        bucket.sandboxByTask.set(taskId, { taskId, ownerName, checkout: info.checkout, diff: info.diff });
      } else bucket.sandboxByTask.delete(taskId);
    }
    paintArtifacts(rootId);
    await checkpointsReady;
  };

  const buildOverviewPayload = rootId => {
    const { groups } = workTaskGroups(records);
    const grp = groups.find(g => g.root.id === rootId);
    const rootRec = grp?.root || records.find(r => r.id === rootId);
    if (!rootRec) return { steps: [], uploads: [] };

    // 1. Uploads: Workspace folder + Reference images
    const uploads = [];
    const proj = rootRec.workspace?.project || getProjectCwd?.() || '';
    const isManaged = !proj || String(proj).startsWith('\\\\') || String(proj).includes('/var/lib/dimension/managed');
    if (!isManaged) {
      const folderName = String(proj).replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || proj;
      uploads.push({ kind: 'folder', name: folderName, fullPath: proj });
    } else {
      uploads.push({ kind: 'folder', name: 'Windows 原生默认工作区', fullPath: '' });
    }

    const seenImgs = new Set();
    const scanImgs = txt => {
      const s = String(txt || '');
      let m;
      CHAT_IMG_TAG_RE.lastIndex = 0;
      while ((m = CHAT_IMG_TAG_RE.exec(s)) !== null) {
        if (!seenImgs.has(m[1])) {
          seenImgs.add(m[1]);
          uploads.push({
            kind: 'image',
            name: `参考图片 ${seenImgs.size}`,
            ext: 'PNG',
            imageUrl: `/api/dimension/chat/images/${encodeURIComponent(m[1])}`,
          });
        }
      }
    };
    scanImgs(rootRec.text);
    for (const ev of rootRec.events || []) {
      if (ev.kind === 'input' && ev.from === 'user') scanImgs(ev.text);
    }

    // 2. Progress Steps: Prefer structured todo_write if available, else synthesize clean milestones
    let explicitTodos = null;
    const allRuns = grp ? grp.runs : [rootRec];
    for (const r of allRuns) {
      for (const ev of r.events || []) {
        if (ev.kind === 'tool' && ev.tool?.name === 'todo_write' && ev.tool.status === 'completed' && ev.tool.args) {
          try {
            const parsed = typeof ev.tool.args === 'string' ? JSON.parse(ev.tool.args) : ev.tool.args;
            if (Array.isArray(parsed?.todos) && parsed.todos.length) {
              explicitTodos = parsed.todos.map(t => ({
                label: String(t.content || t.title || t.text || '').trim(),
                status: t.status === 'in_progress' ? 'running' : (t.status === 'completed' ? 'completed' : 'pending'),
              })).filter(t => t.label);
            }
          } catch {}
        }
      }
    }

    const steps = [];
    const byCall = new Map();
    function addStep(label, status, key) {
      if (key && byCall.has(key)) {
        byCall.get(key).status = status;
        return;
      }
      const step = {label, status};
      steps.push(step);
      if (key) byCall.set(key, step);
    }
    const settledStatus = (status, runStatus) =>
      status === 'running' && !isActive(runStatus) ? 'unconfirmed' : status;

    for (const r of allRuns) {
      for (const ev of r.events || []) {
        if (ev.kind === 'cli-step' && ev.step) {
          const s = ev.step;
          if (!['tool_start','tool_end'].includes(s.kind) || !['edit','command'].includes(s.actionCategory)) continue;
          const st = s.kind === 'tool_start' ? 'running' : s.isError || s.exitCode > 0 ? 'failed' : 'completed';
          const label = s.displayTarget || s.displayVerb || (s.actionCategory === 'edit' ? '编辑文件' : '执行命令');
          const key = s.toolCallId && JSON.stringify([r.id,'cli',s.toolCallId]);
          if (s.kind === 'tool_start') byCall.delete(key);
          addStep(label, settledStatus(st, r.status), key);
        } else if (ev.kind === 'tool' && ev.tool) {
          const t = ev.tool;
          const labels = {
            write_file: '写入',
            edit_file: '编辑',
            run_command: '执行命令',
            sandbox_exec: '执行命令',
            run_in_vm: '执行命令',
            verify_file: '核验文件',
            win_host_inspect: '本机诊断',
            browser_navigate: '打开网页',
            browser_read: '读取网页',
            browser_click: '点击元素',
            browser_type: '输入文本',
            browser_screenshot: '网页截图',
            browser_close: '关闭网页',
          };
          if (!Object.hasOwn(labels,t.name)) continue;
          const target = summarizeToolTarget(t.name,t.args);
          const key = t.callId && JSON.stringify([r.id,'tool',t.callId]);
          if (t.status === 'running') byCall.delete(key);
          addStep([labels[t.name],target].filter(Boolean).join(' '), settledStatus(t.status || 'unconfirmed',r.status), key);
        }
      }
    }
    if (explicitTodos) {
      const todos = explicitTodos.map(t => ({...t,status:settledStatus(t.status,rootRec.status)}));
      return {steps:[...todos,...steps], uploads};
    }
    return {steps, uploads};
  };

  const syncOverviewToDock = (rootId, { autoReveal = false } = {}) => {
    if (!rootId || rootId !== focusedRootId || newThreadMode) return;
    const { steps, uploads } = buildOverviewPayload(rootId);
    dock?.updateOverview?.({ runId: rootId, steps, uploads, autoReveal });
  };

  const syncFocusedArtifactsToUi = (rootId, { autoReveal = false } = {}) => {
    const view = rootViews.get(rootId);
    const bucket = artifactMap.get(rootId);
    const allFiles = bucket ? [...bucket.filesByTask.values()].flat() : [];
    const seenUrls = new Set();
    const dedupedFiles = allFiles.filter(f => {
      if (!f?.url || seenUrls.has(f.url)) return false;
      seenUrls.add(f.url);
      return true;
    });
    const allChanges = bucket ? [...bucket.changesByTask.values()].flat() : [];
    const allSandbox = bucket?.sandboxByTask ? [...bucket.sandboxByTask.values()] : [];
    const checkpoints = bucket?.checkpoints || [];
    syncOverviewToDock(rootId, { autoReveal: false });
    const overviewActions = view?.renderArtifactChips({ files: dedupedFiles, changes: allChanges, sandboxCheckouts: allSandbox, checkpoints });
    const failed = [...new Set(bucket?.errors?.values() || [])];
    const warning = failed.length ? `${failed.join('、')}刷新失败，可重试。` : '';
    dock?.updateArtifacts({ runId: rootId, overviewActions, warning, files: dedupedFiles, changes: allChanges, sandboxCheckouts: allSandbox, checkpoints, autoReveal });
  };

  // 空白新建会话页：极简居中单行 7 时段大字问候（零 Logo、零副标、零冗余徽章与提示卡片）
  const renderNewThreadWelcome = () => {
    const transcript = getTranscript();
    if (!transcript || !scope) return;
    transcript.replaceChildren();
    const box = el('section', 'work-new-thread-stage is-claude-welcome');
    const title = el('h2', 'work-new-title', getWorkGreeting());
    box.append(title);
    transcript.append(box);
  };

  async function loadDetails(id) {
    if (!scope || loadingDetails.has(id)) return;
    if (!rootViews.has(id)) return;
    const existing = rootViews.get(id);
    if (!existing || existing.detailsLoaded) return;
    const ticket = version;
    loadingDetails.add(id);
    try {
      const record = await api(`/api/dimension/work/runs/${encodeURIComponent(id)}?view=1`, { signal: controller.signal });
      if (ticket !== version) return;
      if (record?.groupId || record?.legacyGroupReadOnly) return;
      records = records.map(r => r.id === id ? record : r);
      const fresh = makeRootView(record);
      for (const ev of record.events || []) fresh.accept(ev);
      fresh.advanceCursor(record.lastSeq);
      fresh.update(record.status);
      setRootView(id, fresh);
      if (id === focusedRootId && !newThreadMode) {
        const b = fresh.getSwarmBoard?.() || { title: '', posts: [] };
        dock?.setSubagents?.(fresh.getSubagents?.() || [], { runId: id, board: b.posts, boardTitle: b.title });
      }
      streams.get(id)?.close();
      streams.delete(id);
      connectStream(record);
      syncStage();
      if (record.artifacts?.length) void loadArtifactsForTask(id);
    } catch (err) {
      if (ticket === version) showNotice(err.message || '加载详细记录失败');
    } finally {
      if (ticket === version) loadingDetails.delete(id);
    }
  }

  const makeRootView = record => createClaudeSoloThreadView(record, {
    api,
    transcript: getTranscript(),
    nameOf,
    avatarOf,
    onArtifacts: taskId => void loadArtifactsForTask(taskId),
    onApproval,
    onDetails: loadDetails,
    onQuote: quote => { if (rootViews.get(record.id)?.root.isConnected) onQuote(quote); },
    onSelectChoice: val => {
      const text = Array.isArray(val) ? val.filter(Boolean).join('、') : String(val || '').trim();
      if (text) void submit(text);
    },
    // 「继续任务」：聚焦到该线程后，走与 composer 发送消息相同的 submit()；
    // 线程已结束时 submit 会自动走 /resume。
    onContinue: async text => {
      if (!scope) throw new Error('工作视图尚未就绪');
      if (newThreadMode || focusedRootId !== record.id) {
        newThreadMode = false;
        focusedRootId = record.id;
      }
      try {
        return await submit(text || WORK_CONTINUE_TEXT);
      } catch (err) {
        showNotice(err?.message || '继续任务失败，请稍后重试', 'error');
        throw err;
      }
    },
    showNotice,
    dock,
    fallbackCwd: getProjectCwd?.() || '',
  });

  const handleAction = async (actionName, id) => {
    const ticket = version;
    try {
      if (actionName === 'handoff') {
        showHandoff(id);
        return;
      }
      await api(`/api/dimension/work/runs/${encodeURIComponent(id)}/${actionName}`, { method: 'POST', body: '{}' });
      if (ticket === version) await refresh();
    } catch (err) {
      if (ticket === version) showNotice(err.message);
    }
  };

  const connectStream = record => {
    if (!isActive(record.status) || streams.has(record.id)) return;
    const ticket = version;
    const view = rootViews.get(record.id);
    if (!view) return;
    const es = new EventSource(`/api/dimension/work/runs/${encodeURIComponent(record.id)}/events?after=${view.lastSeq}`);
    streams.set(record.id, es);
    es.onmessage = msg => {
      if (ticket !== version || streams.get(record.id) !== es) return;
      try {
        const ev = JSON.parse(msg.data);
        consumeEvent(record, ev);
        syncConnection(true);
      } catch {}
    };
    es.onerror = () => {
      if (ticket === version && streams.get(record.id) === es) syncConnection(false);
    };
    es.onopen = () => {
      if (ticket === version && streams.get(record.id) === es) syncConnection(true);
    };
  };

  const STAGE_SYNC_IMMEDIATE = new Set(['run-state', 'team', 'result', 'team-result', 'answer', 'input', 'approval', 'error', 'choice-prompt', 'browser-sync', 'subagent']);
  const STAGE_SYNC_MIN_GAP_MS = 150;
  let stageSyncRaf = 0;
  let stageSyncTimer = 0;
  let lastStageSyncAt = 0;

  const consumeEvent = (record, event) => {
    if (event.kind === 'deleted') {
      removeRunIds([record.id]);
      onChange();
      return;
    }
    const view = rootViews.get(record.id);
    if (!view?.accept(event, { notifyTranslation: true })) return;
    if (event.kind === 'blueprint-started' && event.canvasId && event.canvasRunId) {
      void dock?.attachCanvasRun?.(event.canvasId, event.canvasRunId, { reveal: true });
    }
    if (event.kind === 'subagent' && event.subagent && record.id === focusedRootId && !newThreadMode) {
      const ph = event.subagent.phase;
      dock?.upsertSubagentEvent?.(event.subagent, { autoReveal: ph === 'started' || ph === 'board' });
    }
    if (event.kind === 'browser-sync' && event.url) {
      dock?.syncAgentBrowser?.({
        url: event.url,
        title: event.title || '',
        sessionId: event.sessionId || '',
        autoReveal: true,
      });
    } else if (event.kind === 'tool' && event.tool?.status === 'completed' && String(event.tool?.name || '').split('__').pop().toLowerCase() === 'browser_navigate') {
      try {
        const res = typeof event.tool.result === 'string' ? JSON.parse(event.tool.result) : (event.tool.result || {});
        const args = typeof event.tool.args === 'string' ? JSON.parse(event.tool.args) : (event.tool.args || {});
        const navUrl = res?.url || args?.url || '';
        if (navUrl) dock?.syncAgentBrowser?.({
          url: navUrl, title: res?.title || '', sessionId: event.tool.browserSessionId || '', autoReveal: true,
        });
      } catch {}
    } else if (event.kind === 'cli-step' && event.step?.kind === 'tool_end' && !event.step.isError && String(event.step.toolName || '').split('__').pop().toLowerCase() === 'browser_navigate') {
      try {
        const res = typeof event.step.output === 'string' ? JSON.parse(event.step.output) : (event.step.output || {});
        const args = typeof event.step.args === 'string' ? JSON.parse(event.step.args) : (event.step.args || {});
        const navUrl = res?.url || args?.url || '';
        if (navUrl) dock?.syncAgentBrowser?.({
          url: navUrl, title: res?.title || '', sessionId: res?.sessionId || '', autoReveal: true,
        });
      } catch {}
    }
    record = records.find(r => r.id === record.id) || record;
    if (!Array.isArray(record.events)) record.events = [];
    if (['project-instructions', 'broker-enriched', 'cli-step', 'tool', 'input', 'run-state', 'blueprint-started', 'browser-sync', 'subagent'].includes(event.kind)) {
      if (event.kind !== 'subagent' || event.subagent?.phase !== 'progress') {
        record.events.push(event);
        if (record.events.length > 220) record.events.splice(0, record.events.length - 220);
      }
    }

    if (['run-state', 'team', 'result', 'team-result', 'answer', 'input'].includes(event.kind)) {
      onChange();
    }
    if (event.kind === 'run-state') {
      record.status = event.status;
      const cur = records.find(r => r.id === record.id);
      if (cur) cur.status = event.status;
      syncBusy();
      if (!isActive(event.status)) {
        streams.get(record.id)?.close();
        streams.delete(record.id);
        void refresh();
      }
    }
    if (event.kind === 'team') {
      record.assignments = event.assignments;
      const cur = records.find(r => r.id === record.id);
      if (cur) cur.assignments = event.assignments;
    }
    // P1：关键事件立即同步；thinking / commentary / tool 增量等按帧合并（≥150ms 一次）。
    // 事件本身已由 view.accept() 实时渲染，这里只决定 syncStage 的时机。
    requestStageSync(STAGE_SYNC_IMMEDIATE.has(event.kind));
  };

  function requestStageSync(immediate = false) {
    if (immediate) {
      syncStage();
      return;
    }
    if (stageSyncRaf || stageSyncTimer) return;
    const schedule = () => {
      stageSyncRaf = requestAnimationFrame(() => {
        stageSyncRaf = 0;
        syncStage();
      });
    };
    const wait = STAGE_SYNC_MIN_GAP_MS - (performance.now() - lastStageSyncAt);
    if (wait > 0) {
      stageSyncTimer = setTimeout(() => {
        stageSyncTimer = 0;
        schedule();
      }, wait);
    } else {
      schedule();
    }
  }

  function cancelPendingStageSync() {
    if (stageSyncRaf) { cancelAnimationFrame(stageSyncRaf); stageSyncRaf = 0; }
    if (stageSyncTimer) { clearTimeout(stageSyncTimer); stageSyncTimer = 0; }
  }

  async function executeBlueprintForRun(record, canvasId, text = '按当前蓝图开始执行') {
    const ticket = version;
    const saved = await dock?.ensureCanvasSaved?.(canvasId);
    if (saved === false) return false;
    const result = await api(`/api/dimension/work/runs/${encodeURIComponent(record.id)}/execute-blueprint`, {
      method: 'POST',
      body: JSON.stringify({
        canvasId,
        text,
        requestId: `exec-bp:${record.id}:${record.attempt}:${crypto.randomUUID().slice(0, 8)}`,
      }),
    });
    if (ticket === version && result?.run) {
      dock?.setCanvasWorkLink?.({
        workRunId: record.id,
        groupId: '',
        groupMemberIds: [],
        canvasId,
        readyToStart: false,
        executing: true,
      });
      merge({ runs: [result.run] });
    }
    return true;
  }

  async function convertRunToBlueprint(record) {
    const ticket = version;
    const result = await api(`/api/dimension/work/runs/${encodeURIComponent(record.id)}/to-blueprint`, {
      method: 'POST',
      body: '{}',
    });
    if (ticket !== version) return null;
    if (result?.run) merge({ runs: [result.run] });
    const cid = result?.graph?.id || result?.run?.routePlan?.blueprintCanvasId;
    if (cid) {
      const updated = records.find(r => r.id === record.id) || result.run || record;
      await dock?.openCanvasGraph?.(cid, {
        workRunId: updated.id,
        groupId: '',
        groupMemberIds: [],
        canvasId: cid,
        readyToStart: updated.planPhase === 'ready' && updated.status === 'completed',
        executing: false,
        onExecute: id => executeBlueprintForRun(updated, id),
      });
    }
    return cid || null;
  }

  async function applyBlueprintPreset(recordOrId, preset) {
    const ticket = version;
    const rec = typeof recordOrId === 'string'
      ? (records.find(r => r.id === recordOrId) || { id: recordOrId })
      : recordOrId;
    if (!rec?.id) return null;
    try {
      const result = await api(`/api/dimension/work/runs/${encodeURIComponent(rec.id)}/blueprint-preset`, {
        method: 'POST',
        body: JSON.stringify({ preset }),
      });
      if (ticket !== version) return null;
      if (result?.run) merge({ runs: [result.run] });
      const cid = result?.graph?.id || result?.run?.routePlan?.blueprintCanvasId;
      if (cid) {
        const updated = records.find(r => r.id === rec.id) || result.run || rec;
        try { await dock?.refreshCanvasLibrary?.(); } catch {}
        await dock?.openCanvasGraph?.(cid, {
          workRunId: updated.id,
          groupId: '',
          groupMemberIds: [],
          canvasId: cid,
          readyToStart: updated.planPhase === 'ready' && ['completed', 'interrupted'].includes(updated.status),
          executing: false,
          onExecute: id => executeBlueprintForRun(updated, id),
        });
        const meta = SOLO_BLUEPRINT_PRESETS.find(p => p.id === preset);
        showNotice(`已套用「${meta?.title || preset}」蓝图预设并在右侧打开画布`, 'info');
      }
      return cid || null;
    } catch (err) {
      if (ticket === version) showNotice(err?.message || '应用单人蓝图预设失败');
      return null;
    }
  }

  function buildPreflightPanel(record, pf, { showSwitchButtons = false, onSwitch } = {}) {
    if (!pf || typeof pf !== 'object') return null;
    const ws = pf.workstation || {};
    const rec = pf.reception || {};
    const ex = pf.executor || {};
    const caps = pf.capabilities || {};
    const blockers = Array.isArray(pf.blockers) ? pf.blockers : [];
    const missing = Array.isArray(pf.missingCapabilities) ? pf.missingCapabilities : [];
    // 彻底移除所有 WSL 沙盒切换按钮（wsl_sandbox）
    const rawSwitchOpts = Array.isArray(pf.switchOptions) ? pf.switchOptions : [];
    const switchOpts = rawSwitchOpts.filter(opt => {
      const oid = String(opt?.id || '').toLowerCase();
      return oid && oid !== 'wsl_sandbox' && !oid.includes('wsl') && !oid.includes('sandbox');
    });
    const waitingSwitch = record.status === 'blocked' || record.planPhase === 'waiting_workspace_switch';
    const sandboxRemoved = pf.sandboxRemoved !== false;

    const card = el('div', `work-preflight-card${waitingSwitch || blockers.length ? ' is-blocked' : ''}`);

    const head = el('div', 'work-preflight-head');
    const titleWrap = el('div', 'work-preflight-title');
    const pfBadge = el('span', `work-preflight-badge${waitingSwitch ? ' is-warn' : ''}`);
    pfBadge.append(workIconNode(waitingSwitch ? 'pause' : 'search', 'ui-icon-wrap', 12), el('span', '', waitingSwitch ? '等待切换工作区' : '开工前能力检查'));
    titleWrap.append(
      pfBadge,
      el('strong', 'work-preflight-ws', ws.label || 'Windows 原生工作区')
    );
    if (sandboxRemoved) {
      titleWrap.append(el('span', 'work-preflight-native-pill', 'Windows 原生工作区'));
    }
    if (ws.locked) {
      titleWrap.append(el('span', 'work-preflight-lock', '已锁定目标'));
    }
    head.append(titleWrap);
    card.append(head);

    const grid = el('div', 'work-preflight-grid');
    const addMeta = (k, v) => {
      if (!v) return;
      const row = el('div', 'work-preflight-row');
      row.append(el('span', 'work-preflight-key', k), el('span', 'work-preflight-val', v));
      grid.append(row);
    };
    addMeta('工作目录', ws.workspacePath || '');
    addMeta('模型', rec.model || rec.label || '');
    addMeta('执行引擎', `${ex.engineName || '内置受控工具'}${ex.model ? ` · ${ex.model}` : ''}`);
    addMeta('权限边界', ex.boundaryLabel || '');
    card.append(grid);

    const capRow = el('div', 'work-preflight-caps');
    const addCap = (label, state, titleText = '') => {
      const chip = el('span', `work-preflight-cap is-${state}`, label);
      if (titleText) chip.title = titleText;
      capRow.append(chip);
    };

    // 1. 高亮 Windows 原生工作区
    if (sandboxRemoved) {
      addCap('Windows 原生工作区 · 已就绪', 'highlight', '全 Windows 原生执行引擎，直接读写项目目录与运行工具');
    }

    // 2. 高亮内置 WebView2 浏览器引擎
    const browserEngine = caps.nativeBrowserEngine || {};
    const browserAvail = Boolean(browserEngine.available);
    const browserVer = String(browserEngine.runtimeVersion || '').trim();
    addCap(
      browserAvail
        ? `内置 WebView2 浏览器引擎${browserVer ? ` (${browserVer})` : ''} · 已就绪`
        : '内置 WebView2 浏览器引擎 · 未就绪',
      browserAvail ? 'highlight' : 'warn',
      browserEngine.label || '内置 WebView2 浏览器引擎（支持网页访问、DOM 读取、交互与截图）'
    );

    // 3. 高亮 Windows 只读诊断探针
    const winInspect = caps.windowsReadOnlyInspect || {};
    addCap(
      `Windows 只读诊断探针 · ${winInspect.available ? '已就绪' : '未启用'}`,
      winInspect.available ? 'highlight' : 'off',
      winInspect.label || 'Windows 本机只读诊断探针（版本/进程/端口/代理/脱敏日志）'
    );

    const projRw = caps.projectReadWrite || {};
    if (projRw.enforced) {
      addCap('项目内读写 · 已就绪', 'ok');
    } else if (projRw.available) {
      addCap('本机工作区读写 · 已就绪', 'ok');
    } else {
      addCap('项目内读写 · 未启用', 'off');
    }

    const mcp = caps.softwareMcp || {};
    const mcpServers = Array.isArray(mcp.servers) ? mcp.servers : [];
    addCap(
      mcp.available && mcpServers.length ? `软件 MCP: ${mcpServers.slice(0, 3).join(', ')}` : '软件 MCP: 未检测到',
      mcp.available ? 'ok' : 'muted'
    );

    const gui = caps.windowsGuiControl || {};
    addCap(`Windows GUI 控制 · ${gui.available ? '已就绪' : '未启用（无法代点按钮）'}`, gui.available ? 'ok' : 'warn');

    card.append(capRow);

    if (blockers.length) {
      const blkBox = el('div', 'work-preflight-alert is-blocker');
      blkBox.append(workIconNode('alert', 'ui-icon-wrap', 13), el('span', '', blockers.join('；')));
      card.append(blkBox);
    } else if (missing.length) {
      const missBox = el('div', 'work-preflight-alert is-note');
      missBox.append(workIconNode('info', 'ui-icon-wrap', 13), el('span', '', `缺失能力：${missing[0]}`));
      card.append(missBox);
    }

    if (showSwitchButtons && switchOpts.length && typeof onSwitch === 'function') {
      const swRow = el('div', 'work-preflight-switches');
      swRow.append(el('span', 'work-preflight-switch-label', '切换工作区：'));
      for (const opt of switchOpts) {
        const btn = el('button', 'claude-bar-btn work-preflight-switch-btn', opt.label || opt.id);
        btn.type = 'button';
        btn.dataset.workspaceTarget = opt.id;
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await onSwitch(opt.id);
          } catch (err) {
            btn.disabled = false;
            showNotice(err?.message || '切换工作区失败');
          }
        };
        swRow.append(btn);
      }
      card.append(swRow);
    }
    return card;
  }

  async function switchWorkspaceForRun(record, target) {
    const ticket = version;
    const result = await api(`/api/dimension/work/runs/${encodeURIComponent(record.id)}/workspace-switch`, {
      method: 'POST',
      body: JSON.stringify({ target }),
    });
    if (ticket === version && result?.run) {
      merge({ runs: [result.run] });
      showNotice('已切换工作区并重新校验能力，可确认后开工');
    }
  }

  function syncPlanButton(view, record) {
    let holder = view.root.querySelector('[data-action="work-plan-actions"]');
    const legacyBtn = view.root.querySelector('[data-action="approve-work-plan"]');
    const isBlockedState = record.status === 'blocked' || record.planPhase === 'waiting_workspace_switch' || record.planPhase === 'blocked';
    const isReadyState = ['completed', 'interrupted'].includes(record.status) && record.planPhase === 'ready';
    if (!isReadyState && !isBlockedState) {
      holder?.remove();
      legacyBtn?.remove();
      return;
    }
    const rp = record.routePlan || {};
    const pf = record.preflight || rp.preflight || null;
    const bpId = String(rp.blueprintCanvasId || '').trim();
    const attempt = String(record.attempt);
    const wsKey = `${pf?.workstation?.kind || ''}:${pf?.workstation?.workspacePath || ''}:${pf?.executor?.engineId || ''}:${pf?.executor?.carrier || ''}:${record.status}:${record.planPhase}`;
    const sig = `${attempt}:${bpId}:${rp.blueprintNodeCount || 0}:${rp.blueprintEdgeCount || 0}:${wsKey}`;
    if (holder?.dataset.planSig === sig) return;
    holder?.remove();
    legacyBtn?.remove();

    if (isBlockedState) {
      holder = el('div', 'work-blocked-plan-wrap');
      holder.dataset.action = 'work-plan-actions';
      holder.dataset.planSig = sig;
      const pfNode = buildPreflightPanel(record, pf, {
        showSwitchButtons: true,
        onSwitch: target => switchWorkspaceForRun(record, target),
      });
      if (pfNode) holder.append(pfNode);
      view.root.querySelector('.claude-timeline')?.after(holder);
      return;
    }

    const makeLinkCtx = () => ({
      workRunId: record.id,
      groupId: '',
      groupMemberIds: [],
      canvasId: bpId,
      readyToStart: true,
      executing: false,
      onExecute: id => executeBlueprintForRun(record, id),
    });

    if (bpId) {
      // Single-user Blueprint Plan Card
      holder = el('div', 'work-blueprint-plan-card');
      holder.dataset.action = 'work-plan-actions';
      holder.dataset.planSig = sig;

      const head = el('div', 'work-bp-head');
      const titleRow = el('div', 'work-bp-title-row');
      const bpBadge = el('span', 'work-bp-badge');
      bpBadge.append(workIconNode('blueprint', 'ui-icon-wrap', 12), el('span', '', '协同蓝图已绘就'));
      titleRow.append(
        bpBadge,
        el('strong', 'work-bp-name', rp.blueprintName || 'DimensionImage 协同蓝图')
      );
      const stats = el('span', 'work-bp-stats',
        `${rp.blueprintNodeCount || 0} 个步骤 · ${rp.blueprintEdgeCount || 0} 条连线`);
      head.append(titleRow, stats);

      const desc = el('p', 'work-bp-desc',
        '已在右侧「蓝图」排好节点、模型与流向；你可以直接拖拽连线、更换任意节点的模型/CLI，开工时以蓝图最新保存为准。');

      const chips = el('div', 'work-bp-chips');
      const nodes = Array.isArray(rp.blueprintNodes) ? rp.blueprintNodes : [];
      for (const nd of nodes.slice(0, 8)) {
        const chip = el('span', 'work-bp-chip');
        const isPureModel = nd.botMode === 'none' || (!nd.botName && !nd.botId);
        const actor = isPureModel ? `模型直驱 · ${nd.title || nd.id}` : (nd.botName || nd.title || nd.id);
        const mdl = nd.engineKind === 'cli'
          ? `CLI:${nd.cliEngineId || 'auto'} / ${nd.model || '由 CLI 选择'}`
          : (nd.model || (isPureModel ? '纯模型直驱' : ''));
        chip.textContent = mdl ? `${actor} · ${mdl}` : actor;
        chips.append(chip);
      }

      const actions = el('div', 'work-bp-actions');
      const editBtn = el('button', 'claude-bar-btn work-bp-edit-btn', '调整蓝图');
      editBtn.type = 'button';
      editBtn.dataset.action = 'open-work-blueprint';
      editBtn.onclick = () => void dock?.openCanvasGraph?.(bpId, makeLinkCtx());

      const startBtn = el('button', 'claude-bar-btn is-accent work-bp-start-btn', record.status === 'interrupted' ? '确认后重跑蓝图' : '按当前蓝图开始');
      startBtn.type = 'button';
      startBtn.dataset.action = 'approve-work-blueprint';
      startBtn.onclick = async () => {
        startBtn.disabled = true;
        try {
          await executeBlueprintForRun(record, bpId);
        } catch (error) {
          startBtn.disabled = false;
          showNotice(error.message || '按蓝图开工失败，请检查蓝图结构后重试');
          void refresh();
        }
      };

      actions.append(startBtn, editBtn);
      holder.append(head, desc);
      const pfNode = buildPreflightPanel(record, pf, {
        showSwitchButtons: false,
      });
      if (pfNode) holder.append(pfNode);
      if (chips.childElementCount) holder.append(chips);
      holder.append(actions);
      view.root.querySelector('.claude-timeline')?.after(holder);
      requestAnimationFrame(() => {
        const sc = getTranscript();
        if (sc) sc.scrollTop = sc.scrollHeight;
      });
      return;
    }

    // Solo Work default plan bar: Preflight Card + "按此计划开始" + optional "自由编辑蓝图画布"
    holder = el('div', 'work-plan-stack');
    holder.dataset.action = 'work-plan-actions';
    holder.dataset.planSig = sig;

    const pfNode = buildPreflightPanel(record, pf, {
      showSwitchButtons: true,
      onSwitch: target => switchWorkspaceForRun(record, target),
    });
    if (pfNode) holder.append(pfNode);

    const btnRow = el('div', 'work-plan-btn-row');
    const button = el('button', 'claude-bar-btn is-accent', '按此计划开始');
    button.type = 'button';
    button.dataset.action = 'approve-work-plan';
    button.dataset.planAttempt = attempt;
    button.disabled = Boolean(pf?.needsWorkspaceSwitch);
    button.onclick = async () => {
      button.disabled = true;
      const ticket = version;
      const submittedAt = Date.now();
      try {
        const result = await api(`/api/dimension/work/runs/${encodeURIComponent(record.id)}/resume`, {
          method: 'POST',
          body: JSON.stringify({text:'按此计划开始', planAttempt:attempt, requestId:`approve-plan:${record.id}:${attempt}`}),
        });
        if (ticket === version) {
          window.dispatchEvent(new CustomEvent('dimension:work-task-started', { detail: { submittedAt } }));
          merge({runs:[result.run]});
        }
      } catch (error) {
        if (ticket === version) {
          button.disabled = false;
          showNotice(error.message || '确认失败，请重新查看计划');
          void refresh();
        }
      }
    };

    const toBpBtn = el('button', 'claude-bar-btn');
    toBpBtn.type = 'button';
    toBpBtn.append(workIconNode('edit', 'ui-icon-wrap', 12), el('span', '', '自由编辑蓝图画布'));
    toBpBtn.dataset.action = 'convert-plan-blueprint';
    toBpBtn.onclick = async () => {
      toBpBtn.disabled = true;
      try {
        await convertRunToBlueprint(record);
      } catch (error) {
        toBpBtn.disabled = false;
        showNotice(error.message || '转换为蓝图失败');
      }
    };

    btnRow.append(button, toBpBtn);
    holder.append(btnRow);

    // 单人「蓝图模型拓展」快捷预设卡：3 套开箱即用多模型协同拓扑
    const presetPanel = el('div', 'work-plan-preset-panel');
    const presetHead = el('div', 'work-plan-preset-head');
    const presetBadge = el('span', 'work-plan-preset-badge');
    presetBadge.append(workIconNode('blueprint', 'ui-icon-wrap', 12), el('span', '', '蓝图拓展'));
    presetHead.append(
      presetBadge,
      el('span', 'work-plan-preset-tip', '一键套用单人多模型协同拓扑，自动切开右侧蓝图画布')
    );
    const presetGrid = el('div', 'work-plan-preset-grid');
    for (const preset of SOLO_BLUEPRINT_PRESETS) {
      const pBtn = el('button', 'work-plan-preset-card');
      pBtn.type = 'button';
      pBtn.dataset.blueprintPreset = preset.id;
      const pTitle = el('span', 'work-plan-preset-title');
      pTitle.append(workIconNode(preset.icon, 'ui-icon-wrap', 13), el('span', '', preset.title));
      pBtn.append(
        pTitle,
        el('span', 'work-plan-preset-desc', preset.desc)
      );
      pBtn.onclick = async () => {
        presetGrid.querySelectorAll('button').forEach(b => { b.disabled = true; });
        try {
          await applyBlueprintPreset(record, preset.id);
        } finally {
          presetGrid.querySelectorAll('button').forEach(b => { b.disabled = false; });
        }
      };
      presetGrid.append(pBtn);
    }
    presetPanel.append(presetHead, presetGrid);
    holder.append(presetPanel);

    view.root.querySelector('.claude-timeline')?.after(holder);
  }

  function syncStage() {
    cancelPendingStageSync();
    lastStageSyncAt = performance.now();
    const transcript = getTranscript();
    if (!transcript || !scope) return;

    const { groups } = workTaskGroups(records);

    // Ensure views exist for all known root solo records
    for (const group of groups) {
      const rootRec = group.root;
      if (!rootViews.has(rootRec.id)) {
        const v = makeRootView(rootRec);
        for (const ev of rootRec.events || []) v.accept(ev);
        v.advanceCursor(rootRec.lastSeq);
        v.update(rootRec.status);
        rootViews.set(rootRec.id, v);
        if (rootRec.artifacts?.length) void loadArtifactsForTask(rootRec.id);
      }
      for (const childRec of group.runs) {
        if (childRec.id === rootRec.id) continue;
        if (childRec.artifacts?.length && !artifactMap.get(rootRec.id)?.filesByTask.has(childRec.id)) {
          void loadArtifactsForTask(childRec.id);
        }
      }

      const rootView = rootViews.get(rootRec.id);
      if (rootView) syncPlanButton(rootView, rootRec);
    }

    if (newThreadMode) {
      if (!transcript.querySelector('.work-new-thread-stage')) {
        renderNewThreadWelcome();
      }
      presentPending();
      return;
    }

    // Pick focused root thread if unset or invalid
    if (!focusedRootId || !rootViews.has(focusedRootId)) {
      const sortedRoots = [...groups.map(g => g.root)].sort((a, b) =>
        String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
      );
      const runningOne = sortedRoots.find(r => isActive(r.status));
      const target = runningOne || sortedRoots[0] || null;
      if (!target) {
        newThreadMode = true;
        renderNewThreadWelcome();
        onThreadChanged?.({ runId: '', isNewThread: true });
        return;
      }
      focusedRootId = target.id;
      const rootView = rootViews.get(focusedRootId);
      if (rootView && !rootView.detailsLoaded) void loadDetails(focusedRootId);
      onThreadChanged?.({ runId: focusedRootId, isNewThread: false });
      syncBusy();
    }

    const activeView = rootViews.get(focusedRootId);
    if (activeView && activeView.root.parentNode !== transcript) {
      transcript.replaceChildren(activeView.root);
      syncFocusedArtifactsToUi(focusedRootId, { autoReveal: false });
      const b = activeView.getSwarmBoard?.() || { title: '', posts: [] };
      dock?.setSubagents?.(activeView.getSubagents?.() || [], { runId: focusedRootId, board: b.posts, boardTitle: b.title });
      if (!activeView.detailsLoaded) void loadDetails(focusedRootId);
    }

    presentPending();
    if (focusedRootId && !newThreadMode) {
      const rootRec = records.find(r => r.id === focusedRootId);
      syncOverviewToDock(focusedRootId, { autoReveal: Boolean(rootRec && isActive(rootRec.status)) });
    }
  }

  const merge = (data, submittedCursors = null) => {
    for (const id of data.deletedIds || []) removeRunIds([id]);
    const incoming = (data.runs || []).filter(rec => {
      if (!rec || deleted.has(rec.id)) return false;
      // 彻底取消群聊 Work 模式：忽略任何带 groupId 的历史记录
      if (rec.groupId || rec.legacyGroupReadOnly) return false;
      // 忽略尚未产生任何提问或过程记录的空壳占位会话
      const hasContent = Boolean(
        String(rec.text || '').trim()
        || String(rec.answer || '').trim()
        || String(rec.error || '').trim()
        || (Array.isArray(rec.events) && rec.events.length > 0)
        || (Array.isArray(rec.artifacts) && rec.artifacts.length > 0)
        || isActive(rec.status)
      );
      if (!hasContent) return false;
      const existing = rootViews.get(rec.id);
      if (rec.detailsLoaded && existing && !existing.detailsLoaded) return true;
      return !existing || rec.lastSeq >= existing.lastSeq;
    });

    const combined = new Map(records.map(r => [r.id, r]));
    for (const r of incoming) {
      const prior = combined.get(r.id);
      if (!prior?.events?.length) { combined.set(r.id, r); continue; }
      // Session refreshes send only the events after the view cursor.
      const events = new Map(prior.events.map(ev => [ev.seq, ev]));
      for (const ev of r.events || []) events.set(ev.seq, ev);
      combined.set(r.id, { ...r, events: [...events.values()].sort((a, b) => a.seq - b.seq).slice(-160) });
    }
    records = [...combined.values()].sort((a, b) =>
      String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    );

    const { rootOf } = workTaskGroups(records);
    for (const rec of incoming) {
      const isRoot = rootOf.get(rec.id) === rec.id;
      if (isRoot) {
        let v = rootViews.get(rec.id);
        const previousCursor = submittedCursors ? Number(submittedCursors[rec.id] || 0) : v?.lastSeq;
        const hydratingFullDetails = Boolean(rec.detailsLoaded && v && !v.detailsLoaded);
        if (!v || hydratingFullDetails) {
          if (hydratingFullDetails) {
            streams.get(rec.id)?.close();
            streams.delete(rec.id);
          }
          v = makeRootView(rec);
          setRootView(rec.id, v);
        }
        v.setTitle(rec.text);
        for (const ev of rec.events || []) {
          v.accept(ev, { notifyTranslation: previousCursor !== undefined && ev.seq > previousCursor });
        }
        v.advanceCursor(rec.lastSeq);
        v.update(rec.status);
        if (isActive(rec.status)) connectStream(rec);
        else { streams.get(rec.id)?.close(); streams.delete(rec.id); }
      }
      if (rec.artifacts?.length && !artifactMap.get(rootOf.get(rec.id) || rec.id)?.filesByTask.has(rec.id)) {
        void loadArtifactsForTask(rec.id);
      }
    }

    syncStage();
    syncBusy();
  };

  function refresh() {
    if (!scope) return Promise.resolve();
    if (refreshTask) return refreshTask;
    const ticket = version;
    lastRefreshAt = Date.now();
    refreshTask = (async () => {
      try {
        const data = await api(`/api/dimension/work/sessions?${query()}`, { signal: controller.signal });
        if (ticket === version) {
          merge(data);
          syncConnection(true);
        }
      } catch {
        if (ticket === version) syncConnection(false);
      } finally {
        if (ticket === version) refreshTask = null;
      }
    })();
    return refreshTask;
  }

  function presentPending(rows, handlers) {
    if (rows !== undefined) {
      approvalRows = rows || [];
      approvalHandlers = handlers || {};
    }
    if (!scope || !focusedRootId || newThreadMode) { hideApprovalPill(); return false; }
    const view = rootViews.get(focusedRootId);
    if (!view?.presentApprovals) { hideApprovalPill(); return false; }
    const { groups } = workTaskGroups(records);
    const curGroup = groups.find(g => g.root.id === focusedRootId);
    const relatedRunIds = new Set(curGroup ? curGroup.runs.map(r => r.id) : [focusedRootId]);
    const matched = approvalRows.filter(row => {
      if (row.runId) return relatedRunIds.has(row.runId);
      return row.botId === scope.botId;
    });
    const presented = view.presentApprovals(matched, approvalHandlers) === true || matched.length === 0;
    updateApprovalPill();
    return presented;
  }

  // ===== P1：待审批浮动胶囊 =====
  let approvalPill = null;
  let approvalPillArmed = false;
  let approvalPillScrollSignal = null;
  let approvalPillRaf = 0;
  const seenApprovalIds = new Set();

  const pendingApprovalCards = () => {
    if (!scope || newThreadMode || !focusedRootId) return [];
    const view = rootViews.get(focusedRootId);
    if (!view?.root?.isConnected) return [];
    return [...view.root.querySelectorAll('.claude-approval-card:not([data-decided="1"])')];
  };

  const approvalCardInView = (card, tr) => {
    const a = card.getBoundingClientRect();
    const b = tr.getBoundingClientRect();
    return a.bottom > b.top + 8 && a.top < b.bottom - 8;
  };

  function hideApprovalPill() {
    if (approvalPill) approvalPill.hidden = true;
  }

  const ensureApprovalPill = tr => {
    if (!approvalPill) {
      approvalPill = el('div', 'work-approval-pill-dock');
      const btn = el('button', 'work-approval-pill');
      btn.type = 'button';
      btn.setAttribute('aria-live', 'polite');
      btn.onclick = () => {
        const first = pendingApprovalCards()[0];
        approvalPillArmed = false;
        hideApprovalPill();
        first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      };
      approvalPill.append(btn);
    }
    // 粘在 transcript 末尾（sticky bottom），自然位于 composer 上方。
    if (approvalPill.parentNode !== tr || tr.lastElementChild !== approvalPill) tr.append(approvalPill);
    return approvalPill;
  };

  const bindApprovalPillScroll = tr => {
    const signal = controller?.signal;
    if (!signal || approvalPillScrollSignal === signal) return;
    approvalPillScrollSignal = signal;
    tr.addEventListener('scroll', () => {
      if (approvalPillRaf || !approvalPill || approvalPill.hidden) return;
      approvalPillRaf = requestAnimationFrame(() => {
        approvalPillRaf = 0;
        updateApprovalPill();
      });
    }, { passive: true, signal });
  };

  function updateApprovalPill() {
    const tr = getTranscript();
    if (!tr || !scope) { hideApprovalPill(); return; }
    bindApprovalPillScroll(tr);
    const cards = pendingApprovalCards();
    let arrived = false;
    for (const card of cards) {
      const id = card.dataset.approvalId || '';
      if (id && !seenApprovalIds.has(id)) { seenApprovalIds.add(id); arrived = true; }
    }
    if (!cards.length || cards.some(card => approvalCardInView(card, tr))) {
      approvalPillArmed = false;
      hideApprovalPill();
      return;
    }
    if (arrived) approvalPillArmed = true;
    if (!approvalPillArmed) { hideApprovalPill(); return; }
    const pill = ensureApprovalPill(tr);
    pill.firstElementChild.innerHTML = `${workSvgIcon('alert', 13)}<span>${cards.length} 项待你批准</span>`;
    pill.hidden = false;
  }

  function removeRunIds(ids) {
    for (const id of ids || []) {
      deleted.add(id);
      streams.get(id)?.close();
      streams.delete(id);
      rootViews.get(id)?.dispose?.();
      rootViews.get(id)?.root.remove();
      rootViews.delete(id);
      artifactMap.delete(id);
    }
    records = records.filter(r => !deleted.has(r.id));
    if (focusedRootId && deleted.has(focusedRootId)) {
      focusedRootId = '';
      dock?.clear();
      syncStage();
    }
    syncBusy();
  }

  function startNewThread() {
    if (!scope) return;
    newThreadMode = true;
    focusedRootId = '';
    dock?.clear();
    renderNewThreadWelcome();
    onThreadChanged?.({ runId: '', isNewThread: true });
    syncBusy();
    document.getElementById('composerInput')?.focus();
  }

  async function reveal(id) {
    if (!scope || !id) throw new Error('请先打开对应的工作会话');
    const ticket = version, focusTicket = ++revealVersion, loaded = new Map();
    const current = () => ticket === version && focusTicket === revealVersion;
    const inScope = rec => !rec.groupId && !rec.legacyGroupReadOnly && rec.botId === scope.botId;

    const loadOne = async runId => {
      if (loaded.has(runId)) return loaded.get(runId);
      const rec = await api(`/api/dimension/work/runs/${encodeURIComponent(runId)}?view=1`, { signal: controller.signal });
      if (!current()) return null;
      if (!rec || rec.id !== runId || rec.deleted || deleted.has(runId)) throw new Error('该对话已删除或不可用');
      if (!inScope(rec)) throw new Error('该对话不可在当前单人工作区打开');
      loaded.set(runId, rec);
      return rec;
    };

    // P1：transcript 为空时显示轻量占位，加载完（或失败）移除。
    const trForPlaceholder = getTranscript();
    let loadingPlaceholder = null;
    if (trForPlaceholder && !trForPlaceholder.querySelector('.claude-thread-stage, .work-new-thread-stage')
      && !trForPlaceholder.textContent.trim()) {
      loadingPlaceholder = el('div', 'work-reveal-loading', '正在载入工作记录…');
      loadingPlaceholder.setAttribute('role', 'status');
      trForPlaceholder.append(loadingPlaceholder);
    }
    const dropPlaceholder = () => { loadingPlaceholder?.remove(); loadingPlaceholder = null; };

    try {
      let rec = await loadOne(id);
      if (!current()) return null;
      const chain = new Set();
      // 父链天然是串行依赖（要先知道 parentRunId）。
      while (rec?.parentRunId && !chain.has(rec.id)) {
        chain.add(rec.id);
        rec = await loadOne(rec.parentRunId);
        if (!current()) return null;
      }
      // 子任务按层并行拉取。
      let frontier = [...loaded.values()];
      while (frontier.length) {
        const pending = new Set();
        for (const parent of frontier) {
          for (const job of parent.assignments || []) {
            if (job.runId && !loaded.has(job.runId)) pending.add(job.runId);
          }
        }
        if (!pending.size) break;
        const children = await Promise.all([...pending].map(childId => loadOne(childId)));
        if (!current()) return null;
        frontier = children.filter(Boolean);
      }
      if (!current()) return null;
    } finally {
      dropPlaceholder();
    }

    newThreadMode = false;
    dock?.clear();
    merge({ runs: [...loaded.values()] });
    const rootId = workTaskGroups(records).rootOf.get(id) || id;
    focusedRootId = rootId;
    syncStage();
    syncBusy();
    const targetNode = rootViews.get(rootId)?.root;
    if (targetNode?.isConnected) {
      const tr = getTranscript();
      targetNode.focus({ preventScroll: true });
      // P1：有待审批卡片 → 定位到第一张；否则滚到底部看最新结果。
      const firstApproval = targetNode.querySelector('.claude-approval-card');
      if (firstApproval) {
        firstApproval.scrollIntoView({ block: 'center' });
      } else if (tr) {
        tr.scrollTop = tr.scrollHeight;
        // 富文本 / 图片可能在下一帧才撑开高度，再补一次。
        requestAnimationFrame(() => {
          if (tr.isConnected && targetNode.isConnected) tr.scrollTop = tr.scrollHeight;
        });
      }
    }
    for (const r of loaded.values()) {
      if (r.artifacts?.length) void loadArtifactsForTask(r.id);
    }
    onThreadChanged?.({ runId: rootId, isNewThread: false });
    return { runId: id, rootRunId: rootId };
  }

  const close = () => {
    dismissHandoff?.();
    cancelPendingStageSync();
    hideApprovalPill();
    dock?.clear();
    controller?.abort();
    loadingDetails.clear();
    deleted.clear();
    artifactMap.clear();
    checkpointRequests.clear();
    taskRequests.clear();
    focusedRootId = '';
    newThreadMode = false;
    version++;
    revealVersion++;
    scope = null;
    clearInterval(poll);
    poll = undefined;
    for (const s of streams.values()) s.close();
    streams.clear();
    disposeAllRootViews();
    rootViews.clear();
    records = [];
    refreshTask = null;
    const bar = document.getElementById('workSessionBar');
    if (bar) { bar.replaceChildren(); bar.hidden = true; }
    onBusy(false);
  };

  const open = async next => {
    close();
    scope = { botId: next.botId };
    controller = new AbortController();
    const ticket = version;
    newThreadMode = Boolean(next.newThread);
    focusedRootId = next.focusRunId || '';

    const bar = document.getElementById('workSessionBar');
    if (bar) { bar.replaceChildren(); bar.hidden = true; }

    if (newThreadMode) {
      renderNewThreadWelcome();
      onThreadChanged?.({ runId: '', isNewThread: true });
    } else if (!next.focusRunId) {
      const tr = getTranscript();
      if (tr && !tr.querySelector('.claude-thread-stage, .work-new-thread-stage')) {
        renderNewThreadWelcome();
      }
    }

    const data = await api(`/api/dimension/work/sessions?${query()}`, { signal: controller.signal });
    if (ticket !== version) return null;
    merge(data);
    poll = setInterval(pollTick, POLL_BASE_MS);
    // 切回前台时立刻补一次刷新（后台期间 pollTick 会跳过）。
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && ticket === version) void refresh();
    }, { signal: controller.signal });
    if (next.focusRunId) {
      await reveal(next.focusRunId);
    }
    return data;
  };

  const submit = async (text, quote) => {
    if (!scope) throw new Error('工作视图尚未就绪，请稍后重试');
    const ticket = version;
    const focusedRec = !newThreadMode && focusedRootId ? records.find(r => r.id === focusedRootId) : null;

    // Intelligent continuous routing:
    // - New thread mode or no focused thread -> POST /work/runs with deliveryMode: 'queue' (creates a fresh root thread!)
    // - Focused thread is currently running/queued/waiting -> POST /work/runs with deliveryMode: 'steer' (steers active run!)
    // - Focused thread is finished (completed/partial/failed/cancelled/interrupted) -> POST /work/runs/:id/resume (continues same thread!)
    const isContinuingFinished = Boolean(focusedRec && !isActive(focusedRec.status));
    const isSteeringActive = Boolean(focusedRec && isActive(focusedRec.status));
    const deliveryMode = isSteeringActive ? 'steer' : 'queue';

    const key = JSON.stringify({ scope, target: focusedRec?.id || 'new', text, quote: quote || null });
    const requestId = retrySubmission?.key === key ? retrySubmission.id : crypto.randomUUID();
    retrySubmission = { key, id: requestId };
    const cursors = Object.fromEntries([...rootViews].map(([id, v]) => [id, v.lastSeq]));

    const endpoint = isContinuingFinished
      ? `/api/dimension/work/runs/${encodeURIComponent(focusedRec.id)}/resume`
      : '/api/dimension/work/runs';

    const submittedAt = Date.now();
    const result = await api(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        ...scope,
        text,
        quote,
        deliveryMode,
        requestId,
        cursors,
      }),
    });

    if (retrySubmission?.id === requestId) retrySubmission = null;
    if (result.mode === 'discuss') {
      if (ticket === version) await onDiscuss(text, quote);
      return result;
    }

    if (ticket === version) {
      const run = result.run || result;
      if (run.id) {
        newThreadMode = false;
        focusedRootId = run.parentRunId || run.id;
        window.dispatchEvent(new CustomEvent('dimension:work-task-started', { detail: { submittedAt } }));
        merge({ runs: [run] }, cursors);
        onThreadChanged?.({ runId: focusedRootId, isNewThread: false, created: !focusedRec });
      } else {
        void refresh();
      }
      onChange();
    }
    return result;
  };

  return {
    open,
    close,
    submit,
    refresh,
    reveal,
    presentPending,
    removeRunIds,
    startNewThread,
    openHandoff: id => showHandoff(id || focusedRootId),
    applyBlueprintPreset: (preset, id) => applyBlueprintPreset(id || focusedRootId, preset),
    convertToBlueprint: id => {
      const target = records.find(r => r.id === (id || focusedRootId));
      return target ? convertRunToBlueprint(target) : Promise.resolve(null);
    },
    currentRunId: () => (newThreadMode ? '' : focusedRootId),
    isNewThread: () => newThreadMode,
    reloadArtifacts: targetId => {
      const id = targetId || focusedRootId;
      if (!id) return;
      const { groups } = workTaskGroups(records);
      const grp = groups.find(g => g.root.id === id);
      if (grp) {
        for (const r of grp.runs) void loadArtifactsForTask(r.id);
      } else {
        void loadArtifactsForTask(id);
      }
    },
    refreshRoundtableSeats: () => {},
    setHandoffAvailable: val => {
      handoffAvailable = val === true;
      if (!handoffAvailable) dismissHandoff?.();
      for (const v of rootViews.values()) v.setHandoffAvailable(handoffAvailable);
    },
    stop: () => {
      // 只停止当前聚焦的线程；聚焦线程不在运行时不做任何取消，避免误停其他任务。
      if (newThreadMode || !focusedRootId) return;
      const target = records.find(r => r.id === focusedRootId && isActive(r.status));
      if (target) return handleAction('cancel', target.id);
    },
  };
}
