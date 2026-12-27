import { bindContextLimits } from './context-limits-ui.js';
import { bindCliSandboxSettings } from './cli-sandbox-settings-ui.js';
import { bindNetworkProxySettings } from './network-proxy-ui.js';

const STORAGE_KEY = 'dimension-client-settings';
const defaults = {
  language: 'zh-CN',
  theme: 'paperlight', // paperlight | nightink | system
  closeToTray: true,
  rememberWindowPosition: true,
  notificationsEnabled: true,
  notificationMerge: true,
  motion: 'full', // full | lite | off：界面动效强度
  petQuality: 'pixel',
  smoothTyping: true, // 丝滑流光打字光标与五级水墨流式吐字
};

export function readClientSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch {}
  const injected = window.__dimensionClientSettings || {};
  const next = { ...defaults, ...injected, ...saved };
  if (!['zh-CN', 'en'].includes(next.language)) next.language = 'zh-CN';
  if (!['paperlight', 'warmamber', 'nightink', 'codex', 'codexlight', 'system'].includes(next.theme)) next.theme = 'paperlight';
  next.closeToTray = next.closeToTray !== false;
  next.rememberWindowPosition = next.rememberWindowPosition !== false;
  next.notificationsEnabled = next.notificationsEnabled !== false;
  next.notificationMerge = next.notificationMerge !== false;
  if (!['full', 'lite', 'off'].includes(next.motion)) next.motion = 'full';
  if (!['pixel', 'medium', 'original'].includes(next.petQuality)) next.petQuality = 'pixel';
  next.smoothTyping = next.smoothTyping !== false;
  return next;
}

export function resolvedTheme(theme = readClientSettings().theme) {
  if (theme === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'nightink' : 'paperlight';
  }
  if (theme === 'codex') return 'codex';
  if (theme === 'codexlight') return 'codexlight';
  if (theme === 'nightink') return 'nightink';
  if (theme === 'warmamber') return 'warmamber';
  return 'paperlight';
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = resolvedTheme(theme);
}

/** 界面动效：full 完整 / lite 精简（仅短暂淡入）/ off 关闭（等同系统“减少动画”） */
export function applyMotion(motion = readClientSettings().motion) {
  document.documentElement.dataset.motion = ['lite', 'off'].includes(motion) ? motion : 'full';
}

/** 界面语言：zh-CN / en，由 i18n.js 即时切换，无需重启 */
export function applyLanguage(language = readClientSettings().language) {
  try { window.DimI18n?.setLanguage(language); } catch { /* i18n layer not loaded */ }
}

export function applySmoothTyping(enabled = readClientSettings().smoothTyping) {
  document.documentElement.dataset.smoothTyping = enabled === false ? 'off' : 'on';
}

function applyPetQuality(quality) {
  if (document.documentElement.dataset.petQuality === quality) return;
  document.documentElement.dataset.petQuality = quality;
  window.dispatchEvent(new Event('dimension-pet-quality'));
}

function postHost(payload) {
  try { window.chrome?.webview?.postMessage({ source: 'dimension-settings', ...payload }); }
  catch { /* Browser preview has no native host. */ }
}

export function writeClientSettings(partial) {
  const next = { ...readClientSettings(), ...partial };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch {}
  window.__dimensionClientSettings = next;
  applyTheme(next.theme);
  applyMotion(next.motion);
  applyPetQuality(next.petQuality);
  applySmoothTyping(next.smoothTyping);
  applyLanguage(next.language);
  postHost({ action: 'set', settings: next });
  return next;
}

