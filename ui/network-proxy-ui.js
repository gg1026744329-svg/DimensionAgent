const MODE_OPTIONS = [
  {
    id: 'auto',
    label: '自动代理',
    badge: '推荐',
    desc: '智能分流：需要代理的网络请求自动接入延迟最低的可用代理，能够直连的请求自动直连（未知域名直连优先，受阻自动切入代理并记忆）；自动识别本机活跃代理并支持实时延迟测速。',
  },
  {
    id: 'global',
    label: '全局代理',
    badge: '',
    desc: '全软件强制走全局代理：留空地址时将自动选用测速最快的可用代理（支持 v2rayN / Clash / Mihomo 等），也可手动填写地址并单独测速。',
  },
  {
    id: 'none',
    label: '无代理',
    badge: '',
    desc: '强制全软件直连，主动忽略电脑系统代理、本机代理探测与子进程环境变量。',
  },
];

const SOURCE_LABELS = {
  'windows-system': '系统代理',
  'windows-registry': '注册表代理',
  'windows-pac': 'PAC 自动脚本',
  environment: '环境变量',
  'local-probe': '自动识别',
  custom: '手动填写',
  none: '未检测到',
};

function ensureProxyStyles() {
  if (document.getElementById('dimension-network-proxy-styles')) return;
  const style = document.createElement('style');
  style.id = 'dimension-network-proxy-styles';
  style.textContent = `
    .np-root { display: flex; flex-direction: column; gap: 14px; font-size: var(--fs-13); color: var(--color-ink, #1f2328); }
    .np-card { border: 1px solid var(--color-edge, rgba(0,0,0,.1)); border-radius: 12px; padding: 14px 16px; background: var(--color-surface-soft, rgba(127,127,127,.04)); display: flex; flex-direction: column; gap: 10px; }
    .np-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .np-title { font-weight: 600; font-size: var(--fs-14); color: var(--color-ink, #1f2328); display: inline-flex; align-items: center; gap: 6px; }
    .np-badge { font-size: var(--fs-11); padding: 2px 8px; border-radius: 999px; background: var(--color-accent-soft, rgba(196,98,63,.12)); color: var(--color-accent, #c4623f); font-weight: 500; }
    .np-badge.is-idle { background: color-mix(in srgb, var(--color-ink, #6b7280) 10%, transparent); color: var(--color-ink-secondary, #6b7280); }
    .np-badge.is-ok { background: rgba(34,139,84,.14); color: #1f7a4c; }
    html:is([data-theme="nightink"], [data-theme="codex"]) .np-badge.is-ok { background: rgba(52,211,153,.18); color: #6ee7b7; }
    .np-sys-grid { display: grid; grid-template-columns: minmax(86px, max-content) 1fr; gap: 8px 10px; font-size: var(--fs-13); align-items: start; }
    .np-sys-k { color: var(--color-ink-secondary, #6b7280); line-height: 1.5; padding-top: 2px; }
    .np-sys-v { color: var(--color-ink, #1f2328); word-break: break-all; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--fs-12); line-height: 1.5; }
    .np-sys-v.is-prose { font-family: inherit; font-size: var(--fs-13); }
    .np-chan-row { display: flex; flex-wrap: wrap; gap: 8px; }
    .np-chan-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: var(--fs-12); color: var(--color-ink, #1f2328); background: var(--color-raised, #fff); border: 1px solid var(--color-edge, rgba(0,0,0,.1)); }
    .np-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #9ca3af; }
    .np-dot.is-fast { background: #16a34a; }
    .np-dot.is-mid { background: #d97706; }
    .np-dot.is-slow { background: #dc2626; }
    .np-dot.is-off { background: #9ca3af; }
    .np-cand-list { display: flex; flex-direction: column; gap: 6px; width: 100%; }
    .np-cand-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--color-edge, rgba(0,0,0,.1)); background: var(--color-raised, #fff); color: var(--color-ink, #1f2328); transition: border-color .15s ease; flex-wrap: nowrap; }
    .np-cand-item.is-best { border-color: color-mix(in srgb, var(--color-accent, #c4623f) 58%, var(--color-edge, rgba(0,0,0,.1))); background: color-mix(in srgb, var(--color-accent, #c4623f) 8%, var(--color-raised, #fff)); }
    .np-cand-main { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; flex-wrap: wrap; }
    .np-cand-url { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--fs-12); font-weight: 500; color: var(--color-ink, #1f2328); word-break: break-all; }
    .np-cand-src { font-size: var(--fs-11); padding: 1px 6px; border-radius: 6px; background: color-mix(in srgb, var(--color-ink, #6b7280) 10%, transparent); color: var(--color-ink-secondary, #6b7280); white-space: nowrap; }
    .np-cand-best-tag { font-size: var(--fs-11); padding: 1px 6px; border-radius: 999px; background: var(--color-accent, #c4623f); color: #fff; font-weight: 500; white-space: nowrap; }
    .np-cand-right { display: inline-flex; align-items: center; gap: 6px; flex: none; margin-left: auto; }
    .np-lat { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--fs-12); font-weight: 600; padding: 2px 7px; border-radius: 999px; white-space: nowrap; }
    .np-lat.is-fast { background: rgba(22,163,74,.14); color: #15803d; }
    .np-lat.is-mid { background: rgba(217,119,6,.15); color: #b45309; }
    .np-lat.is-slow { background: rgba(220,38,38,.14); color: #b91c1c; }
    .np-lat.is-dead { background: color-mix(in srgb, var(--color-ink, #6b7280) 11%, transparent); color: var(--color-ink-secondary, #6b7280); font-family: inherit; font-weight: 500; }
    html:is([data-theme="nightink"], [data-theme="codex"]) .np-lat.is-fast { background: rgba(52,211,153,.18); color: #6ee7b7; }
    html:is([data-theme="nightink"], [data-theme="codex"]) .np-lat.is-mid { background: rgba(251,191,36,.18); color: #fcd34d; }
    html:is([data-theme="nightink"], [data-theme="codex"]) .np-lat.is-slow { background: rgba(248,113,113,.22); color: #fca5a5; }
    .np-cand-use { border: 1px solid var(--color-edge, rgba(0,0,0,.14)); border-radius: 7px; padding: 3px 8px; font-size: var(--fs-12); background: var(--color-surface-soft, transparent); color: var(--color-ink, #1f2328); cursor: pointer; white-space: nowrap; }
    .np-cand-use:hover:not(:disabled) { border-color: var(--color-accent, #c4623f); color: var(--color-accent, #c4623f); }
    .np-modes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .np-mode-btn { text-align: left; border: 1px solid var(--color-edge, rgba(0,0,0,.12)); border-radius: 10px; padding: 10px 11px; background: var(--color-raised, #fff); color: var(--color-ink, #1f2328); cursor: pointer; transition: border-color .15s, background .15s, box-shadow .15s; display: flex; flex-direction: column; gap: 4px; }
    .np-mode-btn:hover { border-color: var(--color-accent, #c4623f); }
    .np-mode-btn.is-active { border-color: var(--color-accent, #c4623f); background: var(--color-accent-soft, rgba(196,98,63,.1)); box-shadow: 0 0 0 1px var(--color-accent, #c4623f) inset; }
    .np-mode-name { font-weight: 600; font-size: var(--fs-13); color: var(--color-ink, #1f2328); display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
    .np-mode-tag { font-size: var(--fs-11); padding: 1px 6px; border-radius: 999px; background: var(--color-accent, #c4623f); color: #fff; font-weight: 500; }
    .np-mode-desc { font-size: var(--fs-12); color: var(--color-ink-secondary, #6b7280); line-height: 1.5; margin: 0; }
    .np-field { display: flex; flex-direction: column; gap: 6px; }
    .np-field label { font-size: var(--fs-13); font-weight: 500; color: var(--color-ink, #1f2328); }
    .np-input-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .np-input { flex: 1; min-width: 180px; border: 1px solid var(--color-composer-ring, var(--color-edge, rgba(0,0,0,.15))); border-radius: 8px; padding: 7px 10px; font-size: var(--fs-13); background: var(--color-composer, var(--color-raised, #fff)); color: var(--color-ink, #1f2328); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .np-input::placeholder { color: var(--color-ink-tertiary, #9ca3af); }
    .np-input:focus { outline: none; border-color: var(--color-accent, #c4623f); }
    .np-btn { border: 1px solid var(--color-edge, rgba(0,0,0,.16)); border-radius: 8px; padding: 6px 12px; font-size: var(--fs-13); background: var(--color-raised, #fff); color: var(--color-ink, #1f2328); cursor: pointer; white-space: nowrap; }
    .np-btn:hover:not(:disabled) { border-color: var(--color-accent, #c4623f); color: var(--color-accent, #c4623f); }
    .np-btn.is-primary { background: var(--color-accent, #c4623f); border-color: var(--color-accent, #c4623f); color: #fff; font-weight: 500; }
    .np-btn.is-primary:hover:not(:disabled) { filter: brightness(1.06); color: #fff; }
    .np-btn:disabled { opacity: .55; cursor: not-allowed; }
    .np-actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .np-status { font-size: var(--fs-12); color: var(--color-ink-secondary, #6b7280); min-height: 18px; }
    .np-status.is-error { color: var(--color-danger, #cf3636); }
    .np-status.is-ok { color: var(--color-success, #2b7a4b); }
    html:is([data-theme="nightink"], [data-theme="codex"]) .np-status.is-ok { color: #6ee7b7; }
    html:is([data-theme="nightink"], [data-theme="codex"]) .np-status.is-error { color: #fca5a5; }
    .np-hint { font-size: var(--fs-12); color: var(--color-ink-secondary, #6b7280); line-height: 1.55; margin: 0; }
  `;
  document.head.appendChild(style);
}

