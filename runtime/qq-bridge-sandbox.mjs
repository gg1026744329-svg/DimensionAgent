#!/usr/bin/env node
// DimensionAgent 跨平台 QQ / TIM 协议中继（Windows 原生直连 + WSL2 隔离沙盒双兼容）
// 零外部 npm 依赖，仅使用 Node 内置模块，通过 stdin/stdout JSON-Lines 与 C++ 宿主通信。
//
// 支持协议模式：
//   1. onebot_ws          - OneBot v11 正向 WebSocket 客户端（规范 RFC 6455，支持 ws/wss、自定义鉴权头与分片帧重组）
//   2. onebot_reverse_ws  - OneBot v11 反向 WebSocket 服务端（规范 RFC 6455，支持双向鉴权与分片帧重组）
//   3. qq_official        - 腾讯官方 QQ 机器人 OpenAPI v2（WebSocket Gateway 与 Webhook Ed25519 验签）
//   4. webhook            - 通用被动 Webhook 中继（支持可选出站 webhookReplyUrl 回调）

import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const IS_WIN32 = process.platform === 'win32';
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

const RETCODE_UNSUPPORTED_ACTION = 1404;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 12_000;
const VOICE_TRANSCRIPT_TIMEOUT_MS = 30_000;
const DEFAULT_API_TIMEOUT_MS = 10_000;
const PLACEHOLDER_NICKNAME = 'QQ用户';

// =========================================================================
// QQ face segment ID -> 中文名称协议兼容表（完整 275 项，源自 qface-map.ts）
// =========================================================================
const QFACE_NAMES = Object.freeze({
  '0': '惊讶', '1': '撇嘴', '2': '色', '3': '发呆', '4': '得意',
  '5': '流泪', '6': '害羞', '7': '闭嘴', '8': '睡', '9': '大哭',
  '10': '尴尬', '11': '发怒', '12': '调皮', '13': '呲牙', '14': '微笑',
  '15': '难过', '16': '酷', '18': '抓狂', '19': '吐', '20': '偷笑',
  '21': '可爱', '22': '白眼', '23': '傲慢', '24': '饥饿', '25': '困',
  '26': '惊恐', '27': '流汗', '28': '憨笑', '29': '悠闲', '30': '奋斗',
  '31': '咒骂', '32': '疑问', '33': '嘘', '34': '晕', '35': '折磨',
  '36': '衰', '37': '骷髅', '38': '敲打', '39': '再见', '41': '发抖',
  '42': '爱情', '43': '跳跳', '46': '猪头', '49': '拥抱', '53': '蛋糕',
  '54': '闪电', '55': '炸弹', '56': '刀', '57': '足球', '59': '便便',
  '60': '咖啡', '61': '饭', '63': '玫瑰', '64': '凋谢', '66': '爱心',
  '67': '心碎', '69': '礼物', '74': '太阳', '75': '月亮', '76': '赞',
  '77': '踩', '78': '握手', '79': '胜利', '85': '飞吻', '86': '怄火',
  '89': '西瓜', '96': '冷汗', '97': '擦汗', '98': '抠鼻', '99': '鼓掌',
  '100': '糗大了', '101': '坏笑', '102': '左哼哼', '103': '右哼哼', '104': '哈欠',
  '105': '鄙视', '106': '委屈', '107': '快哭了', '108': '阴险', '109': '左亲亲',
  '110': '吓', '111': '可怜', '112': '菜刀', '113': '啤酒', '114': '篮球',
  '115': '乒乓', '116': '示爱', '117': '瓢虫', '118': '抱拳', '119': '勾引',
  '120': '拳头', '121': '差劲', '122': '爱你', '123': 'NO', '124': 'OK',
  '125': '转圈', '126': '磕头', '127': '回头', '128': '跳绳', '129': '挥手',
  '130': '激动', '131': '街舞', '132': '献吻', '133': '左太极', '134': '右太极',
  '136': '双喜', '137': '鞭炮', '138': '灯笼', '140': 'K歌', '144': '喝彩',
  '145': '祈祷', '146': '爆筋', '147': '棒棒糖', '148': '喝奶', '151': '飞机',
  '158': '钞票', '168': '药', '169': '手枪', '171': '茶', '172': '眨眼睛',
  '173': '泪奔', '174': '无奈', '175': '卖萌', '176': '小纠结', '177': '喷血',
  '178': '斜眼笑', '179': 'doge', '180': '惊喜', '181': '骚扰', '182': '笑哭',
  '183': '我最美', '184': '河蟹', '185': '羊驼', '187': '幽灵', '188': '蛋',
  '190': '菊花', '192': '红包', '193': '大笑', '194': '不开心', '197': '冷漠',
  '198': '呃', '199': '好棒', '200': '拜托', '201': '点赞', '202': '无聊',
  '203': '托脸', '204': '吃', '205': '送花', '206': '害怕', '207': '花痴',
  '208': '小样儿', '210': '飙泪', '211': '我不看', '212': '托腮', '214': '啵啵',
  '215': '糊脸', '216': '拍头', '217': '扯一扯', '218': '舔一舔', '219': '蹭一蹭',
  '220': '拽炸天', '221': '顶呱呱', '222': '抱抱', '223': '暴击', '224': '开枪',
  '225': '撩一撩', '226': '拍桌', '227': '拍手', '228': '恭喜', '229': '干杯',
  '230': '嘲讽', '231': '哼', '232': '佛系', '233': '掐一掐', '234': '惊呆',
  '235': '颤抖', '236': '啃头', '237': '偷看', '238': '扇脸', '239': '原谅',
  '240': '喷脸', '241': '生日快乐', '242': '头撞击', '243': '甩头', '244': '扔狗',
  '245': '加油必胜', '246': '加油抱抱', '247': '口罩护体', '260': '搬砖中', '261': '忙到飞起',
  '262': '脑阔疼', '263': '沧桑', '264': '捂脸', '265': '辣眼睛', '266': '哦哟',
  '267': '头秃', '268': '问号脸', '269': '暗中观察', '270': 'emm', '271': '吃瓜',
  '272': '呵呵哒', '273': '我酸了', '274': '太南了', '276': '辣椒酱', '277': '汪汪',
  '278': '汗', '279': '打脸', '280': '击掌', '281': '无眼笑', '282': '敬礼',
  '283': '狂笑', '284': '面无表情', '285': '摸鱼', '286': '魔鬼笑', '287': '哦',
  '288': '请', '289': '睁眼', '290': '敲开心', '291': '震惊', '292': '让我康康',
  '293': '摸锦鲤', '294': '期待', '295': '拿到红包', '296': '真好', '297': '拜谢',
  '298': '元宝', '299': '牛啊', '300': '胖三斤', '301': '好闪', '302': '左拜年',
  '303': '右拜年', '304': '红包包', '305': '右亲亲', '306': '牛气冲天', '307': '喵喵',
  '308': '求红包', '309': '谢红包', '310': '新年烟花', '311': '打call', '312': '变形',
  '313': '嗑到了', '314': '仔细分析', '315': '加油', '316': '我没事', '317': '菜狗',
  '318': '崇拜', '319': '比心', '320': '庆祝', '321': '老色痞', '322': '拒绝',
  '323': '嫌弃', '324': '吃糖', '325': '惊吓', '326': '生气', '327': '加一',
  '328': '错号', '329': '对号', '330': '完成', '331': '明白', '332': '举牌牌',
  '333': '烟花', '334': '虎虎生威', '336': '豹富', '337': '花朵脸', '338': '我想开了',
  '339': '舔屏', '340': '热化了', '341': '打招呼', '342': '酸Q', '343': '我方了',
  '344': '大怨种', '345': '红包多多', '346': '你真棒棒', '347': '大展宏兔', '348': '福萝卜',
});

// =========================================================================
// 跨平台网络地址探测
// =========================================================================
function detectSandboxIpv4() {
  try {
    const ifaces = os.networkInterfaces();
    for (const [name, list] of Object.entries(ifaces)) {
      if (name === 'lo' || !Array.isArray(list)) continue;
      for (const info of list) {
        if (info && info.family === 'IPv4' && !info.internal && info.address) {
          return info.address;
        }
      }
    }
  } catch {}
  return '127.0.0.1';
}

function detectHostGatewayIpv4() {
  // Windows 原生直连下跳过 Linux /proc/net/route 探测
  if (IS_WIN32) return '';
  try {
    const raw = fs.readFileSync('/proc/net/route', 'utf8');
    for (const line of raw.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 3 && cols[1] === '00000000' && /^[0-9A-Fa-f]{8}$/.test(cols[2])) {
        const hex = cols[2];
        const parts = [6, 4, 2, 0].map((i) => parseInt(hex.slice(i, i + 2), 16));
        const ip = parts.join('.');
        if (ip !== '0.0.0.0') return ip;
      }
    }
  } catch {}
  return '';
}

const SANDBOX_IPV4 = detectSandboxIpv4();
const HOST_GATEWAY_IPV4 = detectHostGatewayIpv4();
const DISPLAY_LISTEN_HOST = IS_WIN32 ? '127.0.0.1' : SANDBOX_IPV4;

// =========================================================================
// 全局运行态与宿主 JSON-Lines 协议输出
// =========================================================================
let config = null;
let stopRequested = false;
let activeCleanup = null;
let activeDirectReply = null; // 无缓存 reqId 时的兜底出站通道
let activeUpdateConfig = null; // 仅非传输字段变更时的原地热更新回调
let configChain = Promise.resolve();
const replyHandlers = new Map(); // reqId -> { fn, createdAt }
const sentReqLedger = new Map(); // reqId -> { ts, receipt }（短时防重发去重表）
let seqCounter = 0;

const runtimeState = {
  state: 'starting',
  connected: false,
  detail: '',
  selfId: '',
  selfName: '',
  vendorHint: '',
  heartbeatOk: false,
  lastHeartbeatAt: '',
  lastRttMs: -1,
  receiptOkCount: 0,
  receiptFailCount: 0,
};

function emit(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + '\n');
  } catch {}
}

function log(level, text) {
  emit({ ev: 'log', level, text: String(text || '') });
}

function formatLocalTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function emitStatus(patch = {}) {
  if (patch.state !== undefined) runtimeState.state = String(patch.state);
  if (patch.connected !== undefined) runtimeState.connected = Boolean(patch.connected);
  if (patch.detail !== undefined) runtimeState.detail = String(patch.detail || '');
  if (patch.selfId !== undefined) runtimeState.selfId = String(patch.selfId || '');
  if (patch.selfName !== undefined) runtimeState.selfName = String(patch.selfName || '');
  if (patch.vendorHint !== undefined) runtimeState.vendorHint = String(patch.vendorHint || '');
  if (patch.heartbeatOk !== undefined) runtimeState.heartbeatOk = Boolean(patch.heartbeatOk);
  if (patch.lastHeartbeatAt !== undefined) runtimeState.lastHeartbeatAt = String(patch.lastHeartbeatAt || '');
  if (patch.lastRttMs !== undefined) runtimeState.lastRttMs = Number(patch.lastRttMs);
  if (patch.receiptOkCount !== undefined) runtimeState.receiptOkCount = Number(patch.receiptOkCount) || 0;
  if (patch.receiptFailCount !== undefined) runtimeState.receiptFailCount = Number(patch.receiptFailCount) || 0;

  const out = {
    ev: 'status',
    state: runtimeState.state,
    connected: runtimeState.connected,
    detail: runtimeState.detail,
    receiptOkCount: runtimeState.receiptOkCount,
    receiptFailCount: runtimeState.receiptFailCount,
    heartbeatOk: runtimeState.heartbeatOk,
  };
  if (runtimeState.selfId) out.selfId = runtimeState.selfId;
  if (runtimeState.selfName) out.selfName = runtimeState.selfName;
  if (runtimeState.vendorHint) out.vendorHint = runtimeState.vendorHint;
  if (runtimeState.lastHeartbeatAt) out.lastHeartbeatAt = runtimeState.lastHeartbeatAt;
  if (Number.isFinite(runtimeState.lastRttMs) && runtimeState.lastRttMs >= 0) {
    out.lastRttMs = Math.round(runtimeState.lastRttMs);
  }
  emit(out);
}

function setStatus(state, connected, detail = '', extra = {}) {
  emitStatus({ state, connected, detail, ...extra });
}