export function bindClientSettings({ api } = {}) {
  const dialog = document.getElementById('clientSettings');
  const mask = document.getElementById('clientSettingsMask');
  const gear = document.getElementById('clientSettingsBtn');
  if (!dialog || !gear) return { open() {}, close() {} };

  let contextCtrl = null;
  let cliSandboxCtrl = null;
  let networkProxyCtrl = null;
  const GROUP_ACT_META = {
    quiet:    { label: '安静', hint: '极简省 Token，仅最相关成员开口，旁观者默认潜水。' },
    balanced: { label: '日常', hint: '自然的群聊节奏，主角稳接对话、旁观适度起哄。推荐日常使用。' },
    lively:   { label: '热闹', hint: '更爱接梗起哄，每轮 4～5 位伙伴有较高意愿参与互动。' },
    party:    { label: '狂欢', hint: '全员自由思考插嘴，气氛拉满（注意：Token 消耗最高）。' },
    custom:   { label: '自定义', hint: '自由指定每轮最多允许的群聊会话数（0-999，0 为静默）。' },
  };
  let groupActState = { level: 'party', customLimit: 8 };
  const paintGroupActivity = () => {
    const lv = GROUP_ACT_META[groupActState.level] ? groupActState.level : 'party';
    const meta = GROUP_ACT_META[lv];
    const badge = dialog.querySelector('#csGroupActBadge');
    const hint = dialog.querySelector('#csGroupActHint');
    const row = dialog.querySelector('#csGroupActCustomRow');
    const inp = dialog.querySelector('#csGroupActCustomInput');
    if (badge) badge.textContent = lv === 'custom' ? `自定义 · ${groupActState.customLimit} 轮` : meta.label;
    if (hint) hint.textContent = meta.hint;
    if (row) row.hidden = lv !== 'custom';
    if (inp && document.activeElement !== inp) inp.value = String(groupActState.customLimit);
    dialog.querySelectorAll('#csGroupActPills .group-activity-pill').forEach((btn) => {
      const on = btn.dataset.level === lv;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  };
  const loadGroupActivity = async () => {
    if (!api) return;
    try {
      const data = await api('/api/dimension/group-activity');
      if (data && GROUP_ACT_META[data.level]) {
        groupActState.level = data.level;
        const n = Number(data.customLimit);
        groupActState.customLimit = Number.isFinite(n) ? Math.max(0, Math.min(999, Math.round(n))) : 8;
      }
      paintGroupActivity();
    } catch {}
  };
  const saveGroupActivity = async (level, customLimit) => {
    if (!api) return;
    const clamped = Math.max(0, Math.min(999, Math.round(Number(customLimit) || 0)));
    groupActState = { level, customLimit: clamped };
    paintGroupActivity();
    const st = dialog.querySelector('#csGroupActStatus');
    if (st) st.textContent = '正在保存…';
    try {
      const data = await api('/api/dimension/group-activity', {
        method: 'PUT',
        body: JSON.stringify({ level, customLimit: clamped }),
      });
      if (data) {
        groupActState = {
          level: data.level || level,
          customLimit: Math.max(0, Math.min(999, Math.round(Number(data.customLimit ?? clamped)))),
        };
      }
      paintGroupActivity();
      if (st) st.textContent = `已保存：${level === 'custom' ? `自定义（每轮上限 ${groupActState.customLimit} 条）` : GROUP_ACT_META[level].label}`;
      window.dispatchEvent(new CustomEvent('dimension:group-activity-updated', { detail: data }));
    } catch (err) {
      if (st) st.textContent = err?.message || '保存失败';
    }
  };
  dialog.querySelectorAll('#csGroupActPills .group-activity-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lv = btn.dataset.level;
      if (!lv) return;
      const inp = dialog.querySelector('#csGroupActCustomInput');
      const lim = inp ? inp.value : groupActState.customLimit;
      if (lv === 'custom') {
        // 只展开输入框，等用户填好数字后点「保存」或按回车再提交，避免用默认值误存
        groupActState.level = 'custom';
        paintGroupActivity();
        const st = dialog.querySelector('#csGroupActStatus');
        if (st) st.textContent = '填写每轮上限后点「保存」生效';
        inp?.focus();
        inp?.select?.();
        return;
      }
      void saveGroupActivity(lv, lim);
    });
  });
  dialog.querySelector('#csGroupActCustomSave')?.addEventListener('click', () => {
    const inp = dialog.querySelector('#csGroupActCustomInput');
    void saveGroupActivity('custom', inp ? inp.value : groupActState.customLimit);
  });
  dialog.querySelector('#csGroupActCustomInput')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveGroupActivity('custom', event.target.value);
    }
  });
  const paint = () => {
    const s = readClientSettings();
    const close = dialog.querySelector('#csCloseToTray');
    const remember = dialog.querySelector('#csRememberWindow');
    const system = dialog.querySelector('#csThemeSystem');
    const notificationsEnabled = dialog.querySelector('#csNotificationsEnabled');
    const notificationMerge = dialog.querySelector('#csNotificationMerge');
    if (close) close.checked = s.closeToTray;
    if (remember) remember.checked = s.rememberWindowPosition;
    if (system) system.checked = s.theme === 'system';
    if (notificationsEnabled) notificationsEnabled.checked = s.notificationsEnabled;
    if (notificationMerge) notificationMerge.checked = s.notificationMerge;
    dialog.querySelectorAll('.cs-theme-card').forEach((card) => {
      const on = s.theme !== 'system' && card.dataset.theme === resolvedTheme(s.theme);
      card.setAttribute('aria-pressed', on ? 'true' : 'false');
      // 跟随系统时也标出当前实际生效的主题，避免三张卡都不亮让人困惑
      card.classList.toggle('is-auto', s.theme === 'system' && card.dataset.theme === resolvedTheme('system'));
    });
    dialog.querySelectorAll('input[name="csLanguage"]').forEach((radio) => {
      radio.checked = radio.value === s.language;
    });
    const MOTION_HINTS = {
      full: '切换会话、打开面板和发送消息时显示过渡动画。',
      lite: '缩短过渡，保留淡入和加载提示。',
      off: '关闭界面过渡和装饰动画。',
    };
    dialog.querySelectorAll('.cs-motion-opt').forEach((btn) => {
      const on = btn.dataset.motion === s.motion;
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.classList.toggle('is-active', on);
      btn.tabIndex = on ? 0 : -1;
    });
    const motionHint = dialog.querySelector('#csMotionHint');
    if (motionHint) motionHint.textContent = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? '系统已启用减少动态效果，当前不播放界面过渡。'
      : MOTION_HINTS[s.motion] || MOTION_HINTS.full;
    const smoothTypingEl = dialog.querySelector('#csSmoothTyping');
    if (smoothTypingEl) smoothTypingEl.checked = s.smoothTyping !== false;
    applyMotion(s.motion);
    applyPetQuality(s.petQuality);
    const qualitySelect = dialog.querySelector('#csPetQuality');
    if (qualitySelect) qualitySelect.value = s.petQuality;
    applySmoothTyping(s.smoothTyping);
    applyTheme(s.theme);
  };

  // Header breadcrumb ("客户端设置 / 外观") and the last section, remembered across restarts.
  const PANE_KEY = 'dimension-settings-pane';

  const title = dialog.querySelector('#clientSettingsTitle');
  let crumb = title?.querySelector('.cs-crumb');
  if (title && !crumb) {
    crumb = document.createElement('span');
    crumb.className = 'cs-crumb';
    crumb.setAttribute('data-i18n-skip', '');
    title.append(crumb);
  }
  const syncCrumb = () => {
    if (crumb) crumb.textContent = dialog.querySelector('.cs-nav-item.is-active')?.textContent.trim() || '';
  };
  window.addEventListener('dimension-language', syncCrumb);
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => { if (!dialog.hidden) paint(); });

  // Match only fixed navigation labels and aliases. Never index API keys,
  // account details or values from the live settings forms.
  const search = dialog.querySelector('#csFilter');
  const items = [...dialog.querySelectorAll('.cs-nav-item, .cs-shortcut')];
  const aliases = {
    window: '窗口 托盘 大小 位置 tray window close',
    appearance: '外观 主题 颜色 深色 浅色 动画 动效 桌宠 清晰度 光标 像素 theme appearance dark light motion animation pet pixel quality cursor',
    language: '界面 语言 中文 英文 英语 中英文 english chinese language',
    notifications: '通知 合并 提醒 后台 alerts notifications',
    group: '群聊 发言 次数 活跃 节奏 上限 group activity',
    context: '上下文 模型 容量 窗口大小 记忆 token tokens model context',
    'cli-sandbox': '引擎 终端 沙盒 目录 权限 执行 命令行 cli 工作区 安装 codex engine workspace terminal sandbox',
    'network-proxy': '代理 网络 端口 proxy network http socks',
    keys: '快捷键 键盘 操作 组合键 hotkey shortcut keyboard',
  };
  function filterSettings() {
    const parts = search.value.trim().toLowerCase().split(/\s+/);
    for (const item of items) {
      const words = (item.textContent + ' ' + aliases[item.dataset.csPane || 'keys']).toLowerCase();
      item.classList.toggle('is-filtered', !parts.every(s => words.includes(s)));
    }
    dialog.querySelector('#csNoMatch').hidden = items.some(item => !item.hidden && !item.classList.contains('is-filtered'));
  }
  function resetFilter() {
    search.value = '';
    filterSettings();
  }
  search.addEventListener('input', filterSettings);
  dialog.querySelector('.cs-nav').addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    const list = items.filter(btn => !btn.hidden && !btn.disabled && !btn.classList.contains('is-filtered'));
    const index = list.indexOf(event.target);
    const fromSearch = event.target === search;
    if ((!fromSearch && index < 0) || !list.length) return;
    let target;
    if (fromSearch && event.key === 'Enter') {
      event.preventDefault();
      list[0].click();
      if (!dialog.hidden) list[0].focus();
      return;
    }
    if (event.key === 'ArrowDown' || (!fromSearch && event.key === 'ArrowRight')) target = list[(index + 1) % list.length];
    if (event.key === 'ArrowUp' || (!fromSearch && event.key === 'ArrowLeft')) target = list[(fromSearch ? list.length - 1 : index + list.length - 1) % list.length];
    if (!fromSearch && event.key === 'Home') target = list[0];
    if (!fromSearch && event.key === 'End') target = list.at(-1);
    if (target) { event.preventDefault(); target.focus(); }
  });

  const showPane = (rawName) => {
    const name = rawName === 'isolated-bot-pool' ? 'cli-sandbox' : rawName;
    resetFilter();
    dialog.querySelectorAll('.cs-nav-item').forEach(btn => {
      const active = btn.dataset.csPane === name;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    dialog.querySelectorAll('.cs-pane').forEach((pane) => { pane.hidden = pane.dataset.csPane !== name; });
    syncCrumb();
    try { localStorage.setItem(PANE_KEY, name); } catch {}
    if (name === 'group') {
      paintGroupActivity();
      void loadGroupActivity();
    }
    if (name === 'context' && api) {
      if (!contextCtrl) {
        const host = dialog.querySelector('#csContextHost');
        const fake = {
          get open() { return !dialog.hidden; },
          append: (node) => host?.append(node),
          addEventListener: () => {},
        };
        contextCtrl = bindContextLimits({ api, dialog: fake });
      }
      void contextCtrl.load();
    }
    if (name === 'cli-sandbox' && api) {
      if (!cliSandboxCtrl) {
        const host = dialog.querySelector('#csCliSandboxHost');
        cliSandboxCtrl = bindCliSandboxSettings({
          api,
          host,
          onHarnessesChanged: (harnesses) => {
            window.dispatchEvent(new CustomEvent('dimension:cli-sandbox-updated', { detail: { harnesses } }));
          },
        });
      }
      void cliSandboxCtrl.load();
    } else {
      cliSandboxCtrl?.pausePolling?.();
    }
    if (name === 'network-proxy' && api) {
      if (!networkProxyCtrl) {
        const host = dialog.querySelector('#csNetworkProxyHost');
        networkProxyCtrl = bindNetworkProxySettings({ api, host });
      }
      void networkProxyCtrl.load();
    }
  };

  let returnFocus = null;
  let restoredPane = false;
  const open = (initialPane = '') => {
    resetFilter();
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!initialPane && !restoredPane) {
      restoredPane = true;
      let saved = '';
      try { saved = localStorage.getItem(PANE_KEY) || ''; } catch {}
      if (saved && dialog.querySelector(`.cs-nav-item[data-cs-pane="${CSS.escape(saved)}"]:not([hidden])`)) initialPane = saved;
    }
    syncCrumb();
    paint();
    dialog.hidden = false;
    mask.hidden = false;
    if (initialPane) {
      showPane(initialPane);
    } else {
      const activeNav = dialog.querySelector('.cs-nav-item.is-active');
      if (activeNav?.dataset.csPane === 'context') void contextCtrl?.load();
      if (activeNav?.dataset.csPane === 'cli-sandbox') void cliSandboxCtrl?.load();
      if (activeNav?.dataset.csPane === 'network-proxy') void networkProxyCtrl?.load();
    }
    (dialog.querySelector('.cs-nav-item.is-active') || dialog.querySelector('#clientSettingsClose'))?.focus();
  };
  const close = () => {
    cliSandboxCtrl?.pausePolling?.();
    dialog.hidden = true;
    mask.hidden = true;
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  };

  gear.addEventListener('click', (event) => { event.preventDefault(); open(); });
  // Ctrl+, (⌘+, on macOS) opens or closes settings, as in most desktop apps.
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.repeat || event.key !== ',') return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    if (dialog.hidden) open(); else close();
  });
  mask.addEventListener('click', close);
  dialog.querySelector('#clientSettingsClose')?.addEventListener('click', close);
  // capture 阶段处理 Esc 并阻止继续传播：只关设置这一层，不连带关掉下面的抽屉/弹窗
  document.addEventListener('keydown', (event) => {
    if (dialog.hidden || event.isComposing || event.keyCode === 229) return;
    // 设置之上若还弹着原生 <dialog>（确认框等），交给它自己处理
    if (document.querySelector('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopImmediatePropagation();
      search.select();
      search.focus();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (search.value) { resetFilter(); search.focus(); return; }
      close();
      return;
    }
    // 简易焦点陷阱：Tab 不跑出设置面板
    if (event.key === 'Tab') {
      const focusables = [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter((node) => !node.disabled && node.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!dialog.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }, true);
  dialog.querySelectorAll('.cs-nav-item').forEach((btn) => {
    btn.addEventListener('click', () => showPane(btn.dataset.csPane));
  });
  const motionOpts = [...dialog.querySelectorAll('.cs-motion-opt')];
  dialog.querySelector('#csPetQuality')?.addEventListener('change', event => {
    writeClientSettings({ petQuality: event.target.value });
  });
  motionOpts.forEach((btn, index) => {
    btn.addEventListener('click', () => { writeClientSettings({ motion: btn.dataset.motion }); paint(); });
    // 单选组：方向键切换
    btn.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = motionOpts[(index + step + motionOpts.length) % motionOpts.length];
      next.click();
      next.focus();
    });
  });
  dialog.querySelector('#csCloseToTray')?.addEventListener('change', (event) => {
    writeClientSettings({ closeToTray: event.target.checked });
  });
  dialog.querySelector('#csRememberWindow')?.addEventListener('change', (event) => {
    writeClientSettings({ rememberWindowPosition: event.target.checked });
  });
  dialog.querySelector('#csNotificationsEnabled')?.addEventListener('change', (event) => {
    writeClientSettings({ notificationsEnabled: event.target.checked });
  });
  dialog.querySelector('#csNotificationMerge')?.addEventListener('change', (event) => {
    writeClientSettings({ notificationMerge: event.target.checked });
  });
  dialog.querySelector('#csThemeSystem')?.addEventListener('change', (event) => {
    writeClientSettings({ theme: event.target.checked ? 'system' : resolvedTheme() });
    paint();
  });
  dialog.querySelector('#csSmoothTyping')?.addEventListener('change', (event) => {
    writeClientSettings({ smoothTyping: event.target.checked });
  });
  dialog.querySelectorAll('.cs-theme-card').forEach((card) => {
    card.addEventListener('click', () => {
      writeClientSettings({ theme: card.dataset.theme });
      paint();
    });
  });
  dialog.querySelectorAll('input[name="csLanguage"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      writeClientSettings({ language: radio.value });
    });
  });
  window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
    if (readClientSettings().theme === 'system') applyTheme('system');
  });
  paint();
  try {
    window.chrome?.webview?.addEventListener('message', (event) => {
      const data = event.data;
      if (data?.source !== 'dimension-settings') return;
      if (data.language || data.theme || 'closeToTray' in data
        || 'notificationsEnabled' in data || 'notificationMerge' in data) {
        window.__dimensionClientSettings = { ...readClientSettings(), ...data };
        if (data.language) applyLanguage(data.language);
        paint();
      }
    });
  } catch { /* no host */ }
  return { open, close, paint };
}

