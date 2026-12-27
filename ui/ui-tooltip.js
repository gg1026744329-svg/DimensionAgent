// DimensionAgent · 全站统一自绘微提示层 & 原生白底黑框 title 根除器 (ESM)
// 职责：
//   1. 从机制上彻底杜绝 Windows / Chromium 原生白底黑框 system title tooltip 弹窗；
//   2. 桌宠像素小人（.wpet-item）及 [data-no-tooltip="1"] 等无需文字框的元素直接静默净化；
//   3. 对真正需要功能说明的紧凑图标按钮，悬停后展示圆角柔和、深浅 5 主题自适应的极简自绘微提示。

const SUPPRESS_SELECTOR = [
  '.wpet-item',
  '.wpet-perch',
  '[data-no-tooltip="1"]',
].join(', ');

const SHOW_DELAY_MS = 460;
const MAX_TIP_LENGTH = 72;

let initialized = false;
let tipEl = null;
let hoverTarget = null;
let showTimer = 0;

function isSuppressed(el) {
  if (!el || el.nodeType !== 1) return true;
  if (el.matches?.(SUPPRESS_SELECTOR) || el.closest?.(SUPPRESS_SELECTOR)) return true;
  return false;
}

function scrubNodeTitle(el) {
  if (!el || el.nodeType !== 1) return;
  if (!el.hasAttribute('title')) return;
  const rawTitle = String(el.getAttribute('title') || '').trim();
  // The context meter has a multilingual, multi-line tooltip. Let i18n
  // translate the final attribute, preserving the source on locale changes.
  const usage = el.id === 'contextUsageBtn';
  const raw = !usage && window.DimI18n ? String(window.DimI18n.t(rawTitle) || '') : rawTitle;
  el.removeAttribute('title');
  if (!raw || isSuppressed(el)) {
    el.removeAttribute('data-dim-tip');
    return;
  }
  // 保留无障碍 aria-label（不产生任何原生悬浮框）
  if (!el.hasAttribute('aria-label')) {
    el.setAttribute('aria-label', raw);
  }
  // 若元素本身已展示完全相同的可见文本，不再重复弹出冗余气泡
  const visibleText = String(el.textContent || '').replace(/\s+/g, ' ').trim();
  if (visibleText && visibleText === raw) {
    el.removeAttribute('data-dim-tip');
    return;
  }
  const limit = el.dataset.dimTipDetail === '1' ? 1200 : MAX_TIP_LENGTH;
  const clean = raw.length > limit ? `${raw.slice(0, limit - 1)}…` : raw;
  el.setAttribute('data-dim-tip', clean);
  if (usage) window.DimI18n?.translateTree?.(el);
  if (el.dataset.dimTipDetail === '1' && el === hoverTarget && tipEl?.classList.contains('is-visible') && tipEl.textContent !== clean)
    positionAndShow(el);
}

function scrubSubtree(root) {
  if (!root) return;
  if (root.nodeType === 1) scrubNodeTitle(root);
  if (typeof root.querySelectorAll === 'function') {
    root.querySelectorAll('[title]').forEach(scrubNodeTitle);
  }
}

function ensureTipEl() {
  if (tipEl && tipEl.isConnected) return tipEl;
  tipEl = document.createElement('div');
  tipEl.className = 'dim-tooltip';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.setAttribute('aria-hidden', 'true');
  document.body?.appendChild(tipEl);
  return tipEl;
}

function hideTip() {
  if (showTimer) {
    clearTimeout(showTimer);
    showTimer = 0;
  }
  hoverTarget = null;
  if (tipEl) {
    tipEl.classList.remove('is-visible');
  }
}

function positionAndShow(target) {
  if (!target || !target.isConnected || isSuppressed(target)) {
    hideTip();
    return;
  }
  const text = String(target.getAttribute('data-dim-tip') || '').trim();
  if (!text) {
    hideTip();
    return;
  }
  const rect = target.getBoundingClientRect();
  if (!rect || (rect.width <= 0 && rect.height <= 0)) {
    hideTip();
    return;
  }

  const el = ensureTipEl();
  el.classList.toggle('dim-tooltip-detail', target.dataset.dimTipDetail === '1');
  // Its text was already translated line by line, including literal names.
  el.toggleAttribute('data-i18n-skip', target.id === 'contextUsageBtn');
  el.textContent = text;
  el.style.left = '0px';
  el.style.top = '0px';
  el.classList.remove('is-visible');
  // 测量实际微提示尺寸并做视口四边防溢出
  const tr = el.getBoundingClientRect();
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const gap = 8;

  let x = rect.left + (rect.width - tr.width) / 2;
  x = Math.max(10, Math.min(vw - tr.width - 10, x));

  let y = rect.top - tr.height - gap;
  let placedBelow = false;
  if (y < 10) {
    y = rect.bottom + gap;
    placedBelow = true;
    if (y + tr.height > vh - 10) {
      y = Math.max(10, vh - tr.height - 10);
    }
  }

  el.dataset.placement = placedBelow ? 'bottom' : 'top';
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
  el.classList.add('is-visible');
}

function findTipAnchor(node) {
  let cur = node && node.nodeType === 1 ? node : node?.parentElement;
  let depth = 0;
  let found = null;
  while (cur && cur.nodeType === 1 && depth < 7) {
    // 捕获阶段瞬间净化可能刚被 JS 设置的原生 title，100% 阻断浏览器弹出黑框
    if (cur.hasAttribute('title')) scrubNodeTitle(cur);
    if (!found && !isSuppressed(cur) && cur.hasAttribute('data-dim-tip')) {
      found = cur;
    }
    cur = cur.parentElement;
    depth += 1;
  }
  return found;
}

export function startCustomTooltips() {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  scrubSubtree(document.documentElement);

  // 实时净化所有动态挂载或动态修改 title 属性的 DOM 节点
  if (typeof MutationObserver === 'function') {
    const obs = new MutationObserver((records) => {
      for (const m of records) {
        if (m.type === 'attributes' && m.attributeName === 'title') {
          scrubNodeTitle(m.target);
        } else if (m.type === 'childList') {
          for (const added of m.addedNodes) {
            if (added.nodeType === 1) scrubSubtree(added);
          }
        }
      }
    });
    obs.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['title'],
    });
  }

  document.addEventListener('pointerover', (ev) => {
    const anchor = findTipAnchor(ev.target);
    if (!anchor) {
      hideTip();
      return;
    }
    if (anchor === hoverTarget) return;
    hideTip();
    hoverTarget = anchor;
    showTimer = window.setTimeout(() => {
      showTimer = 0;
      if (hoverTarget === anchor) positionAndShow(anchor);
    }, SHOW_DELAY_MS);
  }, { capture: true, passive: true });

  document.addEventListener('pointerout', (ev) => {
    if (!hoverTarget) return;
    const rel = ev.relatedTarget;
    if (rel && hoverTarget.contains?.(rel)) return;
    hideTip();
  }, { capture: true, passive: true });

  for (const evName of ['pointerdown', 'keydown', 'scroll', 'wheel', 'blur']) {
    window.addEventListener(evName, hideTip, { capture: true, passive: true });
  }
}
