/*
 * 8 位像素小人「背身举纸书写 → 转身有力投纸入复古像素烤面包机 → 烘烤叮！弹出 → 输入框丝滑逐字输入」动画导演 (ESM)
 * 零外部依赖、零系统彩色 Emoji，纯 1px 精绘像素 SVG + 6 帧专属 <key>-prompt-sheet.png（384×80）。
 * 深度联动 DimensionAgent 的 FastDOM 丝滑流光打字光标（typing-fx.js），烤出提示词时流光光标实时跟手滑行。
 */

const PROMPT_SHEET_BASE_URL = new URL('./pet-sprites/', import.meta.url);
const MIN_WRITE_SHOW_MS = 620;
const LIFT_PAPER_MS = 170;
const WINDUP_MS = 190;
const THROW_FLIGHT_MS = 320;
const TOASTING_MS = 480;
const POP_FLIGHT_MS = 250;
const TOASTER_LINGER_MS = 920;

const reducedMotionQuery = typeof window !== 'undefined'
  ? window.matchMedia?.('(prefers-reduced-motion: reduce)')
  : null;

function isMotionDisabled() {
  if (reducedMotionQuery?.matches) return true;
  if (document.documentElement?.dataset?.motion === 'off') return true;
  return false;
}

/* ── 1. 1px 精绘像素复古烤面包机 SVG（38×32 逻辑像素网格，带独立压杆/指示灯/内槽纸/像素热气） ── */
export const TOASTER_SVG = `
<svg class="wpet-toaster-svg" viewBox="0 0 38 32" width="54" height="45" shape-rendering="crispEdges" aria-hidden="true" focusable="false">
  <!-- 烘烤时顶部飘起的 8-bit 像素热气与金色灵感星芒 -->
  <g class="wpet-toaster-steam">
    <rect class="st-1" x="11" y="2" width="2" height="2"/>
    <rect class="st-2" x="17" y="1" width="2" height="2"/>
    <rect class="st-3" x="23" y="2" width="2" height="2"/>
    <rect class="st-star-1" x="14" y="3" width="1" height="3"/>
    <rect class="st-star-1" x="13" y="4" width="3" height="1"/>
    <rect class="st-star-2" x="21" y="2" width="1" height="3"/>
    <rect class="st-star-2" x="20" y="3" width="3" height="1"/>
  </g>

  <!-- 插入槽口 / 出炉跃起的写字像素纸卡（位于机身背槽与前唇之间） -->
  <g class="wpet-toaster-slot-paper">
    <rect class="sp-out" x="10" y="2" width="14" height="10"/>
    <rect class="sp-fill" x="11" y="3" width="12" height="8"/>
    <rect class="sp-line" x="13" y="5" width="7" height="1"/>
    <rect class="sp-line" x="13" y="7" width="8" height="1"/>
    <rect class="sp-line" x="13" y="9" width="5" height="1"/>
  </g>

  <!-- 顶部深色双插槽槽口 -->
  <rect class="ts-out" x="7" y="7" width="20" height="4"/>
  <rect class="ts-slot" x="8" y="8" width="18" height="2"/>
  <rect class="ts-rim" x="8" y="10" width="18" height="1"/>

  <!-- 烤面包机主体轮廓（1px 圆角像素描边） -->
  <rect class="ts-out" x="5" y="10" width="24" height="1"/>
  <rect class="ts-out" x="4" y="11" width="26" height="17"/>
  <rect class="ts-out" x="5" y="28" width="24" height="1"/>

  <!-- 主体暖白/银灰烤漆填充与立体阴影 -->
  <rect class="ts-body" x="5" y="11" width="24" height="16"/>
  <rect class="ts-top-hi" x="6" y="11" width="22" height="2"/>
  <rect class="ts-side-sh" x="26" y="12" width="3" height="15"/>
  <rect class="ts-bot-sh" x="5" y="25" width="24" height="2"/>

  <!-- 正面金属复古高光条 + 极简槽纹 -->
  <rect class="ts-gloss" x="7" y="14" width="2" height="7"/>
  <rect class="ts-gloss" x="10" y="14" width="1" height="4"/>
  <rect class="ts-panel" x="13" y="15" width="9" height="7"/>
  <rect class="ts-panel-in" x="14" y="16" width="7" height="5"/>
  <rect class="ts-badge-dot" x="15" y="18" width="5" height="1"/>

  <!-- 正面右下小指示灯（待机暗灰 -> 烘烤暖橘金 -> 出炉亮金白） -->
  <rect class="ts-out" x="23" y="21" width="3" height="3"/>
  <rect class="wpet-toaster-led" x="24" y="22" width="1" height="1"/>

  <!-- 底座两只萌萌的像素小橡胶脚 -->
  <rect class="ts-foot" x="7" y="29" width="4" height="2"/>
  <rect class="ts-foot" x="23" y="29" width="4" height="2"/>

  <!-- 右侧压杆轨道槽 -->
  <rect class="ts-out" x="30" y="12" width="2" height="14"/>
  <rect class="ts-track" x="30" y="13" width="1" height="12"/>

  <!-- 右侧独立可动像素压杆手柄（烘烤下压 / 叮！弹起） -->
  <g class="wpet-toaster-lever">
    <rect class="ts-out" x="30" y="12" width="7" height="4"/>
    <rect class="ts-lever" x="31" y="13" width="5" height="2"/>
    <rect class="ts-lever-hi" x="31" y="13" width="4" height="1"/>
  </g>
</svg>
`;