function emitDelivery(receipt) {
  const payload = {
    ev: 'delivery',
    reqId: String(receipt.reqId || ''),
    ok: Boolean(receipt.ok),
    retcode: Number.isFinite(Number(receipt.retcode)) ? Number(receipt.retcode) : (receipt.ok ? 0 : -1),
    status: String(receipt.status || (receipt.ok ? 'ok' : 'failed')),
    chunksSent: Number(receipt.chunksSent) || 0,
  };
  if (receipt.messageId) payload.messageId = String(receipt.messageId);
  if (receipt.error) payload.error = String(receipt.error);
  emit(payload);
}

function emitNotice(notice) {
  const payload = {
    ev: 'notice',
    scene: notice.scene === 'private' ? 'private' : 'group',
    noticeType: String(notice.noticeType || 'unknown'),
    summary: String(notice.summary || ''),
  };
  if (notice.groupId) payload.groupId = String(notice.groupId);
  if (notice.userId) payload.userId = String(notice.userId);
  emit(payload);
}

function nextReqId(prefix = 'qq') {
  seqCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${seqCounter}`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function toOneBotId(raw) {
  const s = String(raw ?? '').trim();
  if (/^\d{1,15}$/.test(s)) return Number(s);
  return s;
}

function clampInt(val, def, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function parseHeartbeatIntervalMs(cfg) {
  if (cfg?.heartbeatIntervalMs === 0 || cfg?.heartbeatIntervalMs === '0') return 0;
  return clampInt(cfg?.heartbeatIntervalMs, 15_000, 5_000, 120_000);
}

function parseHeartbeatTimeoutMs(cfg) {
  return clampInt(cfg?.heartbeatTimeoutMs, 20_000, 8_000, 180_000);
}

function redactWsUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.searchParams.has('access_token')) {
      u.searchParams.set('access_token', '***');
    }
    return u.toString();
  } catch {
    return String(urlStr || '').replace(/access_token=[^&]+/gi, 'access_token=***');
  }
}

function recordSentReceipt(reqId, receipt) {
  if (!reqId) return;
  const now = Date.now();
  sentReqLedger.set(reqId, { ts: now, receipt });
  if (sentReqLedger.size > 400) {
    const cutoff = now - 300_000;
    for (const [k, v] of sentReqLedger) {
      if (v.ts < cutoff || sentReqLedger.size > 300) sentReqLedger.delete(k);
    }
  }
}

function isDuplicateSentReq(reqId) {
  if (!reqId) return null;
  const entry = sentReqLedger.get(reqId);
  if (!entry) return null;
  if (Date.now() - entry.ts > 300_000) {
    sentReqLedger.delete(reqId);
    return null;
  }
  return entry;
}

// =========================================================================
// 零依赖规范 RFC 6455 双向 WebSocket 引擎（支持 ws/wss、自定义 Header、分片重组与控制帧）
// =========================================================================
function encodeWsFrame(opcode, payloadBuf, { mask = false, fin = true } = {}) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen = 4;
  else if (len >= 65536) headerLen = 10;

  const maskBit = mask ? 0x80 : 0x00;
  const header = Buffer.alloc(headerLen + (mask ? 4 : 0));
  header[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  if (len < 126) {
    header[1] = maskBit | len;
  } else if (len < 65536) {
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  if (!mask) {
    return len === 0 ? header : Buffer.concat([header, payload]);
  }
  const maskKey = crypto.randomBytes(4);
  maskKey.copy(header, headerLen);
  const maskedPayload = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    maskedPayload[i] = payload[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskedPayload]);
}

function buildClosePayload(code, reason = '') {
  const validCode = Number.isInteger(code) && code >= 1000 && code <= 4999 ? code : 1000;
  const reasonBuf = reason ? Buffer.from(String(reason).slice(0, 120), 'utf8') : Buffer.alloc(0);
  const out = Buffer.alloc(2 + reasonBuf.length);
  out.writeUInt16BE(validCode, 0);
  if (reasonBuf.length) reasonBuf.copy(out, 2);
  return out;
}

function attachRfc6455Socket(socket, opts = {}) {
  const isClient = Boolean(opts.isClient);
  const maxFrameBytes = opts.maxFrameBytes || 16 * 1024 * 1024;
  const maxMessageBytes = opts.maxMessageBytes || 32 * 1024 * 1024;
  const onText = typeof opts.onText === 'function' ? opts.onText : () => {};
  const onPing = typeof opts.onPing === 'function' ? opts.onPing : () => {};
  const onPong = typeof opts.onPong === 'function' ? opts.onPong : () => {};
  const onClose = typeof opts.onClose === 'function' ? opts.onClose : () => {};
  const onError = typeof opts.onError === 'function' ? opts.onError : () => {};

  let buf = opts.initialData && opts.initialData.length ? Buffer.from(opts.initialData) : Buffer.alloc(0);
  let alive = true;
  let closeSent = false;
  let closeNotified = false;
  let lastCloseCode = 1006;
  let lastCloseReason = '';

  // RFC 6455 分片帧重组状态（支持 FIN=0 + opcode=0x0 任意多段重组，且允许控制帧穿插）
  let fragOpcode = 0;
  let fragChunks = [];
  let fragBytes = 0;

  const notifyClose = (code, reason) => {
    if (closeNotified) return;
    closeNotified = true;
    alive = false;
    fragOpcode = 0;
    fragChunks = [];
    fragBytes = 0;
    buf = Buffer.alloc(0);
    onClose(code, reason);
  };

  const writeRaw = (frame) => {
    if (!alive || socket.destroyed) return false;
    try {
      socket.write(frame);
      return true;
    } catch (err) {
      onError(err);
      return false;
    }
  };

  const sendText = (text) => {
    return writeRaw(encodeWsFrame(0x1, Buffer.from(String(text), 'utf8'), { mask: isClient, fin: true }));
  };

  const sendPing = (payloadBuf = Buffer.alloc(0)) => {
    return writeRaw(encodeWsFrame(0x9, payloadBuf, { mask: isClient, fin: true }));
  };

  const sendPong = (payloadBuf = Buffer.alloc(0)) => {
    return writeRaw(encodeWsFrame(0xA, payloadBuf, { mask: isClient, fin: true }));
  };

  const close = (code = 1000, reason = '') => {
    if (!alive) return;
    lastCloseCode = code;
    lastCloseReason = String(reason || '');
    if (!closeSent && !socket.destroyed) {
      closeSent = true;
      try {
        socket.write(encodeWsFrame(0x8, buildClosePayload(code, reason), { mask: isClient, fin: true }));
      } catch {}
    }
    alive = false;
    try { socket.end(); } catch {}
    notifyClose(lastCloseCode, lastCloseReason);
  };

  const terminate = () => {
    alive = false;
    try { socket.destroy(); } catch {}
    notifyClose(lastCloseCode, lastCloseReason || 'terminated');
  };

  const processBuffer = () => {
    while (alive && buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        const bigLen = buf.readBigUInt64BE(2);
        if (bigLen > BigInt(maxFrameBytes)) {
          close(1009, 'frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > maxFrameBytes) {
        close(1009, 'frame too large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (buf.length < totalLen) return;

      let payload = buf.subarray(offset + maskLen, totalLen);
      if (masked) {
        const maskKey = buf.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ maskKey[i & 3];
        }
        payload = unmasked;
      } else {
        // 拷贝出独立切片，避免后续消费后保留大缓冲区引用
        payload = Buffer.from(payload);
      }

      buf = totalLen === buf.length ? Buffer.alloc(0) : buf.subarray(totalLen);

      // 控制帧（RFC 6455 规定控制帧可穿插于分片消息之间，不破坏 fragChunks）
      if (opcode === 0x8) {
        let code = 1005;
        let reason = '';
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString('utf8');
        }
        lastCloseCode = code;
        lastCloseReason = reason;
        if (!closeSent && !socket.destroyed) {
          closeSent = true;
          try {
            socket.write(encodeWsFrame(0x8, buildClosePayload(code === 1005 ? 1000 : code), { mask: isClient, fin: true }));
          } catch {}
        }
        try { socket.end(); } catch {}
        notifyClose(code, reason);
        return;
      }
      if (opcode === 0x9) {
        sendPong(payload);
        onPing(payload);
        continue;
      }
      if (opcode === 0xA) {
        onPong(payload);
        continue;
      }

      // 数据帧（0x1 文本 / 0x2 二进制 / 0x0 分片续传）
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          // 完整单帧消息（若此前有残片则丢弃旧残片）
          fragOpcode = 0;
          fragChunks = [];
          fragBytes = 0;
          try {
            onText(payload.toString('utf8'));
          } catch (err) {
            onError(err);
          }
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragBytes = payload.length;
          if (fragBytes > maxMessageBytes) {
            close(1009, 'message too large');
            return;
          }
        }
      } else if (opcode === 0x0) {
        if (!fragOpcode) {
          // 无对应起始帧的孤立续传帧，安全忽略
          continue;
        }
        fragChunks.push(payload);
        fragBytes += payload.length;
        if (fragBytes > maxMessageBytes) {
          close(1009, 'message too large');
          return;
        }
        if (fin) {
          const full = Buffer.concat(fragChunks, fragBytes);
          fragOpcode = 0;
          fragChunks = [];
          fragBytes = 0;
          try {
            onText(full.toString('utf8'));
          } catch (err) {
            onError(err);
          }
        }
      }
    }
  };

  socket.on('data', (chunk) => {
    if (!alive) return;
    buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);
    processBuffer();
  });

  socket.on('close', () => {
    notifyClose(lastCloseCode, lastCloseReason);
  });

  socket.on('error', (err) => {
    onError(err);
    notifyClose(1006, err?.message || 'socket error');
  });

  return {
    sendText,
    sendPing,
    sendPong,
    close,
    terminate,
    isOpen: () => alive && !socket.destroyed,
    _flushInitialData: () => {
      if (alive && buf.length > 0) processBuffer();
    },
  };
}

function connectRfc6455Client(urlStr, opts = {}) {
  const onOpen = typeof opts.onOpen === 'function' ? opts.onOpen : () => {};
  const onText = typeof opts.onText === 'function' ? opts.onText : () => {};
  const onPing = typeof opts.onPing === 'function' ? opts.onPing : () => {};
  const onPong = typeof opts.onPong === 'function' ? opts.onPong : () => {};
  const onClose = typeof opts.onClose === 'function' ? opts.onClose : () => {};
  const onError = typeof opts.onError === 'function' ? opts.onError : () => {};
  const timeoutMs = opts.timeoutMs || 12_000;

  let u;
  try {
    u = new URL(urlStr);
  } catch (err) {
    throw new Error(`无效 WebSocket URL: ${urlStr}`);
  }
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
    throw new Error(`不支持的 WebSocket 协议: ${u.protocol}`);
  }

  const isSecure = u.protocol === 'wss:';
  const mod = isSecure ? https : http;
  const wsKey = crypto.randomBytes(16).toString('base64');
  const expectedAccept = crypto.createHash('sha1').update(wsKey + WS_MAGIC).digest('base64');

  const reqHeaders = {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': wsKey,
  };
  if (opts.headers && typeof opts.headers === 'object') {
    for (const [k, v] of Object.entries(opts.headers)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        reqHeaders[k] = String(v);
      }
    }
  }

  let upgraded = false;
  let closed = false;
  let peer = null;
  let handshakeTimer = null;

  const finishClosed = (code, reason) => {
    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }
    if (closed) return;
    closed = true;
    onClose(code, reason);
  };

  const req = mod.request({
    protocol: isSecure ? 'https:' : 'http:',
    hostname: u.hostname,
    port: u.port ? Number(u.port) : (isSecure ? 443 : 80),
    path: `${u.pathname || '/'}${u.search || ''}`,
    method: 'GET',
    headers: reqHeaders,
    agent: false,
  });

  handshakeTimer = setTimeout(() => {
    if (upgraded || closed) return;
    const err = new Error(`WebSocket 握手超时 (${timeoutMs}ms)`);
    onError(err);
    try { req.destroy(err); } catch {}
    finishClosed(1006, err.message);
  }, timeoutMs);

  req.on('upgrade', (res, socket, head) => {
    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }
    if (closed) {
      try { socket.destroy(); } catch {}
      return;
    }
    const accept = String(res.headers['sec-websocket-accept'] || '');
    if (accept !== expectedAccept) {
      const err = new Error('WebSocket 握手失败：Sec-WebSocket-Accept 校验不匹配');
      onError(err);
      try { socket.destroy(); } catch {}
      finishClosed(1002, err.message);
      return;
    }
    upgraded = true;
    try {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 15_000);
    } catch {}

    peer = attachRfc6455Socket(socket, {
      isClient: true,
      initialData: head,
      onText,
      onPing,
      onPong,
      onClose: (code, reason) => finishClosed(code, reason),
      onError,
    });
    onOpen(peer, res);
    peer._flushInitialData();
  });

  req.on('response', (res) => {
    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }
    let body = '';
    res.on('data', (chunk) => {
      if (body.length < 256) body += chunk.toString('utf8');
    });
    res.on('end', () => {
      const detail = `HTTP ${res.statusCode || 0} ${res.statusMessage || ''}${body.trim() ? ` - ${body.trim().slice(0, 120)}` : ''}`.trim();
      const err = new Error(`WebSocket 握手被拒绝：${detail}`);
      onError(err);
      finishClosed(1006, detail);
    });
    res.on('error', () => {
      finishClosed(1006, `HTTP ${res.statusCode || 0}`);
    });
  });

  req.on('error', (err) => {
    if (upgraded) return;
    onError(err);
    finishClosed(1006, err?.message || 'connection error');
  });

  req.end();

  return {
    sendText: (text) => (peer ? peer.sendText(text) : false),
    sendPing: (buf) => (peer ? peer.sendPing(buf) : false),
    close: (code = 1000, reason = '') => {
      if (peer) {
        peer.close(code, reason);
      } else {
        closed = true;
        if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
        try { req.destroy(); } catch {}
      }
    },
    terminate: () => {
      if (peer) {
        peer.terminate();
      } else {
        closed = true;
        if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
        try { req.destroy(); } catch {}
      }
    },
    isOpen: () => Boolean(peer && peer.isOpen()),
  };
}

// =========================================================================
// OneBot v11 消息段、CQ 码、JSON 卡片、图片下载与富媒体辅助工具
// =========================================================================
function unescapeCq(str) {
  return String(str || '')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#44;/g, ',')
    .replace(/&amp;/g, '&');
}

function parseCqStringToSegments(rawStr) {
  const raw = String(rawStr || '');
  const segments = [];
  const regex = /\[CQ:([a-zA-Z0-9_-]+)(?:,([^\]]*))?\]/g;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const txt = unescapeCq(raw.slice(lastIndex, match.index));
      if (txt) segments.push({ type: 'text', data: { text: txt } });
    }
    const type = match[1];
    const data = {};
    if (match[2]) {
      for (const pair of match[2].split(',')) {
        const eq = pair.indexOf('=');
        if (eq > 0) {
          const k = pair.slice(0, eq).trim();
          const v = unescapeCq(pair.slice(eq + 1));
          if (k) data[k] = v;
        }
      }
    }
    segments.push({ type, data });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < raw.length) {
    const tail = unescapeCq(raw.slice(lastIndex));
    if (tail) segments.push({ type: 'text', data: { text: tail } });
  }
  return segments;
}

function extractSegmentsFromPayload(payload) {
  if (Array.isArray(payload?.message)) {
    return payload.message.filter((seg) => seg && typeof seg === 'object');
  }
  const raw = payload?.message ?? payload?.raw_message ?? '';
  if (typeof raw === 'string' && raw) {
    return parseCqStringToSegments(raw);
  }
  return [];
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

// 移植自 normalize.ts：解析小程序 meta.detail_1 或普通分享 meta.news 与封面 previewUrl
function parseJsonCard(data) {
  const raw = data?.data;
  if (typeof raw !== 'string' || !raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const prompt = nonEmptyString(parsed.prompt);
  const pickLink = (v) => {
    const s = nonEmptyString(v);
    return s && /^https?:\/\/\S+$/.test(s) ? s : undefined;
  };

  let sourceName;
  let title;
  let targetUrl;
  let previewUrl;
  const meta = parsed.meta;
  if (meta && typeof meta === 'object') {
    const detail = meta.detail_1;
    const news = meta.news;
    if (detail && typeof detail === 'object') {
      sourceName = nonEmptyString(detail.title);
      title = nonEmptyString(detail.desc);
      targetUrl = pickLink(detail.qqdocurl);
    } else if (news && typeof news === 'object') {
      sourceName = nonEmptyString(news.tag);
      title = nonEmptyString(news.title);
      targetUrl = pickLink(news.jumpUrl);
    }
    for (const v of Object.values(meta)) {
      if (v && typeof v === 'object') {
        const preview = nonEmptyString(v.preview);
        if (preview) {
          previewUrl = preview.startsWith('//') ? `https:${preview}` : preview;
          break;
        }
      }
    }
  }
  return { prompt, sourceName, title, targetUrl, previewUrl };
}

function renderJsonCardText(info) {
  if (!info.sourceName && !info.title && !info.targetUrl) {
    return info.prompt ? `[分享:${info.prompt}]` : '[json]';
  }
  const fields = [];
  if (info.sourceName) fields.push(`来源:${info.sourceName}`);
  if (info.title) fields.push(`标题:${info.title}`);
  else if (info.prompt) fields.push(info.prompt);
  if (info.targetUrl) fields.push(`链接:${info.targetUrl}`);
  return `[分享 ${fields.join(' ')}]`;
}

function joinParts(parts) {
  let out = '';
  let prevToken = false;
  for (const p of parts) {
    if (!p.text) continue;
    if (out.length > 0 && (prevToken || p.isToken) && !out.endsWith(' ') && !p.text.startsWith(' ')) {
      out += ' ';
    }
    out += p.text;
    prevToken = p.isToken;
  }
  return out.trim();
}

function renderSegmentsPlain(segments) {
  const parts = [];
  for (const seg of segments || []) {
    if (!seg || typeof seg !== 'object') continue;
    const data = seg.data || {};
    switch (seg.type) {
      case 'text':
        parts.push({ text: String(data.text ?? ''), isToken: false });
        break;
      case 'at': {
        const qq = String(data.qq ?? '');
        parts.push({ text: qq === 'all' ? '@全体成员' : `@${qq}`, isToken: true });
        break;
      }
      case 'image':
        parts.push({ text: '[图片]', isToken: true });
        break;
      case 'record':
        parts.push({ text: '[语音]', isToken: true });
        break;
      case 'face': {
        const name = QFACE_NAMES[String(data.id ?? '')];
        parts.push({ text: name ? `[表情:${name}]` : '[QQ表情]', isToken: true });
        break;
      }
      case 'reply':
        parts.push({ text: '[回复某条消息]', isToken: true });
        break;
      case 'forward':
        parts.push({ text: '[合并转发]', isToken: true });
        break;
      case 'node':
        parts.push({ text: '[嵌套转发]', isToken: true });
        break;
      case 'json':
        parts.push({ text: renderJsonCardText(parseJsonCard(data)), isToken: true });
        break;
      default:
        parts.push({ text: `[${seg.type}]`, isToken: true });
        break;
    }
  }
  return joinParts(parts);
}

function detectImageMime(buf, contentType = '', urlHint = '') {
  if (Buffer.isBuffer(buf) && buf.length >= 4) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return 'image/png';
    }
    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    // GIF: 47 49 46 38
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
      return 'image/gif';
    }
    // WebP: RIFF....WEBP
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      return 'image/webp';
    }
    // BMP: 42 4D
    if (buf[0] === 0x42 && buf[1] === 0x4d) {
      return 'image/bmp';
    }
  }
  if (contentType) {
    const mime = String(contentType).split(';')[0].trim().toLowerCase();
    if (mime.startsWith('image/')) return mime === 'image/jpg' ? 'image/jpeg' : mime;
  }
  const extMatch = String(urlHint || '').split('?')[0].match(/\.([a-zA-Z0-9]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'bmp') return 'image/bmp';
  return 'image/jpeg';
}

function stripBase64Prefix(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const dataUriIdx = s.indexOf(';base64,');
  if (s.startsWith('data:') && dataUriIdx >= 0) return s.slice(dataUriIdx + 8).trim();
  if (s.startsWith('base64://')) return s.slice(9).trim();
  return s;
}

async function downloadImageFromHttp(url, timeoutMs = IMAGE_DOWNLOAD_TIMEOUT_MS, maxBytes = MAX_IMAGE_BYTES) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { 'User-Agent': 'DimensionAgent-QQBridge/2.0' },
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.httpStatus = res.status;
      throw err;
    }
    const cl = Number(res.headers.get('content-length') || 0);
    if (cl > maxBytes) {
      throw new Error(`图片体积超限 (${cl} > ${maxBytes})`);
    }
    let buf;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = Buffer.from(value);
        total += part.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw new Error(`图片体积超限 (${total} > ${maxBytes})`);
        }
        chunks.push(part);
      }
      buf = Buffer.concat(chunks, total);
    } else {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > maxBytes) {
        throw new Error(`图片体积超限 (${ab.byteLength} > ${maxBytes})`);
      }
      buf = Buffer.from(ab);
    }
    if (!buf.length) throw new Error('图片内容为空');
    const mimeType = detectImageMime(buf, res.headers.get('content-type') || '', url);
    return { buf, mimeType, url };
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`下载超时 (${timeoutMs}ms)`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function readLocalImageFile(filePathOrUri, maxBytes = MAX_IMAGE_BYTES) {
  let localPath = String(filePathOrUri || '').trim();
  if (!localPath) throw new Error('本地路径为空');
  if (localPath.startsWith('file://')) {
    localPath = fileURLToPath(localPath);
  }
  const st = fs.statSync(localPath);
  if (!st.isFile()) throw new Error('目标不是普通文件');
  if (st.size <= 0) throw new Error('本地图片为空');
  if (st.size > maxBytes) throw new Error(`本地图片体积超限 (${st.size} > ${maxBytes})`);
  const buf = fs.readFileSync(localPath);
  return { buf, mimeType: detectImageMime(buf, '', localPath), url: '' };
}

function decodeBase64Image(rawB64, maxBytes = MAX_IMAGE_BYTES) {
  const clean = stripBase64Prefix(rawB64);
  if (!clean) throw new Error('base64 内容为空');
  const buf = Buffer.from(clean, 'base64');
  if (!buf.length) throw new Error('base64 解码为空');
  if (buf.length > maxBytes) throw new Error(`图片体积超限 (${buf.length} > ${maxBytes})`);
  return { buf, mimeType: detectImageMime(buf), url: '' };
}

async function resolveImageSource(src, maxBytes = MAX_IMAGE_BYTES) {
  const s = String(src || '').trim();
  if (!s) throw new Error('图片源为空');
  if (s.startsWith('http://') || s.startsWith('https://')) {
    return downloadImageFromHttp(s, IMAGE_DOWNLOAD_TIMEOUT_MS, maxBytes);
  }
  if (s.startsWith('base64://') || s.startsWith('data:image/')) {
    return decodeBase64Image(s, maxBytes);
  }
  if (s.startsWith('file://') || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('/')) {
    return readLocalImageFile(s, maxBytes);
  }
  throw new Error('不支持的图片来源格式');
}

function extractPokeAction(rawInfo) {
  if (Array.isArray(rawInfo)) {
    const texts = rawInfo
      .map((seg) => (seg && typeof seg === 'object' ? seg.txt : undefined))
      .filter((t) => typeof t === 'string' && t.trim().length > 0);
    if (texts.length > 0) return texts.join('').trim();
  }
  return '戳了戳';
}

function buildOneBotOutboundSegments({ text = '', replyToMessageId = '', atUserId = '', images = [] }) {
  const segments = [];
  if (replyToMessageId) {
    segments.push({ type: 'reply', data: { id: String(replyToMessageId) } });
  }
  if (atUserId && String(atUserId) !== 'all') {
    segments.push({ type: 'at', data: { qq: String(atUserId) } });
    if (text) segments.push({ type: 'text', data: { text: ' ' } });
  }
  for (const img of images || []) {
    const b64 = stripBase64Prefix(typeof img === 'string' ? img : img?.base64);
    if (b64) {
      segments.push({ type: 'image', data: { file: `base64://${b64}` } });
    }
  }
  if (text) {
    segments.push({ type: 'text', data: { text: String(text) } });
  }
  return segments;
}

