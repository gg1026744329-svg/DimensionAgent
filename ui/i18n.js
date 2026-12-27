// DimensionAgent · 界面多语言运行时 (classic script, loaded before the app modules)
//
// The UI is written in Simplified Chinese. When the language is set to English this
// layer translates interface text in place, using the dictionary in i18n-en.js:
//   1. exact strings ("关闭" → "Close");
//   2. patterns with placeholders ("转发 {0} 条到" → "Forward {0} to");
//   3. known fragments inside longer interface strings, only when they cover nearly
//      all of the Chinese text (so user-written names and messages stay untouched).
// An element can also carry its own English text: <button data-i18n-en="Off">关闭</button>.
// User and AI content (chat bubbles, Markdown output, code, editors, names) is never
// translated: see SKIP_SELECTOR. Switching back to Chinese restores the original text
// without a reload.
//
// Public API: window.DimI18n = { getLanguage, setLanguage, t, translateTree }.
(() => {
  'use strict';
  if (window.DimI18n) return;

  const STORAGE_KEY = 'dimension-client-settings';
  const SUPPORTED = ['zh-CN', 'en'];
  const CJK = /[㐀-鿿]/;
  const CJK_G = /[㐀-鿿]/g;
  const ATTRS = ['title', 'placeholder', 'aria-label', 'aria-valuetext', 'alt', 'data-dim-tip', 'data-tip', 'label'];
  const MAX_TEXT = 4000;
  // Share of the original Chinese characters that fragment replacement may leave
  // behind; above it the text is treated as user content and left as written.
  const MAX_LEFTOVER = 0.2;
  // Same idea for patterns: captured names may stay in Chinese, but not most of the text.
  const MAX_PATTERN_LEFTOVER = 0.7;

  // Never translate inside these: user / AI content, code, names.
  const SKIP_SELECTOR = [
    'script', 'style', 'noscript', 'svg', 'pre', 'code',
    '[data-i18n-skip]',
    '.md-content', '.work-cli-original', '.think-reasoning', '.chat-reasoning-body',
    '.bubble', '.gmsg-bubble', '.gmsg-speaking-text', '.gmsg-narrator-text', '.gmsg-quote-text',
    '.gmsg-quote-name', '.gmsg-name', '.wpet-bubble', '.chat-os-bubble',
    '.qb-msg-text', '.qb-msg-quote', '.qb-msg-reply-preview', '.qb-msg-sender', '.qb-sim-bubble',
    '.message-context-text', '.archived-work-message', '.message-delete-preview',
    '.gal-dialogue-text', '.gal-backlog-body', '.gal-backlog-speaker', '.gal-speaker-name',
    '.bot-item-name', '.group-item-name', '.identity-name', '.wd-hero-name', '.group-member-name',
    '.group-bar-name', '.mention-name', '.pinned-name', '.library-row-name', '.setup-wiz-owned-name',
    '.create-group-bot-name', '.create-group-chip-name', '.gal-deck-card-name', '.wpm-name',
    '.bot-item-preview',
  ].join(',');
  // Editors: their own attributes (placeholder, aria-label) are interface text, their content isn't.
  const EDITOR_SELECTOR = 'textarea, input, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
  // Interface pieces that sit inside skipped content (status placeholders, code-block toolbars…).
  const ALLOW_SELECTOR = [
    '.bubble.pending', '.bubble.system', '.chat-regen-btn', '.chat-stream-thinking', '.message-source', '.chat-reasoning-fold > summary',
    '.md-code-head', '.gmsg.is-user .gmsg-name',
  ].join(',');

  const PUNCT = [
    [/：\s*/g, ': '], [/，\s*/g, ', '], [/；\s*/g, '; '], [/。\s*/g, '. '], [/、\s*/g, ', '],
    [/！\s*/g, '! '], [/？\s*/g, '? '], [/（/g, ' ('], [/）/g, ') '], [/「|」|“|”/g, '"'],
    [/『|』/g, '"'], [/【/g, '['], [/】/g, ']'], [/《/g, '"'], [/》/g, '"'], [/　/g, ' '],
  ];

  let lang = 'zh-CN';
  let exact = null;      // Map normalized zh → en
  let patterns = null;   // [{ re, en, anchor, n }]
  let fragRe = null;     // RegExp over fragment keys
  let observer = null;
  const textState = new WeakMap(); // Text node → { orig, out }
  const attrState = new WeakMap(); // Element  → Map(attr → { orig, out })

  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const countCjk = (s) => (s.match(CJK_G) || []).length;

  function readLanguage() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch {}
    const injected = window.__dimensionClientSettings || {};
    const value = saved.language || injected.language;
    return SUPPORTED.includes(value) ? value : 'zh-CN';
  }

  function buildDictionary() {
    if (exact) return true;
    const source = window.__DIM_I18N_EN;
    if (!source || typeof source !== 'object') return false;
    exact = new Map();
    patterns = [];
    const fragments = [];
    for (const [rawKey, en] of Object.entries(source)) {
      if (typeof en !== 'string' || !en) continue;
      const key = norm(rawKey);
      if (!key) continue;
      if (/\{\d+\}/.test(key)) {
        const parts = key.split(/(\{\d+\})/);
        let src = '^';
        const order = [];
        let anchor = '';
        for (const part of parts) {
          const m = /^\{(\d+)\}$/.exec(part);
          if (m) { src += '(.*?)'; order.push(Number(m[1])); continue; }
          src += escapeRe(part).replace(/ /g, '\\s*');
          const cjkRun = (part.match(/[㐀-鿿]+/g) || []).sort((a, b) => b.length - a.length)[0] || '';
          if (cjkRun.length > anchor.length) anchor = cjkRun;
        }
        // With fewer than two fixed Chinese characters a pattern would match ordinary sentences,
        // so such "weak" patterns only apply when the values they capture contain no Chinese.
        const weak = countCjk(key.replace(/\{\d+\}/g, '')) < 2;
        patterns.push({ re: new RegExp(src + '$'), en, order, anchor, weak, weight: key.replace(/\{\d+\}/g, '').length });
      } else {
        exact.set(key, en);
        if (countCjk(key) >= 2 && key.length <= 40) fragments.push(key);
      }
    }
    patterns.sort((a, b) => b.weight - a.weight);
    fragments.sort((a, b) => b.length - a.length);
    if (fragments.length) fragRe = new RegExp(fragments.map(escapeRe).join('|'), 'g');
    return true;
  }

  // Translate a capture from a pattern: exact interface strings only, so names stay as written.
  function translateCapture(value) {
    const core = norm(value);
    if (!CJK.test(core)) return value;
    const hit = exact.get(core);
    return hit == null ? value : hit;
  }

  function lookup(core) {
    const hit = exact.get(core);
    if (hit != null) return hit;
    for (const p of patterns) {
      if (!core.includes(p.anchor)) continue;
      const m = p.re.exec(core);
      if (!m) continue;
      if (p.weak && m.slice(1).some((v) => CJK.test(v))) continue;
      const values = {};
      p.order.forEach((index, i) => { values[index] = translateCapture(m[i + 1]); });
      const out = p.en.replace(/\{(\d+)\}/g, (all, i) => (i in values ? values[i] : all));
      // Mostly-untranslated results mean the pattern matched someone's text, not interface text.
      if (countCjk(out) > countCjk(core) * MAX_PATTERN_LEFTOVER) continue;
      return out;
    }
    if (!fragRe || core.length > 400) return null;
    const before = countCjk(core);
    let replaced = false;
    let out = core.replace(fragRe, (frag) => { replaced = true; return ` ${exact.get(frag)} `; });
    if (!replaced) return null;
    if (countCjk(out) > before * MAX_LEFTOVER) return null;
    for (const [re, to] of PUNCT) out = out.replace(re, to);
    out = out.replace(/\s+([,.;:!?)\]])/g, '$1').replace(/([(\[])\s+/g, '$1').replace(/\s{2,}/g, ' ').trim();
    return out;
  }

  function translateString(value) {
    if (lang !== 'en' || value == null) return value;
    const s = String(value);
    if (!CJK.test(s) || s.length > MAX_TEXT || !buildDictionary()) return s;
    const core = norm(s);
    const out = lookup(core);
    if (out == null) return s;
    const lead = /^\s*/.exec(s)[0];
    const trail = /\s*$/.exec(s)[0];
    return lead + out + trail;
  }

  // An element is skipped when a content zone encloses it, unless an allowed interface piece
  // sits between it and that zone.
  function isSkipped(el) {
    if (!el || !el.closest || !el.closest(SKIP_SELECTOR)) return false;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.matches(ALLOW_SELECTOR)) return false;
      if (n.matches(SKIP_SELECTOR)) return true;
    }
    return false;
  }
  const textSkipped = (parent) => isSkipped(parent) || !!(parent && parent.closest && parent.closest(EDITOR_SELECTOR));
  const attrSkipped = (el) => isSkipped(el) || !!(el.parentElement && el.parentElement.closest(EDITOR_SELECTOR));

  // <button data-i18n-en="Off">关闭</button>: an explicit English text for an element whose
  // Chinese word means different things in different places.
  function explicitText(node) {
    const el = node.parentElement;
    if (!el || !el.hasAttribute('data-i18n-en')) return null;
    if (el.childNodes.length !== 1) return null;
    const value = el.getAttribute('data-i18n-en');
    return value ? (/^\s*/.exec(node.data)[0] + value + /\s*$/.exec(node.data)[0]) : null;
  }

  function handleText(node) {
    const cur = node.data;
    const st = textState.get(node);
    if (st && st.out === cur) return;            // our own translation
    if (lang !== 'en' || !CJK.test(cur)) { if (st) textState.delete(node); return; }
    const out = explicitText(node) ?? translateString(cur);
    if (out !== cur) { textState.set(node, { orig: cur, out }); node.data = out; }
    else if (st) textState.delete(node);
  }

  // The usage tooltip contains one metric per line. Translating it as a
  // single pattern swallows the other metrics and can translate a bot name.
  function usageLabel(value) {
    return value.split('\n').map((line) => {
      const prefix = line.match(/^上下文(?:估算)?占用 [^。]+。|^上下文用量未知。/);
      const label = prefix ? translateString(prefix[0]) + ' ' : '';
      const tail = line.slice(prefix?.[0].length || 0);
      if (/^(Chat|Work) · Bot：/.test(tail)) return label + tail.replace('Bot：', 'Bot: ');
      return label + translateString(tail);
    }).join('\n');
  }

  function handleAttr(el, name) {
    const cur = el.getAttribute(name);
    let map = attrState.get(el);
    const st = map && map.get(name);
    if (st && st.out === cur) return;
    if (cur == null || lang !== 'en' || !CJK.test(cur)) { if (st) map.delete(name); return; }
    // ui-tooltip moves the native title into data-dim-tip. Keep the source
    // intact until then so switching back restores the full original text.
    if (el.id === 'contextUsageBtn' && name === 'title') return;
    const out = el.id === 'contextUsageBtn' && (name === 'data-dim-tip' || name === 'aria-label')
      ? usageLabel(cur) : translateString(cur);
    if (out === cur) { if (st) map.delete(name); return; }
    if (!map) { map = new Map(); attrState.set(el, map); }
    map.set(name, { orig: cur, out });
    el.setAttribute(name, out);
  }

  function handleElement(el) {
    for (const name of ATTRS) if (el.hasAttribute(name)) handleAttr(el, name);
    if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit') && el.hasAttribute('value')) handleAttr(el, 'value');
  }

  function walk(root, fn) {
    if (!root) return;
    if (root.nodeType === 3) { if (!textSkipped(root.parentElement)) fn.text(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    const zones = [];
    if (root.nodeType === 1) {
      if (isSkipped(root)) { root.querySelectorAll(ALLOW_SELECTOR).forEach((a) => walk(a, fn)); return; }
      fn.el(root);
      if (root.matches(EDITOR_SELECTOR)) return;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType !== 1) return NodeFilter.FILTER_ACCEPT;
        if (n.matches(SKIP_SELECTOR) && !n.matches(ALLOW_SELECTOR)) { zones.push(n); return NodeFilter.FILTER_REJECT; }
        if (n.matches(EDITOR_SELECTOR)) { fn.el(n); return NodeFilter.FILTER_REJECT; }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n = walker.nextNode();
    while (n) {
      if (n.nodeType === 3) fn.text(n); else fn.el(n);
      n = walker.nextNode();
    }
    for (const zone of zones) zone.querySelectorAll(ALLOW_SELECTOR).forEach((a) => walk(a, fn));
  }

  const translateFns = { text: handleText, el: handleElement };
  const restoreFns = {
    text(node) {
      const st = textState.get(node);
      if (st) { if (st.out === node.data) node.data = st.orig; textState.delete(node); }
    },
    el(el) {
      const map = attrState.get(el);
      if (!map) return;
      for (const [name, st] of map) if (el.getAttribute(name) === st.out) el.setAttribute(name, st.orig);
      attrState.delete(el);
    },
  };

  function translateTree(root = document.documentElement) {
    if (lang === 'en' && buildDictionary()) walk(root, translateFns);
  }

  function onMutations(records) {
    if (lang !== 'en') return;
    for (const r of records) {
      if (r.type === 'characterData') {
        if (!textSkipped(r.target.parentElement)) handleText(r.target);
      } else if (r.type === 'attributes') {
        if (!attrSkipped(r.target)) handleAttr(r.target, r.attributeName);
      } else {
        for (const n of r.addedNodes) walk(n, translateFns);
      }
    }
  }

  function startObserver() {
    if (observer || !buildDictionary()) return;
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: [...ATTRS, 'value'],
    });
  }

  function stopObserver() {
    if (!observer) return;
    observer.disconnect();
    observer = null;
  }

  // Native dialogs.
  const nativeAlert = window.alert ? window.alert.bind(window) : null;
  const nativeConfirm = window.confirm ? window.confirm.bind(window) : null;
  const nativePrompt = window.prompt ? window.prompt.bind(window) : null;
  if (nativeAlert) window.alert = (msg) => nativeAlert(translateString(msg));
  if (nativeConfirm) window.confirm = (msg) => nativeConfirm(translateString(msg));
  if (nativePrompt) window.prompt = (msg, def) => nativePrompt(translateString(msg), def);

  function applyDocumentLanguage() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.documentElement.dataset.lang = lang;
  }

  function setLanguage(next) {
    const value = SUPPORTED.includes(next) ? next : 'zh-CN';
    if (value === lang) return lang;
    lang = value;
    applyDocumentLanguage();
    if (lang === 'en' && buildDictionary()) {
      translateTree(document.documentElement);
      startObserver();
    } else {
      stopObserver();
      walk(document.documentElement, restoreFns);
    }
    try { window.dispatchEvent(new CustomEvent('dimension-language', { detail: { language: lang } })); } catch {}
    return lang;
  }

  window.DimI18n = {
    getLanguage: () => lang,
    setLanguage,
    t: translateString,
    translateTree,
  };

  // Start-up: apply the saved language before the app renders.
  lang = readLanguage();
  applyDocumentLanguage();
  if (lang === 'en') {
    if (buildDictionary()) {
      translateTree(document.documentElement);
      startObserver();
    }
    // The parser keeps adding the rest of index.html after this script; catch it on load too.
    document.addEventListener('DOMContentLoaded', () => translateTree(document.documentElement), { once: true });
  }
})();