/* ── 2. 独立飞行的 8-bit 折角满字像素纸片 SVG（用于空中抛物线与出炉弹入输入框） ── */
export function createFlyingPaperSvg(isToastedGold = false) {
  const cls = isToastedGold ? 'wpet-fly-paper-svg is-toasted' : 'wpet-fly-paper-svg';
  return `
<svg class="${cls}" viewBox="0 0 18 18" width="24" height="24" shape-rendering="crispEdges" aria-hidden="true" focusable="false">
  <rect class="fp-out" x="1" y="1" width="15" height="16"/>
  <rect class="fp-body" x="2" y="2" width="13" height="14"/>
  <rect class="fp-sh" x="2" y="15" width="10" height="1"/>
  <rect class="fp-sh" x="14" y="2" width="1" height="10"/>
  <!-- 右下折角 -->
  <rect class="fp-fold" x="12" y="13" width="3" height="3"/>
  <rect class="fp-out" x="12" y="12" width="3" height="1"/>
  <rect class="fp-out" x="11" y="13" width="1" height="3"/>
  <!-- 四行像素字迹 -->
  <rect class="fp-ink" x="4" y="4" width="8" height="1"/>
  <rect class="fp-ink" x="4" y="7" width="9" height="1"/>
  <rect class="fp-ink" x="4" y="10" width="7" height="1"/>
  <rect class="fp-ink" x="4" y="13" width="5" height="1"/>
</svg>
`;
}

/* ── 3. 非内置角色的 Canvas 6 帧 384×80 背面写纸+投纸精灵表兜底合成 ── */
const customPromptSheetCache = new Map();

function getCustomFallbackPromptSheetUrl(accentHex = '#6366f1') {
  const key = String(accentHex || '#6366f1');
  if (customPromptSheetCache.has(key)) return customPromptSheetCache.get(key);
  try {
    const FW = 64;
    const FH = 80;
    const canvas = document.createElement('canvas');
    canvas.width = FW * 6;
    canvas.height = FH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.imageSmoothingEnabled = false;

    const out = '#3e2d34';
    const hair = '#4a4358';
    const hairHi = '#706884';
    const cloth = '#f4f1ea';
    const skin = '#feeae0';
    const paper = '#fffdf7';
    const ink = '#3c3634';

    const px = (ox, x, y, w, h, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(ox + x, y, w, h);
    };

    for (let f = 0; f < 6; f++) {
      const ox = f * FW;
      const dy = (f === 1 || f === 3 || f === 5) ? -1 : (f === 4 ? 1 : 0);
      const dx = f === 0 ? -1 : (f === 2 ? 1 : (f === 4 ? -2 : (f === 5 ? -2 : 0)));
      const bx = ox + dx;
      const paperTop = (f < 3 ? 18 : 13) + dy;
      if (f < 5) {
        // 先画肩侧的纸。后画的发梢和袖口自然遮住内侧纸边。
        px(bx, 44, paperTop, 17, 18, out);
        px(bx, 45, paperTop + 1, 15, 16, paper);
        for (let row = 0; row < Math.min(f + 1, 4); row++) {
          px(bx, 49, paperTop + 3 + row * 3, row === f ? 5 : 8, 1, ink);
        }
      }
      // 鞋脚（贴底 y=79）
      px(bx, 24, 67 + dy, 6, 12, out);
      px(bx, 34, 67 + dy, 6, 12, out);
      px(bx, 25, 68 + dy, 4, 10, '#ffffff');
      px(bx, 35, 68 + dy, 4, 10, '#ffffff');
      px(bx, 25, 74 + dy, 4, 4, out);
      px(bx, 35, 74 + dy, 4, 4, out);
      // 躯干与裙摆
      px(bx, 18, 43 + dy, 28, 25, out);
      px(bx, 19, 44 + dy, 26, 23, cloth);
      px(bx, 20, 56 + dy, 24, 3, key);
      // 圆润大头
      px(bx, 15, 11 + dy, 34, 34, out);
      px(bx, 16, 12 + dy, 32, 32, hair);
      if (f <= 3) {
        // 背面：后脑勺天使环 + 垂发
        px(bx, 20, 19 + dy, 24, 2, hairHi);
        px(bx, 18, 42 + dy, 28, 12, hair);
      } else {
        // 正面：元气豆豆眼
        px(bx, 20, 21 + dy, 24, 18, skin);
        px(bx, 24, 27 + dy, 3, 4, '#241e22');
        px(bx, 37, 27 + dy, 3, 4, '#241e22');
        px(bx, 22, 33 + dy, 4, 2, '#fda4af');
        px(bx, 38, 33 + dy, 4, 2, '#fda4af');
      }

      if (f < 5) {
        const wristY = paperTop + (f < 3 ? 6 + f * 3 : 15);
        const shoulderY = 44 + dy;
        for (let y = shoulderY; y >= wristY; y--) {
          const x = 40 + Math.round(10 * (shoulderY - y) / (shoulderY - wristY));
          px(bx, x, y, 6, 1, out);
          px(bx, x + 1, y, 4, 1, cloth);
        }
        px(bx, 50, wristY - 1, 6, 4, out);
        px(bx, 51, wristY, 4, 2, skin);
        if (f < 3) {
          px(bx, 52, wristY - 2, 3, 2, ink);
          px(bx, 54, wristY - 3, 4, 2, key);
        }
      } else {
        // 投掷速度风线与小纸片残影
        px(bx, 9, 24 + dy, 10, 3, key);
        px(bx, 10, 25 + dy, 8, 1, '#ffffff');
        px(bx, 8, 34 + dy, 10, 3, key);
        px(bx, 9, 35 + dy, 8, 1, '#ffffff');
        px(bx, 3, 27 + dy, 7, 6, out);
        px(bx, 4, 28 + dy, 5, 4, paper);
      }
    }

    const url = canvas.toDataURL('image/png');
    customPromptSheetCache.set(key, url);
    return url;
  } catch {
    return '';
  }
}