// =========================================================================
// 统一入站派发（允许纯图片 / 纯语音 / 纯引用 / 纯转发，即使 text 为空也必须上报）
// =========================================================================
function dispatchInbound(channel, parsed, sendReplyFn) {
  const hasRichContent = Boolean(
    parsed.text ||
    parsed.voiceText ||
    parsed.replySummary ||
    (parsed.forwardCount && parsed.forwardCount > 0) ||
    (Array.isArray(parsed.images) && parsed.images.length > 0) ||
    parsed.hasRecord
  );
  if (!parsed.userId || !hasRichContent) return;

  const reqId = nextReqId(channel);
  if (typeof sendReplyFn === 'function') {
    replyHandlers.set(reqId, { fn: sendReplyFn, createdAt: Date.now() });
    const cutoff = Date.now() - 180_000;
    for (const [k, v] of replyHandlers) {
      if (v.createdAt < cutoff) replyHandlers.delete(k);
    }
  }

  const out = {
    ev: 'inbound',
    reqId,
    channel,
    scene: parsed.scene === 'group' ? 'group' : 'private',
    userId: String(parsed.userId),
    userName: String(parsed.userName || parsed.userId),
    groupId: parsed.scene === 'group' ? String(parsed.groupId || '') : '',
    messageId: String(parsed.messageId || ''),
    text: String(parsed.text || ''),
    isAt: Boolean(parsed.isAt),
  };
  if (parsed.groupName) out.groupName = String(parsed.groupName);
  if (parsed.rawSummary) out.rawSummary = String(parsed.rawSummary);
  if (parsed.replySummary) out.replySummary = String(parsed.replySummary);
  if (parsed.voiceText) out.voiceText = String(parsed.voiceText);
  if (parsed.forwardCount > 0) out.forwardCount = Number(parsed.forwardCount);
  if (Array.isArray(parsed.images) && parsed.images.length > 0) {
    out.images = parsed.images.map((img) => ({
      fileId: String(img.fileId || ''),
      url: String(img.url || ''),
      mimeType: String(img.mimeType || ''),
      base64: String(img.base64 || ''),
      sizeBytes: Number(img.sizeBytes) || 0,
    }));
  }
  emit(out);
}

