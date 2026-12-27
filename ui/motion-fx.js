// Animate the surface that changed, never the entire restored conversation tree.
import { startTypingFx } from './typing-fx.js';
import { startCustomTooltips } from './ui-tooltip.js';

const html = document.documentElement;
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const level = () => reduced.matches ? 'off' : html.dataset.motion || 'full';
const active = new Map();
const messages = '.bubble, .gmsg, .group-msg, .claude-user-turn, .claude-assistant-turn, .work-inline-error';

function reveal(el, initial, ms, opacity = .48) {
  const motion = level();
  if (motion === 'off' || !el?.isConnected || !el.animate || document.hidden) return;
  active.get(el)?.cancel();
  const lite = motion === 'lite';
  const first = lite ? { opacity: Math.max(.7, opacity) } : { opacity, ...initial };
  const animation = el.animate([first, { opacity: 1, ...(!lite && initial.translate ? { translate: 'none' } : {}),
    ...(!lite && initial.scale ? { scale: '1' } : {}) }], {
    duration: lite ? 105 : ms, easing: 'cubic-bezier(.2,.8,.24,1)',
  });
  active.set(el, animation);
  animation.oncancel = animation.onfinish = () => {
    if (active.get(el) === animation) active.delete(el);
  };
}

function reset() {
  for (const animation of active.values()) animation.cancel();
  active.clear();
}

function bindTranscript(transcript) {
  // One observer for direct children only. Tokens, streamed code, citations and
  // markdown edits below a bubble must never restart a conversation transition.
  const updates = new MutationObserver(records => {
    if (level() === 'off' || document.hidden) return;
    let single = null;
    for (const record of records) {
      if (record.addedNodes.length > 1 || record.removedNodes.length > 1) {
        reveal(transcript, {}, 175, .68);
        return;
      }
      const node = record.addedNodes[0];
      if (node?.nodeType !== 1 || !node.matches(messages)) continue;
      if (single) {
        reveal(transcript, {}, 175, .68);
        return;
      }
      single = node;
    }
    if (!single || single.matches('.is-streaming')) return;
    reveal(single, { translate: '0 6px', scale: '.987' }, 210);
  });
  updates.observe(transcript, { childList: true });

  // Work turns live in a nested stage. Observe semantic changes, not text.
  const status = new MutationObserver(records => {
    if (level() === 'off') return;
    for (const { target, oldValue, attributeName } of records) {
      if (oldValue === target.getAttribute(attributeName)) continue;
      if (target.matches('.claude-approval-card')) reveal(target, { scale: '.97' }, 195, .68);
      if (target.matches('.work-run') && oldValue && target.dataset.status !== 'running') {
        const current = target.querySelector('.wrs-heading:has(.wrs-overview) .wrs-head-orb');
        reveal(current, { scale: '.85' }, 225, .65);
      }
    }
  });
  status.observe(transcript, {
    subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-status', 'data-decided'],
  });
}

let started = false;
export function startMotionFx() {
  if (started) return;
  started = true;
  const transcript = document.getElementById('transcript');
  if (transcript) bindTranscript(transcript);
  const composer = document.getElementById('composer');
  composer?.addEventListener('submit', () => {
    const send = document.getElementById('sendBtn');
    if (!send?.disabled) reveal(send, { scale: '.83' }, 240, .75);
  }, true);
  reduced.addEventListener('change', reset);
  new MutationObserver(reset).observe(html, { attributes: true, attributeFilter: ['data-motion'] });
  startTypingFx();
  startCustomTooltips();
}
