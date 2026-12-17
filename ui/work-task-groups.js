// Only explicit delegation relationships join task panels. Sharing a group,
// Bot, title or start time is not evidence that two tasks belong together.
export function workTaskGroups(records) {
  const byId = new Map(records.map(record => [record.id, record]));
  const parents = new Map();
  const sameScope = (a, b) => (a.groupId || '') === (b.groupId || '');
  for (const record of records) {
    const parent = byId.get(record.parentRunId);
    if (parent && parent.id !== record.id && sameScope(parent, record)) parents.set(record.id, parent.id);
  }
  // Also understand an explicit assignment runId on older snapshots. Never
  // infer identity from a job key or assignee: one Bot can have many tasks.
  for (const parent of records) for (const job of parent.assignments || []) {
    const child = byId.get(job.runId);
    if (child && child.id !== parent.id && sameScope(child, parent) && !parents.has(child.id) && !child.parentRunId)
      parents.set(child.id, parent.id);
  }
  const rootOf = new Map(), groups = new Map();
  const resolvedParents = new Map();
  for (const record of records) {
    let rootId = record.id;
    const visited = new Set();
    let cycle = false;
    while (parents.has(rootId)) {
      if (resolvedParents.has(rootId)) {
        rootId = resolvedParents.get(rootId);
        break;
      }
      if (visited.has(rootId)) {
        // Keep legacy cycle handling, including malformed tails leading into a cycle.
        rootId = [...visited].sort()[0];
        cycle = true;
        break;
      }
      visited.add(rootId);
      rootId = parents.get(rootId);
    }
    if (!cycle) for (const id of visited) resolvedParents.set(id, rootId);
    rootOf.set(record.id, rootId);
    if (!groups.has(rootId)) groups.set(rootId, { root: byId.get(rootId), runs: [] });
    groups.get(rootId).runs.push(record);
  }
  return { groups: [...groups.values()], rootOf };
}

export function shortWorkReport(value, limit = 140) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  const points = Array.from(text);
  return points.length > limit ? points.slice(0, limit - 1).join('') + '…' : text;
}

export function workReport(value, status = 'failed') {
  const text = String(value || '');
  if (['failed', 'interrupted', 'partial'].includes(status)) {
    if (/^hermes_(?:iteration_limit|stop_unconfirmed):/.test(text)) return shortWorkReport(text.split(':', 2)[1]);
    if (/tool_round_limit_exceeded/i.test(text)) return '已达到本次操作轮数上限，任务尚未完成。可以继续任务。';
    if (/model output token limit reached/i.test(text)) return '本次模型输出达到长度上限，任务尚未完成。可以继续任务。';
  }
  return shortWorkReport(text);
}

// Hermes may describe a subscription refusal as a bad key. Prefer the
// provider's own status, but only parse nested diagnostics in a model error.
function providerAccessProblem(detail) {
  const first = detail.split(/\r?\n/,1)[0];
  const keyRejected = /^.{1,180} rejected your API key\b/i.test(first);
  const modelMissing = /^Model .{1,256} isn't available on /i.test(first);
  const provider = keyRejected || modelMissing
    ? detail.match(/^Provider said:\s*([^\r\n]+)/im)?.[1] : '';
  const line = provider || first;
  const status = line.match(/^(?:(?:API (?:call failed|error)[: ]+)?HTTP\s+|Error code:\s*)(401|403|404)\b/i)?.[1];
  if (status === '403' || /^(?:permission_denied|model_access_denied)\b/i.test(line))
    return '模型服务拒绝了请求。请检查账户的模型访问权限或订阅范围';
  if (modelMissing || /^model_not_found\b/i.test(line) ||
      (status === '404' && /\bmodel\b|model_not_found|模型|chat\/completions/i.test(line)))
    return '模型服务找不到指定的模型或接口。请核对模型名称和 API 地址';
  if (status === '401' || keyRejected ||
      /^(?:invalid[_ ]api[_ ]key|authentication(?: failed|error)|unauthori[sz]ed\b.*(?:model|api key))/i.test(line))
    return '模型服务未通过身份验证。请检查 API 密钥或重新登录';
  return '';
}

