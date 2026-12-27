// Right-side Work Studio Panel:
// 1. Overview Card (1:1 Clean Floating Rounded Card with 3 collapsible sections: 进度 / 产物 / 上传文件)
// 2. Live Canvas (HTML / SVG hot-reload + Desktop/Mobile viewport toggle + Dev Server localhost preview + Time-Machine v1/v2 rollback)
// 3. File Diff Restore & Sandbox Sync + Group Member Thought Inspector
import { mergeMemberStep, subagentNeedsReview } from './work-rollup-stream.js';
import { createChangeDiff } from './change-diff-ui.js';
import { createWorkUsageSection } from './context-usage-ui.js';
import { copyMessageText, messageActionNotice } from './message-context-ui.js';
import { renderRichMessage } from './markdown-lite.js';
import { svgIcon } from './ui-icons.js';
import { isRunWorkspace } from './work-task-groups.js';
import { downloadWorkArtifact } from './work-artifact-download.js';
import {
  USER_RATKIN_PETS,
  getSelectedLeader,
  cycleSelectedLeader,
  getRatkinDisplayProfile,
  applyRatkinAvatarToImg,
  rerollRatkinSeed,
  resolveRatkinMotion,
} from './ratkin-avatar-engine.js';
import { TOASTER_SVG, createHiveToasterRelay } from './work-pet-prompt-fx.js';

// A repair draft describes the remaining work. Repeating a completed
// "create file" instruction would demand a second write at acceptance.
function repairAssignment(text, handoff, turn) {
  if (!handoff || handoff.turn !== turn || !Array.isArray(handoff.receipts)) return text;
  const paths = new Set(handoff.receipts.filter(r=>r?.ok===true && r.tool==='write_file' &&
    r.file_proof?.scope==='project' && /^[a-f0-9]{64}$/i.test(r.file_proof.sha256) &&
    typeof r.target==='string').map(r=>r.target));
  if (!paths.size) return text;
  const groups = repairGroups(text,paths);
  if (!groups) return text;
  // Give each listed output its own verb. A successful write for one name
  // must never discharge an adjacent file sharing the original verb.
  for (const group of groups.reverse()) {
    if (!group.names.some(name=>paths.has(name))) continue;
    const parts = group.names.map((name,i)=>
      (paths.has(name) ? '核对已有文件 ' : group.verb.trimEnd()+' ') + group.raw[i]);
    text=text.slice(0,group.start)+parts.join('；')+text.slice(group.end);
  }
  return text;
}

