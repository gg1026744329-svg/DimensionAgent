// DimensionAgent · UI refresh helpers (classic script, deferred)
//
// Marks the "关闭 / Close" text button in each dialog or panel header with .ui-close-x, which
// ui-refresh.css draws as a compact icon button. Detection is by position (inside a dialog
// header) and text, so dialogs added later are covered without touching their modules.
// The original text stays in the DOM and becomes the button's accessible name.
(() => {
  'use strict';
  const CLOSE_TEXT = new Set(['关闭', 'Close']);
  const SCOPE = 'dialog, #modal, .client-settings, [role="dialog"], [role="alertdialog"]';
  const HEADER = [
    'header', '.modal-head', '.pwb-head', '.cs-head', '.cap-status-head', '.global-search-head',
    '.notification-inbox-head', '.attachment-library-head', '.skill-learning-head', '.pr-head',
    '.stv3-modal-head', '.ld-head', '.cli-rec-head', '.gal-deck-head', '.wpm-head',
  ].join(',');

  function mark(btn) {
    if (btn.classList.contains('ui-close-x')) return;
    const text = (btn.textContent || '').trim();
    if (!CLOSE_TEXT.has(text)) return;
    if (!btn.closest(SCOPE) || !btn.closest(HEADER)) return;
    if (!btn.hasAttribute('aria-label')) btn.setAttribute('aria-label', text);
    // Hover hint; the app's tooltip layer turns title into its own styled tip.
    if (!btn.hasAttribute('title') && !btn.hasAttribute('data-dim-tip')) btn.setAttribute('title', text);
    btn.classList.add('ui-close-x');
  }

  // Only dialogs can contain these affordances. A streamed transcript and
  // long restored rosters should never be searched for dialog headers.
  function scan(root) {
    if (!root || root.nodeType !== 1 || !root.isConnected) return;
    if (!root.closest(SCOPE)) {
      if (root.childElementCount && !root.closest('#transcript, #sidebarRoster, #workPetHost'))
        root.querySelectorAll(SCOPE).forEach(scan);
      return;
    }
    if (root.tagName === 'BUTTON') mark(root);
    if (root.matches(CLAMP)) clamp(root);
    if (root.childElementCount)
      for (const el of root.querySelectorAll(`button,${CLAMP}`)) {
        if (el.tagName === 'BUTTON') mark(el);
        else clamp(el);
      }
  }

  // Long help paragraphs in dialogs: show two lines and put the rest behind "详情 / Details".
  // The paragraph's text is left untouched (so i18n.js still translates it); only its height
  // is clamped, and the toggle appears only while the text is actually cut off.
  const CLAMP = [
    '.cap-description', '.client-settings .cs-note', 'dialog.work-model-dialog form > p:not(.wm-status)',
    'dialog.work-model-dialog > p', 'dialog.work-model-dialog fieldset > p', 'dialog .pwb-sub',
  ].join(',');
  const MIN_CHARS = 60;
  const sizeWatch = typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => { for (const e of entries) syncToggle(e.target); })
    : null;

  function syncToggle(el) {
    const btn = el.nextElementSibling;
    if (!btn || !btn.classList.contains('ui-clamp-toggle')) return;
    if (el.classList.contains('is-expanded')) { btn.hidden = false; return; }
    btn.hidden = !(el.clientHeight && el.scrollHeight > el.clientHeight + 1);
  }

  function clamp(el) {
    if (el.classList.contains('ui-clamp') || el.matches('[role="status"], [aria-live], [id]')) return;
    if ((el.textContent || '').trim().length < MIN_CHARS) return;
    el.classList.add('ui-clamp');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-clamp-toggle';
    btn.textContent = '详情';
    btn.setAttribute('aria-expanded', 'false');
    btn.hidden = true;
    btn.addEventListener('click', () => {
      const open = !el.classList.contains('is-expanded');
      el.classList.toggle('is-expanded', open);
      btn.textContent = open ? '收起' : '详情';
      btn.setAttribute('aria-expanded', String(open));
    });
    el.after(btn);
    if (sizeWatch) sizeWatch.observe(el);
    requestAnimationFrame(() => syncToggle(el));
  }

  function start() {
    scan(document.body);
    new MutationObserver((records) => {
      for (const record of records) {
        if (!record.addedNodes.length || record.target.closest?.('#transcript, #sidebarRoster, #workPetHost')) continue;
        for (const node of record.addedNodes) scan(node);
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