// Turn a raw backend error string into something a person can act on.
// Returns { message, detail, resumable }: `message` is friendly Chinese copy,
// `detail` the original text (for a collapsible "查看详情"), and `resumable`
// whether continuing the same thread is a sensible next step.
const WORK_ERROR_RULES = [
  { re: /^The previous service instance stopped with this attempt pending|^上次服务重启导致任务暂停/,
    message: '上次客户端退出时，这项任务还在执行。点「继续任务」可接着处理。', resumable: true },
  { re: /^Service shutdown interrupted this attempt$|^服务关闭导致当前步骤暂停/,
    message: '服务关闭时，这一步还在执行。点「继续任务」可接着处理。', resumable: true },
  { re: /^Worker stopped before verified completion$|^本次执行在完成最终核验前中断/,
    message: '执行已停止，最终结果还没有核验。点「继续任务」可接着核验。', resumable: true },
  { re: /^hermes_unknown_execution_blocked:[a-f0-9]{64}$/i,
    message: '上次中断时，Hermes 没能确认最后一步是否完成。请先核对文件和已执行的操作。继续后会结束这条待确认记录，保留已有成果，再检查剩余工作。',
    resumable: true,
    resolveUnknown: true,
    continueLabel: '已核对，继续任务',
    continueText: '请继续完成刚才的任务。先核对工作目录中已经写入的文件和进度，只补齐尚未完成的部分，避免重复写入。' },
  { re: /hermes_unknown_execution_queued_conflict:/i,
    message: 'Hermes 会话里还有排队任务，或执行记录已经变化。请先在原会话核对进度，客户端没有重发任务。',
    resumable: false },
  { re: /^unresolved_acceptance_check: stale result from /,
    message: '测试通过后文件又有改动。继续后需要用同一条命令复测最新版本。', resumable: true },
  { re: /^unresolved_acceptance_check: fix and rerun the failed acceptance command/,
    message: '验收命令运行失败，尚未确认任务完成。继续后需要修复问题，再运行同一项检查。', resumable: true },
  { re: /^unresolved_acceptance_check: command .+ did not start\./,
    message: '验收命令没有启动。需要核对项目工作目录，再运行检查。', resumable: true },
  { re: /tool_round_limit_exceeded|round limit|max(imum)?[ _-]?(tool[ _-]?)?(rounds|turns|iterations)/i,
    message: '已达到本次操作轮数上限，任务尚未完成。可以让伙伴继续任务。', resumable: true },
  { re: /model output token limit reached|max[_ ]?tokens|output token|length limit|finish_reason[^a-z]*length/i,
    message: '本次模型输出达到长度上限，任务尚未完成。可以让伙伴继续任务。', resumable: true },
  { re: /context[_ ]?(length|window)|too many tokens|token limit|prompt is too long|maximum context/i,
    message: '对话上下文已接近上限，任务暂时停下了。可以继续任务，伙伴会精简记录后接着做。', resumable: true },
  { re: /interrupt|aborted|abort(ed)? by|cancel+ed by (restart|shutdown)|process (exited|killed)|restart(ed)?|ECONNRESET|socket hang up|stream (closed|ended)/i,
    message: '本次执行中断了。可以查看最后一条运行记录，再决定是否继续。', resumable: true },
  { re: /timed? ?out|timeout|ETIMEDOUT/i,
    message: '等待模型或工具响应超时，任务尚未完成。可以稍后继续任务。', resumable: true },
  { re: /\b429\b|rate limit|quota|insufficient[_ ]?(balance|quota)|余额不足/i,
    message: '模型服务额度或频率受限，请稍后再继续，或在设置中更换模型。', resumable: true },
  { re: /not installed|ENOENT|command not found|未安装/i,
    message: '执行引擎在本机不可用，请在引擎选择中确认已安装后再试。', resumable: false },
];

