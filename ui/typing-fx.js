// DimensionAgent · 丝滑流光打字光标 & 五级水墨流式吐字引擎 (ESM)
// 适配自 Antigravity Obsidian Prism (smooth-caret.js + stream-choreography.js)：
//   1. 输入侧：FastDOM Measure/Mutate 分离的丝滑流光光标，原生支持 <textarea>（镜像精准测距，零闪烁/支持中文 IME/自动换行/滚动裁剪）与 contenteditable
//   2. 输出侧：基于 CSS Custom Highlight API (CSS.highlights) 的五级水墨流式淡入（零 DOM 包裹、零回流），覆盖 Chat、Work 过程/回复、深度思考与桌宠旁聊

const STREAM_FADE_MS = 300;
const STREAM_FADE_STEP_MS = 60;
const STREAM_BATCH_MS = 52;
const MAX_FADE_RANGES = 48;
const HIGHLIGHT_NAMES = [0, 1, 2, 3, 4].map((i) => `dim-stream-f${i}`);

const TARGET_INPUT_SELECTOR = '#composerInput, textarea.wpet-input, [data-dim-smooth-caret-target="1"]';
const MODIFIER_ONLY_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock']);
const MIRROR_STYLE_PROPS = [
  'direction',
  'boxSizing',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'fontStretch',
  'lineHeight',
  'letterSpacing',
  'wordSpacing',
  'textIndent',
  'textTransform',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderTopStyle',
  'borderRightStyle',
  'borderBottomStyle',
  'borderLeftStyle',
  'tabSize',
  'wordBreak',
  'overflowWrap',
];

const reducedMotionQuery = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : null;

function isTypingFxEnabled() {
  const html = document.documentElement;
  if (!html) return false;
  if (reducedMotionQuery?.matches) return false;
  if (html.dataset.motion === 'off') return false;
  if (html.dataset.smoothTyping === 'off') return false;
  return true;
}

function isFullMotionMode() {
  const html = document.documentElement;
  if (!html || reducedMotionQuery?.matches) return false;
  return (html.dataset.motion || 'full') === 'full';
}

