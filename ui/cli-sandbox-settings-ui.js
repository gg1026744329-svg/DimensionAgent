import { CLI_META, CLI_ORDER } from './cli-engine-catalog.js';
import { setCachedCliHarnesses } from './cli-reception-modal.js';

const NATIVE_CLI_DESC_OVERRIDES = {
  antigravity: 'Google 官方 Antigravity 终端代理 · Windows 原生无头流式调度多模型',
  hermes: 'Nous Research 开源编码代理 · Windows 原生直连多供应商模型',
};

function summarizeSupportedModels(desc) {
  const models = [];
  const push = (m) => {
    const clean = String(m || '').trim();
    if (!clean || models.includes(clean)) return;
    models.push(clean);
  };
  if (desc?.nativeDefaultModel) push(desc.nativeDefaultModel);
  const groups = Array.isArray(desc?.nativeModelGroups) ? desc.nativeModelGroups : [];
  for (const g of groups) {
    const list = Array.isArray(g?.models) ? g.models : [];
    for (const m of list) push(m);
  }
  return models;
}

export function bindCliSandboxSettings({ api, host, onHarnessesChanged } = {}) {
  if (!host) return { load() {}, pausePolling() {} };

  let state = {
    loading: false,
    saving: false,
    takeoverBusy: false,
    sandboxRemoved: true,
    executionPolicy: 'host_only',
    defaultWorkspaceRoot: '',
    autoWarmOnStart: true,
    windowsAutoStart: false,
    browserEngine: null,
    harnesses: [],
    notice: '',
    noticeIsError: false,
  };

  const root = document.createElement('div');
  root.className = 'cs-cli-sandbox';
  host.replaceChildren(root);

  let visible = false;
  let statusRevision = 0;

  const setNotice = (text, isError = false) => {
    state.notice = text || '';
    state.noticeIsError = Boolean(isError);
  };

  const fetchStatus = async ({ silent = false, refresh = false } = {}) => {
    if (!api) return;
    const revision = ++statusRevision;
    if (!silent) {
      state.loading = true;
      render();
    }
    try {
      const qs = refresh ? '?refresh=1' : '';
      const data = await api(`/api/dimension/cli-sandbox/status${qs}`);
      if (!visible || revision !== statusRevision) return;
      state.sandboxRemoved = data?.sandboxRemoved !== false;
      state.executionPolicy = data?.executionPolicy || 'host_only';
      if (typeof data?.defaultWorkspaceRoot === 'string') state.defaultWorkspaceRoot = data.defaultWorkspaceRoot;
      if (typeof data?.autoWarmOnStart === 'boolean') state.autoWarmOnStart = data.autoWarmOnStart;
      if (typeof data?.windowsAutoStart === 'boolean') state.windowsAutoStart = data.windowsAutoStart;
      if (data?.browserEngine && typeof data.browserEngine === 'object') {
        state.browserEngine = data.browserEngine;
      } else {
        try {
          const be = await api('/api/dimension/browser-engine/status');
          if (visible && revision === statusRevision && be && typeof be === 'object') {
            state.browserEngine = be.browserEngine || be;
          }
        } catch {}
      }
      if (Array.isArray(data?.harnesses)) {
        state.harnesses = data.harnesses;
        setCachedCliHarnesses(state.harnesses);
        onHarnessesChanged?.(state.harnesses);
      }
      state.loading = false;
      render();
    } catch (err) {
      if (!visible || revision !== statusRevision) return;
      state.loading = false;
      setNotice(`探测本机引擎与工作区状态失败：${err?.message || err}`, true);
      render();
    }
  };

  const saveSettings = async (patch, successMessage = '引擎与工作区设置已保存并立即生效') => {
    if (!api) return;
    state.saving = true;
    setNotice('正在保存设置…', false);
    render();
    try {
      const data = await api('/api/dimension/cli-sandbox/settings', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      if (typeof data?.defaultWorkspaceRoot === 'string') state.defaultWorkspaceRoot = data.defaultWorkspaceRoot;
      if (typeof data?.autoWarmOnStart === 'boolean') state.autoWarmOnStart = data.autoWarmOnStart;
      if (typeof data?.windowsAutoStart === 'boolean') state.windowsAutoStart = data.windowsAutoStart;
      if (data?.browserEngine && typeof data.browserEngine === 'object') state.browserEngine = data.browserEngine;
      if (Array.isArray(data?.harnesses)) {
        state.harnesses = data.harnesses;
        setCachedCliHarnesses(state.harnesses);
        onHarnessesChanged?.(state.harnesses);
      }
      state.saving = false;
      setNotice(successMessage, false);
      render();
    } catch (err) {
      state.saving = false;
      setNotice(`保存失败：${err?.message || err}`, true);
      render();
    }
  };

  const launchNativeLogin = async (engineId) => {
    if (!api) return;
    setNotice('', false);
    try {
      const data = await api('/api/dimension/cli-sandbox/login', {
        method: 'POST',
        body: JSON.stringify({ engineId, scope: 'host' }),
      });
      setNotice(data?.message || '已打开 Windows 本机终端登录窗口，完成授权后点击「刷新探测」。', false);
      render();
    } catch (err) {
      setNotice(err?.message || '无法打开本机终端登录窗口', true);
      render();
    }
  };

  const openBrowserTakeover = async () => {
    if (!api || state.takeoverBusy) return;
    state.takeoverBusy = true;
    setNotice('正在弹出内置 WebView2 原生接管窗口…', false);
    render();
    try {
      const data = await api('/api/dimension/browser-engine/takeover', {
        method: 'POST',
        body: JSON.stringify({ sessionId: 'default', visible: true }),
      });
      state.takeoverBusy = false;
      if (data && data.ok === false) {
        setNotice(data.error || '无法弹出 WebView2 接管窗口', true);
      } else {
        setNotice(data?.message || '已弹出 WebView2 原生接管窗口（扫码登录或通过验证后直接关闭窗口即可切回后台继续）。', false);
      }
      render();
    } catch (err) {
      state.takeoverBusy = false;
      setNotice(`弹出接管窗口失败：${err?.message || err}`, true);
      render();
    }
  };

  const makeToggleRow = (idKey, title, desc, checked, onChange) => {
    const rowEl = document.createElement('label');
    rowEl.className = 'cs-cli-toggle-row';
    rowEl.dataset.settingKey = idKey;

    const txtWrap = document.createElement('div');
    txtWrap.className = 'cs-cli-toggle-copy';
    const t = document.createElement('div');
    t.className = 'cs-cli-control-label';
    t.textContent = title;
    const d = document.createElement('div');
    d.className = 'cs-cli-item-desc';
    d.textContent = desc;
    txtWrap.append(t, d);

    const sw = document.createElement('span');
    sw.className = `cs-cli-switch${checked ? ' is-on' : ''}`;
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = Boolean(checked);
    inp.disabled = state.saving;
    inp.onchange = () => onChange(inp.checked);
    const knob = document.createElement('span');
    knob.className = 'cs-cli-switch-knob';
    sw.append(inp, knob);

    rowEl.append(txtWrap, sw);
    return rowEl;
  };

  const render = () => {
    root.replaceChildren();

    // 1. 运行架构标签 + 默认工作区根目录设置
    const topCard = document.createElement('div');
    topCard.className = 'cs-cli-card';

    const archRow = document.createElement('div');
    archRow.className = 'cs-cli-env-head';

    const archStatus = document.createElement('div');
    archStatus.className = 'cs-cli-env-status';
    const archDot = document.createElement('span');
    archDot.className = 'cs-cli-dot is-ok';
    const archTxt = document.createElement('span');
    archTxt.className = 'cs-cli-env-text';
    archTxt.textContent = 'Windows 原生执行引擎';
    const archTag = document.createElement('span');
    archTag.className = 'cs-cli-badge is-sandbox';
    archTag.textContent = 'Windows Native';
    archStatus.append(archDot, archTxt, archTag);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'cs-cli-btn is-ghost';
    refreshBtn.textContent = state.loading ? '探测中…' : '刷新探测';
    refreshBtn.disabled = state.loading;
    refreshBtn.onclick = () => void fetchStatus({ silent: false, refresh: true });

    archRow.append(archStatus, refreshBtn);
    topCard.append(archRow);

    const wsBlock = document.createElement('div');
    wsBlock.className = 'cs-cli-control-block';
    const wsLabel = document.createElement('div');
    wsLabel.className = 'cs-cli-control-label';
    wsLabel.textContent = '默认工作区目录';
    const wsRow = document.createElement('div');
    wsRow.className = 'cs-cli-inline-row';
    const wsInput = document.createElement('input');
    wsInput.type = 'text';
    wsInput.className = 'cs-input';
    wsInput.style.flex = '1';
    wsInput.placeholder = '例如 L:\\DimensionAgent\\workspaces';
    wsInput.value = state.defaultWorkspaceRoot || '';
    const commitWorkspaceRoot = () => {
      void saveSettings(
        { defaultWorkspaceRoot: wsInput.value.trim() },
        '默认工作区目录已保存'
      );
    };
    wsInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitWorkspaceRoot();
      }
    });
    const wsSaveBtn = document.createElement('button');
    wsSaveBtn.type = 'button';
    wsSaveBtn.className = 'cs-cli-btn is-primary';
    wsSaveBtn.textContent = '保存目录';
    wsSaveBtn.disabled = state.saving;
    wsSaveBtn.onclick = commitWorkspaceRoot;
    wsRow.append(wsInput, wsSaveBtn);

    const wsHint = document.createElement('p');
    wsHint.className = 'cs-note cs-cli-hint';
    wsHint.textContent = '新建临时任务默认在此目录下分配独立工作区；已有本地项目直接按所选工程目录原生读写与执行。';
    wsBlock.append(wsLabel, wsRow, wsHint);
    topCard.append(wsBlock);

    root.append(topCard);

    // 2. 内置 WebView2 浏览器引擎状态卡
    const be = state.browserEngine || null;
    const beAvail = Boolean(be?.available);
    const beVersion = String(be?.version || be?.runtimeVersion || '').trim();
    const beProfileDir = String(be?.profileDir || '').trim();

    const beCard = document.createElement('div');
    beCard.className = 'cs-cli-card cs-browser-engine-card';

    const beHead = document.createElement('div');
    beHead.className = 'cs-cli-env-head is-nowrap';

    const beStatus = document.createElement('div');
    beStatus.className = 'cs-cli-env-status';
    const beDot = document.createElement('span');
    beDot.className = `cs-cli-dot ${beAvail ? 'is-ok' : 'is-warn'}`;
    const beTitle = document.createElement('span');
    beTitle.className = 'cs-cli-env-text';
    beTitle.textContent = '内置 WebView2 浏览器引擎';
    const beStateBadge = document.createElement('span');
    beStateBadge.className = `cs-cli-badge ${beAvail ? 'is-sandbox' : 'is-unauth'}`;
    beStateBadge.textContent = state.loading && !be
      ? '探测中…'
      : (beAvail ? (beVersion ? `已就绪 · v${beVersion}` : '已就绪') : '未就绪');
    beStatus.append(beDot, beTitle, beStateBadge);

    const takeoverBtn = document.createElement('button');
    takeoverBtn.type = 'button';
    takeoverBtn.className = 'cs-cli-btn is-primary is-takeover-right';
    takeoverBtn.textContent = state.takeoverBusy ? '正在弹出…' : '弹出接管窗口';
    takeoverBtn.title = '弹出独立 WebView2 原生窗口，方便手动扫码登录或通过人机验证';
    takeoverBtn.disabled = state.takeoverBusy || (be !== null && !beAvail);
    takeoverBtn.onclick = () => void openBrowserTakeover();

    beHead.append(beStatus, takeoverBtn);
    beCard.append(beHead);

    const beDetail = document.createElement('div');
    beDetail.className = 'cs-cli-item-desc';
    beDetail.textContent = be?.detail
      || (beAvail
        ? '内置 Chromium (WebView2) 浏览器引擎运行于独立会话目录，供工坊任务与像素桌宠旁聊高速联网读取网页与页面交互，严格屏蔽本机后端接口。'
        : '未检测到 Microsoft Edge WebView2 Runtime 或 WebView2Loader.dll，请先安装系统 WebView2 运行时。');
    beCard.append(beDetail);

    if (beProfileDir || (be?.isolatedProfile !== false && beAvail)) {
      const profileRow = document.createElement('div');
      profileRow.className = 'cs-cli-meta-line';
      if (be?.isolatedProfile !== false && beAvail) {
        const isoBadge = document.createElement('span');
        isoBadge.className = 'cs-cli-badge is-auth';
        isoBadge.textContent = '独立会话 Profile';
        profileRow.append(isoBadge);
      }
      if (beProfileDir) {
        const profileLabel = document.createElement('span');
        profileLabel.className = 'cs-cli-meta-key';
        profileLabel.textContent = 'Profile 目录：';
        const profileVal = document.createElement('code');
        profileVal.className = 'cs-cli-item-pkg';
        profileVal.textContent = beProfileDir;
        profileRow.append(profileLabel, profileVal);
      }
      beCard.append(profileRow);
    }

    root.append(beCard);

    // 3. 启动预热与 Windows 开机自启卡
    const byId = new Map((state.harnesses || []).map((h) => [h.id, h]));
    const orderedIds = [
      ...CLI_ORDER,
      ...(state.harnesses || []).map((h) => h.id).filter((id) => id && !CLI_ORDER.includes(id)),
    ];
    const installedCount = orderedIds.filter((id) => {
      const d = byId.get(id);
      return Boolean(d?.hostInstalled || d?.installed);
    }).length;
    const loggedInCount = orderedIds.filter((id) => {
      const d = byId.get(id);
      return Boolean((d?.hostInstalled || d?.installed) && (d?.hostNativeConfigured || d?.nativeConfigured));
    }).length;

    const bootCard = document.createElement('div');
    bootCard.className = 'cs-cli-card';

    const bootHead = document.createElement('div');
    bootHead.className = 'cs-cli-env-head';
    const bootTitle = document.createElement('div');
    bootTitle.className = 'cs-cli-control-label';
    bootTitle.textContent = '本机 Code CLI 自动探测与原生模型管理';
    const summaryPill = document.createElement('span');
    summaryPill.className = 'cs-cli-summary-pill';
    summaryPill.textContent = `本机已装 ${installedCount}/${orderedIds.length} · 已登入 ${loggedInCount}`;
    bootHead.append(bootTitle, summaryPill);
    bootCard.append(bootHead);

    bootCard.append(
      makeToggleRow(
        'autoWarmOnStart',
        '应用启动时自动预热原生 CLI 与登入态',
        '打开软件时自动探测 Windows 本机已安装的 CLI 与登录凭据，减少首次派发任务的等待时间。',
        state.autoWarmOnStart,
        (val) => void saveSettings({ autoWarmOnStart: val }, val ? '已开启启动自动预热' : '已关闭启动自动预热')
      ),
      makeToggleRow(
        'windowsAutoStart',
        '随 Windows 开机自启',
        '登录 Windows 时自动在后台拉起 DimensionAgent，保证定时提醒与工坊任务随叫随到。',
        state.windowsAutoStart,
        (val) => void saveSettings({ windowsAutoStart: val }, val ? '已开启随 Windows 开机自启' : '已关闭开机自启')
      )
    );
    root.append(bootCard);

    if (state.notice) {
      const noticeEl = document.createElement('div');
      noticeEl.className = `cs-cli-notice${state.noticeIsError ? ' is-error' : ''}`;
      noticeEl.setAttribute('role', 'status');
      noticeEl.textContent = state.notice;
      root.append(noticeEl);
    }

    // 4. Windows 本机原生 CLI 引擎列表
    const listWrap = document.createElement('div');
    listWrap.className = 'cs-cli-list';

    for (const id of orderedIds) {
      const meta = CLI_META[id] || { label: byId.get(id)?.name || id, desc: 'Windows 本机原生编码 CLI', pkg: id };
      const desc = byId.get(id) || {};
      const hostInstalled = Boolean(desc.hostInstalled || desc.installed);
      const hostVer = String(desc.hostVersion || desc.version || '').trim();
      const hostPath = String(desc.hostBinaryPath || desc.binaryPath || '').trim();
      const hostAuth = Boolean(desc.hostNativeConfigured || desc.nativeConfigured);
      const models = summarizeSupportedModels(desc);

      const row = document.createElement('div');
      row.className = `cs-cli-item${hostInstalled ? ' is-sandbox-ready' : ''}`;
      row.dataset.engineId = id;

      const info = document.createElement('div');
      info.className = 'cs-cli-item-info';

      const titleLine = document.createElement('div');
      titleLine.className = 'cs-cli-item-title-line';
      const strong = document.createElement('strong');
      strong.className = 'cs-cli-item-name';
      strong.textContent = meta.label;
      titleLine.append(strong);

      const instBadge = document.createElement('span');
      instBadge.className = `cs-cli-badge ${hostInstalled ? 'is-sandbox' : 'is-missing'}`;
      instBadge.textContent = hostInstalled
        ? `Windows 原生${hostVer ? ` v${hostVer}` : '已装'}`
        : '本机未检测到';
      titleLine.append(instBadge);

      if (hostInstalled) {
        const authBadge = document.createElement('span');
        authBadge.className = `cs-cli-badge ${hostAuth ? 'is-auth' : 'is-unauth'}`;
        authBadge.textContent = hostAuth ? '已登入' : '未登入';
        titleLine.append(authBadge);
      }

      const descEl = document.createElement('div');
      descEl.className = 'cs-cli-item-desc';
      descEl.textContent = NATIVE_CLI_DESC_OVERRIDES[id] || meta.desc;
      info.append(titleLine, descEl);

      if (hostPath) {
        const pathEl = document.createElement('code');
        pathEl.className = 'cs-cli-item-pkg';
        pathEl.title = hostPath;
        pathEl.textContent = hostPath;
        info.append(pathEl);
      } else if (meta.pkg) {
        const pkgEl = document.createElement('code');
        pkgEl.className = 'cs-cli-item-pkg';
        pkgEl.textContent = `未安装 · 可在本机安装 ${meta.pkg}`;
        info.append(pkgEl);
      }

      if (hostInstalled && models.length) {
        const modelsEl = document.createElement('div');
        modelsEl.className = 'cs-cli-models-row';
        const preview = models.slice(0, 4).join(' · ');
        const suffix = models.length > 4 ? ` 等 ${models.length} 个模型` : '';
        modelsEl.textContent = `支持模型：${preview}${suffix}`;
        info.append(modelsEl);
      }

      const actions = document.createElement('div');
      actions.className = 'cs-cli-item-actions';

      if (hostInstalled) {
        const loginBtn = document.createElement('button');
        loginBtn.type = 'button';
        loginBtn.className = `cs-cli-btn ${hostAuth ? 'is-ghost' : 'is-primary'}`;
        loginBtn.textContent = hostAuth ? '重新登录' : '本机终端登录';
        loginBtn.title = '打开 Windows 本机官方终端完成账号登录授权';
        loginBtn.onclick = () => void launchNativeLogin(id);
        actions.append(loginBtn);
      } else {
        const hintTag = document.createElement('span');
        hintTag.className = 'cs-cli-badge is-host';
        hintTag.textContent = '仅探测本机已装 CLI';
        actions.append(hintTag);
      }

      row.append(info, actions);
      listWrap.append(row);
    }

    root.append(listWrap);

    const footerNote = document.createElement('p');
    footerNote.className = 'cs-note cs-cli-footer-note';
    footerNote.textContent =
      'DimensionAgent 采用 Windows 原生执行引擎与内置 WebView2 浏览器引擎：工坊任务可直接通过模型 API 或本机 Code CLI 引擎直出执行，并支持本机 Code CLI 自动探测、登录态管理与蓝图拓展。';
    root.append(footerNote);
  };

  render();

  return {
    load(opts = {}) {
      visible = true;
      return fetchStatus({ silent: false, refresh: Boolean(opts.refresh) });
    },
    pausePolling() {
      visible = false;
      ++statusRevision;
    },
  };
}