export function getBuiltinPromptSheetUrl(spriteKey) {
  if (!spriteKey) return '';
  return new URL(`${spriteKey}-prompt-sheet.png`, PROMPT_SHEET_BASE_URL).href;
}

/* ── 4. 动画导演工厂：协调小人背面写纸、烤面包机工作、空中飞纸与输入框逐字输入 ── */
export function createPetPromptDirector({
  hostEl,
  perchEl,
  petBtn,
  sheetEl,
  getSpriteKey,
  getBaseSheetInfo,
  onSpriteFrame,
  restoreBaseSheet,
  onMoodRequest,
} = {}) {
  let destroyed = false;
  let seq = 0;
  let phase = 'idle'; // idle | back-write | lift-paper | turn-windup | power-throw | toasting | toast-pop | typing | done
  let writeLoopTimer = 0;
  let writeFrame = 0;
  let writeStartedAt = 0;
  let toasterEl = null;
  let toasterHideTimer = 0;
  let activePromptSheetUrl = '';
  const activeTimers = new Set();
  const activeEphemerals = new Set();

  function addTimer(fn, ms) {
    const id = window.setTimeout(() => {
      activeTimers.delete(id);
      if (!destroyed) fn();
    }, ms);
    activeTimers.add(id);
    return id;
  }

  function sleep(ms, mySeq) {
    return new Promise((resolve) => {
      addTimer(() => resolve(!destroyed && mySeq === seq), ms);
    });
  }

  function clearEphemerals() {
    for (const el of activeEphemerals) {
      try { el.remove(); } catch {}
    }
    activeEphemerals.clear();
  }

  function stopWriteLoop() {
    if (writeLoopTimer) {
      clearInterval(writeLoopTimer);
      writeLoopTimer = 0;
    }
  }

  function setPromptSpriteFrame(frameIdx) {
    if (!sheetEl) return;
    sheetEl.style.setProperty('--wpet-prompt-frame', String(Math.max(0, Math.min(5, frameIdx))));
    onSpriteFrame?.(frameIdx);
  }

  function activatePromptSheet() {
    if (!sheetEl || !petBtn) return;
    const spriteKey = String(getSpriteKey?.() || '').trim();
    const url = spriteKey ? getBuiltinPromptSheetUrl(spriteKey) : getCustomFallbackPromptSheetUrl();
    activePromptSheetUrl = url;
    sheetEl.classList.remove('is-single-fallback');
    sheetEl.classList.add('is-prompt-sheet');
    if (url) {
      sheetEl.style.backgroundImage = `url("${url}")`;
    }
    petBtn.classList.add('is-prompt-acting');
  }

  function deactivatePromptSheet({ keepStanding = false } = {}) {
    stopWriteLoop();
    if (sheetEl) {
      sheetEl.classList.remove('is-prompt-sheet');
      sheetEl.style.removeProperty('--wpet-prompt-frame');
    }
    if (petBtn) {
      petBtn.classList.remove(
        'is-prompt-writing',
        'is-prompt-lifting',
        'is-prompt-windup',
        'is-prompt-throwing',
        'is-prompt-turning',
        'is-prompt-face-right'
      );
      if (!keepStanding) {
        petBtn.classList.remove('is-prompt-acting');
      }
    }
    activePromptSheetUrl = '';
    try { restoreBaseSheet?.(); } catch {}
  }

  /* ── 烤面包机挂载与智能定位（紧贴输入框上沿，避开小人且面向小人） ── */
  function ensureToaster() {
    if (toasterHideTimer) {
      clearTimeout(toasterHideTimer);
      toasterHideTimer = 0;
    }
    if (toasterEl && toasterEl.isConnected) {
      toasterEl.classList.remove('is-leaving', 'is-toasting', 'is-popping', 'is-catching');
      return toasterEl;
    }
    const el = document.createElement('div');
    el.className = 'wpet-toaster';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = TOASTER_SVG;
    hostEl.append(el);
    toasterEl = el;
    positionToaster();
    // 下一帧触发弹性入场
    requestAnimationFrame(() => {
      if (el.isConnected) el.classList.add('is-visible');
    });
    return el;
  }

  function positionToaster() {
    if (!toasterEl || !hostEl) return { toasterIsRight: false };
    const hostRect = hostEl.getBoundingClientRect();
    const petRect = petBtn.getBoundingClientRect();
    const hostW = hostRect.width || 600;
    const toasterW = 54;
    const isFreePet = perchEl?.classList?.contains('is-free') || perchEl?.classList?.contains('is-dragging');

    let leftPx;
    if (isFreePet || !petRect.width) {
      // 小人被自由拖拽到别处时，烤面包机稳稳坐镇输入框正中上沿
      leftPx = Math.round((hostW - toasterW) / 2);
    } else {
      const petCenterInHost = (petRect.left + petRect.width / 2) - hostRect.left;
      const preferLeftOfPet = petCenterInHost >= hostW * 0.42;
      if (preferLeftOfPet) {
        leftPx = Math.round(petCenterInHost - 34 - toasterW - 22);
      } else {
        leftPx = Math.round(petCenterInHost + 34 + 22);
      }
      leftPx = Math.max(18, Math.min(hostW - toasterW - 18, leftPx));
    }

    toasterEl.style.left = `${leftPx}px`;
    toasterEl.style.right = 'auto';

    const toasterCenterScreenX = hostRect.left + leftPx + toasterW / 2;
    const petCenterScreenX = petRect.left + (petRect.width || 64) / 2;
    const toasterIsRight = toasterCenterScreenX > petCenterScreenX;
    petBtn.classList.toggle('is-prompt-face-right', toasterIsRight);
    return { toasterIsRight };
  }

  function dismissToaster(immediate = false) {
    if (toasterHideTimer) {
      clearTimeout(toasterHideTimer);
      toasterHideTimer = 0;
    }
    if (!toasterEl) return;
    const target = toasterEl;
    if (immediate) {
      target.remove();
      toasterEl = null;
      return;
    }
    target.classList.remove('is-visible', 'is-toasting', 'is-popping', 'is-catching');
    target.classList.add('is-leaving');
    toasterHideTimer = window.setTimeout(() => {
      toasterHideTimer = 0;
      if (target.isConnected) target.remove();
      if (toasterEl === target) toasterEl = null;
    }, 280);
  }

  /* ── 8-bit 像素粒子爆发（用于落入烤面包机 & 砸入输入框发光瞬间） ── */
  function burstPixelSparks(screenX, screenY, { count = 7, gold = true } = {}) {
    if (isMotionDisabled()) return;
    const wrap = document.createElement('div');
    wrap.className = 'wpet-px-burst';
    wrap.style.left = `${Math.round(screenX)}px`;
    wrap.style.top = `${Math.round(screenY)}px`;
    for (let i = 0; i < count; i++) {
      const p = document.createElement('span');
      p.className = gold ? 'wpet-px-spark is-gold' : 'wpet-px-spark';
      const angle = (-Math.PI * 0.92) + (Math.PI * 0.84) * (i / Math.max(1, count - 1)) + ((i % 2 ? 0.12 : -0.12));
      const dist = 18 + (i % 3) * 11;
      p.style.setProperty('--sx', `${Math.round(Math.cos(angle) * dist)}px`);
      p.style.setProperty('--sy', `${Math.round(Math.sin(angle) * dist)}px`);
      p.style.setProperty('--sd', `${(i % 3) * 28}ms`);
      wrap.append(p);
    }
    document.body.append(wrap);
    activeEphemerals.add(wrap);
    addTimer(() => {
      wrap.remove();
      activeEphemerals.delete(wrap);
    }, 460);
  }

  /* ── 高张力物理二次贝塞尔抛物线飞行纸片（支持带残影拖尾） ── */
  function animatePaperFlight({ startX, startY, endX, endY, arcLift = 58, durationMs = THROW_FLIGHT_MS, spinDeg = -390, toastedGold = false, endScale = 0.72 }, mySeq) {
    return new Promise((resolve) => {
      if (destroyed || mySeq !== seq || isMotionDisabled()) {
        resolve(false);
        return;
      }
      const el = document.createElement('div');
      el.className = toastedGold ? 'wpet-flying-paper is-toasted' : 'wpet-flying-paper';
      el.innerHTML = createFlyingPaperSvg(toastedGold);
      document.body.append(el);
      activeEphemerals.add(el);

      const ghosts = [0.42, 0.20].map((op) => {
        const g = document.createElement('div');
        g.className = toastedGold ? 'wpet-flying-paper is-ghost is-toasted' : 'wpet-flying-paper is-ghost';
        g.style.opacity = String(op);
        g.innerHTML = createFlyingPaperSvg(toastedGold);
        document.body.append(g);
        activeEphemerals.add(g);
        return g;
      });

      const midX = (startX + endX) / 2;
      const midY = Math.min(startY, endY) - arcLift;
      const t0 = performance.now();

      const evalPos = (u) => {
        const k = Math.max(0, Math.min(1, u));
        // 缓出加速俯冲感：先有力甩出，后段利落扎进目标
        const ease = 1 - Math.pow(1 - k, 1.45);
        const inv = 1 - ease;
        const x = inv * inv * startX + 2 * inv * ease * midX + ease * ease * endX;
        const y = inv * inv * startY + 2 * inv * ease * midY + ease * ease * endY;
        const rot = spinDeg * ease;
        const scale = 1 - (1 - endScale) * ease;
        return { x, y, rot, scale };
      };

      const step = (now) => {
        if (destroyed || mySeq !== seq) {
          el.remove();
          activeEphemerals.delete(el);
          ghosts.forEach((g) => { g.remove(); activeEphemerals.delete(g); });
          resolve(false);
          return;
        }
        const p = Math.min(1, (now - t0) / durationMs);
        const cur = evalPos(p);
        el.style.transform = `translate3d(${cur.x - 12}px, ${cur.y - 12}px, 0) rotate(${cur.rot.toFixed(1)}deg) scale(${cur.scale.toFixed(3)})`;

        ghosts.forEach((g, idx) => {
          const gp = Math.max(0, p - (idx + 1) * 0.085);
          const pos = evalPos(gp);
          g.style.transform = `translate3d(${pos.x - 12}px, ${pos.y - 12}px, 0) rotate(${pos.rot.toFixed(1)}deg) scale(${(pos.scale * (0.9 - idx * 0.1)).toFixed(3)})`;
          g.style.opacity = p > 0.88 ? String(Math.max(0, (1 - p) * 3.5)) : String(idx === 0 ? 0.36 : 0.18);
        });

        if (p < 1) {
          requestAnimationFrame(step);
        } else {
          el.remove();
          activeEphemerals.delete(el);
          ghosts.forEach((g) => { g.remove(); activeEphemerals.delete(g); });
          resolve(true);
        }
      };
      requestAnimationFrame(step);
    });
  }

  /* ── 烤面包机出炉后，在 #composerInput 中高速丝滑逐字输入（联动流光打字光标！） ── */
  // The composer remains editable throughout the animation. Commit once after the paper lands.
  function pulseComposerCard() {
    const card = document.getElementById('composerCard');
    if (!card) return;
    card.classList.remove('is-toast-infused');
    void card.offsetWidth;
    card.classList.add('is-toast-infused');
    addTimer(() => {
      if (card.isConnected) card.classList.remove('is-toast-infused');
    }, 620);
  }

  /* ── 公共 API：开始背身举纸书写（调模型期间立刻演出） ── */
  function beginWriting() {
    if (destroyed) return 0;
    const mySeq = ++seq;
    clearEphemerals();

    if (isMotionDisabled()) {
      phase = 'back-write';
      writeStartedAt = performance.now();
      return mySeq;
    }

    phase = 'back-write';
    writeStartedAt = performance.now();
    ensureToaster();
    positionToaster();

    // 转身后的第一帧就已经举纸，前三帧循环走笔。
    petBtn.classList.add('is-prompt-turning');
    addTimer(() => {
      if (mySeq !== seq) return;
      petBtn.classList.remove('is-prompt-turning');
    }, 170);

    activatePromptSheet();
    petBtn.classList.add('is-prompt-writing');
    writeFrame = 0;
    setPromptSpriteFrame(0);
    stopWriteLoop();
    writeLoopTimer = window.setInterval(() => {
      if (destroyed || mySeq !== seq || phase !== 'back-write') {
        stopWriteLoop();
        return;
      }
      writeFrame = (writeFrame + 1) % 3;
      setPromptSpriteFrame(writeFrame);
    }, 175);

    return mySeq;
  }

  /* ── 公共 API：写完转身有力投纸进烤面包机 → 烘烤叮！弹出 → 输入框丝滑逐字输入 ── */
  async function finishAndDeliver(promptText, tokenSeq = 0) {
    const clean = String(promptText || '').replace(/\r\n/g, '\n').trim();
    if (destroyed || !clean) return false;

    let mySeq = tokenSeq;
    if (mySeq && (mySeq !== seq || phase !== 'back-write')) return false;
    if (!mySeq) mySeq = beginWriting();

    if (isMotionDisabled()) {
      phase = 'idle';
      return true;
    }

    // 1. 保证至少完整展示一遍「贴在背面写 3 行字」的可爱过程
    const elapsedWrite = performance.now() - writeStartedAt;
    const remainWrite = Math.max(0, MIN_WRITE_SHOW_MS - elapsedWrite);
    if (remainWrite > 0) {
      const ok = await sleep(remainWrite, mySeq);
      if (!ok) return false;
    }

    // 确保处于 Work 模式且输入框可见（提前准备而不抢走文字）
    if (destroyed || mySeq !== seq) return false;

    ensureToaster();
    const { toasterIsRight } = positionToaster();

    // 2. 完稿后略微抬起纸页（Frame 3）
    stopWriteLoop();
    phase = 'lift-paper';
    petBtn.classList.remove('is-prompt-writing');
    petBtn.classList.add('is-prompt-lifting');
    setPromptSpriteFrame(3);
    if (!(await sleep(LIFT_PAPER_MS, mySeq))) return false;

    // 3. 帅气猛转身蓄力后仰高举纸页（Frame 4）
    phase = 'turn-windup';
    petBtn.classList.remove('is-prompt-lifting');
    petBtn.classList.add('is-prompt-turning', 'is-prompt-windup');
    setPromptSpriteFrame(4);
    addTimer(() => {
      if (mySeq === seq) petBtn.classList.remove('is-prompt-turning');
    }, 150);
    if (!(await sleep(WINDUP_MS, mySeq))) return false;

    // 4. 全力前冲甩臂投掷（Frame 5）+ 纸片高弧度有力飞射进烤面包机顶槽！
    phase = 'power-throw';
    petBtn.classList.remove('is-prompt-windup');
    petBtn.classList.add('is-prompt-throwing');
    setPromptSpriteFrame(5);

    const petRect = petBtn.getBoundingClientRect();
    const toasterRect = toasterEl.getBoundingClientRect();
    const startX = toasterIsRight ? petRect.right - 8 : petRect.left + 8;
    const startY = petRect.top + 28;
    const slotX = toasterRect.left + toasterRect.width * 0.45;
    const slotY = toasterRect.top + 11;
    const dist = Math.hypot(slotX - startX, slotY - startY);

    const landed = await animatePaperFlight({
      startX,
      startY,
      endX: slotX,
      endY: slotY,
      arcLift: Math.max(46, Math.min(110, dist * 0.36)),
      durationMs: THROW_FLIGHT_MS,
      spinDeg: toasterIsRight ? 400 : -400,
      toastedGold: false,
      endScale: 0.72,
    }, mySeq);
    if (!landed) return false;

    // 5. 纸片「啪嗒！」落入烤面包机槽口 → 压杆咔哒下压 + 暖金灯亮起 + 嗡嗡烘烤冒像素热气！
    phase = 'toasting';
    burstPixelSparks(slotX, slotY, { count: 5, gold: false });
    if (toasterEl?.isConnected) {
      toasterEl.classList.add('is-catching', 'is-toasting');
      addTimer(() => {
        if (toasterEl?.isConnected) toasterEl.classList.remove('is-catching');
      }, 220);
    }

    // 小人投掷完帅气收势转回正面，保持完整全身站立星星眼期待看着烤面包机工作！
    deactivatePromptSheet({ keepStanding: true });
    onMoodRequest?.('star', { showBadge: true, durationMs: 1600 });

    if (!(await sleep(TOASTING_MS, mySeq))) return false;

    // 6. 「叮！（DING!）」烤面包机压杆哐当弹起 + 金光纸卡跃出俯冲扎入主输入框！
    phase = 'toast-pop';
    const curToasterRect = toasterEl?.isConnected ? toasterEl.getBoundingClientRect() : toasterRect;
    const popStartX = curToasterRect.left + curToasterRect.width * 0.45;
    const popStartY = curToasterRect.top + 8;

    if (toasterEl?.isConnected) {
      toasterEl.classList.remove('is-toasting');
      toasterEl.classList.add('is-popping');
    }
    burstPixelSparks(popStartX, popStartY, { count: 8, gold: true });

    const composer = document.getElementById('composerInput');
    const compRect = composer?.getBoundingClientRect?.();
    const targetX = compRect ? (compRect.left + Math.min(compRect.width * 0.35, 160)) : popStartX;
    const targetY = compRect ? (compRect.top + Math.min(compRect.height * 0.5, 22)) : (popStartY + 34);

    const infused = await animatePaperFlight({
      startX: popStartX,
      startY: popStartY,
      endX: targetX,
      endY: targetY,
      arcLift: 36,
      durationMs: POP_FLIGHT_MS,
      spinDeg: toasterIsRight ? -180 : 180,
      toastedGold: true,
      endScale: 0.46,
    }, mySeq);
    if (!infused) return false;

    // 7. 撞击主输入框爆发金色星芒 + 丝滑逐字输入提示词（实时联动流光打字光标！）
    phase = 'typing';
    burstPixelSparks(targetX, targetY, { count: 7, gold: true });
    pulseComposerCard();

    if (destroyed || mySeq !== seq) return false;

    // 8. 完结提交草稿/按钮状态 + 小人得意欢呼 + 烤面包机优雅退场后回落常态
    phase = 'idle';
    onMoodRequest?.('proud', { showBadge: true, durationMs: 2200 });

    addTimer(() => {
      if (mySeq === seq && phase === 'idle') {
        petBtn?.classList?.remove('is-prompt-acting');
        dismissToaster(false);
      }
    }, TOASTER_LINGER_MS);

    return true;
  }

  /* ── 公共 API：中断/失败时立即安全恢复正面姿态与退场 ── */
  function abort(tokenSeq = 0) {
    if (tokenSeq && tokenSeq !== seq) return;
    seq += 1;
    phase = 'idle';
    clearEphemerals();
    deactivatePromptSheet();
    dismissToaster(false);
  }

  function isActing() {
    return phase !== 'idle';
  }

  function getState() {
    return {
      phase,
      hasToaster: Boolean(toasterEl && toasterEl.isConnected),
      toasterClasses: toasterEl ? [...toasterEl.classList] : [],
      petPromptActing: Boolean(petBtn?.classList?.contains('is-prompt-acting')),
      promptSheetUrl: activePromptSheetUrl,
      promptFrame: sheetEl?.style?.getPropertyValue('--wpet-prompt-frame') || '',
      faceRight: Boolean(petBtn?.classList?.contains('is-prompt-face-right')),
    };
  }

  function destroy() {
    destroyed = true;
    seq += 1;
    phase = 'idle';
    stopWriteLoop();
    for (const id of activeTimers) clearTimeout(id);
    activeTimers.clear();
    clearEphemerals();
    deactivatePromptSheet();
    dismissToaster(true);
  }

  return {
    beginWriting,
    finishAndDeliver,
    abort,
    isActing,
    positionToaster,
    getState,
    destroy,
  };
}