// =========================================================================
// 统一 OneBot v11 会话控制器（正向 WS 与反向 WS 共享完整协议能力）
// =========================================================================
class OneBotApiError extends Error {
  constructor(message, retcode, status = 'failed') {
    super(message);
    this.retcode = retcode;
    this.status = status;
  }
}

function createOneBotSession(peer, channel, initialCfg, opts = {}) {
  let cfg = initialCfg || {};
  const pending = new Map(); // echo -> { action, resolve, reject, timer }
  const groupNameCache = new Map(); // groupId -> groupName
  const userNameCache = new Map(); // userId -> displayName
  const sessionChains = new Map(); // convKey -> Promise（同会话保序，跨会话不阻塞）
  const recentSelfPrivateMsgs = []; // 近期出站私聊记录，用于 NapCat 私聊合并转发自身节点补回

  let destroyed = false;
  let selfId = String(opts.initialSelfId || '');
  let selfName = '';
  let vendorHint = cfg.onebotVendor && cfg.onebotVendor !== 'auto' ? String(cfg.onebotVendor) : '';
  let pttTextAction = undefined; // undefined=未探明, null=均不支持, string=可用动作名
  let lastActivityMs = Date.now();
  let initialProbeTimer = null;
  let heartbeatTimer = null;
  let watchdogTimer = null;

  const touchActivity = () => {
    lastActivityMs = Date.now();
  };

  const rejectAllPending = (err) => {
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(new Error(`${call.action}: ${err.message}`));
    }
    pending.clear();
  };

  const callApi = (action, params = {}, timeoutMs = DEFAULT_API_TIMEOUT_MS) => {
    return new Promise((resolve, reject) => {
      if (destroyed || !peer.isOpen()) {
        reject(new Error(`${action}: WS未连接`));
        return;
      }
      const echo = nextReqId('ob');
      const timer = setTimeout(() => {
        pending.delete(echo);
        reject(new Error(`${action}: 调用超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      pending.set(echo, { action, resolve, reject, timer });
      const sent = peer.sendText(JSON.stringify({ action, params, echo }));
      if (!sent) {
        clearTimeout(timer);
        pending.delete(echo);
        reject(new Error(`${action}: 发送帧失败`));
      }
    });
  };

  const callExtension = async (action, params = {}, timeoutMs = DEFAULT_API_TIMEOUT_MS) => {
    try {
      const res = await callApi(action, params, timeoutMs);
      return { ok: true, data: res.data, retcode: res.retcode, status: res.status };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof OneBotApiError) {
        return { ok: false, error: message, retcode: err.retcode, status: err.status };
      }
      return { ok: false, error: message };
    }
  };

  const clearTimers = () => {
    if (initialProbeTimer) { clearTimeout(initialProbeTimer); initialProbeTimer = null; }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
  };

  const startHeartbeat = () => {
    clearTimers();
    const intervalMs = parseHeartbeatIntervalMs(cfg);
    if (intervalMs <= 0) return;
    const timeoutMs = parseHeartbeatTimeoutMs(cfg);
    touchActivity();

    const checkTimeoutAndTerminate = () => {
      if (destroyed || !peer.isOpen()) return false;
      const idleMs = Date.now() - lastActivityMs;
      if (idleMs > timeoutMs) {
        log('warn', `OneBot 心跳超时 (${idleMs}ms > ${timeoutMs}ms)，主动断开准备自愈重连`);
        emitStatus({ heartbeatOk: false });
        peer.terminate();
        return true;
      }
      return false;
    };

    // 轻量看门狗，确保在超过 heartbeatTimeoutMs 后快速感知并自愈
    const watchMs = Math.max(2_000, Math.min(intervalMs, Math.floor(timeoutMs / 3)));
    watchdogTimer = setInterval(() => {
      checkTimeoutAndTerminate();
    }, watchMs);

    const probeOnce = async () => {
      if (destroyed || !peer.isOpen()) return;
      if (checkTimeoutAndTerminate()) return;
      peer.sendPing();
      const t0 = Date.now();
      try {
        const res = await callApi('get_status', {}, 5_000);
        if (destroyed) return;
        const rtt = Math.max(0, Date.now() - t0);
        const onlineFlag = res?.data && typeof res.data === 'object' && res.data.online === false ? false : true;
        emitStatus({
          heartbeatOk: onlineFlag,
          lastHeartbeatAt: formatLocalTimestamp(),
          lastRttMs: rtt,
        });
      } catch (err) {
        if (destroyed) return;
        emitStatus({ heartbeatOk: false });
        log('warn', `OneBot 主动心跳探测失败：${err?.message || err}`);
        checkTimeoutAndTerminate();
      }
    };

    // 建连后短延迟执行首拍探活，消除首拍心跳空窗
    initialProbeTimer = setTimeout(() => {
      initialProbeTimer = null;
      void probeOnce();
    }, 150);

    heartbeatTimer = setInterval(() => {
      void probeOnce();
    }, intervalMs);
  };

  const initIdentity = async () => {
    try {
      const login = await callApi('get_login_info', {}, 8_000);
      if (destroyed) return;
      const d = login?.data || {};
      if (d.user_id !== undefined && d.user_id !== null) {
        selfId = String(d.user_id);
      }
      if (d.nickname) {
        selfName = String(d.nickname);
      }
      if (selfId) {
        log('info', `已识别机器人账号：${selfName ? `${selfName} (${selfId})` : selfId}`);
        emitStatus({ selfId, selfName });
      }
    } catch (err) {
      log('warn', `get_login_info 失败：${err?.message || err}`);
    }

    try {
      const ver = await callApi('get_version_info', {}, 5_000);
      if (destroyed) return;
      const d = ver?.data || {};
      const appName = String(d.app_name || d.name || '').trim();
      const appVer = String(d.app_version || d.version || '').trim();
      if (appName) {
        vendorHint = appVer ? `${appName} ${appVer}` : appName;
        log('info', `探测到协议端实现：${vendorHint}`);
        emitStatus({ vendorHint });
      }
    } catch {
      // 部分极简实现不提供 get_version_info，静默忽略
    }

    // 预热白名单群名缓存
    const allowedGroups = Array.isArray(cfg.allowedGroups) ? cfg.allowedGroups : [];
    for (const rawGid of allowedGroups.slice(0, 30)) {
      if (destroyed || !peer.isOpen()) break;
      const gid = String(rawGid || '').trim();
      if (!gid || groupNameCache.has(gid)) continue;
      try {
        const gi = await callApi('get_group_info', { group_id: toOneBotId(gid) }, 3_000);
        const gname = String(gi?.data?.group_name || '').trim();
        if (gname) groupNameCache.set(gid, gname);
      } catch {}
    }
  };

  const lookupGroupName = async (groupId) => {
    if (!groupId) return '';
    if (groupNameCache.has(groupId)) return groupNameCache.get(groupId);
    try {
      const gi = await callApi('get_group_info', { group_id: toOneBotId(groupId) }, 2_500);
      const gname = String(gi?.data?.group_name || '').trim();
      if (gname) {
        groupNameCache.set(groupId, gname);
        return gname;
      }
    } catch {}
    return '';
  };

  // 引用回复原消息补查
  const resolveReplySummary = async (replyId) => {
    if (!replyId || cfg.enableReplyContext === false) return '';
    try {
      const res = await callApi('get_msg', { message_id: toOneBotId(replyId) }, 6_000);
      const d = res?.data || {};
      const sender = d.sender && typeof d.sender === 'object' ? d.sender : {};
      const uid = sender.user_id !== undefined ? String(sender.user_id) : '';
      const rawName = String(sender.card || sender.nickname || uid || `#${replyId}`);
      const segs = Array.isArray(d.message)
        ? d.message
        : typeof d.message === 'string'
          ? parseCqStringToSegments(d.message)
          : typeof d.raw_message === 'string'
            ? parseCqStringToSegments(d.raw_message)
            : [];
      const body = renderSegmentsPlain(segs).slice(0, 220);
      const who = uid && rawName !== uid ? `${rawName}(${uid})` : rawName;
      return body ? `引用 ${who}: ${body}` : `引用 ${who} 的消息(#${replyId})`;
    } catch (err) {
      log('warn', `查询引用原消息 #${replyId} 失败：${err?.message || err}`);
      return '';
    }
  };

  // 合并转发展开 + NapCat 双缺陷补偿（移植自 world.ts）
  const renderForwardNode = (value) => {
    const outer = value && typeof value === 'object' ? value : {};
    const n = outer.type === 'node' && outer.data && typeof outer.data === 'object' ? outer.data : outer;
    const sender = n.sender && typeof n.sender === 'object' ? n.sender : {};
    const uidVal = sender.user_id ?? n.user_id;
    const uid = uidVal !== undefined && uidVal !== null && String(uidVal) !== '' ? String(uidVal) : undefined;
    const rawNick = sender.card || sender.nickname || n.nickname;
    const nickname = typeof rawNick === 'string' && rawNick.trim() && rawNick.trim() !== PLACEHOLDER_NICKNAME
      ? rawNick.trim()
      : undefined;
    const isSelf = Boolean(uid && selfId && uid === selfId);
    const name = isSelf ? '你' : (nickname || uid || '?');
    const rawContent = n.content ?? n.message ?? n.raw_message;
    let body = '';
    if (typeof rawContent === 'string') {
      body = renderSegmentsPlain(parseCqStringToSegments(rawContent));
    } else if (Array.isArray(rawContent)) {
      body = renderSegmentsPlain(rawContent);
    }
    return {
      line: `${name}${uid ? `(${uid})` : ''}: ${body}`,
      body,
      named: isSelf || Boolean(nickname),
      time: typeof n.time === 'number' ? n.time : undefined,
      userId: uid,
      messageType: typeof n.message_type === 'string' ? n.message_type : undefined,
    };
  };

  const forwardIdentityCollapsed = (nodes) => {
    if (nodes.length < 2 || nodes.some((n) => n.named)) return false;
    const ids = new Set(nodes.map((n) => n.userId));
    return ids.size === 1 && !ids.has(undefined);
  };

  const recoverOrDetectMissingPrivateSelfNodes = (nodes) => {
    if (!selfId || nodes.some((n) => n.userId === selfId)) {
      return { recovered: [], missingSelfHint: false };
    }
    const timed = nodes.filter((n) => n.messageType === 'private' && n.time !== undefined);
    if (timed.length === 0 || timed.length !== nodes.length) {
      return { recovered: [], missingSelfHint: false };
    }
    const peerIds = new Set(timed.map((n) => n.userId).filter(Boolean));
    peerIds.delete(selfId);
    if (peerIds.size !== 1) return { recovered: [], missingSelfHint: false };
    const peerId = [...peerIds][0];

    const recoveryWindowSec = 120;
    const from = Math.min(...timed.map((n) => n.time));
    const to = Math.max(...timed.map((n) => n.time)) + recoveryWindowSec;
    const recovered = recentSelfPrivateMsgs
      .filter((m) => m.peerId === peerId && m.time >= from && m.time <= to)
      .filter((m) => timed.some((node) => m.time >= node.time && m.time <= node.time + recoveryWindowSec))
      .map((m) => ({
        line: `你(${selfId}): ${m.text} [本地记录补回]`,
        body: `${m.text} [本地记录补回]`,
        named: true,
        time: m.time,
        userId: selfId,
        messageType: 'private',
      }));

    return { recovered, missingSelfHint: recovered.length === 0 };
  };

  const resolveForwardExpand = async (resId) => {
    if (!resId || cfg.enableForwardExpand === false) return { count: 0, text: '' };
    try {
      // OneBot v11 标准参数为 id，NapCat 认 message_id，两者同时传
      const res = await callApi('get_forward_msg', { id: resId, message_id: resId }, 10_000);
      const data = res?.data;
      let rawList = [];
      if (Array.isArray(data)) rawList = data;
      else if (data && typeof data === 'object') {
        if (Array.isArray(data.messages)) rawList = data.messages;
        else if (Array.isArray(data.message)) rawList = data.message;
      }
      const nodes = rawList.map(renderForwardNode);
      if (nodes.length === 0) {
        return { count: 0, text: '[合并转发: 空内容]' };
      }
      const collapsed = forwardIdentityCollapsed(nodes);
      const { recovered, missingSelfHint } = recoverOrDetectMissingPrivateSelfNodes(nodes);
      const merged = [...nodes, ...recovered]
        .map((node, order) => ({ node, order }))
        .sort((a, b) => (
          a.node.time !== undefined && b.node.time !== undefined
            ? (a.node.time - b.node.time) || (a.order - b.order)
            : a.order - b.order
        ))
        .slice(0, 20)
        .map(({ node }) => (collapsed && !node.named ? node.body : node.line));

      const hints = [];
      if (collapsed) hints.push('发言人身份未取到，可能是多人对话');
      if (missingSelfHint) hints.push('协议端可能省略了私聊中机器人自身的发言节点');
      const header = hints.length
        ? `[合并转发 共${nodes.length}条（${hints.join('；')}）]`
        : `[合并转发 共${nodes.length}条]`;
      return { count: nodes.length, text: `${header}\n${merged.join('\n')}` };
    } catch (err) {
      log('warn', `展开合并转发 (${resId}) 失败：${err?.message || err}`);
      return { count: 0, text: '' };
    }
  };

  // 语音转文字自动探测 + 1404 降级缓存（兼容 NapCat 与 LLBot / LLOneBot）
  const resolveVoiceTranscript = async (messageId) => {
    if (!messageId || cfg.enableVoiceTranscript === false) return '';
    if (pttTextAction === null) return '';

    const vendor = String(cfg.onebotVendor || 'auto').toLowerCase();
    const hintLower = vendorHint.toLowerCase();
    const preferLlbot = vendor === 'llbot' || (vendor === 'auto' && (hintLower.includes('llbot') || hintLower.includes('llonebot') || hintLower.includes('luckylillia')));
    const defaultOrder = preferLlbot
      ? ['voice_msg_to_text', 'fetch_ptt_text']
      : ['fetch_ptt_text', 'voice_msg_to_text'];
    const actions = pttTextAction ? [pttTextAction] : defaultOrder;

    let lastRep = null;
    for (const action of actions) {
      const rep = await callExtension(action, { message_id: toOneBotId(messageId) }, VOICE_TRANSCRIPT_TIMEOUT_MS);
      lastRep = rep;
      if (!rep.ok && rep.retcode === RETCODE_UNSUPPORTED_ACTION) {
        log('info', `协议端不支持 ${action} (retcode=1404)，自动尝试降级动作`);
        continue;
      }
      if (rep.ok || rep.retcode !== undefined) {
        pttTextAction = action;
      }
      break;
    }

    if (lastRep?.ok) {
      const d = lastRep.data;
      const text = typeof d === 'string'
        ? d.trim()
        : typeof d?.text === 'string'
          ? d.text.trim()
          : typeof d?.result === 'string'
            ? d.result.trim()
            : '';
      return text;
    }
    if (lastRep && lastRep.retcode === RETCODE_UNSUPPORTED_ACTION) {
      pttTextAction = null;
      log('warn', '协议端均不支持 fetch_ptt_text / voice_msg_to_text，本连接后续将跳过语音转写');
    } else if (lastRep?.error) {
      log('warn', `语音转写失败 (#${messageId})：${lastRep.error}`);
    }
    return '';
  };

  // 入站图片下载 + rkey 过期自动调 get_image 重试
  const fetchOneImage = async (cand) => {
    const fileId = String(cand.fileId || '').trim();
    const origUrl = String(cand.url || '').trim();
    let effectiveUrl = origUrl;

    // 1. 先尝试直接从原始 url（或本地/base64）下载
    if (origUrl) {
      try {
        const res = await resolveImageSource(origUrl, MAX_IMAGE_BYTES);
        return {
          fileId,
          url: res.url || origUrl,
          mimeType: res.mimeType,
          base64: res.buf.toString('base64'),
          sizeBytes: res.buf.length,
        };
      } catch (err) {
        log('warn', `入站图片直下失败 (${err?.message || err})，准备尝试 get_image 重试`);
      }
    }

    // 2. 失败（如腾讯 rkey 过期 400/403）或无 url 时，调 get_image 拉取刷新后的 URL 或本地路径
    if (fileId) {
      try {
        const info = await callApi('get_image', { file: fileId }, 8_000);
        const d = info?.data || {};
        if (typeof d.base64 === 'string' && d.base64.trim()) {
          const res = decodeBase64Image(d.base64, MAX_IMAGE_BYTES);
          return {
            fileId,
            url: typeof d.url === 'string' && d.url ? d.url : effectiveUrl,
            mimeType: res.mimeType,
            base64: res.buf.toString('base64'),
            sizeBytes: res.buf.length,
          };
        }
        if (typeof d.url === 'string' && d.url.trim()) {
          effectiveUrl = d.url.trim();
          try {
            const res = await resolveImageSource(effectiveUrl, MAX_IMAGE_BYTES);
            return {
              fileId,
              url: effectiveUrl,
              mimeType: res.mimeType,
              base64: res.buf.toString('base64'),
              sizeBytes: res.buf.length,
            };
          } catch (err) {
            log('warn', `get_image 返回的新 URL 下载失败：${err?.message || err}`);
          }
        }
        if (typeof d.file === 'string' && d.file.trim()) {
          const res = await resolveImageSource(d.file.trim(), MAX_IMAGE_BYTES);
          return {
            fileId,
            url: effectiveUrl || d.file.trim(),
            mimeType: res.mimeType,
            base64: res.buf.toString('base64'),
            sizeBytes: res.buf.length,
          };
        }
      } catch (err) {
        log('warn', `get_image(${fileId}) 重试失败：${err?.message || err}`);
      }
    }

    // 下载全部失败：保留元信息让宿主在监听流标记失败原因，避免静默吞掉纯图消息
    return {
      fileId,
      url: effectiveUrl,
      mimeType: '',
      base64: '',
      sizeBytes: 0,
    };
  };

  // 出站标准 Segment[] 发送 + 防重发去重 + 回执事件与计数
  const sendReply = async (target, chunks, cmd = {}, fallbackMessageId = '') => {
    const reqId = String(cmd.reqId || '');
    const dup = isDuplicateSentReq(reqId);
    if (dup) {
      log('warn', `拦截重复出站请求 (reqId=${reqId})，跳过重复发送`);
      return;
    }

    const cleanChunks = (Array.isArray(chunks) ? chunks : [])
      .map((x) => String(x ?? '').trim())
      .filter(Boolean);
    const outImages = Array.isArray(cmd.images) ? cmd.images : [];
    if (cleanChunks.length === 0 && outImages.length === 0) return;

    const scene = target.scene === 'group' ? 'group' : 'private';
    const groupId = String(target.groupId || '');
    const userId = String(target.userId || '');
    const action = (scene === 'group' && groupId) ? 'send_group_msg' : 'send_private_msg';
    const useQuote = cfg.replyWithQuote !== false;
    const quoteId = useQuote ? String(cmd.replyToMessageId || fallbackMessageId || '').trim() : '';
    const atUserId = scene === 'group' ? String(cmd.atUserId || '').trim() : '';
    const intervalMs = clampInt(cfg.minReplyIntervalMs, 350, 150, 2_000);

    // 若只有图片没有文本，构造一个单轮发送任务
    const totalRounds = Math.max(1, cleanChunks.length);
    let chunksSent = 0;
    let lastMessageId = '';
    let lastRetcode = 0;
    let lastStatus = 'ok';
    let lastError = '';
    let allOk = true;

    for (let i = 0; i < totalRounds; i++) {
      const textChunk = cleanChunks[i] || '';
      const roundImages = i === 0 ? outImages : [];
      const segments = buildOneBotOutboundSegments({
        text: textChunk,
        replyToMessageId: i === 0 ? quoteId : '',
        atUserId: i === 0 ? atUserId : '',
        images: roundImages,
      });
      if (segments.length === 0) continue;

      const params = action === 'send_group_msg'
        ? { group_id: toOneBotId(groupId), message: segments }
        : { user_id: toOneBotId(userId), message: segments };

      try {
        const res = await callApi(action, params, 15_000);
        chunksSent += 1;
        lastRetcode = res.retcode;
        lastStatus = res.status || 'ok';
        if (res?.data?.message_id !== undefined && res.data.message_id !== null) {
          lastMessageId = String(res.data.message_id);
        }
        runtimeState.receiptOkCount += 1;

        if (scene === 'private' && userId && textChunk) {
          recentSelfPrivateMsgs.push({
            peerId: userId,
            text: textChunk,
            time: Math.floor(Date.now() / 1000),
          });
          if (recentSelfPrivateMsgs.length > 100) recentSelfPrivateMsgs.shift();
        }
      } catch (err) {
        allOk = false;
        runtimeState.receiptFailCount += 1;
        lastRetcode = err instanceof OneBotApiError ? err.retcode : -1;
        lastStatus = err instanceof OneBotApiError ? err.status : 'failed';
        lastError = err instanceof Error ? err.message : String(err);
        log('error', `出站发送失败 (${action}): ${lastError}`);
        break;
      }

      if (i + 1 < totalRounds) {
        await sleep(intervalMs);
      }
    }

    const receipt = {
      reqId,
      ok: allOk && chunksSent > 0,
      retcode: lastRetcode,
      status: lastStatus,
      messageId: lastMessageId,
      error: lastError,
      chunksSent,
    };
    recordSentReceipt(reqId, receipt);
    emitDelivery(receipt);
    emitStatus({});
  };

  // 处理 OneBot 通知事件（group_recall / group_increase / group_decrease / group_msg_emoji_like / notify:poke）
  const handleNoticeEvent = (msg) => {
    const noticeType = String(msg.notice_type || '');
    const groupId = msg.group_id !== undefined ? String(msg.group_id) : '';
    const userId = msg.user_id !== undefined ? String(msg.user_id) : '';
    const userName = userNameCache.get(userId) || userId || '未知用户';

    if (noticeType === 'group_recall') {
      const mid = String(msg.message_id || '');
      const opId = msg.operator_id !== undefined ? String(msg.operator_id) : '';
      const byOp = opId && opId !== userId ? `（操作者:${userNameCache.get(opId) || opId}）` : '';
      emitNotice({
        scene: 'group',
        groupId,
        userId,
        noticeType: 'group_recall',
        summary: `${userName}(${userId}) 撤回了消息${mid ? ` #${mid}` : ''}${byOp}`,
      });
      return;
    }
    if (noticeType === 'group_increase') {
      emitNotice({
        scene: 'group',
        groupId,
        userId,
        noticeType: 'group_increase',
        summary: `${userName}(${userId}) 加入了群`,
      });
      return;
    }
    if (noticeType === 'group_decrease') {
      const verb = msg.sub_type === 'kick' ? '被移出了群' : '退出了群';
      emitNotice({
        scene: 'group',
        groupId,
        userId,
        noticeType: 'group_decrease',
        summary: `${userName}(${userId}) ${verb}`,
      });
      return;
    }
    if (noticeType === 'group_msg_emoji_like') {
      const mid = String(msg.message_id || '');
      let emojiDesc = '';
      if (Array.isArray(msg.likes) && msg.likes.length > 0) {
        const eid = String(msg.likes[0]?.emoji_id ?? '');
        const ename = QFACE_NAMES[eid];
        if (ename) emojiDesc = `[${ename}]`;
        else if (eid) emojiDesc = `#${eid}`;
      }
      emitNotice({
        scene: 'group',
        groupId,
        userId,
        noticeType: 'group_msg_emoji_like',
        summary: `${userName}(${userId}) 给消息${mid ? ` #${mid}` : ''} 贴了表情${emojiDesc}`,
      });
      return;
    }
    if (noticeType === 'notify' && msg.sub_type === 'poke') {
      const targetId = msg.target_id !== undefined ? String(msg.target_id) : '';
      const targetLabel = targetId && selfId && targetId === selfId
        ? `${selfName || '你'}(你)`
        : `${userNameCache.get(targetId) || targetId}(${targetId})`;
      const action = extractPokeAction(msg.raw_info);
      emitNotice({
        scene: groupId ? 'group' : 'private',
        groupId,
        userId,
        noticeType: 'poke',
        summary: `${userName}(${userId}) ${action} ${targetLabel}`,
      });
    }
  };

  // 处理 OneBot 消息事件（按会话串行、单消息内部富媒体并行补全）
  const processInboundMessage = async (msg) => {
    const selfStr = selfId || String(msg.self_id || '');
    const scene = msg.message_type === 'group' ? 'group' : 'private';
    const userId = String(msg.user_id || msg.sender?.user_id || '');
    if (!userId || (selfStr && userId === selfStr)) return;

    const userName = String(msg.sender?.card || msg.sender?.nickname || userId);
    userNameCache.set(userId, userName);
    const groupId = scene === 'group' ? String(msg.group_id || '') : '';
    const messageId = String(msg.message_id || '');
    const segments = extractSegmentsFromPayload(msg);
    const ignoreAtAll = cfg.ignoreAtAll !== false;

    let isAt = false;
    let replyToId = '';
    let forwardResId = '';
    let hasRecord = false;
    const textParts = [];
    const summaryParts = [];
    const imageCandidates = [];
    const cardPreviewCandidates = [];

    for (const seg of segments) {
      const data = seg.data || {};
      switch (seg.type) {
        case 'text': {
          const t = String(data.text ?? '');
          textParts.push({ text: t, isToken: false });
          summaryParts.push({ text: t, isToken: false });
          break;
        }
        case 'at': {
          const qq = String(data.qq ?? '').trim();
          if (qq && selfStr && qq === selfStr) {
            isAt = true;
            summaryParts.push({ text: `@${selfName || '机器人'}`, isToken: true });
          } else if (qq === 'all') {
            if (!ignoreAtAll) isAt = true;
            textParts.push({ text: '@全体成员', isToken: true });
            summaryParts.push({ text: '@全体成员', isToken: true });
          } else if (qq) {
            const label = userNameCache.get(qq) || qq;
            textParts.push({ text: `@${label}`, isToken: true });
            summaryParts.push({ text: `@${label}`, isToken: true });
          }
          break;
        }
        case 'face': {
          const name = QFACE_NAMES[String(data.id ?? '')];
          const tok = name ? `[表情:${name}]` : '[QQ表情]';
          textParts.push({ text: tok, isToken: true });
          summaryParts.push({ text: tok, isToken: true });
          break;
        }
        case 'json': {
          const info = parseJsonCard(data);
          const cardText = renderJsonCardText(info);
          textParts.push({ text: cardText, isToken: true });
          summaryParts.push({ text: cardText, isToken: true });
          if (info.previewUrl) {
            cardPreviewCandidates.push({ fileId: '', url: info.previewUrl });
          }
          break;
        }
        case 'image': {
          summaryParts.push({ text: '[图片]', isToken: true });
          const fileId = String(data.file || data.file_id || '').trim();
          const url = String(data.url || '').trim();
          imageCandidates.push({ fileId, url });
          break;
        }
        case 'record': {
          hasRecord = true;
          summaryParts.push({ text: '[语音]', isToken: true });
          break;
        }
        case 'reply': {
          if (!replyToId && data.id !== undefined && data.id !== null) {
            replyToId = String(data.id).trim();
          }
          summaryParts.push({ text: `[回复#${data.id ?? ''}]`, isToken: true });
          break;
        }
        case 'forward': {
          if (!forwardResId) {
            forwardResId = String(data.id || data.resid || '').trim();
          }
          summaryParts.push({ text: '[合并转发]', isToken: true });
          break;
        }
        default:
          summaryParts.push({ text: `[${seg.type}]`, isToken: true });
          break;
      }
    }

    const enableImageScan = cfg.enableImageScan !== false;
    const maxImages = clampInt(cfg.maxImagesPerMessage, 2, 1, 2);
    const chosenImages = enableImageScan
      ? [...imageCandidates, ...cardPreviewCandidates].slice(0, maxImages)
      : [];

    // 并行执行富媒体与上下文补全：群名、引用、合并转发、语音转写、图片下载
    const [groupName, replySummary, forwardRes, voiceText, downloadedImages] = await Promise.all([
      scene === 'group' ? lookupGroupName(groupId) : Promise.resolve(''),
      replyToId ? resolveReplySummary(replyToId) : Promise.resolve(''),
      forwardResId ? resolveForwardExpand(forwardResId) : Promise.resolve({ count: 0, text: '' }),
      hasRecord ? resolveVoiceTranscript(messageId) : Promise.resolve(''),
      chosenImages.length > 0 ? Promise.all(chosenImages.map(fetchOneImage)) : Promise.resolve([]),
    ]);

    let finalText = joinParts(textParts);
    if (forwardRes.text) {
      finalText = finalText ? `${finalText}\n${forwardRes.text}` : forwardRes.text;
    }

    let rawSummary = joinParts(summaryParts);
    if (voiceText) {
      rawSummary = rawSummary ? `${rawSummary} ${voiceText}` : `[语音] ${voiceText}`;
    }

    dispatchInbound(
      channel,
      {
        scene,
        userId,
        userName,
        groupId,
        groupName,
        messageId,
        text: finalText,
        rawSummary,
        isAt,
        replySummary,
        voiceText,
        forwardCount: forwardRes.count,
        images: downloadedImages,
        hasRecord,
      },
      (chunks, cmd) => sendReply({ scene, userId, groupId }, chunks, cmd, messageId),
    );
  };

  const handleRawMessage = (raw) => {
    touchActivity();
    let msg;
    try {
      msg = JSON.parse(String(raw || ''));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.self_id !== undefined && msg.self_id !== null && !selfId) {
      selfId = String(msg.self_id);
      emitStatus({ selfId });
    }

    // 1. 严格 echo / retcode 回执匹配
    if (msg.echo !== undefined && msg.echo !== null) {
      const echoKey = String(msg.echo);
      const call = pending.get(echoKey);
      if (!call) return;
      pending.delete(echoKey);
      clearTimeout(call.timer);
      const status = String(msg.status ?? '');
      const hasRetcode = msg.retcode !== undefined && msg.retcode !== null;
      const retcode = hasRetcode ? Number(msg.retcode) : (status === 'ok' || status === 'async' ? 0 : -1);
      if (retcode === 0 || status === 'ok' || status === 'async') {
        call.resolve({
          data: msg.data,
          retcode: Number.isFinite(retcode) ? retcode : 0,
          status: status || 'ok',
          message: String(msg.message || msg.wording || ''),
        });
      } else {
        const errMsg = `${call.action}: retcode=${retcode}${msg.message || msg.wording ? ` ${String(msg.message || msg.wording)}` : ''}`;
        call.reject(new OneBotApiError(errMsg, retcode, status || 'failed'));
      }
      return;
    }

    // 2. 事件推送分发
    if (msg.post_type === 'message') {
      const convKey = msg.message_type === 'group' ? `g:${msg.group_id || ''}` : `p:${msg.user_id || ''}`;
      const prev = sessionChains.get(convKey) || Promise.resolve();
      const next = prev
        .then(() => processInboundMessage(msg))
        .catch((err) => log('error', `处理入站消息异常：${err?.message || err}`))
        .finally(() => {
          if (sessionChains.get(convKey) === next) sessionChains.delete(convKey);
        });
      sessionChains.set(convKey, next);
      return;
    }

    if (msg.post_type === 'notice') {
      try {
        handleNoticeEvent(msg);
      } catch (err) {
        log('warn', `处理通知事件异常：${err?.message || err}`);
      }
      return;
    }

    if (msg.post_type === 'meta_event' && msg.meta_event_type === 'heartbeat') {
      // 收到协议端推送心跳，更新活性时间
      touchActivity();
    }
  };

  const updateConfig = (nextCfg) => {
    const prevVendor = String(cfg?.onebotVendor || 'auto').toLowerCase();
    cfg = nextCfg || {};
    const nextVendor = String(cfg.onebotVendor || 'auto').toLowerCase();
    if (nextVendor !== prevVendor) {
      pttTextAction = undefined;
    }
    const allowedGroups = Array.isArray(cfg.allowedGroups) ? cfg.allowedGroups : [];
    for (const rawGid of allowedGroups.slice(0, 30)) {
      const gid = String(rawGid || '').trim();
      if (gid && !groupNameCache.has(gid) && !destroyed && peer.isOpen()) {
        void lookupGroupName(gid);
      }
    }
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimers();
    rejectAllPending(new Error('WS连接已断开'));
  };

  return {
    handleRawMessage,
    touchActivity,
    startHeartbeat,
    initIdentity,
    updateConfig,
    callApi,
    sendReply,
    destroy,
    getSelfId: () => selfId,
  };
}

// =========================================================================
// Mode 1: OneBot v11 正向 WebSocket 客户端（跨平台直连 / WSL2 双兼容）
// =========================================================================
function startOneBotForwardWs(initialCfg) {
  let cfg = initialCfg || {};
  let closed = false;
  let client = null;
  let session = null;
  let retryTimer = null;
  let backoffMs = 1_000;
  let attemptIndex = 0;

  const rawUrl = String(cfg.onebotWsUrl || 'ws://127.0.0.1:3001').trim();
  const token = String(cfg.onebotAccessToken || '').trim();
  const authStyle = ['both', 'header', 'query'].includes(cfg.onebotAuthStyle) ? cfg.onebotAuthStyle : 'both';

  activeUpdateConfig = (nextCfg) => {
    cfg = nextCfg || {};
    if (session) session.updateConfig(cfg);
  };

  const scheduleRetry = () => {
    if (closed || retryTimer) return;
    const jitter = 0.8 + Math.random() * 0.4; // ±20% 抖动
    const delay = Math.max(500, Math.min(30_000, Math.round(backoffMs * jitter)));
    backoffMs = Math.min(30_000, Math.round(backoffMs * 1.8));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (closed) return;
    let url;
    let displayUrl;
    const headers = {};
    try {
      const u = new URL(rawUrl);
      const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
      // 仅在 Linux/WSL2 环境下才交替尝试宿主机网关地址；Windows 原生直连始终直接连 onebotWsUrl
      if (!IS_WIN32 && isLoopback && HOST_GATEWAY_IPV4 && attemptIndex % 2 === 1) {
        u.hostname = HOST_GATEWAY_IPV4;
      }
      displayUrl = redactWsUrl(u.toString());
      if (token) {
        if (authStyle === 'both' || authStyle === 'header') {
          headers.Authorization = `Bearer ${token}`;
        }
        if ((authStyle === 'both' || authStyle === 'query') && !u.searchParams.has('access_token')) {
          u.searchParams.set('access_token', token);
        }
      }
      url = u.toString();
    } catch {
      setStatus('error', false, `OneBot WS 地址无效：${rawUrl}`);
      log('error', `OneBot WS 地址无效：${rawUrl}`);
      return;
    }
    attemptIndex += 1;

    setStatus('connecting', false, `正在连接 OneBot v11：${displayUrl}`);
    log('info', `尝试连接 OneBot v11 正向 WS：${displayUrl}（鉴权=${authStyle}）`);

    try {
      let currentClient = null;
      currentClient = connectRfc6455Client(url, {
        headers,
        timeoutMs: 12_000,
        onOpen: (peer) => {
          if (closed || client !== currentClient) {
            peer.terminate();
            return;
          }
          backoffMs = 1_000;
          session = createOneBotSession(peer, 'onebot_ws', cfg);
          activeDirectReply = (cmd, chunks) => session.sendReply({
            scene: cmd.scene,
            userId: cmd.userId,
            groupId: cmd.groupId,
          }, chunks, cmd);
          setStatus('connected', true, `已连接 OneBot v11：${displayUrl}`);
          log('info', `OneBot v11 正向 WS 连接成功：${displayUrl}`);
          session.startHeartbeat();
          void session.initIdentity();
        },
        onText: (raw) => {
          if (!closed && client === currentClient && session) {
            session.handleRawMessage(raw);
          }
        },
        onPong: () => {
          if (session) session.touchActivity();
        },
        onError: (err) => {
          if (!closed) {
            log('warn', `OneBot v11 正向 WS 异常：${err?.message || err}`);
          }
        },
        onClose: (code, reason) => {
          if (client !== currentClient) return;
          if (session) {
            session.destroy();
            session = null;
          }
          activeDirectReply = null;
          client = null;
          if (closed) return;
          const detail = reason ? `code=${code}, ${reason}` : `code=${code || 0}`;
          setStatus('reconnecting', false, `OneBot 连接断开 (${detail})，准备重连…`, { heartbeatOk: false });
          log('warn', `OneBot v11 连接断开 (${detail})，即将指数退避重连`);
          scheduleRetry();
        },
      });
      client = currentClient;
    } catch (err) {
      setStatus('error', false, `无法建立 WebSocket：${err.message}`);
      log('error', `无法建立 WebSocket：${err.message}`);
      scheduleRetry();
    }
  };

  connect();

  return () => {
    closed = true;
    activeDirectReply = null;
    activeUpdateConfig = null;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (session) { session.destroy(); session = null; }
    if (client) { client.terminate(); client = null; }
  };
}

// =========================================================================
// Mode 2: OneBot v11 反向 WebSocket 服务端（RFC 6455 分片重组 + 双向鉴权 + 完整协议）
// =========================================================================
function verifyReverseWsAuth(req, url, token, authStyle) {
  if (!token) return true;
  const auth = String(req.headers.authorization || '').trim();
  let headerToken = '';
  if (/^bearer\s+/i.test(auth)) headerToken = auth.replace(/^bearer\s+/i, '').trim();
  else if (/^token\s+/i.test(auth)) headerToken = auth.replace(/^token\s+/i, '').trim();
  const queryToken = String(url.searchParams.get('access_token') || '').trim();

  if (authStyle === 'header') return headerToken === token;
  if (authStyle === 'query') return queryToken === token;
  return headerToken === token || queryToken === token;
}

function startOneBotReverseWs(initialCfg) {
  let cfg = initialCfg || {};
  const port = clampInt(cfg.onebotListenPort, 18765, 1024, 65535);
  const expectedPath = String(cfg.onebotListenPath || '/onebot/v11/ws').trim() || '/onebot/v11/ws';
  const token = String(cfg.onebotAccessToken || '').trim();
  const authStyle = ['both', 'header', 'query'].includes(cfg.onebotAuthStyle) ? cfg.onebotAuthStyle : 'both';
  const clients = new Set(); // { peer, session }

  activeUpdateConfig = (nextCfg) => {
    cfg = nextCfg || {};
    for (const item of clients) {
      item.session.updateConfig(cfg);
    }
  };

  const refreshDirectReply = () => {
    let last = null;
    for (const item of clients) last = item;
    activeDirectReply = last
      ? (cmd, chunks) => last.session.sendReply({
          scene: cmd.scene,
          userId: cmd.userId,
          groupId: cmd.groupId,
        }, chunks, cmd)
      : null;
  };

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, mode: 'onebot_reverse_ws', clients: clients.size }));
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      if (expectedPath !== '/' && url.pathname !== expectedPath) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!verifyReverseWsAuth(req, url, token, authStyle)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        log('warn', '拒绝未通过鉴权的反向 WS 连接');
        return;
      }
      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      const accept = crypto.createHash('sha1').update(String(key) + WS_MAGIC).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
      try {
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 15_000);
      } catch {}

      const initialSelfId = String(req.headers['x-self-id'] || '').trim();
      let entry = null;

      const peer = attachRfc6455Socket(socket, {
        isClient: false,
        initialData: head,
        onText: (raw) => {
          if (entry) entry.session.handleRawMessage(raw);
        },
        onPong: () => {
          if (entry) entry.session.touchActivity();
        },
        onError: (err) => {
          log('warn', `反向 WS 客户端套接字异常：${err?.message || err}`);
        },
        onClose: () => {
          if (!entry) return;
          entry.session.destroy();
          clients.delete(entry);
          entry = null;
          refreshDirectReply();
          setStatus(
            clients.size ? 'connected' : 'listening',
            clients.size > 0,
            clients.size
              ? `OneBot 反向 WS 已接入 ${clients.size} 个协议端`
              : `等待 OneBot 协议端连入 ws://${DISPLAY_LISTEN_HOST}:${port}${expectedPath}`,
            clients.size === 0 ? { heartbeatOk: false } : {},
          );
          log('warn', `OneBot 反向 WS 客户端已断开（剩余 ${clients.size}）`);
        },
      });

      const session = createOneBotSession(peer, 'onebot_reverse_ws', cfg, { initialSelfId });
      entry = { peer, session };
      clients.add(entry);
      refreshDirectReply();

      setStatus(
        'connected',
        true,
        `OneBot 反向 WS 已接入 ${clients.size} 个协议端${initialSelfId ? ` (QQ:${initialSelfId})` : ''}`,
        initialSelfId ? { selfId: initialSelfId } : {},
      );
      log('info', `OneBot 协议端已连入反向 WS${initialSelfId ? ` (self_id=${initialSelfId})` : ''}`);

      session.startHeartbeat();
      void session.initIdentity();
      peer._flushInitialData();
    } catch (err) {
      log('error', `反向 WS 握手异常：${err?.message || err}`);
      try { socket.destroy(); } catch {}
    }
  });

  server.on('error', (err) => {
    setStatus('error', false, `反向 WS 监听失败 (端口 ${port})：${err.message}`);
    log('error', `反向 WS 监听端口 ${port} 失败：${err.message}`);
  });

  server.listen(port, '0.0.0.0', () => {
    setStatus('listening', false, `监听中：ws://${DISPLAY_LISTEN_HOST}:${port}${expectedPath}（等待协议端连入）`);
    log('info', `OneBot v11 反向 WS 监听已启动：ws://${DISPLAY_LISTEN_HOST}:${port}${expectedPath}`);
  });

  return () => new Promise((resolve) => {
    activeDirectReply = null;
    activeUpdateConfig = null;
    for (const item of clients) {
      try { item.session.destroy(); } catch {}
      try { item.peer.terminate(); } catch {}
    }
    clients.clear();
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

// =========================================================================
// Mode 3: 腾讯官方 QQ 机器人 OpenAPI v2（WebSocket Gateway & Webhook Ed25519）
// =========================================================================
function buildQqEd25519PrivateKey(appSecret) {
  let seed = Buffer.from(String(appSecret || ''), 'utf8');
  if (!seed.length) throw new Error('AppSecret 不能为空');
  while (seed.length < 32) seed = Buffer.concat([seed, seed]);
  seed = seed.subarray(0, 32);
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

function startQqOfficial(cfg) {
  const appId = String(cfg.qqAppId || '').trim();
  const appSecret = String(cfg.qqAppSecret || '').trim();
  const transport = cfg.qqOfficialTransport === 'webhook' ? 'webhook' : 'websocket';
  const apiBase = cfg.qqSandboxApi ? 'https://sandbox.api.sgroup.qq.com' : 'https://api.sgroup.qq.com';

  if (!appId || !appSecret) {
    setStatus('error', false, '请填写腾讯官方 QQ 机器人的 AppID 与 AppSecret');
    log('error', '缺少 QQ 官方机器人 AppID 或 AppSecret');
    return () => {};
  }

  let closed = false;
  let cachedToken = '';
  let tokenExpiresAt = 0;

  async function getAccessToken() {
    if (cachedToken && Date.now() < tokenExpiresAt - 90_000) return cachedToken;
    const res = await fetch('https://bots.qq.com/app/getAppAccessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId, clientSecret: appSecret }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(`获取 QQ AccessToken 失败 (${res.status}): ${JSON.stringify(data)}`);
    }
    cachedToken = String(data.access_token);
    tokenExpiresAt = Date.now() + Math.max(120, Number(data.expires_in) || 7200) * 1000;
    return cachedToken;
  }

  async function sendOfficialReply(scene, openId, msgId, chunks, cmd = {}) {
    const reqId = String(cmd.reqId || '');
    if (isDuplicateSentReq(reqId)) return;
    const token = await getAccessToken();
    const endpoint = scene === 'group'
      ? `${apiBase}/v2/groups/${encodeURIComponent(openId)}/messages`
      : `${apiBase}/v2/users/${encodeURIComponent(openId)}/messages`;

    let chunksSent = 0;
    let lastMsgId = '';
    let ok = true;
    let lastErr = '';
    for (let i = 0; i < chunks.length; i++) {
      const content = String(chunks[i] || '').trim();
      if (!content) continue;
      const payload = { content, msg_type: 0, msg_seq: i + 1 };
      if (msgId) payload.msg_id = msgId;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `QQBot ${token}`,
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        ok = false;
        runtimeState.receiptFailCount += 1;
        const errTxt = await res.text().catch(() => '');
        lastErr = `HTTP ${res.status}: ${errTxt.slice(0, 200)}`;
        log('error', `QQ 官方回发失败 (${res.status}): ${errTxt.slice(0, 240)}`);
      } else {
        chunksSent += 1;
        runtimeState.receiptOkCount += 1;
        const data = await res.json().catch(() => ({}));
        if (data?.id) lastMsgId = String(data.id);
      }
      if (i + 1 < chunks.length) await sleep(350);
    }
    const receipt = {
      reqId,
      ok: ok && chunksSent > 0,
      retcode: ok ? 0 : -1,
      status: ok ? 'ok' : 'failed',
      messageId: lastMsgId,
      error: lastErr,
      chunksSent,
    };
    recordSentReceipt(reqId, receipt);
    emitDelivery(receipt);
    emitStatus({});
  }

  function handleOfficialDispatch(eventType, d) {
    if (!d || typeof d !== 'object') return;
    if (eventType === 'C2C_MESSAGE_CREATE') {
      const openid = String(d.author?.user_openid || d.author?.id || '');
      const text = String(d.content || '').trim();
      const msgId = String(d.id || '');
      dispatchInbound('qq_official', {
        scene: 'private',
        userId: openid,
        userName: openid.slice(0, 10),
        groupId: '',
        messageId: msgId,
        text,
        isAt: true,
      }, (chunks, cmd) => sendOfficialReply('private', openid, msgId, chunks, cmd));
    } else if (eventType === 'GROUP_AT_MESSAGE_CREATE') {
      const groupOpenId = String(d.group_openid || '');
      const memberOpenId = String(d.author?.member_openid || d.author?.id || '');
      const text = String(d.content || '').trim();
      const msgId = String(d.id || '');
      dispatchInbound('qq_official', {
        scene: 'group',
        userId: memberOpenId,
        userName: memberOpenId.slice(0, 10),
        groupId: groupOpenId,
        messageId: msgId,
        text,
        isAt: true,
      }, (chunks, cmd) => sendOfficialReply('group', groupOpenId, msgId, chunks, cmd));
    }
  }

  // --- Sub-mode A: Official Webhook Server with Ed25519 Validation ---
  if (transport === 'webhook') {
    const port = clampInt(cfg.qqWebhookPort, 18766, 1024, 65535);
    const hookPath = String(cfg.qqWebhookPath || '/qq/webhook').trim() || '/qq/webhook';
    let privKey;
    try {
      privKey = buildQqEd25519PrivateKey(appSecret);
    } catch (err) {
      setStatus('error', false, `Ed25519 密钥初始化失败：${err.message}`);
      return () => {};
    }

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, mode: 'qq_official_webhook', path: hookPath }));
        return;
      }
      if (req.method !== 'POST' || (hookPath !== '/' && url.pathname !== hookPath)) {
        res.writeHead(404); res.end(); return;
      }
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1024 * 1024) { res.writeHead(413); res.end(); return; }
      }
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { res.writeHead(400); res.end(); return; }

      if (body.op === 13 && body.d?.plain_token && body.d?.event_ts) {
        const msgBuf = Buffer.from(String(body.d.event_ts) + String(body.d.plain_token), 'utf8');
        const sig = crypto.sign(null, msgBuf, privKey).toString('hex');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ plain_token: String(body.d.plain_token), signature: sig }));
        log('info', '已通过腾讯官方 QQ 机器人 Webhook Ed25519 地址校验');
        return;
      }

      if (body.op === 0 && body.t) {
        handleOfficialDispatch(String(body.t), body.d);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ op: 12, d: 0 }));
    });

    server.on('error', (err) => {
      setStatus('error', false, `官方 Webhook 监听失败 (端口 ${port})：${err.message}`);
      log('error', `官方 Webhook 监听失败：${err.message}`);
    });
    server.listen(port, '0.0.0.0', () => {
      setStatus('connected', true, `官方 Webhook 已就绪：http://${DISPLAY_LISTEN_HOST}:${port}${hookPath}（配合 HTTPS 穿透填写至 q.qq.com）`, {
        vendorHint: 'qq_official_webhook',
      });
      log('info', `QQ 官方机器人 Webhook 监听已启动（Ed25519 校验就绪）：${DISPLAY_LISTEN_HOST}:${port}${hookPath}`);
    });

    return () => new Promise((resolve) => {
      closed = true;
      try { server.close(() => resolve()); } catch { resolve(); }
    });
  }

  // --- Sub-mode B: Official WebSocket Gateway (RFC 6455 Client) ---
  let client = null;
  let hbTimer = null;
  let retryTimer = null;
  let lastSeq = null;
  let backoffMs = 2_500;

  const scheduleGatewayRetry = () => {
    if (closed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      backoffMs = Math.min(30_000, Math.round(backoffMs * 1.6));
      void connectGateway();
    }, backoffMs);
  };

  const connectGateway = async () => {
    if (closed) return;
    try {
      setStatus('connecting', false, '正在向腾讯官方换取 AccessToken 与网关地址…');
      const token = await getAccessToken();
      const gwRes = await fetch(`${apiBase}/gateway`, {
        headers: { Authorization: `QQBot ${token}` },
      });
      const gw = await gwRes.json().catch(() => ({}));
      if (!gwRes.ok || !gw.url) {
        throw new Error(`获取官方 Gateway 失败 (${gwRes.status}): ${JSON.stringify(gw)}`);
      }
      log('info', `连接腾讯官方 QQ 网关：${gw.url}`);

      let currentClient = null;
      currentClient = connectRfc6455Client(gw.url, {
        timeoutMs: 15_000,
        onText: (raw) => {
          if (closed || client !== currentClient) return;
          let pkg;
          try { pkg = JSON.parse(String(raw || '')); } catch { return; }
          if (typeof pkg.s === 'number') lastSeq = pkg.s;
          if (pkg.op === 10) {
            const interval = Math.max(10_000, Number(pkg.d?.heartbeat_interval) || 41250);
            if (hbTimer) clearInterval(hbTimer);
            hbTimer = setInterval(() => {
              if (currentClient?.isOpen()) {
                currentClient.sendText(JSON.stringify({ op: 1, d: lastSeq }));
              }
            }, interval);
            currentClient.sendText(JSON.stringify({
              op: 2,
              d: {
                token: `QQBot ${token}`,
                intents: (1 << 25),
                shard: [0, 1],
                properties: {
                  $os: IS_WIN32 ? 'windows' : 'linux',
                  $browser: 'DimensionAgent',
                  $device: 'DimensionAgentRelay',
                },
              },
            }));
          } else if (pkg.op === 11) {
            emitStatus({ heartbeatOk: true, lastHeartbeatAt: formatLocalTimestamp() });
          } else if (pkg.op === 0) {
            if (pkg.t === 'READY') {
              backoffMs = 2_500;
              const uname = pkg.d?.user?.username || appId;
              setStatus('connected', true, `已连接腾讯官方 QQ 机器人：${uname}`, {
                selfId: String(pkg.d?.user?.id || appId),
                selfName: String(uname),
                vendorHint: 'qq_official_ws',
                heartbeatOk: true,
              });
              log('info', `腾讯官方 QQ 机器人上线成功：${uname}`);
            } else {
              handleOfficialDispatch(String(pkg.t || ''), pkg.d);
            }
          } else if (pkg.op === 7 || pkg.op === 9) {
            try { currentClient?.close(); } catch {}
          }
        },
        onClose: (code) => {
          if (client !== currentClient) return;
          if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
          client = null;
          if (closed) return;
          setStatus('reconnecting', false, `官方网关断开 (${code || 0})，准备重连…`, { heartbeatOk: false });
          log('warn', `官方 QQ 网关断开 (code=${code || 0})，${Math.round(backoffMs / 1000)}秒后重连`);
          scheduleGatewayRetry();
        },
        onError: (err) => {
          if (!closed) log('warn', `官方 QQ 网关异常：${err?.message || err}`);
        },
      });
      client = currentClient;
    } catch (err) {
      if (closed) return;
      setStatus('error', false, err.message);
      log('error', err.message);
      scheduleGatewayRetry();
    }
  };

  void connectGateway();
  return () => {
    closed = true;
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (client) { client.terminate(); client = null; }
  };
}

