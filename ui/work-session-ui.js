import { workWelcome } from './anime-fx.js';
// DimensionAgent Work Session Controller:
// - Pure Solo Work: Focused continuous thread + inline tool rollup + right-side Artifacts & Diff dock + Blueprint presets.
import { changeTranscript, mountWorkTranscript, saveWorkReadingPosition } from './transcript-scroll.js';
import { decorateMessage, copyMessageText, messageActionNotice } from './message-context-ui.js';
import { workTaskGroups, classifyWorkError } from './work-task-groups.js';
import { createChangeDiff } from './change-diff-ui.js';
import { renderRichMessage } from './markdown-lite.js';
import { createWorkPresenter, wantsOriginal } from './work-reading-text.js';
import { svgIcon, iconNode } from './ui-icons.js';
import { collectWorkOperations, interruptedWriteFiles, retainWorkEvents, workToolsUnavailable } from './work-operation-receipts.js';
import { mergeMemberStep, subagentNeedsReview, createWorkRollupStream, createChoicePromptCard } from './work-rollup-stream.js';
import { parseWorkAttachments, workUserText } from './work-attachment-drafts.js';
import { downloadWorkArtifact, saveArtifactBlob } from './work-artifact-download.js';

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
  swarm: '鼠族协作',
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
  apply_patch: '应用补丁',
  verify_file: '核验生成文件',
  host_exec: '执行命令',
  exec_command: '启动命令',
  write_stdin: '继续命令',
  view_image: '查看图片',
  read_document: '查看文档',
  work_project_checks: '项目检查',
  browser_preview: '预览本地网页',
  work_more_tools: '展开可用工具',
  web_fetch: '抓取网页资料',
  todo_write: '更新步骤计划',
  update_plan: '更新任务计划',
  work_save_progress: '保存任务进度',
  work_read_progress: '取回任务进度',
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

const isActive = status => ['queued', 'planning', 'running', 'waiting', 'waiting-approval', 'stopping'].includes(status);

const el = (tag, className = '', text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const WORK_CONTINUE_TEXT = '请继续完成刚才的任务';
const WORK_VERIFY_TEXT = '请按原要求继续，并核验结果。先查清已有成果，只补齐缺少的步骤。';

function isUnverifiedCompletion(text) {
  return /^unverified_text_completion(?:\s*:|$)/.test(String(text || '').trim());
}

function appendWorkErrorBanner(timeline, rawText, options) {
  if (!isUnverifiedCompletion(rawText)) timeline.append(buildWorkErrorBanner(rawText, options));
}

// Show the actionable outcome of this attempt. Earlier outcomes live in the overview.
// Never turn provider response text or an older handoff into current task facts.
function ratkinBlockDetails(members, blocked) {
  const reasons = new Map([
    ['http_402', '计费受限（HTTP 402），请检查余额或计费权限'],
    ['http_401', '认证失败（HTTP 401），请检查接口凭据'],
    ['http_403', '访问被拒绝（HTTP 403），请检查模型权限'],
    ['http_404', '未找到接口或模型（HTTP 404），请检查地址和模型名称'],
    ['http_429', '请求受限（HTTP 429），请稍后重试'],
    ['cli_eligibility', '当前地区无法使用 Antigravity'],
    ['output_limit', '达到输出长度上限，请分段续做'],
    ['context_limit', '超出上下文上限，请精简输入或换用更长上下文的模型'],
    ['invalid_tool', '未能生成有效的工具调用，请核对缺失步骤'],
    ['timeout', '等待模型响应超时，请先核对已有结果'],
    ['transport', '与模型的连接中断，请检查网络和已有结果'],
    ['not_sent', '模型请求未发出，请检查连接'],
  ]);
  const lines = [];
  for (const [code, reason] of reasons) {
    const count = members.filter(m => m.failureCode === code).length;
    if (count) lines.push((count === blocked ? '' : count + ' 名成员') + reason + '。');
  }
  const showPool = lines.length > 0;
  const written = members.filter(m => m.memberActivity === 'wrote');
  const wrote = written.length;
  const uncertain = members.some(m => m.memberActivity === 'possible_effect');
  if (wrote) {
    const names = written.slice(0, 3).map(m => String(m.name || '').replace(/\s+/g, ' ').slice(0, 36)).filter(Boolean);
    const who = names.length ? '（' + names.join('、') + (wrote > 3 ? '等' : '') + '）' : '';
    lines.push(wrote + ' 名受阻成员已有写入记录' + who + '，续做前请先核对改动。');
  }
  if (uncertain) lines.push('有命令或编辑操作需要核对，请勿重复执行。');
  if (members.length === blocked && members.every(m => m.memberActivity === 'no_tool'))
    lines.push('受阻成员本轮均未调用工具。');
  return { lines, showPool };
}

function repairReviewDraft(request, error) {
  const match=/^missing_requested_artifact: verification does not cover (.+)$/u.exec(String(error||'').trim());
  const list=/^【补做可写文件】(.+)$/m.exec(request);
  if (!match || !list || !/^【仅新建】/m.test(request)) return '';
  try {
    const allowed=JSON.parse(list[1]);
    const missing=match[1].startsWith('[') ? JSON.parse(match[1]) : [match[1]];
    if (!Array.isArray(allowed) || !Array.isArray(missing) || !missing.length || missing.length>16 ||
        !missing.every(name=>typeof name==='string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,110}\.[a-zA-Z0-9]{1,12}$/u.test(name)
          && allowed.some(a=>typeof a==='string' && a.toLowerCase()===name.toLowerCase()))) return '';
    return '【补做可写文件】[]\n本轮只读核对上次未通过验收的文件：'+JSON.stringify(missing)+
      '。用 read_file 检查当前内容，对照原分工逐项说明是否符合要求。保留所有原件，缺少文件或无法确认时明确列出，不要修改或重新派发。';
  } catch { return ''; }
}

function buildWorkErrorBanner(rawText, { interruptedRun, errorAttempt, reviewDraft = '', reviewPending = false, status = 'failed', fallback = '任务执行中断或出错', editDenied = false, onContinue, restoreRequest, ratkin = false } = {}) {
  const raw = String(rawText || '').trim() || fallback;
  const info = ratkin ? { message: raw } : classifyWorkError(raw, status, editDenied);
  if (reviewPending) {
    info.message += ' 只读核对不会替换文件，也不会把外部文件算作本轮交付。请对照核对结果，说明要保留的文件或另存位置。';
  }
  if (reviewDraft) info.message += ' 本轮只允许新建。同名文件可能已由其他人提交，请先核对内容，避免覆盖。';
  const box = el('div', `work-inline-error is-rich${status === 'blocked' ? ' is-blocked' : ''}`);
  box.setAttribute('role', 'alert');
  const head = el('div', 'work-error-head');
  head.append(workIconNode(status === 'blocked' ? 'pause' : 'alert', 'work-error-icon', 14), el('span', 'work-error-msg', info.message));
  box.append(head);
  if ((status === 'interrupted' || status==='failed' || info.offerModelSwitch) && interruptedRun?.events?.length &&
      (errorAttempt == null || errorAttempt === interruptedRun.attempt)) {
    const steps=collectWorkOperations([interruptedRun]);
    const written=interruptedWriteFiles(interruptedRun,steps,interruptedRun.attempt)
      .filter(w=>w.interrupted).map(w=>(w.member?'鼠族 · ':w.scope==='task'?'任务目录 · ':'')+w.target);
    const paths = [...new Set(steps
      .filter(row => row.confirmedWriteAttempt && row.confirmedWriteAttempt === interruptedRun.attempt)
      .map(row => row.target).concat(written))];
    if (paths.length) {
      const note = el('div', 'work-interrupted-writes');
      note.style.cssText = 'color:var(--color-ink-secondary);overflow-wrap:anywhere';
      note.append(el('span', '', '中断前已写入 '), el('bdi', '', paths[0]));
      if (paths.length > 1) {
        const more = el('details', 'work-error-detail');
        more.append(el('summary', '', '另有 ' + (paths.length - 1) + ' 条写入记录'),
          el('pre', 'work-error-raw', paths.slice(1).join('\n')));
        note.append(more);
      }
      note.append(el('div', '', '以上为当时的写入记录，尚未确认整项任务完成。'));
      box.append(note);
    }
  }
  if (info.resolveUnknown) box.classList.add("needs-review");
  if (!info.resolveUnknown && info.detail && info.detail !== info.message) {
    const more = el('details', 'work-error-detail');
    more.append(el('summary', '', '查看详情'), el('pre', 'work-error-raw', info.detail));
    box.append(more);
  }
  if (restoreRequest) {
    const actions = el('div', 'work-error-actions');
    const button = el('button', 'work-error-continue work-restore-request', reviewDraft ? '拟一份只读核对请求' : ratkin ? '拟一份续做请求' : '放回输入框');
    button.type = 'button';
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      try { await restoreRequest(() => button.isConnected); }
      catch { messageActionNotice('无法恢复原请求，请检查当前草稿。'); }
      finally { button.disabled = false; }
    };
    actions.append(button);
    box.append(actions);
  } else if (info.resumable && typeof onContinue === 'function') {
    const actions = el('div', 'work-error-actions');
    if (info.offerModelSwitch) {
      const pick = el('button', 'work-error-model', '切换模型');
      pick.type = 'button';
      pick.title = '打开模型列表，选好模型后再点继续任务';
      pick.setAttribute('aria-controls','modelMenu');
      pick.setAttribute('aria-haspopup','listbox');
      pick.onclick = () => {
        if (!box.isConnected || box.closest('.is-stale') || btn.disabled) return;
        const trigger = document.getElementById('modelTrigger');
        if (!trigger || trigger.disabled || !trigger.getClientRects().length) {
          messageActionNotice('当前无法切换模型，请先检查模型设置。');
          return;
        }
        trigger.focus({preventScroll:true});
        if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
      };
      actions.append(pick);
    }
    const btn = el('button', 'work-error-continue');
    btn.type = 'button';
    const label = info.continueLabel || '继续任务';
    const renderBtnLabel = () => {
      btn.innerHTML = workSvgIcon('play', 12);
      btn.append(el('span', '', label));
    };
    renderBtnLabel();
    const continueText = info.continueText || WORK_CONTINUE_TEXT;
    if (info.resolveUnknown) btn.dataset.resolveUnknown = '1';
    btn.title = info.resolveUnknown
      ? '确认已核对工作目录文件，解除 Hermes 异常中断遗留阻塞并继续处理'
      : `向伙伴发送「${continueText}」，在同一卷委托里接着做`;
    btn.onclick = async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = info.resolveUnknown ? '正在解除阻塞并续做…' : '正在唤回伙伴…';
      try {
        await onContinue(continueText, { resolveUnknown: info.resolveUnknown ? raw : null });
      } catch {
        btn.disabled = false;
        renderBtnLabel();
      }
    };
    actions.append(btn);
    box.append(actions);
  }
  return box;
}

const clearWorkErrors = timeline => timeline.querySelectorAll(':scope > .work-inline-error').forEach(node => node.remove());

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
      const actMap = { add: '招募成员', post: '留言板发言', wait: '等待成员汇报', status: '查看成员状态', kill: '解散成员', title: '命名鼠族', history: '查阅交接记录' };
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

function batchRepairRequest(members, {files=[],existing=[],scoped=false}={}) {
  const scope = members.map(m => '- ' + (m.name || '受阻成员') + '，第 ' + m.turn + ' 轮（agent_id=' + m.agent_id + '） ' +
    JSON.stringify({action:'history',agent_id:m.agent_id,turn:m.turn}));
  return [
    '按原任务要求，只补做仍未完成的鼠族分工。本轮先重新调用 Ratkin 的 history，逐项查交接和工具回执。之前的查询不计入本轮验收。',
    ...(scope.length ? ['每行参数调用一次。若工具未显示，先用 tool_search 搜索 Ratkin，再用 tool_call 调用。查齐后再补做，不重新派发。', ...scope] : []),
    ...existing.map(name => '只读核对已有文件 "' + name + '"，保留当前内容。'),
    ...files.map(name =>
      '核实原分工，缺失时补齐 "' + name + '"，已有成果只读核对。'),
    ...(scoped ? ['【补做可写文件】'+JSON.stringify(files),
      files.length ? '【仅新建】清单内已有文件只读核对，不覆盖。只用 write_file 创建缺失文件，逐一读回核对。' : '本轮仅核对交接和文件，不写入。'] : []),
    '先确认已写入的内容，不重复执行已完成或结果不明的操作。若允许池仍无可用模型，请说明阻碍。',
  ].join('\n');
}