/* 鼠族群主派单与收件 */
export function createHiveToasterRelay() {
  let destroyed = false;
  let seq = 0;
  const activeTimers = new Set();
  const activeEphemerals = new Set();

  function addTimer(fn, ms) {
    const id = window.setTimeout(() => {
      activeTimers.delete(id);
      if (!destroyed) fn();
    }, ms);
    activeTimers.add(id);
    return id;
  }

  function sleep(ms, mySeq) {
    return new Promise((resolve) => {
      addTimer(() => resolve(!destroyed && mySeq === seq), ms);
    });
  }

  function burstSparks(screenX, screenY, { count = 7, gold = true } = {}) {
    if (destroyed || isMotionDisabled()) return;
    const wrap = document.createElement('div');
    wrap.className = 'wpet-px-burst';
    wrap.style.left = `${Math.round(screenX)}px`;
    wrap.style.top = `${Math.round(screenY)}px`;
    for (let i = 0; i < count; i++) {
      const p = document.createElement('span');
      p.className = gold ? 'wpet-px-spark is-gold' : 'wpet-px-spark';
      const angle = (-Math.PI * 0.92) + (Math.PI * 0.84) * (i / Math.max(1, count - 1)) + (i % 2 ? 0.14 : -0.14);
      const dist = 16 + (i % 3) * 9;
      p.style.setProperty('--sx', `${Math.round(Math.cos(angle) * dist)}px`);
      p.style.setProperty('--sy', `${Math.round(Math.sin(angle) * dist)}px`);
      p.style.setProperty('--sd', `${(i % 3) * 26}ms`);
      wrap.append(p);
    }
    document.body.append(wrap);
    activeEphemerals.add(wrap);
    addTimer(() => {
      wrap.remove();
      activeEphemerals.delete(wrap);
    }, 440);
  }

  function flyPaper({ startX, startY, endX, endY, arcLift = 48, durationMs = 310, spinDeg = 320, toastedGold = false, endScale = 0.72 }, mySeq) {
    return new Promise((resolve) => {
      if (destroyed || mySeq !== seq || isMotionDisabled()) {
        resolve(false);
        return;
      }
      const el = document.createElement('div');
      el.className = toastedGold ? 'wpet-flying-paper is-toasted' : 'wpet-flying-paper';
      el.innerHTML = createFlyingPaperSvg(toastedGold);
      document.body.append(el);
      activeEphemerals.add(el);

      const ghosts = [0.40, 0.18].map((op) => {
        const g = document.createElement('div');
        g.className = toastedGold ? 'wpet-flying-paper is-ghost is-toasted' : 'wpet-flying-paper is-ghost';
        g.style.opacity = String(op);
        g.innerHTML = createFlyingPaperSvg(toastedGold);
        document.body.append(g);
        activeEphemerals.add(g);
        return g;
      });

      const midX = (startX + endX) / 2;
      const midY = Math.min(startY, endY) - arcLift;
      const t0 = performance.now();

      const evalPos = (u) => {
        const k = Math.max(0, Math.min(1, u));
        const ease = 1 - Math.pow(1 - k, 1.45);
        const inv = 1 - ease;
        return {
          x: inv * inv * startX + 2 * inv * ease * midX + ease * ease * endX,
          y: inv * inv * startY + 2 * inv * ease * midY + ease * ease * endY,
          rot: spinDeg * ease,
          scale: 1 - (1 - endScale) * ease,
        };
      };

      const step = (now) => {
        if (destroyed || mySeq !== seq) {
          el.remove();
          activeEphemerals.delete(el);
          ghosts.forEach((g) => { g.remove(); activeEphemerals.delete(g); });
          resolve(false);
          return;
        }
        const p = Math.min(1, (now - t0) / durationMs);
        const cur = evalPos(p);
        el.style.transform = `translate3d(${cur.x - 12}px, ${cur.y - 12}px, 0) rotate(${cur.rot.toFixed(1)}deg) scale(${cur.scale.toFixed(3)})`;
        ghosts.forEach((g, idx) => {
          const gp = Math.max(0, p - (idx + 1) * 0.085);
          const pos = evalPos(gp);
          g.style.transform = `translate3d(${pos.x - 12}px, ${pos.y - 12}px, 0) rotate(${pos.rot.toFixed(1)}deg) scale(${(pos.scale * (0.9 - idx * 0.1)).toFixed(3)})`;
          g.style.opacity = p > 0.88 ? String(Math.max(0, (1 - p) * 3.5)) : String(idx === 0 ? 0.34 : 0.16);
        });
        if (p < 1) {
          requestAnimationFrame(step);
        } else {
          el.remove();
          activeEphemerals.delete(el);
          ghosts.forEach((g) => { g.remove(); activeEphemerals.delete(g); });
          resolve(true);
        }
      };
      requestAnimationFrame(step);
    });
  }

  function pulseNode(el, cls, ms = 680) {
    if (!el || !el.isConnected) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    addTimer(() => {
      if (el.isConnected) el.classList.remove(cls);
    }, ms);
  }

  function clearToasterStates(toasterEl) {
    if (!toasterEl || !toasterEl.isConnected) return;
    toasterEl.classList.remove('is-catching', 'is-toasting', 'is-popping');
  }

  function getPoint(el, rx = 0.5, ry = 0.45) {
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.left + r.width * rx, y: r.top + r.height * ry, rect: r };
  }

  /* 群主派发任务：群主投纸 -> 复古烤面包机下压冒热气烘烤 -> 叮！金光纸卡抛射至鼠鼠蜂巢工位框 */
  async function playDispatch({ leaderEl, toasterEl, targetEl, onDelivered } = {}) {
    if (destroyed || isMotionDisabled()) {
      onDelivered?.();
      return false;
    }
    const mySeq = ++seq;
    const tPt = getPoint(toasterEl, 0.46, 0.28);
    if (!tPt) {
      onDelivered?.();
      return false;
    }
    const lPt = getPoint(leaderEl, 0.52, 0.42) || { x: tPt.x - 42, y: tPt.y + 8 };

    clearToasterStates(toasterEl);
    pulseNode(leaderEl, 'is-hive-throwing', 360);

    const threw = await flyPaper({
      startX: lPt.x,
      startY: lPt.y,
      endX: tPt.x,
      endY: tPt.y,
      arcLift: 30,
      durationMs: 240,
      spinDeg: 280,
      toastedGold: false,
      endScale: 0.72,
    }, mySeq);
    if (!threw) return false;

    // 接纸咔哒下压 + 烘烤冒热气
    burstSparks(tPt.x, tPt.y, { count: 5, gold: false });
    if (toasterEl?.isConnected) {
      toasterEl.classList.add('is-catching', 'is-toasting');
      addTimer(() => toasterEl.classList.remove('is-catching'), 200);
    }
    if (!(await sleep(360, mySeq))) return false;

    // 叮！压杆弹起 + 金光任务卡抛射至目标鼠鼠蜂巢框
    const popPt = getPoint(toasterEl, 0.46, 0.24) || tPt;
    if (toasterEl?.isConnected) {
      toasterEl.classList.remove('is-toasting');
      toasterEl.classList.add('is-popping');
    }
    burstSparks(popPt.x, popPt.y, { count: 8, gold: true });

    const dstPt = getPoint(targetEl, 0.5, 0.36) || { x: popPt.x + 12, y: popPt.y + 92 };
    const dist = Math.hypot(dstPt.x - popPt.x, dstPt.y - popPt.y);
    const landed = await flyPaper({
      startX: popPt.x,
      startY: popPt.y,
      endX: dstPt.x,
      endY: dstPt.y,
      arcLift: Math.max(36, Math.min(82, dist * 0.28)),
      durationMs: 300,
      spinDeg: dstPt.x >= popPt.x ? 260 : -260,
      toastedGold: true,
      endScale: 0.62,
    }, mySeq);
    if (!landed) return false;

    burstSparks(dstPt.x, dstPt.y, { count: 7, gold: true });
    pulseNode(targetEl, 'is-hive-received', 900);
    onDelivered?.();

    addTimer(() => {
      if (mySeq === seq) clearToasterStates(toasterEl);
    }, 360);
    return true;
  }

  /* 群主接收汇报：鼠鼠在工位框里一跳甩出汇报单 -> 飞入群主烤面包机烘烤汇总 -> 叮！群主星芒收件 */
  async function playReceive({ sourceEl, toasterEl, leaderEl, onReceived } = {}) {
    if (destroyed || isMotionDisabled()) {
      onReceived?.();
      return false;
    }
    const mySeq = ++seq;
    const tPt = getPoint(toasterEl, 0.46, 0.28);
    if (!tPt) {
      onReceived?.();
      return false;
    }
    const srcPt = getPoint(sourceEl, 0.5, 0.34) || { x: tPt.x + 24, y: tPt.y + 96 };
    const lPt = getPoint(leaderEl, 0.52, 0.42) || { x: tPt.x - 42, y: tPt.y + 8 };

    clearToasterStates(toasterEl);
    pulseNode(sourceEl, 'is-hive-reporting', 480);

    const dist = Math.hypot(tPt.x - srcPt.x, tPt.y - srcPt.y);
    const landed = await flyPaper({
      startX: srcPt.x,
      startY: srcPt.y,
      endX: tPt.x,
      endY: tPt.y,
      arcLift: Math.max(40, Math.min(88, dist * 0.30)),
      durationMs: 310,
      spinDeg: tPt.x >= srcPt.x ? 300 : -300,
      toastedGold: false,
      endScale: 0.72,
    }, mySeq);
    if (!landed) return false;

    burstSparks(tPt.x, tPt.y, { count: 6, gold: false });
    if (toasterEl?.isConnected) {
      toasterEl.classList.add('is-catching', 'is-toasting');
      addTimer(() => toasterEl.classList.remove('is-catching'), 200);
    }
    if (!(await sleep(340, mySeq))) return false;

    const popPt = getPoint(toasterEl, 0.46, 0.24) || tPt;
    if (toasterEl?.isConnected) {
      toasterEl.classList.remove('is-toasting');
      toasterEl.classList.add('is-popping');
    }
    burstSparks(popPt.x, popPt.y, { count: 8, gold: true });

    const delivered = await flyPaper({
      startX: popPt.x,
      startY: popPt.y,
      endX: lPt.x,
      endY: lPt.y,
      arcLift: 28,
      durationMs: 220,
      spinDeg: -220,
      toastedGold: true,
      endScale: 0.58,
    }, mySeq);
    if (!delivered) return false;

    burstSparks(lPt.x, lPt.y, { count: 7, gold: true });
    pulseNode(leaderEl, 'is-hive-received', 900);
    onReceived?.();

    addTimer(() => {
      if (mySeq === seq) clearToasterStates(toasterEl);
    }, 360);
    return true;
  }

  function destroy() {
    destroyed = true;
    seq += 1;
    for (const id of activeTimers) clearTimeout(id);
    activeTimers.clear();
    for (const el of activeEphemerals) {
      try { el.remove(); } catch {}
    }
    activeEphemerals.clear();
  }

  return {
    playDispatch,
    playReceive,
    destroy,
  };
}