function latencyTier(ms) {
  if (typeof ms !== 'number' || ms < 0) return 'dead';
  if (ms <= 260) return 'fast';
  if (ms <= 650) return 'mid';
  return 'slow';
}

export function bindNetworkProxySettings({ api, host } = {}) {
  if (!host || !api) return { load() {} };
  ensureProxyStyles();

  const state = {
    loading: false,
    testing: false,
    saving: false,
    dirty: false,
    settings: {
      mode: 'auto',
      proxyUrl: '',
      bypass: 'localhost,127.0.0.1,::1',
      applyToSandbox: true,
    },
    systemProxy: null,
    effective: null,
    customProbe: null,
    notice: '',
    noticeKind: '',
  };

  const root = document.createElement('div');
  root.className = 'np-root';
  host.innerHTML = '';
  host.appendChild(root);

  const render = () => {
    const sys = state.systemProxy || {};
    const eff = state.effective || {};
    const curMode = state.settings.mode || 'auto';
    const busy = state.loading || state.testing || state.saving;
    const activeOpt = MODE_OPTIONS.find((m) => m.id === curMode) || MODE_OPTIONS[0];

    root.innerHTML = '';

    // 1. Live Intelligent Routing & Latency Benchmark Card
    const sysCard = document.createElement('div');
    sysCard.className = 'np-card';

    const sysHead = document.createElement('div');
    sysHead.className = 'np-card-head';
    const sysTitle = document.createElement('span');
    sysTitle.className = 'np-title';
    sysTitle.textContent = '网络分流与代理测速';

    const sysBadge = document.createElement('span');
    if (curMode === 'none') {
      sysBadge.className = 'np-badge is-idle';
      sysBadge.textContent = '强制直连';
    } else if (eff.useProxy) {
      sysBadge.className = 'np-badge is-ok';
      const bestMs = typeof sys.bestProxyLatencyMs === 'number' && sys.bestProxyLatencyMs > 0
        ? ` · ${sys.bestProxyLatencyMs} ms`
        : '';
      sysBadge.textContent = curMode === 'auto' ? `智能分流${bestMs}` : `全局代理${bestMs}`;
    } else {
      sysBadge.className = 'np-badge is-idle';
      sysBadge.textContent = '当前直连';
    }

    const headRight = document.createElement('div');
    headRight.style.display = 'inline-flex';
    headRight.style.alignItems = 'center';
    headRight.style.gap = '8px';
    headRight.append(sysBadge);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'np-btn';
    refreshBtn.textContent = (state.testing || state.loading) ? '识别与测速中…' : '识别代理并测速';
    refreshBtn.disabled = busy;
    refreshBtn.addEventListener('click', () => {
      const customTarget = curMode === 'global' ? String(state.settings.proxyUrl || '').trim() : '';
      void runLatencyTest(customTarget);
    });
    headRight.append(refreshBtn);

    sysHead.append(sysTitle, headRight);
    sysCard.append(sysHead);

    const grid = document.createElement('div');
    grid.className = 'np-sys-grid';
    const addRow = (k, v, prose = false) => {
      const kd = document.createElement('div');
      kd.className = 'np-sys-k';
      kd.textContent = k;
      const vd = document.createElement('div');
      vd.className = prose ? 'np-sys-v is-prose' : 'np-sys-v';
      vd.textContent = v;
      grid.append(kd, vd);
    };

    addRow('当前分流策略', eff.summary || '正在检测网络环境…', true);

    // Direct reachability baseline pills (Domestic + Overseas)
    if (sys.latencyTested) {
      const kd = document.createElement('div');
      kd.className = 'np-sys-k';
      kd.textContent = '直连基准检测';
      const chanRow = document.createElement('div');
      chanRow.className = 'np-chan-row';

      const mkPill = (label, ok, ms, failText) => {
        const pill = document.createElement('span');
        pill.className = 'np-chan-pill';
        const dot = document.createElement('span');
        dot.className = `np-dot is-${ok ? latencyTier(ms) : 'off'}`;
        const txt = document.createElement('span');
        txt.textContent = ok
          ? `${label} · ${ms > 0 ? `${ms} ms` : '畅通'}`
          : `${label} · ${failText}`;
        pill.append(dot, txt);
        return pill;
      };
      chanRow.append(
        mkPill('国内直连', Boolean(sys.directDomesticOk), sys.directDomesticLatencyMs, '超时'),
        mkPill('海外直连', Boolean(sys.directOverseasOk), sys.directOverseasLatencyMs, '需走代理')
      );
      grid.append(kd, chanRow);
    }

    // Ranked candidate proxies with live latency badges
    const candidates = Array.isArray(sys.proxyCandidates) && sys.proxyCandidates.length
      ? sys.proxyCandidates
      : (Array.isArray(sys.detectedLocalProxies)
        ? sys.detectedLocalProxies.map((u) => ({
            proxyUrl: u,
            protocol: u.startsWith('socks') ? 'socks5' : 'http',
            source: 'local-probe',
            portAlive: true,
            reachable: false,
            latencyMs: -1,
            error: '',
          }))
        : []);

    const candKey = document.createElement('div');
    candKey.className = 'np-sys-k';
    candKey.textContent = '可用代理测速';
    const candList = document.createElement('div');
    candList.className = 'np-cand-list';

    if (candidates.length) {
      for (const c of candidates) {
        const row = document.createElement('div');
        const isBest = Boolean(sys.bestProxyUrl && c.proxyUrl === sys.bestProxyUrl && c.reachable);
        row.className = `np-cand-item${isBest ? ' is-best' : ''}`;

        const left = document.createElement('div');
        left.className = 'np-cand-main';
        const urlEl = document.createElement('span');
        urlEl.className = 'np-cand-url';
        urlEl.textContent = c.proxyUrl;

        const srcEl = document.createElement('span');
        srcEl.className = 'np-cand-src';
        const protoLabel = String(c.protocol || 'http').toUpperCase();
        const srcLabel = SOURCE_LABELS[c.source] || '自动识别';
        srcEl.textContent = `${protoLabel} · ${srcLabel}`;
        left.append(urlEl, srcEl);

        if (isBest) {
          const bestTag = document.createElement('span');
          bestTag.className = 'np-cand-best-tag';
          bestTag.textContent = '自动优选';
          left.append(bestTag);
        }

        const right = document.createElement('div');
        right.className = 'np-cand-right';

        const latEl = document.createElement('span');
        if (c.reachable && typeof c.latencyMs === 'number' && c.latencyMs >= 0) {
          latEl.className = `np-lat is-${latencyTier(c.latencyMs)}`;
          latEl.textContent = `${c.latencyMs} ms`;
        } else if (sys.latencyTested) {
          latEl.className = 'np-lat is-dead';
          latEl.textContent = c.error || (c.portAlive ? '上游不可达' : '未响应');
        } else {
          latEl.className = 'np-lat is-dead';
          latEl.textContent = '待测速';
        }
        right.append(latEl);

        if (c.reachable || c.portAlive) {
          const useBtn = document.createElement('button');
          useBtn.type = 'button';
          useBtn.className = 'np-cand-use';
          useBtn.disabled = busy;
          useBtn.textContent = (curMode === 'global' && eff.activeProxyUrl === c.proxyUrl) ? '使用中' : '设为全局';
          useBtn.addEventListener('click', () => {
            if (state.saving) return;
            state.settings.mode = 'global';
            state.settings.proxyUrl = c.proxyUrl;
            void save();
          });
          right.append(useBtn);
        }

        row.append(left, right);
        candList.append(row);
      }
    } else {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'np-sys-v is-prose';
      emptyEl.textContent = sys.autoConfigUrl
        ? `PAC 脚本：${sys.autoConfigUrl}`
        : '未检测到活跃代理端口（如已开启代理软件，点击上方「识别代理并测速」）';
      candList.append(emptyEl);
    }

    grid.append(candKey, candList);
    sysCard.append(grid);
    root.append(sysCard);

    // 2. Mode Selector + Global Form Card
    const cfgCard = document.createElement('div');
    cfgCard.className = 'np-card';

    const cfgHead = document.createElement('div');
    cfgHead.className = 'np-card-head';
    const cfgTitle = document.createElement('span');
    cfgTitle.className = 'np-title';
    cfgTitle.textContent = '代理接入模式';
    cfgHead.append(cfgTitle);
    cfgCard.append(cfgHead);

    const modesWrap = document.createElement('div');
    modesWrap.className = 'np-modes';
    modesWrap.setAttribute('role', 'radiogroup');
    modesWrap.setAttribute('aria-label', '代理接入模式');
    for (const opt of MODE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.disabled = busy;
      btn.className = `np-mode-btn${curMode === opt.id ? ' is-active' : ''}`;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', curMode === opt.id ? 'true' : 'false');
      const nameRow = document.createElement('span');
      nameRow.className = 'np-mode-name';
      nameRow.textContent = opt.label;
      if (opt.badge) {
        const tag = document.createElement('span');
        tag.className = 'np-mode-tag';
        tag.textContent = opt.badge;
        nameRow.append(tag);
      }
      btn.append(nameRow);
      btn.addEventListener('click', () => {
        if (state.saving) return;
        state.settings.mode = opt.id;
        state.notice = '';
        state.noticeKind = '';
        render();
        void save();
      });
      modesWrap.append(btn);
    }
    cfgCard.append(modesWrap);

    const modeDesc = document.createElement('p');
    modeDesc.className = 'np-mode-desc';
    modeDesc.textContent = activeOpt.desc;
    cfgCard.append(modeDesc);

    // Global Proxy Address Input (visible in global mode)
    if (curMode === 'global') {
      const urlField = document.createElement('div');
      urlField.className = 'np-field';
      const urlLabel = document.createElement('label');
      urlLabel.setAttribute('for', 'npProxyUrlInput');
      urlLabel.textContent = '全局代理地址（留空则自动选用测速最快的可用代理）';
      const urlRow = document.createElement('div');
      urlRow.className = 'np-input-row';
      const urlInput = document.createElement('input');
      urlInput.id = 'npProxyUrlInput';
      urlInput.type = 'text';
      urlInput.disabled = busy;
      urlInput.className = 'np-input';
      urlInput.placeholder = sys.bestProxyUrl || sys.proxyUrl
        ? `留空自动使用：${sys.bestProxyUrl || sys.proxyUrl}`
        : '留空自动识别，或手动填写如 http://127.0.0.1:10808';
      urlInput.value = state.settings.proxyUrl || '';
      urlInput.addEventListener('input', () => {
        state.settings.proxyUrl = urlInput.value;
        state.dirty = true;
      });
      urlInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); void save(); }
      });
      urlRow.append(urlInput);

      const testUrlBtn = document.createElement('button');
      testUrlBtn.type = 'button';
      testUrlBtn.className = 'np-btn';
      testUrlBtn.textContent = state.testing ? '测速中…' : '测试延迟';
      testUrlBtn.disabled = busy;
      testUrlBtn.addEventListener('click', () => {
        void runLatencyTest(String(urlInput.value || '').trim());
      });
      urlRow.append(testUrlBtn);

      const autoDetectBtn = document.createElement('button');
      autoDetectBtn.type = 'button';
      autoDetectBtn.className = 'np-btn';
      autoDetectBtn.textContent = '自动优选';
      autoDetectBtn.disabled = busy;
      autoDetectBtn.addEventListener('click', () => {
        state.settings.proxyUrl = '';
        urlInput.value = '';
        void save();
      });
      urlRow.append(autoDetectBtn);

      urlField.append(urlLabel, urlRow);
      cfgCard.append(urlField);
    }

    // Bypass Options (shown in auto & global modes)
    if (curMode !== 'none') {
      const bypassField = document.createElement('div');
      bypassField.className = 'np-field';
      const bypassLabel = document.createElement('label');
      bypassLabel.setAttribute('for', 'npBypassInput');
      bypassLabel.textContent = '强制直连的地址（不走代理，逗号分隔）';
      const bypassInput = document.createElement('input');
      bypassInput.id = 'npBypassInput';
      bypassInput.type = 'text';
      bypassInput.disabled = busy;
      bypassInput.className = 'np-input';
      bypassInput.placeholder = 'localhost,127.0.0.1,::1,*.internal';
      bypassInput.value = state.settings.bypass || 'localhost,127.0.0.1,::1';
      bypassInput.addEventListener('input', () => {
        state.settings.bypass = bypassInput.value;
        state.dirty = true;
      });
      bypassField.append(bypassLabel, bypassInput);
      cfgCard.append(bypassField);
    }

    const actions = document.createElement('div');
    actions.className = 'np-actions';

    const status = document.createElement('span');
    status.className = `np-status${state.noticeKind ? ` is-${state.noticeKind}` : ''}`;
    status.setAttribute('role', 'status');
    status.textContent = state.notice;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'np-btn is-primary';
    saveBtn.textContent = state.saving ? '正在应用…' : '保存并立即生效';
    saveBtn.disabled = busy;
    saveBtn.addEventListener('click', () => { void save(); });

    actions.append(status, saveBtn);
    cfgCard.append(actions);

    const footerHint = document.createElement('p');
    footerHint.className = 'np-hint';
    footerHint.textContent = '自动代理下：国内模型、本地回环及可直连域名自动直连；海外模型 API、联网查证与海外本机 Code CLI 自动接入测速最快的可用代理；未知第三方域名首次优先直连，若连接受阻则自动切入代理并记忆，无需重启客户端。';
    cfgCard.append(footerHint);

    root.append(cfgCard);
  };

  const load = async (announce = false) => {
    if (state.loading || state.saving || state.testing) return;
    state.loading = true;
    if (announce) {
      state.notice = '正在识别可用代理并进行延迟测试…';
      state.noticeKind = '';
    }
    render();
    try {
      const path = announce ? '/api/dimension/network-proxy?test=1' : '/api/dimension/network-proxy';
      const data = await api(path);
      if (data?.settings && !state.dirty) {
        state.settings = {
          mode: data.settings.mode || 'auto',
          proxyUrl: data.settings.proxyUrl || '',
          bypass: data.settings.bypass || 'localhost,127.0.0.1,::1',
          applyToSandbox: data.settings.applyToSandbox !== false,
        };
      }
      state.systemProxy = data?.systemProxy || null;
      state.effective = data?.effective || null;
      if (announce) {
        const sys = state.systemProxy || {};
        state.notice = sys.bestProxyUrl
          ? `测速完成：优选可用代理 ${sys.bestProxyUrl}（${sys.bestProxyLatencyMs} ms）。`
          : '检测完成：当前未发现可用外部代理，可直连目标将直接连接。';
        state.noticeKind = 'ok';
      }
    } catch (err) {
      state.notice = err?.message || '读取代理设置失败';
      state.noticeKind = 'error';
    } finally {
      state.loading = false;
      render();
    }
  };

  const runLatencyTest = async (customProxyUrl = '') => {
    if (state.testing || state.saving || state.loading) return;
    state.testing = true;
    state.notice = customProxyUrl
      ? `正在测试 ${customProxyUrl} 及本机可用代理延迟…`
      : '正在自动识别可用代理并测试延迟…';
    state.noticeKind = '';
    render();
    try {
      const payload = customProxyUrl ? { proxyUrl: customProxyUrl } : {};
      const data = await api('/api/dimension/network-proxy/test', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (data?.settings && !state.dirty) {
        state.settings = {
          mode: data.settings.mode || 'auto',
          proxyUrl: data.settings.proxyUrl || '',
          bypass: data.settings.bypass || 'localhost,127.0.0.1,::1',
          applyToSandbox: data.settings.applyToSandbox !== false,
        };
      }
      state.systemProxy = data?.systemProxy || null;
      state.effective = data?.effective || null;
      state.customProbe = data?.customProbe || null;
      const cp = state.customProbe;
      const sys = state.systemProxy || {};
      if (cp && customProxyUrl) {
        if (cp.reachable) {
          state.notice = `代理 ${cp.proxyUrl} 可用，实测延迟 ${cp.latencyMs} ms。`;
          state.noticeKind = 'ok';
        } else {
          state.notice = `代理 ${cp.proxyUrl} 不可用：${cp.error || '连接超时'}`;
          state.noticeKind = 'error';
        }
      } else if (sys.bestProxyUrl) {
        const okCount = (sys.proxyCandidates || []).filter((c) => c.reachable).length;
        state.notice = `测速完成：识别到 ${okCount} 个可用代理，已自动优选 ${sys.bestProxyUrl}（${sys.bestProxyLatencyMs} ms）。`;
        state.noticeKind = 'ok';
      } else {
        state.notice = sys.directOverseasOk
          ? `测速完成：当前网络海外可直连（${sys.directOverseasLatencyMs} ms），无需代理。`
          : '测速完成：未检测到可用代理，能够直连的请求将走直连。';
        state.noticeKind = 'ok';
      }
    } catch (err) {
      state.notice = err?.message || '代理延迟测试失败';
      state.noticeKind = 'error';
    } finally {
      state.testing = false;
      render();
    }
  };

  const save = async () => {
    if (state.saving) return;
    state.saving = true;
    state.notice = '正在保存并立即应用代理配置…';
    state.noticeKind = '';
    render();
    try {
      const payload = {
        mode: state.settings.mode,
        proxyUrl: String(state.settings.proxyUrl || '').trim(),
        bypass: String(state.settings.bypass || '').trim(),
        applyToSandbox: Boolean(state.settings.applyToSandbox),
      };
      const data = await api('/api/dimension/network-proxy', { method: 'PUT', body: JSON.stringify(payload) });
      if (data?.settings) {
        state.settings = {
          mode: data.settings.mode || 'auto',
          proxyUrl: data.settings.proxyUrl || '',
          bypass: data.settings.bypass || 'localhost,127.0.0.1,::1',
          applyToSandbox: data.settings.applyToSandbox !== false,
        };
      }
      state.systemProxy = data?.systemProxy || null;
      state.effective = data?.effective || null;
      state.dirty = false;
      state.notice = data?.effective?.summary
        ? `已生效：${data.effective.summary}`
        : '代理设置已保存并立即生效。';
      state.noticeKind = 'ok';
    } catch (err) {
      state.notice = err?.message || '保存代理设置失败';
      state.noticeKind = 'error';
    } finally {
      state.saving = false;
      render();
    }
  };

  render();
  return { load };
}