// =========================================================================
// Mode 4: 通用被动 Webhook 模式（支持可选出站 POST 回调）
// =========================================================================
function startGenericWebhook(cfg) {
  const replyUrl = String(cfg.webhookReplyUrl || '').trim();
  setStatus(
    'connected',
    true,
    replyUrl
      ? `通用 Webhook 中继就绪（出站回调：${replyUrl}）`
      : '通用 Webhook 通道已就绪（通过 /api/dimension/qq-bridge/inbound 接收消息）',
    { vendorHint: 'webhook' },
  );
  log('info', 'QQ / TIM 通用 Webhook 模式已就绪');
  return () => {};
}

// =========================================================================
// 生命周期与 Stdin JSON-Lines 命令主循环
// =========================================================================
function transportConfigSnapshot(c) {
  const cfg = c || {};
  return {
    mode: String(cfg.mode || 'onebot_ws').trim(),
    onebotWsUrl: String(cfg.onebotWsUrl || 'ws://127.0.0.1:3001').trim(),
    onebotAccessToken: String(cfg.onebotAccessToken || '').trim(),
    onebotAuthStyle: ['both', 'header', 'query'].includes(cfg.onebotAuthStyle) ? cfg.onebotAuthStyle : 'both',
    onebotListenPort: clampInt(cfg.onebotListenPort, 18765, 1024, 65535),
    onebotListenPath: String(cfg.onebotListenPath || '/onebot/v11/ws').trim() || '/onebot/v11/ws',
    heartbeatIntervalMs: parseHeartbeatIntervalMs(cfg),
    heartbeatTimeoutMs: parseHeartbeatTimeoutMs(cfg),
    qqAppId: String(cfg.qqAppId || '').trim(),
    qqAppSecret: String(cfg.qqAppSecret || '').trim(),
    qqOfficialTransport: cfg.qqOfficialTransport === 'webhook' ? 'webhook' : 'websocket',
    qqSandboxApi: Boolean(cfg.qqSandboxApi),
    qqWebhookPort: clampInt(cfg.qqWebhookPort, 18766, 1024, 65535),
    qqWebhookPath: String(cfg.qqWebhookPath || '/qq/webhook').trim() || '/qq/webhook',
    webhookReplyUrl: String(cfg.webhookReplyUrl || '').trim(),
  };
}

