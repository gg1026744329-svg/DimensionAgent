// Project only the public fields needed by the Work overview. Never render a
// whole argument/result envelope: edits can carry file bodies and browser tools page text.
const labels = {
  write_file:'写入', edit_file:'编辑', apply_patch:'应用补丁', verify_file:'核验文件', run_command:'执行命令',
  exec_command:'启动命令', write_stdin:'继续命令', view_image:'查看图片', read_document:'查看文档',
  host_exec:'执行命令', browser_preview:'预览本地网页', work_more_tools:'展开可用工具',
  sandbox_exec:'执行命令', run_in_vm:'执行命令', win_host_inspect:'本机诊断',
  browser_navigate:'打开网页', browser_read:'读取网页', browser_click:'点击元素',
  browser_type:'输入文本', browser_screenshot:'网页截图', browser_close:'关闭网页',
  read_harness_skill:'读取技能', list_harness_arsenal:'检索技能和工具', call_harness_mcp:'外部工具',
};
const active = status => ['queued','planning','running','waiting','waiting-approval','stopping'].includes(status);
const object = value => {
  if (typeof value === 'string' && value.trimStart().startsWith('{')) {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
};
const str = v => typeof v === 'string' ? v.trim() : '';
const publicText = (value, limit) => {
  const s = str(value).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n')
    .replace(/<think(?:ing)?\b[^>]*>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, '')
    .replace(/(\b(?:Bearer|Basic)\s+)[^\s'"]+/gi, '$1[已隐藏]')
    .replace(/(\b(?:[\w-]*(?:api[_-]?key|access[_-]?token|password|client[_-]?secret))\b["']?\s*[:=]\s*|--(?:api-key|token|password)\s+)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1[已隐藏]');
  if (s.length <= limit) return s;
  const half = Math.floor(limit / 2);
  return s.slice(0, half) + '\n… 已省略部分内容 …\n' + s.slice(-half);
};
const basename = p => str(p).split(/[\\/]/).filter(Boolean).pop() || '';

// Older clients may replay a whole tool response. Use only the small, typed
// lookup fields and safe identifiers, never command arguments, URIs or bodies.
export function describeWorkLookup(name, args, lookup) {
  if (!['read_harness_skill','list_harness_arsenal','call_harness_mcp'].includes(name)) return null;
  const a = object(args) || {}, meta = object(lookup) || {};
  const title = v => {
    const s = str(v);
    return s.length <= 240 && !/[\x00-\x1f\\?&#=<>]|\.\.|:\/|^\//.test(s) ? publicText(s,160) : '';
  };
  let verb=name==='list_harness_arsenal'&&meta.plugins===true?'查找本机插件':labels[name], target='';
  const lines=[];
  const skillIndex = name==='read_harness_skill' &&
    (a.resource==='.' || (!a.resource && Number.isSafeInteger(meta.totalResources) && meta.totalResources>=0 && meta.totalChars==null));
  if (name==='read_harness_skill') {
    const skill=title(a.skillId), resource=title(a.resource);
    if (skillIndex) verb='查看技能目录';
    else if (resource && resource!=='SKILL.md') verb='读取参考文件';
    target=resource && !['SKILL.md','.'].includes(resource) ? basename(resource) : skill;
    if (skill) lines.push(skill);
    if (resource && resource!=='.' && resource!=='SKILL.md') lines.push(resource);
    const {offset,totalChars,nextOffset}=meta;
    const end=nextOffset===null?totalChars:nextOffset;
    if ([offset,end,totalChars].every(Number.isSafeInteger) && offset>=0 && offset<end && end<=totalChars) {
      lines.push(offset===0 && end===totalChars ? '已读取全文' : '文本范围 ' + (offset+1) + '–' + end + ' / ' + totalChars);
    }
    if (/^[0-9a-f]{64}$/.test(str(meta.sha256))) lines.push('SHA-256  '+meta.sha256);
  } else if (name==='call_harness_mcp') {
    const actions={list_tools:'查看 MCP 工具',call_tool:'调用 MCP 工具',list_resources:'查看 MCP 资源',
      list_resource_templates:'查看 MCP 资源模板',read_resource:'读取 MCP 资源'};
    if (Object.hasOwn(actions,a.action)) verb=actions[a.action];
    target=[title(a.serverName),a.action==='call_tool'?title(a.toolName):''].filter(Boolean).join(' · ');
    if (target) lines.push(target);
  }
  if (Number.isSafeInteger(meta.listed) && meta.listed>=0 && meta.listed<=100 &&
      (name==='list_harness_arsenal' || skillIndex))
    lines.push('本页列出 ' + meta.listed + ' 项');
  return {verb,target,label:[verb,target].filter(Boolean).join(' '),detail:lines.join('\n')};
}

function simpleDescription(name, a, lookup) {
  const info = describeWorkLookup(name, a, lookup);
  if (info) return {label:info.label, detail:info.detail};
  return {label:[labels[name],publicText(str(a.url)||str(a.selector)||(name==='browser_preview'?basename(a.path):name==='win_host_inspect'?str(a.target):''),72)].filter(Boolean).join(' ')};
}
// Stdio comparisons use backend-issued, attempt-scoped keys. Never put
// input, script contents or expected streams into compacted history.
function stdioEvidence(ev, start) {
  const pair=ev.stdioEvidence, field=start?'input':'environment';
  if (!pair || ![pair.binding,pair[field]].every(k=>typeof k==='string' && /^[a-f0-9]{64}$/.test(k))) return null;
  return {binding:pair.binding,[field]:pair[field]};
}
const codeOf = v => Number.isSafeInteger(v) ? v : null;
function commandText(a) {
  // Some runners pass an argv array. JSON retains spaces/quotes within each argument.
  const cmd = a.command ?? a.cmd ?? a.argv ?? a.script;
  const raw = Array.isArray(cmd) && cmd.every(v => typeof v === 'string') ? JSON.stringify(cmd) : str(cmd);
  return publicText(raw.replace(/(<<-?\s*['"]?(\w+)['"]?[^\n]*\n)[\s\S]*?^(?:\t*)\2[ \t]*$/gm, '$1… 已省略内嵌正文 …\n$2'), 1200);
}
function describe(name, category, a, hint) {
  const command = category === 'command' ? commandText(a) : '';
  const paths = ['path','file_path','filePath','relativePath','file','filename','target_file']
    .map(k => str(a[k])).filter(Boolean);
  if (Array.isArray(a.changes)) for (const c of a.changes.slice(0, 12)) if (str(c?.path)) paths.push(c.path);
  const target = publicText(paths.join('\n'), 1000);
  if (category === 'check' && a.id === 'probe') {
    const language = {node:'Node.js',python:'Python'}[a.probe?.language];
    return {label:'运行补充断言',target:[typeof language==='string'?language:'',publicText(a.directory,180)].filter(Boolean).join(' · '),targetLabel:'运行环境'};
  }
  if (category === 'check') return {label: '运行项目检查 ' + publicText(a.id,80),
    target: [publicText(a.id,120), publicText(a.directory,180)].filter(Boolean).join(' · '), targetLabel:'检查项'};
  const verb = Object.hasOwn(labels,name) ? labels[name] : (category === 'command' ? '执行命令' : '编辑文件');
  const shortCmd = command.split('\n')[0].replace(/^\s*cd\s+(?:"[^"]+"|'[^']+'|[^&;]+?)\s*(?:&&|;)\s*/i, '');
  const short = category === 'command' ? shortCmd : paths.map(basename).join('、');
  return {label: [verb, publicText(short || hint, 90).replace(/\n/g,' ')].filter(Boolean).join(' '),
    target: command || target, targetLabel: category === 'command' ? '命令' : '文件'};
}
function readResult(raw, category, args, outerCode) {
  const envelope = object(raw);
  const innerError = category === 'check' && object(envelope?.error);
  const obj = category === 'check' ? object(envelope?.result) || innerError || envelope : envelope;
  const processResult = category === 'command' || category === 'check';
  // Legacy broker events assigned 0 to every tool without a process exit code.
  // A Codex command item carries the reported exit_code in its own payload.
  const exitCode = processResult
    ? codeOf(obj?.exit_code) ?? codeOf(obj?.exitCode) ?? codeOf(args.exit_code) ?? (outerCode !== 0 ? codeOf(outerCode) : null) : null;
  const lines = [];
  if (obj) {
    const err = str(obj.error) || str(obj.error?.message) || (innerError && str(obj.message));
    if (err) lines.push(err);
    if (processResult) {
      let summary = str(obj.failureSummary);
      if (category === 'check' && summary && str(obj.output)) {
        // The bridge appends up to 12 nonempty lines of output to its diagnosis.
        // Remove that duplicate suffix only, keeping the actual output intact.
        const tail = str(obj.output).split(/\r?\n/).map(s => s.trimEnd()).filter(Boolean).slice(-12).join('\n');
        if (tail && (summary === tail || summary.endsWith('\n' + tail)))
          summary = summary.slice(0, -tail.length).trimEnd();
      }
      for (const line of [summary,str(obj.output),str(obj.stdout),str(obj.stderr)])
        if (line && !lines.includes(line)) lines.push(line);
    } else {
      if (Number.isSafeInteger(obj.bytes_written)) lines.push(`写入 ${obj.bytes_written} 字节`);
      if (typeof obj.verified === 'boolean') lines.push(obj.verified ? '已核验文件' : '文件未通过核验');
      if (str(obj.resolved_path)) lines.push(obj.resolved_path);
    }
  } else if (str(raw) && !str(raw).startsWith('{')) {
    // Native file tools return a one-line receipt. Never surface a raw patch or file body.
    if (category === 'command') lines.push(raw);
    else if (category === 'edit' && /^(?:error\b|failed\b|verified\b|exact\b|file\b|wrote\b|applied\b|updated\b|success\b|edited\b|[^\n]{0,30}(?:失败|错误|已保存|未找到|不可|不允许|不存在|拒绝|不匹配|成功))/i.test(str(raw))) lines.push(str(raw).split('\n')[0]);
  }
  const actualCommand = category === 'check' && obj?.id !== 'probe' && str(obj?.command) && Array.isArray(obj.args)
    ? commandText({argv:[obj.command,...obj.args]}) : '';
  const expectedExit = category === 'check' && obj?.id === 'stdio' && obj.passed === true &&
    obj.status === 'passed' && Number.isInteger(obj.expectedExitCode) && obj.expectedExitCode > 0 &&
    obj.expectedExitCode <= 255 && obj.expectedExitCode === exitCode && !obj.exitSignal && !innerError;
  const stdio = category === 'check' && obj?.id === 'stdio';
  const contradictory = stdio && obj.passed === true && (obj.status !== 'passed' ||
    obj.exitSignal || codeOf(obj.exitCode) === null || obj.exitCode !== (obj.expectedExitCode ?? 0));
  let cleanCheck = false;
  let nodeLabel = '', failureLabel = '';
  let verification = '';
  if (category === 'check') {
    cleanCheck = obj?.passed === true && obj.status === 'passed' && !obj.emptySuite &&
      !obj.skippedTests && !obj.skipped && !obj.failedTests &&
      !/^(?:#|ℹ)\s+(?:skipped|todo|cancelled|fail)\s+[1-9]|\b[1-9]\d* (?:skipped|deselected)\b/im.test(str(obj.output));
    if (/^(?:test$|node-test(?:-|$))/.test(obj?.id || '') && obj.summaryCount > 0 &&
        [obj.summaryCount,obj.passedTests,obj.failedTests,obj.skippedTests,obj.fileOnly]
          .every(n=>Number.isSafeInteger(n) && n>=0 && n<1e9)) {
      const {summaryCount,passedTests,failedTests,skippedTests,fileOnly} = obj;
      cleanCheck = cleanCheck && summaryCount===1 && passedTests>0 && !fileOnly;
      if (failedTests) nodeLabel = '未通过 '+failedTests+' 项';
      else if (obj.status==='empty_suite' && !passedTests)
        nodeLabel = fileOnly ? '仅加载文件' : skippedTests ? '全部跳过' : '未执行用例';
      else if (obj.status==='passed' && passedTests) {
        nodeLabel = (summaryCount>1?'累计':'')+'通过 '+passedTests+' 项';
        if (skippedTests) nodeLabel += '，跳过 '+skippedTests+' 项';
        if (fileOnly) nodeLabel += '，仅加载 '+fileOnly+' 个文件';
      }
    }
    if (obj?.id === 'stdio' && obj.passed === false) {
      switch (obj.status) {
        case 'stderr_mismatch': failureLabel = '错误输出与预期不符'; break;
        case 'stdout_mismatch': failureLabel = obj.prematureOutput ? '程序提前输出' : '标准输出与预期不符'; break;
        case 'exit_failed': failureLabel = obj.exitSignal ? '程序异常终止' : '退出码与预期不符'; break;
        case 'exited_before_eof': failureLabel = '输入结束前程序已退出'; break;
        case 'timed_out': failureLabel = '输入输出检查超时'; break;
      }
    }
    if (obj?.status === 'empty_suite' || obj?.emptySuite) verification = '未执行用例';
    else if (expectedExit) verification = '退出码 ' + exitCode + ' 校验';
    else if (obj?.id === 'probe') verification = /^[a-f0-9]{16}$/.test(obj.revisedFrom) ? '修订断言' : '补充断言';
    else if (obj?.id === 'stdio' && obj.eofOnly) verification = '关闭输入后';
    else if (obj?.id === 'stdio' && obj.beforeEofChecks > 0) verification = '实时输出';
    else if (obj?.id === 'stdio' && obj.silenceChecks > 0) verification = '输入期间静默';
    else if (typeof obj?.passed === 'boolean') verification = publicText(obj?.id || args.id, 40);
  } else if (category === 'command' && exitCode !== null) {
    // Only surface a full Node summary. A zero process exit alone is inconclusive.
    const summaries = /^([#ℹ]) tests (\d{1,8})\n\1 suites \d{1,8}\n\1 pass (\d{1,8})\n\1 fail (\d{1,8})\n\1 cancelled (\d{1,8})\n\1 skipped (\d{1,8})\n\1 todo (\d{1,8})$/gm;
    const text = str(obj?.output || obj?.stdout).replace(/\r\n/g,'\n').replace(/\x1b\[[0-9;]*m/g,'');
    let count=0, passed=0, anyFailure=false, firstSkipped=false;
    for (const match of text.matchAll(summaries)) {
      const [total,ok,failed,cancelled,skipped,todo] = match.slice(2).map(Number);
      if (total !== ok+failed+cancelled+skipped+todo) { count=0; break; }
      if (!count) firstSkipped = total>0 && skipped===total;
      cleanCheck = count===0 && total>0 && ok===total;
      count++;
      passed=ok;
      if (failed || cancelled) anyFailure=true;
    }
    cleanCheck = cleanCheck && count===1 && exitCode===0;
    if (count) {
      const prefix = count===1 ? '' : count===2 && firstSkipped ? '先跳过，后' : '末次';
      verification = anyFailure ? '测试未通过' : exitCode !== 0 ? '命令失败' : passed ? prefix+'通过 '+passed+' 项' : '未执行用例';
    }
    if (!count && exitCode !== 0 && /^AssertionError \[ERR_ASSERTION\]:/m.test(text+'\n'+str(obj?.stderr)))
      verification = '断言未通过';
  }
  return {output: publicText(lines.join('\n'), 3200), exitCode, actualCommand, verification, cleanCheck, ...(nodeLabel ? {nodeLabel} : {}), ...(failureLabel ? {failureLabel} : {}),
    ...(category === 'edit' && (obj?.verified === true || obj?.success === true) &&
        obj?.success !== false && !obj?.error && !outerCode ? {writeConfirmed:true} : {}),
    ...(stdio ? {stdio:true} : {}),
    failed: Boolean(contradictory || innerError || str(obj?.error) || str(obj?.error?.message) || obj?.passed === false || obj?.verified === false || (exitCode !== null && exitCode !== 0 && !expectedExit))};
}

export function workToolsUnavailable(run) {
  if (run.status !== 'failed') return false;
  const last = run.events?.findLast(event => (event.overviewEvent || event).kind === 'result');
  const result = last?.overviewEvent || last;
  return result?.status === 'failed' && result.hermesToolsUnavailable === true &&
    (!run.attempt || result.attempt === run.attempt);
}

export function collectWorkOperations(runs, { partial, workerNameOf } = {}) {
  const rows = [];
  const assigned = partial?.status === 'partial' && Array.isArray(partial.assignments);
  const outcomes = assigned ? new Map() : null;
  for (const run of runs) {
    const pending = new Map(), unfinished = new Set();
    // A successful run only answers failures that had ended before it started.
    // Keep the original row and receipt so a later pass never rewrites history.
    const startedAt = new Map();
    let lastWrite = -1;
    const writes = new WeakMap(), requests = new WeakMap(), failures = new Map(), failedInputs = new Map();
    const closeMissing = () => {
      for (const row of unfinished) row.status = 'unconfirmed';
      unfinished.clear(); pending.clear();
    };
    for (const [idx, stored] of (run.events || []).entries()) {
      const ev = stored.overviewEvent || stored;
      // Native Work emits this flag only with a confirmed project-file proof.
      // A worker write invalidates a prior check, but is not a main-session edit.
      if (ev.memberProjectWrite === true && ev.runId === run.id &&
          (ev.kind === 'subagent' || ev.kind === 'member-write')) {
        lastWrite = idx;
        continue;
      }
      if ((ev.kind === 'run-state' || ev.kind === 'result') && ev.status && !active(ev.status)) {
        closeMissing();
        if (ev.kind === 'result' && ['failed','interrupted','blocked','cancelled'].includes(ev.status)) {
          const detail = publicText(ev.text, 1200);
          rows.push({
            label: ev.status === 'failed' && ev.hermesToolsUnavailable === true ? '连接工作工具' : ev.attempt > 0 ? `第 ${ev.attempt} 次执行` : '执行结果',
            status:ev.status, detail,
            ...(detail ? {receiptId:JSON.stringify([run.id,'attempt',ev.seq ?? idx])} : {}),
          });
          if (run.status === ev.status) outcomes?.set(run.id, rows.at(-1));
        }
        continue;
      }
      if (ev.kind === 'cli-step' && ev.step?.kind === 'recovery' && str(ev.step.text)) {
        rows.push({label:publicText(ev.step.text,160),status:'completed'});
        continue;
      }
      const cli = ev.kind === 'cli-step';
      const t = cli ? ev.step : ev.kind === 'tool' && ev.tool;
      if (!t || (cli && !['tool_start','tool_end'].includes(t.kind))) continue;
      const start = cli ? t.kind === 'tool_start' : t.status === 'running';
      const id = cli ? t.toolCallId : t.callId;
      const key = id && JSON.stringify([cli,id]);
      let row = !start && key ? pending.get(key) : null;
      const name = (cli ? t.toolName : t.name) || '';
      const check = name.split('__').pop() === 'work_project_checks';
      const category = row?.category || (check ? 'check' : cli ? t.actionCategory : ['run_command','sandbox_exec','run_in_vm','host_exec','exec_command','write_stdin'].includes(name) ? 'command' :
        ['write_file','edit_file','apply_patch','verify_file'].includes(name) ? 'edit' : '');
      const detail = ['edit','command','check'].includes(category);
      if (!detail && (cli || !Object.hasOwn(labels,name))) continue;
      const a = object(t.args) || {};
      // Calling without an ID only lists checks. A list is not an executed test.
      if (category === 'check' && !row && !str(a.id) && !(check && !start && str((object(object(t.output)?.result) || object(object(t.output)?.error) || object(t.output) || ev.publicResult)?.id))) continue;
      if (!row) {
        const desc = ev.description || (detail ? describe(name, category, a, str(t.displayTarget)) : simpleDescription(name,a,t.lookup));
        row = {...desc, category, status:'running'};
        if (detail || Object.hasOwn(desc,'detail')) row.receiptId = JSON.stringify([run.id,cli ? 'cli':'tool',id || '',ev.seq ?? idx]);
        if (category==='command' || category==='check') startedAt.set(row,idx);
        rows.push(row);
      } else if (detail && !row.target) {
        const desc = ev.description || describe(name, category, a, str(t.displayTarget));
        if (desc.target) Object.assign(row,desc);
      }
      if (!start && !detail && Object.hasOwn(row,'detail')) {
        const desc=ev.description || simpleDescription(name,a,t.lookup);
        if (name==='read_harness_skill' && desc.label && (ev.description || Number.isSafeInteger(t.lookup?.totalResources)))
          row.label=desc.label;
        if (desc.detail) row.detail=desc.detail;
        if (!row.detail) delete row.receiptId;
      }
      if (start) {
        if (key && cli && category === 'edit') writes.set(row,{name,attempt:ev.sourceAttempt ?? ev.attempt});
        if (key && typeof ev.checkRequestKey==='string' && /^[a-f0-9]{64}$/.test(ev.checkRequestKey))
          requests.set(row,{hash:ev.checkRequestKey,start:idx,name,
            stdio:a.id==='stdio' && cli, proof:stdioEvidence(ev,true)});
        if (cli && name==='terminal' && ['pytest','unittest'].includes(ev.pythonRunner)) row.pythonRunner=ev.pythonRunner;
        if (key && pending.has(key)) { const prior = pending.get(key); prior.status = 'unconfirmed'; unfinished.delete(prior); }
        if (key) pending.set(key,row);
        unfinished.add(row);
      } else {
        if (key) pending.delete(key);
        unfinished.delete(row);
        const rec = ev.publicResult || (detail ? readResult(cli ? t.output : t.result, category, a, cli ? t.exitCode : null) : {});
        if (rec.verification) {
          const failed = rec.failed || (cli ? t.isError : t.status === 'failed');
          if (failed && rec.failureLabel) {
            const phase = ['输入期间静默','实时输出'].includes(rec.verification) ? rec.verification + ' · ' : '';
            row.checkLabel = phase + rec.failureLabel;
          }
          else if (rec.nodeLabel) row.checkLabel = failed && /^(?:累计)?通过/.test(rec.nodeLabel) ? '未通过' : rec.nodeLabel;
          else if (category === 'check') row.checkLabel = rec.verification === '未执行用例' ? rec.verification :
            rec.verification + (failed ? '未通过' : '通过');
          else if (rec.verification === '断言未通过') {
            if (failed && /(?:^|&&|\|\||;)\s*node(?:\.exe)?\s/i.test(row.target || '')) row.checkLabel = rec.verification;
          }
          else if (/\b(?:npm(?:\.cmd)?\s+(?:run\s+)?test|node(?:\.exe)?\s+--test)\b/i.test(row.target || ''))
            row.checkLabel = failed && /通过 \d+ 项$/.test(rec.verification) ? '命令失败' : rec.verification;
        }
        const py=ev.pythonSummary;
        const python=cli && name==='terminal' && py && row.pythonRunner && row.pythonRunner===py.id;
        if (python) {
          const label={passed:'通过 '+py.passedTests+' 项'+(py.skippedTests?'，跳过 '+py.skippedTests+' 项':''),failed:'未通过',skipped:'全部跳过',empty_suite:'无用例'}[py.status];
          if (label) row.checkLabel=py.id+' '+label;
        }
        const checkFailed = (python && py.status!=='passed') || ['未执行用例','测试未通过','全部跳过','仅加载文件'].includes(row.checkLabel) || rec.nodeLabel?.startsWith('未通过');
        // Native Work projects event N to the primary UI sequence 2*N-1.
        if ((cli || (ev.runId===run.id && Array.isArray(ev.writeFiles))) &&
            Number.isSafeInteger(ev.seq) && ev.seq > 0 && ev.seq % 2 === 1 && detail) {
          row.sourceRunId = run.id;
          row.sourceSeq = (ev.seq + 1) / 2;
        }
        if (rec.actualCommand) { row.targetLabel = '命令'; row.target = rec.actualCommand; }
        Object.assign(row,{output:rec.output,exitCode:rec.exitCode,received:true,
          status: (cli ? t.isError : t.status === 'failed') || rec.failed || checkFailed ? 'failed' : cli ? 'completed' : t.status || 'unconfirmed'});
        const sourceAttempt = ev.sourceAttempt ?? ev.attempt;
        // Evidence of a prior operation is not a current delivery or a rollback snapshot.
        if (cli && category === 'edit' && ['write_file','patch','edit_file'].includes(name) &&
            row.status === 'completed' && t.isError === false && rec.writeConfirmed) {
          lastWrite = idx;
          const started = writes.get(row);
          if (row.target && row.targetLabel === '文件' && Number.isSafeInteger(sourceAttempt) && sourceAttempt > 0 &&
              started?.name === name && started.attempt === sourceAttempt) {
            row.confirmedWriteAttempt = sourceAttempt;
            if (sourceAttempt < run.attempt) row.priorWriteAttempt = sourceAttempt;
          }
        }
        const request = requests.get(row);
        if (row.checkLabel && request && request.name===name) {
          const {start:started,proof} = request;
          let hash=request.hash, inputKey;
          if (request.stdio || (cli && rec.stdio)) {
            const end=stdioEvidence(ev,false);
            if (!request.stdio || !rec.stdio || !end || !proof || end.binding!==proof.binding || t.isError) continue;
            inputKey=proof.input+end.environment;
            hash=inputKey+hash;
          }
          const prior = failures.get(hash) || [];
          if (row.status==='failed') {
            prior.push({row,end:idx});
            failures.set(hash,prior);
            if (inputKey) {
              const cases=failedInputs.get(inputKey) || [];
              cases.push({row,end:idx,hash});
              if (cases.length>64) cases.shift();
              failedInputs.set(inputKey,cases);
            }
          } else if (row.status==='completed' && (prior.length || inputKey) &&
              (python ? py.status==='passed' && py.passedTests>0 && !py.skippedTests : rec.cleanCheck)) {
            let matched=0;
            while (matched<prior.length && prior[matched].end<started)
              prior[matched++].row.recheckedBy = row.receiptId;
            if (matched) failures.set(hash,prior.slice(matched));
            const cases=inputKey && failedInputs.get(inputKey);
            if (cases?.length) {
              // A change in the expected output or exit code does not clear
              // the earlier failure from the review filter.
              if (matched) failedInputs.set(inputKey,cases.filter(c=>c.end>=started || c.hash!==hash));
              else {
                const i=cases.findLastIndex(c=>c.end<started && c.hash!==hash);
                if (i>=0) {
                  const previous=cases.splice(i,1)[0].row;
                  previous.expectationChangedBy=row.receiptId;
                  row.expectationChangedFrom=previous.receiptId;
                  row.checkLabel='更改预期后通过';
                }
              }
            }
          }
        }
      }
    }
    if (!active(run.status)) closeMissing();
    for (const [row,index] of startedAt)
      if (index < lastWrite && row.status==='completed' && row.checkLabel) row.beforeWrite = true;
  }
  // Scheduled dependencies can be blocked before a child run ever exists.
  // Label the actual failure receipt, without inventing another execution.
  if (assigned) {
    const byId = new Map(runs.map(run => [run.id, run]));
    for (const job of partial.assignments) {
      if (!job || (job.parentRunId && job.parentRunId !== partial.id)) continue;
      const child = byId.get(job.runId);
      if (child === partial || (job.runId && !child)) continue;
      const owner = child?.botId || job.botId || job.assignee;
      const name = owner && workerNameOf?.(owner, child?.workerSkin);
      const label = publicText(name || '子任务', 42).replace(/\s+/g, ' ');
      const state = child?.status || job.status;
      const status = ['failed','blocked','interrupted','cancelled','partial'].includes(state) ||
        (job.runId && state === 'completed') ? state : 'unconfirmed';
      const existing = outcomes.get(job.runId);
      if (existing) {
        existing.label = label + ' · ' + existing.label;
      } else {
        const reason = publicText(job.detail || child?.error, 360).replace(/\s+/g, ' ');
        rows.push({label: reason ? label + ' · ' + reason : label, status});
      }
    }
  }
  return rows;
}

// Read-only recovery labels come from native proofs. Never infer writes from
// tool arguments, page text, an unconfirmed start, or a member's description.
export function interruptedWriteFiles(run,steps=[],justStopped=0) {
  if(!run?.id || !Number.isSafeInteger(run.attempt) || run.attempt<1)return [];
  const stopped=new Set(), rows=new Map(), receipts=new Map();
  const failed=status=>['interrupted','failed','blocked','cancelled'].includes(status);
  if(failed(run.status)||justStopped===run.attempt)stopped.add(run.attempt);
  for(const stored of run.events||[]){
    const e=stored.overviewEvent||stored;
    if((e.kind==='result'||e.kind==='run-state') && failed(e.status) &&
       (!e.runId || e.runId===run.id) && (!stored.runId||stored.runId===run.id))stopped.add(e.attempt);
  }
  if(!stopped.size)return [];
  for(const s of steps)if(s.sourceRunId===run.id && s.receiptId)receipts.set(s.sourceSeq,s.receiptId);
  for(const stored of run.events||[]){
    const e=stored.overviewEvent||stored;
    const attempt=e.sourceAttempt;
    if(!Array.isArray(e.writeFiles) || e.runId!==run.id || (stored.runId && stored.runId!==run.id) ||
        !Number.isSafeInteger(attempt) || attempt<1 ||
        attempt>run.attempt || !stopped.has(attempt) || !Number.isSafeInteger(e.seq) || e.seq<=0 || e.seq%2!==1)continue;
    const member=e.memberProjectWrite===true && (e.kind==='subagent'||e.kind==='member-write');
    if(!member && !(e.kind==='tool' && ['write_file','edit_file','apply_patch'].includes(e.tool?.name) &&
        (e.tool.status==='completed'||(e.tool.name==='apply_patch' && e.tool.status==='failed'))))continue;
    const seq=(e.seq+1)/2;
    for(const f of e.writeFiles.slice(0,16)){
      if(!f || !Number.isInteger(f.file)||f.file<1||f.file>16 || typeof f.path!=='string' || !f.path ||
          !['task','project'].includes(f.scope) || (member && f.scope!=='project') ||
          f.path.length>1024 || /[:\\*?<>"|\x00-\x1f\x7f]/.test(f.path) ||
          f.path.split('/').some(x=>!x||/[. ]$/.test(x)))continue;
      const key=JSON.stringify([attempt,f.scope,f.path.toLowerCase()]);
      if(rows.get(key)?.sourceSeq>seq)continue;
      rows.set(key,{sourceRunId:run.id,sourceSeq:seq,file:f.file,scope:f.scope,target:f.path,
        priorWriteAttempt:attempt,interrupted:attempt===run.attempt,member,receiptId:receipts.get(seq)});
    }
  }
  return [...rows.values()].sort((a,b)=>b.sourceSeq-a.sourceSeq);
}

// Preserve the small public record when token deltas would otherwise evict an
// operation from the renderer's recent-event buffer. Old edit arguments, tool
// envelopes and thinking tokens are not retained in this buffer.
export function retainWorkEvents(events, recent = 160) {
  if (events.length <= recent) return events;
  // Preserve the latest operations per member across thread changes. The journal
  // remains authoritative for earlier receipts. Keep starts with their ends.
  const memberSteps = new Map(), keep = new Set(), trimmed = new Set();
  let posts = 0, latestMemberWrite = -1;
  for (let i=events.length-1; i>=0; --i) {
    const ev=events[i].overviewEvent || events[i], sub=ev.kind==='subagent' && ev.subagent;
    if (latestMemberWrite < 0 && ev.memberProjectWrite === true && (sub || ev.kind==='member-write'))
      latestMemberWrite = i;
    if (!sub || sub.phase==='progress') continue;
    if (sub.phase==='board') {
      if (++posts<=200) keep.add(i);
      continue;
    }
    const member=sub.subagentId || sub.agentId || sub.id;
    if (!member) continue;
    if (sub.phase!=='step') { keep.add(i); continue; }
    let keys=memberSteps.get(member);
    if (!keys) memberSteps.set(member,keys=new Set());
    const key=JSON.stringify([sub.turnCount || 1, sub.step?.id || ev.seq]);
    if (keys.size<120 || keys.has(key)) {
      keys.add(key);
      keep.add(i);
    } else trimmed.add(member);
  }
  const older = [], open = new Map();
  for (let i=0; i<events.length-recent; i++) {
    const stored = events[i], ev = stored.overviewEvent || stored;
    if (ev.memberProjectWrite === true && (ev.kind==='member-write' || (ev.kind==='subagent' && !keep.has(i)))) {
      // Retain only public file references and the ordering boundary, never a
      // duplicate worker card, raw arguments, content, or the underlying proof.
      if (i===latestMemberWrite || ev.writeFiles?.length) older.push({seq:ev.seq,kind:'overview',overviewEvent:{
        seq:ev.seq,runId:ev.runId,kind:'member-write',memberProjectWrite:true,
        ...(ev.writeFiles?.length?{sourceAttempt:ev.sourceAttempt,writeFiles:ev.writeFiles}:{})}});
      continue;
    }
    if (ev.kind==='subagent') {
      if (keep.has(i)) {
        const sub=ev.subagent;
        older.push(trimmed.delete(sub.subagentId || sub.agentId || sub.id)
          ? {...ev,subagent:{...sub,stepsTrimmed:true}} : ev);
      }
      continue;
    }
    if ((ev.kind === 'run-state' || ev.kind === 'result') && ev.status && !active(ev.status)) {
      open.clear();
      const outcome = {seq:ev.seq,kind:ev.kind,status:ev.status};
      if(ev.runId || stored.runId)outcome.runId=stored.runId || ev.runId;
      if (Number.isSafeInteger(ev.attempt)) outcome.attempt=ev.attempt;
      if (ev.kind === 'result' && ['failed','interrupted','blocked','cancelled'].includes(ev.status)) {
        if (ev.hermesToolsUnavailable === true) outcome.hermesToolsUnavailable = true;
        outcome.text = publicText(ev.text, 1200);
      }
      older.push({seq:ev.seq,kind:'overview',overviewEvent:outcome});
      continue;
    }
    if (ev.kind === 'cli-step' && ev.step?.kind === 'recovery') {
      older.push({seq:ev.seq,kind:'overview',overviewEvent:{seq:ev.seq,kind:ev.kind,
        step:{kind:'recovery',text:publicText(ev.step.text,160)}}});
      continue;
    }
    const cli=ev.kind==='cli-step', t=cli?ev.step:ev.kind==='tool'&&ev.tool;
    if (!t || (cli && !['tool_start','tool_end'].includes(t.kind))) continue;
    const id=cli?t.toolCallId:t.callId, name=(cli?t.toolName:t.name)||'';
    const start=cli?t.kind==='tool_start':t.status==='running';
    const key=id && JSON.stringify([cli,id]);
    const check=name.split('__').pop()==='work_project_checks';
    const category=(!start && key && open.get(key)) || (check?'check':cli?t.actionCategory:
      ['run_command','sandbox_exec','run_in_vm','host_exec','exec_command','write_stdin'].includes(name)?'command':['edit_file','write_file','apply_patch','verify_file'].includes(name)?'edit':'');
    const detail=['command','edit','check'].includes(category);
    if (!detail && (cli || !Object.hasOwn(labels,name))) continue;
    if (key) { if(start) open.set(key,category); else open.delete(key); }
    if (stored.overviewEvent) {older.push(stored);continue;}
    const a=object(t.args)||{};
    const min=cli?{kind:t.kind,toolName:name,actionCategory:category,toolCallId:id,isError:t.isError}
      :{name,callId:id,status:t.status};
    if (check && str(a.id)) min.args={id:str(a.id)};
    const description=detail?describe(name,category,a,str(t.displayTarget)):simpleDescription(name,a,t.lookup);
    older.push({seq:ev.seq,kind:'overview',overviewEvent:{seq:ev.seq,kind:ev.kind,sourceAttempt:ev.sourceAttempt ?? ev.attempt,[cli?'step':'tool']:min,description,
      ...(ev.writeFiles?.length?{runId:ev.runId,writeFiles:ev.writeFiles}:{}),
      ...(ev.checkRequestKey?{checkRequestKey:ev.checkRequestKey}:{}),
      ...(ev.stdioEvidence && stdioEvidence(ev,start) ? {stdioEvidence:stdioEvidence(ev,start)} : {}),
      ...(ev.pythonRunner?{pythonRunner:ev.pythonRunner}:{}),
      ...(ev.pythonSummary?{pythonSummary:ev.pythonSummary}:{}),
      ...(!start && detail ? {publicResult:readResult(cli?t.output:t.result,category,a,cli?t.exitCode:null)} : {})}});
  }
  return recent===0 ? older : older.concat(events.slice(-recent));
}
