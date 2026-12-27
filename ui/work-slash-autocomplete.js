// Local actions and editable prompts only. Never submit or intercept a plain CLI command.
const actions = [
  ['Ratkin','分派鼠族协作','Delegate to Ratkin',
    '请使用 Ratkin 分工完成以下任务。根据设置中的允许模型池和成员能力分派工作，避免并发修改同一文件。主会话负责整合并核验结果。\n',
    'Use Ratkin to divide the task according to the allowed model pool and member capabilities. Avoid concurrent edits to the same file. Integrate and verify the results in the main session.\n'],
  ['review','只读审查','Read-only review',
    '请只读审查以下内容，按影响程度列出问题、位置、复现步骤和修复建议，不修改文件。\n',
    'Review the following without changing files. Order findings by impact and include locations, reproduction steps and suggested fixes.\n'],
  ['verify','验收交付物','Verify deliverables',
    '请逐项核对以下要求和实际交付物，运行相关检查，列出通过、失败和未验证项及依据。\n',
    'Check the following requirements against the deliverables. Run relevant checks and give evidence for passed, failed and unverified items.\n'],
  ['team','打开鼠族面板','Open Ratkin'],
  ['ratkinforgame','游戏测试工作台','Game QA'],
  ['overview','查看任务概览','Task overview'],
  ['blueprint','打开蓝图画布','Open blueprint'],
  ['keys','查看快捷键','Keyboard shortcuts'],
];

// Only an entire, local panel command is consumed here. Once any task,
// quote or file is present, Work owns the original input and its receipt.
export function isRatkinPanelCommand(text) {
  const q=String(text||'').trim();
  if (q.length>90 || /[\r\n]/.test(q)) return false;
  if (/^\/(?:ratkin|team)$/i.test(q)) return true;
  const compact=q.replace(/[ \t　]+/g,'');
  return /^(?:搭档[，,]?)?(?:现在|这次)?(?:请你|请|麻烦你|麻烦)?(?:帮我|给我|你帮我)?(?:先|再)?(?:打开|开启|开|启动|启用|调出|调用|唤起|拉起|召唤|叫上|派出|派|叫|创建|使用|用|安排|招募)(?:一下)?(?:[0-9]{1,3}|一|两|二|三|四|五|六|七|八|九|十|几|多)?(?:个|位|名|只|组)?(?:轻量级?|独立的?)?(?:子智能体|子智能代理|子代理|子助手|子agents?|鼠族|鼠群|蜂群|ratkin|sub-?agents?)(?:的?(?:面板|列表|窗口|侧栏))?(?:出来|一下)?(?:吧|呀|啊|即可|就行)?[。.!！]?$/i.test(compact)
      || /^(?:please +)?(?:open|show|start|spawn|launch|use|call|enable) +(?:(?:the|an?|one|two|three|four|some|\d{1,3}) +)?(?:sub[ -]?agents?|ratkin)(?: +(?:panel|list))?[.!]?$/i.test(q);
}

