const QUICK_PRESETS = [
  { label: '8K', tokens: 8192 },
  { label: '32K', tokens: 32768 },
  { label: '64K', tokens: 65536 },
  { label: '128K', tokens: 131072 },
  { label: '256K', tokens: 262144 },
  { label: '512K', tokens: 524288 },
  { label: '1M', tokens: 1048576 },
  { label: '2M', tokens: 2097152 },
];

function formatTokenBadge(n) {
  const val = Number(n) || 0;
  if (val >= 1048576) {
    const m = val / 1048576;
    return `${Number.isInteger(m) ? m : m.toFixed(2).replace(/\.?0+$/, '')}M · ${val.toLocaleString('zh-CN')} tokens`;
  }
  const k = val / 1024;
  return `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, '')}K · ${val.toLocaleString('zh-CN')} tokens`;
}

export function bindContextLimits({ api, dialog }) {
  const section = document.createElement('section');
  section.className = 'context-limits';
  section.innerHTML = `
    <form class="context-form">
      <section class="ctx-model-section" aria-label="Work 模型上下文">
        <h3>Work 模型上下文</h3>
        <div class="ctx-model-toolbar"><input class="ctx-model-filter" type="search" placeholder="搜索线路或模型" aria-label="搜索线路或模型">
        <button class="ctx-model-refresh" type="button">刷新模型列表</button></div>
        <div class="ctx-model-list"></div>
        <p class="ctx-filter-empty" hidden>没有匹配的线路或模型。</p>
      </section>
      <h3>Chat 上下文</h3>
      <div class="context-gate-banner" id="ctxGateBanner"></div>
      <div class="context-fields"></div>
      <p class="context-status" role="status"></p>
      <footer class="context-footer">
        <button type="button" class="context-reset">重置 Chat 推荐值</button>
        <button type="submit" class="context-save-btn">保存并立即生效</button>
      </footer>
    </form>`;
  dialog.append(section);

  const form = section.querySelector('form');
  const status = section.querySelector('.context-status');
  const fields = section.querySelector('.context-fields');
  const gateBanner = section.querySelector('#ctxGateBanner');
  const workPolicyCard = section.querySelector('.ctx-model-list');

  let version = 0;
  let busy = false;
  let snapshot;

  const lock = () => {
    for (const ctrl of form.querySelectorAll('input,button,select')) {
      ctrl.disabled = busy || !snapshot;
    }
  };

  const filter = section.querySelector('.ctx-model-filter');
  function filterRows() {
    const query = filter.value.trim().toLowerCase();
    let matches = 0;
    for (const group of workPolicyCard.children) {
      const rows = [...group.querySelectorAll('.ctx-model-row')];
      for (const row of rows) row.hidden = !row.querySelector('select').getAttribute('aria-label').toLowerCase().includes(query);
      group.hidden = rows.every(row => row.hidden);
      if (!group.hidden) matches++;
    }
    section.querySelector('.ctx-filter-empty').hidden = !query || matches > 0 || !workPolicyCard.childElementCount;
  }
  filter.oninput = filterRows;

  const paint = (data) => {
    snapshot = data;
    const minVal = Number(data.min) || 4096;
    const maxVal = Number(data.max) || 2097152;
    if (gateBanner) {
      gateBanner.textContent = `Chat 自定义范围：最低 ${minVal.toLocaleString('zh-CN')} (${Math.round(minVal / 1024)}K) ～ 最高 ${maxVal.toLocaleString('zh-CN')} (${Math.round(maxVal / 1048576)}M) tokens`;
    }
    workPolicyCard.replaceChildren();
    let provider = '', group;
    for (const model of data.modelWindows || []) {
      if (!group || provider !== model.providerId) {
        provider = model.providerId;
        group = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = provider;
        group.append(legend);
        workPolicyCard.append(group);
      }
      const row = document.createElement('div');
      row.className = 'ctx-model-row';
      const name = document.createElement('strong');
      name.textContent = model.model;
      const label = provider + ' / ' + model.model;
      const select = document.createElement('select');
      select.setAttribute('aria-label', label + ' 上下文窗口');
      const id = model.model.split('/').pop().toLowerCase();
      const official = ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp',
        'deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214', 'deepseek-v4-pro-0813'].includes(id) && model.automatic === 1048576;
      const known = model.source === 'provider' || official;
      const limit = document.createElement('small');
      limit.className = 'ctx-window-limit';
      const capacity = formatTokenBadge(model.automatic);
      limit.textContent = model.source === 'provider' ? '线路声明上限 · ' + capacity :
        official ? '官方模型上限 · ' + capacity : '上限待确认 · 自动估算 ' + capacity;
      const identity = document.createElement('div');
      identity.className = 'ctx-model-identity';
      identity.append(name, limit);
      select.add(new Option('自动 · ' + capacity.split(' · ')[0], 'auto'));
      for (const p of QUICK_PRESETS) select.add(new Option(p.label, String(p.tokens)));
      select.add(new Option('自定义 tokens', 'custom'));
      const exact = document.createElement('input');
      exact.type = 'number';
      exact.min = '8192';
      exact.max = '4194304';
      exact.step = '1';
      exact.setAttribute('aria-label', label + ' 自定义 tokens');
      exact.value = String(model.tokens ?? model.automatic);
      select.value = model.tokens == null ? 'auto' :
        QUICK_PRESETS.some(p => p.tokens === model.tokens) ? String(model.tokens) : 'custom';
      const warning = document.createElement('small');
      warning.className = 'ctx-window-warning';
      warning.setAttribute('role', 'status');
      const updateWarning = () => {
        const n = Number(select.value === 'custom' ? exact.value : select.value);
        const above = select.value !== 'auto' && n > model.automatic;
        warning.hidden = !above;
        warning.textContent = above ? (known ? '所选窗口超过标注上限，请核对线路支持的容量。' :
          '所选窗口高于自动估算值，请核对线路支持的容量。') : '';
      };
      const sync = () => {
        exact.hidden = select.value !== 'custom';
        exact.required = !exact.hidden;
        if (exact.hidden) exact.value = select.value === 'auto' ? model.automatic : select.value;
        updateWarning();
      };
      select.onchange = sync;
      exact.oninput = updateWarning;
      sync();
      const controls = document.createElement('div');
      controls.className = 'ctx-window-controls';
      controls.append(select, exact);
      row.append(identity, controls, warning);
      group.append(row);
    }
    filterRows();
    if (!group) workPolicyCard.textContent = '添加 API 线路并配置模型后，可在这里设置窗口。';
    fields.replaceChildren();

    for (const [id, item] of Object.entries(data.recommendations || {})) {
      const curTokens = Math.min(maxVal, Math.max(minVal, Number(data.limits?.[id] ?? item.tokens)));

      const card = document.createElement('div');
      card.className = 'ctx-limit-card';

      const head = document.createElement('div');
      head.className = 'ctx-limit-head';
      const title = document.createElement('strong');
      title.className = 'ctx-limit-title';
      title.textContent = item.label;
      const badge = document.createElement('span');
      badge.className = 'ctx-limit-badge';
      badge.textContent = formatTokenBadge(curTokens);
      head.append(title, badge);

      const hint = document.createElement('small');
      hint.className = 'ctx-limit-hint';
      hint.textContent = item.reason || '';

      const controls = document.createElement('div');
      controls.className = 'ctx-limit-controls';

      const range = document.createElement('input');
      range.type = 'range';
      range.className = 'ctx-limit-range';
      range.min = String(minVal);
      range.max = String(maxVal);
      range.step = '4096';
      range.value = String(curTokens);
      range.setAttribute('aria-label', `${item.label} 滑块调节`);

      const numInput = document.createElement('input');
      numInput.type = 'number';
      numInput.className = 'ctx-limit-number';
      numInput.name = id;
      numInput.min = String(minVal);
      numInput.max = String(maxVal);
      numInput.step = '1';
      numInput.required = true;
      numInput.value = String(curTokens);
      numInput.setAttribute('aria-label', `${item.label} 精确上限（tokens）`);

      const chips = document.createElement('div');
      chips.className = 'ctx-limit-chips';

      const syncActiveChip = (val) => {
        const n = Number(val);
        badge.textContent = formatTokenBadge(n);
        for (const c of chips.querySelectorAll('button')) {
          c.classList.toggle('is-active', Number(c.dataset.tokens) === n);
        }
      };

      for (const preset of QUICK_PRESETS) {
        if (preset.tokens < minVal || preset.tokens > maxVal) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ctx-preset-chip';
        chip.dataset.tokens = String(preset.tokens);
        chip.textContent = preset.label;
        chip.onclick = () => {
          numInput.value = String(preset.tokens);
          range.value = String(preset.tokens);
          syncActiveChip(preset.tokens);
          status.textContent = '已调整数值，点击下方“保存并立即生效”完成应用。';
        };
        chips.append(chip);
      }

      range.oninput = () => {
        numInput.value = range.value;
        syncActiveChip(range.value);
      };
      numInput.oninput = () => {
        const n = Number(numInput.value);
        if (Number.isFinite(n)) {
          range.value = String(Math.min(maxVal, Math.max(minVal, n)));
          syncActiveChip(n);
        }
      };

      syncActiveChip(curTokens);
      controls.append(range, numInput);
      card.append(head, hint, controls, chips);
      fields.append(card);
    }
  };

  const load = async () => {
    const ticket = ++version;
    busy = true;
    snapshot = undefined;
    lock();
    status.textContent = '正在读取当前上下文配置…';
    try {
      const data = await api('/api/dimension/context-limits');
      if (ticket !== version || !dialog.open) return;
      paint(data);
      status.textContent = '';
    } catch (error) {
      if (ticket === version) status.textContent = error.message;
    } finally {
      if (ticket === version) {
        busy = false;
        lock();
      }
    }
  };

  section.querySelector('.ctx-model-refresh').onclick = async () => {
    if (busy || !snapshot) return;
    const prior = snapshot;
    const pending = [...workPolicyCard.querySelectorAll('.ctx-model-row')].map((row,i) => ({
      model: prior.modelWindows[i], mode: row.querySelector('select').value, value: row.querySelector('input').value
    }));
    const chat = Object.fromEntries(Object.keys(prior.limits).map(id => [id, form.elements[id].value]));
    const ticket = ++version;
    busy = true;
    lock();
    status.textContent = '正在读取线路的模型列表…';
    try {
      const data = await api('/api/dimension/context-limits?refresh=1');
      if (ticket !== version || !dialog.open) return;
      paint(data);
      const rows = workPolicyCard.querySelectorAll('.ctx-model-row');
      const drafts = new Map(pending.map(x => [JSON.stringify([x.model.providerId,x.model.model]),x]));
      data.modelWindows.forEach((model,i) => {
        const prev = drafts.get(JSON.stringify([model.providerId,model.model]));
        if (!prev) return;
        const select = rows[i].querySelector('select');
        select.value = prev.mode;
        select.onchange();
        const exact = rows[i].querySelector('input');
        exact.value = prev.value;
        exact.oninput();
      });
      for (const [id,value] of Object.entries(chat)) {
        form.elements[id].value = value;
        form.elements[id].oninput();
      }
      status.textContent = '已读取可用的模型列表。';
    } catch (error) {
      if (ticket === version) status.textContent = error.message;
    } finally {
      if (ticket === version) { busy = false; lock(); }
    }
  };
  dialog.addEventListener('close', () => {
    version++;
    busy = false;
  });

  section.querySelector('.context-reset').onclick = () => {
    if (!snapshot) return;
    for (const [id, item] of Object.entries(snapshot.recommendations || {})) {
      const numEl = form.elements[id];
      if (numEl) {
        numEl.value = String(item.tokens);
        numEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    status.textContent = '已填入参考值，点击“保存并立即生效”确认。';
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || !snapshot || !form.reportValidity()) return;
    const limits = Object.fromEntries(
      Object.keys(snapshot.recommendations || {}).map((id) => [id, Math.round(Number(form.elements[id].value))])
    );
    const modelChanges = [];
    for (const [i, row] of [...workPolicyCard.querySelectorAll('.ctx-model-row')].entries()) {
      const selected = row.querySelector('select').value;
      const model = snapshot.modelWindows[i];
      const tokens = selected === 'auto' ? null : Number(selected === 'custom' ? row.querySelector('input').value : selected);
      if (tokens !== model.tokens) modelChanges.push({providerId: model.providerId, model: model.model, tokens});
    }
    for (const id of Object.keys(limits)) if (limits[id] === snapshot.limits[id]) delete limits[id];
    const ticket = ++version;
    busy = true;
    lock();
    status.textContent = '正在保存你的上下文配置…';
    try {
      const data = await api('/api/dimension/context-limits', {
        method: 'PUT',
        body: JSON.stringify({ limits, modelChanges }),
      });
      window.dispatchEvent(new CustomEvent('dimension-context-limits-changed', { detail: data }));
      if (ticket !== version || !dialog.open) return;
      paint(data);
      status.textContent = '已保存，下次模型请求使用新窗口。';
    } catch (error) {
      if (ticket === version) status.textContent = error.message;
    } finally {
      if (ticket === version) {
        busy = false;
        lock();
      }
    }
  };

  lock();
  return { load };
}

export function bindContextDialog({ api, onHistory }) {
  const trigger = document.getElementById('contextLimitsBtn');
  if (!trigger) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'context-dialog work-model-dialog';
  dialog.innerHTML = '<header><h2>上下文容量配置</h2><button type="button" class="context-close">关闭</button></header>';
  const context = bindContextLimits({ api, dialog });
  if (onHistory) {
    const history = document.createElement('button');
    history.type = 'button';
    history.className = 'context-history';
    history.textContent = '查看当前 Bot 的历史与归档';
    history.onclick = () => {
      dialog.close();
      void onHistory();
    };
    dialog.append(history);
  }
  dialog.querySelector('.context-close').onclick = () => dialog.close();
  trigger.onclick = () => {
    if (!dialog.open) {
      dialog.showModal();
      void context.load();
    }
  };
  document.body.append(dialog);
}