function repairGroups(text,known=new Set()) {
  const groups=[];
  const action=/创建|生成|新建|写入|写到|另存为|保存为|输出到|\b(?:create|generate|write|save as)\s+/gi;
  const file=/^(["'\x60“「]?)([\p{L}\p{N}_][\p{L}\p{N}_.-]{0,110}?\.[a-zA-Z0-9]{1,12})(["'\x60”」]?)(?=$|\s|[。，；！？;!?,、]|和|与|及|以及|后|并|再|然后)/u;
  const startsAction=new RegExp('^(?:'+action.source+')','i');
  const proven=[...known].filter(name=>name && !/[\r\n]/.test(name)).sort((a,b)=>b.length-a.length);
  function parseFile(tail) {
    const quote=/^["'\x60“「]/.exec(tail)?.[0]||'';
    const close=({'“':'”','「':'」'}[quote]??quote);
    for (const name of proven) {
      const raw=quote+name+close;
      if (tail.startsWith(raw) && /^(?:$|\s|[。，；！？;!?,、]|和|与|及|以及|后|并|再|然后)/.test(tail.slice(raw.length)))
        return [raw,quote,name,close];
    }
    return file.exec(tail);
  }
  for (const hit of text.matchAll(action)) {
    if (groups.length && hit.index<groups.at(-1).end) continue;
    if (/(?:不要|无需|不再|不|勿|不得|禁止|不可|不能|不允许|别|避免|严禁|\bnot|don't|\bnever|\bavoid)\s*$/i.test(text.slice(0,hit.index))) return null;
    const group={start:hit.index,verb:hit[0],names:[],raw:[]};
    let tail=text.slice(hit.index+hit[0].length).trimStart();
    for (;;) {
      const part=parseFile(tail);
      if (!part || part[3]!==({'“':'”','「':'」'}[part[1]]??part[1]) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(part[2])) return null;
      group.names.push(part[2]);
      group.raw.push(part[0]);
      tail=tail.slice(part[0].length);
      group.end=text.length-tail.length;
      const join=/^\s*(?:和|与|以及|及|、|，|,|and\b)\s*/i.exec(tail);
      if (!join) break;
      tail=tail.slice(join[0].length);
      if (startsAction.test(tail)) break;
      if (/[，,]/.test(join[0])) {
        if (/^(?:保留|读取|读回|核对|检查|不要|禁止|勿|无需|不再|删除|不改|不写|跳过|再|并|然后|完成)/.test(tail)) break;
        if (!parseFile(tail)) {
          if (/^[^\s，。；,;]*[./\\]/.test(tail)) return null;
          break;
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

function repairWriteBoundary(original, remaining, handoff) {
  // A truncated first reply can leave no tool receipts. An explicit file
  // assignment still limits the next attempt, even before the first write.
  const receipts=Array.isArray(handoff?.receipts) ? handoff.receipts : null;
  const wrote=receipts?.some(r=>r?.ok===true && r.tool==='write_file');
  const groups=repairGroups(remaining);
  // Prose requests such as “生成摘要” use the same verbs as file creation.
  const fileHint=/[.][a-z0-9]+|[\\\/]|文件|目录|路径|\b(?:file|folder|directory|path)\b/i.test(original);
  if (!wrote && !handoff?.omitted_possible_effects &&
      (groups?.length===0 || (groups===null && !fileHint))) return '';
  const review='\n【补做可写文件】[]\n本轮只读核对，尚未确认可写文件。请列出缺失项和待确认路径，不得写入或委派修改。';
  if (!receipts || handoff.omitted_possible_effects || handoff.omitted_receipts ||
      (wrote && original===remaining) || remaining.length>200 ||
      receipts.some(r=>r?.tool==='write_file' && r.ok!==true)) return review;
  const names=groups?.flatMap(g=>g.names);
  if (!names?.length || names.length>16) return review;
  const used=new Set(receipts.filter(r=>r?.ok).map(r=>String(r.target).toLowerCase()));
  for (const name of names) {
    const key=name.toLowerCase();
    if (used.has(key)) return review;
    used.add(key);
  }
  return '\n【补做可写文件】'+JSON.stringify(names)+
    '\n只用 write_file 逐个保存清单内文件，每个文件都要读回核对。需要比较字节时可单独运行 sha256sum 文件名 文件名。';
}

// Batch recovery may reference only explicit filenames from the original
// assignment. Never copy a worker response, error or tool arguments into chat.
function batchRepairPlan(runId, members, entries) {
  const files=new Map(), existing=new Map();
  let complete=true;
  for (const m of members) {
    const entry=entries.get(m.agent_id);
    const h=entry?.handoff;
    const task=String(entry?.prompt||'').split('【你的专属负责分片】：').at(-1).trim();
    if (!runId || entry?.runId!==runId || entry.kind!=='swarm' || entry.source!=='builtin' ||
        m.turn!==1 || entry.turnCount!==m.turn || h?.turn!==m.turn || h.outcome!=='blocked' ||
        m.memberActivity!==h.memberActivity || !Array.isArray(h.receipts) ||
        h.omitted_possible_effects || h.omitted_receipts || !task || entry.prompt.length>=4000 ||
        /禁止|不要|不得|无需|只读|仅核对|改名|改为|如果|若|\b(?:if|never|avoid|not)\b/i.test(task)) {
      complete=false;
      continue;
    }
    const names=repairGroups(task)?.flatMap(g=>g.names);
    if (!names?.length) { complete=false; continue; }
    if (h.memberActivity==='wrote') {
      const writes=h.receipts.filter(r=>r?.tool==='write_file');
      if (!writes.length || h.receipts.some(r=>r?.tool!=='write_file' && r?.tool!=='read_file') ||
          writes.some(r=>r.ok!==true || r.file_proof?.scope!=='project' ||
            !/^[a-f0-9]{64}$/i.test(r.file_proof.sha256) || !names.includes(r.target))) {
        complete=false;
        continue;
      }
      for (const r of writes) existing.set(r.target.toLowerCase(),r.target);
    } else if (h.memberActivity!=='no_tool' || h.receipts.length) {
      complete=false;
      continue;
    }
    for (const name of names) files.set(name.toLowerCase(),name);
  }
  // A sibling may mention the same output with different casing on Windows.
  for (const key of existing.keys()) files.delete(key);
  return {files:[...files.values()],existing:[...existing.values()],
    scoped:complete && existing.size>0 && files.size<=16};
}

const DOCK_SVG_PATHS = {
  windowPop: '<rect x="2.25" y="3" width="11.5" height="10" rx="1.75"/><path d="M2.25 6h11.5M5 4.5h.01M7 4.5h.01"/>',
  globe: '<circle cx="8" cy="8" r="5.75"/><path d="M2.5 8h11M8 2.25c1.7 1.65 2.55 3.57 2.55 5.75S9.7 12.1 8 13.75C6.3 12.1 5.45 10.18 5.45 8S6.3 3.9 8 2.25Z"/>',
  external: '<path d="M9.5 2.75h3.75v3.75"/><path d="m7.25 8.75 6-6"/><path d="M12.25 9.25v2.5a1.5 1.5 0 0 1-1.5 1.5h-6.5a1.5 1.5 0 0 1-1.5-1.5v-6.5a1.5 1.5 0 0 1 1.5-1.5h2.5"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.35-3.4"/><path d="M13.25 2.75v2.5h-2.5"/>',
  close: '<path d="m4.25 4.25 7.5 7.5m0-7.5-7.5 7.5"/>',
};

function dockSvgIcon(name, size = 13) {
  const body = DOCK_SVG_PATHS[name];
  if (!body) return svgIcon(name, size);
  return `<svg class="ui-svg-icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

const BROWSER_SESSION = '/api/dimension/work/browser-session';
const DOCK_WIDTH_KEY = 'dimension-work-dock-width';
const DOCK_WIDE_WIDTH_KEY = 'dimension-work-dock-wide-width';

const BROWSER_QUICK_LINKS = [
  { title: 'GitHub', url: 'https://github.com', desc: '代码仓库与 Issue' },
  { title: 'MDN 文档', url: 'https://developer.mozilla.org/zh-CN/', desc: 'Web / JS / CSS 参考' },
  { title: 'cppreference', url: 'https://en.cppreference.com/w/', desc: 'C++ 标准库文档' },
  { title: 'Bing 搜索', url: 'https://cn.bing.com', desc: '资料与报错检索' },
  { title: 'Bilibili', url: 'https://www.bilibili.com', desc: '技术视频与教程' },
];

function normalizeBrowserInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  if (!/\s/.test(s) && /^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(s)) return `https://${s}`;
  return `https://cn.bing.com/search?q=${encodeURIComponent(s)}`;
}

const el = (tag, className = '', text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.svg']);
const SVG_EXTS = new Set(['.svg']);
const HTML_EXTS = new Set(['.html', '.htm']);
const MD_EXTS = new Set(['.md', '.markdown']);
const CODE_EXTS = new Set([
  '.html', '.htm', '.svg', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.json', '.py', '.cpp', '.hpp', '.c', '.h', '.rs', '.go', '.java', '.ps1', '.sh',
  '.bat', '.cmd', '.patch', '.diff', '.yaml', '.yml', '.toml', '.sql', '.xml',
]);

const TRI_ICONS = {
  chev: '<svg class="work-tri-chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 6.25 3.5 3.5 3.5-3.5"/></svg>',
  code: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="m5.2 5.2-3 2.8 3 2.8M10.8 5.2l3 2.8-3 2.8M9.1 3.5 6.9 12.5"/></svg>',
  doc: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M4.25 2.25h5.2L12.75 5.5v8.25a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1Z"/><path d="M9.25 2.4v3.2h3.2M5.75 8.5h4.5M5.75 11h3"/></svg>',
  folder: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M2.25 4.5A1.5 1.5 0 0 1 3.75 3h2.6a1.5 1.5 0 0 1 1.15.54l.9 1.08h3.85a1.5 1.5 0 0 1 1.5 1.5v5.63a1 1 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5V4.5Z"/></svg>',
  image: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.6"/><circle cx="5.75" cy="6.25" r="1.05"/><path d="m2.75 11.5 3.1-3.1a.9.9 0 0 1 1.25 0l2.1 2.1 1.4-1.4a.9.9 0 0 1 1.25 0l1.65 1.65"/></svg>',
  globe: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.75"/><path d="M2.5 8h11M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75c-1.6-1.6-2.4-3.5-2.4-5.75S6.4 3.85 8 2.25Z"/></svg>',
};

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function appendCacheBust(rawUrl, token) {
  if (!rawUrl) return '';
  const sep = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${sep}_t=${encodeURIComponent(String(token))}`;
}

function extractPortLabel(url) {
  try {
    const u = new URL(url);
    return u.port ? `:${u.port}` : u.host;
  } catch {
    return url;
  }
}

/** 不可逆操作的危险确认：优先使用应用内对话框，不存在时退回 window.confirm。 */
async function confirmDangerAction({ title, message, confirmLabel }) {
  if (window.__dimensionConfirm) {
    return Boolean(await window.__dimensionConfirm({ title, message, confirmLabel, danger: true }));
  }
  return window.confirm(`${title}\n\n${message}`);
}

function cleanStemLabel(filename) {
  const s = String(filename || '').trim();
  if (!s) return '未命名产物';
  const dot = s.lastIndexOf('.');
  return dot > 0 ? s.slice(0, dot) : s;
}

function upperExtBadge(file) {
  const raw = String(file?.extension || '').replace(/^\./, '').trim();
  if (raw) return raw.toUpperCase();
  const m = String(file?.name || '').match(/\.([^.]+)$/);
  return m ? m[1].toUpperCase() : 'FILE';
}

function wrapSvgAsHtmlDoc(svgSource) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:transparent;overflow:auto;}
    svg{max-width:96vw;max-height:94vh;width:auto;height:auto;}
  </style></head><body>${svgSource}</body></html>`;
}

export function createWorkArtifactsDock({
  api,
  onVisibilityChange,
  onLayoutChange,
  onBrowserTabsChange,
  onSubagentsChange,
  onCheckpointRestored,
  onManualRefresh,
  onPickProjectCwd,
  onSideChatIntervened,
  onSubagentDraft,
  onQuoteBrowserContext,
  getCurrentRunId,
  getBotName,
  getBotAvatar,
  getBots,
  getProviderGroups,
  getActiveBotId,
  getProjectCwd,
  getLatestUserInput,
  getAdvisorInfo,
  setAdvisorSlot,
  onSelectAdvisorSkin,
  onBotPromoted,
  onNotify,
} = {}) {
  const host = document.getElementById('workDock');
  if (!host) {
    return {
      isOpen: () => false, openArtifacts: () => {}, openOverview: () => {}, openInspector: () => {},
      openSideChat: () => {}, setActiveRunId: () => {},
      openCanvas: () => {}, openCanvasGraph: async () => {}, attachCanvasRun: async () => {},
      ensureCanvasSaved: async () => true, setCanvasWorkLink: () => {}, refreshCanvasLibrary: () => {},
      openDesktop: () => {}, openBrowserUrl: () => {}, openBrowserNewTab: () => {}, openBrowserTab: () => {},
      closeBrowserTab: () => {}, getBrowserTabs: () => [], toggleBrowser: () => {},
      syncAgentBrowser: () => {}, takeoverBrowserEngine: async () => ({ ok: false }),
      updateArtifacts: () => {}, updateOverview: () => {}, updateInspector: () => {},
      registerDevServerUrl: () => {}, openDevServerUrl: () => {},
      syncNativeOverlay: () => {},
      openSubagents: () => {}, toggleSubagents: () => false, upsertSubagentEvent: () => {}, setSubagents: () => {},
      clearSubagents: () => {}, getSubagents: () => [],
      close: () => {}, clearWorkState: () => {}, clear: () => {},
    };
  }

  let shellTab = 'home'; // 'home' | 'subagents' | 'canvas' | `web-<n>`
  let activeTab = 'overview'; // sub-tab inside default Home page: 'overview' | 'artifacts' | 'inspector'
  let viewMode = 'preview'; // 'preview' | 'source' | 'changes' | 'sandbox' | 'devserver'
  let viewportMode = 'desktop'; // 'desktop' | 'mobile'
  let currentRunId = '';
  let files = [];
  let fileChanges = [];
  let observations = [];
  let sandboxCheckouts = [];
  let checkpoints = [];
  let progressSteps = [];
  let uploadedItems = [];
  let overviewProjectPath = '';
  let overviewOutcome = null;
  let overviewUsage = null;
  const modelUsage=createWorkUsageSection({api,el,makeSection:makeTriSection});
  const verifyingRuns = new Set();
  let expandEarlierSteps = false;
  let checkView = 'recent';
  let activeCheckpointId = '';
  let devServerUrl = '';
  let selectedFileUrl = '';
  let showByproducts = false;
  let overviewActions = null;
  let inspectorData = null;
  let previewSessionId = '';
  let webviewListener = null;
  let refreshWarning = '';
  let sourceCache = new Map();
  let checkpointFileCache = new Map();
  let manualRefreshTick = 0;
  let lastRenderedSignature = '';

  // Embedded multi-tab native browser state
  const MAX_WEB_TABS = 24;
  let nativeBrowserReady = false;
  let nativeEnginePane = false;
  let wantedEngineTab = null;
  let mountedEngineTab = null;
  let enginePaneBusy = false;
  let engineStateTimer = 0;
  let lastActivatedNativeTabId = '';
  let lastWebTabId = '';
  let lastSentBoundsKey = '';
  let webTabSeq = 0;
  const webTabs = []; // { id, url, title, loading, canGoBack, canGoForward, error, isAgentSync? }
  const pendingContextReqs = new Map();
  let browserSessionReady = false;
  let lastSavedBrowserSession = '';
  let pendingBrowserSession = '';
  let inFlightBrowserSession = '';
  let sessionChangedBeforeRestore = false;
  const baselineBrowserSession = JSON.stringify({ tabs: [], lastTabId: '', openTabId: '' });
  let takeoverBusy = false;
  let takeoverRevision = 0;

  // Subagents & Antigravity Swarm Ratkin QQ state
  const subagentOrder = [];
  const subagentMap = new Map();
  const swarmBoardPosts = [];
  let swarmBoardTitle = '';
  let swarmBoardRunId = '';
  const BOARD_VIEW_ID = '__swarm_board__';
  let activeSubagentId = '';
  let subagentViewMode = 'list'; // 'list' | 'thread' | 'board'
  let subagentHasUnread = false;
  let subagentRenderTimer = 0;
  let showDismissedRatkins = false;
  let hiveDemoToggle = false;
  const recentMotionHints = new Map(); // id -> { type: 'dispatched'|'completed'|'posted', until: number }
  let pendingToasterCue = null; // { mode: 'dispatch'|'receive', targetId: string }
  let hiveToasterCueTimer = 0;
  const hiveToasterRelay = createHiveToasterRelay();
  let hiveDomRefs = { leaderStage: null, toasterBtn: null, cellMap: new Map() };

  function markMotionHint(id, type, ttlMs = 2600) {
    if (!id) return;
    recentMotionHints.set(String(id), { type, until: Date.now() + ttlMs });
  }

  function getMotionHint(id) {
    const rec = recentMotionHints.get(String(id));
    if (!rec) return {};
    if (Date.now() > rec.until) {
      recentMotionHints.delete(String(id));
      return {};
    }
    return {
      justDispatched: rec.type === 'dispatched',
      justCompleted: rec.type === 'completed',
      justPosted: rec.type === 'posted',
    };
  }

  function queueHiveToasterCue(mode, targetId = '') {
    pendingToasterCue = { mode, targetId: String(targetId || '') };
    if (hiveToasterCueTimer) return;
    hiveToasterCueTimer = window.setTimeout(() => {
      hiveToasterCueTimer = 0;
      const cue = pendingToasterCue;
      pendingToasterCue = null;
      if (!cue || host.hidden || shellTab !== 'subagents' || subagentViewMode !== 'list') return;
      runHiveToasterCue(cue.mode, cue.targetId);
    }, 110);
  }

  function runHiveToasterCue(mode = 'dispatch', targetId = '') {
    const toasterEl = hiveDomRefs.toasterBtn;
    const leaderEl = hiveDomRefs.leaderStage;
    if (!toasterEl || !toasterEl.isConnected) return Promise.resolve(false);
    let cellEl = targetId ? hiveDomRefs.cellMap.get(targetId) : null;
    if (!cellEl || !cellEl.isConnected) {
      for (const node of hiveDomRefs.cellMap.values()) {
        if (node && node.isConnected) { cellEl = node; break; }
      }
    }
    if (mode === 'receive') {
      return hiveToasterRelay.playReceive({
        sourceEl: cellEl,
        toasterEl,
        leaderEl,
        onReceived: () => {
          if (leaderEl && leaderEl.isConnected) {
            leaderEl.classList.remove('is-leader-cheer');
            void leaderEl.offsetWidth;
            leaderEl.classList.add('is-leader-cheer');
            window.setTimeout(() => leaderEl.classList.remove('is-leader-cheer'), 900);
          }
        },
      });
    }
    return hiveToasterRelay.playDispatch({
      leaderEl,
      toasterEl,
      targetEl: cellEl,
      onDelivered: () => {
        if (cellEl && cellEl.isConnected) {
          const sprite = cellEl.querySelector('.wb-hive-pawn');
          if (sprite) {
            sprite.classList.remove('yayo-cheer');
            void sprite.offsetWidth;
            sprite.classList.add('yayo-cheer');
            window.setTimeout(() => sprite.classList.remove('yayo-cheer'), 1200);
          }
        }
      },
    });
  }

  // Sync advisor card whenever user switches side-chat pet skin from bottom companion bar
  window.addEventListener('dimension-pet-skin', () => {
    if (!host.hidden && shellTab === 'subagents' && subagentViewMode === 'list') {
      renderSubagentsPane();
    }
  });

  window.addEventListener('dimension-pet-profile', event => {
    const card = subagentsBody.querySelector('.wb-hive-core.is-advisor');
    if (!card) return;
    const advisor = resolveAdvisorVisual(event.detail);
    card.querySelector('.wb-hive-core-name').textContent = advisor.name;
    card.querySelector('.wb-hive-core-sub').textContent = advisor.role;
    const portrait = card.querySelector('.wb-hive-skin-dot[data-skin-key=""] img');
    if (portrait) portrait.src = advisor.defaultPetPortrait;
  });

  const compactWidthKey = 'dimension-work-dock-compact-width-ratio';
  const savedSize = (key, min, max) => {
    try {
      const value = Number(localStorage.getItem(key));
      if (value >= min && value <= max) return value;
    } catch {}
    return null;
  };
  const preferences = new Map([
    [DOCK_WIDTH_KEY, savedSize(DOCK_WIDTH_KEY, 320, 880)],
    [DOCK_WIDE_WIDTH_KEY, savedSize(DOCK_WIDE_WIDTH_KEY, 320, 1240)],
    [compactWidthKey, savedSize(compactWidthKey, 0.30, 0.60)]
  ]);
  const isWideShellTab = () => shellTab !== 'home' && shellTab !== 'subagents';
  const splitBounds = () => {
    const width = host.parentElement.clientWidth;
    if (width < 740) {
      // Persist a proportion for narrow windows without overwriting desktop widths.
      const min = Math.min(286, Math.round(width * .39));
      const max = Math.max(min, Math.min(Math.round(width * .54), width - Math.min(320, Math.round(width * .535))));
      return {compact:true, key:compactWidthKey, min, max, initial:Math.round(width * .435), scale:width || 1};
    }
    const wide = isWideShellTab();
    const max = Math.min(wide ? 1240 : 880, width - 420, Math.round(innerWidth * (wide ? 0.72 : 0.6)));
    return {compact:false, key:wide ? DOCK_WIDE_WIDTH_KEY : DOCK_WIDTH_KEY, min:320,
      max:Math.max(320,max), initial:wide ? 720 : 440, scale:1};
  };
  const clampSize = (bounds, value) => Math.max(bounds.min, Math.min(bounds.max, Math.round(value)));
  const splitSize = bounds => {
    const saved = preferences.get(bounds.key);
    return clampSize(bounds, saved == null ? bounds.initial : saved * bounds.scale);
  };

  host.innerHTML = '';
  const resizer = el('div', 'work-dock-resizer');
  resizer.setAttribute('role', 'separator');
  resizer.setAttribute('aria-controls', host.id);
  resizer.tabIndex = 0;
  let drag = null;

  // --- Left-Edge Hand-Journal Bookmark Index Strip ---
  const bookmarkRail = el('nav', 'wb-bookmarks');
  bookmarkRail.setAttribute('aria-label', '工坊书签标签页');
  const browserTabsWrap = el('div', 'wb-tabs thin-scroll');

  const homeShellBtn = el('button', 'wb-tab is-pinned is-tone-home is-active');
  homeShellBtn.type = 'button';
  homeShellBtn.dataset.shellTab = 'home';
  homeShellBtn.title = '默认页：工坊任务概览、实时画布、Diff 与成员思路';
  homeShellBtn.innerHTML = `<span class="wb-tab-ico" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.2 8 2.6l5.5 4.6v5.8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V7.2Z"/><path d="M6.2 14V9.4h3.6V14"/></svg></span><span class="wb-tab-label">主页</span>`;

  const subagentsShellBtn = el('button', 'wb-tab is-pinned is-tone-subagents');
  subagentsShellBtn.type = 'button';
  subagentsShellBtn.dataset.shellTab = 'subagents';
  subagentsShellBtn.innerHTML = `<span class="wb-tab-ico" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="4.8" r="2.2"/><circle cx="11.5" cy="4.8" r="2.2"/><path d="M3.4 8.2a4.6 4.6 0 0 0 9.2 0c0-2-1.7-3.4-4.6-3.4S3.4 6.2 3.4 8.2Z"/></svg></span><span class="wb-tab-label">鼠族</span><span class="wb-tab-badge" hidden></span>`;
  const subagentsBadgeEl = subagentsShellBtn.querySelector('.wb-tab-badge');

  const canvasShellBtn = el('button', 'wb-tab is-pinned is-tone-canvas');
  canvasShellBtn.type = 'button';
  canvasShellBtn.dataset.shellTab = 'canvas';
  canvasShellBtn.title = 'DimensionImage · 可视化自动化流程蓝图（多模型协作、读取资料、获取信息与打包复用）';
  canvasShellBtn.innerHTML = `<span class="wb-tab-ico" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="1.8" y="2.4" width="4.2" height="3.6" rx="1"/><rect x="10" y="2.4" width="4.2" height="3.6" rx="1"/><rect x="5.9" y="10.2" width="4.2" height="3.6" rx="1"/><path d="M6 4.2h4M8 4.2v6"/></svg></span><span class="wb-tab-label">蓝图</span>`;

  const dynamicTabsSlot = el('div', 'wb-dynamic-tabs');
  browserTabsWrap.append(homeShellBtn, subagentsShellBtn, canvasShellBtn, dynamicTabsSlot);

  const newTabBtn = el('button', 'wb-newtab', '＋');
  newTabBtn.type = 'button';
  newTabBtn.title = '新建内置浏览器标签页';
  newTabBtn.setAttribute('aria-label', '新建浏览器标签页');
  bookmarkRail.append(browserTabsWrap, newTabBtn);

  // --- Main Paper Shell (overflow:hidden inside; outer dock stays overflow:visible for hanging bookmark tabs) ---
  const shellMain = el('div', 'wb-shell');
  const chromeSpacer = el('div', 'work-dock-keyrow');
  chromeSpacer.setAttribute('aria-hidden', 'true');

  const makeCloseBtn = () => {
    const b = el('button', 'work-dock-close', '收起');
    b.type = 'button';
    b.title = '收起右侧工作区 (Esc)';
    b.setAttribute('aria-label', '收起右侧工作区');
    return b;
  };
  const closeBtnHome = makeCloseBtn();
  const closeBtnSubagents = makeCloseBtn();
  closeBtnSubagents.dataset.petTransfer = '';
  const closeBtnWeb = makeCloseBtn();

  // --- Horizontal Browser Tab Strip (familiar top tabs when using built-in browser) ---
  const browserTabStrip = el('div', 'wb-browser-tabstrip');
  browserTabStrip.hidden = true;
  browserTabStrip.setAttribute('role', 'tablist');
  browserTabStrip.setAttribute('aria-label', '内置浏览器标签栏');
  const browserTabStripList = el('div', 'wb-bstrip-list thin-scroll');
  const browserTabStripNewBtn = el('button', 'wb-bstrip-new', '＋');
  browserTabStripNewBtn.type = 'button';
  browserTabStripNewBtn.title = '新建标签页 (Ctrl+T)';
  browserTabStripNewBtn.setAttribute('aria-label', '新建浏览器标签页');
  browserTabStrip.append(browserTabStripList, browserTabStripNewBtn);

  // --- Browser Navigation & Address Bar (shown when an embedded web tab is active) ---
  const navBar = el('div', 'wb-navbar');
  navBar.hidden = true;
  const navBackBtn = el('button', 'wb-nav-btn', '←');
  navBackBtn.type = 'button'; navBackBtn.title = '后退';
  const navFwdBtn = el('button', 'wb-nav-btn', '→');
  navFwdBtn.type = 'button'; navFwdBtn.title = '前进';
  const navReloadBtn = el('button', 'wb-nav-btn');
  navReloadBtn.type = 'button'; navReloadBtn.title = '刷新';
  navReloadBtn.innerHTML = dockSvgIcon('refresh', 13);
  const urlForm = el('form', 'wb-url-form');
  const urlInput = el('input', 'wb-url-input');
  urlInput.type = 'text';
  urlInput.autocomplete = 'off';
  urlInput.spellcheck = false;
  urlInput.placeholder = '输入网址（如 github.com / localhost:5173）或直接搜索…';
  urlInput.setAttribute('aria-label', '内置浏览器地址栏');
  urlForm.append(urlInput);
  const takeoverBtn = el('button', 'wb-tool-btn is-takeover', '接管此页');
  takeoverBtn.type = 'button';
  const quoteCtxBtn = el('button', 'wb-tool-btn is-quote');
  quoteCtxBtn.type = 'button'; quoteCtxBtn.title = '把当前网页标题、链接与选中内容发送到左侧输入框';
  quoteCtxBtn.innerHTML = `${svgIcon('sparkles', 12)}<span>引用</span>`;
  const devtoolsBtn = el('button', 'wb-tool-btn', '调试');
  devtoolsBtn.type = 'button'; devtoolsBtn.title = '打开 Chromium 开发者工具 (DevTools)';
  const openExtBtn = el('button', 'wb-tool-btn');
  openExtBtn.type = 'button'; openExtBtn.title = '在系统默认浏览器中打开';
  openExtBtn.innerHTML = dockSvgIcon('external', 12);
  navBar.append(navBackBtn, navFwdBtn, navReloadBtn, urlForm, takeoverBtn, quoteCtxBtn, devtoolsBtn, openExtBtn, closeBtnWeb);

  // --- Pane A: Default Home Page (Original Work Dock: Overview / Live Canvas / Inspector) ---
  const homeShellPane = el('div', 'wb-pane wb-pane-home');
  const header = el('header', 'work-dock-head');
  const tabBar = el('div', 'work-dock-tabs');
  const ovTabBtn = el('button', 'work-dock-tab is-active', '任务概览');
  ovTabBtn.type = 'button';
  const artTabBtn = el('button', 'work-dock-tab', '实时画布');
  artTabBtn.type = 'button';
  const inspTabBtn = el('button', 'work-dock-tab', '成员思路');
  inspTabBtn.type = 'button';
  inspTabBtn.hidden = true;
  tabBar.append(ovTabBtn, artTabBtn, inspTabBtn);
  header.append(tabBar, closeBtnHome);

  // 1. Overview Pane: Clean Floating Rounded Card (进度 / 产物 / 上传文件)
  const ovPane = el('div', 'work-dock-pane is-overview thin-scroll');

  // 2. Live Canvas & Artifacts Pane
  const artPane = el('div', 'work-dock-pane is-artifacts');
  artPane.hidden = true;
  const selectorBar = el('div', 'work-dock-selector');
  const checkpointStrip = el('div', 'work-dock-checkpoints');
  checkpointStrip.hidden = true;
  const actionStrip = el('div', 'work-dock-actions');
  const stage = el('div', 'work-dock-stage thin-scroll');
  artPane.append(selectorBar, checkpointStrip, actionStrip, stage);

  // 3. Inspector Pane (Read-only member live thought & tool stream)
  const inspPane = el('div', 'work-dock-pane is-inspector');
  inspPane.hidden = true;
  const inspHero = el('div', 'work-inspector-hero');
  const inspNote = el('div', 'work-inspector-note', '只读成员思路视图 · 如需调整方向，请在左侧主窗口直接说明');
  const inspBody = el('div', 'work-inspector-host thin-scroll');
  inspPane.append(inspHero, inspNote, inspBody);
  homeShellPane.append(header, ovPane, artPane, inspPane);

  // --- Pane A2: Model Canvas Blueprint & Circuit Editor Tab ---
  const canvasShellPane = el('div', 'wb-pane wb-pane-canvas');
  canvasShellPane.hidden = true;
  // 蓝图画布模块约 140 KB，第一次打开画布（或有画布任务挂入）时才加载。
  // 未加载时没有打开的蓝图，所以 deactivate / ensureSaved / refreshLibrary 可以直接返回。
  let canvasReal = null;
  let canvasLoading = null;
  let pendingWorkLink;
  const loadCanvas = () => {
    if (canvasReal) return Promise.resolve(canvasReal);
    canvasLoading ||= import('./model-canvas-ui.js').then(({ createModelCanvasPane }) => {
      canvasReal = createModelCanvasPane({
        api,
        host: canvasShellPane,
        getBots,
        getProviderGroups,
        getActiveBotId,
        getProjectCwd,
        getLatestUserInput,
        onCloseDock: () => close(),
        onBotPromoted,
        onNotify: onNotify || (msg => messageActionNotice(msg)),
      });
      if (pendingWorkLink !== undefined) canvasReal.setWorkLink(pendingWorkLink);
      return canvasReal;
    }).catch((err) => {
      canvasLoading = null;
      (onNotify || messageActionNotice)(err?.message || '蓝图画布加载失败，请稍后重试');
      throw err;
    });
    return canvasLoading;
  };
  const modelCanvasCtrl = {
    activate: () => loadCanvas().then(c => c.activate()),
    deactivate: () => canvasReal?.deactivate(),
    refreshLibrary: () => (canvasReal ? canvasReal.refreshLibrary() : Promise.resolve()),
    getActiveGraph: () => canvasReal?.getActiveGraph() ?? null,
    openGraph: (...args) => loadCanvas().then(c => c.openGraph(...args)),
    attachRun: (...args) => loadCanvas().then(c => c.attachRun(...args)),
    ensureSaved: (canvasId = '') => (canvasReal ? canvasReal.ensureSaved(canvasId) : Promise.resolve(true)),
    setWorkLink: (linkCtx) => { if (canvasReal) canvasReal.setWorkLink(linkCtx); else pendingWorkLink = linkCtx; },
  };

  // --- Pane A1: Ratkin QQ Collaboration Panel ---
  const subagentsShellPane = el('div', 'wb-pane wb-pane-subagents');
  subagentsShellPane.hidden = true;
  const subagentsHeader = el('header', 'work-dock-head wb-sub-head');
  const subagentsBackBtn = el('button', 'wb-sub-back-btn');
  subagentsBackBtn.type = 'button';
  subagentsBackBtn.hidden = true;
  subagentsBackBtn.setAttribute('aria-label', '返回鼠族');
  subagentsBackBtn.innerHTML = `<span aria-hidden="true">←</span><span>鼠族</span>`;
  subagentsBackBtn.onclick = () => {
    subagentViewMode = 'list';
    renderSubagentsPane();
  };
  const subagentsTitleWrap = el('div', 'wb-sub-title-wrap');
  const subagentsHeadAvatar = el('img', 'wb-sub-head-avatar');
  subagentsHeadAvatar.alt = '';
  subagentsHeadAvatar.hidden = true;
  const subagentsTitleEl = el('div', 'wb-sub-title', '鼠族');
  const subagentsSummaryEl = el('span', 'wb-sub-summary', '');
  subagentsTitleWrap.append(subagentsHeadAvatar, subagentsTitleEl, subagentsSummaryEl);
  const subagentsHeadActions = el('div', 'wb-sub-head-actions');
  const subagentsHeadExtra = el('div', 'wb-sub-head-extra');
  subagentsHeadActions.append(subagentsHeadExtra, closeBtnSubagents);
  subagentsHeader.append(subagentsBackBtn, subagentsTitleWrap, subagentsHeadActions);

  const subagentsTabStrip = el('div', 'wb-sub-quickbar thin-scroll');
  subagentsTabStrip.hidden = true;
  subagentsTabStrip.setAttribute('role', 'tablist');
  subagentsTabStrip.setAttribute('aria-label', '切换子任务会话');
  const subagentsBody = el('div', 'wb-sub-body thin-scroll');

  // Minimal interactive composer pinned at bottom when viewing an active builtin subagent
  const subComposerForm = el('form', 'wb-sub-composer');
  subComposerForm.hidden = true;
  const composerRow = el('div', 'composer-row');
  const subComposerInput = el('textarea', 'wb-sub-composer-input thin-scroll');
  subComposerInput.rows = 1;
  subComposerInput.autocomplete = 'off';
  subComposerInput.placeholder = '继续向该子智能体发送指令…';
  subComposerInput.setAttribute('aria-label', '向子智能体发送指令');
  const subInterruptLabel = el('label', 'wb-sub-interrupt-toggle');
  subInterruptLabel.title = '立即打断当前轮次并优先执行新指令';
  const subInterruptCheck = el('input');
  subInterruptCheck.type = 'checkbox';
  subInterruptLabel.append(subInterruptCheck, el('span', '', '打断'));
  const subSendBtn = el('button', 'send-btn wb-sub-send-btn');
  subSendBtn.setAttribute('aria-label', '发送');
  subSendBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 12.75V3.5m-3.75 3.75L8 3.5l3.75 3.75"/></svg>';
  subSendBtn.type = 'submit';
  composerRow.append(subComposerInput, subInterruptLabel, subSendBtn);
  subComposerForm.append(composerRow);
  const subDrafts = new Map();
  let subDraftKey = '', subSending = false;
  function updateSubInput() {
    subComposerInput.style.height = '';
    const height = Math.min(160, subComposerInput.scrollHeight);
    subComposerInput.style.height = Math.max(36, height) + 'px';
    composerRow.classList.toggle('is-multiline', height > 40);
    subSendBtn.disabled = subSending || !subComposerInput.value.trim();
  }
  subComposerInput.oninput = updateSubInput;
  subComposerInput.onkeydown = event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!subSendBtn.disabled) subComposerForm.requestSubmit();
  };

  subagentsShellPane.append(subagentsHeader, subagentsTabStrip, subagentsBody, subComposerForm);

  // --- Pane B: Embedded Native WebView2 Browser Tab ---
  const webShellPane = el('div', 'wb-pane wb-pane-web');
  webShellPane.hidden = true;
  const webStatusBanner = el('div', 'wb-web-status');
  webStatusBanner.hidden = true;
  const webStartPage = el('div', 'wb-startpage thin-scroll');
  const webViewport = el('div', 'wb-viewport');
  webViewport.hidden = true;
  const webFallback = el('div', 'wb-fallback');
  webFallback.hidden = true;
  webViewport.append(webFallback);
  webShellPane.append(webStatusBanner, webStartPage, webViewport);

  shellMain.append(chromeSpacer, browserTabStrip, navBar, homeShellPane, subagentsShellPane, canvasShellPane, webShellPane);
  host.append(resizer, bookmarkRail, shellMain);

  const postNativeBrowser = payload => {
    try { window.chrome?.webview?.postMessage({ source: 'dimension-browser', ...payload }); return true; }
    catch { return false; }
  };

  const getActiveWebTab = () => webTabs.find(t => t.id === shellTab) || null;

  function browserSessionSnapshot() {
    return JSON.stringify({
      tabs: webTabs.map(({ id, url, title, isAgentSync }) => ({ id, url, title, isAgentSync })),
      lastTabId: lastWebTabId,
      openTabId: host.hidden ? '' : getActiveWebTab()?.id || '',
    });
  }

  async function saveBrowserSession() {
    if (!api || inFlightBrowserSession || !pendingBrowserSession) return;
    try {
      while (pendingBrowserSession) {
        const snapshot = pendingBrowserSession;
        pendingBrowserSession = '';
        inFlightBrowserSession = snapshot;
        await api(BROWSER_SESSION, { method: 'PUT', body: snapshot, keepalive: snapshot.length < 16000 });
        lastSavedBrowserSession = snapshot;
      }
    } catch {
      // Retain the live state. A later tab change retries the current snapshot.
      lastSavedBrowserSession = '';
    } finally {
      inFlightBrowserSession = '';
    }
  }

  function rememberBrowserTabs() {
    if (!api) return;
    const snapshot = browserSessionSnapshot();
    if (!browserSessionReady) {
      sessionChangedBeforeRestore ||= snapshot !== baselineBrowserSession;
      return;
    }
    if (snapshot === (inFlightBrowserSession || lastSavedBrowserSession)) {
      pendingBrowserSession = '';
      return;
    }
    if (snapshot === pendingBrowserSession) return;
    pendingBrowserSession = snapshot;
    void saveBrowserSession();
  }

  async function restoreBrowserTabs() {
    if (!api) return;
    try {
      const saved = await api(BROWSER_SESSION);
      if (sessionChangedBeforeRestore || webTabs.length || !Array.isArray(saved?.tabs)) return;
      for (const row of saved.tabs.slice(0, MAX_WEB_TABS)) {
        const seq = Number(/^web-([1-9][0-9]{0,11})$/.exec(row?.id)?.[1]);
        if (!Number.isSafeInteger(seq) || webTabs.some(tab => tab.id === row.id)) continue;
        const url = typeof row.url === 'string' && /^https?:\/\//i.test(row.url) ? row.url : '';
        webTabSeq = Math.max(webTabSeq, seq);
        webTabs.push({ id: row.id, url, title: String(row.title || ''), isAgentSync: row.isAgentSync === true,
          loading: Boolean(url && nativeBrowserReady), canGoBack: false, canGoForward: false, error: '' });
        if (url && nativeBrowserReady) postNativeBrowser({ action: 'create', id: row.id, url, activate: false });
      }
      if (webTabs.some(tab => tab.id === saved.lastTabId)) lastWebTabId = saved.lastTabId;
      if (host.hidden && webTabs.some(tab => tab.id === saved.openTabId)) openShellTab(saved.openTabId);
      else renderBrowserTabBar();
      lastSavedBrowserSession = browserSessionSnapshot();
    } catch {
      // Browser tabs still work if storage is temporarily unavailable.
    } finally {
      browserSessionReady = true;
      if ((sessionChangedBeforeRestore || webTabs.length) && !lastSavedBrowserSession) rememberBrowserTabs();
    }
  }

  const notifyBrowserTabs = () => {
    rememberBrowserTabs();
    if (!onBrowserTabsChange) return;
    onBrowserTabsChange({
      tabs: webTabs.map(t => ({
        id: t.id,
        url: t.url || '',
        title: t.title || (t.url ? extractPortLabel(t.url) : '新标签页'),
        loading: Boolean(t.loading),
        isAgentSync: Boolean(t.isAgentSync),
      })),
      activeTabId: shellTab,
      isOpen: !host.hidden,
      isBrowserActive: !host.hidden && Boolean(getActiveWebTab()),
    });
  };

  const hasBlockingOverlay = () => {
    if (document.hidden || host.hidden) return true;
    if (document.querySelector('dialog[open]')) return true;
    return Boolean(document.querySelector(
      '#clientSettings:not([hidden]), #modal:not([hidden]), #globalSearchModal:not([hidden]), ' +
      '#drawer:not([hidden]), #publicWorkbenchModal:not([hidden]), #chatImageLightbox:not([hidden]), .modal:not([hidden]), ' +
      '#modelMenu:not([hidden]), #reviewMenu:not([hidden]), #createMenu:not([hidden]), ' +
      '#brandModeMenu:not([hidden]), #sidebarFilterMenu:not([hidden]), #workPlusMenu:not([hidden]), #workEngineBar:not([hidden]), #workPersonaMenu:not([hidden]), ' +
      '#botContextMenu:not([hidden]), #botGroupMenu:not([hidden]), ' +
      '.hcp-popover:not([hidden]), .work-cli-popover:not([hidden]), [data-cli-picker-open="true"], .context-menu:not([hidden])'
    ));
  };

  let boundsRaf = 0;
  const syncNativeBrowserBoundsNow = (force = false) => {
    boundsRaf = 0;
    const activeWeb = getActiveWebTab();
    const engine = Boolean(activeWeb?.engineSessionId);
    watchOverlays(Boolean(nativeBrowserReady && !host.hidden && activeWeb?.url));
    selectEngineTab(nativeEnginePane && !host.hidden && engine ? activeWeb : null);
    const wantVisible = Boolean(
      nativeBrowserReady &&
      !host.hidden &&
      activeWeb &&
      activeWeb.url &&
      (!engine || mountedEngineTab === activeWeb) &&
      !webViewport.hidden &&
      !hasBlockingOverlay()
    );
    if (!wantVisible) {
      if (nativeBrowserReady) {
        const key = `0:${activeWeb?.id || ''}`;
        if (force || lastSentBoundsKey !== key) {
          lastSentBoundsKey = key;
          postNativeBrowser({ action: 'set-bounds', id: activeWeb?.id || '', x: 0, y: 0, width: 0, height: 0, visible: false });
        }
      }
      return;
    }
    const rect = webViewport.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const x = Math.round(rect.left * dpr);
    const y = Math.round(rect.top * dpr);
    const w = Math.max(0, Math.round(rect.width * dpr));
    const h = Math.max(0, Math.round(rect.height * dpr));
    if (w < 16 || h < 16) {
      const key = `0:${activeWeb.id}`;
      if (force || lastSentBoundsKey !== key) {
        lastSentBoundsKey = key;
        postNativeBrowser({ action: 'set-bounds', id: activeWeb.id, x: 0, y: 0, width: 0, height: 0, visible: false });
      }
      return;
    }
    const key = `1:${activeWeb.id}:${engine}:${x},${y},${w},${h}`;
    if (!force && lastSentBoundsKey === key) return;
    lastSentBoundsKey = key;
    postNativeBrowser({
      action: 'set-bounds',
      id: activeWeb.id,
      x,
      y,
      width: w,
      height: h,
      visible: true,
      engine,
    });
  };
  const scheduleNativeBoundsSync = (force = false) => {
    if (force) lastSentBoundsKey = '';
    if (!boundsRaf) boundsRaf = requestAnimationFrame(() => syncNativeBrowserBoundsNow(force));
  };

  // Listen to native WebView2 embedded browser bridge
  if (window.chrome?.webview) {
    window.chrome.webview.addEventListener('message', event => {
      const msg = event?.data;
      if (!msg || msg.source !== 'dimension-browser') return;
      if (msg.action === 'ready' && msg.native) {
        nativeBrowserReady = true;
        nativeEnginePane = Boolean(msg.enginePane);
        lastSentBoundsKey = '';
        for (const t of webTabs) {
          if (t.url && !t.engineSessionId) {
            t.loading = true;
            postNativeBrowser({ action: 'create', id: t.id, url: t.url, activate: shellTab === t.id });
          }
        }
        renderActiveWebPane();
        scheduleNativeBoundsSync(true);
        return;
      }
      if (msg.action === 'tab-state') {
        const tab = webTabs.find(t => t.id === msg.id);
        if (!tab) return;
        if (msg.url && msg.url !== 'about:blank') tab.url = msg.url;
        if (typeof msg.title === 'string' && msg.title.trim()) tab.title = msg.title.trim();
        tab.loading = Boolean(msg.loading);
        tab.canGoBack = Boolean(msg.canGoBack);
        tab.canGoForward = Boolean(msg.canGoForward);
        tab.error = typeof msg.error === 'string' ? msg.error : '';
        renderBrowserTabBar();
        if (shellTab === tab.id) renderActiveWebPane({ keepUrlFocus: true });
        return;
      }
      if (msg.action === 'new-tab-request' && msg.url) {
        openBrowserTabWithUrl(msg.url);
        return;
      }
      if (msg.action === 'context-captured') {
        const resolver = pendingContextReqs.get(msg.reqId);
        if (resolver) {
          pendingContextReqs.delete(msg.reqId);
          resolver(msg.ok ? msg.context : null);
        }
      }
    });
    postNativeBrowser({ action: 'hello' });
  }

  // Keep native child WebView2 cleanly aligned (including when sidebar collapses/resizes and shifts rect.left)
  const viewportResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => scheduleNativeBoundsSync())
    : null;
  viewportResizeObserver?.observe(webViewport);
  const sidebarElForBounds = document.getElementById('sidebar');
  if (sidebarElForBounds) viewportResizeObserver?.observe(sidebarElForBounds);
  document.getElementById('app')?.addEventListener('transitionend', event => {
    if (event.propertyName === 'grid-template-columns') scheduleNativeBoundsSync();
  });
  document.getElementById('workspace')?.addEventListener('transitionend', event => {
    if (event.propertyName === 'grid-template-columns') scheduleNativeBoundsSync();
  });
  const overlayObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(() => scheduleNativeBoundsSync())
    : null;
  // Watch obstructions only while a native page actually needs compositing.
  // Keep listening while a dialog covers it so closing restores the page.
  let watching = false;
  function watchOverlays(enabled) {
    if (watching === enabled || !overlayObserver || !document.body) return;
    watching = enabled;
    if (!enabled) return overlayObserver.disconnect();
    overlayObserver.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['hidden', 'open', 'class', 'data-cli-picker-open'],
    });
  }
  document.addEventListener('visibilitychange', () => scheduleNativeBoundsSync());

  const notifyVisibility = (open, reflow = true) => {
    onVisibilityChange?.(open);
    if (reflow) onLayoutChange?.(open);
    notifyBrowserTabs();
    scheduleNativeBoundsSync();
    if (open) setTimeout(() => scheduleNativeBoundsSync(), 260);
  };

  const cleanupPreviewHost = () => {
    if (webviewListener) {
      window.chrome?.webview?.removeEventListener('message', webviewListener);
      webviewListener = null;
    }
    if (previewSessionId) {
      try { window.chrome?.webview?.postMessage({ source: 'dimension-preview', action: 'close', id: previewSessionId, url: '' }); } catch {}
      previewSessionId = '';
    }
  };

  const syncWidthVar = () => {
    const workspace = host.parentElement;
    if (!workspace) return;
    const open = !host.hidden;
    const bounds = splitBounds();
    const {min, max} = bounds;
    if (drag && (!open || drag.key !== bounds.key)) stopDrag(false);
    const size = drag ? clampSize(bounds, drag.size) : splitSize(bounds);
    workspace.classList.toggle('has-work-dock', open);
    workspace.classList.toggle('work-dock-compact', open && bounds.compact);
    workspace.classList.toggle('work-dock-short', open && workspace.clientHeight < 390);
    host.classList.toggle('is-wide-tab', isWideShellTab());
    workspace.style.setProperty('--work-dock-width', open ? size + 'px' : '0px');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', '调整右侧面板宽度');
    resizer.setAttribute('aria-valuemin', String(min));
    resizer.setAttribute('aria-valuemax', String(max));
    resizer.setAttribute('aria-valuenow', String(size));
    resizer.setAttribute('aria-valuetext', size + ' 像素');
    resizer.title = '左右拖动或按 ← → 调整宽度，双击或按回车恢复默认';
    notifyVisibility(open);
  };

  const workspaceObserver = new ResizeObserver(() => {
    if (!host.hidden) syncWidthVar();
  });
  workspaceObserver.observe(host.parentElement);

  function saveSplit(bounds, size) {
    const value = size == null ? null : clampSize(bounds, size) / bounds.scale;
    preferences.set(bounds.key, value);
    try {
      if (value == null) localStorage.removeItem(bounds.key);
      else localStorage.setItem(bounds.key, String(value));
    } catch {}
    syncWidthVar();
  }
  function stopDrag(commit) {
    const active = drag;
    if (!active) return;
    drag = null;
    document.body.classList.remove('is-resizing-work-dock');
    if (resizer.hasPointerCapture(active.id)) resizer.releasePointerCapture(active.id);
    if (commit && active.moved && active.key === splitBounds().key) saveSplit(splitBounds(), active.size);
  }
  resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    event.preventDefault();
    const bounds = splitBounds();
    const size = splitSize(bounds);
    resizer.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId, key:bounds.key, start:event.clientX, initial:size, size};
    document.body.classList.add('is-resizing-work-dock');
  });
  resizer.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const delta = drag.start - event.clientX;
    if (!drag.moved && Math.abs(delta) < 2) return;
    drag.moved = true;
    drag.size = drag.initial + delta;
    syncWidthVar();
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) {
    resizer.addEventListener(type, event => {
      if (drag?.id !== event.pointerId) return;
      stopDrag(type === 'pointerup');
      syncWidthVar();
    });
  }
  resizer.addEventListener('dblclick', () => saveSplit(splitBounds(), null));
  resizer.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || drag) return;
    const bounds = splitBounds();
    const {min, max} = bounds;
    const step = event.shiftKey ? 48 : 16;
    let value = splitSize(bounds);
    if (event.key === 'ArrowLeft') value += step;
    else if (event.key === 'ArrowRight') value -= step;
    else if (event.key === 'Home') value = min;
    else if (event.key === 'End') value = max;
    else if (event.key === 'Enter') value = null;
    else return;
    event.preventDefault();
    event.stopPropagation();
    saveSplit(bounds, value);
  });

  window.addEventListener('resize', () => {
    if (!host.hidden) syncWidthVar();
    scheduleNativeBoundsSync();
  });

  const notify = msg => {
    if (onNotify) onNotify(msg);
    else messageActionNotice(msg);
  };

  const resolveActiveRunId = () => String(currentRunId || getCurrentRunId?.() || '').trim();

  async function engineCommand(tab, command, url) {
    try {
      return await api('/api/dimension/browser-engine/pane', {
        method: 'POST',
        body: JSON.stringify({ sessionId: tab.engineSessionId, command, url }),
      });
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  function updateEngineTab(tab, data) {
    if (data?.ok !== true) return;
    const next = {
      url: data.url || tab.url,
      title: data.title || tab.title,
      loading: Boolean(data.loading),
      canGoBack: Boolean(data.canGoBack),
      canGoForward: Boolean(data.canGoForward),
      manualControl: Boolean(data.manualControl),
      error: '',
    };
    if (Object.entries(next).every(([key, value]) => tab[key] === value)) return;
    Object.assign(tab, next);
    renderBrowserTabBar();
    if (getActiveWebTab() === tab) renderActiveWebPane({ keepUrlFocus: true });
  }

  function pollEngineTab(tab) {
    clearTimeout(engineStateTimer);
    engineStateTimer = setTimeout(async () => {
      if (mountedEngineTab !== tab || wantedEngineTab !== tab) return;
      if (takeoverBusy) { pollEngineTab(tab); return; }
      const revision = takeoverRevision;
      const data = await engineCommand(tab, 'state');
      if (mountedEngineTab !== tab || wantedEngineTab !== tab) return;
      if (revision !== takeoverRevision) { pollEngineTab(tab); return; }
      if (data?.closed) {
        mountedEngineTab = null;
        tab.error = data.error;
        renderActiveWebPane({ keepUrlFocus: true });
        return;
      }
      updateEngineTab(tab, data);
      pollEngineTab(tab);
    }, 800);
  }

  function selectEngineTab(tab) {
    wantedEngineTab = tab;
    if (enginePaneBusy || wantedEngineTab === mountedEngineTab || tab?.error) return;
    enginePaneBusy = true;
    clearTimeout(engineStateTimer);
    const previous = mountedEngineTab;
    void (async () => {
      if (previous) {
        await engineCommand(previous, 'detach');
        mountedEngineTab = null;
      }
      if (tab && wantedEngineTab === tab) {
        const data = await engineCommand(tab, 'attach');
        if (data?.ok) {
          mountedEngineTab = tab;
          updateEngineTab(tab, data);
          pollEngineTab(tab);
        } else {
          tab.error = data?.error || '无法显示代理的浏览器页面';
        }
      }
      enginePaneBusy = false;
      if (getActiveWebTab()?.engineSessionId) renderActiveWebPane({ keepUrlFocus: true });
      scheduleNativeBoundsSync(true);
    })();
  }

  async function takeoverBrowserEngine() {
    const tab = getActiveWebTab();
    if (!nativeBrowserReady || !tab?.url || host.hidden || hasBlockingOverlay()) return { ok: false };
    if (!tab.engineSessionId) {
      syncNativeBrowserBoundsNow(true);
      return { ok: postNativeBrowser({ action: 'focus', id: tab.id }) };
    }
    if (takeoverBusy || mountedEngineTab !== tab) return { ok: false };
    takeoverBusy = true;
    takeoverRevision++;
    takeoverBtn.disabled = true;
    const data = await engineCommand(tab, tab.manualControl ? 'release' : 'takeover');
    takeoverBusy = false;
    if (data?.ok) {
      if (!webTabs.includes(tab) && data.manualControl) void engineCommand(tab, 'release');
      updateEngineTab(tab, data);
    } else notify(data?.error || '无法接管当前网页');
    if (getActiveWebTab()) renderActiveWebPane({ keepUrlFocus: true });
    return data;
  }

  function renderBrowserTabBar() {
    homeShellBtn.classList.toggle('is-active', shellTab === 'home');
    subagentsShellBtn.classList.toggle('is-active', shellTab === 'subagents');
    canvasShellBtn.classList.toggle('is-active', shellTab === 'canvas');
    updateSubagentsBadge();
    dynamicTabsSlot.replaceChildren();
    browserTabStripList.replaceChildren();
    for (let i = 0; i < webTabs.length; i++) {
      const tab = webTabs[i];
      const active = shellTab === tab.id;
      const toneClass = `is-tone-web-${i % 3}`;
      const labelText = tab.title || (tab.url ? extractPortLabel(tab.url) : '新标签页');
      const tipText = tab.url ? `${tab.title || tab.url}\n${tab.url}` : '新标签页';

      // 1) Left-edge bookmark strip
      const btn = el('button', `wb-tab is-web ${toneClass}${active ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.shellTab = tab.id;
      btn.title = tipText;
      const dot = el('span', `wb-tab-dot${tab.loading ? ' is-loading' : ''}`);
      const label = el('span', 'wb-tab-label', labelText);
      const closeX = el('span', 'wb-tab-x', '×');
      closeX.title = '关闭标签页';
      closeX.setAttribute('role', 'button');
      closeX.setAttribute('aria-label', `关闭 ${labelText}`);
      closeX.onclick = e => {
        e.stopPropagation();
        closeWebTab(tab.id);
      };
      btn.onclick = () => setShellTab(tab.id);
      btn.onauxclick = e => {
        if (e.button === 1) { e.preventDefault(); closeWebTab(tab.id); }
      };
      btn.append(dot, label, closeX);
      dynamicTabsSlot.append(btn);

      // 2) Top horizontal browser tab strip
      const hTab = el('button', `wb-bstrip-tab ${toneClass}${active ? ' is-active' : ''}`);
      hTab.type = 'button';
      hTab.setAttribute('role', 'tab');
      hTab.setAttribute('aria-selected', String(active));
      hTab.dataset.webTabId = tab.id;
      hTab.title = tipText;
      const hDot = el('span', `wb-bstrip-dot${tab.loading ? ' is-loading' : ''}`);
      const hTitle = el('span', 'wb-bstrip-title', labelText);
      const hClose = el('span', 'wb-bstrip-close', '×');
      hClose.title = '关闭标签页';
      hClose.setAttribute('role', 'button');
      hClose.setAttribute('aria-label', `关闭 ${labelText}`);
      hClose.onclick = e => {
        e.stopPropagation();
        closeWebTab(tab.id);
      };
      hTab.onclick = () => setShellTab(tab.id);
      hTab.onauxclick = e => {
        if (e.button === 1) { e.preventDefault(); closeWebTab(tab.id); }
      };
      hTab.append(hDot, hTitle, hClose);
      browserTabStripList.append(hTab);
      if (active) {
        requestAnimationFrame(() => hTab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }));
      }
    }
    notifyBrowserTabs();
  }

  function renderStartPage(tab) {
    webStartPage.replaceChildren();
    const hero = el('div', 'wb-start-hero');
    hero.append(
      el('h3', 'wb-start-title', '工坊内置 WebView2 浏览器'),
      el('p', 'wb-start-sub', '在右侧浏览网页，使用「引用」把内容发给工坊。')
    );

    const quickForm = el('form', 'wb-start-search');
    const qInput = el('input', 'wb-start-input');
    qInput.type = 'text';
    qInput.placeholder = '输入网址或搜索词，回车即达…';
    const qGo = el('button', 'wb-start-go', '前往');
    qGo.type = 'submit';
    quickForm.onsubmit = e => {
      e.preventDefault();
      const target = normalizeBrowserInput(qInput.value);
      if (target) navigateWebTab(tab.id, target);
    };
    quickForm.append(qInput, qGo);

    const grid = el('div', 'wb-quick-grid');
    if (devServerUrl) {
      const devCard = el('button', 'wb-quick-card is-dev');
      devCard.type = 'button';
      devCard.append(el('strong', '', `本地开发服务 ${extractPortLabel(devServerUrl)}`), el('span', '', devServerUrl));
      devCard.onclick = () => navigateWebTab(tab.id, devServerUrl);
      grid.append(devCard);
    }
    for (const item of BROWSER_QUICK_LINKS) {
      const card = el('button', 'wb-quick-card');
      card.type = 'button';
      card.append(el('strong', '', item.title), el('span', '', item.desc));
      card.onclick = () => navigateWebTab(tab.id, item.url);
      grid.append(card);
    }

    webStartPage.append(hero, quickForm, grid);
  }

  function renderActiveWebPane({ keepUrlFocus = false } = {}) {
    const tab = getActiveWebTab();
    if (!tab) return;
    const canOperate = nativeBrowserReady && (!tab.engineSessionId || mountedEngineTab === tab);
    navBackBtn.disabled = !canOperate || !tab.canGoBack;
    navFwdBtn.disabled = !canOperate || !tab.canGoForward;
    navReloadBtn.disabled = !canOperate || !tab.url;
    takeoverBtn.hidden = !nativeBrowserReady || !tab.url;
    takeoverBtn.disabled = !canOperate || takeoverBusy;
    takeoverBtn.textContent = tab.manualControl ? '交还代理' : '接管此页';
    takeoverBtn.title = tab.manualControl ? '允许代理继续操作当前网页' : '在当前标签页手动操作';
    navReloadBtn.innerHTML = dockSvgIcon(tab.loading ? 'close' : 'refresh', 13);
    navReloadBtn.title = tab.loading ? '停止加载' : '刷新';
    quoteCtxBtn.disabled = !tab.url;
    devtoolsBtn.hidden = !nativeBrowserReady || Boolean(tab.engineSessionId);
    devtoolsBtn.disabled = !tab.url;
    openExtBtn.disabled = !tab.url;

    if (!keepUrlFocus || document.activeElement !== urlInput) {
      urlInput.value = tab.url || '';
    }

    if (tab.error) {
      webStatusBanner.textContent = tab.error;
      webStatusBanner.hidden = false;
    } else {
      webStatusBanner.hidden = true;
    }

    if (!tab.url) {
      webStartPage.hidden = false;
      webViewport.hidden = true;
      webFallback.hidden = true;
      renderStartPage(tab);
      scheduleNativeBoundsSync();
      return;
    }

    webStartPage.hidden = true;
    webViewport.hidden = false;
    if (nativeBrowserReady) {
      webFallback.hidden = true;
      webFallback.replaceChildren();
      if (!tab.engineSessionId && lastActivatedNativeTabId !== tab.id) {
        lastActivatedNativeTabId = tab.id;
        postNativeBrowser({ action: 'activate', id: tab.id });
      }
      scheduleNativeBoundsSync();
      setTimeout(scheduleNativeBoundsSync, 120);
    } else {
      // Non-native fallback (e.g. headless browser smoke test or web dev mode)
      webFallback.hidden = false;
      const isLocalDev = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(tab.url);
      webFallback.replaceChildren();
      if (isLocalDev) {
        const frame = document.createElement('iframe');
        frame.className = 'wb-fallback-iframe';
        frame.src = tab.url;
        frame.title = tab.title || tab.url;
        webFallback.append(frame);
      } else {
        const box = el('div', 'wb-fallback-card');
        box.append(
          el('strong', '', '内置浏览器需在桌面客户端中渲染外网页面'),
          el('p', '', tab.url),
        );
        const ext = el('a', 'wb-start-go', '在新窗口中打开');
        ext.href = tab.url;
        ext.target = '_blank';
        ext.rel = 'noopener noreferrer';
        box.append(ext);
        webFallback.append(box);
      }
    }
  }

  function navigateWebTab(tabId, rawInput) {
    const tab = webTabs.find(t => t.id === tabId);
    if (!tab) return;
    const normalized = normalizeBrowserInput(rawInput);
    if (!normalized) return;
    if (tab.engineSessionId) {
      if (mountedEngineTab === tab) void applyEngineCommand(tab, 'navigate', normalized);
      else if (tab.error) openBrowserTabWithUrl(normalized);
      return;
    }
    tab.url = normalized;
    tab.error = '';
    tab.loading = nativeBrowserReady;
    if (!tab.title || tab.title === '新标签页') {
      tab.title = extractPortLabel(normalized);
    }
    if (nativeBrowserReady) {
      postNativeBrowser({ action: 'navigate', id: tab.id, url: normalized, activate: shellTab === tab.id });
    }
    renderBrowserTabBar();
    if (shellTab === tab.id) renderActiveWebPane();
  }

  function ensureWebTabCapacity() {
    while (webTabs.length >= MAX_WEB_TABS) {
      const victim = webTabs.find(t => t.id !== shellTab) || webTabs[0];
      if (!victim) break;
      const idx = webTabs.indexOf(victim);
      if (idx >= 0) webTabs.splice(idx, 1);
      if (lastActivatedNativeTabId === victim.id) lastActivatedNativeTabId = '';
      if (lastWebTabId === victim.id) lastWebTabId = '';
      disposeBrowserTab(victim);
    }
  }

  function openBrowserTabWithUrl(rawUrl = '', { activate = true, title = '', isAgentSync = false, engineSessionId = '' } = {}) {
    const cleanUrl = rawUrl ? normalizeBrowserInput(rawUrl) : '';
    ensureWebTabCapacity();
    const id = `web-${++webTabSeq}`;
    const tab = {
      id,
      url: cleanUrl,
      title: String(title || '').trim() || (cleanUrl ? extractPortLabel(cleanUrl) : '新标签页'),
      loading: Boolean(cleanUrl && nativeBrowserReady),
      canGoBack: false,
      canGoForward: false,
      error: '',
      isAgentSync: Boolean(isAgentSync),
      engineSessionId,
    };
    webTabs.push(tab);
    if (cleanUrl && nativeBrowserReady && !engineSessionId) {
      postNativeBrowser({ action: 'create', id, url: cleanUrl, activate: Boolean(activate) });
    }
    if (activate) {
      openShellTab(id);
      if (!cleanUrl) {
        setTimeout(() => { urlInput.focus(); urlInput.select(); }, 30);
      }
    } else {
      renderBrowserTabBar();
    }
    return id;
  }

  function disposeBrowserTab(tab) {
    if (tab.engineSessionId) {
      if (tab.manualControl) void engineCommand(tab, 'release');
    } else if (nativeBrowserReady) {
      postNativeBrowser({ action: 'close', id: tab.id });
    }
  }

  function closeWebTab(tabId) {
    const idx = webTabs.findIndex(t => t.id === tabId);
    if (idx < 0) return;
    const [closedTab] = webTabs.splice(idx, 1);
    if (lastActivatedNativeTabId === tabId) lastActivatedNativeTabId = '';
    if (lastWebTabId === tabId) lastWebTabId = webTabs[idx]?.id || webTabs[idx - 1]?.id || '';
    disposeBrowserTab(closedTab);
    if (shellTab === tabId) {
      const next = webTabs[idx] || webTabs[idx - 1];
      if (next) {
        setShellTab(next.id);
      } else if (!document.getElementById('app')?.classList.contains('is-work-shell')) {
        // Chat 模式下关掉最后一个网页标签时直接收起右侧栏，避免停在空 Work 主页
        shellTab = 'home';
        homeShellPane.hidden = false;
        canvasShellPane.hidden = true;
        webShellPane.hidden = true;
        browserTabStrip.hidden = true;
        navBar.hidden = true;
        renderBrowserTabBar();
        close({ byUser: true });
      } else {
        setShellTab('home');
      }
    } else {
      renderBrowserTabBar();
    }
  }

  function syncAgentBrowser(urlOrPayload, title = '', opts = {}) {
    let rawUrl = '';
    let rawTitle = '';
    let options = opts || {};
    if (urlOrPayload && typeof urlOrPayload === 'object') {
      rawUrl = urlOrPayload.url || '';
      rawTitle = urlOrPayload.title || '';
      options = urlOrPayload;
    } else {
      rawUrl = urlOrPayload || '';
      rawTitle = title || '';
    }
    const cleanUrl = normalizeBrowserInput(rawUrl);
    if (!cleanUrl) return '';
    const engineSessionId = nativeEnginePane && typeof options.sessionId === 'string' ? options.sessionId : '';
    const currentTab = getActiveWebTab();
    const autoReveal = Boolean(options.autoReveal || options.open) &&
      (!currentTab?.manualControl || currentTab.engineSessionId === engineSessionId);
    const forceNewTab = Boolean(options.newTab);

    let tab = engineSessionId
      ? webTabs.find(t => t.engineSessionId === engineSessionId)
      : (forceNewTab ? null : webTabs.find(t => t.url === cleanUrl && !t.engineSessionId));
    if (!tab && !forceNewTab) {
      // 如果当前正停在一个空白新标签页，优先填入这个空白页，避免留下多余空白标签
      const activeBlank = webTabs.find(t => t.id === shellTab && !t.url);
      if (activeBlank) tab = activeBlank;
    }

    if (!tab) {
      return openBrowserTabWithUrl(cleanUrl, {
        activate: autoReveal,
        title: rawTitle,
        isAgentSync: true,
        engineSessionId,
      });
    }

    const urlChanged = tab.url !== cleanUrl;
    tab.url = cleanUrl;
    tab.error = '';
    tab.isAgentSync = true;
    if (engineSessionId) tab.engineSessionId = engineSessionId;
    if (String(rawTitle || '').trim()) {
      tab.title = String(rawTitle).trim();
    } else if (urlChanged || !tab.title || tab.title === '新标签页') {
      tab.title = extractPortLabel(cleanUrl);
    }
    if (urlChanged && nativeBrowserReady && !tab.engineSessionId) {
      tab.loading = true;
      postNativeBrowser({ action: 'navigate', id: tab.id, url: cleanUrl, activate: autoReveal || shellTab === tab.id });
    }

    renderBrowserTabBar();
    if (autoReveal) {
      openShellTab(tab.id);
    } else if (!host.hidden && shellTab === tab.id) {
      renderActiveWebPane({ keepUrlFocus: true });
    }
    return tab.id;
  }

  function setShellTab(nextShellTab) {
    const prev = shellTab;
    if (nextShellTab === 'canvas') {
      shellTab = 'canvas';
    } else if (nextShellTab === 'subagents') {
      shellTab = 'subagents';
    } else if (nextShellTab === 'home') {
      shellTab = 'home';
    } else if (webTabs.some(t => t.id === nextShellTab)) {
      shellTab = nextShellTab;
      lastWebTabId = nextShellTab;
    } else {
      shellTab = 'home';
    }

    if (prev === 'canvas' && shellTab !== 'canvas') {
      modelCanvasCtrl.deactivate();
    }
    if (shellTab !== 'home') {
      cleanupPreviewHost();
    }

    homeShellPane.hidden = shellTab !== 'home';
    if (prev === 'subagents' && shellTab !== 'subagents') setAdvisorSlot?.(null);
    subagentsShellPane.hidden = shellTab !== 'subagents';
    canvasShellPane.hidden = shellTab !== 'canvas';
    webShellPane.hidden = shellTab === 'home' || shellTab === 'subagents' || shellTab === 'canvas';
    browserTabStrip.hidden = webShellPane.hidden;
    navBar.hidden = webShellPane.hidden;

    if (shellTab === 'subagents') {
      subagentHasUnread = false;
    }

    renderBrowserTabBar();
    syncWidthVar();

    if (shellTab === 'home') {
      lastActivatedNativeTabId = '';
      if (activeTab === 'overview') renderOverviewPane();
      else if (activeTab === 'artifacts') renderArtifactsPane();
      else renderInspectorPane();
      scheduleNativeBoundsSync();
    } else if (shellTab === 'subagents') {
      lastActivatedNativeTabId = '';
      renderSubagentsPane();
      scheduleNativeBoundsSync();
    } else if (shellTab === 'canvas') {
      lastActivatedNativeTabId = '';
      scheduleNativeBoundsSync();
      void modelCanvasCtrl.activate();
    } else {
      renderActiveWebPane();
    }
  }

  let returnFocus = null;
  function openShellTab(targetShellTab) {
    const click = window.event;
    const opener = click?.type === 'click' && click.target?.closest?.('button, a, [role="button"]');
    const moveFocus = opener && !host.contains(opener);
    if (moveFocus) {
      returnFocus = opener.closest('#workPlusMenu') ? document.getElementById('workPlusBtn') : opener;
    }
    const infoDrawer = document.getElementById('drawer');
    if (infoDrawer && !infoDrawer.hidden) {
      document.getElementById('chromeDrawerClose')?.click();
      infoDrawer.hidden = true;
    }
    host.hidden = false;
    setShellTab(targetShellTab);
    if (moveFocus) {
      host.tabIndex = -1;
      host.focus({ preventScroll: true });
    }
  }

  homeShellBtn.onclick = () => setShellTab('home');
  subagentsShellBtn.onclick = () => setShellTab('subagents');
  canvasShellBtn.onclick = () => setShellTab('canvas');
  newTabBtn.onclick = () => openBrowserTabWithUrl('');
  browserTabStripNewBtn.onclick = () => openBrowserTabWithUrl('');
  browserTabStrip.addEventListener('dblclick', e => {
    if (e.target === browserTabStrip || e.target === browserTabStripList) openBrowserTabWithUrl('');
  });
  takeoverBtn.onclick = () => void takeoverBrowserEngine();
  async function applyEngineCommand(tab, action, url) {
    const data = await engineCommand(tab, action, url);
    if (data?.ok) updateEngineTab(tab, data);
    else notify(data?.error || '无法操作当前网页');
  }
  function toolbarCommand(action) {
    const tab = getActiveWebTab();
    if (!tab) return;
    if (tab.engineSessionId) {
      if (mountedEngineTab === tab) void applyEngineCommand(tab, action);
    } else if (nativeBrowserReady) {
      postNativeBrowser({ action, id: tab.id });
    }
  }
  navBackBtn.onclick = () => toolbarCommand('go-back');
  navFwdBtn.onclick = () => toolbarCommand('go-forward');
  navReloadBtn.onclick = () => {
    const t = getActiveWebTab();
    if (!t || !t.url) return;
    toolbarCommand(t.loading ? 'stop' : 'reload');
  };
  urlForm.onsubmit = e => {
    e.preventDefault();
    const t = getActiveWebTab();
    if (!t) return;
    navigateWebTab(t.id, urlInput.value);
    urlInput.blur();
  };
  urlInput.addEventListener('focus', () => urlInput.select());
  devtoolsBtn.onclick = () => { const t = getActiveWebTab(); if (t && t.url) postNativeBrowser({ action: 'open-devtools', id: t.id }); };
  openExtBtn.onclick = () => {
    const t = getActiveWebTab();
    if (!t || !t.url) return;
    if (nativeBrowserReady && !t.engineSessionId) postNativeBrowser({ action: 'open-external', id: t.id });
    else window.open(t.url, '_blank', 'noopener,noreferrer');
  };
  quoteCtxBtn.onclick = async () => {
    const t = getActiveWebTab();
    if (!t || !t.url) return;
    let ctx = { title: t.title || '', url: t.url, selection: '', text: '' };
    if (t.engineSessionId) {
      const captured = await engineCommand(t, 'capture-context');
      if (captured?.ok) ctx = captured;
    } else if (nativeBrowserReady) {
      const reqId = `ctx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const captured = await new Promise(resolve => {
        const timer = setTimeout(() => { pendingContextReqs.delete(reqId); resolve(null); }, 1800);
        pendingContextReqs.set(reqId, data => { clearTimeout(timer); resolve(data); });
        postNativeBrowser({ action: 'capture-context', id: t.id, reqId });
      });
      if (captured && typeof captured === 'object') {
        ctx = {
          title: captured.title || t.title || '',
          url: captured.url || t.url,
          selection: captured.selection || '',
          text: captured.text || '',
        };
      }
    }
    if (onQuoteBrowserContext) {
      onQuoteBrowserContext(ctx);
    } else {
      await copyMessageText(`${ctx.title ? `${ctx.title} ` : ''}${ctx.url}`);
      messageActionNotice('已复制当前网页链接');
    }
  };

  const setTab = tab => {
    if (tab === 'inspector' && inspectorData) activeTab = 'inspector';
    else if (tab === 'artifacts') activeTab = 'artifacts';
    else activeTab = 'overview';

    if (activeTab !== 'artifacts') cleanupPreviewHost();

    ovTabBtn.classList.toggle('is-active', activeTab === 'overview');
    artTabBtn.classList.toggle('is-active', activeTab === 'artifacts');
    inspTabBtn.classList.toggle('is-active', activeTab === 'inspector');
    ovPane.hidden = activeTab !== 'overview';
    artPane.hidden = activeTab !== 'artifacts';
    inspPane.hidden = activeTab !== 'inspector';

    if (shellTab === 'home') {
      if (activeTab === 'overview') renderOverviewPane();
      else if (activeTab === 'artifacts') renderArtifactsPane();
      else renderInspectorPane();
    }
  };

  ovTabBtn.onclick = () => setTab('overview');
  artTabBtn.onclick = () => setTab('artifacts');
  inspTabBtn.onclick = () => setTab('inspector');

  // Auto-reveal bookkeeping (P1): once the user dismisses the dock during a
  // run, that run never pops it open again; and each auto-reveal reason fires
  // only on its first rising edge within a run.
  let userDismissedRunId = '';
  let autoRevealRunId = '';
  const autoRevealFired = new Set();
  const resetAutoRevealFor = runId => {
    if (runId === autoRevealRunId) return;
    autoRevealRunId = runId;
    autoRevealFired.clear();
    if (userDismissedRunId && userDismissedRunId !== runId) userDismissedRunId = '';
  };
  // Returns true when an auto-reveal for `reason` may happen now (and consumes it).
  const claimAutoReveal = reason => {
    if (userDismissedRunId && userDismissedRunId === (currentRunId || autoRevealRunId)) return false;
    if (autoRevealFired.has(reason)) return false;
    autoRevealFired.add(reason);
    return true;
  };

  const close = ({ byUser = true } = {}) => {
    if (host.hidden) return;
    if (byUser) userDismissedRunId = currentRunId || autoRevealRunId || '__none__';
    if (shellTab === 'canvas') modelCanvasCtrl.deactivate();
    lastActivatedNativeTabId = '';
    cleanupPreviewHost();
    setAdvisorSlot?.(null);
    const restore = byUser && host.contains(document.activeElement);
    host.hidden = true;
    if (restore) {
      const target = returnFocus?.getClientRects().length ? returnFocus : document.getElementById('composerInput');
      target?.focus({ preventScroll: true });
    }
    returnFocus = null;
    syncWidthVar();
    scheduleNativeBoundsSync();
    updateSubagentsBadge();
  };
  closeBtnHome.onclick = () => close();
  closeBtnSubagents.onclick = () => close();
  closeBtnWeb.onclick = () => close();

  const hasOpenPopover = () => !!document.querySelector(
    '.hcp-popover:not([hidden]), .work-cli-popover:not([hidden]), [data-cli-picker-open="true"]'
  );
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    const noModal = !document.querySelector('dialog[open]')
      && document.getElementById('modal')?.hidden !== false
      && document.getElementById('clientSettings')?.hidden !== false;
    if (event.key === 'Escape') {
      if (hasOpenPopover()) return;
      if (!host.hidden && noModal && !event.isComposing && host.contains(event.target)) {
        if (event.target.closest('.wpet-popover')) return;
        if (event.target.matches('input, textarea, [contenteditable="true"]')) {
          if (event.target === urlInput) urlInput.value = getActiveWebTab()?.url || '';
          host.tabIndex = -1;
          host.focus({ preventScroll: true });
        } else {
          close();
        }
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    // 内置浏览器激活时提供熟悉的 Ctrl+T 新建标签 / Ctrl+W 关闭当前标签 / Ctrl+L 聚焦地址栏
    if (!host.hidden && noModal && getActiveWebTab() && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !event.repeat) {
      const k = event.key.toLowerCase();
      if (k === 't') {
        event.preventDefault();
        openBrowserTabWithUrl('');
      } else if (k === 'w') {
        event.preventDefault();
        const active = getActiveWebTab();
        if (active) closeWebTab(active.id);
      } else if (k === 'l') {
        event.preventDefault();
        urlInput.focus();
        urlInput.select();
      }
    }
  });

  const selectedFile = () => files.find(f => f.url === selectedFileUrl) || files[0] || null;
  const fileBustToken = file => `${file.contentVersion || `${Math.round(file.mtimeMs || 0)}_${file.bytes || 0}`}_${manualRefreshTick}`;
  const cacheKeyOfFile = file => file ? `${file.url}@${fileBustToken(file)}` : '';
  const deliveryVersionNote = file => {
    if (!file?.acceptedAttempt) return '';
    const attempt = `第 ${file.acceptedAttempt} 轮`;
    switch (file.deliveryVersion) {
      case 'matches': return `当前内容与${attempt}验收时一致。`;
      case 'changed': return `当前文件在${attempt}验收后已改动。`;
      case 'size_only': return `已核对文件大小，内容版本尚未核对。${attempt}有验收记录。`;
      case 'unknown': return `当前内容版本尚未核对。${attempt}有验收记录。`;
      case 'unreadable': return `当前内容暂时无法核对。${attempt}有验收记录。`;
      default: return '';
    }
  };

  async function readFullText(file) {
    const fetchUrl = appendCacheBust(file.url, fileBustToken(file));
    const res = await fetch(fetchUrl, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) throw new Error(`读取文件失败 (HTTP ${res.status})`);
    return res.text();
  }

  async function loadTextSource(file) {
    if (!file?.url) return '';
    const key = cacheKeyOfFile(file);
    const cached = sourceCache.get(file.url);
    if (cached?.key === key) return cached.text;
    const text = await readFullText(file);
    const clipped = text.length > 250000 ? text.slice(0, 250000) + '\n\n…（文件超过 250 KB，预览已截断，可下载查看完整文件）' : text;
    if (files.includes(file) && cacheKeyOfFile(file) === key) sourceCache.set(file.url, { key, text: clipped });
    return clipped;
  }

  async function loadCheckpointSource(cp, file) {
    if (!currentRunId || !cp?.id || !api) return '';
    const runId = currentRunId;
    const path = file?.relativePath || file?.name;
    const candidates = path ? [`deliverables/${path}`, path] : (cp.primaryHtmlRel ? [cp.primaryHtmlRel] : []);
    for (const rel of candidates) {
      const cKey = `${runId}:${cp.id}:${rel}`;
      if (checkpointFileCache.has(cKey)) return checkpointFileCache.get(cKey);
      try {
        const data = await api(
          `/api/dimension/work/runs/${encodeURIComponent(runId)}/checkpoint-file?checkpointId=${encodeURIComponent(cp.id)}&path=${encodeURIComponent(rel)}`
        );
        if (typeof data?.content === 'string') {
          const item = { path: data.path || rel, content: data.content };
          checkpointFileCache.set(cKey, item);
          return item;
        }
        throw new Error('历史文件响应缺少内容');
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    throw new Error(`历史版本 v${cp.version} 中尚未生成该文件`);
  }

  // =========================================================================
  // Overview Pane: 1:1 Floating Rounded Card (进度 / 产物 / 上传文件)
  // =========================================================================
  // Comparisons are observations for the selected run, never delivery records.
  const priorComparisons = new Map();
  function selectRun(runId) {
    if (runId === currentRunId) return;
    priorComparisons.clear();
    delete ovPane.dataset.runId;
    checkView = 'recent';
    currentRunId = runId;
    files = [];
    fileChanges = [];
    observations = [];
    sandboxCheckouts = [];
    overviewActions = null;
    progressSteps = [];
    uploadedItems = [];
    overviewProjectPath = '';
    overviewOutcome = null;
    overviewUsage = null;
    modelUsage.clear();
    refreshWarning = '';
    viewMode = 'preview';
    sourceCache.clear();
    checkpointFileCache.clear();
    selectedFileUrl = '';
    activeCheckpointId = '';
    devServerUrl = '';
    checkpoints = [];
    expandEarlierSteps = false;
    showByproducts = false;
    lastRenderedSignature = '';
    artTabBtn.textContent = '实时画布';
    if (!host.hidden && shellTab === 'home') {
      if (activeTab === 'overview') renderOverviewPane();
      if (activeTab === 'artifacts') renderArtifactsPane();
    }
  }

  function makeTriSection(titleText, key) {
    const det = el('details', 'work-tri-sec');
    det.dataset.section = key;
    det.open = true;
    const sum = el('summary', 'work-tri-head');
    const title = el('span', 'work-tri-title', titleText);
    const chev = el('span', 'work-tri-chev-wrap');
    chev.innerHTML = TRI_ICONS.chev;
    sum.append(title, chev);
    const body = el('div', 'work-tri-body');
    det.append(sum, body);
    return { det, body };
  }

  function revealReceipt(receiptId) {
    expandEarlierSteps = true;
    renderOverviewPane();
    const receipt = Array.from(ovPane.querySelectorAll('details[data-receipt]'))
      .find(item => item.dataset.receipt === receiptId);
    if (!receipt) return false;
    const section = receipt.closest('details[data-section]');
    if (section) section.open = true;
    receipt.open = true;
    receipt.firstElementChild.focus({preventScroll:true});
    receipt.scrollIntoView({block:'nearest',inline:'nearest'});
    return true;
  }

  function renderOverviewPane({ keepVisible = true } = {}) {
    const previous = new Map();
    const openReceipts = new Set();
    let focusedSection, focusedReceipt, focusedAction, earlierFocused;
    const sameRun = ovPane.dataset.runId === currentRunId;
    const scrollTop = sameRun ? ovPane.scrollTop : 0;
    const previousCheckList = sameRun ? ovPane.querySelector('.work-check-list') : null;
    const checkScroll = previousCheckList?.dataset.view === checkView ? previousCheckList.scrollTop : 0;
    if (sameRun) {
      for (const section of ovPane.querySelectorAll('details[data-section]')) {
        previous.set(section.dataset.section, section.open);
        if (section.firstElementChild === document.activeElement) focusedSection = section.dataset.section;
      }
      for (const detail of ovPane.querySelectorAll('details[data-receipt]')) {
        if (detail.open) openReceipts.add(detail.dataset.receipt);
        if (detail.firstElementChild === document.activeElement) focusedReceipt = detail.dataset.receipt;
      }
      earlierFocused = document.activeElement?.matches('.work-tri-earlier') && ovPane.contains(document.activeElement);
      if (ovPane.contains(document.activeElement)) focusedAction = document.activeElement.dataset.overviewAction;
    }
    ovPane.dataset.runId = currentRunId;
    ovPane.replaceChildren();
    const card = el('div', 'work-tri-card');

    if (currentRunId) {
      const path = overviewProjectPath;
      const folder = el('div', 'work-tri-sec work-overview-project');
      const open = el('button', 'work-tri-item');
      open.type = 'button';
      open.dataset.overviewAction = 'project-folder';
      const icon = el('span', 'work-tri-ico');
      icon.innerHTML = TRI_ICONS.folder;
      const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
      const label = isRunWorkspace(path, currentRunId) ? '本次任务文件夹' : name || '选择项目文件夹';
      open.append(icon, el('span', 'work-tri-name', label));
      if (path) open.title = path;
      open.onclick = async () => {
        if (!path) return onPickProjectCwd?.();
        if (window.__dimensionRevealPath?.(path)) return;
        try {
          await copyMessageText(path);
          messageActionNotice('已复制项目路径');
        } catch {
          messageActionNotice(path);
        }
      };
      folder.append(open);
      card.append(folder, el('div', 'work-tri-divider'));
    }

    // Section 1: 进度 (Progress Timeline)
    const { det: progSec, body: progBody } = makeTriSection('进度', 'progress');
    if (overviewOutcome) {
      const state = el('span', 'work-tri-run-state', overviewOutcome.label);
      state.dataset.status = overviewOutcome.status;
      progSec.firstElementChild.append(state);
    }
    if (overviewOutcome?.onVerify) {
      const runId = currentRunId;
      const verify = overviewOutcome.onVerify;
      const pending = verifyingRuns.has(runId);
      const row = el('div', 'work-tri-verify');
      const button = el('button', 'work-tri-verify-btn', pending ? '正在继续核验…' : '继续核验');
      button.type = 'button';
      button.dataset.overviewAction = 'verify-task';
      button.disabled = pending;
      button.onclick = async () => {
        if (currentRunId !== runId || verifyingRuns.has(runId)) return;
        verifyingRuns.add(runId);
        button.disabled = true;
        button.textContent = '正在继续核验…';
        try { await verify(); } catch {} // The session controller reports the error.
        finally {
          verifyingRuns.delete(runId);
          if (currentRunId === runId && !host.hidden && shellTab === 'home' && activeTab === 'overview') renderOverviewPane();
        }
      };
      row.append(el('span', 'work-tri-muted', '缺少确认交付所需的执行或核验凭据。'), button);
      progBody.append(row);
    }
    if (!progressSteps.length) {
      if (!overviewOutcome?.onVerify) progBody.append(el('div', 'work-tri-muted',
        overviewOutcome?.settled ? '没有可查看的执行步骤。' : '等待任务步骤展开…'));
    } else {
      const checks = progressSteps.filter(step => step.checkLabel && step.receiptId);
      const repeatedLabels = new Set(checks.map(c=>c.checkLabel)).size < checks.length;
      if (checks.length) {
        const panel = el('div', 'work-check-records');
        panel.classList.toggle('has-repeat',repeatedLabels);
        const numbers = new Map(checks.map((check,i)=>[check.receiptId,i+1]));
        const recovered = checks.filter(check => numbers.has(check.recheckedBy)).length;
        const failures = checks.filter(check => check.status === 'failed').length - recovered;
        const hasHistory = checks.length > 4 || recovered > 0;
        if (!hasHistory || (!failures && checkView === 'failed') || (!recovered && checkView === 'rechecked')) checkView = 'recent';
        let list = panel;
        if (hasHistory) {
          const controls = el('div','work-check-filters');
          controls.setAttribute('role','group');
          controls.setAttribute('aria-label','筛选检查记录');
          const views = [['recent','最近 ' + Math.min(4,checks.length) + ' 次']];
          if (checks.length>4) views.push(['all','全部 ' + checks.length]);
          views.push(['failed','待复核 ' + failures]);
          if (recovered) views.push(['rechecked','复测通过 ' + recovered]);
          for (const [view,label] of views) {
            const filter = el('button','work-check-filter',label);
            filter.type = 'button';
            filter.dataset.checkView = view;
            filter.dataset.overviewAction = 'filter-' + view;
            filter.disabled = view === 'failed' && !failures;
            if (view==='failed') filter.title='未通过或未执行，且未找到同一参数的通过记录';
            if (view==='rechecked') filter.title='早先未通过，之后相同参数的检查通过。仍可查看两次回执。';
            filter.setAttribute('aria-pressed',String(checkView === view));
            filter.onclick = () => {
              if (checkView === view) return;
              checkView = view;
              renderOverviewPane();
            };
            controls.append(filter);
          }
          list = el('div','work-check-list');
          list.dataset.view = checkView;
          panel.append(controls,list);
        } else panel.append(el('span','work-tri-muted','检查记录'));
        for (const [index,check] of checks.entries()) {
          if (checkView === 'recent' && index < checks.length-4) continue;
          const retry = numbers.get(check.recheckedBy);
          if (checkView === 'failed' && (check.status !== 'failed' || retry)) continue;
          if (checkView === 'rechecked' && !retry) continue;
          const stale = (retry ? checks[retry-1] : check).beforeWrite;
          const label = (retry ? check.checkLabel + ' → 第 ' + retry + ' 次通过' : check.checkLabel) +
            (stale ? ' · 改动前启动' : '');
          const button = el('button','work-check-record',label);
          button.type = 'button';
          button.dataset.status = retry ? 'rechecked' : check.status;
          button.dataset.overviewAction = 'check-' + check.receiptId;
          button.dataset.checkNumber = String(index+1);
          button.title = '第 ' + (index+1) + ' 次检查 · ' + check.label;
          if (stale) {
            button.dataset.status = 'unconfirmed';
            button.title += ' · 检查启动后有文件写入，请复测受影响的项目';
          }
          button.setAttribute('aria-label',button.title + ' · ' + label + '，查看回执');
          button.onclick = () => revealReceipt(check.receiptId);
          list.append(button);
        }
        progBody.append(panel);
      }
      const timeline = el('div', 'work-tri-timeline');
      const activeIdx = progressSteps.findIndex(s => s.status === 'running');
      const pivotIdx = activeIdx >= 0 ? activeIdx : progressSteps.length - 1;
      if (keepVisible && !expandEarlierSteps && pivotIdx >= 2 &&
        progressSteps.slice(0, pivotIdx - 1).some(s => openReceipts.has(s.receiptId) || (focusedReceipt && s.receiptId === focusedReceipt))) {
        expandEarlierSteps = true;
      }
      const summarized = overviewOutcome?.status === 'partial' && progressSteps.length <= 5;
      const hiddenCount = !summarized && !expandEarlierSteps && pivotIdx >= 2 ? pivotIdx - 1 : 0;

      if (hiddenCount > 0) {
        const earlierBtn = el('button', 'work-tri-earlier');
        earlierBtn.type = 'button';
        earlierBtn.append(
          el('span', 'work-tri-node-sm'),
          el('span', 'work-tri-earlier-label', `${hiddenCount} 个更早的步骤`)
        );
        earlierBtn.onclick = () => {
          expandEarlierSteps = true;
          renderOverviewPane();
        };
        timeline.append(earlierBtn);
      } else if (!summarized && expandEarlierSteps && pivotIdx >= 2) {
        const foldBtn = el('button', 'work-tri-earlier');
        foldBtn.type = 'button';
        foldBtn.append(
          el('span', 'work-tri-node-sm'),
          el('span', 'work-tri-earlier-label', '收起更早的步骤')
        );
        foldBtn.onclick = () => {
          expandEarlierSteps = false;
          renderOverviewPane({ keepVisible:false });
        };
        timeline.append(foldBtn);
      }

      const visibleSteps = hiddenCount > 0 ? progressSteps.slice(hiddenCount) : progressSteps;
      visibleSteps.forEach((step, idx) => {
        const isCurrent = step.status === 'running' || (activeIdx < 0 && idx === visibleSteps.length - 1 && step.status === 'completed');
        const row = el('div', `work-tri-step status-${step.status || 'unconfirmed'}${isCurrent ? ' is-focus' : ''}`);
        const rail = el('span', 'work-tri-rail');
        if (isCurrent) {
          rail.append(el('span', `work-tri-ring${step.status === 'running' ? ' is-pulsing' : ''}`));
        } else {
          rail.append(el('span', 'work-tri-line-seg'));
        }
        const states = {running:'执行中', completed:'已完成', failed:'失败', interrupted:'已中断',
          cancelled:'已取消', blocked:'受阻', pending:'待执行', partial:'部分完成', unconfirmed:'未确认完成'};
        const txt = el('span', 'work-tri-step-text', `${step.label || ''} · ${states[step.status] || step.status}`);
        row.append(rail);
        if (step.receiptId) {
          const detail = el('details', 'work-tri-receipt');
          detail.dataset.receipt = step.receiptId;
          detail.open = openReceipts.has(step.receiptId);
          const summary = el('summary');
          summary.append(txt);
          const body = el('div', 'work-tri-receipt-body');
          const comparison = step.expectationChangedFrom || step.expectationChangedBy;
          if (comparison) {
            const other=checks.find(c=>c.receiptId===comparison);
            if (other && other.sourceRunId===step.sourceRunId) {
              const note=el('div','work-check-stale work-check-expectation');
              note.append(el('span','','两次检查的输入相同，预期不同。后一次通过只说明符合更改后的预期。'));
              const link=el('button','work-check-back work-check-compare',
                step.expectationChangedFrom?'查看原来的失败回执':'查看更改预期后的回执');
              link.type='button';
              if (other.sourceSeq) link.append(' #'+other.sourceSeq);
              link.dataset.overviewAction='compare-'+step.receiptId;
              link.onclick=()=>revealReceipt(comparison);
              note.append(link);
              body.append(note);
            }
          }
          if (step.beforeWrite && step.checkLabel) {
            const warning = el('div','work-check-stale');
            warning.append(el('span','','检查启动后又有文件写入，这次结果只代表当时的版本。'));
            const id = step.sourceRunId, seq = step.sourceSeq;
            if (onSubagentDraft && id && id === currentRunId && Number.isSafeInteger(seq) && seq > 0) {
              const draft = el('button','work-check-back work-check-redraft','拟一份复测请求');
              draft.type = 'button';
              draft.title = '追加到主输入框，确认后再发送';
              draft.dataset.overviewAction = 'retest-' + step.receiptId;
              draft.onclick = () => {
                if (!draft.isConnected || id !== currentRunId || id !== getCurrentRunId?.() ||
                    !progressSteps.some(s => s.sourceRunId === id && s.sourceSeq === seq &&
                      s.receiptId === step.receiptId && s.beforeWrite && s.checkLabel)) return;
                // Never paste a model command, path, test output or error into the draft.
                onSubagentDraft(id, '本任务的检查（回执 #' + seq + '）启动后又有文件写入。' +
                  '请先核对最新改动是否已按原要求复测。如果还没有，只复测受影响的部分。' +
                  '保留现有源码和测试要求，汇报结果及仍未确认的内容。');
              };
              warning.append(draft);
            }
            body.append(warning);
          }
          const field = (name, value) => { body.append(el('div','work-tri-receipt-label',name), el('pre','',value)); };
          if (step.detail) field('执行详情', step.detail);
          else {
            field(step.targetLabel, step.target || '工具没有提供完整参数');
            if (Number.isSafeInteger(step.exitCode)) field('退出码', String(step.exitCode));
            field('工具回执', step.output || (!step.received ? step.status === 'running' ? '等待工具返回结果' : '这次操作没有收到结束回执' : '工具已返回，没有可展示的输出'));
          }
          if (step.recheckedBy) {
            const retryIndex = checks.findIndex(c=>c.receiptId===step.recheckedBy);
            if (retryIndex>=0) {
              const follow=el('button','work-check-back work-check-retry','查看同一参数的复测回执（第 '+(retryIndex+1)+' 次）');
              follow.type='button';
              follow.onclick=()=>revealReceipt(step.recheckedBy);
              body.append(follow);
            }
          }
          if (step.checkLabel && (comparison || repeatedLabels || checks.length > 4 || checks.some(c=>c.recheckedBy))) {
            const back = el('button','work-check-back','返回检查记录');
            back.type = 'button';
            back.dataset.overviewAction = 'back-' + step.receiptId;
            back.onclick = () => {
              const findButton = () => Array.from(ovPane.querySelectorAll('.work-check-record'))
                .find(node => node.dataset.overviewAction === 'check-' + step.receiptId);
              if (!findButton()) {
                checkView = checks.length>4 ? 'all' : 'recent';
                renderOverviewPane();
              }
              const target = findButton();
              target?.focus({preventScroll:true});
              target?.scrollIntoView({block:'nearest',inline:'nearest'});
            };
            body.prepend(back);
          }
          detail.append(summary, body);
          row.append(detail);
        } else row.append(txt);
        timeline.append(row);
      });
      progBody.append(timeline);
    }
    card.append(progSec);

    const usageSection=modelUsage.render(overviewUsage);
    if (usageSection) card.append(el('div','work-tri-divider'),usageSection);

    // Section 2: 产物 (Deliverables & Live Canvas Entry)
    const { det: prodSec, body: prodBody } = makeTriSection('产物', 'products');
    const primaryFiles = (files || []).filter(f => f.category !== 'byproduct');
    const intermediateFiles = (files || []).filter(f => f.category === 'byproduct');
    const sbChanges = sandboxCheckouts.reduce((acc, s) => acc + ((s.diff?.changes || []).length), 0);

    const recovery = checkpoints.find(cp => cp.recovery);
    if (recovery && currentRunId && api) {
      prodBody.append(el('div','work-tri-muted','上次版本回退未完成，部分文件可能已更改。'), checkpointRestoreButton(recovery));
    }
    if (primaryFiles.length || devServerUrl || fileChanges.length || sbChanges || intermediateFiles.length) {
      const list = el('div', 'work-tri-list');

      if (devServerUrl) {
        const devItem = el('button', 'work-tri-item is-live-dev');
        devItem.type = 'button';
        const ico = el('span', 'work-tri-ico');
        ico.innerHTML = TRI_ICONS.globe;
        const name = el('span', 'work-tri-name', `本地开发服务 ${extractPortLabel(devServerUrl)}`);
        const ext = el('span', 'work-tri-ext is-accent', 'LIVE');
        devItem.append(ico, name, ext);
        devItem.onclick = () => {
          viewMode = 'devserver';
          setTab('artifacts');
        };
        list.append(devItem);
      }

      // The page and its download stay within reach, even if a site has
      // hundreds of support files. Keep the complete list accessible.
      const webEntry = overviewActions?.dataset.webEntry;
      const extras = webEntry ? el('details', 'work-overview-intermediate work-web-files') : null;
      const productNames = new Map();
      for (const f of primaryFiles) {
        const key = String(f.name).toLowerCase();
        productNames.set(key, (productNames.get(key) || 0) + 1);
      }
      for (const f of primaryFiles) {
        const extLow = String(f.extension || '').toLowerCase();
        const item = el('button', 'work-tri-item');
        item.type = 'button';
        const available = f.available !== false;
        const changed = f.deliveryVersion === 'changed';
        item.disabled = !available;
        item.title = `${f.relativePath || f.name}${f.bytes ? ` · ${formatBytes(f.bytes)}` : ''}（${available ? deliveryVersionNote(f) || '点击打开画布预览或源码' : f.reason || '文件已缺失'}）`;
        const ico = el('span', 'work-tri-ico');
        ico.innerHTML = CODE_EXTS.has(extLow) ? TRI_ICONS.code : (IMAGE_EXTS.has(extLow) ? TRI_ICONS.image : TRI_ICONS.doc);
        const name = el('span', 'work-tri-name', cleanStemLabel(f.name));
        if (productNames.get(String(f.name).toLowerCase()) > 1) {
          const relative = String(f.relativePath || f.name).replaceAll('\\', '/');
          const directory = relative.slice(0, relative.lastIndexOf('/') + 1);
          const scope = f.sourceScope === 'project' ? '项目' : '任务';
          const label = scope + (directory ? ' · ' + directory : '根目录');
          name.append(el('span', 'work-tri-directory', label));
          item.setAttribute('aria-label', f.name + '，' + label + '，' + (available ? changed ? '已改动' : '打开文件' : '缺失'));
        }
        const ext = el('span', `work-tri-ext${changed ? ' is-changed' : ''}`, available ? changed ? '已改动' : upperExtBadge(f) : '缺失');
        item.append(ico, name, ext);
        item.onclick = () => {
          selectedFileUrl = f.url;
          activeCheckpointId = '';
          viewMode = 'preview';
          setTab('artifacts');
        };
        if (extras && f.url !== webEntry && available && !changed && f.sourceScope === 'task') extras.append(item);
        else list.append(item);
      }

      if (fileChanges.length > 0) {
        const diffItem = el('button', 'work-tri-item');
        diffItem.type = 'button';
        const ico = el('span', 'work-tri-ico');
        ico.innerHTML = TRI_ICONS.code;
        const name = el('span', 'work-tri-name', `项目文件变更快照 (${fileChanges.length})`);
        const ext = el('span', 'work-tri-ext', 'DIFF');
        diffItem.append(ico, name, ext);
        diffItem.onclick = () => {
          viewMode = 'changes';
          setTab('artifacts');
        };
        list.append(diffItem);
      }

      if (sbChanges > 0) {
        const sbItem = el('button', 'work-tri-item');
        sbItem.type = 'button';
        const ico = el('span', 'work-tri-ico');
        ico.innerHTML = TRI_ICONS.code;
        const name = el('span', 'work-tri-name', `沙盒待回写改动 (${sbChanges})`);
        const ext = el('span', 'work-tri-ext', 'SYNC');
        sbItem.append(ico, name, ext);
        sbItem.onclick = () => {
          viewMode = 'sandbox';
          setTab('artifacts');
        };
        list.append(sbItem);
      }

      prodBody.append(list);
      if (webEntry && !overviewActions.hidden) prodBody.append(overviewActions);
      if (extras?.childElementCount) {
        extras.dataset.section = 'web-files';
        const label = window.DimI18n?.t?.('其他交付文件') || '其他交付文件';
        extras.prepend(el('summary', '', label + ' (' + extras.childElementCount + ')'));
        prodBody.append(extras);
      }

      if (checkpoints.filter(cp => !cp.recovery).length > 1) {
        const cpMini = el('div', 'work-tri-cp-bar');
        cpMini.append(el('span', 'work-tri-cp-label', '时光机'));
        for (const cp of checkpoints) {
          if (cp.recovery) continue;
          const b = el('button', 'work-cp-pill', `v${cp.version}`);
          b.type = 'button';
          b.title = `预览或回退至 v${cp.version} · ${cp.label || ''}`;
          b.onclick = () => {
            activeCheckpointId = cp.id;
            viewMode = 'preview';
            setTab('artifacts');
          };
          cpMini.append(b);
        }
        prodBody.append(cpMini);
      }
    }
    if (intermediateFiles.length) {
      const details = el('details', 'work-overview-intermediate');
      details.dataset.section = 'intermediate';
      details.append(el('summary', '', '过程文件（' + intermediateFiles.length + '）'));
      for (const file of intermediateFiles) {
        const open = el('button', 'work-tri-item', file.relativePath || file.name);
        open.type = 'button';
        open.onclick = () => {
          showByproducts = true; selectedFileUrl = file.url; activeCheckpointId = '';
          viewMode = 'preview'; setTab('artifacts');
        };
        details.append(open);
      }
      prodBody.append(details);
    }
    const priorWrites = new Map();
    for(const step of overviewOutcome?.interruptedWrites||[]){
      if(step.sourceRunId===currentRunId)
        priorWrites.set(JSON.stringify([step.sourceRunId,step.priorWriteAttempt,step.scope,step.target]),step);
    }
    for (const step of progressSteps) {
      if (step.priorWriteAttempt && step.target)
        priorWrites.set(JSON.stringify([step.sourceRunId, step.priorWriteAttempt, step.target]), step);
    }
    if (priorWrites.size) {
      const history = el('details', 'work-overview-intermediate work-prior-writes');
      history.dataset.section = 'prior-writes';
      history.open = true;
      const interrupted=[...priorWrites.values()].some(row=>row.interrupted);
      history.append(el('summary', '', (interrupted?'中断前的写入记录（':'续接前的写入记录（') + priorWrites.size + '）'));
      for (const step of priorWrites.values()) {
        const item = el('div', 'work-tri-item');
        const name = el('span', 'work-tri-name', step.target);
        name.title = step.target;
        const owner=step.member?'鼠族 · ':step.scope==='task'?'任务目录 · ':'';
        item.append(name, el('span', 'work-tri-ext', owner+'第 ' + step.priorWriteAttempt + ' 次执行'));
        const group=el('div','work-prior-entry');
        group.append(item);
        if (step.receiptId || step.file) {
          const actions=el('div','work-prior-actions');
          const jump=el('button','work-check-back work-prior-jump','查看回执');
          jump.type='button';
          jump.dataset.overviewAction='write-'+step.receiptId+(step.file?'-'+step.file:'');
          jump.onclick=()=>revealReceipt(step.receiptId);
          if (step.sourceRunId && Number.isSafeInteger(step.sourceSeq) && step.sourceSeq>0) {
            const review=el('button','work-prior-compare');
            const status=el('span','work-tri-ext');
            status.setAttribute('role','status');
            const id=step.sourceRunId, seq=step.sourceSeq;
            const key=JSON.stringify([id,seq,step.file||0,!!step.interrupted]);
            const draw=()=>{
              const observed=priorComparisons.get(key);
              const text={matches:'与当时写入一致',changed:'内容已变化，待核对',unavailable:'原位置无法核对',
                unknown:'暂时无法比对内容',unreadable:'暂时无法比对内容',failed:'未能核对，请重试'};
              review.disabled=observed?.busy===true;
              review.textContent=review.disabled?'正在核对…':observed?'再次核对':'核对现状';
              review.title=step.target;
              if (observed?.state==='changed' && observed.prefix===true && Number.isSafeInteger(observed.extra) && observed.extra>0)
                text.changed='原内容保留，末尾多了 '+observed.extra+' 字节';
              else if (observed?.state==='changed' && observed.prefix===false)
                text.changed='文件变长，原内容也有变化';
              status.textContent=observed && !observed.busy ? text[observed.state] || text.unknown : '';
              status.classList.toggle('is-accent',observed?.state==='matches');
              status.classList.toggle('is-changed',observed?.state==='changed');
              status.title=observed?.at ? new Date(observed.at).toLocaleString() : '';
              status.dataset.state=observed?.state||'';
            };
            review.type='button';
            review.dataset.overviewAction='compare-'+(step.file?key:step.receiptId);
            review.onclick=async()=>{
              if (priorComparisons.get(key)?.busy) return;
              const pending={busy:true};
              priorComparisons.set(key,pending);
              draw();
              let observed;
              try {
                const data=await api('/api/dimension/work/runs/'+encodeURIComponent(id)+'/write-state?seq='+seq+(step.file?'&file='+step.file:''),{cache:'no-store'});
                if (data.runId!==id || data.file?.seq!==seq || data.file.attempt!==step.priorWriteAttempt) throw Error();
                if(step.file && (data.file.file!==step.file || data.file.scope!==step.scope ||
                    data.file.path!==step.target || (data.file.source==='ratkin')!==step.member))throw Error();
                observed={state:data.file.writeVersion,at:data.checkedAt,
                  prefix:data.file.originalPrefixUnchanged,extra:data.file.appendedBytes};
              } catch { observed={state:'failed'}; }
              if (priorComparisons.get(key)!==pending) return;
              priorComparisons.set(key,observed);
              if (review.isConnected) draw();
              else if (!host.hidden && activeTab==='overview') renderOverviewPane();
            };
            draw();
            actions.append(review);
            if(step.receiptId)actions.append(jump);
            actions.append(status);
          } else actions.append(jump);
          group.append(actions);
        }
        history.append(group);
      }
      history.append(el('div', 'work-tri-muted', '仅对照当时的写入记录。是否通过验收，以交付清单为准。'));
      prodBody.append(history);
    }
    if (overviewActions && !overviewActions.hidden && !prodBody.contains(overviewActions)) prodBody.append(overviewActions);
    // Recovery controls and checkpoints count as content even without new files.
    if (prodBody.childElementCount) card.append(el('div', 'work-tri-divider'), prodSec);
    const observed = [...new Set(observations.flatMap(group => group.paths))];
    const omitted = observations.reduce((n, group) => n + group.omitted, 0);
    if (observed.length || omitted) {
      const { det, body } = makeTriSection('其他文件变化（' + (observed.length + omitted) + '）', 'observed');
      det.classList.add('work-observed-files');
      det.open = false;
      body.append(el('div', 'work-tri-muted', '这些变化可能来自终端或其他编辑者。来源未确认，未计入本轮交付和撤销。'));
      for (const path of observed) {
        const item = el('button', 'work-tri-item');
        item.type = 'button';
        item.dataset.overviewAction = 'observed:' + path;
        item.title = '复制项目相对路径 ' + path;
        const label = el('span', 'work-tri-name', path);
        label.style.cssText = 'white-space:normal;overflow-wrap:anywhere';
        item.append(label, el('span', 'work-tri-ext', '复制路径'));
        item.onclick = async () => {
          try {
            await copyMessageText(path);
            messageActionNotice('已复制项目相对路径');
          } catch { messageActionNotice('复制失败，请重试'); }
        };
        body.append(item);
      }
      if (omitted) body.append(el('div','work-tri-muted','另有 ' + omitted + ' 项未列出'));
      card.append(det);
    }

    if (uploadedItems.length) {
      const { det: upSec, body: upBody } = makeTriSection('已发送附件', 'uploads');
      const upList = el('div', 'work-tri-list');
      for (const { key, name, imageUrl, downloadUrl } of uploadedItems) {
        const row = el('div', 'work-overview-attachment');
        const action = el(imageUrl ? 'button' : 'a', 'work-tri-item');
        const ico = el('span', 'work-tri-ico');
        ico.innerHTML = imageUrl ? TRI_ICONS.image : TRI_ICONS.doc;
        action.append(ico, el('span', 'work-tri-name', name));
        action.title = name;
        if (imageUrl) {
          action.type = 'button';
          action.dataset.overviewAction = 'preview-' + key;
          action.onclick = () => {
            const lb = document.getElementById('chatImageLightbox');
            const lbImg = document.getElementById('chatImageLightboxImg');
            if (lb && lbImg) {
              lbImg.src = imageUrl;
              lb.hidden = false;
            } else {
              window.open(imageUrl, '_blank', 'noopener');
            }
          };
          row.append(action);
          if (downloadUrl) {
            const download = el('a', 'work-overview-download', '下载原件');
            download.href = downloadUrl;
            download.download = '';
            download.title = name;
            download.dataset.overviewAction = 'download-' + key;
            row.append(download);
          }
        } else {
          action.href = downloadUrl;
          action.download = '';
          action.dataset.overviewAction = 'download-' + key;
          action.append(el('span', 'work-tri-ext', '下载'));
          row.append(action);
        }
        upList.append(row);
      }
      upBody.append(upList);
      card.append(el('div', 'work-tri-divider'), upSec);
    }

    ovPane.append(card);
    const checkList = card.querySelector('.work-check-list');
    if (checkList) checkList.scrollTop = checkScroll;
    for (const section of card.querySelectorAll('details[data-section]')) {
      const key = section.dataset.section;
      if (previous.has(key)) section.open = previous.get(key);
      if (key === focusedSection) section.firstElementChild.focus({ preventScroll: true });
    }
    if (focusedReceipt) {
      for (const detail of card.querySelectorAll('details[data-receipt]')) {
        if (detail.dataset.receipt === focusedReceipt) detail.firstElementChild.focus({ preventScroll:true });
      }
    } else if (earlierFocused) card.querySelector('.work-tri-earlier')?.focus({ preventScroll:true });
    if (focusedAction) {
      Array.from(card.querySelectorAll('[data-overview-action]'))
        .find(node => node.dataset.overviewAction === focusedAction)?.focus({ preventScroll: true });
    }
    ovPane.scrollTop = scrollTop;
  }

  // =========================================================================
  // Live Canvas & Artifacts Pane
  // =========================================================================
  function safeHttpHref(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ''), window.location.origin);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch {}
    return '';
  }

  const OPAQUE_STORAGE_SHIM_TAG =
    '<script>(()=>{try{void window.localStorage.length}catch{' +
    'const mk=()=>{const m=new Map();return new Proxy({' +
    'get length(){return m.size},key:i=>[...m.keys()][i]??null,' +
    'getItem:k=>m.has(String(k))?m.get(String(k)):null,' +
    'setItem:(k,v)=>{m.set(String(k),String(v))},' +
    'removeItem:k=>{m.delete(String(k))},clear:()=>{m.clear()}' +
    '},{get:(t,p)=>p in t?t[p]:(m.has(String(p))?m.get(String(p)):undefined),' +
    'set:(t,p,v)=>{if(!(p in t))m.set(String(p),String(v));return true},' +
    'deleteProperty:(t,p)=>m.delete(String(p))})};' +
    'const ls=mk(),ss=mk();' +
    'Object.defineProperty(window,"localStorage",{get:()=>ls,configurable:true});' +
    'Object.defineProperty(window,"sessionStorage",{get:()=>ss,configurable:true});' +
    '}})();<\/script>';

  function injectOpaqueStorageShim(rawHtml) {
    const html = String(rawHtml || '');
    const headMatch = /<head\b[^>]*>/i.exec(html);
    if (headMatch) {
      const idx = headMatch.index + headMatch[0].length;
      return html.slice(0, idx) + OPAQUE_STORAGE_SHIM_TAG + html.slice(idx);
    }
    const docMatch = /<!doctype\b[^>]*>/i.exec(html);
    if (docMatch) {
      const idx = docMatch.index + docMatch[0].length;
      return html.slice(0, idx) + OPAQUE_STORAGE_SHIM_TAG + html.slice(idx);
    }
    return OPAQUE_STORAGE_SHIM_TAG + html;
  }

  function mountProtectedIframe(targetUrl, titleText, { allowCrossPortOrigin = false, previewKind = 'artifact' } = {}) {
    const frameWrap = el('div', `work-dock-canvas-shell${viewportMode === 'mobile' ? ' is-mobile' : ''}`);
    const frame = document.createElement('iframe');
    frame.className = 'work-dock-iframe';
    frame.title = titleText || '实时画布预览';
    let sandboxFlags = 'allow-scripts allow-forms';
    if (allowCrossPortOrigin) {
      try {
        const parsed = new URL(targetUrl, window.location.origin);
        if (parsed.origin !== window.location.origin && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
          sandboxFlags = 'allow-scripts allow-forms allow-same-origin';
        }
      } catch {}
    }
    frame.setAttribute('sandbox', sandboxFlags);
    if (window.chrome?.webview) {
      const pid = `work-dock-preview-${crypto.randomUUID()}`;
      previewSessionId = pid;
      webviewListener = event => {
        const val = event.data;
        if (val?.source === 'dimension-preview' && val.action === 'allowed' && val.id === pid) {
          if (val.allowed === false) {
            const box = el('div', 'wb-fallback-card');
            box.append(
              el('strong', '', '当前页面未通过隔离画布预览授权'),
              el('p', '', targetUrl),
            );
            const openBtn = el('button', 'wb-start-go', '在内置浏览器中打开');
            openBtn.type = 'button';
            openBtn.onclick = () => openBrowserTabWithUrl(targetUrl);
            box.append(openBtn);
            frameWrap.replaceChildren(box);
            return;
          }
          frame.src = targetUrl;
        }
      };
      window.chrome.webview.addEventListener('message', webviewListener);
      try {
        window.chrome.webview.postMessage({ source: 'dimension-preview', action: 'open', id: pid, url: targetUrl, kind: previewKind });
      } catch {
        frame.src = targetUrl;
      }
    } else {
      frame.src = targetUrl;
    }
    frameWrap.append(frame);
    stage.append(frameWrap);
  }

  function renderDevServerStage() {
    cleanupPreviewHost();
    stage.replaceChildren();
    const safeDev = safeHttpHref(devServerUrl);
    if (!safeDev) {
      stage.append(el('div', 'work-dock-empty', '尚未检测到正在运行的本地开发服务端口。'));
      return;
    }
    const bustUrl = appendCacheBust(safeDev, manualRefreshTick);
    mountProtectedIframe(bustUrl, `本地开发服务 ${safeDev}`, { allowCrossPortOrigin: true, previewKind: 'devserver' });
  }

  function renderFileChangesStage() {
    cleanupPreviewHost();
    stage.replaceChildren();
    const wrap = el('div', 'work-dock-changes');
    const intro = el('p', 'work-dock-hint',
      fileChanges.length
        ? `共记录 ${fileChanges.length} 个项目文件的修改前后快照。点击恢复前会自动校验外部修改冲突。`
        : '当前对话尚未产生通过 write_file 记录的项目文件变更快照。'
    );
    wrap.append(intro);

    for (const item of fileChanges) {
      const card = el('article', 'work-dock-diff-card');
      const cardHead = el('div', 'work-dock-diff-head');
      const title = el('strong', 'work-dock-diff-path', item.relativePath);
      const tag = el('span', 'work-dock-diff-badge',
        `${item.existedBefore ? '修改文件' : '新建文件'}${item.restored ? ' · 已恢复' : ''}`
      );
      cardHead.append(title, tag);
      card.append(cardHead);

      const statusMsg = el('p', 'work-dock-diff-msg');
      statusMsg.hidden = true;

      if (!item.beforeOmitted && !item.afterOmitted) {
        card.append(createChangeDiff(item.existedBefore ? (item.beforeContent || '') : '', item.afterContent || ''));
        if (!item.restored && currentRunId && api) {
          const restoreRun = currentRunId;
          const actions = el('div', 'work-dock-diff-actions');
          const restoreBtn = el('button', 'work-action', item.existedBefore ? '恢复为修改前版本' : '撤销新建（删除文件）');
          restoreBtn.type = 'button';

          const doRestore = async restoreRevision => {
            if (currentRunId !== restoreRun || !actions.isConnected || actions.dataset.busy) return;
            actions.dataset.busy = '1';
            for (const button of actions.children) button.disabled = true;
            statusMsg.hidden = false;
            statusMsg.textContent = '正在恢复文件…';
            try {
              await api(`/api/dimension/work/runs/${encodeURIComponent(restoreRun)}/restore-file`, {
                method: 'POST',
                body: JSON.stringify({ relativePath: item.relativePath, snapshotRevision: item.snapshotRevision,
                  force: Boolean(restoreRevision), restoreRevision }),
              });
              if (currentRunId !== restoreRun) return;
              item.restored = true;
              messageActionNotice(`已恢复：${item.relativePath}`);
              renderFileChangesStage();
            } catch (err) {
              if (currentRunId !== restoreRun || !actions.isConnected) return;
              delete actions.dataset.busy;
              if (err?.status === 409 && err.restoreRevision && !restoreRevision) {
                statusMsg.textContent = `${err.message || '目标文件在任务后已被外部修改'} `;
                const confirmForce = el('button', 'work-action is-danger', item.existedBefore ? '确认强制覆盖恢复' : '确认删除当前文件');
                confirmForce.type = 'button';
                confirmForce.onclick = () => void doRestore(err.restoreRevision);
                const cancelForce = el('button', 'work-action', '取消');
                cancelForce.type = 'button';
                cancelForce.onclick = () => { statusMsg.hidden = true; restoreBtn.disabled = false; actions.replaceChildren(restoreBtn); };
                actions.replaceChildren(confirmForce, cancelForce);
                return;
              }
              statusMsg.textContent = err?.message || '恢复失败';
              restoreBtn.disabled = false;
              actions.replaceChildren(restoreBtn);
            }
          };

          restoreBtn.onclick = async () => {
            const ok = await confirmDangerAction(item.existedBefore
              ? {
                title: '恢复为修改前版本',
                message: `将把「${item.relativePath}」还原为任务修改前的内容，任务对该文件做的所有改动都会被覆盖丢弃，且无法撤销。`,
                confirmLabel: '恢复',
              }
              : {
                title: '撤销新建（删除文件）',
                message: `将删除任务新建的文件「${item.relativePath}」，文件内容会一并丢失，且无法撤销。`,
                confirmLabel: '删除文件',
              });
            if (!ok) return;
            void doRestore();
          };
          actions.append(restoreBtn);
          card.append(actions);
        }
      } else {
        card.append(el('p', 'work-dock-hint', '未保存完整的文件快照，无法比较或一键恢复。'));
      }
      card.append(statusMsg);
      wrap.append(card);
    }
    stage.append(wrap);
  }

  function renderSandboxCheckoutStage() {
    cleanupPreviewHost();
    stage.replaceChildren();
    const wrap = el('div', 'work-dock-changes');
    if (!sandboxCheckouts.length) {
      wrap.append(el('p', 'work-dock-hint', '当前任务没有待同步的沙盒隔离检入改动。'));
      stage.append(wrap);
      return;
    }

    for (const slot of sandboxCheckouts) {
      const slotId = slot.taskId;
      const diff = slot.diff || {};
      const changes = Array.isArray(diff.changes) ? diff.changes : [];
      const sum = diff.summary || {};
      const state = diff.state || slot.checkout?.state || 'active';
      const box = el('section', 'work-dock-diff-card');
      const head = el('div', 'work-dock-diff-head');
      const ownerPrefix = slot.ownerName ? `[${slot.ownerName}] ` : '';
      head.append(
        el('strong', 'work-dock-diff-path', `${ownerPrefix}源工程：${diff.hostRoot || slot.checkout?.hostRoot || ''}`),
        el('span', 'work-dock-diff-badge', state === 'synced' ? '已同步回 Windows' : state === 'discarded' ? '已丢弃副本' : `新增 ${sum.added || 0} · 修改 ${sum.modified || 0} · 删除 ${sum.deleted || 0}`)
      );
      box.append(head);

      const statusMsg = el('p', 'work-dock-diff-msg');
      statusMsg.hidden = true;

      if (state === 'active' && changes.length && api) {
        const bar = el('div', 'work-dock-diff-actions');
        const syncBtn = el('button', 'work-action is-primary', `一键增量同步回 Windows (${changes.length} 项)`);
        syncBtn.type = 'button';
        const discardBtn = el('button', 'work-action', '丢弃沙盒副本');
        discardBtn.type = 'button';

        const doSync = async force => {
          syncBtn.disabled = true;
          discardBtn.disabled = true;
          statusMsg.hidden = false;
          statusMsg.textContent = '正在将变更增量写回 Windows 原目录（自动还原 CRLF 换行并备份原文件）…';
          try {
            const res = await api(`/api/dimension/work/runs/${encodeURIComponent(slotId)}/sync-to-host`, {
              method: 'POST',
              body: JSON.stringify({ force, cleanupSlot: true }),
            });
            diff.state = 'synced';
            if (slot.checkout) slot.checkout.state = 'synced';
            messageActionNotice(`已同步 ${res.syncedCount || 0} 个文件回 Windows${res.recycledCount ? `（${res.recycledCount} 个删除项已送入系统回收站）` : ''}`);
            renderSandboxCheckoutStage();
          } catch (err) {
            if (err?.status === 409 && !force) {
              statusMsg.textContent = `${err.message || '检测到 Windows 原工程中同名文件也被外部修改'} `;
              const forceBtn = el('button', 'work-action is-danger', '确认强制覆盖同步');
              forceBtn.type = 'button';
              forceBtn.onclick = () => void doSync(true);
              const cancelBtn = el('button', 'work-action', '取消');
              cancelBtn.type = 'button';
              cancelBtn.onclick = () => {
                statusMsg.hidden = true;
                syncBtn.disabled = false;
                discardBtn.disabled = false;
                bar.replaceChildren(syncBtn, discardBtn);
              };
              bar.replaceChildren(forceBtn, cancelBtn);
              return;
            }
            statusMsg.textContent = err?.message || '同步回 Windows 失败';
            syncBtn.disabled = false;
            discardBtn.disabled = false;
          }
        };

        syncBtn.onclick = () => void doSync(false);
        discardBtn.onclick = async () => {
          const ok = await confirmDangerAction({
            title: '丢弃沙盒副本',
            message: `将删除沙盒中的工程副本，其中尚未同步回 Windows 的 ${changes.length} 项改动会全部丢失，且无法恢复。Windows 原工程不受影响。`,
            confirmLabel: '丢弃副本',
          });
          if (!ok) return;
          syncBtn.disabled = true;
          discardBtn.disabled = true;
          try {
            await api(`/api/dimension/work/runs/${encodeURIComponent(slotId)}/discard-sandbox`, {
              method: 'POST',
              body: '{}',
            });
            diff.state = 'discarded';
            if (slot.checkout) slot.checkout.state = 'discarded';
            messageActionNotice('已丢弃沙盒副本并释放空间，Windows 原工程未作任何改动');
            renderSandboxCheckoutStage();
          } catch (err) {
            statusMsg.hidden = false;
            statusMsg.textContent = err?.message || '丢弃副本失败';
            syncBtn.disabled = false;
            discardBtn.disabled = false;
          }
        };
        bar.append(syncBtn, discardBtn);
        box.append(bar);
      }

      box.append(statusMsg);

      for (const item of changes) {
        const sub = el('div', 'work-dock-diff-sub');
        const subHead = el('div', 'work-dock-diff-head');
        const kindLabel = item.kind === 'added' ? '新增' : item.kind === 'deleted' ? '删除(进回收站)' : '修改';
        subHead.append(
          el('strong', 'work-dock-diff-path', item.path),
          el('span', 'work-dock-diff-badge', `${kindLabel}${item.hostConflict ? ' · 外部冲突' : ''}`)
        );
        sub.append(subHead);
        if (!item.previewOmitted && !item.binary) {
          sub.append(createChangeDiff(item.beforePreview || '', item.afterPreview || ''));
        } else {
          sub.append(el('p', 'work-dock-hint', item.binary ? '二进制文件变更（同步时按原字节写回）' : '文件较大，已省略内联文本对比'));
        }
        box.append(sub);
      }
      wrap.append(box);
    }
    stage.append(wrap);
  }

  async function renderSelectedFileStage(file) {
    cleanupPreviewHost();
    stage.replaceChildren();

    const renderRun = currentRunId, renderUrl = file?.url, renderMode = viewMode;
    const renderTick = manualRefreshTick, renderCp = activeCheckpointId;
    const renderVersion = cacheKeyOfFile(file);
    const current = () => activeTab === 'artifacts' && currentRunId === renderRun &&
      selectedFile()?.url === renderUrl && cacheKeyOfFile(selectedFile()) === renderVersion && viewMode === renderMode &&
      activeCheckpointId === renderCp && manualRefreshTick === renderTick;
    const activeCp = activeCheckpointId ? checkpoints.find(c => c.id === activeCheckpointId) : null;
    if (activeCp) {
      const loading = el('div', 'work-dock-empty', `正在加载时光机快照 v${activeCp.version}…`);
      stage.append(loading);
      try {
        const snap = await loadCheckpointSource(activeCp, file);
        if (!current()) return;
        stage.replaceChildren();
        const snapExt = (snap.path.match(/\.[^./\\]+$/)?.[0] || file?.extension || '').toLowerCase();
        if (viewMode === 'preview' && (HTML_EXTS.has(snapExt) || SVG_EXTS.has(snapExt))) {
          const frameWrap = el('div', `work-dock-canvas-shell${viewportMode === 'mobile' ? ' is-mobile' : ''}`);
          const frame = document.createElement('iframe');
          frame.className = 'work-dock-iframe';
          frame.title = `v${activeCp.version} · ${snap.path}`;
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.srcdoc = SVG_EXTS.has(snapExt) ? wrapSvgAsHtmlDoc(snap.content) : injectOpaqueStorageShim(snap.content);
          frameWrap.append(frame);
          stage.append(frameWrap);
        } else if (viewMode === 'preview' && MD_EXTS.has(snapExt)) {
          const mdBox = el('article', 'work-dock-markdown');
          renderRichMessage(mdBox, snap.content);
          stage.append(mdBox);
        } else {
          const pre = el('pre', 'work-dock-code');
          pre.append(el('code', '', snap.content));
          stage.append(pre);
        }
      } catch (err) {
        if (current()) {
          stage.replaceChildren(el('div', 'work-dock-empty', err.message || '无法读取该历史版本快照'));
        }
      }
      return;
    }

    if (!file) {
      stage.append(el('div', 'work-dock-empty', '当前对话暂无产出文件。任务生成网页、SVG 动画、图片或代码后会在此实时渲染。'));
      return;
    }
    if (!file.available) {
      stage.append(el('div', 'work-dock-empty', `文件暂不可预览：${file.reason || '不可访问'}`));
      return;
    }

    const ext = String(file.extension || '').toLowerCase();
    const isImg = IMAGE_EXTS.has(ext);
    const isSvg = SVG_EXTS.has(ext);
    const isHtml = HTML_EXTS.has(ext) || Boolean(file.previewUrl);
    const isMd = MD_EXTS.has(ext);
    const bustToken = fileBustToken(file);

    if (viewMode === 'preview' && isSvg) {
      const wrap = el('div', `work-dock-img-wrap${viewportMode === 'mobile' ? ' is-mobile' : ''}`);
      const img = el('img', 'work-dock-img is-svg-canvas');
      img.src = appendCacheBust(file.url, bustToken);
      img.alt = file.name;
      wrap.append(img);
      stage.append(wrap);
      return;
    }

    if (viewMode === 'preview' && isImg) {
      const wrap = el('div', 'work-dock-img-wrap');
      const img = el('img', 'work-dock-img');
      img.src = appendCacheBust(file.url, bustToken);
      img.alt = file.name;
      wrap.append(img);
      stage.append(wrap);
      return;
    }

    if (viewMode === 'preview' && isHtml) {
      if (file.previewUrl) {
        const withShim = `${file.previewUrl}${file.previewUrl.includes('?') ? '&' : '?'}shim=1`;
        const targetUrl = appendCacheBust(withShim, bustToken);
        mountProtectedIframe(targetUrl, file.name, { previewKind: 'artifact' });
        return;
      }
      // Fallback when isolated loopback preview URL is unavailable: render inline via sandboxed srcdoc
      const loadingHtml = el('div', 'work-dock-empty', '正在加载网页预览…');
      stage.append(loadingHtml);
      try {
        const rawHtml = await loadTextSource(file);
        if (!current()) return;
        stage.replaceChildren();
        const frameWrap = el('div', `work-dock-canvas-shell${viewportMode === 'mobile' ? ' is-mobile' : ''}`);
        const frame = document.createElement('iframe');
        frame.className = 'work-dock-iframe';
        frame.title = file.name || '实时画布预览';
        frame.setAttribute('sandbox', 'allow-scripts allow-forms');
        frame.srcdoc = injectOpaqueStorageShim(rawHtml);
        frameWrap.append(frame);
        stage.append(frameWrap);
      } catch (err) {
        if (current()) {
          stage.replaceChildren(el('div', 'work-dock-empty', err.message || '无法加载网页内容'));
        }
      }
      return;
    }

    const loading = el('div', 'work-dock-empty', '正在读取文件内容…');
    stage.append(loading);
    try {
      const text = await loadTextSource(file);
      if (!current()) return;
      stage.replaceChildren();
      if (viewMode === 'preview' && isMd) {
        const mdBox = el('article', 'work-dock-markdown');
        renderRichMessage(mdBox, text);
        stage.append(mdBox);
      } else {
        const pre = el('pre', 'work-dock-code');
        const code = el('code', '', text);
        pre.append(code);
        stage.append(pre);
      }
    } catch (err) {
      if (current()) {
        stage.replaceChildren(el('div', 'work-dock-empty', err.message || '此二进制格式不支持文本预览，请点击上方按钮下载查看。'));
      }
    }
  }

  function checkpointRestoreButton(curCp) {
    const restoreRun = currentRunId;
    const recovery = curCp.recovery === true;
    const label = recovery ? '核对上次中断的回退' : `↺ 回退至 v${curCp.version}`;
    const restoreBtn = el('button', 'work-cp-restore-btn' + (recovery ? ' work-resume-rollback' : ''), label);
    restoreBtn.type = 'button';
    restoreBtn.title = recovery ? '查看可以安全还原的文件，保留后续修改。' : '恢复此版本保存的文件。回退前会备份当前文件。';
    restoreBtn.onclick = async () => {
      const current = () => currentRunId === restoreRun && (recovery ? checkpoints.some(cp => cp.id === curCp.id && cp.recovery) : activeCheckpointId === curCp.id);
      restoreBtn.disabled = true;
      restoreBtn.textContent = '正在核对文件…';
      try {
        const base = `/api/dimension/work/runs/${encodeURIComponent(restoreRun)}`;
        const plan = await api(base + '/preview-checkpoint', {
          method:'POST',body:JSON.stringify({checkpointId:curCp.id}),
        });
        if (!current()) return;
        if (!plan?.revision || !Array.isArray(plan.replacements) || !Array.isArray(plan.removals))
          throw Error('无法确认文件清单，请刷新后重试。');
        const lines = [recovery
          ? '将撤销上次中断的回退。后来修改的文件保持原样。确认后结束本次恢复。'
          : plan.keptUnlisted
          ? '快照覆盖不完整，将保留未记录的文件。'
          : '回退前会自动备份当前文件。'];
        const list = (title,paths) => {
          if (paths.length) lines.push('', title + '（' + paths.length + '）', ...paths);
        };
        if (recovery) list('保留当前内容，需自行核对',plan.conflicts || []);
        list('将恢复',plan.replacements);
        list('将删除',plan.removals);
        if (plan.skippedFiles) lines.push('另有 ' + plan.skippedFiles + ' 个文件无法安全恢复，将跳过。');
        const noChanges = !plan.replacements.length && !plan.removals.length;
        if (recovery && noChanges) lines.push('没有需要自动还原的文件。');
        if (!recovery && noChanges) {
          messageActionNotice(plan.skippedFiles ? '可恢复的内容已一致，其余文件无法安全恢复。' : '此版本可恢复的文件已与当前内容一致。');
          return;
        }
        const ok = await confirmDangerAction({
          title: recovery ? '恢复回退前的文件' : '回退至 v' + curCp.version,
          message: lines.join('\n'), confirmLabel: recovery ? (noChanges ? '结束恢复' : '确认恢复') : '确认回退',
        });
        if (!ok || !current()) return;
        restoreBtn.textContent = '正在回退…';
        const result = await api(base + '/restore-checkpoint', {
          method: 'POST',
          body: JSON.stringify({ checkpointId: curCp.id, revision:plan.revision }),
        });
        if (currentRunId !== restoreRun) return;
        activeCheckpointId = '';
        manualRefreshTick++;
        sourceCache.clear();
        messageActionNotice(result.keptUnlisted || result.skippedFiles
          ? `已恢复 ${result.restoredFiles} 个文件，未纳入回退的文件已保留。`
          : `已将工作台回退至 v${curCp.version}（回退前状态已自动备份）`);
        onCheckpointRestored?.(currentRunId);
        if (recovery) {
          checkpoints = checkpoints.filter(cp => cp.id !== curCp.id);
          renderOverviewPane();
        } else renderArtifactsPane();
      } catch (err) {
        if (currentRunId !== restoreRun) return;
        messageActionNotice(err?.message || '回退检查点失败');
      } finally {
        restoreBtn.disabled = false;
        restoreBtn.textContent = label;
      }
    };
    return restoreBtn;
  }

  function renderCheckpointStrip() {
    checkpointStrip.replaceChildren();
    const showCp = checkpoints.length > 0 && (viewMode === 'preview' || viewMode === 'source');
    checkpointStrip.hidden = !showCp;
    if (!showCp) return;

    const pillsWrap = el('div', 'work-cp-pills');
    pillsWrap.append(el('span', 'work-cp-label', '时光机'));

    for (const cp of checkpoints) {
      if (cp.recovery) continue;
      const active = activeCheckpointId === cp.id;
      const btn = el('button', `work-cp-pill${active ? ' is-active' : ''}`, `v${cp.version}`);
      btn.type = 'button';
      btn.title = `v${cp.version} · ${cp.label || '历史快照'}（点击对比画面）`;
      btn.onclick = () => {
        activeCheckpointId = active ? '' : cp.id;
        renderArtifactsPane();
      };
      pillsWrap.append(btn);
    }

    const liveBtn = el('button', `work-cp-pill${!activeCheckpointId ? ' is-active is-live' : ''}`, '最新');
    liveBtn.type = 'button';
    liveBtn.title = '查看当前实时工作区画面';
    liveBtn.onclick = () => {
      if (!activeCheckpointId) return;
      activeCheckpointId = '';
      renderArtifactsPane();
    };
    pillsWrap.append(liveBtn);
    checkpointStrip.append(pillsWrap);

    if (activeCheckpointId) {
      const curCp = checkpoints.find(c => c.id === activeCheckpointId);
      if (curCp && currentRunId && api) {
        checkpointStrip.append(checkpointRestoreButton(curCp));
      }
    }
  }

  function renderArtifactsPane() {
    selectorBar.replaceChildren();
    actionStrip.replaceChildren();

    if (refreshWarning) selectorBar.append(el('span', 'work-dock-empty', refreshWarning));
    const allFiles = files || [];
    const primaryFiles = allFiles.filter(f => f.category !== 'byproduct');
    const byproductFiles = allFiles.filter(f => f.category === 'byproduct');
    const visibleFiles = showByproducts ? allFiles : primaryFiles;
    const hasChanges = fileChanges.length > 0;
    const totalSandboxChanges = sandboxCheckouts.reduce((acc, s) => acc + ((s.diff?.changes || []).length), 0);
    const hasSandbox = sandboxCheckouts.length > 0 && totalSandboxChanges > 0;

    if (viewMode === 'devserver' && !devServerUrl) {
      viewMode = 'preview';
    }
    if (!visibleFiles.length && !devServerUrl && !hasChanges && hasSandbox && viewMode !== 'sandbox') {
      viewMode = 'sandbox';
    } else if (!visibleFiles.length && !devServerUrl && hasChanges && viewMode !== 'changes' && viewMode !== 'sandbox') {
      viewMode = 'changes';
    } else if (!hasChanges && viewMode === 'changes') {
      viewMode = hasSandbox ? 'sandbox' : 'preview';
    } else if (!hasSandbox && viewMode === 'sandbox') {
      viewMode = hasChanges ? 'changes' : 'preview';
    }

    if (visibleFiles.length) {
      const select = document.createElement('select');
      select.className = 'work-dock-file-select';
      select.setAttribute('aria-label', '选择成品文件');
      const appendOption = (container, f) => {
        const opt = document.createElement('option');
        opt.value = f.url;
        const sizeStr = formatBytes(f.bytes);
        const relLabel = f.relativePath || f.name;
        opt.textContent = `${f.ownerName && f.category === 'byproduct' ? `[${f.ownerName}] ` : ''}${relLabel}${sizeStr ? ` (${sizeStr})` : ''}`;
        container.append(opt);
      };
      if (primaryFiles.length) {
        for (const f of primaryFiles) appendOption(select, f);
      }
      if (showByproducts && byproductFiles.length) {
        const grp = document.createElement('optgroup');
        grp.label = '过程副产品（草稿 / 纪要）';
        for (const f of byproductFiles) appendOption(grp, f);
        select.append(grp);
      }
      if (!visibleFiles.some(f => f.url === selectedFileUrl)) {
        selectedFileUrl = visibleFiles[0]?.url || '';
      }
      const cur = selectedFile();
      if (cur) {
        selectedFileUrl = cur.url;
        select.value = cur.url;
      }
      select.onchange = () => {
        selectedFileUrl = select.value;
        if (viewMode === 'changes' || viewMode === 'sandbox' || viewMode === 'devserver') viewMode = 'preview';
        renderArtifactsPane();
      };
      selectorBar.append(select);
    }

    if (devServerUrl) {
      const devBtn = el('button', `work-dock-pill is-dev-pill${viewMode === 'devserver' ? ' is-active' : ''}`);
      devBtn.type = 'button';
      devBtn.innerHTML = `${dockSvgIcon('globe', 13)}<span>本地服务 (${extractPortLabel(devServerUrl)})</span>`;
      devBtn.title = `在右侧画布实时预览 ${devServerUrl}`;
      devBtn.onclick = () => {
        viewMode = viewMode === 'devserver' ? 'preview' : 'devserver';
        renderArtifactsPane();
      };
      selectorBar.append(devBtn);
    }

    if (byproductFiles.length) {
      const bpBtn = el('button', `work-dock-pill${showByproducts ? ' is-active' : ''}`, `副产品 (${byproductFiles.length})`);
      bpBtn.type = 'button';
      bpBtn.title = '显示或隐藏任务过程中的草稿、思考纪要与日志';
      bpBtn.onclick = () => {
        showByproducts = !showByproducts;
        renderArtifactsPane();
      };
      selectorBar.append(bpBtn);
    }

    if (hasSandbox) {
      const sbBtn = el('button', `work-dock-pill${viewMode === 'sandbox' ? ' is-active' : ''}`, `沙盒回写 (${totalSandboxChanges})`);
      sbBtn.type = 'button';
      sbBtn.onclick = () => {
        viewMode = viewMode === 'sandbox' ? 'preview' : 'sandbox';
        renderArtifactsPane();
      };
      selectorBar.append(sbBtn);
    }

    if (hasChanges) {
      const diffBtn = el('button', `work-dock-pill${viewMode === 'changes' ? ' is-active' : ''}`, `变更对比 (${fileChanges.length})`);
      diffBtn.type = 'button';
      diffBtn.onclick = () => {
        viewMode = viewMode === 'changes' ? 'preview' : 'changes';
        renderArtifactsPane();
      };
      selectorBar.append(diffBtn);
    }

    selectorBar.hidden = !selectorBar.childElementCount;
    renderCheckpointStrip();

    if (viewMode === 'devserver') {
      actionStrip.hidden = false;
      const vpSeg = el('div', 'work-dock-seg');
      for (const [vp, label] of [['desktop', '桌面'], ['mobile', '手机']]) {
        const b = el('button', viewportMode === vp ? 'is-active' : '', label);
        b.type = 'button';
        b.onclick = () => { viewportMode = vp; renderArtifactsPane(); };
        vpSeg.append(b);
      }
      const reloadBtn = el('button', 'work-action');
      reloadBtn.type = 'button';
      reloadBtn.innerHTML = `${dockSvgIcon('refresh', 12)}<span>刷新</span>`;
      reloadBtn.onclick = () => { manualRefreshTick++; renderDevServerStage(); };
      const extLink = el('a', 'work-action');
      extLink.innerHTML = `${dockSvgIcon('external', 12)}<span>浏览器打开</span>`;
      const safeExtUrl = safeHttpHref(devServerUrl);
      if (safeExtUrl) {
        extLink.href = safeExtUrl;
        extLink.target = '_blank';
        extLink.rel = 'noopener noreferrer';
      } else {
        extLink.href = '#';
        extLink.onclick = e => e.preventDefault();
      }
      actionStrip.append(vpSeg, reloadBtn, extLink);
      renderDevServerStage();
      return;
    }

    if (viewMode === 'sandbox') {
      actionStrip.hidden = true;
      renderSandboxCheckoutStage();
      return;
    }

    if (viewMode === 'changes') {
      actionStrip.hidden = true;
      renderFileChangesStage();
      return;
    }

    const cur = selectedFile();
    if (!cur && !activeCheckpointId) {
      actionStrip.hidden = true;
      void renderSelectedFileStage(null);
      return;
    }

    actionStrip.hidden = false;
    if (cur?.available && !activeCheckpointId) {
      const note = deliveryVersionNote(cur);
      if (note) selectorBar.append(el('span', `work-dock-version-note${cur.deliveryVersion === 'changed' ? ' is-changed' : ''}`, note));
    }
    const ext = String(cur?.extension || '.html').toLowerCase();
    const isHtmlOrSvg = HTML_EXTS.has(ext) || SVG_EXTS.has(ext) || Boolean(cur?.previewUrl);
    const hasDualView = isHtmlOrSvg || MD_EXTS.has(ext);

    if (hasDualView) {
      const seg = el('div', 'work-dock-seg');
      for (const [mode, label] of [['preview', '画布'], ['source', '源码']]) {
        const b = el('button', viewMode === mode ? 'is-active' : '', label);
        b.type = 'button';
        b.onclick = () => { viewMode = mode; renderArtifactsPane(); };
        seg.append(b);
      }
      actionStrip.append(seg);
    }

    if (viewMode === 'preview' && isHtmlOrSvg) {
      const vpSeg = el('div', 'work-dock-seg');
      for (const [vp, label] of [['desktop', '桌面'], ['mobile', '手机']]) {
        const b = el('button', viewportMode === vp ? 'is-active' : '', label);
        b.type = 'button';
        b.title = vp === 'mobile' ? '以 390px 移动视口检验响应式布局' : '以宽屏桌面视口渲染画布';
        b.onclick = () => { viewportMode = vp; renderArtifactsPane(); };
        vpSeg.append(b);
      }
      actionStrip.append(vpSeg);
    }

    const refreshBtn = el('button', 'work-action', '⟳ 刷新');
    refreshBtn.type = 'button';
    refreshBtn.title = '强制刷新最新文件内容与画布渲染';
    refreshBtn.onclick = () => {
      manualRefreshTick++;
      onManualRefresh?.(currentRunId);
      renderArtifactsPane();
    };
    actionStrip.append(refreshBtn);

    if (cur && (!IMAGE_EXTS.has(ext) || SVG_EXTS.has(ext)) && cur.available && !activeCheckpointId) {
      const copyBtn = el('button', 'work-action', '复制源码');
      copyBtn.type = 'button';
      copyBtn.onclick = async () => {
        try {
          const txt = await readFullText(cur);
          await copyMessageText(txt);
          messageActionNotice('已复制源码内容');
        } catch (e) {
          messageActionNotice(e.message || '无法复制该文件');
        }
      };
      actionStrip.append(copyBtn);
    }

    if (cur?.available && !activeCheckpointId) {
      const download = el('button', 'work-action', '下载');
      download.type = 'button';
      download.onclick = async () => {
        download.disabled = true;
        const separator = cur.url.includes('?') ? '&' : '?';
        const version = cur.contentVersion ? `&version=${encodeURIComponent(cur.contentVersion)}` : '';
        try { await downloadWorkArtifact(`${cur.url}${separator}download=1${version}`,cur.name); }
        catch (err) { messageActionNotice(err.message || '无法下载文件'); }
        finally { download.disabled = false; }
      };
      actionStrip.append(download);
    }

    void renderSelectedFileStage(cur);
  }

  let inspHeroRefs = null; // { avatarSlot, avatarSig, nameEl, badgeEl, jobEl }

  function renderInspectorPane() {
    if (!inspectorData) {
      inspHero.replaceChildren();
      inspHeroRefs = null;
      inspBody.replaceChildren(el('div', 'work-dock-empty', '点击圆桌顶栏的任意成员头像，即可查看其实时思路。'));
      return;
    }

    // In-place reconciliation so live streaming deltas NEVER tear down avatar SVG or scroll position!
    if (!inspHeroRefs || !inspHeroRefs.avatarSlot.isConnected) {
      inspHero.replaceChildren();
      const avatarSlot = el('span', 'work-inspector-avatar');
      const meta = el('div', 'work-inspector-meta');
      const topRow = el('div', 'work-inspector-title-row');
      const nameEl = el('strong', 'work-inspector-name');
      const badgeEl = el('span', 'work-inspector-badge');
      const jobEl = el('p', 'work-inspector-job');
      topRow.append(nameEl, badgeEl);
      meta.append(topRow, jobEl);
      inspHero.append(avatarSlot, meta);
      inspHeroRefs = { avatarSlot, avatarSig: '', nameEl, badgeEl, jobEl };
    }

    const nextAvSig = `${inspectorData.memberId || ''}:${inspectorData.statusCode || ''}`;
    if (inspHeroRefs.avatarSig !== nextAvSig && inspectorData.avatarHtml) {
      inspHeroRefs.avatarSig = nextAvSig;
      inspHeroRefs.avatarSlot.innerHTML = inspectorData.avatarHtml;
    }

    const nextName = inspectorData.memberName || inspectorData.memberId || '';
    if (inspHeroRefs.nameEl.textContent !== nextName) inspHeroRefs.nameEl.textContent = nextName;

    const nextBadgeClass = `work-inspector-badge status-${inspectorData.statusCode || 'idle'}`;
    if (inspHeroRefs.badgeEl.className !== nextBadgeClass) inspHeroRefs.badgeEl.className = nextBadgeClass;
    const nextBadgeText = inspectorData.statusLabel || '待命';
    if (inspHeroRefs.badgeEl.textContent !== nextBadgeText) inspHeroRefs.badgeEl.textContent = nextBadgeText;

    const nextJob = inspectorData.roleText || '';
    inspHeroRefs.jobEl.hidden = !nextJob;
    if (inspHeroRefs.jobEl.textContent !== nextJob) inspHeroRefs.jobEl.textContent = nextJob;

    if (inspectorData.bodyNode && inspBody.firstElementChild !== inspectorData.bodyNode) {
      inspBody.replaceChildren(inspectorData.bodyNode);
    }
  }

  function formatSubagentDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1000) return `${Math.round(n)}ms`;
    if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
    const mins = Math.floor(n / 60000);
    const secs = Math.round((n % 60000) / 1000);
    return `${mins}m ${secs}s`;
  }

  function subagentSourceLabel(source, fallback = '') {
    const k = String(source || '').trim().toLowerCase();
    const map = {
      builtin: '内置子智能体',
      'claude-code': 'Claude Code',
      codex: 'Codex',
      antigravity: 'Antigravity',
      hermes: 'Hermes',
      'deepseek-harness': 'DeepSeek Harness',
      'kimi-code': 'Kimi Code',
      opencode: 'OpenCode',
      'qwen-code': 'Qwen Code',
      'gemini-cli': 'Gemini CLI',
    };
    return map[k] || fallback || source || '子智能体';
  }

  function isSubagentBusy(status) {
    return status === 'running' || status === 'working' || status === 'pending_init';
  }

  function isSubagentDead(status) {
    return status === 'shutdown' || status === 'killed' || status === 'offline';
  }

  function subagentStatusLabel(status) {
    if (status === 'pending_init') return '初始化中';
    if (status === 'working') return '工作中';
    if (status === 'running') return '运行中';
    if (status === 'waiting') return '待命';
    if (status === 'completed') return '已完成';
    if (status === 'incomplete') return '未完成';
    if (status === 'needs_review') return '待复核';
    if (status === 'unconfirmed') return '未确认';
    if (status === 'offline') return '已离线';
    if (status === 'killed') return '已解散';
    if (status === 'shutdown') return '已关闭';
    if (status === 'cancelled') return '已取消';
    if (status === 'errored' || status === 'failed') return '异常';
    return '待命';
  }

  function subagentModeLabel(mode) {
    const m = String(mode || '').toLowerCase();
    if (m === 'explorer') return 'explorer · 只读探索';
    if (m === 'worker') return 'worker · 工程实现';
    if (m === 'default') return 'default · 通用';
    if (m === 'research') return '只读调研';
    if (m === 'cli') return 'CLI 子代理';
    return mode || '独立子线程';
  }

  function subagentStepIconName(cat) {
    const c = String(cat || '').toLowerCase();
    if (c === 'read' || c === 'list') return 'file';
    if (c === 'search') return 'search';
    if (c === 'edit' || c === 'write') return 'edit';
    if (c === 'exec' || c === 'command') return 'terminal';
    if (c === 'web' || c === 'browser') return 'globe';
    if (c === 'subagent') return 'sparkles';
    return 'wrench';
  }

  function getSubagentsList() {
    return subagentOrder.map(id => subagentMap.get(id)).filter(Boolean);
  }

  function updateSubagentsBadge() {
    const list = getSubagentsList();
    const total = list.length;
    const running = list.filter(s => isSubagentBusy(s.status)).length;
    const hasAny = total > 0 || swarmBoardPosts.length > 0;
    subagentsShellBtn.classList.toggle('has-items', hasAny);
    subagentsShellBtn.classList.toggle('has-running', running > 0);
    subagentsShellBtn.classList.toggle('has-unread', subagentHasUnread && shellTab !== 'subagents');
    if (subagentsBadgeEl) {
      if (total > 0) {
        subagentsBadgeEl.hidden = false;
        subagentsBadgeEl.textContent = running > 0 ? String(running) : String(total);
        subagentsBadgeEl.classList.toggle('is-running', running > 0);
      } else {
        subagentsBadgeEl.hidden = true;
        subagentsBadgeEl.textContent = '';
        subagentsBadgeEl.classList.remove('is-running');
      }
    }
    if (total === 0) {
      subagentsSummaryEl.textContent = '';
    } else if (running > 0) {
      subagentsSummaryEl.textContent = `${running} 运行中 · 共 ${total}`;
    } else {
      subagentsSummaryEl.textContent = `共 ${total}`;
    }
    if (onSubagentsChange) {
      onSubagentsChange({
        total,
        running,
        isOpen: !host.hidden,
        isSubagentsActive: !host.hidden && shellTab === 'subagents',
        hasUnread: subagentHasUnread && shellTab !== 'subagents',
      });
    }
  }

  function scheduleRenderSubagents() {
    updateSubagentsBadge();
    if (host.hidden || shellTab !== 'subagents') return;
    if (subagentRenderTimer) return;
    subagentRenderTimer = window.setTimeout(() => {
      subagentRenderTimer = 0;
      if (!host.hidden && shellTab === 'subagents') renderSubagentsPane();
    }, 60);
  }

  function mergeSwarmBoardPost(rawPost, { boardTitle = '', runId = '' } = {}) {
    if (runId) swarmBoardRunId = String(runId);
    if (boardTitle) swarmBoardTitle = String(boardTitle);
    if (!rawPost || typeof rawPost !== 'object') return false;
    const postId = String(rawPost.id || `post-${rawPost.seq || swarmBoardPosts.length + 1}`).trim();
    const msg = String(rawPost.message || '').trim();
    if (!msg) return false;
    if (swarmBoardPosts.some(p => p.id === postId)) return false;
    swarmBoardPosts.push({
      id: postId,
      seq: Number(rawPost.seq) || (swarmBoardPosts.length + 1),
      author: String(rawPost.author || 'coordinator'),
      authorAgentId: String(rawPost.authorAgentId || ''),
      authorTurn: Number(rawPost.authorTurn || 0),
      authorLabel: String(rawPost.authorLabel || rawPost.author || '主控'),
      mentions: Array.isArray(rawPost.mentions) ? rawPost.mentions.map(String) : [],
      message: msg,
      fromUser: Boolean(rawPost.fromUser),
      tsMs: Number(rawPost.tsMs) || Date.now(),
    });
    if (swarmBoardPosts.length > 200) swarmBoardPosts.splice(0, swarmBoardPosts.length - 200);
    return true;
  }

  function mergeSubagentEvent(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const phase = String(payload.phase || '');
    if (phase === 'board') {
      const isNewPost = mergeSwarmBoardPost(payload.boardPost, {
        boardTitle: payload.boardTitle || '',
        runId: payload.runId || '',
      });
      return { isBoard: true, isNew: isNewPost };
    }
    const id = String(payload.subagentId || payload.agentId || payload.id || '').trim();
    if (!id) return null;
    let entry = subagentMap.get(id);
    const isNew = !entry;
    if (!entry) {
      entry = {
        id,
        runId: String(payload.runId || ''),
        parentCallId: String(payload.parentCallId || ''),
        kind: String(payload.kind || 'subagent'),
        rosterName: String(payload.rosterName || ''),
        workspaceMode: String(payload.workspaceMode || 'inherit'),
        worktreeBranch: String(payload.worktreeBranch || ''),
        worktreePath: String(payload.worktreePath || ''),
        nickname: String(payload.nickname || payload.role || '子智能体'),
        role: String(payload.nickname || payload.role || '子智能体'),
        agentType: String(payload.agentType || payload.mode || 'default'),
        source: String(payload.source || 'builtin'),
        sourceLabel: String(payload.sourceLabel || ''),
        mode: String(payload.agentType || payload.mode || 'default'),
        model: String(payload.model || ''),
        forkContext: Boolean(payload.forkContext),
        interactive: payload.interactive !== undefined ? Boolean(payload.interactive) : (String(payload.source || 'builtin') === 'builtin'),
        prompt: String(payload.prompt || ''),
        status: String(payload.status || (payload.kind === 'swarm' ? 'working' : 'running')),
        progress: '',
        text: '',
        error: '',
        durationMs: Number(payload.durationMs) || 0,
        toolCount: Number(payload.toolCount) || 0,
        turnCount: Number(payload.turnCount || payload.roundCount) || 1,
        artifacts: [],
        inputs: [],
        steps: [],
        stepIndex: new Map(),
        updatedAt: Date.now(),
      };
      subagentMap.set(id, entry);
      subagentOrder.push(id);
    }

    if (payload.runId) entry.runId = String(payload.runId);
    if (payload.parentCallId) entry.parentCallId = String(payload.parentCallId);
    if (payload.kind) entry.kind = String(payload.kind);
    if (payload.rosterName) entry.rosterName = String(payload.rosterName);
    if (payload.workspaceMode) entry.workspaceMode = String(payload.workspaceMode);
    if (payload.worktreeBranch) entry.worktreeBranch = String(payload.worktreeBranch);
    if (payload.worktreePath) entry.worktreePath = String(payload.worktreePath);
    if (payload.nickname || payload.role) {
      const nick = String(payload.nickname || payload.role);
      entry.nickname = nick;
      entry.role = nick;
    }
    if (payload.agentType) {
      entry.agentType = String(payload.agentType);
      entry.mode = entry.agentType;
    } else if (payload.mode) {
      entry.mode = String(payload.mode);
    }
    if (payload.source) entry.source = String(payload.source);
    if (payload.sourceLabel) entry.sourceLabel = String(payload.sourceLabel);
    if (payload.model) entry.model = String(payload.model);
    if (payload.modelRoute) entry.modelRoute = payload.modelRoute;
    if (payload.phase === 'input') entry.handoff = null;
    else if (payload.handoff && Number(payload.handoff.turn || 0) >= Number(entry.turnCount || 0)) entry.handoff = payload.handoff;
    if (typeof payload.forkContext === 'boolean') entry.forkContext = payload.forkContext;
    if (typeof payload.interactive === 'boolean') entry.interactive = payload.interactive;
    if (payload.prompt && (!entry.prompt || payload.prompt.length >= entry.prompt.length)) {
      entry.prompt = String(payload.prompt);
    }
    if (Number.isFinite(Number(payload.durationMs)) && Number(payload.durationMs) > 0) {
      entry.durationMs = Number(payload.durationMs);
    }
    if (Number.isFinite(Number(payload.toolCount)) && Number(payload.toolCount) > entry.toolCount) {
      entry.toolCount = Number(payload.toolCount);
    }
    if (Number.isFinite(Number(payload.turnCount)) && Number(payload.turnCount) > entry.turnCount) {
      entry.turnCount = Number(payload.turnCount);
    }

    const activeSt = entry.kind === 'swarm' ? 'working' : 'running';
    if (phase === 'started') {
      if (!isSubagentDead(entry.status) && entry.status !== 'completed' && entry.status !== 'waiting' && entry.status !== 'errored' && entry.status !== 'failed') {
        entry.status = String(payload.status || activeSt);
      }
    } else if (phase === 'input') {
      entry.status = String(payload.status || activeSt);
      if (payload.turnCount) {
        entry.text = '';
        entry.progress = '';
      }
      entry.error = '';
      const msg = String(payload.inputMessage || payload.message || '').trim();
      if (msg) {
        const lastIn = entry.inputs[entry.inputs.length - 1];
        if (!lastIn || lastIn.message !== msg || lastIn.turn !== entry.turnCount) {
          entry.inputs.push({ message: msg, fromUser: Boolean(payload.fromUser), turn: entry.turnCount });
        }
      }
    } else if (phase === 'progress') {
      if (!isSubagentDead(entry.status) && !subagentNeedsReview(entry.status) &&
          !['completed', 'waiting', 'cancelled'].includes(entry.status)) {
        if (payload.progress) entry.progress = String(payload.progress);
        entry.status = String(payload.status || activeSt);
      }
    } else if (phase === 'step' && payload.step && typeof payload.step === 'object') {
      mergeMemberStep(entry, payload.step, payload.turnCount || entry.turnCount);
      entry.toolCount = Math.max(entry.toolCount, entry.steps.length);
    } else if (phase === 'settled') {
      entry.status = String(payload.status || 'unconfirmed');
      entry.text = String(payload.text || '');
      entry.error = String(payload.error || '');
    } else if (phase === 'completed') {
      entry.status = String(payload.status || (entry.kind === 'swarm' ? 'waiting' : 'completed'));
      if (payload.text) entry.text = String(payload.text);
      entry.error = '';
    } else if (phase === 'closed') {
      entry.status = String(payload.status || (entry.kind === 'swarm' ? 'killed' : 'shutdown'));
      entry.interactive = false;
    } else if (phase === 'failed') {
      entry.status = payload.status === 'cancelled' ? 'cancelled' : 'errored';
      if (payload.error) entry.error = String(payload.error);
      entry.text = String(payload.text || '');
    } else if (payload.status) {
      entry.status = String(payload.status);
      if (isSubagentDead(entry.status)) entry.interactive = false;
    }

    if (payload.availability === 'offline' && entry.status !== 'shutdown' && entry.status !== 'killed') {
      entry.status = 'offline'; entry.interactive = false;
    }
    if (Array.isArray(payload.inputs) && !phase) {
      for (const inp of payload.inputs) {
        if (!inp || !inp.message) continue;
        if (!entry.inputs.some(x => x.message === inp.message && x.turn === inp.turn)) {
          entry.inputs.push({ message: String(inp.message), fromUser: Boolean(inp.fromUser), turn: Number(inp.turn) || 0 });
        }
      }
    }
    if (Array.isArray(payload.artifacts)) {
      for (const a of payload.artifacts) {
        const s = String(a || '').trim();
        if (s && !entry.artifacts.includes(s)) entry.artifacts.push(s);
      }
    }
    if (payload.stepsTrimmed) entry.stepsTrimmed = true;
    if (Array.isArray(payload.steps) && payload.steps.length && !phase) {
      for (const st of payload.steps) mergeMemberStep(entry, st);
    }
    if (!phase && payload.text) entry.text = String(payload.text);
    if (!phase && payload.error) entry.error = String(payload.error);
    if (!phase && payload.progress) entry.progress = String(payload.progress);

    entry.updatedAt = Date.now();
    if (!activeSubagentId || (isNew && subagentOrder.length === 1)) {
      activeSubagentId = id;
    }
    return { entry, isNew };
  }

  subComposerForm.onsubmit = async e => {
    e.preventDefault();
    const targetId = subComposerForm.dataset.targetId || '';
    const rid = subComposerForm.dataset.runId || resolveActiveRunId();
    const submitted = subComposerInput.value;
    const draftKey = subDraftKey;
    const message = submitted.trim();
    if (!targetId || !rid || !message || subSending) return;
    const interrupt = Boolean(subInterruptCheck.checked);
    subSending = true;
    updateSubInput();
    const clearSentDraft = () => {
      if (subDraftKey === draftKey && subComposerInput.value === submitted) {
        subComposerInput.value = '';
        subInterruptCheck.checked = false;
      } else if (subDraftKey !== draftKey && subDrafts.get(draftKey) === submitted) {
        subDrafts.delete(draftKey);
      }
    };
    try {
      if (targetId === BOARD_VIEW_ID) {
        const res = await api(`/api/dimension/work/runs/${encodeURIComponent(rid)}/subagents/board`, {
          method: 'POST',
          body: JSON.stringify({ message, interrupt }),
        });
        clearSentDraft();
        if (res?.post) {
          mergeSwarmBoardPost(res.post, { runId: rid });
        } else {
          mergeSwarmBoardPost({ author: 'user', authorLabel: '你', message, fromUser: true, tsMs: Date.now() }, { runId: rid });
        }
        renderSubagentsPane();
      } else {
        const submittedEntry = subagentMap.get(targetId);
        const submittedTurn = submittedEntry?.turnCount;
        await api(`/api/dimension/work/runs/${encodeURIComponent(rid)}/subagents/${encodeURIComponent(targetId)}/input`, {
          method: 'POST',
          body: JSON.stringify({ message, interrupt }),
        });
        clearSentDraft();
        const targetEntry = subagentMap.get(targetId);
        // The streamed input and even its result can arrive before the POST response.
        if (!targetEntry || targetEntry !== submittedEntry || targetEntry.turnCount !== submittedTurn ||
            isSubagentDead(targetEntry.status)) return;
        // The board confirms receipt before the member starts its next turn.
        // Only the streamed event has the correct turn number for queued work.
        if (targetEntry.kind === 'swarm') return;
        mergeSubagentEvent({
          subagentId: targetId,
          phase: 'input',
          status: 'running',
          inputMessage: message,
          fromUser: true,
        });
        renderSubagentsPane();
      }
    } catch (err) {
      (onNotify || messageActionNotice)(err?.message || '向子智能体发送指令失败');
    } finally {
      subSending = false;
      updateSubInput();
    }
  };

  function syncSubComposer(current, { isBoard = false } = {}) {
    const rid = isBoard ? swarmBoardRunId || resolveActiveRunId() : current?.runId || resolveActiveRunId();
    const target = isBoard ? BOARD_VIEW_ID :
      current?.source === 'builtin' && current.interactive && !isSubagentDead(current.status) ? current.id : '';
    const key = rid && target ? JSON.stringify([rid, target]) : '';
    if (key !== subDraftKey) {
      if (subDraftKey && subComposerInput.value) subDrafts.set(subDraftKey, subComposerInput.value);
      else subDrafts.delete(subDraftKey);
      subDraftKey = key;
      subComposerInput.value = subDrafts.get(key) || '';
      subInterruptCheck.checked = false;
    }
    subComposerForm.hidden = !key;
    subComposerForm.dataset.targetId = key ? target : '';
    subComposerForm.dataset.runId = key ? rid : '';
    subComposerInput.placeholder = isBoard ? '发消息 · @成员名' :
      current?.kind === 'swarm' ? `发给 @${current.rosterName || current.nickname}` : '发消息…';
    updateSubInput();
  }

  function cleanSubagentPreview(raw) {
    return String(raw || '')
      .replace(/(?:^|\n)\s*(?:[-*+•]|\d+\.)\s+/g, ' ')
      .replace(/[#*`>_~]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatBoardClock(tsMs) {
    const n = Number(tsMs);
    if (!Number.isFinite(n) || n <= 0) return '';
    try {
      const d = new Date(n);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch { return ''; }
  }

  function createMentionFragment(text) {
    const frag = document.createDocumentFragment();
    const raw = String(text || '');
    const re = /(^|[^A-Za-z0-9_.])(@[A-Za-z0-9_\-\u4e00-\u9fff]+)/g;
    let last = 0;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const lead = m[1] || '';
      const token = m[2] || '';
      const start = m.index + lead.length;
      if (start > last) frag.append(document.createTextNode(raw.slice(last, start)));
      const span = el('span', 'wb-sub-mention', token);
      span.setAttribute('data-i18n-skip', '');
      frag.append(span);
      last = start + token.length;
    }
    if (last < raw.length) frag.append(document.createTextNode(raw.slice(last)));
    return frag;
  }

  // The coordinator's checks and the member's handoff are separate records.
  // Show the last completed project check, without claiming it covers a given
  // member or changing any historical handoff text, status or copy action.
  function renderProjectCheckLink(button) {
    const id = button.dataset.runId;
    let last;
    if (id && id === currentRunId && id === getCurrentRunId?.()) {
      for (const row of progressSteps) {
        if (row.sourceRunId === id && row.receiptId && row.checkLabel && row.received &&
            ['command','check'].includes(row.category) && Number.isSafeInteger(row.sourceSeq) &&
            (!last || row.sourceSeq > last.sourceSeq)) last = row;
      }
    }
    button.hidden = !last;
    if (!last) {
      button.replaceChildren();
      button.onclick = null;
      return;
    }
    const label = last.beforeWrite ? '改动前启动' : last.checkLabel;
    const state = last.beforeWrite ? 'unconfirmed' : last.status;
    const receipt = last.receiptId;
    if (button.childElementCount && button.dataset.state === state && button.dataset.receiptId === receipt && button.dataset.label === label) return;
    button.dataset.state = state;
    button.dataset.receiptId = receipt;
    button.dataset.label = label;
    button.replaceChildren(el('span','','主会话最近检查'), el('span','wb-project-check-label',label), el('span','','查看回执 ›'));
    button.onclick = () => {
      if (!button.isConnected || button.hidden || id !== currentRunId || id !== getCurrentRunId?.() ||
          !progressSteps.some(row => row.sourceRunId===id && row.receiptId===receipt && row.received && row.checkLabel)) return;
      openPanel('overview');
      if (currentRunId === id) revealReceipt(receipt);
    };
  }

  function projectCheckLink(id) {
    const button = el('button','wb-project-check');
    button.type = 'button';
    button.dataset.runId = id;
    button.dataset.hiveControl = 'project-check';
    button.title = '查看主会话的检查范围，成员交接记录按当时的状态保留';
    renderProjectCheckLink(button);
    return button;
  }

  function buildSubagentRowPreview(item) {
    const active = isSubagentBusy(item.status);
    const lastStep = item.steps.length ? item.steps[item.steps.length - 1] : null;
    if (active) {
      if (lastStep) return `${lastStep.verb || lastStep.toolName || '执行中'}${lastStep.target ? ` ${lastStep.target}` : ''}`;
      if (item.progress) return cleanSubagentPreview(item.progress);
      if (item.prompt) return cleanSubagentPreview(item.prompt);
      return '正在处理…';
    }
    if (item.error) return cleanSubagentPreview(item.error);
    if (item.text) return cleanSubagentPreview(item.text);
    if (item.status === 'offline') return '历史成员';
    if (item.status === 'killed') return '已解散';
    if (item.status === 'shutdown') return '已关闭';
    if (item.status === 'waiting') return item.prompt ? cleanSubagentPreview(item.prompt) : '休眠待命中';
    return item.prompt ? cleanSubagentPreview(item.prompt) : '已完成';
  }

  function buildSubagentRowTag(item) {
    if (item.source !== 'builtin') return subagentSourceLabel(item.source, item.sourceLabel);
    if (item.kind === 'swarm') {
      if (item.worktreeBranch) return 'worktree';
      return item.agentType || 'worker';
    }
    if (item.agentType === 'research' || item.agentType === 'explorer') return '只读调研';
    return item.agentType || '轻量子代理';
  }

  function ratkinFigure(sprite, motion, station = '') {
    const figure = el('span', 'wb-ratkin-figure ' + motion);
    figure.dataset.station = station;
    figure.setAttribute('aria-hidden', 'true');
    figure.append(sprite, el('i', 'rk-hand is-far'), el('i', 'rk-hand is-near'));
    return figure;
  }

  function findRatkinByAuthor(authorName) {
    const raw = String(authorName || '').trim().toLowerCase();
    if (!raw || raw === 'coordinator' || raw === 'user') return null;
    let match = null;
    for (const id of subagentOrder) {
      const it = subagentMap.get(id);
      if (!it) continue;
      if (
        String(it.rosterName || '').toLowerCase() === raw ||
        String(it.nickname || '').toLowerCase() === raw ||
        String(it.id || '').toLowerCase() === raw
      ) {
        // The board in older releases stored names only. If the name was reused,
        // a shortcut to either member would be misleading.
        if (match) return null;
        match = it;
      }
    }
    return match;
  }

  function resolveAdvisorVisual(info = getAdvisorInfo?.()) {
    const activeSkin = String(info?.skinKey || '').trim();
    const matchedPet = USER_RATKIN_PETS.find(p => p.key === activeSkin) || null;
    const name = matchedPet ? matchedPet.name : (info?.name || '小顾问');
    const role = matchedPet ? matchedPet.role : (info?.role || '旁聊顾问 · 实时陪跑');
    const defaultPetPortrait = info?.defaultPortraitUrl || './pet-sprites/claude.png';
    return {
      skinKey: activeSkin,
      name,
      role,
      defaultPetPortrait,
      sheetUrl: info?.sheetUrl || '',
    };
  }

  function renderQuickSwitcher(allItems, activeKey) {
    const showBoardTab = swarmBoardPosts.length > 0 || allItems.some(s => s.kind === 'swarm');
    const totalTabs = allItems.length + (showBoardTab ? 1 : 0);
    if (totalTabs <= 1) {
      subagentsTabStrip.hidden = true;
      return;
    }
    subagentsTabStrip.hidden = false;
    const leader = getSelectedLeader();
    if (showBoardTab) {
      const isBoardSel = activeKey === BOARD_VIEW_ID;
      const bTab = el('button', `wb-sub-qtab is-board${isBoardSel ? ' is-active' : ''}`);
      bTab.type = 'button';
      bTab.setAttribute('role', 'tab');
      bTab.setAttribute('aria-selected', String(isBoardSel));
      bTab.dataset.subagentId = BOARD_VIEW_ID;
      bTab.dataset.hiveControl = 'tab-'+BOARD_VIEW_ID;
      const qAv = el('img', 'wb-sub-qavatar');
      qAv.alt = leader.name;
      applyRatkinAvatarToImg(qAv, leader.recipe, { size: 48, variant: 'portrait' });
      bTab.append(
        qAv,
        el('span', 'wb-sub-qname', '协作群'),
      );
      bTab.onclick = () => {
        subagentViewMode = 'board';
        renderSubagentsPane();
      };
      subagentsTabStrip.append(bTab);
    }
    for (const item of allItems) {
      const isSelected = activeKey === item.id;
      const profile = getRatkinDisplayProfile(item);
      const tabBtn = el('button', `wb-sub-qtab status-${item.status}${isSelected ? ' is-active' : ''}`);
      tabBtn.type = 'button';
      tabBtn.setAttribute('role', 'tab');
      tabBtn.setAttribute('aria-selected', String(isSelected));
      tabBtn.dataset.subagentId = item.id;
      tabBtn.dataset.hiveControl = 'tab-'+item.id;
      const qAv = el('img', 'wb-sub-qavatar');
      qAv.alt = profile.givenName;
      applyRatkinAvatarToImg(qAv, item.id, { size: 48, variant: 'portrait' });
      tabBtn.append(
        qAv,
        el('span', `wb-sub-qdot status-${item.status}`),
        el('span', 'wb-sub-qname', profile.givenName),
      );
      tabBtn.onclick = () => {
        activeSubagentId = item.id;
        subagentViewMode = 'thread';
        renderSubagentsPane();
      };
      subagentsTabStrip.append(tabBtn);
    }
  }

  function renderSubagentsPane() {
    const previousThread = subagentsBody.dataset.thread;
    const active = document.activeElement;
    const focusKey = subagentsShellPane.contains(active) ? active.dataset.hiveControl : '';
    const petHadFocus = active?.matches('.wb-hive-advisor-slot .wpet-item');
    const scrollTop = subagentsBody.scrollTop;
    const atEnd = subagentsBody.scrollHeight - subagentsBody.clientHeight - scrollTop < 36;
    const previousRect = subagentsBody.querySelector('.wb-hive-advisor-slot .wpet-item')?.getBoundingClientRect();
    renderSubagentsContent();
    const thread = subComposerForm.dataset.targetId || subagentViewMode;
    subagentsBody.dataset.thread = thread;
    if (subagentViewMode !== 'list') {
      subagentsBody.scrollTop = previousThread !== thread || atEnd ? subagentsBody.scrollHeight : scrollTop;
    } else if (previousThread !== thread) subagentsBody.scrollTop = 0;
    if (!host.hidden && shellTab === 'subagents') {
      setAdvisorSlot?.(subagentsBody.querySelector('.wb-hive-advisor-slot'), previousRect);
      // Roster events and appearance changes rebuild the list. Keep keyboard
      // navigation on the same control, including when the pet is reattached.
      if (previousThread === thread && document.activeElement === document.body && (petHadFocus || focusKey)) {
        const next = petHadFocus ? subagentsBody.querySelector('.wb-hive-advisor-slot .wpet-item')
          : subagentsShellPane.querySelector('[data-hive-control="'+CSS.escape(focusKey)+'"]');
        next?.focus({preventScroll:true});
      }
    }
  }

  function renderSubagentsContent() {
    updateSubagentsBadge();
    const allItems = getSubagentsList();
    const hasBoard = swarmBoardPosts.length > 0;
    const leader = getSelectedLeader();
    const advisor = resolveAdvisorVisual();

    subagentsTabStrip.replaceChildren();
    subagentsHeadExtra.replaceChildren();
    subagentsBody.replaceChildren();
    subagentsHeadAvatar.hidden = true;
    hiveDomRefs = { leaderStage: null, toasterBtn: null, cellMap: new Map() };

    // 1) QQ Group Collaboration Board View (group leader dispatches & handoffs with Ratkin portraits)
    if (subagentViewMode === 'board') {
      const historic = allItems.some(x=>x.status==='offline') && allItems.every(x=>isSubagentDead(x.status));
      syncSubComposer(null, { isBoard: !historic });
      subagentsBackBtn.hidden = false;
      subagentsHeadAvatar.hidden = false;
      subagentsHeadAvatar.alt = leader.name;
      applyRatkinAvatarToImg(subagentsHeadAvatar, leader.recipe, { size: 64, variant: 'portrait' });
      subagentsTitleEl.textContent = swarmBoardTitle || '鼠族协作群';
      if (swarmBoardTitle) subagentsTitleEl.setAttribute('data-i18n-skip', '');
      else subagentsTitleEl.removeAttribute('data-i18n-skip');
      subagentsSummaryEl.textContent = '';

      const workingCount = allItems.filter(s => isSubagentBusy(s.status)).length;
      if (workingCount > 0) {
        const spin = el('span', 'wb-sub-spinner');
        spin.setAttribute('aria-label', '工作中');
        subagentsHeadExtra.append(spin);
      }
      subagentsHeadExtra.append(el('span', 'wb-sub-head-state', `${swarmBoardPosts.length} 条`));

      renderQuickSwitcher(allItems, BOARD_VIEW_ID);

      const boardStream = el('div', 'wb-sub-board-stream');
      if (!swarmBoardPosts.length) {
        boardStream.append(el('div', 'wb-sub-empty is-compact', '暂无消息'));
      } else {
        for (const post of swarmBoardPosts) {
          const isUser = Boolean(post.fromUser || post.author === 'user');
          const isCoord = !isUser && (post.author === 'coordinator' || !post.author);
          const matchedRatkin = (!isUser && !isCoord) ? findRatkinByAuthor(post.author) : null;
          const ratProfile = matchedRatkin ? getRatkinDisplayProfile(matchedRatkin) : null;

          const item = el('div', `wb-qq-msg${isUser ? ' is-user' : ''}${isCoord ? ' is-leader' : ''}`);
          if (!isUser) {
            const avBtn = el('button', 'wb-qq-msg-av-btn');
            avBtn.type = 'button';
            avBtn.title = isCoord ? `${leader.name}（群主）` : (ratProfile?.displayName || post.authorLabel || post.author);
            const avImg = el('img', 'wb-qq-msg-av');
            avImg.alt = '';
            if (isCoord) {
              applyRatkinAvatarToImg(avImg, leader.recipe, { size: 64, variant: 'portrait' });
            } else if (matchedRatkin) {
              applyRatkinAvatarToImg(avImg, matchedRatkin.id, { size: 64, variant: 'portrait' });
              avBtn.onclick = () => {
                activeSubagentId = matchedRatkin.id;
                subagentViewMode = 'thread';
                renderSubagentsPane();
              };
            } else {
              applyRatkinAvatarToImg(avImg, `author:${post.author}`, { size: 64, variant: 'portrait' });
            }
            avBtn.append(avImg);
            item.append(avBtn);
          }

          const content = el('div', 'wb-qq-msg-main');
          const head = el('div', 'wb-sub-board-head');
          const authorWrap = el('div', 'wb-qq-author-wrap');
          if (isCoord) {
            authorWrap.append(el('span', 'wb-qq-role-pill is-xs', '群主'));
          } else if (ratProfile) {
            authorWrap.append(el('span', 'wb-qq-role-pill is-xs is-member', ratProfile.jobTitle));
          }
          const authorText = isUser
            ? '你'
            : (isCoord ? leader.name : (ratProfile ? ratProfile.givenName : (post.authorLabel || post.author)));
          const author = el('span', 'wb-sub-board-author', authorText);
          if (!isUser) author.setAttribute('data-i18n-skip', '');
          authorWrap.append(author);
          if (matchedRatkin?.rosterName) {
            const handleEl = el('span', 'wb-qq-handle', `@${matchedRatkin.rosterName}`);
            handleEl.setAttribute('data-i18n-skip', '');
            authorWrap.append(handleEl);
          }
          head.append(authorWrap);
          const clk = formatBoardClock(post.tsMs);
          if (clk) head.append(el('span', 'wb-sub-board-time', clk));

          const body = el('div', 'wb-qq-msg-bubble');
          body.setAttribute('data-i18n-skip', '');
          if (isUser) body.append(createMentionFragment(post.message));
          else renderRichMessage(body, post.message);
          content.append(head, body);
          item.append(content);
          boardStream.append(item);
        }
      }
      subagentsBody.append(boardStream);
      return;
    }

    // 2) Ratkin Overview: Top 2 Core Slots (Group Leader + Side-Chat Advisor) + Rows of Animated Ratkin Cells
    if (subagentViewMode !== 'thread' || !allItems.some(s => s.id === activeSubagentId)) {
      subagentViewMode = 'list';
      subagentsBackBtn.hidden = true;
      subagentsTitleEl.textContent = '鼠族';
      subagentsTitleEl.removeAttribute('data-i18n-skip');
      subagentsTitleWrap.hidden = false;
      subagentsTabStrip.hidden = true;
      syncSubComposer(null);

      const busyItems = allItems.filter(s => isSubagentBusy(s.status));
      const deadItems = allItems.filter(s => isSubagentDead(s.status));
      const aliveItems = allItems.filter(s => !isSubagentDead(s.status));
      const idleAliveCount = Math.max(0, aliveItems.length - busyItems.length);
      const offlineOnly = deadItems.length > 0 && deadItems.every(s=>s.status==='offline') && !aliveItems.length;
      const visibleItems = showDismissedRatkins || offlineOnly ? allItems : aliveItems;

      if (busyItems.length > 0) {
        subagentsSummaryEl.textContent = `${busyItems.length} 在干`;
      } else if (aliveItems.length > 0) {
        subagentsSummaryEl.textContent = `${aliveItems.length} 只待命`;
      } else {
        subagentsSummaryEl.textContent = '';
      }

      const hiveRoot = el('div', 'wb-hive');

      // === TOP 2 CORE SLOTS: [Left: Group Leader + Toaster Relay] | [Right: Side-Chat Advisor] ===
      const topRow = el('section', 'wb-hive-top');
      topRow.setAttribute('aria-label', '群主与置顶顾问');

      const leaderCard = el('div', `wb-hive-core is-leader${busyItems.length ? ' is-live' : ''}`);
      leaderCard.setAttribute('role', 'button');
      leaderCard.tabIndex = 0;
      leaderCard.dataset.subagentId = BOARD_VIEW_ID;
      leaderCard.dataset.hiveControl = 'leader-card';
      leaderCard.setAttribute('aria-label', '打开鼠族协作群');

      const leaderTopBar = el('div', 'wb-hive-core-head');
      const leaderBadge = el('span', 'wb-hive-core-pill is-leader', '群主 · 协作群');
      const cycleLeaderBtn = el('button', 'wb-hive-mini-btn', '换群主');
      cycleLeaderBtn.dataset.hiveControl = 'cycle-leader';
      cycleLeaderBtn.type = 'button';
      cycleLeaderBtn.title = '切换下一位女性特殊鼠鼠群主';
      cycleLeaderBtn.onclick = e => {
        e.stopPropagation();
        const nextL = cycleSelectedLeader();
        renderSubagentsPane();
        (onNotify || messageActionNotice)(`群主已切换为：${nextL.name}`);
      };
      leaderTopBar.append(leaderBadge, cycleLeaderBtn);

      const leaderStage = el('button', 'wb-hive-stage is-leader');
      leaderStage.dataset.hiveControl = 'leader-pawn';
      const leaderShadow = el('span', 'wb-hive-shadow');
      const leaderSprite = el('img', `wb-hive-pawn ${busyItems.length ? 'yayo-social' : 'yayo-wiggle'}`);
      leaderSprite.alt = leader.name;
      applyRatkinAvatarToImg(leaderSprite, leader.recipe, { size: 136, variant: 'full' });

      const toasterBtn = el('button', 'wb-hive-toaster wpet-toaster is-visible');
      toasterBtn.dataset.hiveControl = 'toaster';
      toasterBtn.type = 'button';
      toasterBtn.title = '复古烤面包机 · 群主派单/收件动画（点击试演）';
      toasterBtn.setAttribute('aria-label', '试演群主烤面包机派单与收件动画');
      toasterBtn.innerHTML = TOASTER_SVG;
      toasterBtn.onclick = e => {
        e.stopPropagation();
        hiveDemoToggle = !hiveDemoToggle;
        const firstAlive = aliveItems[0] || allItems[0];
        const mode = (hiveDemoToggle || !firstAlive) ? 'dispatch' : 'receive';
        void runHiveToasterCue(mode, firstAlive?.id || '');
      };

      leaderStage.append(leaderShadow, ratkinFigure(leaderSprite, busyItems.length ? 'yayo-social' : 'yayo-wiggle'));
      hiveDomRefs.leaderStage = leaderStage;
      hiveDomRefs.toasterBtn = toasterBtn;

      const leaderFooter = el('div', 'wb-hive-core-foot');
      const leaderNameEl = el('div', 'wb-hive-core-name', leader.name);
      leaderNameEl.setAttribute('data-i18n-skip', '');
      const lastBoardPost = swarmBoardPosts.length ? swarmBoardPosts[swarmBoardPosts.length - 1] : null;
      const leaderSubText = lastBoardPost
        ? `${lastBoardPost.authorLabel || lastBoardPost.author}：${cleanSubagentPreview(lastBoardPost.message)}`
        : (swarmBoardTitle ? `${swarmBoardTitle} · 进群 ↗` : '点进协作群派单与交接 ↗');
      const leaderSubEl = el('div', 'wb-hive-core-sub', leaderSubText);
      if (lastBoardPost || swarmBoardTitle) leaderSubEl.setAttribute('data-i18n-skip', '');
      leaderFooter.append(leaderNameEl, leaderSubEl);

      leaderCard.append(leaderTopBar, leaderFooter);
      const openGroupBoard = () => {
        subagentViewMode = 'board';
        renderSubagentsPane();
      };
      leaderCard.onclick = openGroupBoard;
      leaderCard.onkeydown = e => {
        if (e.target === leaderCard && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openGroupBoard(); }
      };

      const advisorCard = el('div', 'wb-hive-core is-advisor');
      advisorCard.dataset.hiveControl = 'advisor-card';
      advisorCard.setAttribute('role', 'button');
      advisorCard.tabIndex = 0;
      advisorCard.title = '打开旁聊小顾问窗口';

      const advTopBar = el('div', 'wb-hive-core-head');
      advTopBar.append(
        el('span', 'wb-hive-core-pill is-advisor', '置顶顾问'),
        el('span', 'wb-hive-core-link', '旁聊 ↗'),
      );

      const hasLiveAdvisor = Boolean(setAdvisorSlot);
      const advStage = el(hasLiveAdvisor ? 'div' : 'button', 'wb-hive-stage is-advisor');
      const advShadow = el('span', 'wb-hive-shadow');
      advStage.append(advShadow);
      if (hasLiveAdvisor) {
        advStage.append(el('span', 'wb-hive-advisor-slot'));
      } else {
        const fallback = advisor.sheetUrl ? el('span', 'wb-hive-advisor-pixel') : el('img', 'wb-hive-pawn is-loaded');
        if (advisor.sheetUrl) {
          fallback.style.backgroundImage = `url(${JSON.stringify(advisor.sheetUrl)})`;
          fallback.setAttribute('aria-hidden', 'true');
        } else {
          fallback.src = advisor.defaultPetPortrait;
          fallback.alt = advisor.name;
        }
        advStage.append(fallback);
      }

      const advFooter = el('div', 'wb-hive-core-foot');
      const advNameRow = el('div', 'wb-hive-adv-row');
      const advNameEl = el('span', 'wb-hive-core-name', advisor.name);
      advNameEl.setAttribute('data-i18n-skip', '');
      const skinDots = el('div', 'wb-hive-skin-dots');
      const skinChoices = [
        { key: '', label: '默认像素小人', thumb: advisor.defaultPetPortrait },
        { key: 'gemini', label: 'Gemini', thumb: './pet-sprites/gemini.png' },
        ...USER_RATKIN_PETS.map(p => ({ key: p.key, label: `${p.name}（${p.role}）`, thumb: p.portraitUrl })),
      ];
      for (const ch of skinChoices) {
        const dot = el('button', `wb-hive-skin-dot${advisor.skinKey === ch.key ? ' is-active' : ''}`);
        dot.type = 'button';
        dot.title = `切换旁聊小人：${ch.label}`;
        dot.setAttribute('aria-label', ch.label);
        dot.dataset.skinKey = ch.key;
        dot.dataset.hiveControl = 'skin-'+ch.key;
        const img = el('img', '');
        img.src = ch.thumb;
        img.alt = ch.label;
        dot.append(img);
        dot.onclick = e => {
          e.stopPropagation();
          onSelectAdvisorSkin?.(ch.key);
        };
        skinDots.append(dot);
      }
      advNameRow.append(advNameEl, skinDots);
      const advSubEl = el('div', 'wb-hive-core-sub', advisor.role);
      advFooter.append(advNameRow, advSubEl);

      advisorCard.append(advTopBar, advFooter);
      const openAdvisorChat = () => {
        window.__dimensionOpenSideChat?.(resolveActiveRunId());
      };
      advisorCard.onclick = openAdvisorChat;
      advisorCard.onkeydown = e => {
        if (e.target === advisorCard && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openAdvisorChat(); }
      };

      const floor = el('div', 'wb-hive-shared-floor');
      leaderStage.type = 'button';
      leaderStage.setAttribute('aria-label', leaderCard.getAttribute('aria-label'));
      advStage.setAttribute('aria-label', advisorCard.title);
      leaderStage.onclick = openGroupBoard;
      if (!hasLiveAdvisor) { advStage.type = 'button'; advStage.onclick = openAdvisorChat; }
      floor.append(leaderStage, toasterBtn, advStage);
      topRow.append(floor, leaderCard, advisorCard);
      hiveRoot.append(topRow);

      // === COMPACT LIVE STATUS BAR ===
      const statusBar = el('div', 'wb-hive-bar');
      const barLeft = el('div', 'wb-hive-bar-left');
      const livePill = el('span', `wb-hive-live-pill${busyItems.length ? ' is-live' : ''}`);
      livePill.append(el('span', 'wb-hive-live-dot'), el('span', '', offlineOnly ? '已离线' : busyItems.length ? 'Live' : '待命'));
      const countText = aliveItems.length
        ? `${busyItems.length} 在干 · ${idleAliveCount} 待命`
        : offlineOnly ? '历史成员' : '等待群主派单';
      barLeft.append(livePill, el('span', 'wb-hive-bar-counts', countText));

      const barRight = el('div', 'wb-hive-bar-right');
      if (hasBoard) {
        const groupBtn = el('button', 'wb-hive-bar-btn', `群聊 ${swarmBoardPosts.length} ↗`);
        groupBtn.dataset.hiveControl = 'group-chat';
        groupBtn.type = 'button';
        groupBtn.onclick = openGroupBoard;
        barRight.append(groupBtn);
      }
      if (deadItems.length > 0 && !offlineOnly) {
        const dismissedBtn = el('button', `wb-hive-bar-btn${showDismissedRatkins ? ' is-on' : ''}`, (deadItems.some(s=>s.status==='offline') ? `历史成员 (${deadItems.length})` : `显示已撤 (${deadItems.length})`));
        dismissedBtn.dataset.hiveControl = 'dismissed';
        dismissedBtn.type = 'button';
        dismissedBtn.onclick = () => {
          showDismissedRatkins = !showDismissedRatkins;
          renderSubagentsPane();
        };
        barRight.append(dismissedBtn);
      }
      statusBar.append(barLeft, barRight);
      hiveRoot.append(statusBar);
      if (allItems.some(item => item.runId === currentRunId && item.kind === 'swarm'))
        hiveRoot.append(projectCheckLink(currentRunId));

      // === HIVE WORKSTATION CELLS GRID (Rows of Ratkin Boxes with Yayo's Animation Actions) ===
      if (!visibleItems.length) {
        const emptyBox = el('div', 'wb-hive-empty');
        emptyBox.append(
          el('div', 'wb-hive-empty-title', deadItems.length ? '在岗鼠鼠已全部撤离' : '鼠族工位已就绪'),
          el('p', 'wb-hive-empty-desc', deadItems.length
            ? '点击上方「显示已撤」可回看已结束的鼠鼠工位记录。'
            : '发起并行子任务或蜂群大活时，群主会通过烤面包机弹出任务纸条，下方会排开一个个干活中的鼠鼠工位框。'),
        );
        hiveRoot.append(emptyBox);
      } else {
        const grid = el('div', 'wb-hive-grid');
        grid.setAttribute('role', 'list');
        grid.setAttribute('aria-label', '鼠族工位列表');

        for (const item of visibleItems) {
          const isRunning = isSubagentBusy(item.status);
          const isDead = isSubagentDead(item.status);
          const isErrored = item.status === 'errored' || item.status === 'failed';
          const isSelected = item.id === activeSubagentId;
          const profile = getRatkinDisplayProfile(item);
          const motion = resolveRatkinMotion(item, getMotionHint(item.id));

          const cell = el('div', `wb-hive-cell status-${item.status}${isSelected ? ' is-selected' : ''}${isDead ? ' is-dead' : ''}`);
          cell.setAttribute('role', 'listitem');
          cell.tabIndex = 0;
          cell.dataset.subagentId = item.id;
          cell.dataset.hiveControl = 'member-'+item.id;
          cell.dataset.motion = motion.animClass;

          const cellTop = el('div', 'wb-hive-cell-top');
          const actChip = el('span', `wb-hive-act-chip status-${item.status}`);
          if (isRunning) {
            actChip.append(el('span', 'wb-sub-spinner is-xs'));
          } else {
            actChip.append(el('span', `wb-sub-qdot status-${item.status}`));
          }
          actChip.append(el('span', '', item.status === 'offline' ? '已离线' : motion.actionLabel));

          const statWrap = el('div', 'wb-hive-cell-top-r');
          const stepsCount = Math.max(item.toolCount || 0, item.steps.length);
          const durStr = formatSubagentDuration(item.durationMs);
          let statText = '';
          if (isErrored) statText = '异常';
          else if (['incomplete','needs_review','unconfirmed'].includes(item.status)) statText = subagentStatusLabel(item.status);
          else if (stepsCount > 0) statText = `${stepsCount} 步`;
          else if (durStr) statText = durStr;
          else if (item.kind === 'swarm') statText = '蜂群';
          else statText = '子代理';
          if (statText) {
            statWrap.append(el('span', `wb-hive-cell-stat status-${item.status}`, statText));
          }
          const rerollMini = el('button', 'wb-hive-reroll-btn', '换装');
          rerollMini.type = 'button';
          rerollMini.title = '随机更换这只鼠鼠的发型、耳朵与裙装';
          rerollMini.onclick = e => {
            e.stopPropagation();
            rerollRatkinSeed(item.id);
            applyRatkinAvatarToImg(pawnImg, item.id, { size: 128, variant: 'full', facing: motion.facing });
          };
          statWrap.append(rerollMini);
          cellTop.append(actChip, statWrap);

          const stage = el('div', 'wb-hive-cell-stage');
          const shadow = el('span', `wb-hive-shadow ${motion.animClass}`);
          const pawnImg = el('img', `wb-hive-pawn ${motion.animClass}`);
          pawnImg.alt = profile.displayName;
          applyRatkinAvatarToImg(pawnImg, item.id, { size: 128, variant: 'full', facing: motion.facing });
          stage.dataset.station = motion.station || '';
          const figure = ratkinFigure(pawnImg, motion.animClass, motion.station);
          stage.append(shadow, figure);
          if (motion.station) {
            const hands = el('span', 'wb-ratkin-work-hands');
            hands.setAttribute('aria-hidden', 'true');
            hands.append(...figure.querySelectorAll('.rk-hand'));
            stage.append(el('span', 'wb-ratkin-bench'), hands);
          }
          if (motion.emote) {
            const emoteEl = el('span', `wb-hive-emote is-${motion.animClass}`, motion.emote);
            emoteEl.setAttribute('aria-hidden', 'true');
            emoteEl.setAttribute('data-i18n-skip', '');
            stage.append(emoteEl);
          }

          const cellFoot = el('div', 'wb-hive-cell-foot');
          const nameLine = el('div', 'wb-hive-cell-name');
          const givenSpan = el('span', 'wb-hive-cell-given', profile.givenName);
          givenSpan.setAttribute('data-i18n-skip', '');
          const jobSpan = el('span', 'wb-hive-cell-job', profile.jobTitle);
          nameLine.append(givenSpan, el('span', 'wb-hive-cell-dot', '·'), jobSpan);

          const handedOver = !isRunning && !isErrored && !item.error && item.kind === 'swarm' &&
            item.handoff?.outcome === 'changes_pending_review' && item.handoff.turn === item.turnCount &&
            !item.handoff.budget_exhausted && !item.handoff.omitted_possible_effects;
          const previewText = handedOver ? '已交接改动，点击核对' : buildSubagentRowPreview(item);
          const previewEl = el('div', 'wb-hive-cell-preview', previewText);
          if (!handedOver) previewEl.setAttribute('data-i18n-skip', '');

          cellFoot.append(nameLine, previewEl);

          cell.append(cellTop, stage, cellFoot);
          const openWorkerThread = () => {
            activeSubagentId = item.id;
            subagentViewMode = 'thread';
            renderSubagentsPane();
          };
          cell.onclick = openWorkerThread;
          cell.onkeydown = e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openWorkerThread(); }
          };
          grid.append(cell);
          hiveDomRefs.cellMap.set(item.id, cell);
        }
        hiveRoot.append(grid);
      }

      subagentsBody.append(hiveRoot);
      return;
    }

    // 3) Opened Single Ratkin QQ Worker Panel (clean frameless stream + portrait + wardrobe reroll)
    const current = allItems.find(s => s.id === activeSubagentId) || allItems[0];
    syncSubComposer(current);
    if (!current) return;

    const isRunning = isSubagentBusy(current.status);
    const curProfile = getRatkinDisplayProfile(current);
    subagentsBackBtn.hidden = false;
    subagentsHeadAvatar.hidden = false;
    subagentsHeadAvatar.alt = curProfile.displayName;
    applyRatkinAvatarToImg(subagentsHeadAvatar, current.id, { size: 64, variant: 'portrait' });
    subagentsTitleEl.textContent = curProfile.displayName;
    subagentsTitleEl.setAttribute('data-i18n-skip', '');
    subagentsSummaryEl.textContent = '';

    if (isRunning) {
      const spin = el('span', 'wb-sub-spinner');
      spin.setAttribute('aria-label', '运行中');
      subagentsHeadExtra.append(spin);
    } else {
      subagentsHeadExtra.append(el('span', `wb-sub-head-state status-${current.status}`, subagentStatusLabel(current.status)));
    }
    const rerollHeadBtn = el('button', 'wb-sub-close-link is-reroll', '换装');
    rerollHeadBtn.type = 'button';
    rerollHeadBtn.title = '随机更换这只鼠鼠的造型（发型 / 耳朵 / 服饰 / 发饰）';
    rerollHeadBtn.onclick = () => {
      rerollRatkinSeed(current.id);
      renderSubagentsPane();
      (onNotify || messageActionNotice)(`已为「${curProfile.givenName}」换上新装扮`);
    };
    subagentsHeadExtra.append(rerollHeadBtn);

    const activeRid = current.runId || resolveActiveRunId();
    if (activeRid && current.source === 'builtin' && current.interactive && !isSubagentDead(current.status)) {
      const isSwarm = current.kind === 'swarm';
      const closeAgentBtn = el('button', 'wb-sub-close-link', isSwarm ? '解散' : '关闭');
      closeAgentBtn.type = 'button';
      closeAgentBtn.title = isSwarm ? '解散该蜂群成员并清理工作区' : '关闭该子智能体线程';
      closeAgentBtn.onclick = async () => {
        closeAgentBtn.disabled = true;
        try {
          await api(`/api/dimension/work/runs/${encodeURIComponent(activeRid)}/subagents/${encodeURIComponent(current.id)}/close`, {
            method: 'POST',
          });
          mergeSubagentEvent({
            subagentId: current.id,
            phase: 'closed',
            status: isSwarm ? 'killed' : 'shutdown',
            interactive: false,
          });
          renderSubagentsPane();
          (onNotify || messageActionNotice)(isSwarm ? '已解散该蜂群成员' : '已关闭子智能体线程');
        } catch (err) {
          closeAgentBtn.disabled = false;
          (onNotify || messageActionNotice)(err?.message || '关闭子智能体失败');
        }
      };
      subagentsHeadExtra.append(closeAgentBtn);
    }

    renderQuickSwitcher(allItems, current.id);

    const stream = el('div', 'wb-sub-stream');

    const metaParts = [current.kind === 'swarm' ? '蜂群成员' : (current.source === 'builtin' ? '轻量子代理' : subagentSourceLabel(current.source, current.sourceLabel))];
    if (current.rosterName) metaParts.push(`@${current.rosterName}`);
    if (current.agentType && current.agentType !== 'cli') metaParts.push(current.agentType);
    if (current.worktreeBranch) metaParts.push(`worktree · ${current.worktreeBranch}`);
    if (current.model) metaParts.push(current.model);
    let routingNote;
    if (current.modelRoute) {
      const route = current.modelRoute;
      metaParts.push([route.engineId,route.providerId].filter(Boolean).join(' / '));
      const attempts = Array.isArray(route.fallbackHistory) && route.fallbackHistory.length
        ? route.fallbackHistory : route.fallbackFrom ? [route.fallbackFrom] : [];
      if (attempts.length) {
        const reasons = attempts.map(from => {
          const explanation = {401:'认证失败',402:'请检查余额或计费权限',403:'拒绝访问',404:'接口或模型不存在',429:'请求受限'}[from.httpStatus];
          const reason = from.reason === 'peer_auth' ? '同任务已收到 HTTP 401，本成员未重复请求' :
            from.reason === 'peer_billing' ? '同任务已收到 HTTP 402，本成员未重复请求' :
            from.reason === 'cli_eligibility' ? '当前地区不可用' : from.httpStatus
            ? [explanation,'HTTP ' + from.httpStatus].filter(Boolean).join(' · ') : '请求未发出';
          return `${[from.engineId, from.providerId, from.model].filter(Boolean).join(' / ')}（${reason}）`;
        });
        routingNote = '开工前自动改派\n' + reasons.join('\n');
      }
      if (route.skippedEngine === 'antigravity' && !attempts.some(from => from.reason === 'cli_eligibility')) {
        const skip = '本任务刚收到地区限制，暂时跳过 Antigravity';
        routingNote = routingNote ? skip + '\n' + routingNote : skip;
      }
      const labels = {planning:'规划',frontend:'前端',backend:'后端',debugging:'排错',review:'审查',testing:'测试',data:'数据处理',writing:'写作',research:'资料调研',routine:'常规'};
      if (route.specialtyMatched) metaParts.push('专长匹配 · '+(labels[route.specialty] || route.specialty));
      if (route.benchmark?.rank) {
        const score = Number.isFinite(route.benchmark.score) ? `${route.benchmark.score} 分 · ` : '';
        const tasks = {javascript:'JavaScript',typescript:'TypeScript',python:'Python',tablejoin:'表格连接',tablereformat:'表格格式转换'};
        const benchmarkLabel = tasks[route.benchmarkTask] || route.benchmarkCategory;
        const reference = route.benchmarkApplied === false ? '（参考）' : '';
        metaParts.push(`LiveBench ${route.benchmarkRelease} · ${benchmarkLabel} ${score}${route.benchmark.rank}/${route.benchmark.of}${reference}`);
        if (route.benchmarkModel && route.benchmarkModel !== route.model) metaParts.push('评测型号 · '+route.benchmarkModel);
      }
      if (Number.isInteger(route.benchmarkComparedModels)) {
        const covered = route.benchmarkComparedModels;
        const candidates = route.benchmarkCandidateRoutes;
        if (covered < 2 && candidates > 1) metaParts.push(`同版评测覆盖 ${covered} 个型号 · 按设置派工`);
        else if (covered >= 2 && covered < candidates) metaParts.push(`同版可比较型号 · ${covered} 个`);
      } else if (route.benchmarkDisabled) {
        metaParts.push('按设置派工 · 此分工未选用公开评测');
      } else if (!route.benchmark?.rank) {
        metaParts.push('按设置派工 · 此分工无适用评测');
      }
    }
    if (current.forkContext) metaParts.push('已继承上下文');
    if (current.turnCount > 1) metaParts.push(`第 ${current.turnCount} 轮`);
    const durText = formatSubagentDuration(current.durationMs);
    if (durText) metaParts.push(durText);
    const metaCaption = el('div', 'wb-sub-meta-line');
    metaParts.forEach((part, idx) => {
      if (idx > 0) metaCaption.append(el('span', 'wb-sub-meta-sep', '·'));
      const seg = el('span', 'wb-sub-meta-seg', part);
      if (part.startsWith('@') || part.startsWith('worktree ·') || part === current.model) {
        seg.setAttribute('data-i18n-skip', '');
      }
      metaCaption.append(seg);
    });
    if (routingNote) metaCaption.append(el('span','wb-sub-meta-seg wb-sub-meta-route',routingNote));
    stream.append(metaCaption);
    if (current.kind === 'swarm' && current.runId) stream.append(projectCheckLink(current.runId));

    // Historical tool success stays immutable. Compare only on demand and
    // never attach a delayed result to a different member or turn.
    const turn = current.handoff?.turn;
    if (activeRid && turn > 0 && turn === current.turnCount &&
        current.handoff.receipts?.some(r=>r.ok && ['edit_file','write_file','verify_file'].includes(r.tool))) {
      const box=el('div','wb-member-file-check');
      const bar=el('div','wb-file-check-bar');
      const check=el('button','wb-member-filter wb-file-check','核对文件现状');
      check.type='button';
      check.title='只比对当前文件与本轮回执，不执行代码或修改文件';
      const status=el('span','wb-member-limit');
      status.setAttribute('role','status');
      const list=el('div','wb-file-check-list');
      bar.append(check,status);
      box.append(bar,list);
      stream.append(box);
      check.onclick=async()=>{
        if(check.disabled || !check.isConnected) return;
        check.disabled=true;
        list.replaceChildren();
        delete box.dataset.state;
        status.textContent='正在核对…';
        try {
          const result=await api('/api/dimension/work/runs/'+encodeURIComponent(activeRid)+
            '/subagents/'+encodeURIComponent(current.id)+'/file-state?turn='+turn);
          if(!check.isConnected || activeRid!==getCurrentRunId?.() || current.turnCount!==turn) return;
          if(result.agentId!==current.id || result.turn!==turn || !Array.isArray(result.files)) throw Error();
          const filesMatch=result.files.length>0 && result.files.every(f=>f.state==='matches');
          const summary=result.state==='matches'?'与回执一致':result.state==='changed'?'文件已变化，请重新验收':
            filesMatch?'所列文件一致，其他操作未核对':'未能完整核对';
          status.replaceChildren(el('span','',new Date().toLocaleTimeString()+' · '),el('span','',summary));
          for(const file of result.files){
            const line=el('div','wb-sub-step-line');
            const label=el('span','wb-sub-step-target',file.target);
            label.title=file.target;
            label.setAttribute('data-i18n-skip','');
            const scope=file.scope==='project'?'项目文件':file.scope==='task'?'任务文件':'目录未确认';
            line.append(el('span','wb-sub-step-verb',scope));
            const changed=file.state==='changed', same=file.state==='matches';
            line.append(label,el('span','wb-sub-step-mark status-'+(changed?'failed':same?'completed':'unknown'),
              changed?'已变化':same?'内容一致':'无法核对'));
            list.append(line);
          }
          box.dataset.state=result.state;
        } catch {
          status.textContent='未能获取回执，请重试';
        } finally { check.disabled=false; }
      };
    }

    if (current.prompt) {
      const promptBubble = el('div', 'wb-sub-turn-user', current.prompt);
      promptBubble.setAttribute('data-i18n-skip', '');
      stream.append(promptBubble);
    }

    const page = current.receiptPage;
    let switchHistoryFilter;
    const visibleSteps = page ? page.rows : current.steps;
    if (activeRid && (current.stepsTrimmed || current.toolCount > current.steps.length || current.turnCount > 1 || page)) {
      const nav = el('div','wb-member-pages');
      const button = (key,label,fn) => {
        const b = el('button','wb-member-filter',label);
        b.type='button';
        b.dataset.pageAction=key;
        b.dataset.hiveControl='page-'+current.id+'-'+key;
        b.onclick=fn;
        b.disabled=Boolean(current.loadingReceipts);
        nav.append(b);
      };
      const repaint = (focus, direction) => {
        if (!nav.isConnected || activeSubagentId!==current.id || subagentMap.get(current.id)!==current) return;
        renderSubagentsPane();
        const bar=subagentsBody.querySelector('.wb-member-pages');
        const filterButton = focus && subagentsBody.querySelector('.wb-member-filter[data-filter="'+focus+'"]');
        const action = name => bar?.querySelector('[data-page-action="'+name+'"]:enabled');
        const pageButton = direction && (action(direction) || action(direction==='next'?'prev':'next'));
        const destination = filterButton || pageButton || bar?.querySelector('[data-page-action]:enabled');
        destination?.scrollIntoView({block:'nearest'});
        destination?.focus({preventScroll:true});
      };
      async function loadPage(key, number, focus, direction) {
        if (current.loadingReceipts) return;
        current.loadingReceipts=true;
        current.pageError=false;
        const busy = el('span','wb-member-limit','正在查询回执…');
        busy.setAttribute('role','status');
        nav.append(busy);
        for (const btn of stream.querySelectorAll('[data-page-action], .wb-member-filter[data-filter]')) btn.disabled=true;
        const url='/api/dimension/work/runs/'+encodeURIComponent(activeRid)+'/subagents/'+encodeURIComponent(current.id)+'/receipts';
        const attached=()=>subagentMap.get(current.id)===current && activeSubagentId===current.id &&
          (current.runId || resolveActiveRunId())===activeRid;
        try {
          const index=page?.index || new Map();
          let through=page?.through;
          if (!page) {
            let after=0;
            do {
              const data=await api(url+'?index=1&after='+after+(through==null?'':'&through='+through));
              if (!attached()) return;
              through ??= data.through;
              if (!Array.isArray(data.receipts) || data.through!==through || (data.more && !(data.after>after)))
                throw Error('Invalid receipt index');
              for (const item of data.receipts) {
                for (const group of ['all',item.group,item.state]) {
                  if (!group) continue;
                  if (!index.has(group)) index.set(group,{count:0,pages:[]});
                  const bucket=index.get(group);
                  if (bucket.count%60===0) bucket.pages.push({start:item.seq,count:0});
                  const range=bucket.pages.at(-1);
                  range.end=item.seq;
                  range.count++;
                  bucket.count++;
                }
              }
              after=data.after;
              if (!data.more) break;
            } while (true);
          }
          const range=index.get(key)?.pages[number];
          const rows=[];
          if (range) {
            let after=range.start-1;
            while (after<range.end) {
              const data=await api(url+'?filter='+key+'&after='+after+'&through='+range.end);
              if (!attached()) return;
              if (!Array.isArray(data.receipts) || data.through!==range.end || !(data.after>after))
                throw Error('Invalid receipt page');
              for (const r of data.receipts) {
                rows.push({...r,id:'receipt-'+r.seq,status:r.status||(r.isError?'failed':'completed')});
              }
              after=data.after;
            }
            if (rows.length!==range.count) throw Error('Incomplete receipt page');
          }
          current.receiptPage={index,through,number,stepFilter:key,rows};
        } catch {
          current.pageError=true;
        } finally {
          current.loadingReceipts=false;
          if (attached()) {
            if (nav.isConnected) repaint(focus,direction);
            else scheduleRenderSubagents();
          }
        }
      }
      if (page) {
        switchHistoryFilter=key=>{ if (key!==page.stepFilter) loadPage(key,0,key); };
        const total=page.index.get(page.stepFilter)?.pages.length || 1;
        button('live','返回最近操作',()=>{ current.receiptPage=null; current.pageError=false; repaint(); });
        if (page.number>0) button('prev','上一页',()=>loadPage(page.stepFilter,page.number-1,null,'prev'));
        if (page.number+1<total) button('next','下一页',()=>loadPage(page.stepFilter,page.number+1,null,'next'));
        nav.append(el('span','wb-member-limit','历史回执 · 第 '+(page.number+1)+' 页 / 共 '+total+' 页'));
      } else button('open','从最早回执查看',()=>loadPage('all',0));
      if (current.loadingReceipts) nav.append(el('span','wb-member-limit','正在查询回执…'));
      if (current.pageError) nav.append(el('span','wb-member-limit','读取回执失败，请重试'));
      else if (page && !page.rows.length) nav.append(el('span','wb-member-limit','这段记录中没有已返回的操作'));
      stream.append(nav);
    }
    if (visibleSteps.length > 0) {
      const stepsBox = el('div', 'wb-sub-steps-clean');
      const filters = el('div', 'wb-member-filters');
      filters.setAttribute('role', 'group');
      filters.setAttribute('aria-label', '筛选成员操作');
      const groups = new Map([['all',page?'全部回执':'全部操作'],['read','读取'],['edit','写入'],['verify','文件核验'],
        ['command','命令'],['failed','失败'],['unknown','未确认']]);
      const rows = visibleSteps.map(st => {
        const pending = st.status === 'running' && isRunning && st.turn === current.turnCount;
        const ok = !st.isError && st.status === 'completed';
        const state = pending ? 'running' : st.isError ? 'failed' : ok ? 'completed' : 'unknown';
        const keys = new Set(['all',state]);
        if (st.toolName === 'verify_file') keys.add('verify');
        else if (st.toolName === 'read_file' || st.actionCategory === 'read') keys.add('read');
        else if (['edit','write'].includes(st.actionCategory)) keys.add('edit');
        else if (['command','exec'].includes(st.actionCategory) || st.toolName === 'host_exec') keys.add('command');
        const item = el('details', 'wb-sub-step-item status-' + state);
        item.open = st.expanded ?? st.isError;
        item.ontoggle = () => { if (item.isConnected) st.expanded = item.open; };
        const sum = el('summary', 'wb-sub-step-row');
        sum.dataset.hiveControl = 'step-' + current.id + '-' + st.turn + '-' + st.id;
        const ico = el('span','wb-sub-step-ico');
        ico.innerHTML = dockSvgIcon(subagentStepIconName(st.actionCategory),12);
        const target = el('span','wb-sub-step-target',st.target || '');
        target.setAttribute('data-i18n-skip','');
        const mark = el('span','wb-sub-step-mark status-' + state,
          pending ? '进行中' : st.isError ? '失败' : ok ? '完成' : '未确认');
        const verb = st.toolName === 'read_file' && st.read_scope === 'project' ? '读取项目文件' :
          st.toolName === 'read_file' && st.read_scope === 'task' ? '读取任务文件' :
          st.toolName === 'verify_file' ? '核验文件' : st.verb || st.toolName || '执行操作';
        if (current.turnCount>1 || page) sum.append(el('span','wb-member-limit','第 '+st.turn+' 轮'));
        sum.append(ico,el('span','wb-sub-step-verb',verb),target,mark);
        const pre = el('pre','wb-sub-step-pre thin-scroll',st.output || (pending ? '等待工具返回结果' :
          state === 'unknown' ? '这次操作没有收到结束回执' : '工具已返回，没有可展示的输出'));
        if (st.output) pre.setAttribute('data-i18n-skip','');
        item.append(sum,pre);
        stepsBox.append(item);
        return {keys,item};
      });
      const controls = new Map();
      function select(key) {
        (page || current).stepFilter = key;
        for (const [id,btn] of controls) btn.setAttribute('aria-pressed',String(id === key));
        if (!page) for (const row of rows) row.item.hidden = !row.keys.has(key);
      }
      for (const [key,label] of groups) {
        const count = page ? page.index.get(key)?.count : rows.filter(row=>row.keys.has(key)).length;
        if (!count) continue;
        const btn = el('button','wb-member-filter');
        btn.type = 'button';
        btn.dataset.filter = key;
        btn.dataset.hiveControl = 'filter-' + current.id + '-' + key;
        btn.append(el('span','',label),el('span','',String(count)));
        btn.disabled=Boolean(current.loadingReceipts);
        btn.onclick = () => page ? switchHistoryFilter(key) : select(key);
        controls.set(key,btn);
        filters.append(btn);
      }
      const selection = (page || current).stepFilter;
      select(controls.has(selection) ? selection : 'all');
      if (!page && current.stepsTrimmed) stream.append(el('div','wb-member-limit','仅统计最近 120 次操作'));
      stream.append(filters);
      stream.append(stepsBox);
    }

    if (current.inputs && current.inputs.length > 0) {
      for (const inp of current.inputs) {
        const turn = el('div', 'wb-sub-turn-user is-followup');
        const msg = el('span', '', inp.message);
        msg.setAttribute('data-i18n-skip', '');
        if (inp.turn>1) turn.append(el('div','wb-member-limit','第 '+inp.turn+' 轮'));
        turn.append(msg);
        stream.append(turn);
      }
    }

    if (isRunning && current.progress) {
      const prog = el('div', 'wb-sub-turn-progress', current.progress);
      prog.setAttribute('data-i18n-skip', '');
      stream.append(prog);
    }

    // A member can post to the coordinator before its last model response.
    // A reused roster name is not proof of authorship.
    const posted = !current.text && current.kind === 'swarm' && swarmBoardPosts.findLast(post =>
      !post.fromUser && post.authorAgentId === current.id && post.authorTurn === current.turnCount &&
      post.mentions.includes('coordinator'));
    if (posted) {
      const report = el('div','wb-sub-posted');
      const message = el('div','wb-sub-turn-progress',posted.message);
      message.setAttribute('data-i18n-skip','');
      report.append(el('strong','','已发给主会话的留言'),message,
        el('div','wb-member-limit','尚未收到本轮最终交接，请核对操作记录。'));
      stream.append(report);
    }

    const omittedEffects = current.handoff?.omitted_possible_effects;
    if (Number.isSafeInteger(omittedEffects) && omittedEffects > 0) {
      stream.append(el('div', 'wb-sub-turn-progress wb-sub-omitted',
        '交接摘要省略了 ' + omittedEffects + ' 条写入或命令记录，请核对上方操作后再继续。'));
    }
    if (current.error) {
      const err = el('div', 'wb-sub-turn-error', current.error);
      err.setAttribute('data-i18n-skip', '');
      stream.append(err);
    }

    if (activeRid && onSubagentDraft && subagentNeedsReview(current.status, current.handoff)) {
      const retry = el('button', 'wb-sub-copy-btn wb-sub-repair-draft', '拟一份补做指令');
      retry.type = 'button';
      retry.title = '在主输入框追加草稿，由你确认后发送';
      retry.onclick = () => {
        const latest = subagentMap.get(current.id);
        if (!retry.isConnected || activeRid !== getCurrentRunId?.() || !latest ||
            !subagentNeedsReview(latest.status, latest.handoff) || latest.id !== activeSubagentId) return;
        // Reference the assignment only. Never splice a tool error, worker answer or log into a user instruction.
        const label = String(latest.role || latest.nickname || latest.id).replace(/\s+/g, ' ').trim().slice(0, 160);
        const roster = latest.kind === 'swarm' && latest.source === 'builtin';
        const assignment = roster ? String(latest.prompt || '').split('【你的专属负责分片】：').at(-1)
          .replace(/\s+/g, ' ').trim() : '';
        const remaining = repairAssignment(assignment,latest.handoff,latest.turnCount);
        const boundary = roster ? repairWriteBoundary(assignment,remaining,latest.handoff) : '';
        const reviewOnly = boundary.startsWith('\n【补做可写文件】[]');
        // A quoted creation command is still a deliverable to the native
        // verifier. Describe historical targets as references on read-only turns.
        const summary = reviewOnly ? remaining.replace(
          /创建|生成|新建|写入|写到|另存为|保存为|输出到|\b(?:create|generate|write|save as)\s+/gi,'原交付目标 ') : remaining;
        const excerpt = summary.length > 200 ? summary.slice(0, 199) + '…' : summary;
        const target = JSON.stringify(label) + (excerpt && excerpt !== label ? '，分工摘要 ' + JSON.stringify(excerpt) : '');
        const turn = latest.handoff?.turn ?? latest.turnCount;
        const selector = {action:'history',agent_id:latest.id};
        if (Number.isSafeInteger(turn) && turn>0) selector.turn=turn;
        const check = roster ? '\n本轮请先重新调用 Ratkin 查交接历史和工具回执，参数 ' + JSON.stringify(selector) +
          '。不要沿用上轮的文件状态。查不到对应记录就停下说明。\n' : '';
        const prior = !reviewOnly && remaining !== assignment
          ? '先读回已有文件，保留他人的改动。文件缺失时按原分工补齐，有冲突先说明。' : '';
        const action = reviewOnly ? '只补做核对，不执行修改。' : latest.handoff?.budget_exhausted
          ? '先核对现有成果，优先让原成员接着做剩下的工作。'
          : latest.status === 'needs_review'
          ? '请按原验收要求复核这项交付，补齐缺失内容并检查返回格式。'
          : '请核对这项工作的执行记录和现有成果，只补做尚未完成的部分。';
        const scope = roster && !reviewOnly ? '只能改动本分工明确要求的文件，不得清理、删除或改动其他文件，包括主会话此前的产物。' : '';
        onSubagentDraft(activeRid, '仅处理本次任务中的子任务 ' + target + '（' +
          subagentStatusLabel(latest.status) + '）。' + check + scope + prior + action +
          '保留其他成员已经完成的成果，不重复执行已生效的操作。' +
          (reviewOnly ? '核对结束时区分已确认的文件和仍待补做的文件。' : '请用三句以内说明保留了什么、补了什么、还有什么没完成。') +
          boundary);
      };
      stream.append(retry);
    }

    if (current.text) {
      const replyWrap = el('div', 'wb-sub-turn-assistant');
      if (current.handoff?.turn === current.turnCount && current.kind === 'swarm')
        replyWrap.append(el('div','wb-member-limit','交接时的记录'));
      const mdHost = el('div', 'wb-sub-result-md');
      mdHost.setAttribute('data-i18n-skip', '');
      try {
        renderRichMessage(mdHost, current.text);
      } catch {
        mdHost.textContent = current.text;
      }
      const actions = el('div', 'wb-sub-reply-actions');
      const copyBtn = el('button', 'wb-sub-text-btn', '复制');
      copyBtn.type = 'button';
      copyBtn.onclick = async () => {
        const ok = await copyMessageText(current.text);
        (onNotify || messageActionNotice)(ok ? '已复制鼠鼠结论' : '复制失败');
      };
      actions.append(copyBtn);
      replyWrap.append(mdHost, actions);
      stream.append(replyWrap);
    } else if (isRunning && !current.progress && !current.steps.length) {
      stream.append(el('div', 'wb-sub-waiting', '正在处理…'));
    }

    if (current.artifacts.length > 0) {
      const filesBox = el('div', 'wb-sub-files');
      const filesLabel = el('div', 'wb-sub-files-label');
      const filesIco = el('span', 'wb-sub-files-ico');
      filesIco.innerHTML = dockSvgIcon('file', 11);
      filesLabel.append(filesIco, el('span', '', '涉及文件'));
      filesBox.append(filesLabel);
      for (const p of current.artifacts) {
        const itemEl = el('div', 'wb-sub-artifact-item', p);
        itemEl.setAttribute('data-i18n-skip', '');
        filesBox.append(itemEl);
      }
      stream.append(filesBox);
    }

    subagentsBody.append(stream);
  }

  function openSubagents(subagentId = '') {
    if (subagentId === BOARD_VIEW_ID && swarmBoardPosts.length > 0) {
      subagentViewMode = 'board';
    } else if (subagentId && subagentMap.has(subagentId)) {
      activeSubagentId = subagentId;
      subagentViewMode = 'thread';
    } else if (!activeSubagentId || !subagentMap.has(activeSubagentId)) {
      subagentViewMode = 'list';
    }
    openShellTab('subagents');
  }

  function clearSubagents() {
    if (subagentRenderTimer) {
      window.clearTimeout(subagentRenderTimer);
      subagentRenderTimer = 0;
    }
    subagentOrder.length = 0;
    subagentMap.clear();
    swarmBoardPosts.length = 0;
    swarmBoardTitle = '';
    swarmBoardRunId = '';
    activeSubagentId = '';
    subagentViewMode = 'list';
    subagentHasUnread = false;
    updateSubagentsBadge();
    if (!host.hidden && shellTab === 'subagents') renderSubagentsPane();
  }

  function openPanel(targetTab) {
    setTab(targetTab);
    openShellTab('home');
  }

  queueMicrotask(restoreBrowserTabs);

  return {
    isOpen: () => !host.hidden,
    activeTab: () => activeTab,
    shellTab: () => shellTab,
    inspectedMemberId: () => (!host.hidden && shellTab === 'home' && activeTab === 'inspector' ? inspectorData?.memberId || '' : ''),
    openSubagents,
    batchRepairPlan: (rid, members) => rid===getCurrentRunId?.() ? batchRepairPlan(rid, members, subagentMap) : null,
    toggleSubagents() {
      if (!host.hidden && shellTab === 'subagents') {
        close({ byUser: true });
        return false;
      }
      openSubagents();
      return true;
    },
    upsertSubagentEvent(payload, { autoReveal = false } = {}) {
      const existingBefore = payload?.subagentId || payload?.agentId || payload?.id
        ? subagentMap.get(String(payload.subagentId || payload.agentId || payload.id).trim())
        : null;
      const wasBusy = existingBefore ? isSubagentBusy(existingBefore.status) : false;
      const merged = mergeSubagentEvent(payload);
      if (!merged) return;
      const { entry, isNew, isBoard } = merged;
      if (entry && (isNew || isSubagentBusy(entry.status))) {
        activeSubagentId = activeSubagentId || entry.id;
      }
      if (isBoard && isNew && payload?.boardPost) {
        const author = String(payload.boardPost.author || '');
        if (author === 'coordinator' || author === 'user') {
          const firstMention = Array.isArray(payload.boardPost.mentions) ? payload.boardPost.mentions[0] : '';
          const dst = firstMention ? findRatkinByAuthor(firstMention) : null;
          if (dst) markMotionHint(dst.id, 'dispatched');
          queueHiveToasterCue('dispatch', dst?.id || '');
        } else {
          const src = findRatkinByAuthor(author);
          if (src) markMotionHint(src.id, 'posted');
          queueHiveToasterCue('receive', src?.id || '');
        }
      } else if (entry) {
        const nowBusy = isSubagentBusy(entry.status);
        if (isNew || payload?.phase === 'input') {
          markMotionHint(entry.id, 'dispatched');
          queueHiveToasterCue('dispatch', entry.id);
        } else if (payload?.phase === 'completed' || (wasBusy && !nowBusy && ['completed','waiting'].includes(entry.status))) {
          markMotionHint(entry.id, 'completed');
          queueHiveToasterCue('receive', entry.id);
        }
      }

      if (autoReveal && isNew) {
        const dismissedThisRun = userDismissedRunId && userDismissedRunId === (currentRunId || autoRevealRunId);
        const onBrowserOrCanvas = !host.hidden && (Boolean(getActiveWebTab()) || shellTab === 'canvas');
        const alreadyViewingDetail = !host.hidden && shellTab === 'subagents' && (subagentViewMode === 'thread' || subagentViewMode === 'board');
        if (!dismissedThisRun && !onBrowserOrCanvas) {
          if (!alreadyViewingDetail) {
            subagentViewMode = 'list';
          }
          openShellTab('subagents');
          return;
        }
        subagentHasUnread = true;
      } else if (shellTab !== 'subagents' && (isNew || isBoard || payload?.phase === 'completed' || payload?.phase === 'failed')) {
        subagentHasUnread = true;
      }
      scheduleRenderSubagents();
    },
    playHiveToasterDemo(mode = 'dispatch', targetId = '') {
      return runHiveToasterCue(mode, targetId);
    },
    setSubagents(items = [], { runId = '', board = [], boardTitle = '' } = {}) {
      if (runId) resetAutoRevealFor(runId);
      subagentOrder.length = 0;
      subagentMap.clear();
      swarmBoardPosts.length = 0;
      swarmBoardTitle = String(boardTitle || '');
      swarmBoardRunId = String(runId || '');
      activeSubagentId = '';
      subagentViewMode = 'list';
      subagentHasUnread = false;
      if (Array.isArray(items)) {
        for (const it of items) mergeSubagentEvent(it);
      }
      if (Array.isArray(board)) {
        for (const p of board) mergeSwarmBoardPost(p, { runId });
      }
      if (subagentOrder.length) activeSubagentId = subagentOrder[subagentOrder.length - 1];
      updateSubagentsBadge();
      if (!host.hidden && shellTab === 'subagents') renderSubagentsPane();
    },
    clearSubagents,
    getSubagents() {
      return getSubagentsList().map(item => ({
        id: item.id,
        role: item.role,
        source: item.source,
        sourceLabel: subagentSourceLabel(item.source, item.sourceLabel),
        mode: item.mode,
        model: item.model,
        status: item.status,
        durationMs: item.durationMs,
        toolCount: Math.max(item.toolCount, item.steps.length),
        stepCount: item.steps.length,
      }));
    },
    openCanvas() {
      openShellTab('canvas');
    },
    async openCanvasGraph(canvasId, linkCtx = null, options = {}) {
      openShellTab('canvas');
      await modelCanvasCtrl.openGraph(canvasId, linkCtx, options);
    },
    async attachCanvasRun(canvasId, canvasRunId, { reveal = false } = {}) {
      if (reveal || (!host.hidden && shellTab === 'canvas')) {
        openShellTab('canvas');
      }
      await modelCanvasCtrl.attachRun(canvasId, canvasRunId);
    },
    ensureCanvasSaved(canvasId = '') {
      return modelCanvasCtrl.ensureSaved(canvasId);
    },
    setCanvasWorkLink(linkCtx = null) {
      modelCanvasCtrl.setWorkLink(linkCtx);
    },
    refreshCanvasLibrary() {
      return modelCanvasCtrl.refreshLibrary();
    },
    openSideChat(runId = '') {
      window.__dimensionOpenSideChat?.(runId || resolveActiveRunId());
    },
    setActiveRunId(runId = '') {
      selectRun(String(runId || '').trim());
    },
    openDesktop() {
      // 旧版 Linux 桌面已下线：直接打开内置浏览器
      if (webTabs.length) openShellTab(webTabs[0].id);
      else openBrowserTabWithUrl('');
    },
    syncAgentBrowser,
    takeoverBrowserEngine,
    openBrowserUrl(url, { newTab = false, title = '' } = {}) {
      const clean = normalizeBrowserInput(url);
      if (!clean) return openBrowserTabWithUrl('');
      if (!newTab) {
        const existing = webTabs.find(t => !t.engineSessionId && t.url === clean);
        if (existing) {
          openShellTab(existing.id);
          return existing.id;
        }
      }
      return openBrowserTabWithUrl(clean, { activate: true, title });
    },
    openBrowserNewTab(url = '') {
      return openBrowserTabWithUrl(url, { activate: true });
    },
    openBrowserTab(tabId) {
      if (!webTabs.some(t => t.id === tabId)) return false;
      openShellTab(tabId);
      return true;
    },
    closeBrowserTab(tabId) {
      closeWebTab(tabId);
    },
    getBrowserTabs() {
      return webTabs.map(t => ({
        id: t.id,
        url: t.url || '',
        title: t.title || (t.url ? extractPortLabel(t.url) : '新标签页'),
        loading: Boolean(t.loading),
        active: !host.hidden && shellTab === t.id,
      }));
    },
    toggleBrowser() {
      if (!host.hidden && getActiveWebTab()) {
        close({ byUser: true });
        return false;
      }
      if (webTabs.length > 0) {
        const target = (lastWebTabId && webTabs.some(t => t.id === lastWebTabId))
          ? lastWebTabId
          : webTabs[webTabs.length - 1].id;
        openShellTab(target);
      } else {
        openBrowserTabWithUrl('');
      }
      return true;
    },
    syncNativeOverlay: () => scheduleNativeBoundsSync(),
    updateOverview({ runId = '', steps = [], uploads = [], projectPath = '', outcome = null, usage = null, autoReveal = false } = {}) {
      if (runId) selectRun(runId);
      if (runId) resetAutoRevealFor(runId);
      progressSteps = Array.isArray(steps) ? steps : [];
      uploadedItems = Array.isArray(uploads) ? uploads : [];
      overviewProjectPath = typeof projectPath === 'string' ? projectPath : '';
      overviewOutcome = outcome;
      overviewUsage = usage?.runId===currentRunId ? usage : null;
      const checksLink = subagentsBody.querySelector('.wb-project-check');
      if (checksLink) renderProjectCheckLink(checksLink);
      if (!host.hidden && shellTab === 'home' && activeTab === 'overview') {
        renderOverviewPane();
      } else if (autoReveal && host.hidden && progressSteps.length > 0 && window.innerWidth > 1080 && claimAutoReveal('overview')) {
        openPanel('overview');
      }
    },
    updateArtifacts({
      overviewActions: nextActions = null,
      runId = '',
      files: nextFiles = [],
      changes: nextChanges = [],
      observations: nextObservations = [],
      sandboxCheckouts: nextSandbox = [],
      checkpoints: nextCheckpoints = null,
      warning = '',
      autoReveal = false,
    } = {}) {
      if (runId) selectRun(runId);
      overviewActions = nextActions;
      refreshWarning = warning;
      const prevPrimary = files.filter(f => f.category !== 'byproduct').length + fileChanges.length + sandboxCheckouts.length;
      if (runId) resetAutoRevealFor(runId);
      files = Array.isArray(nextFiles) ? nextFiles : [];
      fileChanges = Array.isArray(nextChanges) ? nextChanges : [];
      observations = Array.isArray(nextObservations) ? nextObservations : [];
      sandboxCheckouts = Array.isArray(nextSandbox) ? nextSandbox : [];
      if (Array.isArray(nextCheckpoints)) {
        checkpoints = nextCheckpoints;
        if (activeCheckpointId && !checkpoints.some(c => c.id === activeCheckpointId)) {
          activeCheckpointId = '';
        }
      }

      const primary = files.filter(f => f.category !== 'byproduct');
      const sbChanges = sandboxCheckouts.reduce((acc, s) => acc + ((s.diff?.changes || []).length), 0);
      const totalPrimary = primary.length + fileChanges.length + sbChanges;
      artTabBtn.textContent = totalPrimary ? `实时画布 (${primary.length || sbChanges || fileChanges.length})` : '实时画布';

      if (primary.length && !files.some(f => f.url === selectedFileUrl && (showByproducts || f.category !== 'byproduct'))) {
        const entryFile = primary.find(f => /\.html?$/i.test(f.name))
          || primary.find(f => /\.svg$/i.test(f.name))
          || primary.find(f => /\.md$/i.test(f.name))
          || primary[0];
        selectedFileUrl = entryFile.url;
      }

      const nextSig = JSON.stringify({
        runId: currentRunId,
        sel: selectedFileUrl,
        cpLen: checkpoints.length,
        refreshWarning,
        dev: devServerUrl,
        f: files.map(f => [cacheKeyOfFile(f), f.available, f.deliveryVersion, f.acceptedAttempt, f.reason]),
        c: fileChanges.length,
        s: sbChanges,
      });

      const hasCanvasTarget = primary.some(f => /\.(html?|svg)$/i.test(f.name));

      if (!host.hidden) {
        if (shellTab === 'home') {
          if (activeTab === 'overview') {
            renderOverviewPane();
            // Auto-jump to Live Canvas when an interactive HTML/SVG deliverable is freshly created!
            if (autoReveal && prevPrimary === 0 && hasCanvasTarget) {
              lastRenderedSignature = nextSig;
              viewMode = 'preview';
              setTab('artifacts');
            }
          } else if (activeTab === 'artifacts' && nextSig !== lastRenderedSignature) {
            lastRenderedSignature = nextSig;
            renderArtifactsPane();
          }
        }
      } else if (autoReveal && host.hidden && ((prevPrimary === 0 && totalPrimary > 0) || (hasCanvasTarget && nextSig !== lastRenderedSignature)) && claimAutoReveal(hasCanvasTarget ? 'canvas' : 'artifacts')) {
        lastRenderedSignature = nextSig;
        if (hasCanvasTarget) {
          viewMode = 'preview';
          openPanel('artifacts');
        } else {
          openPanel('overview');
        }
      }
    },
    registerDevServerUrl(url, { autoReveal = false } = {}) {
      const clean = String(url || '').trim();
      if (!clean) return;
      const isNew = devServerUrl !== clean;
      devServerUrl = clean;
      if (autoReveal && isNew && host.hidden && claimAutoReveal(`devserver:${clean}`)) {
        viewMode = 'devserver';
        openPanel('artifacts');
      } else if (!host.hidden) {
        if (shellTab === 'home') {
          if (activeTab === 'overview') renderOverviewPane();
          else if (activeTab === 'artifacts') renderArtifactsPane();
        } else {
          const curWeb = getActiveWebTab();
          if (curWeb && !curWeb.url) renderStartPage(curWeb);
        }
      }
    },
    openDevServerUrl(url) {
      if (url) devServerUrl = String(url).trim();
      if (!devServerUrl) return;
      if (nativeBrowserReady) {
        const clean = normalizeBrowserInput(devServerUrl);
        const existing = webTabs.find(t => t.url === clean);
        if (existing) openShellTab(existing.id);
        else openBrowserTabWithUrl(clean);
        return;
      }
      viewMode = 'devserver';
      openPanel('artifacts');
    },
    openCheckHistory(runId) {
      if (!runId || runId !== currentRunId || !progressSteps.some(s=>s.checkLabel && s.receiptId)) return false;
      openPanel('overview');
      if (currentRunId !== runId) return false;
      checkView = progressSteps.filter(s=>s.checkLabel && s.receiptId).length > 4 ? 'all' : 'recent';
      renderOverviewPane();
      const first = ovPane.querySelector('.work-check-record');
      if (!first) return false;
      const section = first.closest('details');
      if (section) section.open = true;
      first.focus({preventScroll:true});
      first.scrollIntoView({block:'nearest',inline:'nearest'});
      return true;
    },
    openCheckReceipt(runId, seq) {
      if (!runId || runId !== currentRunId || !Number.isSafeInteger(seq) || seq < 1) return false;
      const step = progressSteps.find(s => s.sourceRunId === runId && s.sourceSeq === seq &&
        s.receiptId && s.received && ['command','check'].includes(s.category));
      if (!step) return false;
      openPanel('overview');
      return currentRunId === runId && revealReceipt(step.receiptId);
    },
    toggleOverview() {
      if (!host.hidden && shellTab === 'home' && activeTab === 'overview') close({ byUser: true });
      else openPanel('overview');
    },
    openOverview({ section } = {}) {
      openPanel('overview');
      if (section !== 'products') return;
      const products = ovPane.querySelector('details[data-section="products"]');
      if (!products) return;
      products.open = true;
      products.firstElementChild.focus({ preventScroll:true });
      ovPane.scrollTop += products.getBoundingClientRect().top - ovPane.getBoundingClientRect().top;
    },
    openArtifacts({ fileUrl, checkpointId, showChanges = false, showSandbox = false } = {}) {
      if (checkpointId !== undefined) {
        activeCheckpointId = checkpointId || '';
      }
      if (fileUrl) {
        const target = files.find(f => f.url === fileUrl);
        if (target?.category === 'byproduct') showByproducts = true;
        selectedFileUrl = fileUrl;
        viewMode = 'preview';
      } else if (showSandbox) {
        viewMode = 'sandbox';
      } else if (showChanges) {
        viewMode = 'changes';
      } else if (viewMode === 'devserver' && !devServerUrl) {
        viewMode = 'preview';
      }
      openPanel('artifacts');
    },
    openInspector(data) {
      inspectorData = data;
      inspTabBtn.hidden = !inspectorData;
      if (inspectorData) {
        inspTabBtn.textContent = `${inspectorData.memberName || '成员'} · 思路`;
      }
      openPanel('inspector');
    },
    updateInspector(data) {
      if (!data) {
        inspectorData = null;
        inspTabBtn.hidden = true;
        if (activeTab === 'inspector') setTab('overview');
        return;
      }
      inspectorData = data;
      inspTabBtn.hidden = false;
      inspTabBtn.textContent = `${data.memberName || '成员'} · 思路`;
      if (!host.hidden && shellTab === 'home' && activeTab === 'inspector') {
        renderInspectorPane();
      }
    },
    close,
    clearWorkState() {
      if (shellTab === 'canvas') modelCanvasCtrl.deactivate();
      cleanupPreviewHost();
      currentRunId = '';
      delete ovPane.dataset.runId;
      overviewActions = null;
      checkView = "recent";
      files = [];
      fileChanges = [];
      observations = [];
      sandboxCheckouts = [];
      checkpoints = [];
      progressSteps = [];
      uploadedItems = [];
      overviewProjectPath = '';
      overviewOutcome = null;
      overviewUsage = null;
      modelUsage.clear();
      expandEarlierSteps = false;
      activeCheckpointId = '';
      refreshWarning = '';
      devServerUrl = '';
      selectedFileUrl = '';
      showByproducts = false;
      inspectorData = null;
      lastRenderedSignature = '';
      sourceCache.clear();
      checkpointFileCache.clear();
      inspTabBtn.hidden = true;
      artTabBtn.textContent = '实时画布';
      clearSubagents();
      // 保留用户打开的内置浏览器标签页：仅当当前不在看网页时才收起右侧栏
      if (!getActiveWebTab()) {
        if (shellTab !== 'home') {
          shellTab = 'home';
          homeShellPane.hidden = false;
          subagentsShellPane.hidden = true;
          canvasShellPane.hidden = true;
          webShellPane.hidden = true;
          browserTabStrip.hidden = true;
          navBar.hidden = true;
          renderBrowserTabBar();
        }
        close({ byUser: false });
      }
    },
    clear() {
      this.clearWorkState();
    },
  };
}