function snapDevicePx(value, dpr = 1) {
  const v = Number(value) || 0;
  const d = Number.isFinite(Number(dpr)) && Number(dpr) > 0 ? Math.min(4, Number(dpr)) : 1;
  return +(Math.round(v * d) / d).toFixed(3);
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function setAttrIfChanged(el, attr, val) {
  if (!el) return;
  if (el.getAttribute(attr) !== val) el.setAttribute(attr, val);
}

/* ═══════════════════════════════════════════════════════════════════════
 * 1. FastDOM 丝滑流光打字光标引擎（支持 <textarea> 离屏镜像精测 + contenteditable）
 * ═══════════════════════════════════════════════════════════════════════ */
function createSmoothCaretEngine() {
  let started = false;
  let caretRaf = 0;
  let typingTimer = 0;
  let pendingTyping = false;
  let pendingRefreshMetrics = false;
  let pendingScroll = false;
  let metricsEpoch = 1;
  let resizeObserver = null;
  let mirrorEl = null;
  let mirrorTextNode = null;
  let mirrorMarkerEl = null;

  const styleCache = new WeakMap();
  const sigCache = new WeakMap();
  const prevStateMap = new WeakMap();
  const caretNodeMap = new WeakMap();
  const observedInputs = new WeakSet();

  function ensureMirror() {
    if (mirrorEl && mirrorEl.isConnected) return mirrorEl;
    mirrorEl = document.createElement('div');
    mirrorEl.className = 'dim-caret-mirror';
    mirrorEl.setAttribute('aria-hidden', 'true');
    mirrorEl.style.cssText =
      'position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;' +
      'white-space:pre-wrap;word-wrap:break-word;box-sizing:border-box;contain:layout style;';
    mirrorTextNode = document.createTextNode('');
    mirrorMarkerEl = document.createElement('span');
    mirrorMarkerEl.textContent = '\u200b';
    mirrorEl.append(mirrorTextNode, mirrorMarkerEl);
    document.body?.appendChild(mirrorEl);
    return mirrorEl;
  }

  function getCachedStyle(el, forceRefresh = false) {
    let rec = styleCache.get(el);
    if (rec && !forceRefresh && rec.epoch === metricsEpoch) return rec;
    const cs = getComputedStyle(el);
    const props = {};
    for (const k of MIRROR_STYLE_PROPS) props[k] = cs[k];
    const fontSize = parseFloat(cs.fontSize) || 14;
    const rawLineH = parseFloat(cs.lineHeight);
    const lineHeight = Number.isFinite(rawLineH) && rawLineH > 0 ? rawLineH : fontSize * 1.45;
    const caretHeight = Math.max(15, Math.min(28, Math.round(Math.min(lineHeight, fontSize * 1.32))));
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const padRight = parseFloat(cs.paddingRight) || 0;
    const borderTop = parseFloat(cs.borderTopWidth) || 0;
    const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
    rec = {
      epoch: metricsEpoch,
      props,
      fontSize,
      lineHeight,
      caretHeight,
      padTop,
      padBottom,
      padLeft,
      padRight,
      borderTop,
      borderLeft,
    };
    styleCache.set(el, rec);
    return rec;
  }

  function isEligibleInput(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    if (el.disabled || el.readOnly) return false;
    return Boolean(el.matches?.(TARGET_INPUT_SELECTOR));
  }

  function observeInputResize(el) {
    if (!resizeObserver || observedInputs.has(el)) return;
    observedInputs.add(el);
    try { resizeObserver.observe(el); } catch {}
  }

  function hideCaretFor(el) {
    if (!el) return;
    if (el.hasAttribute('data-dim-smooth-caret')) el.removeAttribute('data-dim-smooth-caret');
    const host = el.parentElement;
    if (!host) return;
    const caret = caretNodeMap.get(host) || host.querySelector(':scope > .dim-smooth-caret');
    if (caret) {
      if (caret.hasAttribute('data-dim-caret-visible')) caret.removeAttribute('data-dim-caret-visible');
      if (caret.hasAttribute('data-dim-caret-typing')) caret.removeAttribute('data-dim-caret-typing');
    }
  }

  function teardown() {
    if (typingTimer) {
      clearTimeout(typingTimer);
      typingTimer = 0;
    }
    if (caretRaf) {
      cancelAnimationFrame(caretRaf);
      caretRaf = 0;
    }
    pendingTyping = false;
    pendingRefreshMetrics = false;
    pendingScroll = false;
    document.querySelectorAll('.dim-smooth-caret').forEach((n) => n.remove());
    document.querySelectorAll('[data-dim-smooth-caret]').forEach((n) => n.removeAttribute('data-dim-smooth-caret'));
    document.querySelectorAll('[data-dim-caret-host]').forEach((n) => n.removeAttribute('data-dim-caret-host'));
    if (mirrorEl && mirrorEl.isConnected) mirrorEl.remove();
    mirrorEl = null;
    mirrorTextNode = null;
    mirrorMarkerEl = null;
  }

  function measureTextareaCaret(ta, refreshMetrics) {
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : -1;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : -1;
    if (start < 0 || start !== end) return { collapsed: false };

    const taRect = ta.getBoundingClientRect();
    if (!taRect || taRect.width <= 0 || taRect.height <= 0) return { collapsed: false };

    const met = getCachedStyle(ta, refreshMetrics);
    const mirror = ensureMirror();
    for (const k of MIRROR_STYLE_PROPS) {
      if (k === 'boxSizing') continue;
      if (mirror.style[k] !== met.props[k]) mirror.style[k] = met.props[k];
    }
    // 统一 border-box 并严格对齐 padding-box 宽度（clientWidth + 左右边框）
    const borderL = ta.clientLeft || met.borderLeft || 0;
    const borderT = ta.clientTop || met.borderTop || 0;
    const borderR = parseFloat(met.props.borderRightWidth) || 0;
    mirror.style.boxSizing = 'border-box';
    mirror.style.width = `${Math.max(1, ta.clientWidth + borderL + borderR)}px`;

    const beforeText = (ta.value || '').slice(0, start);
    mirrorTextNode.nodeValue = beforeText;

    const markerLeft = mirrorMarkerEl.offsetLeft;
    const markerTop = mirrorMarkerEl.offsetTop;
    const markerH = mirrorMarkerEl.offsetHeight || met.caretHeight;

    const scrollLeft = ta.scrollLeft || 0;
    const scrollTop = ta.scrollTop || 0;
    const relX = markerLeft - scrollLeft;
    const relY = markerTop - scrollTop;

    // 垂直微调使 2px 光标在行高内视觉居中
    const h = Math.max(15, Math.min(28, Math.round(Math.min(markerH, met.caretHeight))));
    const yAdjust = Math.max(0, Math.round((markerH - h) / 2));

    const visTop = Math.max(0, met.padTop - 4);
    const visBottom = (ta.clientHeight || taRect.height) - Math.max(0, met.padBottom - 6);
    if (relY + yAdjust + h < visTop || relY + yAdjust > visBottom + 4) {
      return { collapsed: false };
    }
    if (relX < Math.max(0, met.padLeft - 4) || relX > ta.clientWidth + 4) {
      return { collapsed: false };
    }

    return {
      collapsed: true,
      left: taRect.left + borderL + relX,
      top: taRect.top + borderT + relY + yAdjust,
      height: h,
      isEmpty: (ta.value || '').length === 0,
    };
  }

  function measureContentEditableCaret(ed, refreshMetrics) {
    const sel = document.getSelection?.();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return { collapsed: false };
    const range = sel.getRangeAt(0);
    if (!range || !ed.contains(range.startContainer)) return { collapsed: false };
    const rects = range.getClientRects?.() || [];
    const r0 = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect?.();
    const met = getCachedStyle(ed, refreshMetrics);
    if (r0 && r0.height > 0 && (r0.left > 0 || r0.top > 0)) {
      return {
        collapsed: true,
        left: r0.left,
        top: r0.top,
        height: Math.max(15, Math.min(28, r0.height)),
        isEmpty: (ed.textContent || '').replace(/\u200b/g, '').length === 0,
      };
    }
    const edRect = ed.getBoundingClientRect();
    return {
      collapsed: true,
      left: edRect.left + met.padLeft + met.borderLeft,
      top: edRect.top + met.padTop + met.borderTop,
      height: met.caretHeight,
      isEmpty: (ed.textContent || '').replace(/\u200b/g, '').length === 0,
    };
  }

  function sync(isTypingEvent = false, refreshMetrics = false, isScroll = false) {
    if (!isTypingFxEnabled()) {
      teardown();
      return;
    }

    const activeEl = document.activeElement;
    const allTargets = document.querySelectorAll(TARGET_INPUT_SELECTOR);
    const snapshot = [];

    // ── Phase 1: Measure (只读布局) ──
    for (const el of allTargets) {
      const host = el.parentElement;
      if (!host) continue;
      observeInputResize(el);
      const isFocused = activeEl === el && isEligibleInput(el);
      if (!isFocused) {
        sigCache.delete(el);
        const cachedCaret = caretNodeMap.get(host);
        const wasShown = Boolean(
          el.hasAttribute('data-dim-smooth-caret') ||
          cachedCaret?.getAttribute('data-dim-caret-visible') === '1'
        );
        if (wasShown) snapshot.push({ el, host, isFocused: false });
        continue;
      }

      const isTextarea = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';
      const val = isTextarea ? (el.value || '') : (el.textContent || '');
      const selStart = isTextarea ? (el.selectionStart ?? -1) : -1;
      const selEnd = isTextarea ? (el.selectionEnd ?? -1) : -1;
      const sLeft = el.scrollLeft || 0;
      const sTop = el.scrollTop || 0;
      const prevSig = sigCache.get(el);
      let scrolledOnly = false;

      if (!refreshMetrics && prevSig && prevSig.epoch === metricsEpoch && isTextarea) {
        const sameTextAndSel =
          prevSig.selStart === selStart &&
          prevSig.selEnd === selEnd &&
          prevSig.valLen === val.length &&
          prevSig.head === val.slice(Math.max(0, selStart - 16), selStart);
        if (sameTextAndSel) {
          const sameScroll = prevSig.sLeft === sLeft && prevSig.sTop === sTop && prevSig.w === el.clientWidth;
          if (sameScroll) {
            if (isTypingEvent) {
              snapshot.push({ el, host, isFocused: true, typingTouchOnly: true });
            }
            continue;
          }
          scrolledOnly = true;
        }
      }

      const measured = isTextarea
        ? measureTextareaCaret(el, refreshMetrics)
        : measureContentEditableCaret(el, refreshMetrics);
      const hostRect = measured.collapsed ? host.getBoundingClientRect() : null;

      sigCache.set(el, {
        epoch: metricsEpoch,
        selStart,
        selEnd,
        valLen: val.length,
        head: val.slice(Math.max(0, selStart - 16), selStart),
        sLeft,
        sTop,
        w: el.clientWidth,
      });

      snapshot.push({
        el,
        host,
        isFocused: true,
        measured,
        hostRect,
        clientLeft: host.clientLeft || 0,
        clientTop: host.clientTop || 0,
        hostScrollLeft: host.scrollLeft || 0,
        hostScrollTop: host.scrollTop || 0,
        scrolledOnly,
      });
    }

    if (!snapshot.length) return;

    // ── Phase 2: Mutate (只写样式) ──
    const dpr = Number(window.devicePixelRatio) || 1;
    for (const item of snapshot) {
      const { el, host, isFocused, measured, hostRect, clientLeft, clientTop, hostScrollLeft, hostScrollTop, scrolledOnly, typingTouchOnly } = item;
      if (typingTouchOnly) {
        const caret = caretNodeMap.get(host) || host.querySelector(':scope > .dim-smooth-caret');
        if (caret && caret.getAttribute('data-dim-caret-visible') === '1') {
          setAttrIfChanged(caret, 'data-dim-caret-typing', '1');
          if (typingTimer) clearTimeout(typingTimer);
          typingTimer = setTimeout(() => {
            typingTimer = 0;
            if (caret.isConnected) caret.removeAttribute('data-dim-caret-typing');
          }, 420);
        }
        continue;
      }
      if (!isFocused || !measured?.collapsed || !hostRect) {
        hideCaretFor(el);
        continue;
      }

      setAttrIfChanged(host, 'data-dim-caret-host', '1');
      let caret = caretNodeMap.get(host);
      if (!caret || caret.parentElement !== host) caret = host.querySelector(':scope > .dim-smooth-caret');
      if (!caret) {
        caret = document.createElement('div');
        caret.className = 'dim-smooth-caret';
        caret.setAttribute('aria-hidden', 'true');
        host.appendChild(caret);
      }
      caretNodeMap.set(host, caret);

      const x = snapDevicePx(measured.left - hostRect.left - clientLeft + hostScrollLeft, dpr);
      const y = snapDevicePx(measured.top - hostRect.top - clientTop + hostScrollTop, dpr);
      const h = Math.max(15, snapDevicePx(measured.height || 18, dpr));
      const wasVisible = caret.getAttribute('data-dim-caret-visible') === '1';
      const prev = prevStateMap.get(caret);
      const clearedToEmpty = Boolean(prev && prev.isEmpty === false && measured.isEmpty);

      if (!wasVisible || clearedToEmpty || scrolledOnly) {
        caret.style.transition = 'none';
        caret.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        caret.style.height = `${h}px`;
        requestAnimationFrame(() => {
          if (caret.isConnected) caret.style.transition = '';
        });
      } else {
        if (!prev || prev.x !== x || prev.y !== y) {
          caret.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
        if (!prev || prev.h !== h) {
          caret.style.height = `${h}px`;
        }
      }
      prevStateMap.set(caret, { x, y, h, isEmpty: measured.isEmpty });

      setAttrIfChanged(caret, 'data-dim-caret-visible', '1');
      setAttrIfChanged(el, 'data-dim-smooth-caret', '1');

      if (isTypingEvent) {
        setAttrIfChanged(caret, 'data-dim-caret-typing', '1');
        if (typingTimer) clearTimeout(typingTimer);
        typingTimer = setTimeout(() => {
          typingTimer = 0;
          if (caret.isConnected) caret.removeAttribute('data-dim-caret-typing');
        }, 420);
      } else if (prev && (prev.x !== x || prev.y !== y) && typeof caret.getAnimations === 'function') {
        for (const anim of caret.getAnimations()) {
          if (anim && anim.animationName === 'dim-caret-blink') anim.currentTime = 0;
        }
      }
    }
  }

  function queue(isTyping = false, immediate = false, refreshMetrics = false, isScroll = false) {
    if (!isTypingFxEnabled()) {
      teardown();
      return;
    }
    if (isTyping) pendingTyping = true;
    if (refreshMetrics) pendingRefreshMetrics = true;
    if (isScroll) pendingScroll = true;

    if (immediate) {
      if (caretRaf) {
        cancelAnimationFrame(caretRaf);
        caretRaf = 0;
      }
      const t = pendingTyping || isTyping;
      const r = pendingRefreshMetrics || refreshMetrics;
      const s = pendingScroll || isScroll;
      pendingTyping = false;
      pendingRefreshMetrics = false;
      pendingScroll = false;
      sync(t, r, s);
      return;
    }
    if (caretRaf) cancelAnimationFrame(caretRaf);
    caretRaf = requestAnimationFrame(() => {
      caretRaf = 0;
      const t = pendingTyping;
      const r = pendingRefreshMetrics;
      const s = pendingScroll;
      pendingTyping = false;
      pendingRefreshMetrics = false;
      pendingScroll = false;
      sync(t, r, s);
    });
  }

  function onCaretEvent(ev) {
    const type = ev?.type || '';
    if ((type === 'keydown' || type === 'keyup') && ev?.key && MODIFIER_ONLY_KEYS.has(ev.key)) return;
    const ae = document.activeElement;
    if (type === 'scroll' || type === 'selectionchange' || type === 'keydown' || type === 'keyup') {
      if (!isEligibleInput(ae)) return;
      if (type === 'scroll' && ev.target !== ae) return;
    }
    if (type === 'focusin' && !isEligibleInput(ev.target)) return;
    if (type === 'focusout') {
      queue(false, true, false, false);
      return;
    }
    const isTyping = type === 'input' || type === 'keyup' || type === 'compositionupdate' || type === 'compositionend';
    const immediate = type === 'focusin' || type === 'mouseup' || type === 'scroll';
    queue(isTyping, immediate, type === 'focusin', type === 'scroll');
  }

  function bumpMetrics() {
    metricsEpoch += 1;
    queue(false, false, true, false);
  }

  function start() {
    if (started) return;
    started = true;
    const passiveCap = { capture: true, passive: true };
    for (const [ev, opt] of [
      ['input', true],
      ['keydown', true],
      ['keyup', true],
      ['mouseup', passiveCap],
      ['click', passiveCap],
      ['submit', passiveCap],
      ['selectionchange', true],
      ['focusin', passiveCap],
      ['focusout', passiveCap],
      ['scroll', passiveCap],
      ['compositionupdate', true],
      ['compositionend', true],
    ]) {
      document.addEventListener(ev, onCaretEvent, opt);
    }
    window.addEventListener('resize', bumpMetrics, { passive: true });
    window.addEventListener('blur', () => {
      document.documentElement?.setAttribute('data-dim-win-blur', '1');
    });
    window.addEventListener('focus', () => {
      document.documentElement?.removeAttribute('data-dim-win-blur');
      if (isEligibleInput(document.activeElement)) queue(false, true, true, false);
    });
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => bumpMetrics());
    }
  }

  return { start, sync, queue, teardown, bumpMetrics };
}