function hasTransportConfigChanged(prevCfg, nextCfg) {
  const a = transportConfigSnapshot(prevCfg);
  const b = transportConfigSnapshot(nextCfg);
  for (const key of Object.keys(a)) {
    if (a[key] !== b[key]) return true;
  }
  return false;
}

function applyConfig(nextCfg) {
  configChain = configChain.then(async () => {
    if (stopRequested) return;
    const normalizedNext = nextCfg || {};

    // 核心传输参数未变且已有活跃连接实例时，仅原地热更新业务配置，避免加白/改开关强拆健康长连接
    if (config && activeCleanup && !hasTransportConfigChanged(config, normalizedNext)) {
      config = normalizedNext;
      if (activeUpdateConfig) {
        activeUpdateConfig(config);
      }
      log('info', '业务配置已热更新（传输参数未变），保持现有长连接不断开');
      return;
    }

    if (activeCleanup) {
      const cleanup = activeCleanup;
      activeCleanup = null;
      activeDirectReply = null;
      activeUpdateConfig = null;
      try {
        await cleanup();
      } catch (err) {
        log('warn', `停止旧协议实例异常：${err?.message || err}`);
      }
    }
    replyHandlers.clear();
    config = normalizedNext;
    runtimeState.selfId = '';
    runtimeState.selfName = '';
    runtimeState.vendorHint = '';
    runtimeState.heartbeatOk = false;
    runtimeState.lastHeartbeatAt = '';
    runtimeState.lastRttMs = -1;

    const mode = String(config.mode || 'onebot_ws');
    if (mode === 'onebot_ws') activeCleanup = startOneBotForwardWs(config);
    else if (mode === 'onebot_reverse_ws') activeCleanup = startOneBotReverseWs(config);
    else if (mode === 'qq_official') activeCleanup = startQqOfficial(config);
    else activeCleanup = startGenericWebhook(config);
  }).catch((err) => {
    log('error', `应用配置异常：${err?.message || err}`);
  });
}