// Collapse only a round-trip match. Edits and additional instructions stay visible.
function parseBatchRepairRequest(text) {
  if (!text.startsWith('按原任务要求，只补做仍未完成的鼠族分工。')) return null;
  const members=[], files=[], existing=[];
  let scoped=false;
  for (const line of text.split('\n')) {
    const row=/^- ([^，\r\n]{1,100})，第 (\d+) 轮（agent_id=([\w-]+)） /.exec(line);
    if (row) members.push({name:row[1],turn:Number(row[2]),agent_id:row[3]});
    const known=/^只读核对已有文件 "([^"]+)"/.exec(line);
    const pending=/^核实原分工，缺失时补齐 "([^"]+)"/.exec(line);
    if (known) existing.push(known[1]);
    if (pending) files.push(pending[1]);
    if (line.startsWith('【补做可写文件】')) scoped=true;
  }
  const plan={files,existing,scoped};
  if (!members.length || batchRepairRequest(members,plan)!==text) return null;
  return {...plan,members};
}

function renderBatchRepairCard(text, {members, files, existing, scoped}) {
  const card=el('div','work-repair-card');
  const header=el('div','work-repair-heading');
  const copy=el('button','work-repair-copy','复制原文');
  copy.type='button';
  copy.onclick=async()=>{
    try { await copyMessageText(text); messageActionNotice('已复制完整续做请求'); }
    catch { messageActionNotice('复制失败，请展开原文后手动复制。'); }
  };
  header.append(el('strong','','鼠族续做 · '+members.length+' 名成员'),copy);
  card.append(header);
  const row=(label,items)=>{
    if (!items.length) return;
    const line=el('div','work-repair-line');
    const names=items.slice(0,3).join('、')+(items.length>3?' 等 '+items.length+' 项':'');
    line.append(el('span','',label),el('span','',names));
    card.append(line);
  };
  row('查交接',members.map(m=>m.name));
  row('保留',existing);
  row(scoped?'仅新建':'待补齐',files);
  if (!files.length) card.append(el('div','work-repair-note',scoped?'只读核对，不写入文件':'核对后只补做未完成的分工'));
  const details=el('details','work-repair-detail');
  details.append(el('summary','','请求原文'),el('div','work-user-prompt-body',text));
  card.append(details);
  return card;
}

