// QQ / TIM 通道统一控制台（5 主题适配 · 严格 CSP 合规 · 4 栏工作台）

const PROTOCOL_PRESETS = [
  {
    id: 'llbot',
    name: 'LuckyLilliaBot',
    badge: 'LLBot · 推荐',
    desc: 'Windows 原生直连 · 兼容双鉴权与语音/识图',
    patch: {
      mode: 'onebot_ws',
      runtimeMode: 'auto',
      onebotVendor: 'llbot',
      onebotWsUrl: 'ws://127.0.0.1:3001',
      onebotAuthStyle: 'both',
      heartbeatIntervalMs: 15000,
      heartbeatTimeoutMs: 20000,
      enableImageScan: true,
      maxImagesPerMessage: 2,
      enableVoiceTranscript: true,
      enableReplyContext: true,
      enableForwardExpand: true,
      ignoreAtAll: true,
      replyWithQuote: true,
    },
  },
  {
    id: 'napcat',
    name: 'NapCat v4',
    badge: '扫码巡检',
    desc: '支持 WebUI 6099 巡检、二维码扫码与转发补偿',
    patch: {
      mode: 'onebot_ws',
      runtimeMode: 'auto',
      onebotVendor: 'napcat',
      onebotWsUrl: 'ws://127.0.0.1:3001',
      onebotAuthStyle: 'both',
      heartbeatIntervalMs: 15000,
      heartbeatTimeoutMs: 20000,
      napcatWebuiPort: 6099,
      enableImageScan: true,
      maxImagesPerMessage: 2,
      enableVoiceTranscript: true,
      enableReplyContext: true,
      enableForwardExpand: true,
      ignoreAtAll: true,
      replyWithQuote: true,
    },
  },
  {
    id: 'generic_onebot',
    name: '通用 OneBot v11',
    badge: '标准协议',
    desc: '兼容 Lagrange / LLOneBot / TIM 适配器',
    patch: {
      mode: 'onebot_ws',
      runtimeMode: 'auto',
      onebotVendor: 'generic',
      onebotWsUrl: 'ws://127.0.0.1:3001',
      onebotAuthStyle: 'both',
      heartbeatIntervalMs: 15000,
      heartbeatTimeoutMs: 20000,
    },
  },
  {
    id: 'qq_official',
    name: '腾讯官方 QQ 机器人',
    badge: '官方合规',
    desc: '直连 OpenAPI v2，支持 WS 与 Ed25519 Webhook',
    patch: {
      mode: 'qq_official',
      qqOfficialTransport: 'websocket',
      qqSandboxApi: true,
    },
  },
  {
    id: 'webhook',
    name: '自定义 Webhook',
    badge: '极简集成',
    desc: '开放本机入站 HTTP 接口与可选回调地址',
    patch: {
      mode: 'webhook',
    },
  },
];

const RUNTIME_MODES = [
  {
    id: 'auto',
    label: 'Windows 原生优先',
    badge: '推荐',
    desc: '优先使用本机内置 Node.js 直连 127.0.0.1，低延迟、无需跨网段。',
  },
  {
    id: 'windows_native',
    label: '强制 Windows 原生',
    badge: '零跨网段',
    desc: '始终在 Windows 本机 Node 进程中运行中继，低延迟直连本机 LLBot / NapCat。',
  },
  {
    id: 'wsl_sandbox',
    legacy: true,
    label: 'WSL2 隔离沙盒（旧版）',
    badge: '沙盒',
    desc: '运行在 WSL2 (+ Bubblewrap) Linux 沙盒内，适合需要严格系统隔离的场景。',
  },
];

const PROTOCOL_MODES = [
  {
    id: 'onebot_ws',
    label: 'OneBot v11 正向 WS',
    badge: '推荐',
    desc: '中继主动连接本机或局域网 OneBot v11 协议端（LLBot / NapCat / Lagrange / TIM）。',
  },
  {
    id: 'onebot_reverse_ws',
    label: 'OneBot v11 反向 WS',
    badge: '被动接入',
    desc: '内置零依赖 RFC 6455 服务端等待协议端反连，完整支持分片重组与双向鉴权。',
  },
  {
    id: 'qq_official',
    label: '腾讯官方 QQ 机器人',
    badge: '官方合规',
    desc: '直连腾讯 QQ 开放平台 OpenAPI v2，支持 WebSocket 长连接与 Webhook 回调。',
  },
  {
    id: 'webhook',
    label: '通用 HTTP Webhook',
    badge: '极简自定义',
    desc: '开放 /api/dimension/qq-bridge/inbound 入站接口并支持可选回调。',
  },
];

const ONEBOT_VENDORS = [
  { id: 'auto', label: '自动探测 (Auto)' },
  { id: 'llbot', label: 'LuckyLilliaBot (LLBot)' },
  { id: 'napcat', label: 'NapCat v4' },
  { id: 'generic', label: '通用 OneBot v11' },
];

const AUTH_STYLE_OPTIONS = [
  { id: 'both', label: '头+参数双兼容' },
  { id: 'header', label: 'Bearer 请求头' },
  { id: 'query', label: 'URL 参数' },
];

const GROUP_TRIGGER_OPTIONS = [
  { id: 'at_only', label: '仅 @机器人（推荐）' },
  { id: 'prefix', label: '前缀触发' },
  { id: 'all', label: '全部消息响应' },
];

const MONITOR_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'group', label: '仅群聊' },
  { id: 'private', label: '仅私聊' },
  { id: 'blocked', label: '仅被拦截' },
  { id: 'notice', label: '仅通知' },
];

const DEFAULT_SCAN_PORTS = [
  { port: 3000, host: '127.0.0.1', open: false, role: 'OneBot HTTP / 扩展口', note: '待扫描' },
  { port: 3001, host: '127.0.0.1', open: false, role: 'OneBot v11 正向 WS', note: '待扫描' },
  { port: 3002, host: '127.0.0.1', open: false, role: 'OneBot 备用 WS', note: '待扫描' },
  { port: 6099, host: '127.0.0.1', open: false, role: 'NapCat WebUI', note: '待扫描' },
  { port: 3080, host: '127.0.0.1', open: false, role: 'LLBot WebUI / WS', note: '待扫描' },
  { port: 8080, host: '127.0.0.1', open: false, role: '通用本地服务口', note: '待扫描' },
];

const STATE_META = {
  connected: { label: '已连接', cls: 'is-ok' },
  listening: { label: '监听等待中', cls: 'is-info' },
  connecting: { label: '连接中…', cls: 'is-warn' },
  starting: { label: '启动中…', cls: 'is-warn' },
  reconnecting: { label: '断开重连中…', cls: 'is-warn' },
  error: { label: '异常', cls: 'is-err' },
  stopped: { label: '未启动', cls: 'is-idle' },
};

const IGNORE_REASON_LABELS = {
  empty: '消息内容为空',
  user_not_in_whitelist: '发送者 QQ 不在白名单内（已被安全策略拦截）',
  group_not_in_whitelist: '该群号不在白名单内（已被安全策略拦截）',
  ignored_whitelist: '未在白名单内，已被安全策略拦截',
  group_requires_at: '群聊当前仅响应 @机器人',
  group_requires_prefix: '群聊消息未携带触发前缀或 @机器人',
  ignored_trigger: '未命中群聊触发条件',
  ignored_at_all: '已忽略 @全体成员 误唤醒',
  empty_after_prefix: '去掉触发前缀后消息为空',
  duplicate: '重复消息已自动去重',
  ignored_duplicate: '重复消息已自动去重',
  rate_limited: '触发最小回复间隔限流',
  ignored_rate_limit: '触发最小回复间隔限流',
  no_bot_available: '当前 Chat 名单中暂无可用角色',
  empty_reply: '模型未返回可见文本',
  error: '处理异常',
};

const QUICK_SIM_CMDS = [
  { label: '/帮助', text: '/帮助' },
  { label: '/角色', text: '/角色' },
  { label: '/切换 Claude', text: '/切换 Claude' },
  { label: '/切换 DeepSeek', text: '/切换 DeepSeek' },
  { label: '/状态', text: '/状态' },
];

const TABS = [
  { id: 'connect', label: '连接与协议端', icon: 'link' },
  { id: 'monitor', label: '实时消息监听', icon: 'radar' },
  { id: 'scan', label: 'NapCat / 识图', icon: 'qr' },
  { id: 'governance', label: '安全治理与调试', icon: 'shield' },
];

const SVG_ICONS = {
  channel: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h6a2.5 2.5 0 0 1 2.5 2.5v5A2.5 2.5 0 0 1 13 13H9.2l-3.2 2.6a.6.6 0 0 1-1-.46V13A2.5 2.5 0 0 1 4.5 10.5v-5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12" cy="8" r="1" fill="currentColor"/></svg>',
  link: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.5 9.5 9.5 6.5M5.8 11.2 4.4 12.6a2.4 2.4 0 0 1-3.4-3.4l1.4-1.4M10.2 4.8l1.4-1.4a2.4 2.4 0 1 1 3.4 3.4l-1.4 1.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  radar: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M8 8 11.8 4.2M8 5a3 3 0 1 0 3 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/></svg>',
  qr: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.2" y="2.2" width="4.4" height="4.4" rx="1" stroke="currentColor" stroke-width="1.4"/><rect x="9.4" y="2.2" width="4.4" height="4.4" rx="1" stroke="currentColor" stroke-width="1.4"/><rect x="2.2" y="9.4" width="4.4" height="4.4" rx="1" stroke="currentColor" stroke-width="1.4"/><path d="M9.6 9.6h1.6v1.6H9.6zM12.2 9.6h1.6v1.6h-1.6zM9.6 12.2h1.6v1.6H9.6zM12.2 12.2h1.6v1.6h-1.6z" fill="currentColor"/></svg>',
  shield: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2 13 4v3.8c0 3.1-2.1 5.4-5 6.2-2.9-.8-5-3.1-5-6.2V4l5-2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="m5.8 8.1 1.5 1.5 3-3.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 3.6 12.5 8 5 12.4V3.6Z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.4" fill="currentColor"/></svg>',
  refresh: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.4-3.5M13 2.8v2.6h-2.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  trash: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3.2A1 1 0 0 1 7 2.2h2a1 1 0 0 1 1 1v1.3M4.5 4.5l.6 8.3a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  copy: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.4" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10.5H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  quote: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H6v3H4.5v2H6v2H3V6.5Zm6.5 0A2.5 2.5 0 0 1 12 4h.5v3H11v2h1.5v2h-3V6.5Z" fill="currentColor"/></svg>',
  mic: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="6" y="2.2" width="4" height="6.8" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M3.8 7.8a4.2 4.2 0 0 0 8.4 0M8 12v2M6 14h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  layers: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.4 13.5 5.4 8 8.4 2.5 5.4 8 2.4Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2.5 8.4 8 11.4l5.5-3M2.5 11.2 8 14.2l5.5-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  image: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" stroke="currentColor" stroke-width="1.4"/><circle cx="5.8" cy="6.2" r="1.1" fill="currentColor"/><path d="m2.8 11.8 3.1-3.1 2.4 2.2 2.2-2.2 2.7 3.1" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.5 8.2 3 3 6-6.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  alert: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.3 14 13H2L8 2.3Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.2v3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.2" r=".8" fill="currentColor"/></svg>',
  close: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  external: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.5 2.5h4v4M13.3 2.7 7.6 8.4M12 9.2v3.3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  save: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 2.5h7.6l2 2v9a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5 2.5v3.5h5.2V2.5M5 13.5V9.5h6v4" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>',
  pulse: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M1.8 8.2h2.7l1.6-4 2.4 7.6 1.7-3.6h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createIcon(name, className = 'qb-ico') {
  const span = document.createElement('span');
  span.className = className;
  span.setAttribute('aria-hidden', 'true');
  // 仅渲染内置静态常量 SVG，绝不拼入任何外部文本
  span.innerHTML = SVG_ICONS[name] || '';
  return span;
}

function isSafeImageSrc(url) {
  const s = String(url || '').trim();
  if (!s) return false;
  return (
    s.startsWith('data:image/') ||
    s.startsWith('blob:') ||
    s.startsWith('/') ||
    s.startsWith('http://') ||
    s.startsWith('https://')
  );
}

function resolveImageUrl(img) {
  if (!img || typeof img !== 'object') return '';
  if (isSafeImageSrc(img.url)) return String(img.url).trim();
  if (img.cid) return `/api/dimension/chat/images/${encodeURIComponent(String(img.cid))}`;
  return '';
}

function maskId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= 2) return `${s[0]}*`;
  if (s.length <= 4) return `${s[0]}**${s.slice(-1)}`;
  if (s.length <= 7) return `${s.slice(0, 2)}***${s.slice(-2)}`;
  return `${s.slice(0, 3)}****${s.slice(-2)}`;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatShortTime(ts) {
  if (ts === null || ts === undefined || ts === '') return '';
  if (typeof ts === 'number' || /^\d{10,13}$/.test(String(ts).trim())) {
    const num = Number(ts);
    const ms = num < 1e12 ? num * 1000 : num;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return `${hh}:${mm}:${ss}`;
    }
  }
  const s = String(ts).trim();
  const m = s.match(/(\d{2}:\d{2}:\d{2})/);
  return m ? m[1] : s.slice(-8);
}

function toTimestampMs(ts) {
  if (ts === null || ts === undefined || ts === '') return 0;
  if (typeof ts === 'number') return ts < 1e12 ? ts * 1000 : ts;
  const s = String(ts).trim();
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return n < 1e12 ? n * 1000 : n;
  }
  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeHeartbeatInterval(val) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return 15000;
  if (n <= 0) return 0;
  return Math.min(120000, Math.max(5000, n));
}