async function handleHostReply(cmd) {
  const reqId = String(cmd.reqId || '');
  const chunks = Array.isArray(cmd.chunks) ? cmd.chunks.map((x) => String(x || '')).filter(Boolean) : [];
  const images = Array.isArray(cmd.images) ? cmd.images : [];
  const entry = replyHandlers.get(reqId);
  if (entry) {
    replyHandlers.delete(reqId);
    if (chunks.length > 0 || images.length > 0) {
      try {
        await entry.fn(chunks, cmd);
      } catch (err) {
        log('error', `回发消息失败：${err?.message || err}`);
      }
    }
    return;
  }

  // 若未命中短时 reqId 回调表但 OneBot 会话在线，走直连兜底通道
  if (activeDirectReply && (chunks.length > 0 || images.length > 0)) {
    try {
      await activeDirectReply(cmd, chunks);
    } catch (err) {
      log('error', `直连回发消息失败：${err?.message || err}`);
    }
    return;
  }

  // 通用 Webhook 模式的可选出站回调
  const replyUrl = String(config?.webhookReplyUrl || '').trim();
  if (replyUrl && (chunks.length > 0 || images.length > 0)) {
    if (isDuplicateSentReq(reqId)) return;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (config?.webhookToken) headers.Authorization = `Bearer ${config.webhookToken}`;
      const res = await fetch(replyUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          reqId,
          scene: cmd.scene || 'private',
          userId: cmd.userId || '',
          groupId: cmd.groupId || '',
          botId: cmd.botId || '',
          botName: cmd.botName || '',
          replyToMessageId: cmd.replyToMessageId || '',
          replyText: chunks.join('\n\n'),
          chunks,
          images,
        }),
      });
      if (!res.ok) {
        runtimeState.receiptFailCount += 1;
        log('warn', `出站 Webhook 回调返回 ${res.status}`);
        emitDelivery({
          reqId,
          ok: false,
          retcode: res.status,
          status: 'failed',
          error: `HTTP ${res.status}`,
          chunksSent: 0,
        });
      } else {
        runtimeState.receiptOkCount += 1;
        const receipt = { reqId, ok: true, retcode: 0, status: 'ok', chunksSent: chunks.length };
        recordSentReceipt(reqId, receipt);
        emitDelivery(receipt);
      }
      emitStatus({});
    } catch (err) {
      runtimeState.receiptFailCount += 1;
      const errMsg = err?.message || String(err);
      log('error', `出站 Webhook 回调失败：${errMsg}`);
      emitDelivery({ reqId, ok: false, retcode: -1, status: 'failed', error: errMsg, chunksSent: 0 });
      emitStatus({});
    }
  }
}

process.on('uncaughtException', (err) => {
  log('error', `未捕获异常：${err?.message || err}`);
});
process.on('unhandledRejection', (reason) => {
  log('error', `未处理异步拒绝：${reason?.message || reason}`);
});

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (msg.cmd === 'configure') {
    applyConfig(msg.config);
  } else if (msg.cmd === 'reply') {
    void handleHostReply(msg);
  } else if (msg.cmd === 'stop') {
    stopRequested = true;
    const cleanup = activeCleanup;
    activeCleanup = null;
    Promise.resolve(cleanup ? cleanup() : undefined).finally(() => process.exit(0));
  }
});

rl.on('close', () => {
  if (!stopRequested) {
    stopRequested = true;
    const cleanup = activeCleanup;
    activeCleanup = null;
    Promise.resolve(cleanup ? cleanup() : undefined).finally(() => process.exit(0));
  }
});

setStatus(
  'starting',
  false,
  IS_WIN32 ? 'Windows 原生直连中继已启动，等待加载配置…' : '沙盒网关已启动，等待加载配置…',
);