export function bindSidebarCollapse() {
  const app = document.getElementById('app');
  const collapse = document.getElementById('sidebarCollapseBtn');
  const expand = document.getElementById('sidebarExpandBtn');
  if (!app) return;
  const key = 'dimension-sidebar-collapsed';
  const sidebar = document.getElementById('sidebar');
  const scrim = document.getElementById('sidebarScrim');
  const narrow = matchMedia('(max-width: 900px)');
  const overlay = matchMedia('(max-width: 720px)');
  let preference = null, temporary = null;
  try { preference = localStorage.getItem(key); } catch {}
  const sync = () => {
    const collapsed = overlay.matches ? (temporary ?? true)
      : preference === '1' || (preference !== '0' && narrow.matches);
    app.classList.toggle('is-sidebar-collapsed', collapsed);
    sidebar.inert = collapsed;
    if (expand) {
      expand.hidden = !collapsed;
      expand.setAttribute('aria-expanded', String(!collapsed));
    }
    collapse?.setAttribute('aria-expanded', String(!collapsed));
  };
  const choose = (collapsed, keyboard = false) => {
    if (overlay.matches) temporary = collapsed;
    else {
      preference = collapsed ? '1' : '0';
      try { localStorage.setItem(key, preference); } catch {}
    }
    sync();
    if (keyboard || (collapsed && sidebar.contains(document.activeElement))) {
      (collapsed ? expand : collapse)?.focus({ preventScroll: true });
    }
  };
  sync();
  narrow.addEventListener('change', sync);
  overlay.addEventListener('change', () => { temporary = null; sync(); });
  collapse?.addEventListener('click', event => choose(true, !event.detail));
  expand?.addEventListener('click', event => choose(false, !event.detail));
  scrim?.addEventListener('click', () => choose(true));
  sidebar.addEventListener('click', event => {
    if (!overlay.matches || event.target.closest('[data-row-more]')) return;
    if (event.target.closest('#sidebarPublic button, [data-brand-target], .group-item, .bot-item, .pinned-item, .wrt-thread-btn, .wrt-proj-quick-new, .app.is-work-shell #sidebarNewChatBtn')) {
      // Keep the target interactive until its own handler has run.
      requestAnimationFrame(() => choose(true));
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
        document.querySelector('dialog[open], #modal:not([hidden]), #clientSettings:not([hidden])')) return;
    if (event.key === 'Escape' && overlay.matches && !sidebar.inert &&
        !document.querySelector('#brandModeMenu:not([hidden]), #sidebarFilterMenu:not([hidden]), #createMenu:not([hidden]), #botContextMenu:not([hidden])')) {
      event.preventDefault();
      choose(true, true);
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      choose(!sidebar.inert, sidebar.contains(document.activeElement));
    }
  });
}