/* ═══════════════════════════════════════════════════════════════════════
 * 2. 五级水墨流式吐字淡入引擎（CSS Custom Highlight API，零 DOM 包裹）
 * ═══════════════════════════════════════════════════════════════════════ */
function createVelvetStreamEngine() {
  let hlBuckets = null;
  const fadeItems = [];
  let fadeRaf = 0;
  let fadeTimer = 0;
  let nextFadeDueAt = 0;
  let lastBlockAnimAt = -1000;

  const containerPlainLen = new WeakMap();
  const leafTextLen = new WeakMap();
  const seenAnimBlocks = new WeakSet();
  const expirableClasses = new Map();
  let sweepTimer = 0;
  let streamObserver = null;

  function getBuckets() {
    if (typeof CSS === 'undefined' || !CSS?.highlights?.set || typeof Highlight !== 'function') return null;
    if (!hlBuckets) {
      hlBuckets = HIGHLIGHT_NAMES.map((name) => {
        const h = CSS.highlights.get?.(name) || new Highlight();
        CSS.highlights.set(name, h);
        return h;
      });
    } else {
      for (let i = 0; i < 5; i++) {
        const name = HIGHLIGHT_NAMES[i];
        const cur = CSS.highlights.get?.(name);
        if (cur && cur !== hlBuckets[i]) hlBuckets[i] = cur;
        else if (!cur) CSS.highlights.set(name, hlBuckets[i]);
      }
    }
    return hlBuckets;
  }

  function dropBucketItem(it) {
    if (hlBuckets && it.b >= 0 && it.b < 5) {
      try { hlBuckets[it.b].delete(it.r); } catch {}
    }
    it.b = -1;
  }

  function clearFadeTimer() {
    if (fadeTimer) {
      clearTimeout(fadeTimer);
      fadeTimer = 0;
    }
  }

  function clearAllFades() {
    clearFadeTimer();
    if (fadeRaf) {
      cancelAnimationFrame(fadeRaf);
      fadeRaf = 0;
    }
    nextFadeDueAt = 0;
    for (let i = 0; i < fadeItems.length; i++) dropBucketItem(fadeItems[i]);
    fadeItems.length = 0;
  }

  function scheduleFadeStep(now, useTimer) {
    if (fadeItems.length === 0) return;
    if (document.hidden || !isTypingFxEnabled()) {
      clearAllFades();
      return;
    }
    if (fadeRaf) return;
    const delay = nextFadeDueAt > 0 ? nextFadeDueAt - now : 0;
    if (useTimer && delay > 18) {
      if (fadeTimer) return;
      fadeTimer = setTimeout(() => {
        fadeTimer = 0;
        if (!isTypingFxEnabled() || fadeItems.length === 0 || document.hidden) {
          clearAllFades();
          return;
        }
        if (!fadeRaf) fadeRaf = requestAnimationFrame(stepHighlightFade);
      }, Math.max(8, Math.round(delay - 6)));
      return;
    }
    clearFadeTimer();
    fadeRaf = requestAnimationFrame(stepHighlightFade);
  }

  function stepHighlightFade(ts) {
    clearFadeTimer();
    fadeRaf = 0;
    if (!isTypingFxEnabled() || fadeItems.length === 0 || document.hidden) {
      clearAllFades();
      return;
    }
    const now = typeof ts === 'number' && Number.isFinite(ts) ? ts : nowMs();
    if (nextFadeDueAt > 0 && now < nextFadeDueAt - 1) {
      scheduleFadeStep(now, true);
      return;
    }
    const buckets = getBuckets();
    if (!buckets) {
      clearAllFades();
      return;
    }
    let w = 0;
    let earliestDue = Infinity;
    for (let i = 0; i < fadeItems.length; i++) {
      const it = fadeItems[i];
      const tn = it.n;
      const val = tn ? (tn.data ?? tn.nodeValue ?? '') : '';
      const age = Math.max(0, now - it.t);
      if (!tn?.isConnected || val.length < it.e || age >= STREAM_FADE_MS) {
        dropBucketItem(it);
        continue;
      }
      const nb = Math.min(4, (age / STREAM_FADE_STEP_MS) | 0);
      if (it.b !== nb) {
        dropBucketItem(it);
        try {
          buckets[nb].add(it.r);
          it.b = nb;
        } catch {
          continue;
        }
      }
      const due = it.t + (it.b + 1) * STREAM_FADE_STEP_MS;
      if (due < earliestDue) earliestDue = due;
      fadeItems[w++] = it;
    }
    fadeItems.length = w;
    if (w > 0) {
      nextFadeDueAt = Number.isFinite(earliestDue) ? earliestDue : 0;
      scheduleFadeStep(now, false);
    } else {
      clearAllFades();
    }
  }

  function enqueueFadeRange(tn, sOff, eOff, now) {
    if (!tn || eOff <= sOff || document.hidden || !isTypingFxEnabled()) return false;
    const buckets = getBuckets();
    if (!buckets) return false;
    const raw = tn.data ?? tn.nodeValue ?? '';
    if (eOff > raw.length || !/\S/.test(raw.slice(sOff, eOff))) return false;

    const prev = fadeItems.length > 0 ? fadeItems[fadeItems.length - 1] : null;
    if (prev && prev.n === tn && prev.e === sOff && now - prev.t <= 64) {
      try {
        prev.r.setEnd(tn, eOff);
        prev.e = eOff;
        return true;
      } catch {}
    }
    if (fadeItems.length >= MAX_FADE_RANGES) {
      const old = fadeItems.shift();
      if (old) dropBucketItem(old);
    }
    try {
      const r = document.createRange();
      r.setStart(tn, sOff);
      r.setEnd(tn, eOff);
      buckets[0].add(r);
      fadeItems.push({ n: tn, s: sOff, e: eOff, r, b: 0, t: now });
      const due = now + STREAM_FADE_STEP_MS;
      if (!nextFadeDueAt || due < nextFadeDueAt) {
        nextFadeDueAt = due;
        if (fadeTimer) clearFadeTimer();
      }
      scheduleFadeStep(now, false);
      return true;
    } catch {
      return false;
    }
  }

  function flushExpiredClasses() {
    sweepTimer = 0;
    if (expirableClasses.size === 0) return;
    const now = Date.now();
    let nextDue = Infinity;
    for (const [el, map] of expirableClasses.entries()) {
      for (const [cls, expAt] of map.entries()) {
        if (now >= expAt - 2) {
          el.classList?.remove(cls);
          map.delete(cls);
        } else if (expAt < nextDue) {
          nextDue = expAt;
        }
      }
      if (map.size === 0) expirableClasses.delete(el);
    }
    if (expirableClasses.size > 0 && Number.isFinite(nextDue)) {
      sweepTimer = setTimeout(flushExpiredClasses, Math.max(16, Math.ceil(nextDue - Date.now())));
    }
  }

  function markTransientClass(el, cls, dur = 300) {
    if (!el?.classList || el.classList.contains(cls)) return;
    el.classList.add(cls);
    let map = expirableClasses.get(el);
    if (!map) {
      map = new Map();
      expirableClasses.set(el, map);
    }
    map.set(cls, Date.now() + dur);
    if (!sweepTimer) sweepTimer = setTimeout(flushExpiredClasses, dur);
  }

  function isStreamingContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.classList?.contains('is-streaming') || el.classList?.contains('is-thinking-live')) return true;
    if (el.dataset?.streaming === '1') return true;
    return Boolean(
      el.closest?.('.is-streaming, .is-thinking-live, .think-chip.is-live, [data-streaming="1"], .thought-stream-body, .wpet-bubble.is-streaming')
    );
  }

  function collectTextNodes(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && node.nodeValue.length > 0) out.push(node);
    }
    return out;
  }

  /**
   * 供 renderRichMessage() 在流式更新完成后调用：
   * 仅对新增字符区间 [prevLen, nextLen] 施加五级水墨淡入，前文纹丝不动。
   */
  function notifyStreamRendered(element, { prevBlockCount = 0 } = {}) {
    if (!element || !element.isConnected || !isTypingFxEnabled() || document.hidden) return;
    if (!isStreamingContainer(element)) {
      containerPlainLen.delete(element);
      return;
    }

    const now = nowMs();
    const textNodes = collectTextNodes(element);
    let totalLen = 0;
    for (const tn of textNodes) totalLen += tn.nodeValue.length;

    const prevLen = containerPlainLen.get(element);
    containerPlainLen.set(element, totalLen);

    // 首次流式片段（从 0 开始）也做柔和淡入；历史整块回放（一次性 > 320 字且无 prevLen）不乱闪
    const startOffset = prevLen !== undefined ? prevLen : (totalLen <= 320 ? 0 : totalLen);
    if (totalLen > startOffset) {
      let cursor = 0;
      let queued = 0;
      for (const tn of textNodes) {
        const len = tn.nodeValue.length;
        const end = cursor + len;
        if (end > startOffset && queued < 6) {
          const s = Math.max(0, startOffset - cursor);
          if (enqueueFadeRange(tn, s, len, now)) queued += 1;
        }
        leafTextLen.set(tn, len);
        cursor = end;
      }
    }

    // 新生成的独立块（新段落 / 新代码块 / 新表格）：在 full 动效下叠加轻浮/轻扫入场
    if (isFullMotionMode() && element.children.length > prevBlockCount && now - lastBlockAnimAt >= STREAM_BATCH_MS) {
      const startIdx = Math.max(0, prevBlockCount);
      for (let i = startIdx; i < element.children.length && i < startIdx + 3; i++) {
        const blk = element.children[i];
        if (!blk || seenAnimBlocks.has(blk)) continue;
        seenAnimBlocks.add(blk);
        const tag = blk.tagName;
        if (tag === 'PRE' || tag === 'TABLE' || blk.querySelector?.('pre, table')) {
          markTransientClass(blk, 'dim-code-scan', 200);
        } else {
          markTransientClass(blk, 'dim-stream-chunk', 300);
        }
        lastBlockAnimAt = now;
      }
    }
  }

  function onMutations(records) {
    if (!isTypingFxEnabled() || document.hidden) return;
    const now = nowMs();
    for (const m of records) {
      if (m.type !== 'characterData' || m.target?.nodeType !== 3) continue;
      const tn = m.target;
      const parentEl = tn.parentElement;
      if (!parentEl || !isStreamingContainer(parentEl)) continue;
      // 避免与 renderRichMessage 重复处理同一个 md-content（仅处理纯文本流节点，如思考流/旁聊纯文本流）
      if (parentEl.closest?.('.md-content')) continue;
      const nextLen = (tn.data ?? tn.nodeValue ?? '').length;
      const prevLen = leafTextLen.get(tn);
      leafTextLen.set(tn, nextLen);
      if (prevLen !== undefined && nextLen > prevLen) {
        enqueueFadeRange(tn, prevLen, nextLen, now);
      } else if (prevLen === undefined && nextLen > 0 && nextLen <= 120) {
        enqueueFadeRange(tn, 0, nextLen, now);
      }
    }
  }

  function start() {
    if (streamObserver || typeof MutationObserver !== 'function') return;
    streamObserver = new MutationObserver(onMutations);
    const observeRoot = (el) => {
      if (!el) return;
      try { streamObserver.observe(el, { characterData: true, subtree: true }); } catch {}
    };
    observeRoot(document.getElementById('transcript'));
    observeRoot(document.getElementById('workPetHost'));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearAllFades();
    });
  }

  function getDebugState() {
    return {
      enabled: isTypingFxEnabled(),
      activeFadeCount: fadeItems.length,
      buckets: hlBuckets ? hlBuckets.map((h) => h.size ?? 0) : [],
    };
  }

  return { start, notifyStreamRendered, clearAllFades, getDebugState };
}

