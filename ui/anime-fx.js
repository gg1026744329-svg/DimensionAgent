// Shared empty states. Rendering is explicit so a history refresh never needs
// to scan the document, start timers or modify a previously rendered message.
export function getWorkTimeSlotGreeting(now = new Date()) {
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes < 300) return '夜深了，想做点什么？';
  if (minutes < 540) return '早安，今天先做什么？';
  if (minutes < 690) return '上午好，从哪里开始？';
  if (minutes < 840) return '中午好，想做点什么？';
  if (minutes < 1080) return '下午好，接下来做什么？';
  if (minutes < 1260) return '傍晚好，一起做点什么？';
  return '晚上好，想先完成哪件事？';
}

// Reuse the installed wordmark, including the version already loaded at startup.
const wordmark = '<div class="home-wordmark"><img src="/dimension-ui/startup-wordmark.png?v=673d8762a6" alt="DimensionAgent" draggable="false"></div>';
const actions = {
  group: '新建群聊', search: '查找伙伴', attach: '添加附件',
  cwd: '工作目录', templates: '任务模板', start: '新建任务',
};

// A full, accessible title remains available when the panel has room for only one short row.
const shortLabels = {
  attach: ['附件', 'Attach'], cwd: ['目录', 'Folder'], templates: ['模板', 'Templates'],
};

function shortcuts(...keys) {
  return `<div class="home-actions">${keys.map(k => {
    const label = actions[k];
    const compact = k === 'attach' ? 'Attach' : k === 'cwd' ? 'Folder' : '';
    const short = shortLabels[k];
    const brief = short ? `<span class="home-brief" data-i18n-en="${short[1]}" aria-hidden="true">${short[0]}</span>` : '';
    return `<button type="button" data-home-action="${k}" title="${label}"><span${compact ? ` data-i18n-en="${compact}"` : ''}>${label}</span>${brief}</button>`;
  }).join('')}</div>`;
}

export function chatWelcome(people, onboarding) {
  return `<section class="conversation-welcome home-stage" aria-labelledby="home-title">
    ${wordmark}
    <h2 id="home-title">${onboarding ? '欢迎使用 DimensionAgent' : '欢迎归来，微风正适合酝酿新的物语'}</h2>
    ${onboarding || `<p class="home-caption">唤醒一位契约伙伴闲话家常，或召集圆桌幕僚合力锻造成品吧</p>
      <div class="home-tools">
        ${people && `<nav class="home-people" aria-label="常用伙伴">${people}</nav>`}
        ${shortcuts('search', 'group')}
      </div>`}
  </section>`;
}

export function workWelcome(ready = true) {
  return `<section class="home-stage ${ready ? 'work-new-thread-stage' : 'conversation-welcome is-work-solo'}" aria-labelledby="home-title">
    ${wordmark}
    <h2 class="work-new-title" id="home-title">${getWorkTimeSlotGreeting()}</h2>
    ${ready ? shortcuts('attach', 'cwd', 'templates') : shortcuts('start')}
  </section>`;
}