function splitIdText(text) {
  return String(text || '')
    .split(/[\s,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatIdText(arr) {
  return Array.isArray(arr) ? arr.join(', ') : '';
}

function engineDisplayLabel(st) {
  const engine = st?.sandboxEngine || 'none';
  if (engine === 'windows-native') return 'Windows 原生直连';
  if (engine === 'wsl-bwrap') return 'WSL2 + Bubblewrap 沙盒';
  if (engine === 'wsl') return 'WSL2 隔离沙盒';
  if (st?.runtimeMode === 'wsl_sandbox') return '待启动 · WSL2 沙盒';
  if (st?.runtimeMode === 'windows_native') return '待启动 · Windows 原生';
  return st?.sandboxDistribution ? `就绪 · ${st.sandboxDistribution}` : '自动 · 优先 Windows 原生';
}

function isBlockedMessage(item) {
  if (!item) return false;
  const hs = String(item.handledStatus || '').toLowerCase();
  if (!hs) return false;
  return (
    hs.startsWith('ignored') ||
    hs === 'blocked' ||
    hs === 'rejected' ||
    hs === 'rate_limited'
  );
}

function isWhitelistBlocked(item) {
  if (!item) return false;
  const hs = String(item.handledStatus || '').toLowerCase();
  const hr = String(item.handledReason || '').toLowerCase();
  return (
    hs === 'ignored_whitelist' ||
    hr === 'user_not_in_whitelist' ||
    hr === 'group_not_in_whitelist'
  );
}

function scanStatusMeta(status, note) {
  const s = String(status || '').toLowerCase();
  if (s === 'scanned' || s === 'ok' || s === 'ready' || s === 'attached' || s === 'success') {
    return { label: '已接入识图', cls: 'is-ok', tip: note || '已转码 PNG 并送入视觉模型' };
  }
  if (s === 'failed' || s === 'error') {
    return { label: note ? `识图失败 · ${note}` : '识图失败', cls: 'is-err', tip: note || '图片下载或转码失败' };
  }
  if (s === 'skipped' || s === 'disabled') {
    return { label: note || '已跳过识图', cls: 'is-idle', tip: note || '未开启图片扫描或超过上限' };
  }
  return { label: note || status || '已归档', cls: 'is-info', tip: note || '' };
}

function ensureQqBridgeStyles() {
  if (document.getElementById('dimension-qq-bridge-styles')) return;
  const style = document.createElement('style');
  style.id = 'dimension-qq-bridge-styles';
  style.textContent = `
    .qb-root {
      display: flex;
      flex-direction: column;
      gap: 12px;
      font-size: 13px;
      color: var(--color-ink);
      max-width: 100%;
      overflow-x: hidden;
    }
    .qb-root *, .qb-root *::before, .qb-root *::after {
      box-sizing: border-box;
    }
    .qb-ico {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      flex-shrink: 0;
    }
    .qb-ico svg {
      width: 100%;
      height: 100%;
      display: block;
    }
    .qb-ico.is-lg {
      width: 17px;
      height: 17px;
    }

    /* ── 顶部精炼总览状态栏 ── */
    .qb-hero {
      border: 1px solid var(--color-composer-ring);
      border-radius: 14px;
      padding: 12px 14px;
      background: var(--color-panel);
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .qb-hero-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .qb-hero-brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .qb-hero-icon {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: var(--color-accent-soft);
      color: var(--color-accent-text, var(--color-accent));
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .qb-hero-title {
      font-weight: 600;
      font-size: 14px;
      color: var(--color-ink);
      letter-spacing: -0.01em;
    }
    .qb-badges {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .qb-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      line-height: 1.3;
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 500;
      white-space: nowrap;
      border: 1px solid transparent;
    }
    .qb-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: currentColor;
      flex-shrink: 0;
    }
    .qb-badge.is-ok {
      background: color-mix(in srgb, var(--color-success) 14%, transparent);
      border-color: color-mix(in srgb, var(--color-success) 26%, transparent);
      color: var(--color-success);
    }
    .qb-badge.is-info {
      background: var(--color-accent-soft);
      border-color: color-mix(in srgb, var(--color-accent) 26%, transparent);
      color: var(--color-accent-text, var(--color-accent));
    }
    .qb-badge.is-warn {
      background: color-mix(in srgb, var(--color-warning) 15%, transparent);
      border-color: color-mix(in srgb, var(--color-warning) 28%, transparent);
      color: var(--color-warning);
    }
    .qb-badge.is-err {
      background: color-mix(in srgb, var(--color-danger) 14%, transparent);
      border-color: color-mix(in srgb, var(--color-danger) 28%, transparent);
      color: var(--color-danger);
    }
    .qb-badge.is-idle {
      background: var(--color-control);
      border-color: var(--color-hairline);
      color: var(--color-ink-secondary);
    }

    .qb-metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
      gap: 7px;
    }
    .qb-metric {
      background: var(--color-card);
      border: 1px solid var(--color-hairline);
      border-radius: 10px;
      padding: 7px 9px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .qb-metric-k {
      font-size: 10.5px;
      color: var(--color-ink-tertiary);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
    }
    .qb-metric-v {
      font-size: 12px;
      font-weight: 600;
      color: var(--color-ink);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qb-metric-v.is-mono {
      font-family: var(--font-mono);
      font-size: 11.5px;
    }
    .qb-metric-sub {
      font-size: 10.5px;
      color: var(--color-ink-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qb-metric-sub.is-err { color: var(--color-danger); }
    .qb-metric-sub.is-ok { color: var(--color-success); }

    .qb-hero-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding-top: 8px;
      border-top: 1px solid var(--color-hairline);
    }
    .qb-hero-detail {
      font-size: 12px;
      color: var(--color-ink-secondary);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .qb-hero-detail.is-err {
      color: var(--color-danger);
    }

    /* ── 4 栏子标签导航 ── */
    .qb-tabs {
      display: flex;
      flex-wrap: wrap;
      align-items: stretch;
      gap: 4px;
      padding: 4px;
      border-radius: 12px;
      background: var(--color-inset);
      border: 1px solid var(--color-hairline);
    }
    .qb-tab {
      flex: 1 1 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      border: 1px solid transparent;
      border-radius: 8px;
      padding: 7px 7px;
      font-size: 12px;
      font-weight: 500;
      color: var(--color-ink-secondary);
      background: transparent;
      cursor: pointer;
      min-width: 0;
      transition: background .15s, color .15s, border-color .15s, box-shadow .15s;
    }
    .qb-tab:hover {
      color: var(--color-ink);
      background: color-mix(in srgb, var(--color-card) 55%, transparent);
    }
    .qb-tab.is-active {
      background: var(--color-card);
      color: var(--color-ink);
      border-color: var(--color-composer-ring);
      font-weight: 600;
      box-shadow: var(--shadow-sm);
    }
    .qb-tab-label {
      white-space: nowrap;
    }
    .qb-tab-count {
      font-size: 10px;
      font-family: var(--font-mono);
      padding: 0 5px;
      border-radius: 999px;
      background: var(--color-accent-soft);
      color: var(--color-accent-text, var(--color-accent));
      flex-shrink: 0;
    }

    /* ── 通用卡片与控件 ── */
    .qb-card {
      border: 1px solid var(--color-hairline);
      border-radius: 12px;
      padding: 12px 14px;
      background: var(--color-panel);
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .qb-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .qb-title {
      font-weight: 600;
      font-size: 13px;
      color: var(--color-ink);
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .qb-controls {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .qb-controls.is-separated {
      padding-top: 8px;
      border-top: 1px dashed var(--color-hairline);
    }
    .qb-toggles {
      display: flex;
      align-items: center;
      gap: 14px;
      flex-wrap: wrap;
    }
    .qb-check {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12.5px;
      color: var(--color-ink);
      cursor: pointer;
      user-select: none;
    }
    .qb-check input[type="checkbox"] {
      accent-color: var(--color-accent);
      width: 14px;
      height: 14px;
      margin: 0;
      cursor: pointer;
    }
    .qb-btn-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .qb-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      border: 1px solid var(--color-composer-ring);
      border-radius: 8px;
      padding: 5px 10px;
      font-size: 12px;
      font-family: inherit;
      background: var(--color-card);
      color: var(--color-ink);
      cursor: pointer;
      white-space: nowrap;
      transition: border-color .15s, color .15s, background .15s;
    }
    .qb-btn:hover:not(:disabled) {
      border-color: var(--color-accent);
      color: var(--color-accent-text, var(--color-accent));
      background: var(--color-raised-hover, var(--color-inset));
    }
    .qb-btn.is-primary {
      background: var(--color-accent);
      border-color: var(--color-accent);
      color: var(--color-accent-ink);
      font-weight: 600;
    }
    .qb-btn.is-primary:hover:not(:disabled) {
      filter: brightness(1.06);
      color: var(--color-accent-ink);
      background: var(--color-accent);
    }
    .qb-btn.is-primary:disabled {
      background: var(--color-control);
      border-color: var(--color-hairline);
      color: var(--color-ink-tertiary);
      opacity: 1;
    }
    .qb-btn.is-danger:hover:not(:disabled) {
      border-color: var(--color-danger);
      color: var(--color-danger);
    }
    .qb-btn.is-success {
      border-color: color-mix(in srgb, var(--color-success) 38%, transparent);
      background: color-mix(in srgb, var(--color-success) 12%, transparent);
      color: var(--color-success);
      font-weight: 500;
    }
    .qb-btn.is-success:hover:not(:disabled) {
      border-color: var(--color-success);
      background: color-mix(in srgb, var(--color-success) 20%, transparent);
      color: var(--color-success);
    }
    .qb-btn.is-sm {
      padding: 3.5px 8px;
      font-size: 11.5px;
      border-radius: 7px;
    }
    .qb-btn:disabled {
      opacity: .56;
      cursor: not-allowed;
    }
    .qb-dirty-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--color-warning);
      display: inline-block;
    }

    /* ── 预设条 & 运行引擎卡片 ── */
    .qb-presets {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 7px;
    }
    .qb-preset-btn {
      text-align: left;
      border: 1px solid var(--color-composer-ring);
      border-radius: 10px;
      padding: 8px 10px;
      background: var(--color-card);
      color: var(--color-ink);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
      transition: border-color .15s, background .15s, box-shadow .15s;
    }
    .qb-preset-btn:hover {
      border-color: var(--color-accent);
      background: var(--color-raised-hover, var(--color-card));
    }
    .qb-preset-btn.is-active {
      border-color: var(--color-accent);
      background: var(--color-accent-soft);
      box-shadow: 0 0 0 1px var(--color-accent) inset;
    }
    .qb-preset-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 4px 6px;
    }
    .qb-preset-name {
      font-weight: 600;
      font-size: 12px;
      line-height: 1.35;
      color: var(--color-ink);
    }
    .qb-preset-tag {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--color-accent-soft);
      color: var(--color-accent-text, var(--color-accent));
      font-weight: 500;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .qb-preset-btn.is-active .qb-preset-tag {
      background: var(--color-accent);
      color: var(--color-accent-ink);
    }
    .qb-preset-desc {
      font-size: 11px;
      color: var(--color-ink-secondary);
      line-height: 1.4;
      margin: 0;
    }

    .qb-runtime-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 7px;
    }
    .qb-info-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      border-radius: 8px;
      background: var(--color-inset);
      border: 1px solid var(--color-hairline);
      font-size: 11.5px;
      color: var(--color-ink-secondary);
    }
    .qb-mono {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--color-ink);
      overflow-wrap: anywhere;
      word-break: break-all;
    }

    /* ── 协议模式 & 表单网格 ── */
    .qb-modes {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .qb-mode-btn {
      text-align: left;
      border: 1px solid var(--color-composer-ring);
      border-radius: 10px;
      padding: 9px 11px;
      background: var(--color-card);
      color: var(--color-ink);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
      transition: border-color .15s, background .15s, box-shadow .15s;
    }
    .qb-mode-btn:hover {
      border-color: var(--color-accent);
    }
    .qb-mode-btn.is-active {
      border-color: var(--color-accent);
      background: var(--color-accent-soft);
      box-shadow: 0 0 0 1px var(--color-accent) inset;
    }
    .qb-mode-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 4px 6px;
    }
    .qb-mode-name {
      font-weight: 600;
      font-size: 12.5px;
      line-height: 1.35;
      color: var(--color-ink);
    }
    .qb-mode-tag {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--color-accent-soft);
      color: var(--color-accent-text, var(--color-accent));
      font-weight: 500;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .qb-mode-btn.is-active .qb-mode-tag {
      background: var(--color-accent);
      color: var(--color-accent-ink);
    }
    .qb-mode-desc {
      font-size: 11.5px;
      color: var(--color-ink-secondary);
      line-height: 1.45;
      margin: 0;
    }

    .qb-form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px 12px;
    }
    .qb-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }
    .qb-field.is-full { grid-column: 1 / -1; }
    .qb-field > label {
      font-size: 12px;
      font-weight: 500;
      color: var(--color-ink);
    }
    .qb-input-row {
      display: flex;
      gap: 6px;
      align-items: center;
      min-width: 0;
    }
    .qb-input, .qb-select, .qb-textarea {
      width: 100%;
      min-width: 0;
      border: 1px solid var(--color-composer-ring);
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 12.5px;
      font-family: inherit;
      background: var(--color-inset);
      color: var(--color-ink);
      transition: border-color .15s, background .15s, box-shadow .15s;
    }
    .qb-input::placeholder, .qb-textarea::placeholder {
      color: var(--color-ink-tertiary);
    }
    .qb-select option {
      background: var(--color-card);
      color: var(--color-ink);
    }
    .qb-input.is-mono, .qb-textarea.is-mono {
      font-family: var(--font-mono);
      font-size: 12px;
    }
    .qb-textarea {
      resize: vertical;
      min-height: 56px;
      line-height: 1.45;
    }
    .qb-input:focus, .qb-select:focus, .qb-textarea:focus {
      outline: none;
      background: var(--color-card);
      border-color: var(--color-accent);
      box-shadow: 0 0 0 2px var(--color-accent-soft);
    }
    .qb-seg {
      display: inline-flex;
      gap: 5px;
      flex-wrap: wrap;
    }
    .qb-seg-btn {
      border: 1px solid var(--color-composer-ring);
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11.5px;
      font-family: inherit;
      background: var(--color-card);
      color: var(--color-ink-secondary);
      cursor: pointer;
      transition: border-color .15s, color .15s, background .15s;
    }
    .qb-seg-btn:hover {
      color: var(--color-ink);
      border-color: var(--color-accent);
    }
    .qb-seg-btn.is-active {
      border-color: var(--color-accent);
      background: var(--color-accent-soft);
      color: var(--color-accent-text, var(--color-accent));
      font-weight: 600;
    }
    .qb-hint {
      font-size: 11.5px;
      color: var(--color-ink-secondary);
      line-height: 1.48;
      margin: 0;
      overflow-wrap: anywhere;
    }
    .qb-code-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 10px;
      border-radius: 8px;
      background: var(--color-inset);
      border: 1px solid var(--color-hairline);
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--color-ink);
      min-width: 0;
    }
    .qb-code-bar span {
      overflow-wrap: anywhere;
      word-break: break-all;
    }
    .qb-notice {
      font-size: 12px;
      line-height: 1.4;
      color: var(--color-ink-secondary);
    }
    .qb-notice.is-ok { color: var(--color-success); }
    .qb-notice.is-err { color: var(--color-danger); }
    .qb-notice.is-warn { color: var(--color-warning); }

    /* ── 实时消息监听（Tab 2） ── */
    .qb-monitor-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .qb-feed {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: 430px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .qb-empty {
      border: 1px dashed var(--color-composer-ring);
      border-radius: 10px;
      padding: 26px 16px;
      background: var(--color-card);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      text-align: center;
      color: var(--color-ink-secondary);
    }
    .qb-empty-title {
      font-weight: 600;
      font-size: 13px;
      color: var(--color-ink);
    }
    .qb-msg-card {
      border: 1px solid var(--color-hairline);
      border-radius: 10px;
      padding: 10px 12px;
      background: var(--color-card);
      display: flex;
      flex-direction: column;
      gap: 7px;
      min-width: 0;
    }
    .qb-msg-card.is-blocked {
      border-color: color-mix(in srgb, var(--color-warning) 34%, var(--color-hairline));
      background: color-mix(in srgb, var(--color-warning) 5%, var(--color-card));
    }
    .qb-msg-card.is-notice {
      border-color: color-mix(in srgb, var(--color-accent) 28%, var(--color-hairline));
    }
    .qb-msg-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .qb-msg-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .qb-msg-sender {
      font-weight: 600;
      font-size: 12.5px;
      color: var(--color-ink);
    }
    .qb-msg-id {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--color-ink-tertiary);
    }
    .qb-msg-time {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--color-ink-tertiary);
      flex-shrink: 0;
    }
    .qb-msg-quote {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      padding: 5px 8px;
      border-radius: 7px;
      border-left: 3px solid var(--color-accent);
      background: var(--color-inset);
      font-size: 11.5px;
      color: var(--color-ink-secondary);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .qb-msg-extra-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .qb-msg-voice {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 8px;
      border-radius: 7px;
      background: var(--color-accent-soft);
      color: var(--color-ink);
      font-size: 11.5px;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .qb-msg-text {
      font-size: 12.5px;
      line-height: 1.55;
      color: var(--color-ink);
      white-space: pre-wrap;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .qb-msg-text.is-muted {
      color: var(--color-ink-tertiary);
      font-style: italic;
    }
    .qb-msg-images {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .qb-thumb-card {
      border: 1px solid var(--color-hairline);
      border-radius: 9px;
      background: var(--color-inset);
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      width: 138px;
      min-width: 0;
    }
    .qb-thumb-btn {
      padding: 0;
      border: 0;
      border-radius: 6px;
      overflow: hidden;
      background: var(--color-control);
      width: 100%;
      height: 78px;
      cursor: zoom-in;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .qb-thumb-btn img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .qb-thumb-fallback {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      font-size: 10.5px;
      color: var(--color-ink-tertiary);
      padding: 6px;
      text-align: center;
    }
    .qb-thumb-meta {
      display: flex;
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 4px;
    }
    .qb-thumb-meta .qb-badge {
      width: fit-content;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      justify-content: flex-start;
    }
    .qb-msg-reply {
      border-top: 1px dashed var(--color-hairline);
      padding-top: 7px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .qb-msg-reply-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
    }
    .qb-msg-reply-preview {
      font-size: 12px;
      line-height: 1.5;
      color: var(--color-ink-secondary);
      background: var(--color-inset);
      border-radius: 7px;
      padding: 6px 9px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .qb-msg-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding-top: 4px;
    }

    /* ── NapCat / 图片扫描（Tab 3） ── */
    .qb-port-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 7px;
    }
    .qb-port-pill {
      border: 1px solid var(--color-hairline);
      border-radius: 9px;
      padding: 7px 9px;
      background: var(--color-card);
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .qb-port-pill.is-open {
      border-color: color-mix(in srgb, var(--color-success) 38%, var(--color-hairline));
    }
    .qb-port-pill.is-conflict {
      border-color: color-mix(in srgb, var(--color-warning) 48%, var(--color-hairline));
      background: color-mix(in srgb, var(--color-warning) 6%, var(--color-card));
    }
    .qb-port-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
    }
    .qb-port-num {
      font-family: var(--font-mono);
      font-weight: 600;
      font-size: 12px;
      color: var(--color-ink);
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .qb-port-dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: var(--color-ink-tertiary);
      flex-shrink: 0;
    }
    .qb-port-dot.is-open {
      background: var(--color-success);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-success) 18%, transparent);
    }
    .qb-port-role {
      font-size: 11px;
      color: var(--color-ink-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qb-port-note {
      font-size: 10.5px;
      color: var(--color-ink-tertiary);
      overflow-wrap: anywhere;
    }
    .qb-port-note.is-warn {
      color: var(--color-warning);
      font-weight: 500;
    }

    .qb-qr-box {
      border: 1px solid var(--color-composer-ring);
      border-radius: 12px;
      padding: 12px;
      background: var(--color-card);
      display: flex;
      align-items: flex-start;
      gap: 14px;
      flex-wrap: wrap;
    }
    .qb-qr-frame {
      width: 152px;
      height: 152px;
      padding: 8px;
      border-radius: 10px;
      background: #ffffff;
      border: 1px solid var(--color-hairline);
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: zoom-in;
    }
    .qb-qr-frame img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
      image-rendering: pixelated;
    }
    .qb-qr-info {
      flex: 1 1 220px;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .qb-alert-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 9px;
      border-radius: 8px;
      font-size: 11.5px;
      line-height: 1.45;
      background: color-mix(in srgb, var(--color-warning) 14%, transparent);
      border: 1px solid color-mix(in srgb, var(--color-warning) 30%, transparent);
      color: var(--color-warning);
    }

    .qb-switch-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .qb-switch-card {
      border: 1px solid var(--color-hairline);
      border-radius: 10px;
      padding: 9px 10px;
      background: var(--color-card);
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }
    .qb-switch-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .qb-switch-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--color-ink);
    }
    .qb-switch-desc {
      font-size: 11px;
      color: var(--color-ink-secondary);
      line-height: 1.42;
      margin: 0;
    }

    .qb-gallery {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(122px, 1fr));
      gap: 8px;
    }
    .qb-gal-item {
      border: 1px solid var(--color-hairline);
      border-radius: 10px;
      background: var(--color-card);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .qb-gal-imgbtn {
      border: 0;
      padding: 0;
      width: 100%;
      height: 86px;
      background: var(--color-inset);
      cursor: zoom-in;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .qb-gal-imgbtn img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .qb-gal-meta {
      padding: 6px 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 11px;
    }
    .qb-gal-from {
      font-weight: 600;
      color: var(--color-ink);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qb-gal-sub {
      color: var(--color-ink-tertiary);
      font-size: 10.5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* ── 绑定、模拟与日志（Tab 4） ── */
    .qb-bindings {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .qb-binding-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 8px;
      background: var(--color-card);
      border: 1px solid var(--color-hairline);
      font-size: 12px;
      flex-wrap: wrap;
    }
    .qb-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .qb-chip {
      border: 1px solid var(--color-composer-ring);
      border-radius: 999px;
      padding: 3px 9px;
      font-size: 11.5px;
      font-family: var(--font-mono);
      background: var(--color-card);
      color: var(--color-ink);
      cursor: pointer;
      transition: border-color .15s, color .15s;
    }
    .qb-chip:hover:not(:disabled) {
      border-color: var(--color-accent);
      color: var(--color-accent-text, var(--color-accent));
    }
    .qb-sim-output {
      border: 1px solid var(--color-hairline);
      border-radius: 10px;
      padding: 10px 12px;
      background: var(--color-card);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .qb-sim-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--color-ink-secondary);
    }
    .qb-sim-bubble {
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--color-inset);
      color: var(--color-ink);
      white-space: pre-wrap;
      word-break: break-word;
      line-height: 1.55;
      font-size: 12.5px;
    }
    .qb-logs {
      max-height: 190px;
      overflow-y: auto;
      overflow-x: hidden;
      border: 1px solid var(--color-hairline);
      border-radius: 8px;
      padding: 8px 10px;
      background: var(--color-inset);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.55;
      color: var(--color-ink);
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .qb-log-line {
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .qb-log-time {
      color: var(--color-ink-tertiary);
      margin-right: 6px;
    }
    .qb-log-line.is-warn { color: var(--color-warning); }
    .qb-log-line.is-error { color: var(--color-danger); }

    /* ── 原生顶层图片灯箱 ── */
    dialog.qb-lightbox {
      border: 1px solid var(--color-composer-ring);
      border-radius: 14px;
      padding: 14px;
      background: var(--color-card);
      color: var(--color-ink);
      max-width: min(92vw, 880px);
      max-height: 90vh;
      box-shadow: var(--shadow-xl, var(--shadow-lg));
      overflow: hidden;
    }
    dialog.qb-lightbox::backdrop {
      background: rgba(10, 12, 16, 0.72);
      backdrop-filter: blur(6px);
    }
    .qb-lb-wrap {
      display: flex;
      flex-direction: column;
      gap: 10px;
      max-height: calc(90vh - 30px);
    }
    .qb-lb-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .qb-lb-title {
      font-weight: 600;
      font-size: 13px;
      color: var(--color-ink);
    }
    .qb-lb-sub {
      font-size: 11.5px;
      color: var(--color-ink-secondary);
    }
    .qb-lb-stage {
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--color-inset);
      border-radius: 10px;
      padding: 10px;
      overflow: auto;
      min-height: 180px;
    }
    .qb-lb-stage.is-qr {
      background: #ffffff;
    }
    .qb-lb-stage img {
      max-width: min(84vw, 780px);
      max-height: 68vh;
      object-fit: contain;
      border-radius: 6px;
      display: block;
    }

    @media (max-width: 680px) {
      .qb-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .qb-tabs { flex-wrap: wrap; }
      .qb-tab { flex: 1 1 calc(50% - 4px); }
      .qb-runtime-grid, .qb-port-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .qb-presets, .qb-modes, .qb-form-grid, .qb-switch-grid { grid-template-columns: 1fr; }
    }
  `;
  document.head.appendChild(style);
}

export function bindQqBridgeSettings({ api, host, onCloseSettings } = {}) {
  if (!host || !api) return { load() {}, pausePolling() {} };
  ensureQqBridgeStyles();

  const state = {
    activeTab: 'connect',
    loaded: false,
    loading: false,
    saving: false,
    acting: false,
    simulating: false,
    dirty: false,
    status: null,
    draft: {
      enabled: false,
      autoStart: false,
      mode: 'onebot_ws',
      runtimeMode: 'auto',
      onebotVendor: 'auto',
      onebotWsUrl: 'ws://127.0.0.1:3001',
      onebotAccessToken: '',
      hasOnebotAccessToken: false,
      clearOnebotAccessToken: false,
      onebotAuthStyle: 'both',
      onebotListenPort: 18765,
      onebotListenPath: '/onebot/v11/ws',
      heartbeatIntervalMs: 15000,
      heartbeatTimeoutMs: 20000,
      qqAppId: '',
      qqAppSecret: '',
      hasQqAppSecret: false,
      clearQqAppSecret: false,
      qqOfficialTransport: 'websocket',
      qqSandboxApi: true,
      qqWebhookPort: 18766,
      qqWebhookPath: '/qq/webhook',
      webhookToken: '',
      hasWebhookToken: false,
      clearWebhookToken: false,
      webhookReplyUrl: '',
      defaultBotId: 'ai-claude',
      syncToChat: true,
      whitelistOnly: true,
      allowedUsersText: '',
      allowedGroupsText: '',
      groupTriggerMode: 'at_only',
      groupTriggerPrefix: '#',
      maxChunkChars: 800,
      minReplyIntervalMs: 600,
      ignoreAtAll: true,
      enableImageScan: true,
      maxImagesPerMessage: 2,
      enableVoiceTranscript: true,
      enableReplyContext: true,
      enableForwardExpand: true,
      replyWithQuote: true,
      napcatRootDir: '',
      napcatWebuiPort: 6099,
    },
    monitor: {
      filter: 'all',
      autoRefresh: true,
      loading: false,
      clearing: false,
      total: 0,
      items: [],
      error: '',
      quickAddingKey: '',
      addedWhitelistKeys: new Set(),
    },
    napcat: {
      scanning: false,
      scannedOnce: false,
      data: null,
      error: '',
    },
    sim: {
      scene: 'private',
      userId: '100001',
      userName: 'QQ测试好友',
      groupId: '888001',
      isAt: true,
      bypassWhitelist: true,
      text: '',
      lastResult: null,
      error: '',
    },
    notice: '',
    noticeKind: '',
  };

  let statusPollTimer = null;
  let monitorPollTimer = null;
  const liveRefs = {};
  let lightboxDialog = null;

  const root = document.createElement('div');
  root.className = 'qb-root';
  host.innerHTML = '';
  host.appendChild(root);

  const isPaneVisible = () => {
    const settingsEl = host.closest('.client-settings');
    const paneEl = host.closest('.cs-pane');
    if (settingsEl && settingsEl.hidden) return false;
    if (paneEl && paneEl.hidden) return false;
    return host.isConnected;
  };

  const setNotice = (text, kind = '') => {
    state.notice = text;
    state.noticeKind = kind;
    if (liveRefs.notice) {
      liveRefs.notice.className = `qb-notice${kind === 'ok' ? ' is-ok' : kind === 'err' ? ' is-err' : kind === 'warn' ? ' is-warn' : ''}`;
      liveRefs.notice.textContent = text;
    }
  };

  const markDirty = () => {
    if (!state.dirty) {
      state.dirty = true;
      paintSaveButtons();
    }
  };

  const paintSaveButtons = () => {
    const label = state.saving ? '保存中…' : (state.dirty ? '保存配置 *' : '保存配置');
    if (liveRefs.heroSaveBtn) {
      liveRefs.heroSaveBtn.disabled = state.saving;
      const span = liveRefs.heroSaveBtn.querySelector('.qb-btn-text');
      if (span) span.textContent = label;
    }
    if (liveRefs.tabSaveBtn) {
      liveRefs.tabSaveBtn.disabled = state.saving;
      liveRefs.tabSaveBtn.textContent = state.saving ? '保存中…' : (state.dirty ? '保存当前配置 *' : '保存通道配置');
    }
  };

  const openLightbox = ({ src, title = '图片预览', subtitle = '', isQr = false, copyUrl = '' }) => {
    if (!isSafeImageSrc(src)) return;
    if (!lightboxDialog || !lightboxDialog.isConnected) {
      lightboxDialog = document.createElement('dialog');
      lightboxDialog.className = 'qb-lightbox';
      lightboxDialog.setAttribute('aria-label', '图片放大预览');
      lightboxDialog.addEventListener('click', (ev) => {
        if (ev.target === lightboxDialog) lightboxDialog.close();
      });
      document.body.appendChild(lightboxDialog);
    }
    lightboxDialog.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.className = 'qb-lb-wrap';

    const head = document.createElement('div');
    head.className = 'qb-lb-head';
    const meta = document.createElement('div');
    const tEl = document.createElement('div');
    tEl.className = 'qb-lb-title';
    tEl.textContent = title;
    meta.append(tEl);
    if (subtitle) {
      const sEl = document.createElement('div');
      sEl.className = 'qb-lb-sub';
      sEl.textContent = subtitle;
      meta.append(sEl);
    }

    const headBtns = document.createElement('div');
    headBtns.className = 'qb-btn-group';
    if (copyUrl) {
      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'qb-btn is-sm';
      cpBtn.append(createIcon('copy'), document.createTextNode('复制扫码链接'));
      cpBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(copyUrl).catch(() => {});
        cpBtn.textContent = '已复制';
        setTimeout(() => {
          cpBtn.innerHTML = '';
          cpBtn.append(createIcon('copy'), document.createTextNode('复制扫码链接'));
        }, 1400);
      });
      headBtns.append(cpBtn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'qb-btn is-sm';
    closeBtn.setAttribute('aria-label', '关闭预览');
    closeBtn.append(createIcon('close'), document.createTextNode('关闭'));
    closeBtn.addEventListener('click', () => lightboxDialog.close());
    headBtns.append(closeBtn);
    head.append(meta, headBtns);

    const stage = document.createElement('div');
    stage.className = `qb-lb-stage${isQr ? ' is-qr' : ''}`;
    const img = document.createElement('img');
    img.src = src;
    img.alt = title;
    img.addEventListener('error', () => {
      stage.innerHTML = '';
      const errDiv = document.createElement('div');
      errDiv.className = 'qb-hint';
      errDiv.textContent = '图片加载失败，请确认图片缓存仍存在或刷新后重试。';
      stage.append(errDiv);
    });
    stage.append(img);

    wrap.append(head, stage);
    lightboxDialog.append(wrap);
    if (!lightboxDialog.open) lightboxDialog.showModal();
  };

  const syncDraftFromConfig = (cfg) => {
    if (!cfg || typeof cfg !== 'object') return;
    state.draft = {
      enabled: Boolean(cfg.enabled),
      autoStart: Boolean(cfg.autoStart),
      mode: cfg.mode || 'onebot_ws',
      runtimeMode: ['auto', 'windows_native', 'wsl_sandbox'].includes(cfg.runtimeMode) ? cfg.runtimeMode : 'auto',
      onebotVendor: ['auto', 'llbot', 'napcat', 'generic'].includes(cfg.onebotVendor) ? cfg.onebotVendor : 'auto',
      onebotWsUrl: cfg.onebotWsUrl || 'ws://127.0.0.1:3001',
      onebotAccessToken: '',
      hasOnebotAccessToken: Boolean(cfg.hasOnebotAccessToken),
      clearOnebotAccessToken: false,
      onebotAuthStyle: ['both', 'header', 'query'].includes(cfg.onebotAuthStyle) ? cfg.onebotAuthStyle : 'both',
      onebotListenPort: Number(cfg.onebotListenPort) || 18765,
      onebotListenPath: cfg.onebotListenPath || '/onebot/v11/ws',
      heartbeatIntervalMs: cfg.heartbeatIntervalMs === undefined ? 15000 : normalizeHeartbeatInterval(cfg.heartbeatIntervalMs),
      heartbeatTimeoutMs: clampInt(cfg.heartbeatTimeoutMs, 8000, 180000, 20000),
      qqAppId: cfg.qqAppId || '',
      qqAppSecret: '',
      hasQqAppSecret: Boolean(cfg.hasQqAppSecret),
      clearQqAppSecret: false,
      qqOfficialTransport: cfg.qqOfficialTransport === 'webhook' ? 'webhook' : 'websocket',
      qqSandboxApi: cfg.qqSandboxApi !== false,
      qqWebhookPort: Number(cfg.qqWebhookPort) || 18766,
      qqWebhookPath: cfg.qqWebhookPath || '/qq/webhook',
      webhookToken: '',
      hasWebhookToken: Boolean(cfg.hasWebhookToken),
      clearWebhookToken: false,
      webhookReplyUrl: cfg.webhookReplyUrl || '',
      defaultBotId: cfg.defaultBotId || 'ai-claude',
      syncToChat: cfg.syncToChat !== false,
      whitelistOnly: cfg.whitelistOnly !== false,
      allowedUsersText: formatIdText(cfg.allowedUsers),
      allowedGroupsText: formatIdText(cfg.allowedGroups),
      groupTriggerMode: cfg.groupTriggerMode || 'at_only',
      groupTriggerPrefix: cfg.groupTriggerPrefix || '#',
      maxChunkChars: Number(cfg.maxChunkChars) || 800,
      minReplyIntervalMs: Number(cfg.minReplyIntervalMs ?? 600),
      ignoreAtAll: cfg.ignoreAtAll !== false,
      enableImageScan: cfg.enableImageScan !== false,
      maxImagesPerMessage: clampInt(cfg.maxImagesPerMessage, 1, 2, 2),
      enableVoiceTranscript: cfg.enableVoiceTranscript !== false,
      enableReplyContext: cfg.enableReplyContext !== false,
      enableForwardExpand: cfg.enableForwardExpand !== false,
      replyWithQuote: cfg.replyWithQuote !== false,
      napcatRootDir: cfg.napcatRootDir || '',
      napcatWebuiPort: clampInt(cfg.napcatWebuiPort, 1024, 65535, 6099),
    };
    state.dirty = false;
  };

  const pauseMonitorPolling = () => {
    if (monitorPollTimer) {
      clearInterval(monitorPollTimer);
      monitorPollTimer = null;
    }
  };

  const pausePolling = () => {
    if (statusPollTimer) {
      clearInterval(statusPollTimer);
      statusPollTimer = null;
    }
    pauseMonitorPolling();
  };

  const ensureStatusPolling = () => {
    if (statusPollTimer) {
      clearInterval(statusPollTimer);
      statusPollTimer = null;
    }
    if (!state.status?.running) return;
    statusPollTimer = setInterval(() => {
      if (!isPaneVisible()) {
        pausePolling();
        return;
      }
      void refreshLiveOnly();
    }, 3500);
  };

  const ensureMonitorPolling = () => {
    pauseMonitorPolling();
    if (state.activeTab !== 'monitor' || !state.monitor.autoRefresh) return;
    if (!isPaneVisible()) return;
    monitorPollTimer = setInterval(() => {
      if (!isPaneVisible() || state.activeTab !== 'monitor' || !state.monitor.autoRefresh) {
        pauseMonitorPolling();
        return;
      }
      void loadMonitorMessages(true);
    }, 2500);
  };

  const paintLiveRegion = () => {
    const st = state.status || {};
    const meta = STATE_META[st.state] || STATE_META.stopped;

    if (liveRefs.stateBadge) {
      liveRefs.stateBadge.className = `qb-badge ${meta.cls}`;
      liveRefs.stateBadge.innerHTML = '';
      const dot = document.createElement('span');
      dot.className = 'qb-dot';
      liveRefs.stateBadge.append(dot, document.createTextNode(meta.label));
    }

    if (liveRefs.engineBadge) {
      const isWinNative = st.sandboxEngine === 'windows-native';
      liveRefs.engineBadge.className = `qb-badge ${isWinNative ? 'is-ok' : 'is-info'}`;
      liveRefs.engineBadge.textContent = engineDisplayLabel(st);
    }

    if (liveRefs.botAccountVal) {
      const selfId = st.selfId ? String(st.selfId) : '';
      const selfName = st.selfName ? String(st.selfName) : '';
      if (selfName && selfId) {
        liveRefs.botAccountVal.textContent = `${selfName} (${selfId})`;
      } else if (selfId) {
        liveRefs.botAccountVal.textContent = `QQ ${selfId}`;
      } else if (selfName) {
        liveRefs.botAccountVal.textContent = selfName;
      } else {
        liveRefs.botAccountVal.textContent = st.connected ? '已连入协议端' : '待协议端握手';
      }
      liveRefs.botAccountVal.title = liveRefs.botAccountVal.textContent;
    }
    if (liveRefs.botVendorSub) {
      const vh = st.vendorHint ? String(st.vendorHint) : '';
      liveRefs.botVendorSub.textContent = vh ? `协议端：${vh}` : (st.mode ? `模式：${st.mode}` : 'OneBot v11');
    }

    const hbRtt = Number(st.lastRttMs);
    const hasHbRtt = Number.isFinite(hbRtt) && hbRtt >= 0;
    const hasHbHistory = Boolean(st.lastHeartbeatAt) || hasHbRtt;
    const isHbFailed = Boolean(st.running) && st.heartbeatOk === false && (!st.connected || st.state === 'reconnecting' || hasHbHistory);

    if (liveRefs.hbVal) {
      if (st.heartbeatOk === true && hasHbRtt) {
        liveRefs.hbVal.textContent = `${Math.round(hbRtt)} ms`;
      } else if (st.heartbeatOk === true) {
        liveRefs.hbVal.textContent = '心跳正常';
      } else if (isHbFailed) {
        liveRefs.hbVal.textContent = '心跳超时';
      } else if (st.running) {
        liveRefs.hbVal.textContent = '探测中…';
      } else {
        liveRefs.hbVal.textContent = '--';
      }
    }
    if (liveRefs.hbSub) {
      if (st.heartbeatOk === true) {
        liveRefs.hbSub.className = 'qb-metric-sub is-ok';
        liveRefs.hbSub.textContent = st.lastHeartbeatAt ? `最近 ${formatShortTime(st.lastHeartbeatAt)}` : '心跳正常';
      } else if (isHbFailed) {
        liveRefs.hbSub.className = 'qb-metric-sub is-err';
        liveRefs.hbSub.textContent = '自动重连自愈中';
      } else {
        liveRefs.hbSub.className = 'qb-metric-sub';
        liveRefs.hbSub.textContent = Number(state.draft.heartbeatIntervalMs) > 0
          ? `周期 ${Math.round(state.draft.heartbeatIntervalMs / 1000)}s`
          : '主动心跳已关闭';
      }
    }

    if (liveRefs.trafficVal) {
      const inC = Math.round(Number(st.inboundCount) || 0);
      const outC = Math.round(Number(st.outboundCount) || 0);
      liveRefs.trafficVal.textContent = `收 ${inC} · 回 ${outC}`;
    }
    if (liveRefs.receiptSub) {
      const okC = Math.round(Number(st.receiptOkCount) || 0);
      const failC = Math.round(Number(st.receiptFailCount) || 0);
      liveRefs.receiptSub.className = `qb-metric-sub${failC > 0 ? ' is-err' : (okC > 0 ? ' is-ok' : '')}`;
      liveRefs.receiptSub.textContent = `回执 OK ${okC} / 失败 ${failC}`;
    }

    if (liveRefs.scanStatVal) {
      const imgC = Math.round(Number(st.scannedImageCount) || 0);
      const monC = Math.round(Number(st.monitorCount) || state.monitor.total || 0);
      liveRefs.scanStatVal.textContent = `识图 ${imgC} · 监听 ${monC}`;
    }
    if (liveRefs.scanStatSub) {
      liveRefs.scanStatSub.textContent = st.lastActivityAt
        ? `活跃 ${formatShortTime(st.lastActivityAt)}`
        : '尚无收发记录';
    }

    if (liveRefs.detailVal) {
      const hasErr = Boolean(st.lastError);
      liveRefs.detailVal.className = `qb-hero-detail${hasErr ? ' is-err' : ''}`;
      liveRefs.detailVal.textContent = hasErr
        ? `${st.detail || '运行异常'}（${st.lastError}）`
        : (st.detail || '通道尚未启动，选择预设并点击「启动」即可接入 QQ / TIM。');
    }

    if (liveRefs.nodePathText) {
      liveRefs.nodePathText.textContent = st.nodePath || '将在启动时自动探测内置 Node.js / 系统 Node';
    }

    if (liveRefs.monitorTabCount) {
      const monC = Math.round(Number(st.monitorCount) || state.monitor.total || 0);
      liveRefs.monitorTabCount.hidden = monC <= 0;
      liveRefs.monitorTabCount.textContent = monC > 99 ? '99+' : String(monC);
    }
    if (liveRefs.scanTabCount) {
      const imgC = Math.round(Number(st.scannedImageCount) || 0);
      liveRefs.scanTabCount.hidden = imgC <= 0;
      liveRefs.scanTabCount.textContent = imgC > 99 ? '99+' : String(imgC);
    }

    if (liveRefs.startBtn) {
      liveRefs.startBtn.disabled = state.acting || Boolean(st.running);
      const t = liveRefs.startBtn.querySelector('.qb-btn-text');
      if (t) t.textContent = st.running ? '运行中' : '启动';
    }
    if (liveRefs.restartBtn) liveRefs.restartBtn.disabled = state.acting || !st.running;
    if (liveRefs.stopBtn) liveRefs.stopBtn.disabled = state.acting || !st.running;

    if (liveRefs.logsBox) {
      const logs = Array.isArray(st.logs) ? st.logs : [];
      liveRefs.logsBox.innerHTML = '';
      if (!logs.length) {
        const empty = document.createElement('div');
        empty.className = 'qb-hint';
        empty.textContent = '暂无运行日志。启动通道或在上方模拟调试台发送消息即可查看底层记录。';
        liveRefs.logsBox.append(empty);
      } else {
        for (const item of logs.slice(-50)) {
          const row = document.createElement('div');
          row.className = `qb-log-line${item.level === 'warn' ? ' is-warn' : item.level === 'error' ? ' is-error' : ''}`;
          const t = document.createElement('span');
          t.className = 'qb-log-time';
          t.textContent = `[${formatShortTime(item.time)}]`;
          const msg = document.createElement('span');
          msg.textContent = item.text || '';
          row.append(t, msg);
          liveRefs.logsBox.append(row);
        }
        liveRefs.logsBox.scrollTop = liveRefs.logsBox.scrollHeight;
      }
    }

    paintSaveButtons();
  };

  const refreshLiveOnly = async () => {
    try {
      const data = await api('/api/dimension/qq-bridge/status');
      if (data && data.ok) {
        state.status = data;
        paintLiveRegion();
        if (!data.running) {
          if (statusPollTimer) {
            clearInterval(statusPollTimer);
            statusPollTimer = null;
          }
        }
      }
    } catch {}
  };

  const buildPatchFromDraft = () => ({
    enabled: Boolean(state.draft.enabled),
    autoStart: Boolean(state.draft.autoStart),
    mode: state.draft.mode,
    runtimeMode: state.draft.runtimeMode,
    onebotVendor: state.draft.onebotVendor,
    onebotWsUrl: String(state.draft.onebotWsUrl || '').trim(),
    onebotAccessToken: state.draft.onebotAccessToken,
    clearOnebotAccessToken: Boolean(state.draft.clearOnebotAccessToken),
    onebotAuthStyle: state.draft.onebotAuthStyle,
    onebotListenPort: clampInt(state.draft.onebotListenPort, 1024, 65535, 18765),
    onebotListenPath: String(state.draft.onebotListenPath || '/onebot/v11/ws').trim() || '/onebot/v11/ws',
    heartbeatIntervalMs: normalizeHeartbeatInterval(state.draft.heartbeatIntervalMs),
    heartbeatTimeoutMs: clampInt(state.draft.heartbeatTimeoutMs, 8000, 180000, 20000),
    qqAppId: String(state.draft.qqAppId || '').trim(),
    qqAppSecret: state.draft.qqAppSecret,
    clearQqAppSecret: Boolean(state.draft.clearQqAppSecret),
    qqOfficialTransport: state.draft.qqOfficialTransport,
    qqSandboxApi: Boolean(state.draft.qqSandboxApi),
    qqWebhookPort: clampInt(state.draft.qqWebhookPort, 1024, 65535, 18766),
    qqWebhookPath: String(state.draft.qqWebhookPath || '/qq/webhook').trim() || '/qq/webhook',
    webhookToken: state.draft.webhookToken,
    clearWebhookToken: Boolean(state.draft.clearWebhookToken),
    webhookReplyUrl: String(state.draft.webhookReplyUrl || '').trim(),
    defaultBotId: state.draft.defaultBotId,
    syncToChat: Boolean(state.draft.syncToChat),
    whitelistOnly: Boolean(state.draft.whitelistOnly),
    allowedUsers: splitIdText(state.draft.allowedUsersText),
    allowedGroups: splitIdText(state.draft.allowedGroupsText),
    groupTriggerMode: state.draft.groupTriggerMode,
    groupTriggerPrefix: String(state.draft.groupTriggerPrefix || '#').trim() || '#',
    maxChunkChars: clampInt(state.draft.maxChunkChars, 120, 4000, 800),
    minReplyIntervalMs: clampInt(state.draft.minReplyIntervalMs, 0, 10000, 600),
    ignoreAtAll: Boolean(state.draft.ignoreAtAll),
    enableImageScan: Boolean(state.draft.enableImageScan),
    maxImagesPerMessage: clampInt(state.draft.maxImagesPerMessage, 1, 2, 2),
    enableVoiceTranscript: Boolean(state.draft.enableVoiceTranscript),
    enableReplyContext: Boolean(state.draft.enableReplyContext),
    enableForwardExpand: Boolean(state.draft.enableForwardExpand),
    replyWithQuote: Boolean(state.draft.replyWithQuote),
    napcatRootDir: String(state.draft.napcatRootDir || '').trim(),
    napcatWebuiPort: clampInt(state.draft.napcatWebuiPort, 1024, 65535, 6099),
  });

  const saveConfig = async (quiet = false) => {
    if (state.saving) return false;
    state.saving = true;
    if (!quiet) setNotice('正在保存通道配置…', '');
    paintSaveButtons();
    try {
      const data = await api('/api/dimension/qq-bridge/config', {
        method: 'PUT',
        body: JSON.stringify(buildPatchFromDraft()),
      });
      if (data && data.ok) {
        state.status = data;
        syncDraftFromConfig(data.config);
        setNotice(data.running ? '配置已保存并热重载到通道中继' : '通道配置已保存', 'ok');
        ensureStatusPolling();
        render();
        return true;
      }
      setNotice('保存配置未返回成功状态', 'err');
      return false;
    } catch (err) {
      setNotice(err?.message || '保存配置失败', 'err');
      return false;
    } finally {
      state.saving = false;
      paintSaveButtons();
    }
  };

  const runGatewayAction = async (action) => {
    if (state.acting) return;
    state.acting = true;
    setNotice(
      action === 'start' ? '正在启动 QQ / TIM 通道…' :
      action === 'restart' ? '正在重启 QQ / TIM 通道…' : '正在停止通道…',
      '',
    );
    paintLiveRegion();
    try {
      if (action === 'start' || action === 'restart') {
        state.draft.enabled = true;
        await api('/api/dimension/qq-bridge/config', {
          method: 'PUT',
          body: JSON.stringify(buildPatchFromDraft()),
        });
      }
      const data = await api(`/api/dimension/qq-bridge/${action}`, { method: 'POST', body: '{}' });
      if (data && data.ok) {
        state.status = data;
        syncDraftFromConfig(data.config);
        if (action === 'stop') {
          setNotice('QQ / TIM 通道已停止', 'ok');
        } else if (data.lastError) {
          setNotice(`通道提示：${data.lastError}`, 'err');
        } else {
          setNotice(`通道已运行（${engineDisplayLabel(data)}）`, 'ok');
        }
        if (data.running) ensureStatusPolling();
        else if (statusPollTimer) {
          clearInterval(statusPollTimer);
          statusPollTimer = null;
        }
      }
    } catch (err) {
      setNotice(err?.message || '通道操作失败', 'err');
    } finally {
      state.acting = false;
      render();
    }
  };

  const unbindPeer = async (peerKey) => {
    try {
      const data = await api('/api/dimension/qq-bridge/unbind', {
        method: 'POST',
        body: JSON.stringify({ peerKey }),
      });
      if (data && data.ok) {
        state.status = data;
        setNotice(`已恢复 ${peerKey} 为默认对话角色`, 'ok');
        render();
      }
    } catch (err) {
      setNotice(err?.message || '解除绑定失败', 'err');
    }
  };

  const loadMonitorMessages = async (silent = false) => {
    if (state.monitor.loading) return;
    state.monitor.loading = true;
    if (!silent) paintMonitorList();
    try {
      const apiScene = ['group', 'private', 'notice'].includes(state.monitor.filter)
        ? state.monitor.filter
        : 'all';
      const data = await api(`/api/dimension/qq-bridge/messages?limit=80&scene=${encodeURIComponent(apiScene)}`);
      if (data && data.ok) {
        state.monitor.items = Array.isArray(data.items) ? data.items : [];
        state.monitor.total = Number(data.total ?? state.monitor.items.length) || 0;
        state.monitor.error = '';
      }
    } catch (err) {
      state.monitor.error = err?.message || '拉取实时消息监听流失败';
    } finally {
      state.monitor.loading = false;
      paintMonitorList();
      paintLiveRegion();
    }
  };

  const clearMonitorMessages = async () => {
    if (state.monitor.clearing) return;
    state.monitor.clearing = true;
    paintMonitorList();
    try {
      const data = await api('/api/dimension/qq-bridge/messages/clear', { method: 'POST', body: '{}' });
      if (data && data.ok) {
        state.monitor.items = [];
        state.monitor.total = 0;
        state.monitor.error = '';
        if (state.status) state.status.monitorCount = 0;
        setNotice('已清空实时消息监听缓冲', 'ok');
      }
    } catch (err) {
      setNotice(err?.message || '清空监听缓冲失败', 'err');
    } finally {
      state.monitor.clearing = false;
      paintMonitorList();
      paintLiveRegion();
    }
  };

  const quickAddWhitelist = async (scene, id) => {
    const cleanId = String(id || '').trim();
    if (!cleanId) return;
    const key = `${scene}:${cleanId}`;
    state.monitor.quickAddingKey = key;
    paintMonitorList();
    try {
      const data = await api('/api/dimension/qq-bridge/whitelist/quick-add', {
        method: 'POST',
        body: JSON.stringify({ scene, id: cleanId }),
      });
      if (data && data.ok) {
        state.monitor.addedWhitelistKeys.add(key);
        if (data.config) {
          state.status = data;
          state.draft.allowedUsersText = formatIdText(data.config.allowedUsers);
          state.draft.allowedGroupsText = formatIdText(data.config.allowedGroups);
        } else if (data.status) {
          state.status = data.status;
          if (data.status.config) {
            state.draft.allowedUsersText = formatIdText(data.status.config.allowedUsers);
            state.draft.allowedGroupsText = formatIdText(data.status.config.allowedGroups);
          }
        }
        setNotice(`已将${scene === 'group' ? '群号' : '好友'} ${maskId(cleanId)} 加入白名单并立即生效`, 'ok');
        void loadMonitorMessages(true);
      }
    } catch (err) {
      setNotice(err?.message || '一键加入白名单失败', 'err');
    } finally {
      state.monitor.quickAddingKey = '';
      paintMonitorList();
      paintLiveRegion();
    }
  };

  const runNapcatScan = async (silent = false) => {
    if (state.napcat.scanning) return;
    state.napcat.scanning = true;
    state.napcat.error = '';
    if (!silent) setNotice('正在扫描本机 NapCat / LLBot 端口与登录二维码…', '');
    paintNapcatSection();
    try {
      const data = await api('/api/dimension/qq-bridge/napcat/scan', {
        method: 'POST',
        body: JSON.stringify({
          rootDir: String(state.draft.napcatRootDir || '').trim(),
          webuiPort: clampInt(state.draft.napcatWebuiPort, 1024, 65535, 6099),
        }),
      });
      if (data && data.ok) {
        state.napcat.data = data;
        state.napcat.scannedOnce = true;
        if (!silent) setNotice('协议端端口与二维码巡检完成', 'ok');
      } else {
        state.napcat.error = data?.error || '协议端扫描未返回有效结果';
      }
    } catch (err) {
      state.napcat.error = err?.message || '协议端扫描失败';
      if (!silent) setNotice(state.napcat.error, 'err');
    } finally {
      state.napcat.scanning = false;
      paintNapcatSection();
    }
  };

  const runSimulation = async (overrideText = null) => {
    if (state.simulating) return;
    const textToSend = (overrideText !== null ? overrideText : state.sim.text).trim();
    if (!textToSend) {
      state.sim.error = '请先输入一条测试消息或点击上方快捷指令';
      render();
      return;
    }
    state.sim.text = textToSend;
    state.sim.error = '';
    state.simulating = true;
    render();
    try {
      const data = await api('/api/dimension/qq-bridge/simulate', {
        method: 'POST',
        body: JSON.stringify({
          scene: state.sim.scene,
          userId: state.sim.userId.trim() || '100001',
          userName: state.sim.userName.trim() || 'QQ测试好友',
          groupId: state.sim.scene === 'group' ? (state.sim.groupId.trim() || '888001') : '',
          text: textToSend,
          isAt: Boolean(state.sim.isAt),
          bypassWhitelist: Boolean(state.sim.bypassWhitelist),
        }),
      });
      state.sim.lastResult = data?.result || null;
      if (data?.status) state.status = data.status;
    } catch (err) {
      state.sim.error = err?.message || '模拟发送失败';
    } finally {
      state.simulating = false;
      render();
    }
  };

  const makeToggle = (label, checked, onChange) => {
    const lb = document.createElement('label');
    lb.className = 'qb-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => onChange(cb.checked));
    lb.append(cb, document.createTextNode(label));
    return lb;
  };

  const makeField = (labelText, inputEl, { full = false, hint = '' } = {}) => {
    const wrap = document.createElement('div');
    wrap.className = `qb-field${full ? ' is-full' : ''}`;
    const lb = document.createElement('label');
    lb.textContent = labelText;
    wrap.append(lb, inputEl);
    if (hint) {
      const p = document.createElement('p');
      p.className = 'qb-hint';
      p.textContent = hint;
      wrap.append(p);
    }
    return wrap;
  };

  const makeSecretInput = (keyName, hasKey, clearKey, placeholderWhenEmpty) => {
    const row = document.createElement('div');
    row.className = 'qb-input-row';
    const inp = document.createElement('input');
    inp.type = 'password';
    inp.className = 'qb-input is-mono';
    inp.autocomplete = 'off';
    inp.value = state.draft[keyName] || '';
    inp.placeholder = state.draft[hasKey] && !state.draft[clearKey]
      ? '已安全保存（留空则保持原密钥不变）'
      : placeholderWhenEmpty;
    inp.addEventListener('input', () => {
      state.draft[keyName] = inp.value;
      if (inp.value) state.draft[clearKey] = false;
      markDirty();
    });
    row.append(inp);
    if (state.draft[hasKey] && !state.draft[clearKey]) {
      const clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'qb-btn is-sm is-danger';
      clrBtn.textContent = '清空';
      clrBtn.title = '保存后清除已保存的密钥';
      clrBtn.addEventListener('click', () => {
        state.draft[clearKey] = true;
        state.draft[keyName] = '';
        markDirty();
        render();
      });
      row.append(clrBtn);
    }
    return row;
  };

  const makeCopyCodeBar = (displayText, copyText) => {
    const bar = document.createElement('div');
    bar.className = 'qb-code-bar';
    const sp = document.createElement('span');
    sp.textContent = displayText;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qb-btn is-sm';
    btn.append(createIcon('copy'), document.createTextNode('复制'));
    btn.addEventListener('click', () => {
      navigator.clipboard?.writeText(copyText).catch(() => {});
      btn.textContent = '已复制';
      setTimeout(() => {
        btn.innerHTML = '';
        btn.append(createIcon('copy'), document.createTextNode('复制'));
      }, 1400);
    });
    bar.append(sp, btn);
    return bar;
  };

  // ===========================================================================
  // Tab 2 局部渲染：实时消息卡片流（避免全量重绘打断筛选条操作）
  // ===========================================================================
  const paintMonitorList = () => {
    const container = liveRefs.monitorFeed;
    if (!container) return;
    container.innerHTML = '';

    if (liveRefs.monitorSummary) {
      liveRefs.monitorSummary.textContent = state.monitor.loading
        ? '刷新中…'
        : `缓冲共 ${state.monitor.total} 条`;
    }

    if (state.monitor.error) {
      const errBox = document.createElement('div');
      errBox.className = 'qb-alert-bar';
      errBox.append(createIcon('alert'), document.createTextNode(state.monitor.error));
      container.append(errBox);
    }

    let list = Array.isArray(state.monitor.items) ? [...state.monitor.items] : [];
    // 若后端按旧->新排序，自动倒序让最新消息显示在顶部
    if (list.length >= 2) {
      const firstTs = toTimestampMs(list[0].ts);
      const lastTs = toTimestampMs(list[list.length - 1].ts);
      if (firstTs > 0 && lastTs > 0 && firstTs < lastTs) {
        list.reverse();
      }
    }

    if (state.monitor.filter === 'group') {
      list = list.filter((it) => it.scene === 'group');
    } else if (state.monitor.filter === 'private') {
      list = list.filter((it) => it.scene === 'private');
    } else if (state.monitor.filter === 'notice') {
      list = list.filter((it) => it.direction === 'notice' || it.scene === 'notice');
    } else if (state.monitor.filter === 'blocked') {
      list = list.filter((it) => isBlockedMessage(it));
    }

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'qb-empty';
      empty.append(createIcon('radar', 'qb-ico is-lg'));
      const t = document.createElement('div');
      t.className = 'qb-empty-title';
      t.textContent = state.monitor.loading ? '正在加载实时消息流…' : '暂无符合条件的实时消息';
      const sub = document.createElement('div');
      sub.className = 'qb-hint';
      sub.textContent = '启动通道后，QQ 好友私聊、群消息、图片识图、语音转写与群通知会在此实时出现；也可前往「安全治理与调试」发送模拟消息。';
      empty.append(t, sub);
      container.append(empty);
      return;
    }

    for (const item of list) {
      const blocked = isBlockedMessage(item);
      const isNotice = item.direction === 'notice' || item.scene === 'notice';
      const card = document.createElement('div');
      card.className = `qb-msg-card${blocked ? ' is-blocked' : isNotice ? ' is-notice' : ''}`;

      // Header
      const head = document.createElement('div');
      head.className = 'qb-msg-head';
      const meta = document.createElement('div');
      meta.className = 'qb-msg-meta';

      // Direction badge
      const dirBadge = document.createElement('span');
      if (item.direction === 'outbound') {
        dirBadge.className = 'qb-badge is-ok';
        dirBadge.textContent = '回复';
      } else if (isNotice) {
        dirBadge.className = 'qb-badge is-warn';
        dirBadge.textContent = '通知';
      } else {
        dirBadge.className = 'qb-badge is-info';
        dirBadge.textContent = '入站';
      }
      meta.append(dirBadge);

      // Scene badge
      const sceneBadge = document.createElement('span');
      sceneBadge.className = 'qb-badge is-idle';
      if (item.scene === 'group') {
        const gLabel = item.groupName
          ? `群 · ${item.groupName}`
          : (item.groupId ? `群 ${maskId(item.groupId)}` : '群聊');
        sceneBadge.textContent = gLabel;
      } else if (item.scene === 'private') {
        sceneBadge.textContent = '私聊';
      } else {
        sceneBadge.textContent = '系统通知';
      }
      meta.append(sceneBadge);

      if (item.userName) {
        const sender = document.createElement('span');
        sender.className = 'qb-msg-sender';
        sender.textContent = item.userName;
        meta.append(sender);
        if (item.userId) {
          const uid = document.createElement('span');
          uid.className = 'qb-msg-id';
          uid.textContent = `(${maskId(item.userId)})`;
          meta.append(uid);
        }
      } else if (item.userId) {
        if (isNotice) {
          const uid = document.createElement('span');
          uid.className = 'qb-msg-id';
          uid.textContent = `QQ ${maskId(item.userId)}`;
          meta.append(uid);
        } else {
          const sender = document.createElement('span');
          sender.className = 'qb-msg-sender';
          sender.textContent = '未知发送者';
          meta.append(sender);
          const uid = document.createElement('span');
          uid.className = 'qb-msg-id';
          uid.textContent = `(${maskId(item.userId)})`;
          meta.append(uid);
        }
      }

      if (item.isAt) {
        const atBadge = document.createElement('span');
        atBadge.className = 'qb-badge is-info';
        atBadge.textContent = '@机器人';
        meta.append(atBadge);
      }

      const timeEl = document.createElement('span');
      timeEl.className = 'qb-msg-time';
      timeEl.textContent = formatShortTime(item.ts);
      head.append(meta, timeEl);
      card.append(head);

      // 引用回复气泡
      if (item.replySummary) {
        const qBox = document.createElement('div');
        qBox.className = 'qb-msg-quote';
        qBox.append(createIcon('quote'), document.createTextNode(String(item.replySummary)));
        card.append(qBox);
      }

      // 语音转写 & 合并转发提示
      const hasVoice = Boolean(item.voiceText);
      const fwdCount = Number(item.forwardCount) || 0;
      if (hasVoice || fwdCount > 0) {
        const extraRow = document.createElement('div');
        extraRow.className = 'qb-msg-extra-row';
        if (hasVoice) {
          const vEl = document.createElement('span');
          vEl.className = 'qb-msg-voice';
          vEl.append(createIcon('mic'), document.createTextNode(`语音转写：${item.voiceText}`));
          extraRow.append(vEl);
        }
        if (fwdCount > 0) {
          const fBadge = document.createElement('span');
          fBadge.className = 'qb-badge is-info';
          fBadge.append(createIcon('layers'), document.createTextNode(`合并转发 · ${fwdCount} 条`));
          extraRow.append(fBadge);
        }
        card.append(extraRow);
      }

      // 正文
      const textStr = String(item.text || '').trim();
      const images = Array.isArray(item.images) ? item.images : [];
      if (textStr || (!images.length && !hasVoice)) {
        const textEl = document.createElement('div');
        textEl.className = `qb-msg-text${textStr ? '' : ' is-muted'}`;
        textEl.textContent = textStr || (images.length ? '[图片消息]' : hasVoice ? '[语音消息]' : '[空内容]');
        card.append(textEl);
      }

      // 入站图片缩略图 + 扫描状态徽章
      if (images.length) {
        const imgRow = document.createElement('div');
        imgRow.className = 'qb-msg-images';
        for (const img of images) {
          const src = resolveImageUrl(img);
          const statusInfo = scanStatusMeta(img.scanStatus, img.scanNote);
          const tCard = document.createElement('div');
          tCard.className = 'qb-thumb-card';

          const tBtn = document.createElement('button');
          tBtn.type = 'button';
          tBtn.className = 'qb-thumb-btn';
          tBtn.title = src ? '点击放大查看高清图片' : '图片不可预览';

          if (src) {
            const imgEl = document.createElement('img');
            imgEl.src = src;
            imgEl.alt = 'QQ 入站图片';
            imgEl.loading = 'lazy';
            imgEl.addEventListener('error', () => {
              tBtn.innerHTML = '';
              const fb = document.createElement('div');
              fb.className = 'qb-thumb-fallback';
              fb.append(createIcon('image'), document.createTextNode('预览不可用'));
              tBtn.append(fb);
            });
            tBtn.append(imgEl);
            tBtn.addEventListener('click', () => {
              const sz = formatBytes(img.sizeBytes);
              const subParts = [statusInfo.label, sz, img.mimeType || ''].filter(Boolean);
              openLightbox({
                src,
                title: `${item.userName || 'QQ 消息'} 的图片`,
                subtitle: subParts.join(' · '),
              });
            });
          } else {
            const fb = document.createElement('div');
            fb.className = 'qb-thumb-fallback';
            fb.append(createIcon('image'), document.createTextNode('无本地图源'));
            tBtn.append(fb);
          }

          const tMeta = document.createElement('div');
          tMeta.className = 'qb-thumb-meta';
          const sBadge = document.createElement('span');
          sBadge.className = `qb-badge ${statusInfo.cls}`;
          sBadge.textContent = statusInfo.label;
          sBadge.title = statusInfo.tip || statusInfo.label;
          tMeta.append(sBadge);
          const szStr = formatBytes(img.sizeBytes);
          if (szStr) {
            const szEl = document.createElement('span');
            szEl.className = 'qb-msg-id';
            szEl.textContent = szStr;
            tMeta.append(szEl);
          }

          tCard.append(tBtn, tMeta);
          imgRow.append(tCard);
        }
        card.append(imgRow);
      }

      // AI 角色回复预览 & 回执状态
      const hasReply = Boolean(item.replyPreview) || item.deliveryOk === true || item.deliveryOk === false;
      if (hasReply) {
        const repBox = document.createElement('div');
        repBox.className = 'qb-msg-reply';
        const rHead = document.createElement('div');
        rHead.className = 'qb-msg-reply-head';

        const rLeft = document.createElement('div');
        rLeft.className = 'qb-badges';
        if (item.botName || item.botId) {
          const bTag = document.createElement('span');
          bTag.className = 'qb-badge is-info';
          bTag.textContent = `角色 · ${item.botName || item.botId}`;
          rLeft.append(bTag);
        }
        if (item.deliveryOk === true) {
          const okTag = document.createElement('span');
          okTag.className = 'qb-badge is-ok';
          okTag.append(createIcon('check'), document.createTextNode('OneBot 回执 OK'));
          rLeft.append(okTag);
        } else if (item.deliveryOk === false) {
          const errTag = document.createElement('span');
          errTag.className = 'qb-badge is-err';
          errTag.append(
            createIcon('alert'),
            document.createTextNode(item.deliveryError ? `回执失败：${item.deliveryError}` : 'OneBot 回执失败'),
          );
          rLeft.append(errTag);
        }
        rHead.append(rLeft);
        repBox.append(rHead);

        if (item.replyPreview) {
          const pv = document.createElement('div');
          pv.className = 'qb-msg-reply-preview';
          pv.textContent = item.replyPreview;
          repBox.append(pv);
        }
        card.append(repBox);
      }

      // 拦截状态与一键加入白名单
      const wlBlocked = isWhitelistBlocked(item);
      if (blocked || wlBlocked) {
        const foot = document.createElement('div');
        foot.className = 'qb-msg-foot';
        const reasonKey = item.handledReason || item.handledStatus || '';
        const reasonBadge = document.createElement('span');
        reasonBadge.className = 'qb-badge is-warn';
        reasonBadge.append(
          createIcon('alert'),
          document.createTextNode(IGNORE_REASON_LABELS[reasonKey] || reasonKey || '已拦截'),
        );
        foot.append(reasonBadge);

        if (wlBlocked) {
          const addScene = (item.handledReason === 'group_not_in_whitelist' || (item.scene === 'group' && item.groupId))
            ? 'group'
            : 'private';
          const targetId = addScene === 'group' ? String(item.groupId || '') : String(item.userId || '');
          if (targetId) {
            const key = `${addScene}:${targetId}`;
            const alreadyAdded = state.monitor.addedWhitelistKeys.has(key);
            const adding = state.monitor.quickAddingKey === key;
            const addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = `qb-btn is-sm${alreadyAdded ? '' : ' is-success'}`;
            addBtn.disabled = adding || alreadyAdded;
            addBtn.append(
              createIcon(alreadyAdded ? 'check' : 'plus'),
              document.createTextNode(
                alreadyAdded
                  ? '已加入白名单'
                  : adding
                    ? '添加中…'
                    : (addScene === 'group' ? '群号加入白名单' : '加入白名单'),
              ),
            );
            addBtn.addEventListener('click', () => { void quickAddWhitelist(addScene, targetId); });
            foot.append(addBtn);
          }
        }
        card.append(foot);
      }

      container.append(card);
    }
  };

  // ===========================================================================
  // Tab 3 局部渲染：NapCat 巡检结果、二维码卡片 & 近期图片画廊
  // ===========================================================================
  const paintNapcatSection = () => {
    const inspectHost = liveRefs.napcatInspectHost;
    const galleryHost = liveRefs.napcatGalleryHost;
    if (liveRefs.scanActionBtn) {
      liveRefs.scanActionBtn.disabled = state.napcat.scanning;
      const t = liveRefs.scanActionBtn.querySelector('.qb-btn-text');
      if (t) t.textContent = state.napcat.scanning ? '正在巡检扫描…' : '立即扫描协议端与二维码';
    }

    const d = state.napcat.data;

    if (inspectHost) {
      inspectHost.innerHTML = '';

      if (state.napcat.error) {
        const err = document.createElement('div');
        err.className = 'qb-alert-bar';
        err.append(createIcon('alert'), document.createTextNode(state.napcat.error));
        inspectHost.append(err);
      }

      // 探测目录 & 扫描时间
      if (d) {
        const metaBar = document.createElement('div');
        metaBar.className = 'qb-info-strip';
        const dirSpan = document.createElement('span');
        dirSpan.append(document.createTextNode('探测目录：'));
        const dirCode = document.createElement('span');
        dirCode.className = 'qb-mono';
        dirCode.textContent = d.detectedRootDir || '未探测到本地目录（可在上方手动指定）';
        dirSpan.append(dirCode);

        const tsSpan = document.createElement('span');
        tsSpan.textContent = d.scannedAt ? `扫描于 ${formatShortTime(d.scannedAt)}` : '';
        metaBar.append(dirSpan, tsSpan);
        inspectHost.append(metaBar);
      }

      // 端口状态胶囊矩阵
      const ports = Array.isArray(d?.ports) && d.ports.length ? d.ports : DEFAULT_SCAN_PORTS;
      const portGrid = document.createElement('div');
      portGrid.className = 'qb-port-grid';
      const webuiPortNum = clampInt(state.draft.napcatWebuiPort, 1024, 65535, 6099);

      for (const p of ports) {
        const noteStr = String(p.note || '');
        const hasConflict = Boolean(p.open) &&
          /冲突|占用|conflict|busy/i.test(noteStr) &&
          !/避开.*冲突|避免.*冲突|avoid.*conflict/i.test(noteStr);
        const pill = document.createElement('div');
        pill.className = `qb-port-pill${p.open ? ' is-open' : ''}${hasConflict ? ' is-conflict' : ''}`;

        const top = document.createElement('div');
        top.className = 'qb-port-top';
        const num = document.createElement('span');
        num.className = 'qb-port-num';
        const dot = document.createElement('span');
        dot.className = `qb-port-dot${p.open ? ' is-open' : ''}`;
        num.append(dot, document.createTextNode(`:${p.port}`));

        const badge = document.createElement('span');
        badge.className = `qb-badge ${p.open ? 'is-ok' : 'is-idle'}`;
        badge.textContent = p.open ? '在线' : '未开';
        top.append(num, badge);

        const role = document.createElement('div');
        role.className = 'qb-port-role';
        role.textContent = p.role || (p.host || '127.0.0.1');
        role.title = role.textContent;

        pill.append(top, role);

        if (noteStr) {
          const nEl = document.createElement('div');
          nEl.className = `qb-port-note${hasConflict ? ' is-warn' : ''}`;
          nEl.textContent = noteStr;
          pill.append(nEl);
        }

        // 对在线的常见 WS 端口提供一键填入 WS 地址按钮
        const isLikelyWs = p.open && Number(p.port) !== webuiPortNum && [3000, 3001, 3002, 3080, 8080].includes(Number(p.port));
        if (isLikelyWs) {
          const useBtn = document.createElement('button');
          useBtn.type = 'button';
          useBtn.className = 'qb-btn is-sm';
          useBtn.textContent = '填入 WS 地址';
          useBtn.addEventListener('click', () => {
            const wsUrl = `ws://${p.host || '127.0.0.1'}:${p.port}`;
            state.draft.mode = 'onebot_ws';
            state.draft.onebotWsUrl = wsUrl;
            markDirty();
            setNotice(`已将正向 WS 地址设为 ${wsUrl}，点击「保存配置」或「启动」生效`, 'ok');
          });
          pill.append(useBtn);
        }

        portGrid.append(pill);
      }
      inspectHost.append(portGrid);

      // 扫码二维码与登录状态卡片
      const qrBox = document.createElement('div');
      qrBox.className = 'qb-qr-box';
      const hasQrImg = isSafeImageSrc(d?.qrImageDataUrl);
      const loginState = d?.loginState || 'unknown';
      const qrAge = Number(d?.qrAgeSec);
      const isExpired = Number.isFinite(qrAge) && qrAge > 110;

      if (hasQrImg) {
        const frame = document.createElement('div');
        frame.className = 'qb-qr-frame';
        frame.title = '点击放大二维码便于手机 QQ 扫码';
        const qImg = document.createElement('img');
        qImg.src = d.qrImageDataUrl;
        qImg.alt = 'QQ / NapCat 登录二维码';
        qImg.addEventListener('error', () => {
          frame.innerHTML = '';
          const fb = document.createElement('span');
          fb.className = 'qb-hint';
          fb.textContent = '二维码图片解码失败';
          frame.append(fb);
        });
        frame.append(qImg);
        frame.addEventListener('click', () => {
          openLightbox({
            src: d.qrImageDataUrl,
            title: '手机 QQ 扫码登录协议端',
            subtitle: d.qrUpdatedAt ? `更新于 ${d.qrUpdatedAt}` : '',
            isQr: true,
            copyUrl: d.qrDecodeUrl || '',
          });
        });
        qrBox.append(frame);
      }

      const qrInfo = document.createElement('div');
      qrInfo.className = 'qb-qr-info';
      const qrHead = document.createElement('div');
      qrHead.className = 'qb-card-head';
      const qrTitle = document.createElement('span');
      qrTitle.className = 'qb-title';
      qrTitle.append(createIcon('qr'), document.createTextNode('协议端登录与扫码状态'));
      const stateBadge = document.createElement('span');
      if (loginState === 'online') {
        stateBadge.className = 'qb-badge is-ok';
        stateBadge.textContent = '已在线登录';
      } else if (loginState === 'waiting_qr' || hasQrImg) {
        stateBadge.className = 'qb-badge is-warn';
        stateBadge.textContent = '等待手机 QQ 扫码';
      } else if (loginState === 'offline') {
        stateBadge.className = 'qb-badge is-idle';
        stateBadge.textContent = '协议端未运行';
      } else {
        stateBadge.className = 'qb-badge is-idle';
        stateBadge.textContent = d ? '待确认状态' : '尚未巡检';
      }
      qrHead.append(qrTitle, stateBadge);
      qrInfo.append(qrHead);

      const detailP = document.createElement('p');
      detailP.className = 'qb-hint';
      detailP.textContent = d?.loginDetail || (
        !d
          ? '点击上方「立即扫描协议端与二维码」自动检测本机 LLBot / NapCat 端口状态，并读取最新登录二维码。'
          : loginState === 'online'
            ? '协议端已在线登录，可前往「连接与协议端」确认 WS 地址并启动中继。'
            : '未读取到待扫码二维码。请确认 NapCat / LLBot 已启动，或在上方指定协议端根目录后重新扫描。'
      );
      qrInfo.append(detailP);

      if (hasQrImg) {
        if (d.qrSourcePath) {
          const srcHint = document.createElement('div');
          srcHint.className = 'qb-hint';
          srcHint.append(document.createTextNode('来源：'));
          const code = document.createElement('span');
          code.className = 'qb-mono';
          code.textContent = d.qrSourcePath;
          srcHint.append(code);
          qrInfo.append(srcHint);
        }
        if (d.qrUpdatedAt || Number.isFinite(qrAge)) {
          const ageParts = [];
          if (d.qrUpdatedAt) ageParts.push(`刷新时间：${d.qrUpdatedAt}`);
          if (Number.isFinite(qrAge) && qrAge >= 0) ageParts.push(`已生成 ${Math.round(qrAge)} 秒`);
          const timeHint = document.createElement('div');
          timeHint.className = 'qb-hint';
          timeHint.textContent = ageParts.join(' · ');
          qrInfo.append(timeHint);
        }
        if (isExpired) {
          const warn = document.createElement('div');
          warn.className = 'qb-alert-bar';
          warn.append(
            createIcon('alert'),
            document.createTextNode(`该二维码已生成 ${Math.round(qrAge)} 秒（>110 秒可能已过期），请在协议端刷新二维码后点击「重新扫描二维码」。`),
          );
          qrInfo.append(warn);
        }
      }

      const qrBtns = document.createElement('div');
      qrBtns.className = 'qb-btn-group';
      const rescanBtn = document.createElement('button');
      rescanBtn.type = 'button';
      rescanBtn.className = 'qb-btn is-sm is-primary';
      rescanBtn.disabled = state.napcat.scanning;
      rescanBtn.append(createIcon('refresh'), document.createTextNode(hasQrImg ? '重新扫描二维码' : '立即巡检'));
      rescanBtn.addEventListener('click', () => { void runNapcatScan(false); });
      qrBtns.append(rescanBtn);

      if (d?.qrDecodeUrl) {
        const cpBtn = document.createElement('button');
        cpBtn.type = 'button';
        cpBtn.className = 'qb-btn is-sm';
        cpBtn.append(createIcon('copy'), document.createTextNode('复制扫码链接'));
        cpBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(String(d.qrDecodeUrl)).catch(() => {});
          cpBtn.textContent = '已复制链接';
          setTimeout(() => {
            cpBtn.innerHTML = '';
            cpBtn.append(createIcon('copy'), document.createTextNode('复制扫码链接'));
          }, 1400);
        });
        qrBtns.append(cpBtn);
      }

      if (loginState === 'online') {
        const goConnBtn = document.createElement('button');
        goConnBtn.type = 'button';
        goConnBtn.className = 'qb-btn is-sm';
        goConnBtn.append(createIcon('link'), document.createTextNode('前往连接配置'));
        goConnBtn.addEventListener('click', () => {
          switchTab('connect');
        });
        qrBtns.append(goConnBtn);
      }

      qrInfo.append(qrBtns);
      qrBox.append(qrInfo);
      inspectHost.append(qrBox);
    }

    // 近期已扫描 QQ 图片画廊
    if (galleryHost) {
      galleryHost.innerHTML = '';
      const imgs = Array.isArray(d?.recentScannedImages) ? d.recentScannedImages : [];
      if (!imgs.length) {
        const empty = document.createElement('div');
        empty.className = 'qb-empty';
        empty.append(createIcon('image', 'qb-ico is-lg'));
        const t = document.createElement('div');
        t.className = 'qb-empty-title';
        t.textContent = '暂无已扫描的 QQ 图片';
        const sub = document.createElement('div');
        sub.className = 'qb-hint';
        sub.textContent = '开启上方「QQ 入站图片扫描」后，好友或群聊发来的图片会自动转码为规范 PNG 喂给角色识图，并在此保留缩略图画廊。';
        empty.append(t, sub);
        galleryHost.append(empty);
        return;
      }

      const grid = document.createElement('div');
      grid.className = 'qb-gallery';
      for (const item of imgs) {
        const src = resolveImageUrl(item);
        const card = document.createElement('div');
        card.className = 'qb-gal-item';

        const imgBtn = document.createElement('button');
        imgBtn.type = 'button';
        imgBtn.className = 'qb-gal-imgbtn';
        imgBtn.title = '点击打开高清灯箱预览';

        if (src) {
          const imgEl = document.createElement('img');
          imgEl.src = src;
          imgEl.alt = '近期已扫描 QQ 图片';
          imgEl.loading = 'lazy';
          imgEl.addEventListener('error', () => {
            imgBtn.innerHTML = '';
            const fb = document.createElement('div');
            fb.className = 'qb-thumb-fallback';
            fb.append(createIcon('image'), document.createTextNode('图片已失效'));
            imgBtn.append(fb);
          });
          imgBtn.append(imgEl);
          imgBtn.addEventListener('click', () => {
            openLightbox({
              src,
              title: `${item.from || 'QQ 图片'} · ${item.scene === 'group' ? '群聊' : '私聊'}`,
              subtitle: [formatShortTime(item.ts), item.scanNote || '已接入视觉识图'].filter(Boolean).join(' · '),
            });
          });
        } else {
          const fb = document.createElement('div');
          fb.className = 'qb-thumb-fallback';
          fb.append(createIcon('image'), document.createTextNode('无图源'));
          imgBtn.append(fb);
        }

        const meta = document.createElement('div');
        meta.className = 'qb-gal-meta';
        const fromEl = document.createElement('div');
        fromEl.className = 'qb-gal-from';
        fromEl.textContent = item.from || '未知发送者';
        const subEl = document.createElement('div');
        subEl.className = 'qb-gal-sub';
        subEl.textContent = [
          item.scene === 'group' ? '群聊' : item.scene === 'private' ? '私聊' : '',
          formatShortTime(item.ts),
        ].filter(Boolean).join(' · ');

        meta.append(fromEl, subEl);
        if (item.scanNote) {
          const noteEl = document.createElement('div');
          noteEl.className = 'qb-gal-sub';
          noteEl.textContent = item.scanNote;
          noteEl.title = item.scanNote;
          meta.append(noteEl);
        }
        card.append(imgBtn, meta);
        grid.append(card);
      }
      galleryHost.append(grid);
    }
  };

  const switchTab = (tabId) => {
    if (state.activeTab === tabId) return;
    state.activeTab = tabId;
    render();
    if (tabId === 'monitor') {
      void loadMonitorMessages(false);
      ensureMonitorPolling();
    } else {
      pauseMonitorPolling();
    }
    if (tabId === 'scan' && !state.napcat.scannedOnce && !state.napcat.scanning) {
      void runNapcatScan(true);
    }
  };

  // ===========================================================================
  // 渲染：顶部总览栏 + 4 标签页
  // ===========================================================================
  const buildHero = () => {
    const hero = document.createElement('div');
    hero.className = 'qb-hero';

    // Top row: Brand + Status badges + Quick controls
    const top = document.createElement('div');
    top.className = 'qb-hero-top';

    const brand = document.createElement('div');
    brand.className = 'qb-hero-brand';
    const icoBox = document.createElement('span');
    icoBox.className = 'qb-hero-icon';
    icoBox.append(createIcon('channel', 'qb-ico is-lg'));
    const title = document.createElement('span');
    title.className = 'qb-hero-title';
    title.textContent = 'QQ / TIM 通道';
    const stateBadge = document.createElement('span');
    stateBadge.className = 'qb-badge is-idle';
    liveRefs.stateBadge = stateBadge;
    const engineBadge = document.createElement('span');
    engineBadge.className = 'qb-badge is-info';
    liveRefs.engineBadge = engineBadge;
    brand.append(icoBox, title, stateBadge, engineBadge);

    const actions = document.createElement('div');
    actions.className = 'qb-btn-group';

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'qb-btn is-sm is-primary';
    const startTxt = document.createElement('span');
    startTxt.className = 'qb-btn-text';
    startTxt.textContent = '启动';
    startBtn.append(createIcon('play'), startTxt);
    startBtn.addEventListener('click', () => { void runGatewayAction('start'); });
    liveRefs.startBtn = startBtn;

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'qb-btn is-sm';
    restartBtn.append(createIcon('refresh'), document.createTextNode('重启'));
    restartBtn.addEventListener('click', () => { void runGatewayAction('restart'); });
    liveRefs.restartBtn = restartBtn;

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'qb-btn is-sm is-danger';
    stopBtn.append(createIcon('stop'), document.createTextNode('停止'));
    stopBtn.addEventListener('click', () => { void runGatewayAction('stop'); });
    liveRefs.stopBtn = stopBtn;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'qb-btn is-sm';
    const saveTxt = document.createElement('span');
    saveTxt.className = 'qb-btn-text';
    saveTxt.textContent = '保存配置';
    saveBtn.append(createIcon('save'), saveTxt);
    saveBtn.addEventListener('click', () => { void saveConfig(); });
    liveRefs.heroSaveBtn = saveBtn;

    actions.append(startBtn, restartBtn, stopBtn, saveBtn);
    top.append(brand, actions);
    hero.append(top);

    // 4-column metric bar
    const metrics = document.createElement('div');
    metrics.className = 'qb-metrics';

    const makeMetric = (kText, mono = false) => {
      const box = document.createElement('div');
      box.className = 'qb-metric';
      const k = document.createElement('div');
      k.className = 'qb-metric-k';
      k.textContent = kText;
      const v = document.createElement('div');
      v.className = `qb-metric-v${mono ? ' is-mono' : ''}`;
      v.textContent = '--';
      const sub = document.createElement('div');
      sub.className = 'qb-metric-sub';
      sub.textContent = '';
      box.append(k, v, sub);
      metrics.append(box);
      return { v, sub };
    };

    const mBot = makeMetric('Bot 账号');
    liveRefs.botAccountVal = mBot.v;
    liveRefs.botVendorSub = mBot.sub;

    const mHb = makeMetric('主动心跳 RTT', true);
    liveRefs.hbVal = mHb.v;
    liveRefs.hbSub = mHb.sub;

    const mTraffic = makeMetric('收发与回执', true);
    liveRefs.trafficVal = mTraffic.v;
    liveRefs.receiptSub = mTraffic.sub;

    const mScan = makeMetric('识图与监听', true);
    liveRefs.scanStatVal = mScan.v;
    liveRefs.scanStatSub = mScan.sub;

    hero.append(metrics);

    // Detail + quick toggles + notice
    const detail = document.createElement('div');
    detail.className = 'qb-hero-detail';
    liveRefs.detailVal = detail;
    hero.append(detail);

    const foot = document.createElement('div');
    foot.className = 'qb-hero-foot';

    const toggles = document.createElement('div');
    toggles.className = 'qb-toggles';
    toggles.append(
      makeToggle('启用通道', state.draft.enabled, (v) => { state.draft.enabled = v; markDirty(); }),
      makeToggle('随软件启动自动运行', state.draft.autoStart, (v) => { state.draft.autoStart = v; markDirty(); }),
    );

    const notice = document.createElement('div');
    notice.className = `qb-notice${state.noticeKind === 'ok' ? ' is-ok' : state.noticeKind === 'err' ? ' is-err' : state.noticeKind === 'warn' ? ' is-warn' : ''}`;
    notice.textContent = state.notice || '';
    liveRefs.notice = notice;

    foot.append(toggles, notice);
    hero.append(foot);
    return hero;
  };

  const buildTabs = () => {
    const nav = document.createElement('div');
    nav.className = 'qb-tabs';
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-label', 'QQ 通道功能分栏');

    for (const tab of TABS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `qb-tab${state.activeTab === tab.id ? ' is-active' : ''}`;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', state.activeTab === tab.id ? 'true' : 'false');
      btn.append(createIcon(tab.icon));
      const lbl = document.createElement('span');
      lbl.className = 'qb-tab-label';
      lbl.textContent = tab.label;
      btn.append(lbl);

      if (tab.id === 'monitor') {
        const cnt = document.createElement('span');
        cnt.className = 'qb-tab-count';
        cnt.hidden = true;
        liveRefs.monitorTabCount = cnt;
        btn.append(cnt);
      } else if (tab.id === 'scan') {
        const cnt = document.createElement('span');
        cnt.className = 'qb-tab-count';
        cnt.hidden = true;
        liveRefs.scanTabCount = cnt;
        btn.append(cnt);
      }

      btn.addEventListener('click', () => switchTab(tab.id));
      nav.append(btn);
    }
    return nav;
  };

  // ---------------------------------------------------------------------------
  // Tab 1: 连接与协议端
  // ---------------------------------------------------------------------------
  const buildConnectTab = () => {
    const frag = document.createDocumentFragment();

    // 1. 一键协议端预设条
    const presetCard = document.createElement('div');
    presetCard.className = 'qb-card';
    const pHead = document.createElement('div');
    pHead.className = 'qb-card-head';
    const pTitle = document.createElement('span');
    pTitle.className = 'qb-title';
    pTitle.append(createIcon('pulse'), document.createTextNode('一键协议端预设'));
    const pHint = document.createElement('span');
    pHint.className = 'qb-hint';
    pHint.textContent = '点击快速填充推荐参数';
    pHead.append(pTitle, pHint);
    presetCard.append(pHead);

    const presetsGrid = document.createElement('div');
    presetsGrid.className = 'qb-presets';
    for (const preset of PROTOCOL_PRESETS) {
      const active = (
        (preset.id === 'llbot' && state.draft.mode === 'onebot_ws' && state.draft.onebotVendor === 'llbot') ||
        (preset.id === 'napcat' && state.draft.mode === 'onebot_ws' && state.draft.onebotVendor === 'napcat') ||
        (preset.id === 'generic_onebot' && state.draft.mode === 'onebot_ws' && (state.draft.onebotVendor === 'generic' || state.draft.onebotVendor === 'auto')) ||
        (preset.id === 'qq_official' && state.draft.mode === 'qq_official') ||
        (preset.id === 'webhook' && state.draft.mode === 'webhook')
      );
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `qb-preset-btn${active ? ' is-active' : ''}`;
      const top = document.createElement('div');
      top.className = 'qb-preset-top';
      const nm = document.createElement('span');
      nm.className = 'qb-preset-name';
      nm.textContent = preset.name;
      const tg = document.createElement('span');
      tg.className = 'qb-preset-tag';
      tg.textContent = preset.badge;
      top.append(nm, tg);
      const desc = document.createElement('p');
      desc.className = 'qb-preset-desc';
      desc.textContent = preset.desc;
      btn.append(top, desc);
      btn.addEventListener('click', () => {
        Object.assign(state.draft, preset.patch);
        markDirty();
        setNotice(`已套用「${preset.name}」推荐配置，点击「保存配置」或「启动」立即生效`, 'ok');
        render();
      });
      presetsGrid.append(btn);
    }
    presetCard.append(presetsGrid);
    frag.append(presetCard);

    // 2. 运行引擎切换
    const rtCard = document.createElement('div');
    rtCard.className = 'qb-card';
    const rtHead = document.createElement('div');
    rtHead.className = 'qb-card-head';
    const rtTitle = document.createElement('span');
    rtTitle.className = 'qb-title';
    rtTitle.append(createIcon('shield'), document.createTextNode('运行引擎'));
    rtHead.append(rtTitle);
    rtCard.append(rtHead);

    const rtGrid = document.createElement('div');
    rtGrid.className = 'qb-runtime-grid';
    // 已下线的 WSL2 沙盒只在旧配置仍选中它时显示，方便切回原生
    for (const opt of RUNTIME_MODES.filter((o) => !o.legacy || state.draft.runtimeMode === o.id)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `qb-mode-btn${state.draft.runtimeMode === opt.id ? ' is-active' : ''}`;
      const mh = document.createElement('div');
      mh.className = 'qb-mode-head';
      const mn = document.createElement('span');
      mn.className = 'qb-mode-name';
      mn.textContent = opt.label;
      const tg = document.createElement('span');
      tg.className = 'qb-mode-tag';
      tg.textContent = opt.badge;
      mh.append(mn, tg);
      const md = document.createElement('p');
      md.className = 'qb-mode-desc';
      md.textContent = opt.desc;
      btn.append(mh, md);
      btn.addEventListener('click', () => {
        state.draft.runtimeMode = opt.id;
        markDirty();
        render();
      });
      rtGrid.append(btn);
    }
    rtCard.append(rtGrid);

    const nodeInfo = document.createElement('div');
    nodeInfo.className = 'qb-info-strip';
    const leftInfo = document.createElement('span');
    leftInfo.append(document.createTextNode('当前 Node 运行时：'));
    const npSpan = document.createElement('span');
    npSpan.className = 'qb-mono';
    liveRefs.nodePathText = npSpan;
    leftInfo.append(npSpan);
    const rightInfo = document.createElement('span');
    rightInfo.textContent = state.draft.runtimeMode === 'wsl_sandbox'
      ? 'WSL2 模式将自动探测宿主机网关'
      : '原生直连 127.0.0.1，无需 WSL NAT 跨网段与防火墙放行';
    nodeInfo.append(leftInfo, rightInfo);
    rtCard.append(nodeInfo);
    frag.append(rtCard);

    // 3. 协议模式与详细连接配置
    const protoCard = document.createElement('div');
    protoCard.className = 'qb-card';
    const prHead = document.createElement('div');
    prHead.className = 'qb-card-head';
    const prTitle = document.createElement('span');
    prTitle.className = 'qb-title';
    prTitle.append(createIcon('link'), document.createTextNode('接入协议与连接参数'));
    prHead.append(prTitle);
    protoCard.append(prHead);

    const modesGrid = document.createElement('div');
    modesGrid.className = 'qb-modes';
    for (const opt of PROTOCOL_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `qb-mode-btn${state.draft.mode === opt.id ? ' is-active' : ''}`;
      const mh = document.createElement('div');
      mh.className = 'qb-mode-head';
      const mn = document.createElement('span');
      mn.className = 'qb-mode-name';
      mn.textContent = opt.label;
      mh.append(mn);
      if (opt.badge) {
        const tg = document.createElement('span');
        tg.className = 'qb-mode-tag';
        tg.textContent = opt.badge;
        mh.append(tg);
      }
      const md = document.createElement('p');
      md.className = 'qb-mode-desc';
      md.textContent = opt.desc;
      btn.append(mh, md);
      btn.addEventListener('click', () => {
        state.draft.mode = opt.id;
        markDirty();
        render();
      });
      modesGrid.append(btn);
    }
    protoCard.append(modesGrid);

    const paramsGrid = document.createElement('div');
    paramsGrid.className = 'qb-form-grid';

    if (state.draft.mode === 'onebot_ws' || state.draft.mode === 'onebot_reverse_ws') {
      const vendorSel = document.createElement('select');
      vendorSel.className = 'qb-select';
      for (const v of ONEBOT_VENDORS) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.label;
        if (v.id === state.draft.onebotVendor) opt.selected = true;
        vendorSel.append(opt);
      }
      vendorSel.addEventListener('change', () => {
        state.draft.onebotVendor = vendorSel.value;
        markDirty();
      });

      const authSeg = document.createElement('div');
      authSeg.className = 'qb-seg';
      for (const a of AUTH_STYLE_OPTIONS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `qb-seg-btn${state.draft.onebotAuthStyle === a.id ? ' is-active' : ''}`;
        b.textContent = a.label;
        b.addEventListener('click', () => {
          state.draft.onebotAuthStyle = a.id;
          markDirty();
          render();
        });
        authSeg.append(b);
      }

      if (state.draft.mode === 'onebot_ws') {
        const urlInp = document.createElement('input');
        urlInp.type = 'text';
        urlInp.className = 'qb-input is-mono';
        urlInp.value = state.draft.onebotWsUrl;
        urlInp.placeholder = 'ws://127.0.0.1:3001';
        urlInp.addEventListener('input', () => {
          state.draft.onebotWsUrl = urlInp.value;
          markDirty();
        });

        paramsGrid.append(
          makeField('OneBot v11 WebSocket 地址', urlInp, {
            full: true,
            hint: '填入 LLBot / NapCat v4 / Lagrange / TIM 协议端开启的正向 WS 地址（如 ws://127.0.0.1:3001）。',
          }),
          makeField('协议端实现（语音/转发策略适配）', vendorSel),
          makeField('Token 鉴权方式', authSeg),
          makeField(
            'Access Token（可选）',
            makeSecretInput('onebotAccessToken', 'hasOnebotAccessToken', 'clearOnebotAccessToken', '如协议端未设鉴权可留空'),
            { full: true },
          ),
        );
      } else {
        const portInp = document.createElement('input');
        portInp.type = 'number';
        portInp.min = '1024';
        portInp.max = '65535';
        portInp.className = 'qb-input is-mono';
        portInp.value = String(state.draft.onebotListenPort);
        portInp.addEventListener('input', () => {
          state.draft.onebotListenPort = Number(portInp.value) || 18765;
          markDirty();
        });

        const pathInp = document.createElement('input');
        pathInp.type = 'text';
        pathInp.className = 'qb-input is-mono';
        pathInp.value = state.draft.onebotListenPath;
        pathInp.placeholder = '/onebot/v11/ws';
        pathInp.addEventListener('input', () => {
          state.draft.onebotListenPath = pathInp.value;
          markDirty();
        });

        const reverseUrl = `ws://127.0.0.1:${state.draft.onebotListenPort}${state.draft.onebotListenPath || '/onebot/v11/ws'}`;

        paramsGrid.append(
          makeField('反向 WS 监听端口', portInp),
          makeField('WebSocket 路径', pathInp),
          makeField('协议端反向连接地址（复制填到协议端）', makeCopyCodeBar(reverseUrl, reverseUrl), { full: true }),
          makeField('协议端实现（语音/转发策略适配）', vendorSel),
          makeField('Token 鉴权方式', authSeg),
          makeField(
            '鉴权 Token（可选）',
            makeSecretInput('onebotAccessToken', 'hasOnebotAccessToken', 'clearOnebotAccessToken', '设置后协议端需在 Header/Query 中携带'),
            { full: true },
          ),
        );
      }

      const hbIntInp = document.createElement('input');
      hbIntInp.type = 'number';
      hbIntInp.min = '0';
      hbIntInp.max = '120000';
      hbIntInp.step = '1000';
      hbIntInp.className = 'qb-input is-mono';
      hbIntInp.value = String(state.draft.heartbeatIntervalMs);
      hbIntInp.addEventListener('input', () => {
        state.draft.heartbeatIntervalMs = Number(hbIntInp.value);
        markDirty();
      });

      const hbToInp = document.createElement('input');
      hbToInp.type = 'number';
      hbToInp.min = '8000';
      hbToInp.max = '180000';
      hbToInp.step = '1000';
      hbToInp.className = 'qb-input is-mono';
      hbToInp.value = String(state.draft.heartbeatTimeoutMs);
      hbToInp.addEventListener('input', () => {
        state.draft.heartbeatTimeoutMs = Number(hbToInp.value);
        markDirty();
      });

      paramsGrid.append(
        makeField('主动心跳间隔（毫秒，0=关闭）', hbIntInp, { hint: '默认 15000ms，范围 0 或 5000~120000。' }),
        makeField('心跳超时断开阈值（毫秒）', hbToInp, { hint: '默认 20000ms，超时自动触发指数退避重连。' }),
      );
    } else if (state.draft.mode === 'qq_official') {
      const idInp = document.createElement('input');
      idInp.type = 'text';
      idInp.className = 'qb-input is-mono';
      idInp.value = state.draft.qqAppId;
      idInp.placeholder = '例如 102030405';
      idInp.addEventListener('input', () => {
        state.draft.qqAppId = idInp.value;
        markDirty();
      });

      const transSeg = document.createElement('div');
      transSeg.className = 'qb-seg';
      for (const [val, label] of [['websocket', 'WebSocket 长连接（免公网）'], ['webhook', 'Webhook 回调（Ed25519 验签）']]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `qb-seg-btn${state.draft.qqOfficialTransport === val ? ' is-active' : ''}`;
        b.textContent = label;
        b.addEventListener('click', () => {
          state.draft.qqOfficialTransport = val;
          markDirty();
          render();
        });
        transSeg.append(b);
      }

      paramsGrid.append(
        makeField('QQ 机器人 AppID', idInp),
        makeField('AppSecret（机器人密钥）', makeSecretInput('qqAppSecret', 'hasQqAppSecret', 'clearQqAppSecret', '在 q.qq.com 开发设置中复制')),
        makeField('事件接收方式', transSeg, { full: true }),
      );

      if (state.draft.qqOfficialTransport === 'webhook') {
        const wPort = document.createElement('input');
        wPort.type = 'number';
        wPort.min = '1024';
        wPort.max = '65535';
        wPort.className = 'qb-input is-mono';
        wPort.value = String(state.draft.qqWebhookPort);
        wPort.addEventListener('input', () => {
          state.draft.qqWebhookPort = Number(wPort.value) || 18766;
          markDirty();
        });

        const wPath = document.createElement('input');
        wPath.type = 'text';
        wPath.className = 'qb-input is-mono';
        wPath.value = state.draft.qqWebhookPath;
        wPath.placeholder = '/qq/webhook';
        wPath.addEventListener('input', () => {
          state.draft.qqWebhookPath = wPath.value;
          markDirty();
        });

        paramsGrid.append(
          makeField('Webhook 监听端口', wPort),
          makeField('Webhook 路径', wPath),
        );
      }

      const sbWrap = document.createElement('div');
      sbWrap.className = 'qb-field is-full';
      sbWrap.append(
        makeToggle('使用腾讯官方沙箱测试环境（sandbox.api.sgroup.qq.com）', state.draft.qqSandboxApi, (v) => {
          state.draft.qqSandboxApi = v;
          markDirty();
        }),
      );
      const sbHint = document.createElement('p');
      sbHint.className = 'qb-hint';
      sbHint.textContent = '在 QQ 开放平台（q.qq.com）个人注册即可创建测试机器人，先在沙箱频道/测试群里使用无需上线审核。';
      sbWrap.append(sbHint);
      paramsGrid.append(sbWrap);
    } else {
      const origin = window.location.origin || 'http://127.0.0.1:4390';
      const epUrl = `${origin}/api/dimension/qq-bridge/inbound`;

      const replyUrlInp = document.createElement('input');
      replyUrlInp.type = 'text';
      replyUrlInp.className = 'qb-input is-mono';
      replyUrlInp.value = state.draft.webhookReplyUrl;
      replyUrlInp.placeholder = '可选：http://127.0.0.1:8080/qq-reply（留空则直接由入站 HTTP 同步返回回复）';
      replyUrlInp.addEventListener('input', () => {
        state.draft.webhookReplyUrl = replyUrlInp.value;
        markDirty();
      });

      paramsGrid.append(
        makeField('本机入站 Webhook 地址', makeCopyCodeBar(`POST ${epUrl}`, epUrl), {
          full: true,
          hint: 'POST JSON: { "scene":"private|group", "userId":"QQ号", "userName":"昵称", "groupId":"群号", "text":"消息", "isAt":true }，同步返回助手回复。',
        }),
        makeField(
          '入站鉴权 Token（可选，Header: Authorization: Bearer <token>）',
          makeSecretInput('webhookToken', 'hasWebhookToken', 'clearWebhookToken', '留空则本机免鉴权'),
          { full: true },
        ),
        makeField('出站回调地址（可选）', replyUrlInp, { full: true }),
      );
    }

    protoCard.append(paramsGrid);

    const saveFoot = document.createElement('div');
    saveFoot.className = 'qb-controls is-separated';
    const saveHint = document.createElement('span');
    saveHint.className = 'qb-hint';
    saveHint.textContent = '修改连接参数后可点击保存热重载，或直接点击顶部「启动 / 重启」。';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'qb-btn is-primary';
    saveBtn.textContent = state.saving ? '保存中…' : '保存通道配置';
    saveBtn.disabled = state.saving;
    saveBtn.addEventListener('click', () => { void saveConfig(); });
    liveRefs.tabSaveBtn = saveBtn;
    saveFoot.append(saveHint, saveBtn);
    protoCard.append(saveFoot);

    frag.append(protoCard);
    return frag;
  };

  // ---------------------------------------------------------------------------
  // Tab 2: 实时消息监听
  // ---------------------------------------------------------------------------
  const buildMonitorTab = () => {
    const card = document.createElement('div');
    card.className = 'qb-card';

    const head = document.createElement('div');
    head.className = 'qb-card-head';
    const title = document.createElement('span');
    title.className = 'qb-title';
    title.append(createIcon('radar'), document.createTextNode('实时消息监听流'));
    const sum = document.createElement('span');
    sum.className = 'qb-hint';
    sum.textContent = `缓冲共 ${state.monitor.total} 条`;
    liveRefs.monitorSummary = sum;
    head.append(title, sum);
    card.append(head);

    const bar = document.createElement('div');
    bar.className = 'qb-monitor-bar';

    const seg = document.createElement('div');
    seg.className = 'qb-seg';
    for (const f of MONITOR_FILTERS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `qb-seg-btn${state.monitor.filter === f.id ? ' is-active' : ''}`;
      b.textContent = f.label;
      b.addEventListener('click', () => {
        state.monitor.filter = f.id;
        render();
        void loadMonitorMessages(false);
      });
      seg.append(b);
    }

    const ctrl = document.createElement('div');
    ctrl.className = 'qb-btn-group';
    ctrl.append(
      makeToggle('自动刷新 (2.5s)', state.monitor.autoRefresh, (v) => {
        state.monitor.autoRefresh = v;
        if (v) {
          void loadMonitorMessages(true);
          ensureMonitorPolling();
        } else {
          pauseMonitorPolling();
        }
      }),
    );

    const manualBtn = document.createElement('button');
    manualBtn.type = 'button';
    manualBtn.className = 'qb-btn is-sm';
    manualBtn.append(createIcon('refresh'), document.createTextNode('手动刷新'));
    manualBtn.addEventListener('click', () => { void loadMonitorMessages(false); });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'qb-btn is-sm is-danger';
    clearBtn.append(createIcon('trash'), document.createTextNode('清空监听'));
    clearBtn.addEventListener('click', () => { void clearMonitorMessages(); });

    ctrl.append(manualBtn, clearBtn);
    bar.append(seg, ctrl);
    card.append(bar);

    const feed = document.createElement('div');
    feed.className = 'qb-feed';
    liveRefs.monitorFeed = feed;
    card.append(feed);

    paintMonitorList();
    return card;
  };

  // ---------------------------------------------------------------------------
  // Tab 3: NapCat / 图片扫描
  // ---------------------------------------------------------------------------
  const buildScanTab = () => {
    const frag = document.createDocumentFragment();

    // 区块 A：NapCat / LLBot 协议端巡检与扫码登录
    const cardA = document.createElement('div');
    cardA.className = 'qb-card';

    const headA = document.createElement('div');
    headA.className = 'qb-card-head';
    const titleA = document.createElement('span');
    titleA.className = 'qb-title';
    titleA.append(createIcon('qr'), document.createTextNode('NapCat / LLBot 协议端巡检与扫码登录'));

    const scanBtn = document.createElement('button');
    scanBtn.type = 'button';
    scanBtn.className = 'qb-btn is-sm is-primary';
    const scanTxt = document.createElement('span');
    scanTxt.className = 'qb-btn-text';
    scanTxt.textContent = state.napcat.scanning ? '正在巡检扫描…' : '立即扫描协议端与二维码';
    scanBtn.append(createIcon('refresh'), scanTxt);
    scanBtn.disabled = state.napcat.scanning;
    scanBtn.addEventListener('click', () => { void runNapcatScan(false); });
    liveRefs.scanActionBtn = scanBtn;

    headA.append(titleA, scanBtn);
    cardA.append(headA);

    const scanForm = document.createElement('div');
    scanForm.className = 'qb-form-grid';

    const dirInp = document.createElement('input');
    dirInp.type = 'text';
    dirInp.className = 'qb-input is-mono';
    dirInp.value = state.draft.napcatRootDir;
    dirInp.placeholder = '留空自动探测本机 NapCat / LLBot 目录';
    dirInp.addEventListener('input', () => {
      state.draft.napcatRootDir = dirInp.value;
      markDirty();
    });

    const webPortInp = document.createElement('input');
    webPortInp.type = 'number';
    webPortInp.min = '1024';
    webPortInp.max = '65535';
    webPortInp.className = 'qb-input is-mono';
    webPortInp.value = String(state.draft.napcatWebuiPort);
    webPortInp.placeholder = '6099';
    webPortInp.addEventListener('input', () => {
      state.draft.napcatWebuiPort = Number(webPortInp.value) || 6099;
      markDirty();
    });

    scanForm.append(
      makeField('自定义本地协议端目录（可选）', dirInp),
      makeField('NapCat WebUI 端口', webPortInp),
    );
    cardA.append(scanForm);

    const inspectHost = document.createElement('div');
    inspectHost.style.display = 'flex';
    inspectHost.style.flexDirection = 'column';
    inspectHost.style.gap = '9px';
    liveRefs.napcatInspectHost = inspectHost;
    cardA.append(inspectHost);
    frag.append(cardA);

    // 区块 B：QQ 图片扫描（视觉识图）与富媒体开关 + 近期图片画廊
    const cardB = document.createElement('div');
    cardB.className = 'qb-card';

    const headB = document.createElement('div');
    headB.className = 'qb-card-head';
    const titleB = document.createElement('span');
    titleB.className = 'qb-title';
    titleB.append(createIcon('image'), document.createTextNode('QQ 图片扫描（视觉识图）与富媒体能力'));
    headB.append(titleB);
    cardB.append(headB);

    const swGrid = document.createElement('div');
    swGrid.className = 'qb-switch-grid';

    const addSwitchCard = (titleText, descText, key, extraEl = null) => {
      const box = document.createElement('div');
      box.className = 'qb-switch-card';
      const sh = document.createElement('div');
      sh.className = 'qb-switch-head';
      const lb = document.createElement('label');
      lb.className = 'qb-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(state.draft[key]);
      cb.addEventListener('change', () => {
        state.draft[key] = cb.checked;
        markDirty();
        if (key === 'enableImageScan') render();
      });
      const st = document.createElement('span');
      st.className = 'qb-switch-title';
      st.textContent = titleText;
      lb.append(cb, st);
      sh.append(lb);
      if (extraEl) sh.append(extraEl);
      const dp = document.createElement('p');
      dp.className = 'qb-switch-desc';
      dp.textContent = descText;
      box.append(sh, dp);
      swGrid.append(box);
    };

    // 最大识图数分段选择（放在图片扫描开关卡片头部右侧）
    const maxImgSeg = document.createElement('div');
    maxImgSeg.className = 'qb-seg';
    for (const n of [1, 2]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `qb-seg-btn${state.draft.maxImagesPerMessage === n ? ' is-active' : ''}`;
      b.textContent = `${n} 张`;
      b.disabled = !state.draft.enableImageScan;
      b.title = `单条消息最多送入 ${n} 张图片`;
      b.addEventListener('click', () => {
        state.draft.maxImagesPerMessage = n;
        markDirty();
        render();
      });
      maxImgSeg.append(b);
    }

    addSwitchCard(
      '入站图片视觉识图',
      '自动下载 QQ 图片经 WIC 转码为规范 PNG 喂给角色多模态视觉模型（不支持视觉自动降级）。',
      'enableImageScan',
      maxImgSeg,
    );
    addSwitchCard(
      '语音消息自动转写',
      '自动转写 QQ 语音为文本，支持 NapCat (fetch_ptt_text) 到 LLBot (voice_msg_to_text) 自动降级。',
      'enableVoiceTranscript',
    );
    addSwitchCard(
      '自动补查引用原消息',
      '当消息包含引用回复时，自动调用 get_msg 拉取被引用消息内容拼入上下文。',
      'enableReplyContext',
    );
    addSwitchCard(
      '展开合并转发消息',
      '自动展开合并转发聊天记录，内置 NapCat 节点身份塌缩与私聊自身节点补偿。',
      'enableForwardExpand',
    );
    addSwitchCard(
      '忽略 @全体成员 误唤醒',
      '群聊中他人发送 @全体成员 时不误触发机器人回复（强烈推荐保持开启）。',
      'ignoreAtAll',
    );
    addSwitchCard(
      '出站自动引用原消息',
      '角色回复时首位附带标准 OneBot reply 引用段，群聊多话题并行不串楼。',
      'replyWithQuote',
    );

    cardB.append(swGrid);

    const bSaveRow = document.createElement('div');
    bSaveRow.className = 'qb-controls is-separated';
    const bHint = document.createElement('span');
    bHint.className = 'qb-hint';
    bHint.textContent = '开关修改后点击保存即可实时热重载至中继进程。';
    const bSaveBtn = document.createElement('button');
    bSaveBtn.type = 'button';
    bSaveBtn.className = 'qb-btn is-primary is-sm';
    bSaveBtn.textContent = state.saving ? '保存中…' : '保存通道配置';
    bSaveBtn.disabled = state.saving;
    bSaveBtn.addEventListener('click', () => { void saveConfig(); });
    liveRefs.tabSaveBtn = bSaveBtn;
    bSaveRow.append(bHint, bSaveBtn);
    cardB.append(bSaveRow);

    // 近期已扫描 QQ 图片画廊
    const galHead = document.createElement('div');
    galHead.className = 'qb-card-head';
    galHead.style.paddingTop = '6px';
    galHead.style.borderTop = '1px solid var(--color-hairline)';
    const galTitle = document.createElement('span');
    galTitle.className = 'qb-title';
    galTitle.append(createIcon('image'), document.createTextNode('近期已扫描 QQ 图片画廊'));
    const galRefresh = document.createElement('button');
    galRefresh.type = 'button';
    galRefresh.className = 'qb-btn is-sm';
    galRefresh.append(createIcon('refresh'), document.createTextNode('刷新画廊'));
    galRefresh.addEventListener('click', () => { void runNapcatScan(false); });
    galHead.append(galTitle, galRefresh);
    cardB.append(galHead);

    const galleryHost = document.createElement('div');
    liveRefs.napcatGalleryHost = galleryHost;
    cardB.append(galleryHost);

    frag.append(cardB);
    paintNapcatSection();
    return frag;
  };

  // ---------------------------------------------------------------------------
  // Tab 4: 安全治理与调试
  // ---------------------------------------------------------------------------
  const buildGovernanceTab = () => {
    const frag = document.createDocumentFragment();
    const st = state.status || {};
    const bots = Array.isArray(st.bots) ? st.bots : [];
    const botNameMap = new Map(bots.map((b) => [b.id, b.name]));

    // Card 1: Chat 双向同步、白名单与安全治理
    const govCard = document.createElement('div');
    govCard.className = 'qb-card';
    const gHead = document.createElement('div');
    gHead.className = 'qb-card-head';
    const gTitle = document.createElement('span');
    gTitle.className = 'qb-title';
    gTitle.append(createIcon('shield'), document.createTextNode('Chat 双向同步与白名单治理'));
    gHead.append(gTitle);
    govCard.append(gHead);

    const govGrid = document.createElement('div');
    govGrid.className = 'qb-form-grid';

    const botSelect = document.createElement('select');
    botSelect.className = 'qb-select';
    const botChoices = bots.length
      ? bots
      : [{ id: state.draft.defaultBotId || 'ai-claude', name: state.draft.defaultBotId || 'Claude' }];
    for (const b of botChoices) {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = `${b.name} (${b.id})`;
      if (b.id === state.draft.defaultBotId) opt.selected = true;
      botSelect.append(opt);
    }
    botSelect.addEventListener('change', () => {
      state.draft.defaultBotId = botSelect.value;
      markDirty();
    });
    govGrid.append(makeField('默认对话角色（可在 QQ 内用 /切换 更改）', botSelect));

    const trigSeg = document.createElement('div');
    trigSeg.className = 'qb-seg';
    for (const opt of GROUP_TRIGGER_OPTIONS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `qb-seg-btn${state.draft.groupTriggerMode === opt.id ? ' is-active' : ''}`;
      b.textContent = opt.label;
      b.addEventListener('click', () => {
        state.draft.groupTriggerMode = opt.id;
        markDirty();
        render();
      });
      trigSeg.append(b);
    }
    govGrid.append(makeField('群聊触发策略', trigSeg));

    if (state.draft.groupTriggerMode === 'prefix') {
      const pfxInp = document.createElement('input');
      pfxInp.type = 'text';
      pfxInp.className = 'qb-input is-mono';
      pfxInp.value = state.draft.groupTriggerPrefix;
      pfxInp.placeholder = '#';
      pfxInp.addEventListener('input', () => {
        state.draft.groupTriggerPrefix = pfxInp.value;
        markDirty();
      });
      govGrid.append(makeField('群聊触发前缀', pfxInp, { hint: '在群里以此符号开头（或 @机器人）才会回复。' }));
    }

    const syncWrap = document.createElement('div');
    syncWrap.className = 'qb-field is-full';
    syncWrap.append(
      makeToggle('双向同步到桌面端 Chat（共享对话记录、图片、人设与活体长期记忆）', state.draft.syncToChat, (v) => {
        state.draft.syncToChat = v;
        markDirty();
      }),
      makeToggle('仅响应白名单好友与群（防群内误刷屏与盗刷 Token，强烈推荐）', state.draft.whitelistOnly, (v) => {
        state.draft.whitelistOnly = v;
        markDirty();
      }),
    );
    govGrid.append(syncWrap);

    const usersArea = document.createElement('textarea');
    usersArea.className = 'qb-textarea is-mono';
    usersArea.value = state.draft.allowedUsersText;
    usersArea.placeholder = '允许私聊的 QQ 号或官方 user_openid，多个用逗号或换行分隔';
    usersArea.addEventListener('input', () => {
      state.draft.allowedUsersText = usersArea.value;
      markDirty();
    });

    const groupsArea = document.createElement('textarea');
    groupsArea.className = 'qb-textarea is-mono';
    groupsArea.value = state.draft.allowedGroupsText;
    groupsArea.placeholder = '允许响应的 QQ 群号或官方 group_openid，多个用逗号或换行分隔';
    groupsArea.addEventListener('input', () => {
      state.draft.allowedGroupsText = groupsArea.value;
      markDirty();
    });

    govGrid.append(
      makeField('好友白名单（私聊）', usersArea),
      makeField('群聊白名单（群号）', groupsArea),
    );

    const chunkInp = document.createElement('input');
    chunkInp.type = 'number';
    chunkInp.min = '120';
    chunkInp.max = '4000';
    chunkInp.className = 'qb-input is-mono';
    chunkInp.value = String(state.draft.maxChunkChars);
    chunkInp.addEventListener('input', () => {
      state.draft.maxChunkChars = Number(chunkInp.value) || 800;
      markDirty();
    });

    const intervalInp = document.createElement('input');
    intervalInp.type = 'number';
    intervalInp.min = '0';
    intervalInp.max = '10000';
    intervalInp.className = 'qb-input is-mono';
    intervalInp.value = String(state.draft.minReplyIntervalMs);
    intervalInp.addEventListener('input', () => {
      state.draft.minReplyIntervalMs = Number(intervalInp.value) || 0;
      markDirty();
    });

    govGrid.append(
      makeField('单条消息分段上限（字数）', chunkInp),
      makeField('同会话最小回复间隔（毫秒）', intervalInp),
    );
    govCard.append(govGrid);

    // 活跃会话绑定列表（/切换）
    const bindings = st.config?.peerBindings && typeof st.config.peerBindings === 'object'
      ? Object.entries(st.config.peerBindings)
      : [];
    if (bindings.length) {
      const bWrap = document.createElement('div');
      bWrap.className = 'qb-bindings';
      const bLabel = document.createElement('div');
      bLabel.className = 'qb-hint';
      bLabel.textContent = '已通过 /切换 独立绑定的活跃会话角色：';
      bWrap.append(bLabel);
      for (const [peerKey, bid] of bindings) {
        const row = document.createElement('div');
        row.className = 'qb-binding-row';
        const info = document.createElement('span');
        const prettyPeer = peerKey.startsWith('group:')
          ? `QQ 群 ${peerKey.slice(6)}`
          : `QQ 好友 ${peerKey.slice(5)}`;
        info.textContent = `${prettyPeer} -> ${botNameMap.get(bid) || bid}`;
        const unbindBtn = document.createElement('button');
        unbindBtn.type = 'button';
        unbindBtn.className = 'qb-btn is-sm';
        unbindBtn.textContent = '解除绑定';
        unbindBtn.addEventListener('click', () => { void unbindPeer(peerKey); });
        row.append(info, unbindBtn);
        bWrap.append(row);
      }
      govCard.append(bWrap);
    }

    const saveRow = document.createElement('div');
    saveRow.className = 'qb-controls is-separated';
    const cmdHint = document.createElement('span');
    cmdHint.className = 'qb-hint';
    cmdHint.textContent = '提示：在 QQ / TIM 内发送 /帮助、/角色、/切换 Claude 即可随时切换对话角色。';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'qb-btn is-primary';
    saveBtn.textContent = state.saving ? '保存中…' : '保存通道配置';
    saveBtn.disabled = state.saving;
    saveBtn.addEventListener('click', () => { void saveConfig(); });
    liveRefs.tabSaveBtn = saveBtn;
    saveRow.append(cmdHint, saveBtn);
    govCard.append(saveRow);
    frag.append(govCard);

    // Card 2: 模拟入站调试台
    const simCard = document.createElement('div');
    simCard.className = 'qb-card';
    const simHead = document.createElement('div');
    simHead.className = 'qb-card-head';
    const simTitle = document.createElement('span');
    simTitle.className = 'qb-title';
    simTitle.append(createIcon('pulse'), document.createTextNode('模拟 QQ / TIM 入站调试台'));
    const simSub = document.createElement('span');
    simSub.className = 'qb-badge is-idle';
    simSub.textContent = '免协议端自测';
    simHead.append(simTitle, simSub);
    simCard.append(simHead);

    const simGrid = document.createElement('div');
    simGrid.className = 'qb-form-grid';

    const sceneSeg = document.createElement('div');
    sceneSeg.className = 'qb-seg';
    for (const [val, label] of [['private', '好友私聊'], ['group', 'QQ 群聊']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `qb-seg-btn${state.sim.scene === val ? ' is-active' : ''}`;
      b.textContent = label;
      b.addEventListener('click', () => {
        state.sim.scene = val;
        render();
      });
      sceneSeg.append(b);
    }

    const simUid = document.createElement('input');
    simUid.type = 'text';
    simUid.className = 'qb-input is-mono';
    simUid.value = state.sim.userId;
    simUid.placeholder = '100001';
    simUid.addEventListener('input', () => { state.sim.userId = simUid.value; });

    simGrid.append(
      makeField('模拟场景', sceneSeg),
      makeField('模拟发送者 QQ 号', simUid),
    );

    if (state.sim.scene === 'group') {
      const simGid = document.createElement('input');
      simGid.type = 'text';
      simGid.className = 'qb-input is-mono';
      simGid.value = state.sim.groupId;
      simGid.placeholder = '888001';
      simGid.addEventListener('input', () => { state.sim.groupId = simGid.value; });
      const atBox = document.createElement('div');
      atBox.className = 'qb-field';
      atBox.style.justifyContent = 'flex-end';
      atBox.append(makeToggle('模拟 @了机器人', state.sim.isAt, (v) => { state.sim.isAt = v; }));
      simGrid.append(makeField('模拟群号', simGid), atBox);
    }

    const chipsBox = document.createElement('div');
    chipsBox.className = 'qb-chips';
    for (const item of QUICK_SIM_CMDS) {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'qb-chip';
      c.textContent = item.label;
      c.disabled = state.simulating;
      c.addEventListener('click', () => { void runSimulation(item.text); });
      chipsBox.append(c);
    }
    simGrid.append(makeField('快捷斜杠指令（点击即测）', chipsBox, { full: true }));

    const msgRow = document.createElement('div');
    msgRow.className = 'qb-input-row';
    const simMsgInp = document.createElement('input');
    simMsgInp.type = 'text';
    simMsgInp.className = 'qb-input';
    simMsgInp.value = state.sim.text;
    simMsgInp.placeholder = '输入模拟的 QQ / TIM 消息，例如：你好，帮我记住明天上午九点开会';
    simMsgInp.addEventListener('input', () => { state.sim.text = simMsgInp.value; });
    simMsgInp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        void runSimulation();
      }
    });
    const sendSimBtn = document.createElement('button');
    sendSimBtn.type = 'button';
    sendSimBtn.className = 'qb-btn is-primary';
    sendSimBtn.textContent = state.simulating ? '回复中…' : '模拟发送';
    sendSimBtn.disabled = state.simulating;
    sendSimBtn.addEventListener('click', () => { void runSimulation(); });
    msgRow.append(simMsgInp, sendSimBtn);
    simGrid.append(makeField('消息内容', msgRow, { full: true }));

    const bypassWrap = document.createElement('div');
    bypassWrap.className = 'qb-field is-full';
    bypassWrap.append(
      makeToggle('调试时临时跳过白名单限制（关闭后可验证白名单拦截与监听页一键加白）', state.sim.bypassWhitelist, (v) => {
        state.sim.bypassWhitelist = v;
      }),
    );
    simGrid.append(bypassWrap);
    simCard.append(simGrid);

    if (state.sim.error) {
      const errP = document.createElement('div');
      errP.className = 'qb-notice is-err';
      errP.textContent = state.sim.error;
      simCard.append(errP);
    }

    if (state.sim.lastResult) {
      const r = state.sim.lastResult;
      const outBox = document.createElement('div');
      outBox.className = 'qb-sim-output';
      const metaRow = document.createElement('div');
      metaRow.className = 'qb-sim-meta';
      const metaLeft = document.createElement('span');
      if (r.handled) {
        metaLeft.textContent = r.isCommand
          ? `指令已执行 · 当前角色：${r.botName || r.botId || '未指定'}`
          : `已回复 · 角色：${r.botName || r.botId} · 共 ${Array.isArray(r.chunks) ? r.chunks.length : 1} 段`;
      } else {
        metaLeft.textContent = `未触发回复：${IGNORE_REASON_LABELS[r.ignoredReason] || r.ignoredReason || '已忽略'}`;
      }
      metaRow.append(metaLeft);

      if (r.handled && !r.isCommand && r.botId && state.draft.syncToChat) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'qb-btn is-sm';
        jumpBtn.append(document.createTextNode('前往 Chat 查看'), createIcon('external'));
        jumpBtn.title = `切换到「${r.botName || r.botId}」查看桌面端同步记录`;
        jumpBtn.addEventListener('click', () => {
          onCloseSettings?.();
          window.dispatchEvent(new CustomEvent('dimension:open-chat-bot', { detail: { botId: r.botId } }));
        });
        metaRow.append(jumpBtn);
      }
      outBox.append(metaRow);

      if (r.handled) {
        const chunks = Array.isArray(r.chunks) && r.chunks.length ? r.chunks : [r.replyText || ''];
        for (const chunk of chunks) {
          const bub = document.createElement('div');
          bub.className = 'qb-sim-bubble';
          bub.textContent = chunk;
          outBox.append(bub);
        }
      }
      simCard.append(outBox);
    }
    frag.append(simCard);

    // Card 3: 底层原始系统日志
    const logCard = document.createElement('div');
    logCard.className = 'qb-card';
    const lHead = document.createElement('div');
    lHead.className = 'qb-card-head';
    const lTitle = document.createElement('span');
    lTitle.className = 'qb-title';
    lTitle.textContent = '底层中继运行日志';

    const logBtns = document.createElement('div');
    logBtns.className = 'qb-btn-group';
    const copyLogBtn = document.createElement('button');
    copyLogBtn.type = 'button';
    copyLogBtn.className = 'qb-btn is-sm';
    copyLogBtn.append(createIcon('copy'), document.createTextNode('复制日志'));
    copyLogBtn.addEventListener('click', () => {
      const logs = Array.isArray(state.status?.logs) ? state.status.logs : [];
      const txt = logs.map((l) => `[${l.time || ''}] [${l.level || 'info'}] ${l.text || ''}`).join('\n');
      navigator.clipboard?.writeText(txt).catch(() => {});
      copyLogBtn.textContent = '已复制';
      setTimeout(() => {
        copyLogBtn.innerHTML = '';
        copyLogBtn.append(createIcon('copy'), document.createTextNode('复制日志'));
      }, 1400);
    });
    const refreshLogBtn = document.createElement('button');
    refreshLogBtn.type = 'button';
    refreshLogBtn.className = 'qb-btn is-sm';
    refreshLogBtn.append(createIcon('refresh'), document.createTextNode('刷新'));
    refreshLogBtn.addEventListener('click', () => { void refreshLiveOnly(); });
    logBtns.append(copyLogBtn, refreshLogBtn);

    lHead.append(lTitle, logBtns);
    logCard.append(lHead);

    const logsBox = document.createElement('div');
    logsBox.className = 'qb-logs';
    liveRefs.logsBox = logsBox;
    logCard.append(logsBox);
    frag.append(logCard);

    return frag;
  };

  const render = () => {
    for (const k of Object.keys(liveRefs)) delete liveRefs[k];
    root.innerHTML = '';
    root.append(buildHero(), buildTabs());

    if (state.activeTab === 'connect') {
      root.append(buildConnectTab());
    } else if (state.activeTab === 'monitor') {
      root.append(buildMonitorTab());
    } else if (state.activeTab === 'scan') {
      root.append(buildScanTab());
    } else {
      root.append(buildGovernanceTab());
    }

    paintLiveRegion();
  };

  const load = async (forceRefreshDraft = false) => {
    if (state.loading) return;
    state.loading = true;
    try {
      const data = await api('/api/dimension/qq-bridge/status');
      if (data && data.ok) {
        state.status = data;
        if (!state.loaded || forceRefreshDraft) {
          syncDraftFromConfig(data.config);
          state.loaded = true;
        }
        if (data.running) ensureStatusPolling();
        else if (statusPollTimer) {
          clearInterval(statusPollTimer);
          statusPollTimer = null;
        }
      }
    } catch (err) {
      setNotice(err?.message || '读取 QQ / TIM 通道状态失败', 'err');
    } finally {
      state.loading = false;
      render();
      if (state.activeTab === 'monitor') {
        void loadMonitorMessages(true);
        ensureMonitorPolling();
      } else if (state.activeTab === 'scan' && !state.napcat.scannedOnce) {
        void runNapcatScan(true);
      }
    }
  };

  // 确保 escapeHtml 保留可供未来扩展使用且满足安全审校
  void escapeHtml;

  render();
  return { load, pausePolling };
}