const caretEngine = createSmoothCaretEngine();
const streamEngine = createVelvetStreamEngine();

export function notifyStreamRendered(element, opts = {}) {
  streamEngine.notifyStreamRendered(element, opts);
}

export function syncTypingFxState() {
  if (!isTypingFxEnabled()) {
    caretEngine.teardown();
    streamEngine.clearAllFades();
  } else {
    caretEngine.bumpMetrics();
  }
}

let fxInitialized = false;
export function startTypingFx() {
  if (fxInitialized) return;
  fxInitialized = true;
  caretEngine.start();
  streamEngine.start();

  // 监听 html 上 data-motion / data-smooth-typing / data-theme 变化，实时响应设置切换与主题色同步
  const attrObs = new MutationObserver(() => syncTypingFxState());
  attrObs.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-motion', 'data-smooth-typing', 'data-theme'],
  });
  reducedMotionQuery?.addEventListener?.('change', syncTypingFxState);

  if (typeof window !== 'undefined') {
    window.__dimensionTypingFx = {
      syncCaret: (isTyping = false) => caretEngine.queue(isTyping, true, false, false),
      notifyStreamRendered,
      getState: () => ({
        enabled: isTypingFxEnabled(),
        stream: streamEngine.getDebugState(),
      }),
    };
  }
}