function renderWorkUserTurnContent(container, rawText) {
  container.replaceChildren();
  const str = String(rawText || '');
  const attachments = parseWorkAttachments(str);
  const images = attachments.filter(item => item.imageUrl);
  const files = attachments.filter(item => item.downloadUrl);
  const cleanText = workUserText(str);
  if (images.length) {
    const gallery = el('div', 'work-user-images');
    for (const { imageUrl, name } of images) {
      const thumbBtn = el('button', 'work-user-img-btn');
      thumbBtn.type = 'button';
      thumbBtn.title = '点击放大查看参考图';
      const img = el('img', 'work-user-img');
      img.src = imageUrl;
      img.alt = name;
      thumbBtn.append(img);
      thumbBtn.onclick = e => {
        e.stopPropagation();
        const lb = document.getElementById('chatImageLightbox');
        const lbImg = document.getElementById('chatImageLightboxImg');
        if (lb && lbImg) {
          lbImg.src = imageUrl;
          lb.hidden = false;
        } else {
          window.open(imageUrl, '_blank', 'noopener');
        }
      };
      gallery.append(thumbBtn);
    }
    container.append(gallery);
  }
  if (files.length) {
    const list = el('div', 'work-user-files');
    for (const { name, downloadUrl } of files) {
      const link = el('a', '', name);
      link.href = downloadUrl;
      link.download = '';
      list.append(link);
    }
    container.append(list);
  }
  if (cleanText) {
    const plan=!attachments.length && parseBatchRepairRequest(cleanText);
    container.append(plan ? renderBatchRepairCard(str,plan) : el('div', 'work-user-prompt-body', cleanText));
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
  autoBtn.hidden = row.action?.tool === 'Hermes';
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

export function renderDeliveryActions({ run, files, changes, artifactStrip, api, fallbackCwd, onRefresh, signal }) {
  const tr = text => window.DimI18n?.t?.(text) || text;
  const statusRow = artifactStrip.querySelector('.deliverable-status-row') || el('div', 'deliverable-status-row');
  if (!statusRow.childElementCount) statusRow.hidden = true;
  statusRow.setAttribute('role','status');
  artifactStrip.replaceChildren();
  const eligible = files.filter(f => f.category !== 'byproduct');
  const taskFiles = eligible.filter(f => f.sourceScope !== 'project');
  const packageFiles = taskFiles.length ? taskFiles : (changes.length ? [] : eligible);
  const deliverables = packageFiles.filter(f => f.available !== false);
  const missing = packageFiles.length - deliverables.length;
  const changed = deliverables.filter(f => f.deliveryVersion === 'changed').length;
  const selection = deliverables.map(({path, bytes, mtimeMs, contentVersion}) => ({path, bytes, mtimeMs, contentVersion}));
  const endpoint = `/api/dimension/work/runs/${encodeURIComponent(run.id)}`;

  const working = value => {
    if (value) artifactStrip.dataset.exporting = 'true';
    else delete artifactStrip.dataset.exporting;
    for (const button of artifactStrip.querySelectorAll('[data-delivery-export]')) button.disabled = value;
  };
  const renderError = (err, label) => {
    statusRow.hidden = false;
    statusRow.replaceChildren(el('span','deliverable-save-err',[tr(label), tr(err.message || '请重试')].join(window.DimI18n?.getLanguage?.() === 'en' ? ': ' : '：')));
    if (err.status !== 409) return;
    const refresh = el('button','deliverable-btn','刷新交付清单');
    refresh.type = 'button';
    refresh.onclick = () => {
      statusRow.hidden = true;
      statusRow.replaceChildren();
      onRefresh?.();
    };
    statusRow.append(refresh);
  };

  const runLocalExport = async ({ btn, folderName = '', forceFolder = false }) => {
    const picker = window.__dimensionPickFolder;
    if (!picker || !api || artifactStrip.dataset.exporting) return;
    const origHtml = btn.innerHTML;
    working(true);
    try {
      const chosenDir = await picker({
        title: forceFolder ? tr(`选择「${folderName || tr('成品文件夹')}」的保存位置`) : tr('选择成品保存到电脑的位置'),
      });
      if (!chosenDir) return;
      btn.textContent = '正在保存…';
      const res = await api(`${endpoint}/export-deliverables`, {
        method: 'POST',
        body: JSON.stringify({ targetDir: chosenDir, folderName, forceFolder, files: selection }),
      });
      statusRow.hidden = false;
      statusRow.replaceChildren();
      const okSpan = el('span', 'deliverable-saved-path');
      okSpan.innerHTML = `${svgIcon('check', 13)} `;
      okSpan.append(document.createTextNode(`已保存至：${res.savedPath}`));
      statusRow.append(okSpan);
      if (res.relocatedFiles) statusRow.append(el('span','deliverable-meta',`${res.relocatedFiles} 份同名文件已单独保存。`));
      if (window.chrome?.webview?.postMessage) {
        const openExplorerBtn = el('button', 'deliverable-reveal-btn');
        openExplorerBtn.type = 'button';
        openExplorerBtn.innerHTML = `${svgIcon('folderOpen', 13)} <span>${res.kind === 'folder' ? '打开此文件夹' : '在文件夹中显示'}</span>`;
        openExplorerBtn.onclick = () => window.__dimensionRevealPath?.(res.savedPath);
        statusRow.append(openExplorerBtn);
      }
    } catch (err) {
      renderError(err,'未能保存');
    } finally {
      working(false);
      btn.innerHTML = origHtml;
    }
  };

  const actions = el('div', 'deliverable-actions');
  if (deliverables.length) {
    const folder = deliverables.length > 1 || String(deliverables[0].relativePath || '').includes('/');
    const folderName = folder ? derivePackageTitle(run, deliverables) : '';
    const saveLabel = missing ? `保存 ${deliverables.length} 个可用文件…` : changed ? '保存当前版本…' : folder ? '保存为本地文件夹…' : '保存到电脑…';
    const pages = packageFiles.filter(f => f.sourceScope === 'task' && !f.fromChild && /\.html?$/i.test(f.name));
    const page = pages.length === 1 && pages[0].available && pages[0].url?.startsWith('/api/dimension/work/tasks/' + run.id + '/files/') ? pages[0] : null;
    if (page) artifactStrip.dataset.webEntry = page.url;
    else delete artifactStrip.dataset.webEntry;
    const portable = page && folder;
    if (portable) {
      // Offer a separate copy. Keep the original folder and ZIP whenever the
      // site needs runtime services or there are additional project files.
      const label = tr('下载单文件网页');
      const merge = el('button', 'deliverable-btn is-primary', label);
      merge.type = 'button';
      merge.dataset.deliveryExport = 'html';
      merge.disabled = Boolean(artifactStrip.dataset.exporting);
      let active;
      merge.onclick = async () => {
        if (active) { active.abort(); return; }
        if (artifactStrip.dataset.exporting || signal?.aborted) return;
        active = new AbortController();
        const abort = () => active?.abort();
        signal?.addEventListener('abort',abort,{once:true});
        working(true);
        statusRow.hidden = true;
        statusRow.replaceChildren();
        merge.disabled = false;
        merge.textContent = tr('取消合并');
        try {
          const { portableWeb } = await import('./portable-web.js');
          const blob = await portableWeb(run.id, taskFiles, page, active.signal);
          if (active.signal.aborted || !merge.isConnected) return;
          const title = /^index\.html?$/i.test(page.name) ? folderName : page.name.replace(/\.html?$/i,'');
          const name = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim().replace(/[. ]+$/, '') || 'index';
          saveArtifactBlob(blob, name + '.html');
        } catch (err) {
          if (!active.signal.aborted && merge.isConnected) {
            if (err instanceof SyntaxError || err instanceof TypeError) err = new Error('部分资源未交付或无法合并，请保存原工程。');
            renderError(err, '未能合并网页');
          }
        } finally {
          signal?.removeEventListener('abort',abort);
          active = null;
          working(false);
          merge.textContent = label;
        }
      };
      actions.append(merge);
    }
    const singlePage = page && !folder && !missing && !changed;
    const save = el('button', portable ? 'deliverable-btn' : 'deliverable-btn is-primary', singlePage ? tr('保存网页…') : portable && !missing && !changed ? tr('保存工程…') : saveLabel);
    save.type = 'button';
    save.dataset.deliveryExport = 'folder';
    save.disabled = Boolean(artifactStrip.dataset.exporting);
    save.onclick = () => void runLocalExport({ btn: save, folderName, forceFolder: folder });
    actions.append(save);
    if (folder || packageFiles.length > deliverables.length) {
      const zip = el('button', 'deliverable-btn', missing ? '下载可用文件 .zip' : '下载 .zip');
      zip.type = 'button';
      zip.dataset.deliveryExport = 'zip';
      zip.disabled = Boolean(artifactStrip.dataset.exporting);
      zip.onclick = async () => {
        if (artifactStrip.dataset.exporting) return;
        working(true);
        try {
          await downloadWorkArtifact(`${endpoint}/deliverables.zip`,`${folderName || '成品交付包'}.zip`,{files:selection});
          statusRow.hidden = true;
          statusRow.replaceChildren();
        } catch (err) { renderError(err,'未能下载'); }
        finally { working(false); }
      };
      actions.append(zip);
    }
    if (missing || changed) {
      const details = [missing ? `缺失 ${missing} 个文件` : '', changed ? `${changed} 个文件已改动，将保存当前内容` : ''].filter(Boolean);
      artifactStrip.append(el('p','deliverable-meta',details.join('。')+'。'));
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
  presenter,
  api, currentRecord, transcript, nameOf, workerNameOf, avatarOf, onArtifacts, onApproval, onDetails, onQuote, onSelectChoice, onContinue, onRestoreRequest, showNotice, dock, fallbackCwd,
}) {
  const viewAbort = new AbortController();
  const root = el('section', 'claude-thread-stage work-run');
  root.dataset.runId = run.id;
  root.dataset.botId = run.botId;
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
  const detailLabel = el('span', '', '点击展开历史思考与工具执行步骤');
  const detailPrompt = detailLabel.textContent;
  lazyLoadBtn.append(iconNode('chevronRight', 'ui-icon-wrap', 12), detailLabel);
  lazyLoadBtn.hidden = run.detailsLoaded !== false;
  lazyLoadBtn.onclick = () => {
    lazyLoadBtn.disabled = true;
    detailLabel.textContent = '正在加载完整执行轨迹…';
    Promise.resolve(onDetails(run.id)).finally(() => {
      lazyLoadBtn.disabled = false;
      detailLabel.textContent = detailPrompt;
    });
  };
  stream.append(lazyLoadBtn);

  // Active Timeline Container (events append chronologically here!)
  const timeline = el('div', 'claude-timeline');
  const approvalZone = el('div', 'claude-approval-zone');
  const artifactStrip = el('div', 'claude-artifact-strip');
  artifactStrip.hidden = true;
  const deliveryLink = el('button', 'deliverable-btn work-final-delivery', '查看交付');
  deliveryLink.type = 'button';
  deliveryLink.hidden = true;
  deliveryLink.setAttribute('aria-controls', 'workDock');
  deliveryLink.onclick = () => {
    dock?.openOverview({ section: 'products' });
    onArtifacts(run.id);
  };

  const reconnectNotice = el('div', 'work-stream-reconnect', '连接中断，正在重新同步任务进度…');
  reconnectNotice.setAttribute('role', 'status');
  reconnectNotice.hidden = true;
  const startup = el('div', 'work-cli-startup claude-system-divider');
  startup.setAttribute('role', 'status');
  startup.hidden = true;
  const clearStartup = () => { startup.hidden = true; startup.textContent = ''; };
  const providerWait = el('div', 'work-provider-wait claude-system-divider');
  providerWait.setAttribute('role', 'status');
  providerWait.hidden = true;
  const stopNotice = el('div', 'work-stop-pending claude-system-divider', '正在停止，等待执行器确认…');
  stopNotice.setAttribute('role', 'status');
  stopNotice.hidden = true;
  const clearProviderWait = () => { providerWait.hidden = true; providerWait.textContent = ''; };
  // Long first generations can have no public commentary or tool receipt.
  // This local status is transient. It never requests an edit or reads thinking.
  const leadWait = el('div','work-lead-wait claude-system-divider','还在等主模型返回第一步，有进展会显示在这里。');
  leadWait.setAttribute('role','status');
  let waitTimer=0;
  const clearLeadWait=()=>{clearTimeout(waitTimer);waitTimer=0;leadWait.hidden=true;};
  clearLeadWait();
  presenter.addEventListener('disabled',clearLeadWait,{signal:viewAbort.signal});
  stream.append(timeline, approvalZone, startup, providerWait, leadWait, stopNotice, reconnectNotice, deliveryLink);
  root.append(stream);

  let activeRollup = null;
  let editDenied = false;
  let requestText = lastSoloTitle, requestAttempt = 1;
  let reviewAnswer = '';
  let currentTurnStartIso = run.createdAt || '';
  // Each run owns one shortcut. Older turns keep only their disclosure.
  const overview = dock?.toggleOverview ? el('button', 'wrs-overview') : null;
  if (overview) {
    overview.type = 'button';
    overview.setAttribute('aria-controls','workDock');
    overview.setAttribute('aria-keyshortcuts','Control+Shift+O');
    overview.title = '打开或收起任务概览（Ctrl+Shift+O）';
    overview.textContent = '任务概览';
    overview.onclick = () => dock.toggleOverview();
  }
  const ensureRollup = (startedIso = '') => {
    if (!activeRollup) {
      if (startedIso) currentTurnStartIso = startedIso;
      activeRollup = createWorkRollupStream({
        overview,
        avatarHtml: avatarOf?.(run.botId, 22, 'thinking', run.workerSkin) || '',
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

  let refreshAnswer = null, direct = false, engine = '', callId = '';
  // A native text reply precedes the executor's verdict. Keep its original
  // source for explicit inspection, without painting a second final answer.
  let pendingReply = null, pendingNotice = null;
  const retirePending = () => {
    if (!pendingNotice) return;
    const { row, details, label, action } = pendingNotice;
    if (details) {
      details.open = false;
      label.textContent = '上次未通过核验的原文';
      action?.remove();
      row.classList.add('is-previous');
    } else row.remove();
    pendingNotice = null;
    delete root.dataset.needsVerification;
  };
  const showPending = (source, attempt) => {
    retirePending();
    root.dataset.needsVerification = '1';
    const row = el('div','work-pending-notice');
    const label = el(source?.text ? 'summary' : 'span','work-pending-label',
      source?.text ? '尚未核验 · 查看原文' : '尚未核验');
    let details = null, action = null;
    if (source?.text) {
      details = el('details','work-pending-reply');
      const original = el('div','work-pending-text',source.text);
      // Render literal text only. Copy and quote still target the original
      // model event, including when the user reopens an older run.
      decorateMessage(original,source,{nameOf,onQuote});
      details.append(label,original);
      row.append(details);
    } else row.append(label);
    if (onContinue) {
      action = el('button','work-pending-verify','继续核验');
      action.type = 'button';
      action.onclick = async () => {
        const record = currentRecord();
        if (action.disabled || !row.isConnected || record?.status !== 'failed' ||
            !isUnverifiedCompletion(record.error) || Number(record.attempt)!==Number(attempt)) return;
        action.disabled=true;
        action.textContent='正在继续核验…';
        try { await onContinue(WORK_VERIFY_TEXT); }
        catch { action.disabled=false; action.textContent='继续核验'; }
      };
      row.append(action);
    }
    pendingNotice = {row,details,label,action};
    timeline.append(row);
  };
  let compactionBanner = null;
  let lastSeq = 0;
  let status = run.status || 'queued';
  let hasDelivery = false;
  const updateDeliveryLink = () => {
    deliveryLink.hidden = !hasDelivery || isActive(status) || status === 'stopping';
    deliveryLink.textContent = status === 'completed' ? '查看交付' : '查看已保存的成果';
  };
  let connected = true;
  let liveArtTimer = null;
  const seenDevUrls = new Set();
  const pendingWebTools = new Map();
  const unpairedWebSyncs = new Map();
  const openQueryUrl = url => dock?.openBrowserUrl?.(url);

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

  // A CLI turn may finish seconds before process exit. Show the text now, but
  // keep receipts, translation, quoting and the task state tied to final events.
  let codexDispatch = false, candidate = '', preview = null;
  const discardPreview = () => {
    candidate = '';
    if (!preview) return;
    preview.block.remove();
    preview.rollup.pushCommentaryDelta(preview.text, true, true);
    preview.rollup.sealCommentary();
    preview = null;
    refreshAnswer = null;
  };
  const appendAssistantTurn = (text, messageEvent, provisional = false, live = false) => {
    if (!String(text || '').trim()) return null;
    if (!provisional) sealRollup();
    const block = el('article', 'claude-assistant-turn work-message');
    const owner = workerNameOf(run.botId, run.workerSkin) || run.botId || '助手';
    const author = el('div', 'claude-assistant-author', direct && engine && owner.toLowerCase() !== engine.toLowerCase()
      ? owner + ' · ' + engine : owner);
    let body = el('div', 'claude-assistant-body');
    const verbatim = direct; // Later turns may reset the live broker state.
    let formatted = false;
    // Display text stays in this closure only. Never overwrite the event, the
    // run, messageSource, clipboard source, quote, or side-chat context.
    const originalRequest = requestText;
    let reading = text, showOriginal = false, readingButton = null, readingHeader = null, readingTicket=0;
    const toggle = el('button', 'cli-reader-toggle', '排版阅读');
    const paint = () => {
      if (verbatim && !formatted) {
        body.classList.add('work-cli-original');
        body.textContent = text;
      } else renderRichMessage(body, verbatim || showOriginal ? text : reading, verbatim ? { stickers: false } : {});
    };
    const clearReading = () => {
      if (readingHeader) readingHeader.replaceWith(author);
      readingHeader = readingButton = null;
      showOriginal=false;
      reading=text;
    };
    const requestReading = (event, fresh) => {
      const ticket=++readingTicket;
      clearReading();
      if (verbatim || provisional || event.kind!=='result' || run.groupId || wantsOriginal(originalRequest)) return;
      const task=presenter.report(run.id,event,fresh);
      if (!task) return;
      const active=()=>!viewAbort.signal.aborted && ticket===readingTicket && text===event.text;
      const replaceBody=()=>{
        const previous=body;
        body = el('div', 'claude-assistant-body');
        paint();
        previous.replaceWith(body);
      };
      void task.then(display=>{
        if (!active() || !presenter.enabled || !display?.changed || display.text===text) return;
        const sel=window.getSelection?.();
        // Do not destroy an in-progress manual copy or a focused code control.
        showOriginal=Boolean((sel && !sel.isCollapsed && sel.containsNode(body,true)) || body.contains(document.activeElement));
        reading=display.text;
        readingHeader = el('div', 'cli-reader-head work-reading-head');
        readingButton = el('button', 'work-reading-toggle');
        readingButton.type = 'button';
        const byline=el('span','work-reading-byline',owner===display.botName?'旁聊润色':display.botName+' · 旁聊润色');
        readingButton.title = '只改变本条消息的显示。复制、引用和后续对话使用原文。';
        const sync=()=>{
          byline.hidden=showOriginal;
          readingButton.textContent = showOriginal ? '旁聊润色' : '查看原文';
          readingButton.setAttribute('aria-pressed', String(showOriginal));
        };
        readingButton.onclick = () => changeTranscript(transcript, () => {
          showOriginal = !showOriginal;
          replaceBody();
          sync();
        });
        changeTranscript(transcript,()=>{
          author.replaceWith(readingHeader);
          readingHeader.append(author,byline,readingButton);
          sync();
          if(!showOriginal)replaceBody();
        });
        presenter.addEventListener('disabled',()=>{
          if (!active())return;
          changeTranscript(transcript,()=>{clearReading();replaceBody();});
        },{once:true,signal:viewAbort.signal});
      }).catch(()=>{}); // A failed edit leaves the already rendered source in place.
    };
    if (direct && messageEvent?.kind !== 'plan') {
      const header = el('div', 'cli-reader-head');
      const copy = el('button', 'cli-reader-copy', '复制原文');
      copy.type = toggle.type = 'button';
      copy.onclick = async () => {
        try {
          await copyMessageText(text);
          messageActionNotice('已复制原文');
        } catch { messageActionNotice('复制失败，请选中原文手动复制'); }
      };
      toggle.onclick = () => changeTranscript(transcript, () => {
        formatted = !formatted;
        toggle.textContent = formatted ? '查看原文' : '排版阅读';
        const previous = body;
        body = el('div', 'claude-assistant-body');
        paint();
        previous.replaceWith(body);
      });
      if (provisional) {
        block.setAttribute('aria-busy', 'true');
        author.append(el('span', 'cli-finalizing', ' · 正在收尾'));
        preview = { block, rollup: activeRollup, text };
      }
      header.append(author, toggle, copy);
      block.append(header, body);
    } else block.append(author, body);
    const refresh = (event, fresh = false) => {
      const unchanged = text === event.text && body.hasChildNodes();
      const previousReading = reading;
      text = event.text;
      requestReading(event, fresh);
      toggle.hidden = !formatted && !/[`*\n|]|^#|\]\(/.test(text);
      if (!unchanged || reading !== previousReading) paint();
      if (provisional && event === messageEvent) return;
      if (preview?.block === block) {
        preview = null;
        block.removeAttribute('aria-busy');
        author.querySelector('.cli-finalizing')?.remove();
      }
      decorateMessage(block, event, { nameOf, onQuote });
    };
    refresh(messageEvent,live);
    timeline.append(block);
    return refresh;
  };

  const update = next => {
    status = next;
    if (!isActive(status) && status !== 'completed' && status !== 'partial') discardPreview();
    root.dataset.status = status;
    root.dataset.connected = connected ? '1' : '0';
    reconnectNotice.hidden = connected || !isActive(status);
    stopNotice.hidden = status !== 'stopping';
    updateDeliveryLink();
    if (activeRollup) activeRollup.setActiveState(isActive(status));
    if (status!=='running' || !connected) clearLeadWait();
    if (status !== 'running') clearStartup();
    if (status === 'stopping') clearProviderWait();
    if (!isActive(status)) {
      clearProviderWait();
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
    if (sub.stepsTrimmed) cur.stepsTrimmed = true;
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
    if (sub.modelRoute) cur.modelRoute = sub.modelRoute;
    if (sub.phase === 'input') cur.handoff = null;
    else if (sub.handoff && Number(sub.handoff.turn || 0) >= Number(cur.turnCount || 0)) cur.handoff = sub.handoff;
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
      cur.text = '';
      cur.progress = '';
      cur.error = '';
      const msg = String(sub.inputMessage || sub.message || '').trim();
      if (msg) cur.inputs.push({ message: msg, fromUser: Boolean(sub.fromUser), turn: cur.turnCount });
    } else if (phase === 'progress') {
      if (subagentNeedsReview(cur.status) || ['completed','waiting','cancelled','shutdown','killed','offline'].includes(cur.status)) return;
      if (sub.progress) cur.progress = String(sub.progress);
      cur.status = 'running';
    } else if (phase === 'step' && sub.step && typeof sub.step === 'object') {
      mergeMemberStep(cur, sub.step, sub.turnCount || cur.turnCount);
      if (cur.steps.length > cur.toolCount) cur.toolCount = cur.steps.length;
    } else if (phase === 'settled') {
      cur.status = String(sub.status || 'unconfirmed');
      cur.text = String(sub.text || '');
      cur.error = String(sub.error || '');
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
      cur.text = String(sub.text || '');
    } else if (sub.status) {
      cur.status = String(sub.status);
      if (cur.status === 'shutdown' || cur.status === 'killed') cur.interactive = false;
    }
    if (sub.availability === 'offline' && cur.status !== 'shutdown' && cur.status !== 'killed') {
      cur.status = 'offline'; cur.interactive = false;
    }
    if (Array.isArray(sub.artifacts)) {
      for (const a of sub.artifacts) {
        const s = String(a || '').trim();
        if (s && !cur.artifacts.includes(s)) cur.artifacts.push(s);
      }
    }
    ensureRollup(ts).upsertSubagentCard(cur, openMember);
  };

  const openMember = targetId => {
      if (!dock?.getSubagents?.().some(member => member.id === targetId)) {
        dock?.setSubagents?.([...subagentStates.values()], {
          runId: run.id, board: swarmBoardPosts, boardTitle: swarmBoardTitle,
        });
      }
      dock?.openSubagents?.(targetId);
  };

  const accept = (event, { notifyTranslation = false, refreshArtifacts = true } = {}) => {
    if (!Number.isSafeInteger(event.seq) || event.seq <= lastSeq) return false;
    changeTranscript(transcript, () => {
      let progressBlock=null;
      lastSeq = event.seq;
      if (event.waitingForLead && notifyTranslation && !run.groupId && !direct && presenter.enabled) {
        clearLeadWait();
        waitTimer=setTimeout(()=>{
          if (viewAbort.signal.aborted || !root.isConnected || status!=='running' ||
              !connected || direct || !presenter.enabled || !providerWait.hidden) return;
          changeTranscript(transcript,()=>{leadWait.hidden=false;});
        },30000);
      } else if (waitTimer && !['think','status','process'].includes(event.kind)) clearLeadWait();
      if (['input','broker-enriched','error'].includes(event.kind) ||
          (event.kind === 'run-state' && (event.resumed || event.status === 'running')) ||
          (event.kind === 'result' && (!event.text?.trim() || (event.status && !['completed','partial'].includes(event.status))))) {
        discardPreview();
        codexDispatch = false;
      }
      if (!startup.hidden && (['ask','result','error','approval','think','commentary','subagent','input'].includes(event.kind) ||
          (event.kind === 'cli-step' && !event.step?.parentToolCallId && !['init','startup'].includes(event.step?.kind)))) clearStartup();
      if (['ask','result','error'].includes(event.kind) ||
          (event.kind === 'cli-step' && !event.step?.parentToolCallId &&
           ['commentary','tool_start','tool_end','result'].includes(event.step?.kind))) clearProviderWait();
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
        codexDispatch = direct && event.broker.engineId === 'codex';
        clearStartup();
        if (status === 'running' && event.broker.engineId === 'hermes' && providerWait.hidden) {
          startup.textContent = '正在准备 Hermes 会话…';
          startup.hidden = false;
        }
        if (!direct) ensureRollup(event.ts).renderBrokerEnrichment(event.broker);
      } else if (event.kind === 'subagent' && event.subagent) {
        recordSubagentEvent(event.subagent, event.ts);
      } else if (event.kind === 'cli-step' && event.step) {
        const s = event.step;
        if (s.kind==='result' && !s.parentToolCallId && !s.isError && !s.exitCode &&
            /^【补做可写文件】\[\]\r?\n本轮只读核对上次/.test(requestText)) {
          reviewAnswer = String(s.text||'').trim();
        }
        if (s.kind === 'startup') {
          if (!s.parentToolCallId && !startup.hidden) {
            if (s.text === 'connecting') startup.textContent = '正在连接 Hermes 网关…';
            if (s.text === 'binding') startup.textContent = '正在配置会话和工具…';
            if (s.text === 'admitted') startup.textContent = 'Hermes 已接收任务，正在等待首次响应…';
          }
          return;
        }
        if (s.kind === 'provider_wait') {
          if (status === 'running' && !s.parentToolCallId) {
            providerWait.textContent = s.text;
            providerWait.hidden = false;
          }
          return;
        }
        const rStream = ensureRollup(event.ts);
        if (codexDispatch && !s.parentToolCallId && s.kind !== 'subagent_event') {
          if (s.kind === 'result') {
            if (candidate.trim() && !s.isError && !s.exitCode && !refreshAnswer && status === 'running' && root.isConnected) {
              rStream.consumeTrailingAnswerPreview(candidate);
              refreshAnswer = appendAssistantTurn(candidate, { text: candidate }, true);
            }
            candidate = '';
          } else if (s.kind !== 'usage') {
            candidate = s.kind === 'commentary' && s.completeMessage ? String(s.text || '') : '';
          }
        }
        if (s.parentToolCallId || s.kind === 'subagent_event') {
          // 子 Agent 内部步骤与通知已归档到右侧「子任务」面板，不在主线对话流重复刷屏
        } else if (s.kind === 'thinking') {
          rStream.pushThinking(s.text);
        } else if (s.kind === 'commentary') {
          rStream.pushCommentaryDelta(s.text, direct, s.completeMessage);
        } else if (s.kind === 'recovery') {
          rStream.markActivity();
        } else if (s.kind === 'tool_start' || s.kind === 'tool_end') {
          if (s.kind === 'tool_end' && s.isError && s.actionCategory === 'edit') {
            try {
              const result = JSON.parse(s.output);
              if (result?.error === 'Edit approval denied by ACP client; file was not modified.') editDenied = true;
            } catch { /* Other CLI engines may return plain text. */ }
          }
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
            if (refreshArtifacts) scheduleLiveArtifactSync(event.taskId || run.id);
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
            if (refreshArtifacts && (t.name === 'write_file' || t.name === 'edit_file' || t.name === 'apply_patch')) {
              scheduleLiveArtifactSync(event.taskId || run.id);
            }
            const devUrl = ['run_command','sandbox_exec','run_in_vm','host_exec','exec_command','write_stdin'].includes(t.name) && detectLocalDevUrl(t.result);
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
        pendingReply = null;
        retirePending();
        editDenied = false;
        activeRollup?.finishTurn(event.ts);
        activeRollup = null;
        pendingWebTools.clear();
        unpairedWebSyncs.clear();
        refreshAnswer = null;
        compactionBanner = null;
        currentTurnStartIso = event.ts || new Date().toISOString();
        if (event.from === 'user') {
          reviewAnswer = '';
          requestText = event.text;
          requestAttempt = event.attempt;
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
          progressBlock=ensureRollup(event.ts).completeCommentaryBlock(event.text);
        }
      } else if (event.kind === 'answer') {
        if (activeRollup) {
          if (event.ts) activeRollup.noteEventTime(event.ts);
          if (!preview) activeRollup.consumeTrailingAnswerPreview(event.text);
        }
        sealRollup(event.ts);
        if (!direct && event.sourceRef && !run.groupId) {
          pendingReply = String(event.text || '').trim() ? event : null;
        } else if (String(event.text || '').trim()) {
          if (!refreshAnswer) {
            refreshAnswer = appendAssistantTurn(event.text, event);
          } else {
            refreshAnswer(event);
          }
        }
      } else if (event.kind === 'result' || event.kind === 'team-result') {
        const candidateReply = event.kind === 'result' ? pendingReply : null;
        if (event.kind === 'result') pendingReply = null;
        const endedAt = event.activityEndedAt || event.ts;
        const isTerminalFailure = event.kind === 'result'
          && event.status
          && event.status !== 'completed'
          && event.status !== 'partial';
        if (isTerminalFailure) {
          if (activeRollup && endedAt) activeRollup.noteEventTime(endedAt);
          sealRollup(endedAt);
          clearWorkErrors(timeline);
          if (event.status !== 'cancelled' && String(event.text || '').trim()) {
            if (isUnverifiedCompletion(event.text)) showPending(candidateReply,event.attempt);
            else if (candidateReply && event.status==='interrupted' && event.text==='等待你的回复')
              refreshAnswer = appendAssistantTurn(candidateReply.text,candidateReply);
            const raw = requestText;
            const reviewDraft = !editDenied && event.attempt===requestAttempt && onRestoreRequest
              ? repairReviewDraft(raw,event.text) : '';
            const restoreRequest = reviewDraft ? attached => onRestoreRequest(run.botId,run.id,reviewDraft,attached,true)
              : event.hermesToolsUnavailable === true && event.status === 'failed' &&
              event.attempt === requestAttempt && raw && onRestoreRequest
              ? attached => onRestoreRequest(run.botId, run.id, raw, attached) : null;
            const reviewPending = !!reviewAnswer && event.attempt===requestAttempt &&
              String(event.text).startsWith('missing_requested_artifact:');
            if (reviewPending && !refreshAnswer) {
              refreshAnswer = appendAssistantTurn(reviewAnswer, {text:reviewAnswer,from:run.botId});
            }
            appendWorkErrorBanner(timeline, event.text, { status: event.status, editDenied, interruptedRun: currentRecord(), errorAttempt: event.attempt,
              onContinue:reviewPending ? null : onContinue, restoreRequest, reviewDraft, reviewPending });
          }
        } else {
          if (activeRollup) {
            if (event.ts) activeRollup.noteEventTime(event.ts);
            if (!preview) activeRollup.consumeTrailingAnswerPreview(event.text);
          }
          sealRollup(event.ts);
          if (String(event.text || '').trim()) {
            if (!refreshAnswer) {
              refreshAnswer = appendAssistantTurn(event.text, event, false, notifyTranslation);
            } else {
              refreshAnswer(event,notifyTranslation);
            }
          }
        }
        if (event.status === 'partial' && Number.isSafeInteger(event.ratkinBlocked) && event.ratkinBlocked > 0) {
          clearWorkErrors(timeline);
          const blocked = event.ratkinBlocked;
          const members = Array.isArray(event.ratkinBlockedMembers) ? event.ratkinBlockedMembers.filter(
            m => typeof m?.agent_id === 'string' && Number.isSafeInteger(m.turn) && m.turn > 0
          ) : [];
          members.sort((a,b) => String(a.name).localeCompare(String(b.name), 'zh-CN', { numeric: true }));
          const draft = () => batchRepairRequest(members,dock?.batchRepairPlan?.(run.id,members) || {});
          const deferred = Array.isArray(event.ratkinDeferred) ? event.ratkinDeferred.length : 0;
          const details = event.ratkinReview ? { lines: [], showPool: false } : ratkinBlockDetails(members, blocked);
          const summary = event.ratkinReview === 'missing'
            ? blocked + ' 项交接未核对。' + (deferred ? '另有 ' + deferred + ' 项已查到交接，补做结果仍待确认。' : '')
            : event.ratkinReview === 'unchecked_work'
            ? '已查到交接，仍有 ' + blocked + ' 项缺少补做凭据。请查看原回执并核验成果。'
            : event.ratkinStarted > blocked
            ? event.ratkinStarted + ' 名鼠族成员中有 ' + blocked + ' 名受阻。其余分工保留原回执，仍需核验。'
            : blocked + ' 名鼠族成员全部受阻。' + (details.showPool ? '' : '请在子任务面板查看原因。');
          const banner = buildWorkErrorBanner(['阶段交付 · 本轮 ' + summary, ...details.lines].join('\n'), {
            status: 'blocked', ratkin: true,
            restoreRequest: onRestoreRequest && (attached => onRestoreRequest(run.botId, run.id, draft(), attached, true)),
          });
          const actions = banner.querySelector('.work-error-actions');
          const poolTrigger = document.getElementById('sharedWorkModelsBtn');
          if (actions && details.showPool && poolTrigger) {
            const pool = el('button', 'work-blocked-member-pool work-error-continue', '调整允许模型池');
            pool.type = 'button';
            pool.onclick = () => poolTrigger.click();
            actions.prepend(pool);
          }
          if (actions && dock?.openSubagents) {
            for (const member of members) {
              const button = el('button', 'work-blocked-member', member.name || '受阻成员');
              button.type = 'button';
              button.dataset.agentId = member.agent_id;
              button.setAttribute('aria-label', '查看 ' + button.textContent + ' 的交接记录');
              button.onclick = () => openMember(member.agent_id);
              actions.append(button);
            }
          }
          timeline.append(banner);
        }
        const eventSeq = event.sourceRef?.eventSeq;
        if (notifyTranslation) {
          const detail = isTerminalFailure && !isUnverifiedCompletion(event.text) && eventSeq && event.canExplainResult
            ? { run: run.id, id: 'event:' + eventSeq, eventSeq }
            : !isTerminalFailure && direct && callId && event.text ? { run: run.id, id: callId } : null;
          // A submission may return its terminal result before the companion has switched runs.
          if (detail) queueMicrotask(() => window.dispatchEvent(new CustomEvent('dimension:cli-reply-complete', {
            detail: { ...detail, sequence: event.seq, completedAt: Date.parse(event.ts) },
          })));
        }
        if (event.kind === 'result') {
          presenter.stop(run.id,event.attempt);
          activeRollup?.finishTurn(endedAt, event.hermesToolsUnavailable === true);
        }
        if (refreshArtifacts) {
          clearTimeout(liveArtTimer);
          liveArtTimer = null;
          onArtifacts(event.taskId || run.id);
        }
      } else if (event.kind === 'run-state') {
        if (event.resumed) {
          pendingReply=null;
          retirePending();
          clearWorkErrors(timeline);
          if (event.continuedByControl) {
            reviewAnswer = '';
            currentTurnStartIso = event.ts || new Date().toISOString();
            activeRollup?.resumeTurn(currentTurnStartIso);
            refreshAnswer = null;
            compactionBanner = null;
            editDenied = false;
            pendingWebTools.clear();
            unpairedWebSyncs.clear();
          }
        }
        const activityTime = event.activityEndedAt || event.ts;
        if (activityTime && activeRollup) activeRollup.noteEventTime(activityTime);
        if (event.status === 'running') { refreshAnswer = null; callId = ''; direct = false; }
        update(event.status);
      } else if (event.kind === 'approval') {
        onApproval(event.botId);
      } else if (event.kind === 'error') {
        sealRollup();
        appendWorkErrorBanner(timeline, event.text, { status: event.status || 'failed', editDenied, onContinue, interruptedRun: currentRecord(), errorAttempt: event.attempt });
      }
      if (event.presentationAttempt && activeRollup && notifyTranslation && !direct && !run.groupId &&
          !wantsOriginal(requestText) && (event.kind==='tool' || progressBlock)) {
        const group=activeRollup;
        const visible=()=>!viewAbort.signal.aborted && activeRollup===group && root.isConnected &&
          isActive(status) && !direct && group.node.getClientRects().length>0;
        presenter.progress(run.id,event,visible,display=>{
          if(!visible())return;
          changeTranscript(transcript,()=>{
            const restore=group.showAdvisorProgress(display,progressBlock,event.text);
            if(restore)presenter.addEventListener('disabled',restore,{once:true,signal:viewAbort.signal});
          });
        });
      }
    });
    return true;
  };

  // Render pre-existing snapshot answer/error when detailsLoaded is false
  if (run.detailsLoaded === false && (run.answer || run.error)) {
    if (isUnverifiedCompletion(run.error)) showPending(null,run.attempt);
    else if (run.error) appendWorkErrorBanner(timeline, run.error, { status: run.status, onContinue, interruptedRun: currentRecord(), errorAttempt: run.attempt });
    else if (run.answer) refreshAnswer = appendAssistantTurn(run.answer, { kind: 'snapshot', text: run.answer, from: run.botId });
  }

  let deliveryKey = '';
  const renderArtifactChips = ({ files, changes, sandboxCheckouts }) => {
    hasDelivery = Boolean(files.some(file => file.category !== 'byproduct') || changes.length || sandboxCheckouts.length);
    updateDeliveryLink();
    const key = JSON.stringify([files, changes.length, run.workspace?.project, fallbackCwd]);
    if (deliveryKey !== key) {
      deliveryKey = key;
      renderDeliveryActions({ run, files, changes, artifactStrip, api, fallbackCwd, onRefresh: () => onArtifacts(run.id), signal: viewAbort.signal });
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
        if (requestAttempt === 1) requestText = nextRaw;
        renderWorkUserTurnContent(firstUserText, nextRaw);
      }
    },
    setTeam: () => {},
    setEmbedded: () => {},
    renderArtifactChips,
    presentApprovals,
    setConnected: val => { if (connected !== val) { connected = val; update(status); } },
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
      clearLeadWait();
      viewAbort.abort();
    },
    get lastSeq() { return lastSeq; },
    get status() { return status; },
    get detailsLoaded() { return run.detailsLoaded !== false; },
  };
}

export function createWorkSessionUi({
  api,
  advisorReady,
  pendingPermissionSave = () => null,
  getTranscript,
  nameOf = id => id,
  workerNameOf = nameOf,
  avatarOf = () => '',
  groupMembersOf = () => [],
  getProjectCwd = () => '',
  onPickProjectCwd,
  dock,
  onBusy = () => {},
  onApproval = () => {},
  onDiscuss = () => {},
  onQuote = () => {},
  onRestoreRequest,
  onChange = () => {},
  onRunStates = () => {},
  onThreadChanged = () => {},
  onRunsRemoved = () => {},
  onHistoryLoading = () => {},
  takeUnsentDraft = () => null,
  settleOpeningFiles = () => {},
  bindUnsentDraft = () => {},
  onDeliveryPending = () => {},
  onMessageRoute = () => {},
}) {
  void groupMembersOf;
  void onPickProjectCwd;
  const presenter=createWorkPresenter(api,advisorReady);
  let scope = null; // { botId }
  let controller = null;
  let poll = undefined;
  let version = 0;
  let revealVersion = 0;
  let locatingHistory = null;
  const locate = ticket => {
    if (locatingHistory === ticket) return;
    locatingHistory = ticket;
    onHistoryLoading(ticket !== null);
  };
  let records = [];
  let rootViews = new Map();       // rootRunId -> SoloThreadView
  let streams = new Map();         // runId -> EventSource
  let loadingDetails = new Set();
  const detailRequests = new Map();
  let deleted = new Set();
  let artifactScope = null;
  let focusedRootId = '';
  let newThreadMode = false;
  let handoffAvailable = false;
  let dismissHandoff = null;
  let refreshTask = null;
  let refreshQueued = false;
  let freshInput = null;
  const pendingByRun = new Map(), pendingByOpening = new WeakMap();
  const newInput = (botId, id = '') => ({ botId, id, count: 0, tail: null, retry: null, draft: null });
  const leaveFresh = () => {
    if (freshInput && !freshInput.id && freshInput.count) freshInput.draft = takeUnsentDraft(freshInput.botId,freshInput.origin);
    freshInput = null;
    onDeliveryPending(0);
  };
  let approvalRows = [];
  let approvalHandlers = {};

  const query = before => new URLSearchParams({
    botId: scope.botId,
    limit: '30',
    eventMode: 'focused',
    ...(focusedRootId && !newThreadMode ? { focus: focusedRootId } : {}),
    ...(before ? { before } : {}),
    cursors: JSON.stringify(Object.fromEntries(
      [...rootViews].filter(([, view]) => view.detailsLoaded).map(([id, view]) => [id, view.lastSeq]),
    )),
  });

  const syncBusy = () => {
    // 只反映当前聚焦线程（根任务）是否在运行；其他线程在跑时不显示停止按钮，避免误停。
    const focused = locatingHistory === null && !newThreadMode && focusedRootId ? records.find(r => r.id === focusedRootId) : null;
    if (focused && isActive(focused.status)) {
      onBusy(true, focused.id, focused.botId, focused.status);
      return;
    }
    onBusy(false, null, null);
  };

  const interruptedStreams = new WeakSet();
  const syncConnection = ok => {
    connectionOk = ok;
    for (const [id, view] of rootViews) view.setConnected(ok && !interruptedStreams.has(streams.get(id)));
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

  const setArtifactScope = rootId => {
    if (artifactScope?.rootId === rootId) return;
    artifactScope?.controller.abort();
    artifactScope = rootId ? {
      rootId, controller: new AbortController(), requests: new Map(), loaded: new Set(), checkpointRequest: null,
      filesByTask: new Map(), changesByTask: new Map(), observationsByTask: new Map(), sandboxByTask: new Map(), checkpoints: [], errors: new Map(),
    } : null;
  };

  const paintArtifacts = bucket => {
    if (artifactScope === bucket && bucket.rootId === focusedRootId && !newThreadMode)
      syncFocusedArtifactsToUi(bucket.rootId);
  };

  const refreshCheckpoints = bucket => {
    if (bucket.checkpointRequest) return;
    bucket.checkpointRequest = api(`/api/dimension/work/runs/${encodeURIComponent(bucket.rootId)}/checkpoints`,
      { signal: bucket.controller.signal })
      .then(data => {
        if (!Array.isArray(data?.checkpoints)) throw new Error('检查点响应无效');
        bucket.checkpoints = data.checkpoints;
        bucket.errors.delete('checkpoints');
      }).catch(() => bucket.errors.set('checkpoints', '检查点'))
      .finally(() => {
        bucket.checkpointRequest = null;
        paintArtifacts(bucket);
      });
  };

  const loadArtifactsForTask = async (taskId, refresh = false) => {
    const bucket = artifactScope;
    if (!bucket || bucket.rootId !== focusedRootId ||
        (taskId !== bucket.rootId && workTaskGroups(records).rootOf.get(taskId) !== bucket.rootId)) return;
    const active = bucket.requests.get(taskId);
    if (active) {
      active.refresh ||= refresh;
      return;
    }
    if (bucket.loaded.has(taskId) && !refresh) return;
    const request = { refresh: false };
    bucket.requests.set(taskId, request);
    refreshCheckpoints(bucket);
    const options = { signal: bucket.controller.signal };
    const id = encodeURIComponent(taskId);
    const [files, changes, sandbox] = await Promise.allSettled([
      api(`/api/dimension/work/tasks/${id}/artifacts`, options),
      api(`/api/dimension/work/runs/${id}/file-changes`, options),
      api(`/api/dimension/work/runs/${id}/sandbox-diff`, options),
    ]);
    if (artifactScope !== bucket) return;
    bucket.requests.delete(taskId);
    bucket.loaded.add(taskId);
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
      const paths = Array.isArray(changes.value.observed) ? changes.value.observed : [];
      bucket.observationsByTask.set(taskId, {
        paths, omitted: Math.max(0, (Number(changes.value.observedCount) || 0) - paths.length)
      });
    }
    const info = sandbox.value;
    if (received(sandbox, info && (info.checkout === null || Array.isArray(info.diff?.changes)), '工作区差异')) {
      if (info.checkout && info.diff?.changes?.length) {
        bucket.sandboxByTask.set(taskId, { taskId, ownerName, checkout: info.checkout, diff: info.diff });
      } else bucket.sandboxByTask.delete(taskId);
    }
    paintArtifacts(bucket);
    if (request.refresh) void loadArtifactsForTask(taskId, true);
  };

  const buildOverviewPayload = rootId => {
    const { groups } = workTaskGroups(records);
    const grp = groups.find(g => g.root.id === rootId);
    const rootRec = grp?.root || records.find(r => r.id === rootId);
    if (!rootRec) return { steps: [], uploads: [] };

    const projectPath = rootRec.workspace?.project || '';
    const status = rootRec.status;
    const needsVerification = status === 'failed' && isUnverifiedCompletion(rootRec.error);
    const outcome = STATUS_LABELS[status] ? {
      status,
      label: workToolsUnavailable(rootRec) ? '本次未提交' : needsVerification ? '尚未核验' : STATUS_LABELS[status],
      settled: !isActive(status) && status !== 'stopping',
      onVerify: needsVerification ? () => continueWorkRun(rootId, WORK_VERIFY_TEXT) : null,
    } : null;
    const userInputs = [rootRec.text, ...(rootRec.events || [])
      .filter(event => event.kind === 'input' && event.from === 'user').map(event => event.text)];
    const uploaded = new Map();
    for (const text of userInputs) {
      for (const item of parseWorkAttachments(text)) {
        if (!uploaded.has(item.key) || item.imageUrl) uploaded.set(item.key, item);
      }
    }
    const uploads = [...uploaded.values()];

    // Keep authored plans separate from verification. A child's own plan or
    // a replayed old receipt must never replace the lead's current steps.
    let explicitTodos = null;
    const allRuns = grp ? grp.runs : [rootRec];
    for (const stored of rootRec.events || []) {
      const ev=stored.overviewEvent || stored;
      if (ev.sourceAttempt && rootRec.attempt && ev.sourceAttempt !== rootRec.attempt) continue;
      if (ev.kind === 'tool' && ['todo_write','update_plan'].includes(ev.tool?.name) &&
          ev.tool.status === 'completed' && !ev.tool.reused && ev.tool.args) {
          try {
            const parsed = typeof ev.tool.args === 'string' ? JSON.parse(ev.tool.args) : ev.tool.args;
            const items=ev.tool.name==='update_plan'?parsed?.plan:parsed?.todos;
            if (Array.isArray(items) && items.length) {
              explicitTodos = items.map(t => ({
                label: String(t.step || t.content || t.title || t.text || '').trim(),
                status: t.status === 'in_progress' ? 'running' : (t.status === 'completed' ? 'completed' : 'pending'),
              })).filter(t => t.label);
            }
          } catch {}
      }
    }

    const steps = collectWorkOperations(allRuns, { partial: rootRec, workerNameOf });
    if(outcome)outcome.interruptedWrites=interruptedWriteFiles(rootRec,steps);
    const settledStatus = (status, runStatus) =>
      status === 'running' && !isActive(runStatus) ? 'unconfirmed' : status;
    if (explicitTodos) {
      const todos = explicitTodos.map(t => ({...t,status:settledStatus(t.status,rootRec.status)}));
      return {steps:[...todos,...steps], uploads, projectPath, outcome};
    }
    const setupFailure = (rootRec.events || []).some(stored => {
      const event = stored.overviewEvent || stored;
      return event.kind === 'result' && event.hermesToolsUnavailable === true &&
        event.attempt > 0 && event.attempt < rootRec.attempt;
    });
    if (setupFailure && rootRec.status === 'completed') {
      steps.push({label:'后续请求', status:'completed'});
    } else if (!steps.length && rootRec.status === 'completed') {
      const recovered = (rootRec.events || []).findLast(e => e.step?.kind === 'recovery'
        && e.step.text === '已取回 Hermes 在后台完成的答复');
      steps.push({label: recovered?.step.text || '提交最终答复', status: 'completed'});
    }
    return {steps, uploads, projectPath, outcome};
  };

  const syncOverviewToDock = (rootId, { autoReveal = false } = {}) => {
    if (!rootId || rootId !== focusedRootId || newThreadMode) return;
    const { steps, uploads, projectPath, outcome } = buildOverviewPayload(rootId);
    const record=records.find(r=>r.id===rootId);
    const usage=record?.contextUsage?.nativeUsage ? {
      runId:rootId,botId:record.botId,groupId:record.groupId || '',stats:record.contextUsage.nativeUsage,
    } : null;
    dock?.updateOverview?.({ runId: rootId, steps, uploads, projectPath, outcome, usage, autoReveal });
  };

  const syncFocusedArtifactsToUi = (rootId, { autoReveal = false } = {}) => {
    const view = rootViews.get(rootId);
    const bucket = artifactScope?.rootId === rootId ? artifactScope : null;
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
    const observations = bucket ? [...bucket.observationsByTask.values()] : [];
    dock?.updateArtifacts({ runId: rootId, overviewActions, warning, files: dedupedFiles, changes: allChanges,
      observations, sandboxCheckouts: allSandbox, checkpoints, autoReveal });
  };

  const syncProjectShortcut = () => {
    const btn = getTranscript()?.querySelector('.work-new-thread-stage [data-home-action="cwd"]');
    if (!btn || !scope) return;
    const caption = btn.querySelector('span');
    const path = String(getProjectCwd?.() || '').trim();
    if (!caption || btn.dataset.project === path) return;
    btn.dataset.project = path;
    caption.toggleAttribute('data-i18n-skip', !!path);
    if (path) caption.removeAttribute('data-i18n-en');
    else caption.setAttribute('data-i18n-en', 'Folder');
    caption.textContent = path.split(/[\\/]/).filter(Boolean).at(-1) || '工作目录';
    btn.title = path || '工作目录';
  };

  const renderNewThreadWelcome = () => {
    const transcript = getTranscript();
    if (!transcript || !scope) return;
    saveWorkReadingPosition(transcript);
    transcript.innerHTML = workWelcome();
    syncProjectShortcut();
  };

  function requestDetails(id) {
    const pending = detailRequests.get(id);
    if (pending) return pending;
    const request = api(`/api/dimension/work/runs/${encodeURIComponent(id)}?view=1`, { signal: controller.signal })
      .finally(() => { if (detailRequests.get(id) === request) detailRequests.delete(id); });
    detailRequests.set(id, request);
    return request;
  }

  async function loadDetails(id) {
    if (!scope || loadingDetails.has(id)) return;
    if (!rootViews.has(id)) return;
    const existing = rootViews.get(id);
    if (!existing || existing.detailsLoaded) return;
    const ticket = version;
    loadingDetails.add(id);
    try {
      const record = await requestDetails(id);
      if (ticket !== version) return;
      if (record?.groupId || record?.legacyGroupReadOnly) return;
      merge({ runs: [record] });
    } catch (err) {
      if (ticket === version) showNotice(err.message || '加载详细记录失败');
    } finally {
      if (ticket === version) loadingDetails.delete(id);
    }
  }

  async function continueWorkRun(id, text, options = {}) {
    try {
      const current = records.find(r => r.id === id);
      if (!scope || !current || newThreadMode || focusedRootId !== id)
        throw new Error('当前视图已切换，请重新打开原任务。');
      if (isActive(current.status) || pendingByRun.get(id)?.count) throw new Error('这项任务已经在执行。');
      if (current.status === 'completed') throw new Error('这项任务已经完成。');
      const input = text || WORK_CONTINUE_TEXT;
      const attempt = Number(current.attempt);
      if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('任务版本不可用，请重新打开后继续。');
      const resolveUnknown = Boolean(options?.resolveUnknown);
      if (resolveUnknown && options.resolveUnknown !== current.error)
        throw new Error('待核对的执行记录已变化，请重新打开任务。');
      const recover = !resolveUnknown && input === WORK_CONTINUE_TEXT &&
        (current.status === 'interrupted' || (current.status === 'failed' && current.recoveryInput));
      return await submit(input, undefined, current.botId, '', recover ? attempt : 0, null, null, undefined,
        recover || resolveUnknown ? 0 : attempt, resolveUnknown ? attempt : 0);
    } catch (err) {
      showNotice(err?.message || '继续任务失败，请稍后重试', 'error');
      throw err;
    }
  }

  const makeRootView = record => createClaudeSoloThreadView(record, {
    api,
    presenter,
    // Polling replaces the record while the thread view survives. Read the merged
    // receipts for this task at the time of the error, including preceding SSE events.
    currentRecord: () => records.find(r => r.id === record.id),
    transcript: getTranscript(),
    nameOf,
    workerNameOf,
    avatarOf,
    onArtifacts: taskId => void loadArtifactsForTask(taskId, true),
    onApproval,
    onDetails: loadDetails,
    onQuote: quote => { if (rootViews.get(record.id)?.root.isConnected) onQuote(quote); },
    onSelectChoice: val => {
      const text = Array.isArray(val) ? val.filter(Boolean).join('、') : String(val || '').trim();
      if (text) void submit(text).catch(error => showNotice(error.message, 'error'));
    },
    onRestoreRequest,
    onContinue: (text, options) => continueWorkRun(record.id, text, options),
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
    if (!isActive(record.status)) return;
    const previous = streams.get(record.id);
    if (previous && previous.readyState !== EventSource.CLOSED) return;
    const ticket = version;
    const view = rootViews.get(record.id);
    if (!view?.detailsLoaded) return;
    const es = new EventSource(`/api/dimension/work/runs/${encodeURIComponent(record.id)}/events?after=${view.lastSeq}`);
    if (previous) interruptedStreams.add(es);
    streams.set(record.id, es);
    es.onmessage = msg => {
      if (ticket !== version || streams.get(record.id) !== es) return;
      try {
        const ev = JSON.parse(msg.data);
        consumeEvent(record, ev);
        interruptedStreams.delete(es);
        view.setConnected(true);
      } catch {}
    };
    es.onerror = () => {
      if (ticket !== version || streams.get(record.id) !== es) return;
      interruptedStreams.add(es);
      view.setConnected(false);
    };
    es.onopen = () => {
      if (ticket !== version || streams.get(record.id) !== es) return;
      interruptedStreams.delete(es);
      view.setConnected(true);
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
    record = records.find(r => r.id === record.id) || record;
    if (!Array.isArray(record.events)) record.events = [];
    if (['project-instructions', 'broker-enriched', 'cli-step', 'tool', 'input', 'run-state', 'blueprint-started', 'browser-sync', 'subagent'].includes(event.kind) ||
        (event.kind === 'result' && event.status !== 'completed' && event.status !== 'partial')) {
      if (event.kind !== 'subagent' || event.subagent?.phase !== 'progress') {
        record.events.push(event);
        if (record.events.length > (record.trimEventsAt || 220)) {
          record.events = retainWorkEvents(record.events);
          record.trimEventsAt = record.events.length + 60;
        }
      }
    }

    if (['run-state', 'team', 'result', 'team-result', 'answer', 'input'].includes(event.kind)) {
      onChange();
    }
    if (event.kind === 'result' && !['completed','partial'].includes(event.status)) record.error = event.text;
    if (event.kind === 'run-state') {
      record.status = event.status;
      onRunStates([{id:record.id, botId:record.botId, status:event.status, lastSeq:event.seq,
        needsVerification:event.status === 'failed' && isUnverifiedCompletion(record.error)}]);
      if (Number.isSafeInteger(event.attempt)) record.attempt = event.attempt;
      const cur = records.find(r => r.id === record.id);
      if (cur) cur.status = event.status;
      syncBusy();
      if (!isActive(event.status)) {
        streams.get(record.id)?.close();
        streams.delete(record.id);
        refreshAfterEvent();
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
    const saving = pendingPermissionSave(record.botId || scope?.botId);
    if (saving) await saving;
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
    const missingMcp = Array.isArray(mcp.unavailable) ? mcp.unavailable : [];
    if (mcpServers.length) {
      addCap('MCP 已配置 ' + mcpServers.length + ' 项 · 连接未验证','muted',mcpServers.join('\n'));
    } else if (!missingMcp.length) {
      addCap(mcp.scanned===false?'未能读取 MCP 配置':'未发现 MCP 配置','muted');
    }
    if (missingMcp.length) addCap('MCP 缺少依赖 ' + missingMcp.length + ' 项','warn',
      missingMcp.map(row=>row.serverName+' · '+row.reason).join('\n'));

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
        const saving = pendingPermissionSave(record.botId || scope?.botId);
        if (saving) await saving;
        const result = await api(`/api/dimension/work/runs/${encodeURIComponent(record.id)}/resume`, {
          method: 'POST',
          body: JSON.stringify({text:'按此计划开始', planAttempt:attempt, requestId:`approve-plan:${record.id}:${attempt}`}),
        });
        if (ticket === version) {
          presenter.start(result.run.id,result.run.attempt,submittedAt);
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
    if (locatingHistory !== null) {
      setArtifactScope('');
      if (!transcript.querySelector('.work-reveal-loading')) {
        const hint = el('div', 'work-reveal-loading', '正在打开所选任务…');
        hint.setAttribute('role', 'status');
        saveWorkReadingPosition(transcript);
        transcript.replaceChildren(hint);
      }
      return;
    }

    // A detached foreign child is not a conversation owned by this bot.
    const groups = workTaskGroups(records).groups.filter(g => g.root.botId === scope.botId);

    // Ensure views exist for all known root solo records
    for (const group of groups) {
      const rootRec = group.root;
      if (!rootViews.has(rootRec.id)) {
        const v = makeRootView(rootRec);
        for (const ev of rootRec.events || []) v.accept(ev, { refreshArtifacts: false });
        v.advanceCursor(rootRec.lastSeq);
        v.update(rootRec.status);
        rootViews.set(rootRec.id, v);
      }

      const rootView = rootViews.get(rootRec.id);
      if (rootView) syncPlanButton(rootView, rootRec);
    }

    if (newThreadMode) {
      setArtifactScope('');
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
        setArtifactScope('');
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

    setArtifactScope(focusedRootId);
    const focusedGroup = groups.find(group => group.root.id === focusedRootId);
    for (const record of focusedGroup?.runs || []) {
      if (record.id === focusedRootId || record.artifacts?.length) void loadArtifactsForTask(record.id);
    }
    const activeView = rootViews.get(focusedRootId);
    if (activeView && activeView.root.parentNode !== transcript) {
      mountWorkTranscript(transcript, activeView.root);
      syncFocusedArtifactsToUi(focusedRootId, { autoReveal: false });
      const b = activeView.getSwarmBoard?.() || { title: '', posts: [] };
      dock?.setSubagents?.(activeView.getSubagents?.() || [], { runId: focusedRootId, board: b.posts, boardTitle: b.title });
      if (!activeView.detailsLoaded) void loadDetails(focusedRootId);
    }

    presentPending();
    if (focusedRootId && !newThreadMode) {
      const rootRec = records.find(r => r.id === focusedRootId);
      // A restored approval can precede the full run history. Do not move its
      // decision buttons when the overview gains its first progress step.
      syncOverviewToDock(focusedRootId, { autoReveal: Boolean(rootRec && isActive(rootRec.status)
        && rootRec.status !== 'waiting-approval' && !hasPendingApprovals) });
    }
  }

  const merge = (data, submittedCursors = null) => {
    if (data.deletedIds?.length) removeRunIds(data.deletedIds);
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
      if (rec.detailsLoaded === false && existing?.detailsLoaded) return false;
      return !existing || rec.lastSeq >= existing.lastSeq;
    });

    const combined = new Map(records.map(r => [r.id, r]));
    for (const r of incoming) {
      const prior = combined.get(r.id);
      if (!prior?.events?.length) { combined.set(r.id, {...r,events:retainWorkEvents(r.events || [])}); continue; }
      if (!r.events?.length) { combined.set(r.id,{...prior,...r,events:prior.events}); continue; }
      // Session refreshes send only the events after the view cursor.
      const events = new Map(prior.events.map(ev => [ev.seq, ev]));
      for (const ev of r.events || []) events.set(ev.seq, ev);
      combined.set(r.id, { ...r, events: retainWorkEvents([...events.values()].sort((a, b) => a.seq - b.seq)) });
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
          const isNewEvent = previousCursor !== undefined && ev.seq > previousCursor;
          const accepted = v.accept(ev, { notifyTranslation: isNewEvent, refreshArtifacts: isNewEvent });
          if (accepted && ev.kind === 'subagent' && ev.subagent && rec.id === focusedRootId &&
              !newThreadMode && v.root.parentNode === getTranscript()) {
            dock?.upsertSubagentEvent?.(ev.subagent);
          }
        }
        v.advanceCursor(rec.lastSeq);
        v.update(rec.status);
        if (isActive(rec.status)) connectStream(rec);
        else { streams.get(rec.id)?.close(); streams.delete(rec.id); }
      }
    }

    onRunStates(incoming.filter(rec => rootOf.get(rec.id) === rec.id).map(rec => ({
      id:rec.id, botId:rec.botId, status:rec.status, lastSeq:rec.lastSeq,
      needsVerification:rec.status === 'failed' && isUnverifiedCompletion(rec.error),
    })));
    syncStage();
    syncBusy();
  };

  function observeCatalog(item) {
    if (!scope || newThreadMode || locatingHistory !== null || item.id !== focusedRootId ||
        item.botId !== scope.botId || !Number.isSafeInteger(item.lastSeq)) return;
    const view = rootViews.get(item.id);
    if (!view?.detailsLoaded || item.lastSeq <= view.lastSeq) return;
    // A different window can resume and even finish this task between polls.
    // Fetch its actual events. Never advance the chat cursor from a badge.
    if (view.status !== item.status || !isActive(item.status)) refreshAfterEvent();
  }

  function refreshAfterEvent() {
    // The in-flight snapshot may predate this event. Coalesce only event
    // notifications so slow polls cannot perpetually schedule another poll.
    if (refreshTask) refreshQueued = true;
    else void refresh();
  }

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
        if (ticket === version) {
          refreshTask = null;
          if (refreshQueued) {
            refreshQueued = false;
            void refresh();
          }
        }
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
  let hasPendingApprovals = false;
  let approvalPillScrollSignal = null;
  let approvalPillRaf = 0;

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
        const first = pendingApprovalCards().find(card => !approvalCardInView(card, tr));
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
      if (approvalPillRaf || !hasPendingApprovals) return;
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
    hasPendingApprovals = cards.length > 0;
    const offscreen = cards.filter(card => !approvalCardInView(card, tr));
    if (!offscreen.length) {
      hideApprovalPill();
      return;
    }
    const pill = ensureApprovalPill(tr);
    pill.firstElementChild.innerHTML = `${workSvgIcon('alert', 13)}<span>${offscreen.length} 项待你批准</span>`;
    pill.hidden = false;
  }

  function removeRunIds(ids) {
    const removed = new Set((ids || []).filter(id => id && !deleted.has(id)));
    if (removed.size) onRunsRemoved(removed);
    for (const id of ids || []) {
      deleted.add(id);
      presenter.forget(id);
      streams.get(id)?.close();
      streams.delete(id);
      rootViews.get(id)?.dispose?.();
      rootViews.get(id)?.root.remove();
      rootViews.delete(id);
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
    leaveFresh();
    ++revealVersion;
    locate(null);
    newThreadMode = true;
    focusedRootId = '';
    setArtifactScope('');
    dock?.clear();
    renderNewThreadWelcome();
    onThreadChanged?.({ runId: '', isNewThread: true });
    syncBusy();
    document.getElementById('composerInput')?.focus();
  }

  async function reveal(id) {
    if (!scope || !id) throw new Error('请先打开对应的工作会话');
    leaveFresh();
    const initialFocus = document.activeElement;
    const ticket = version, focusTicket = ++revealVersion, loaded = new Map();
    const current = () => ticket === version && focusTicket === revealVersion;
    const inScope = rec => !rec.groupId && !rec.legacyGroupReadOnly && rec.botId === scope.botId;
    // The draft and input recipient move together when the sidebar already knows this root.
    const known = records.find(r => r.id === id && !deleted.has(id) && inScope(r));
    const knownRoot = known && workTaskGroups(records).rootOf.get(id);
    if (knownRoot && (!known.parentRunId || knownRoot !== id)) {
      locate(null);
      if (newThreadMode || focusedRootId !== knownRoot) {
        dock?.clear();
        focusedRootId = knownRoot;
        newThreadMode = false;
        syncStage(); syncBusy();
        onThreadChanged({runId: knownRoot, isNewThread: false});
      } else syncStage();
    } else {
      // Search can open an older record or a child outside the current page.
      // Its composer becomes editable only after the owning root is known.
      locate(focusTicket); syncStage(); syncBusy();
    }

    const loadOne = async (runId, link = null) => {
      if (loaded.has(runId)) return loaded.get(runId);
      const rec = await requestDetails(runId);
      if (!current()) return null;
      if (!rec || rec.id !== runId || rec.deleted || deleted.has(runId)) throw new Error('该对话已删除或不可用');
      if (link) {
        // A child may have a different assignee. Require both persisted links,
        // and keep the top-level, search and parent-chain scope checks strict.
        const { parent, job } = link;
        const assignee = job.botId || job.assignee;
        if (rec.groupId || rec.legacyGroupReadOnly || (job.parentRunId && parent.id !== job.parentRunId) ||
            (rec.parentRunId && rec.parentRunId !== parent.id) ||
            (assignee && rec.botId !== assignee) ||
            (!inScope(rec) && (!assignee || rec.parentRunId !== parent.id || job.parentRunId !== parent.id))) return null;
      } else if (!inScope(rec)) throw new Error('该对话不可在当前单人工作区打开');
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
      let frontier = [...loaded.values()];
      let unavailable = false;
      while (frontier.length) {
        const pending = new Map();
        for (const parent of frontier) {
          for (const job of parent.assignments || []) {
            if (job?.runId && !loaded.has(job.runId))
              pending.set(job.runId, { parent, job });
          }
        }
        if (!pending.size) break;
        const children = await Promise.allSettled([...pending].map(([childId, link]) => loadOne(childId, link)));
        if (!current()) return null;
        frontier = children.map(result => result.value).filter(Boolean);
        if (frontier.length !== children.length) unavailable = true;
      }
      if (unavailable && current()) showNotice('部分子任务的详情不可用，已保留主对话。', 'info');
      if (!current()) return null;
    } catch (error) {
      if (!current()) return null;
      if (locatingHistory === focusTicket) { locate(null); syncStage(); syncBusy(); }
      throw error;
    } finally {
      dropPlaceholder();
    }

    const runs = [...loaded.values()];
    const rootId = workTaskGroups(runs).rootOf.get(id) || id;
    if (locatingHistory === focusTicket) locate(null);
    // Re-selecting the mounted transcript must keep its member list and open handoff.
    // A different thread gets its own dock when its transcript is mounted.
    if (newThreadMode || focusedRootId !== rootId) dock?.clear();
    newThreadMode = false;
    focusedRootId = rootId;
    merge({ runs });
    syncStage();
    syncBusy();
    const targetNode = rootViews.get(rootId)?.root;
    if (targetNode?.isConnected) {
      // History may arrive after the user has started editing or tabbed to another control.
      const active = document.activeElement;
      if (!active || active === document.body || (active === initialFocus &&
          !active.matches('input,textarea,select') && !active.isContentEditable)) {
        targetNode.focus({ preventScroll: true });
      }
      // Mount already followed the tail or restored reading. A late network
      // response must not pull the user back after they started scrolling.
      targetNode.querySelector('.claude-approval-card')?.scrollIntoView({ block: 'center' });
    }
    onThreadChanged?.({ runId: rootId, isNewThread: false });
    return { runId: id, rootRunId: rootId };
  }

  const close = () => {
    window.removeEventListener('dimension-work-project', syncProjectShortcut);
    leaveFresh();
    dismissHandoff?.();
    cancelPendingStageSync();
    hideApprovalPill();
    dock?.clear();
    controller?.abort();
    loadingDetails.clear();
    detailRequests.clear();
    deleted.clear();
    setArtifactScope('');
    focusedRootId = '';
    newThreadMode = false;
    version++;
    revealVersion++;
    locate(null);
    scope = null;
    clearInterval(poll);
    poll = undefined;
    for (const s of streams.values()) s.close();
    streams.clear();
    disposeAllRootViews();
    rootViews.clear();
    records = [];
    refreshTask = null;
    refreshQueued = false;
    const bar = document.getElementById('workSessionBar');
    if (bar) { bar.replaceChildren(); bar.hidden = true; }
    onBusy(false);
  };

  const open = async next => {
    close();
    void presenter.load();
    scope = { botId: next.botId };
    window.addEventListener('dimension-work-project', syncProjectShortcut);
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

    const [data] = await Promise.all([
      api(`/api/dimension/work/sessions?${query()}`, { signal: controller.signal }).then(data => {
        if (ticket === version) merge(data);
        return data;
      }),
      next.focusRunId ? reveal(next.focusRunId) : null,
    ]);
    if (ticket !== version) return null;
    poll = setInterval(pollTick, POLL_BASE_MS);
    // 切回前台时立刻补一次刷新（后台期间 pollTick 会跳过）。
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && ticket === version) void refresh();
    }, { signal: controller.signal });
    return data;
  };

  function submit(text, quote, expectedOwner, workerSkin = '', recoverAttempt = 0, opening = null, entry = null, scheduledPermission = undefined, continuationAttempt = 0, resolveUnknownAttempt = 0) {
    const botId = expectedOwner || scope?.botId;
    if (!botId || (!opening && !scope)) return Promise.reject(new Error('工作视图尚未就绪，请稍后重试'));
    if (!opening && (locatingHistory !== null || botId !== scope.botId))
      return Promise.reject(new Error('当前任务尚未定位，请稍后发送'));
    const ticket = version, navigation = revealVersion;
    const rec = !opening && !newThreadMode && focusedRootId ? records.find(r => r.id === focusedRootId) : null;
    if (!opening && !newThreadMode && focusedRootId && !rec) return Promise.reject(new Error('找不到所选任务，请重新打开后发送'));
    if (rec?.status === 'stopping') return Promise.reject(new Error('任务正在停止，请等待确认后再发送'));
    let lane;
    if (opening) {
      lane = pendingByOpening.get(opening);
      if (!lane) {
        lane = newInput(botId); pendingByOpening.set(opening, lane);
        if (scope?.botId === botId && newThreadMode && !freshInput) freshInput = lane;
      }
    } else if (rec) {
      lane = pendingByRun.get(rec.id) || newInput(botId, rec.id);
      pendingByRun.set(rec.id, lane);
    } else lane = freshInput ||= newInput(botId);

    const before = lane.tail, create = !before && !lane.id;
    const messageId = entry?.id || crypto.randomUUID();
    const requestKey = id => JSON.stringify([id,text,quote || null,create ? workerSkin : '',recoverAttempt,continuationAttempt,resolveUnknownAttempt]);
    const scheduledId = !before && lane.retry?.key === requestKey(lane.id) ? lane.retry.id : messageId;
    if (create) lane.origin = scheduledId;
    if (entry) onMessageRoute(entry,{requestId:scheduledId,originRequestId:lane.origin || '',runId:lane.id});
    const touchedFresh = freshInput === lane;
    const submittedAt = Date.now(), permission = scheduledPermission===undefined ? pendingPermissionSave(botId) : scheduledPermission;
    // A permission failure can arrive while this message is waiting its turn.
    if (permission) Promise.resolve(permission).catch(() => {});
    ++lane.count;
    if (touchedFresh) onDeliveryPending(lane.count);
    const perform = async () => {
      // Keep the original request ID if a settings save fails before POST.
      // A queued follower must not take over an earlier unconfirmed receipt.
      if (permission && !before && !lane.retry)
        lane.retry = {key:requestKey(lane.id),id:scheduledId};
      if (permission) await permission;
      const id = lane.id;
      if (!create && !id) throw new Error('首条消息尚未确认，未发送补充内容');
      const resume = !create && !before && rec && !isActive(rec.status);
      const key = requestKey(id), requestId = scheduledId;
      if (entry && entry.runId!==id) onMessageRoute(entry,{runId:id});
      lane.retry = {key,id:requestId};
      const endpoint = create ? '/api/dimension/work/runs' :
        '/api/dimension/work/runs/' + encodeURIComponent(id) + (resume ? '/resume' : '/steer');
      const cursors = ticket === version ? Object.fromEntries([...rootViews].map(([rid,v]) => [rid,v.lastSeq])) : {};
      const body = JSON.stringify({ botId, text, quote, deliveryMode:create || resume ? 'queue' : 'steer', requestId, cursors,
        ...(!create && !recoverAttempt && !continuationAttempt && !resolveUnknownAttempt ? {followStatus:true} : {}),
        ...(resume && recoverAttempt ? {recoverAttempt:String(recoverAttempt)} : {}),
        ...(resume && continuationAttempt ? {continuationAttempt:String(continuationAttempt)} : {}),
        ...(resume && resolveUnknownAttempt ? {resolveUnknownAttempt:String(resolveUnknownAttempt)} : {}),
        ...(create && workerSkin ? {workerSkin} : {}) });
      let result;
      for (let attempt = 0; ; attempt++) {
        try {
          result = await api(endpoint, {method:'POST',body});
          if (result?.mode !== 'discuss' && !(result?.run || result)?.id) throw new TypeError('未收到任务编号');
          break;
        } catch (error) {
          // The server can commit the input before its HTTP receipt is lost.
          // Reuse the exact request ID and body. HTTP rejections remain visible.
          if (!attempt) {
            if (error?.status || !(error instanceof TypeError)) throw error;
            continue;
          }
          const unknown = new Error('投递结果尚未确认。原文已放入待核对的消息，请先查收件记录，避免重复发送。',{cause:error});
          unknown.deliveryUnknown = true;
          // Both replies were lost. Look up the original request before
          // offering it as unsent or abandoning its queued follow-ups.
          const receipt = await api('/api/dimension/work/input-receipt?' +
            new URLSearchParams({botId,requestId})).catch(() => null);
          const target = receipt?.runId;
          if (receipt?.accepted !== true || typeof target !== 'string' || !target ||
              (id && target !== id)) throw unknown;
          const confirmed = await api('/api/dimension/work/runs/' +
            encodeURIComponent(target) + '?view=1').catch(() => null);
          if (confirmed?.id !== target || confirmed.botId !== botId ||
              confirmed.groupId || confirmed.legacyGroupReadOnly) throw unknown;
          result = {run:confirmed,ratkinIntent:receipt.ratkinIntent === true};
          break;
        }
      }
      lane.retry = null;
      if (result.mode === 'discuss') { if (ticket === version) await onDiscuss(text,quote); return result; }
      const run = result.run || result;
      if (id && run.id !== id) throw new Error('回执任务与发送目标不一致');
      presenter.start(run.id,run.attempt,submittedAt);
      if (create) {
        if (freshInput === lane) lane.draft = takeUnsentDraft(botId,lane.origin);
        lane.id = run.id; pendingByRun.set(run.id,lane);
      }
      if (ticket === version && scope?.botId === botId) {
        const stay = create ? freshInput === lane && navigation === revealVersion :
          (locatingHistory === null && !newThreadMode && focusedRootId === id);
        if (stay) {
          newThreadMode = false; focusedRootId = run.parentRunId || run.id; ++revealVersion;
        }
        window.dispatchEvent(new CustomEvent('dimension:work-task-started', { detail: { submittedAt } }));
        merge({runs:[run]},cursors);
        // Only this input's acknowledgement may reveal the team. A delayed
        // receipt must not open another task's dock or replay on reload.
        if (stay && result.ratkinIntent === true) dock?.openSubagents?.();
        if (stay && result.handoffPending && isActive(run.status)) showNotice('补充已保存，正在等待 Hermes 停止上一轮。');
        if (stay) onThreadChanged?.({runId:focusedRootId,isNewThread:false,created:create});
      }
      if (create && lane.draft) { bindUnsentDraft(botId,run.id,lane.draft); lane.draft=null; }
      if (create) settleOpeningFiles(botId,lane.origin,run.id);
      onChange();
      return result;
    };
    const posted = before ? before.then(perform) : perform();
    // Install the tail immediately, before a second submit from the same composer.
    lane.tail = posted;
    const finish = () => {
      --lane.count;
      if (lane.tail === posted) lane.tail = null;
      if (freshInput === lane) {
        onDeliveryPending(lane.count);
        if (!lane.count && !lane.id) settleOpeningFiles(botId,lane.origin,'');
        if (!lane.count && lane.id) freshInput = null;
      }
      if (!lane.count && lane.id && !lane.retry && pendingByRun.get(lane.id) === lane) pendingByRun.delete(lane.id);
    };
    return posted.then(r => { finish(); return r; },cause => {
      if (!lane.id && lane.draft) { bindUnsentDraft(botId,'',lane.draft); lane.draft=null; }
      finish();
      const err = new Error(cause?.message || '发送失败',{cause});
      err.deliveryUnknown = !!cause?.deliveryUnknown;
      err.deliveryRunId = lane.id; err.detachedDraft = !lane.id && freshInput!==lane; throw err;
    });
  }

  return {
    presenter,
    openingRequestId: botId=>freshInput?.botId===botId && !freshInput.id && freshInput.count ? freshInput.origin||'' : '',
    open,
    close,
    submit,
    submitNewFor(botId,text,quote,workerSkin = '',opening = {},entry = null, permission = undefined) {
      return submit(text,quote,botId,workerSkin,0,opening,entry,permission);
    },
    refresh,
    observeCatalog,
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
    currentRunId: owner => (newThreadMode || (owner && scope?.botId !== owner) ? '' : focusedRootId),
    currentRunScope: () => {
      const row = !newThreadMode && focusedRootId && records.find(r => r.id === focusedRootId);
      return row ? {runId: row.id, botId: row.botId, groupId: row.groupId || ''} : null;
    },
    isNewThread: () => newThreadMode,
    reloadArtifacts: targetId => {
      const id = targetId || focusedRootId;
      if (!id) return;
      const { groups } = workTaskGroups(records);
      const grp = groups.find(g => g.root.id === id);
      if (grp) {
        for (const r of grp.runs) void loadArtifactsForTask(r.id, true);
      } else {
        void loadArtifactsForTask(id, true);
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
      if (locatingHistory !== null || newThreadMode || !focusedRootId) return;
      const target = records.find(r => r.id === focusedRootId && r.status !== 'stopping' && isActive(r.status));
      if (target) return handleAction('cancel', target.id);
    },
  };
}