export function classifyWorkError(value, status = 'failed', editDenied = false) {
  const detail = String(value || '').trim();
  if (detail.startsWith('hermes_invalid_batch:')) {
    return { message: shortWorkReport(detail.slice('hermes_invalid_batch:'.length).trim().split(/\r?\n/,1)[0]),
      detail, resumable: !editDenied && status !== 'blocked',
      continueText: '请继续完成刚才的任务。先核对已经执行的操作和当前文件，避免重复写入。上次最后一批工具调用格式错误，未执行。只处理剩余工作，每次发一个短调用，使用唯一编号和字段不重复的完整 JSON 对象。' };
  }
  if (/^Model stream ended before a complete response(?:$|[；。\r\n])/i.test(detail)) {
    const resumable=!editDenied && (status==='failed' || status==='interrupted');
    return { message:'模型的回复传到一半断了，没收到完整结果。'+
        (resumable?'点「继续任务」后，会先核对已有进度。':'请先核对已有进度。'),
      detail, resumable, interruptedStream:true,
      continueText:'请继续刚才的任务。上次模型回复中途断开，请先核对已有操作、文件和验证记录，保留现有修改，只做剩下的工作。' };
  }
  if (detail.startsWith('hermes_iteration_limit:')) {
    return { message: workReport(detail, 'interrupted') + ' 点「继续任务」从当前进度接着做。', detail, resumable: true };
  }
  if (detail.startsWith('hermes_stop_unconfirmed:')) {
    return { message: workReport(detail, 'interrupted'), detail, resumable: true };
  }
  if (detail.startsWith('edit_method_unverified:')) {
    return { message: '文件修改方式尚未通过核验。查看详情可核对缺少的 patch 回执。', detail, resumable: true };
  }
  if (detail.startsWith('stale_delivery_file:')) {
    return { message: shortWorkReport(detail.slice('stale_delivery_file:'.length).trim()), detail, resumable: true,
      continueText: '请先检查交付文件的当前内容和上次核验记录。保留已有修改，按原任务要求核验当前文件并用新回执交付。若内容不符合要求，说明具体差异和剩余工作。' };
  }
  if (status === 'blocked') {
    const clean = detail && detail.length <= 200 ? detail : '当前工位或执行能力受阻，等待切换工位或补充条件后再继续。';
    return { message: clean, detail, resumable: false, blocked: true };
  }
  const missing = /^missing_requested_artifact: verification does not cover (.+)$/s.exec(detail);
  if (missing) {
    const evidence = editDenied ? '本轮有文件修改未获批准。' : '';
    if (missing[1].startsWith('[')) {
      try {
        const names = JSON.parse(missing[1]);
        if (Array.isArray(names) && names.length > 1 && names.every(name => typeof name === 'string' && name.length)) {
          const preview = names.slice(0, 4).map(name => '「' + shortWorkReport(name, 72) + '」').join('、');
          const suffix = names.length > 4 ? '等，完整清单见详情。' : '。';
          return { message: evidence + '还有 ' + names.length + ' 份交付文件未核验，' + preview + suffix,
            detail: names.join('\n'), resumable: !editDenied };
        }
      } catch { /* Treat an unstructured diagnostic as a single file. */ }
    }
    return { message: evidence + '尚未验证交付文件「' + shortWorkReport(missing[1], 120) + '」。', detail, resumable: !editDenied };
  }
  if (/^Response remained truncated after [1-9][0-9]{0,2} continuation attempts(?:\r?\n|$)/.test(detail)) {
    return { message: '模型多次续写后仍未返回完整结果。之前的操作可能已经生效，继续时会先核对进度。',
      detail, resumable: true, continueText: '请继续完成刚才的任务。先核对已经执行的操作和当前文件，只处理尚未完成的部分，避免重复写入。' };
  }
  const access = providerAccessProblem(detail);
  // A payment failure needs an account change. Never start a timed retry
  // or suggest waiting for a rate limit to clear.
  if (access || /^(?:Billing or credits exhausted:|(?:API (?:call failed|error)[: ]+)?HTTP\s+402\b|Error code:\s*402\b|(?:insufficient[_ ]balance|余额不足)\b)/i.test(detail) ||
      /^余额不足(?:$|[，。:：\s])/.test(detail)) {
    const balance = /insufficient[_ ]balance|余额不足/i.test(detail);
    const message = access ? access + '，也可以切换模型后继续任务。之前的操作可能已经生效。'
      : balance && !editDenied ? '模型账户余额不足。充值后点「继续任务」，也可以切换模型。之前的操作可能已经生效。'
      : balance ? '模型账户余额不足。请先处理账户问题，并核对之前的操作。'
      : '模型服务要求检查账单或订阅权限。请先处理账户问题或切换到可用的模型，再继续任务。之前的操作可能已经生效。';
    return { offerModelSwitch: true, message,
      detail, resumable: !editDenied,
      continueText: '请继续完成刚才的任务。先核对已经执行的操作、当前文件和测试回执，保留现有成果，只做未完成部分。若只缺最终答复，请直接汇报已验证的结果和剩余问题。' };
  }
  // A status number in a file name or a build error is not a model outage.
  const headline = detail.split(/\r?\n/, 1)[0];
  if (/^.{1,180} (?:reported it was overloaded|returned a server error) on all \d+ attempts\b/i.test(headline) ||
      /^.{1,180} (?:didn't respond in time on any of|didn't answer after) \d+ attempts\b/i.test(headline) ||
      (/^API call failed after \d+ (?:attempts|retries)\b/i.test(headline) &&
       /\bHTTP (?:502|503|504|529)\b/.test(detail))) {
    return { message: '模型接口连续重试后仍未恢复，任务已停下。之前的操作可能已经生效，继续时会先核对进度。',
      detail, resumable: !editDenied, continueText: '请继续完成刚才的任务。先核对已经执行的操作和当前文件，只处理尚未完成的部分，避免重复写入。' };
  }
  for (const rule of WORK_ERROR_RULES) {
    if (rule.re.test(detail)) {
      return {
        message: rule.message, detail, resumable: rule.resumable,
        ...(rule.continueText ? { continueText: rule.continueText } : {}),
        ...(rule.continueLabel ? { continueLabel: rule.continueLabel } : {}),
        ...(rule.resolveUnknown ? { resolveUnknown: true } : {}),
      };
    }
  }
  if (status === 'interrupted') {
    return { message: '本次执行中断了。可以查看最后一条运行记录，再决定是否继续。', detail, resumable: true };
  }
  // Already-friendly Chinese text (no ASCII-heavy stack/JSON) can be shown as is.
  const looksRaw = /[{}[\]<>]|Error:|\bat\s+\S+\s*\(|\n\s+at\s/.test(detail) || detail.length > 160;
  return {
    message: detail && !looksRaw ? shortWorkReport(detail) : '任务执行出了点状况，可以查看详情后决定是否继续。',
    detail,
    resumable: false,
  };
}