export function bindWorkSlashAutocomplete(input, handlers) {
  const box = document.createElement('div');
  box.id = 'workSlash';
  box.className = 'work-composer-popover work-slash';
  box.hidden = true;
  box.setAttribute('role','listbox');
  document.body.append(box);
  let current, selected = -1;
  const scope = () => {
    const c = handlers.context();
    return c?.mode === 'work' && !c.groupId ? JSON.stringify(c) : '';
  };
  function close() {
    if (box.hidden) return;
    box.hidden = true;
    box.replaceChildren();
    current = null;
    selected = -1;
    for (const key of ['aria-controls','aria-activedescendant','aria-autocomplete']) input.removeAttribute(key);
  }
  function valid() {
    return current && input.value === current.text && input.selectionStart === current.end &&
      input.selectionEnd === current.end && current.scope === scope() && document.activeElement === input;
  }
  function position() {
    if (!valid()) return close();
    const rect = (input.closest('.composer-card') || input).getBoundingClientRect();
    const width = Math.min(390,innerWidth-24);
    if (rect.top < 96 || !rect.width) return close();
    Object.assign(box.style,{left:Math.max(12,Math.min(rect.left,innerWidth-width-12))+'px',
      width:width+'px', maxHeight:Math.min(350,rect.top-22)+'px'});
    box.style.top = (rect.top - box.offsetHeight - 10)+'px';
  }
  function choose(index) {
    if (!valid()) return close();
    const {end,rows,en} = current;
    const row = rows[index];
    if (!row) return;
    close();
    const prompt = row[en ? 4 : 3];
    input.setRangeText(prompt || '',0,end,'end');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    if (!prompt) handlers[row[0]]();
  }
  function show(event) {
    close();
    if (handlers.composing(event) || document.activeElement !== input || !input.value.startsWith('/')) return;
    const end = input.selectionStart;
    if (end !== input.selectionEnd || end > 16 || !/^\/[a-z]*$/i.test(input.value.slice(0,end))) return;
    if (end < input.value.length && !/^\s/.test(input.value[end])) return;
    const id = scope();
    if (!id) return;
    const query = input.value.slice(1,end).toLowerCase();
    const rows = actions.filter(([key]) => key.toLowerCase().startsWith(query) &&
      (key !== 'overview' || handlers.context()?.runId));
    if (!rows.length) return;
    const en = window.DimI18n?.getLanguage?.() === 'en';
    current = {scope:id,text:input.value,end,rows,en};
    input.setAttribute('aria-controls',box.id);
    input.setAttribute('aria-autocomplete','list');
    const hint = document.createElement('div');
    hint.className = 'slash-hint';
    hint.textContent = en ? '↑ ↓ Select   ·   Tab Apply   ·   Esc Close' : '↑ ↓ 选择   ·   Tab 应用   ·   Esc 收起';
    box.setAttribute('aria-label',en ? 'Work shortcuts' : '工作快捷操作');
    box.append(hint);
    rows.forEach(([key,zh,english,prompt],i) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'wcp-item';
      option.id = 'workSlash-'+key;
      option.tabIndex = -1;
      option.setAttribute('role','option');
      const code = document.createElement('code'), kind = document.createElement('span');
      code.textContent = '/'+key;
      kind.className = 'slash-kind';
      kind.textContent = prompt ? (en ? 'Draft' : '拟稿') : (en ? 'Open' : '打开');
      option.append(code,en ? english : zh,kind);
      option.onmousedown = e => e.preventDefault();
      option.onclick = () => { if (box.contains(option)) choose(i); };
      box.append(option);
    });
    box.hidden = false;
    box.scrollTop = 0;
    position();
  }
  input.addEventListener('input',show);
  input.form?.addEventListener('submit',close,true);
  input.addEventListener('blur',close);
  input.addEventListener('compositionstart',close);
  document.addEventListener('selectionchange',() => { if (current && !valid()) close(); });
  window.addEventListener('resize',() => { if (current) position(); });
  window.addEventListener('dimension-language',close);
  input.addEventListener('keydown',event => {
    if (!current || handlers.composing(event)) return;
    if (!valid()) return close();
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const key = event.key;
    if (!['Escape','ArrowDown','ArrowUp','Tab'].includes(key) && !(key === 'Enter' && selected >= 0)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'Escape') return close();
    if (key === 'Tab' || key === 'Enter') return choose(Math.max(0,selected));
    const n = current.rows.length;
    selected = selected < 0 ? (key === 'ArrowDown' ? 0 : n-1) : (selected+n+(key === 'ArrowDown'?1:-1))%n;
    box.querySelectorAll('button').forEach((option,i) => {
      option.classList.toggle('is-active',i === selected);
      option.setAttribute('aria-selected',String(i === selected));
      if (i === selected) {
        input.setAttribute('aria-activedescendant',option.id);
        option.scrollIntoView({block:'nearest'});
      }
    });
  },true);
}
