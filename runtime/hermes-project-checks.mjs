import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { gzipSync, gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function listTestFiles(root) {
  const files = [];
  const pending = [''];
  while (pending.length) {
    const dir = pending.pop();
    const entries = readdirSync(path.join(root, dir), { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      const relative = dir ? dir + '/' + name : name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!dir && name !== 'test' && name !== 'tests') continue;
        if (!name.startsWith('.') && !['node_modules', '__pycache__'].includes(name)) pending.push(relative);
      } else if (entry.isFile() && /(?:\.(?:test|spec)\.[cm]?js|\.py)$/i.test(name)) {
        files.push(relative);
      }
    }
  }
  return files.sort((a, b) => a.localeCompare(b, 'en'));
}

// Inspect declarations without importing or executing the project's Python code.
function matchesSmallFile(file, pattern) {
  if (!existsSync(file)) return false;
  const stat = statSync(file);
  return stat.isFile() && stat.size <= 2_000_000 && pattern.test(readFileSync(file, 'utf8'));
}

function hasPytestConfig(root) {
  const has = name => existsSync(path.join(root, name));
  if (['pytest.ini', '.pytest.ini', 'pytest.toml', '.pytest.toml'].some(has)) return true;
  for (const [file, section] of [
    ['pyproject.toml', /^\s*\[tool\.pytest(?:\.ini_options)?\]/m],
    ['tox.ini', /^\s*\[pytest\]/m],
    ['setup.cfg', /^\s*\[tool:pytest\]/m],
  ]) {
    if (matchesSmallFile(path.join(root, file), section)) return true;
  }
  return false;
}

function usesPytestTests(root, testFiles) {
  const declaration = /^(?:(?:async\s+)?def\s+test_\w*\s*\(|class\s+Test\w*\s*(?::|\(\s*\)\s*:)|(?:import\s+pytest\b|from\s+pytest\b))/m;
  return testFiles.some(file => matchesSmallFile(path.join(root, file), declaration));
}

// Commands are derived from the selected project's declarations. The caller selects an ID.
function projectChecks(root, base) {
  const has = file => existsSync(path.join(root, file));
  const checks = [];
  const seenIds = new Set();
  const add = (id, command, ...args) => {
    if (seenIds.has(id)) return;
    seenIds.add(id);
    checks.push({ id, command, args });
  };
  let hasPkgTest = false;
  let declaresJest = false;
  if (has('package.json')) {
    const manifest = path.join(root, 'package.json');
    if (statSync(manifest).size > 2_000_000) throw Error('package.json 太大，无法读取。');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
    declaresJest = Boolean(pkg.devDependencies?.jest || pkg.dependencies?.jest || pkg.jest);
    const declared = String(pkg.packageManager || '').split('@')[0];
    const manager = ['pnpm', 'yarn', 'npm', 'bun'].includes(declared) ? declared :
      has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') ? 'bun' : 'npm';
    for (const id of ['test', 'typecheck', 'check', 'lint', 'verify', 'build']) {
      if (typeof pkg.scripts?.[id] === 'string' && pkg.scripts[id].trim() && !pkg.scripts[id].includes('no test specified')) {
        add(id, manager, 'run', id);
        if (id === 'test') {
          hasPkgTest = true;
          if (/\bnode\s+--test\b.*--test-(?:name|skip)-pattern(?:=|\s)/.test(pkg.scripts.test))
            checks.at(-1).filteredNode = true;
          if (/^node\s+--test(?:\s+[^;&|<>\r\n]+)?$/.test(pkg.scripts.test.trim())) checks.at(-1).runner = 'node';
          if (/^jest(?:\s+[^;&|<>\r\n]+)?$/.test(pkg.scripts.test.trim())) checks.at(-1).runner = 'jest';
        }
      }
    }
  }
  // Use the project's own Jest installation, including a workspace-hoisted copy.
  // An explicit test script remains authoritative for options and runner selection.
  const usesJest = declaresJest || ['js', 'mjs', 'cjs', 'ts', 'json', 'cts'].some(ext => has('jest.config.' + ext));
  const candidates = listTestFiles(root);
  const filtered = checks.find(item => item.filteredNode);
  if (filtered) {
    // Do not treat an arbitrary case name ending in ".js" as a file.
    const files = new Set(candidates.map(file => path.normalize(file)));
    Object.defineProperty(filtered, 'testPaths', {value:files});
  }
  const jsTests = hasPkgTest ? [] : candidates.filter(file => /\.(?:test|spec)\.[cm]?js$/i.test(file) && ((!usesJest && /\.test\./i.test(path.basename(file))) ||
    matchesSmallFile(path.join(root, file), /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"]node:test['"]/)));
  let jestInput;
  if (!hasPkgTest && usesJest) {
    let executable;
    for (let dir = root; ; dir = path.dirname(dir)) {
      const candidate = path.join(dir, 'node_modules', 'jest', 'bin', 'jest.js');
      if (existsSync(candidate)) { executable = candidate; break; }
      if (dir === base || dir === path.dirname(dir)) break;
    }
    if (executable && jsTests.length) {
      add('jest', process.execPath, fileURLToPath(new URL('./hermes-mixed-jest.cjs', import.meta.url)), executable, '--ci', '--runInBand');
      jestInput = JSON.stringify(jsTests);
    } else if (executable) add('jest', process.execPath, executable, '--ci', '--runInBand');
    else checks.push({id: 'jest', unavailable: '项目声明了 Jest，但项目目录及其工作区内未找到已安装的 Jest。请按锁文件安装测试依赖。'});
  }
  if (!hasPkgTest) {
    // Bound the Windows command line, including quoting, without dropping any file.
    const batches = [];
    let batch = [], length = 0;
    for (const literal of jsTests) {
      // Current Node test runners expand positional arguments as globs.
      const file = literal.replace(/[[\]*?{}()]/g, ch => '[' + ch + ']');
      const cost = file.length * 2 + 4;
      if (length + cost > 16000 && batch.length) {
        batches.push(batch);
        batch = [];
        length = 0;
      }
      batch.push(file);
      length += cost;
    }
    if (batch.length) batches.push(batch);
    batches.forEach((files, index) => {
      const id = batches.length === 1 ? 'node-test' : `node-test-${index + 1}-of-${batches.length}`;
      add(id, process.execPath, '--test', '--', ...files);
    });
  }
  const pythonTests = candidates.filter(file => {
    const name = path.posix.basename(file);
    return (file.includes('/') ? /^test.*\.py$|_test\.py$/i : /^test_.*\.py$|_test\.py$/i).test(name);
  });
  const configuredPytest = hasPytestConfig(root);
  if (configuredPytest || candidates.some(file => path.posix.basename(file) === 'conftest.py') || usesPytestTests(root, pythonTests)) {
    const includeLegacyNames = !configuredPytest && pythonTests.some(file => !/^test_|_test\.py$/i.test(path.posix.basename(file)));
    add('pytest', 'python', '-m', 'pytest', '-q', ...(includeLegacyNames ? ['-o', 'python_files=test*.py *_test.py'] : []));
  } else {
    // unittest discovery only recurses into packages. Start another discovery
    // at the nearest non-package ancestor when nested tests would be skipped.
    const namesByRoot = new Map();
    for (const file of pythonTests) {
      const name = path.posix.basename(file);
      let dir = path.posix.dirname(file);
      while (dir !== '.' && has(dir + '/__init__.py') && /^[a-zA-Z_]\w*$/.test(path.posix.basename(dir))) {
        dir = path.posix.dirname(dir);
      }
      if (!namesByRoot.has(dir)) namesByRoot.set(dir, new Set());
      namesByRoot.get(dir).add(name);
    }
    const suites = [];
    for (const [dir, names] of namesByRoot) {
      const prefix = [...names].filter(name => /^test/i.test(name));
      const suffixOnly = [...names].filter(name => !/^test/i.test(name));
      if (prefix.length) {
        const pattern = dir === '.' && prefix.every(name => /^test_/i.test(name)) ? 'test_*.py' : 'test*.py';
        suites.push([dir, pattern]);
      }
      if (suffixOnly.length) {
        // With overlapping conventions, the broad suffix pattern would execute
        // test_example_test.py twice. Select only the additional basenames.
        const patterns = prefix.some(name => /_test\.py$/i.test(name)) ? suffixOnly : ['*_test.py'];
        for (const pattern of patterns) suites.push([dir, pattern]);
      }
    }
    if (!suites.length && has('tests/__init__.py')) suites.push(['tests', 'test*.py']);
    suites.forEach(([dir, pattern], index) => {
      const id = suites.length === 1 ? 'unittest' : `unittest-${index + 1}-of-${suites.length}`;
      add(id, 'python', '-m', 'unittest', 'discover', '-s', dir, '-p', pattern);
    });
  }
  for (const prefix of ['node-test', 'unittest']) {
    const groups = checks.filter(check => check.id.startsWith(prefix + '-'));
    if (groups.length > 1) checks.unshift({id: prefix, includes: groups.map(group => group.id)});
  }
  if (has('build/CTestTestfile.cmake')) add('ctest', 'ctest', '--test-dir', 'build', '--output-on-failure', '--no-tests=error');
  else if (has('out/build/CTestTestfile.cmake')) add('ctest', 'ctest', '--test-dir', 'out/build', '--output-on-failure', '--no-tests=error');
  if (has('Cargo.toml')) {
    add('cargo-test', 'cargo', 'test', '--offline');
    add('cargo-check', 'cargo', 'check', '--offline');
  }
  if (has('go.mod')) {
    add('go-test', 'go', 'test', './...');
    add('go-vet', 'go', 'vet', './...');
  }
  return {checks, jestInput};
}

export function readCheckLog(logDir, {logId, stream = 'stdout', line = 1, keyword = '', limit = 12}) {
  if (!logDir || typeof logId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(logId))
    throw Error('请使用当前任务返回的日志编号。');
  if (!['stdout', 'stderr'].includes(stream) || !Number.isSafeInteger(line) || line < 1 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 40 || typeof keyword !== 'string' || keyword.length > 500)
    throw Error('stream 可选 stdout 或 stderr，line 从 1 开始，limit 范围为 1 到 40，关键词最多 500 字符。');
  const file = path.join(logDir, logId + '.json.gz');
  if (!existsSync(file)) throw Error('当前任务中找不到该日志。');
  const saved = JSON.parse(gunzipSync(readFileSync(file), {maxOutputLength: 16 * 1024 * 1024}));
  const rows = saved[stream] ? saved[stream].split(/\r?\n/) : [];
  if (rows.at(-1) === '') rows.pop();
  const lines = [];
  let nextLine = null;
  for (let i = line - 1; i < rows.length; i++) {
    const match = rows[i].indexOf(keyword);
    if (match < 0) continue;
    if (lines.length === limit) { nextLine = i + 1; break; }
    const start = Math.max(0, match - 200);
    lines.push({line: i + 1, text: rows[i].slice(start, start + 1200), clipped: rows[i].length > 1200});
  }
  return {logId, stream, lines, nextLine, retainedLines: rows.length, sourceTruncated: saved.clipped[stream]};
}

function projectDirectory(workspace, directory) {
  const invalid = () => Error('directory 必须指向当前项目中的目录。检查项目根目录时可省略，子目录示例 packages/web。');
  // Reject drive-relative, device, UNC and foreign absolute paths before filesystem access.
  if (typeof directory !== 'string' || directory.includes('\0') || /^[\\/]{2}/.test(directory) ||
      (path.win32.parse(directory).root && !path.isAbsolute(directory)) ||
      (process.platform === 'win32' && path.isAbsolute(directory) && !/^[A-Za-z]:[\\/]/.test(directory))) throw invalid();
  const inside = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  const base = realpathSync(workspace);
  const candidate = path.resolve(workspace, directory);
  if (!inside(workspace, candidate) && !inside(base, candidate)) throw invalid();
  let root;
  try { root = realpathSync(candidate); } catch { throw invalid(); }
  if (!inside(base, root) || !statSync(root).isDirectory()) throw invalid();
  return { base, root, directory: path.relative(base, root) || '.' };
}

function pythonExecutable(base, root) {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const executable = path.join(dir, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
    if (existsSync(executable)) return executable;
    if (dir === base || path.dirname(dir) === dir) return 'python';
  }
}

function stopCheckProcess(child) {
  if (!child.pid) return;
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  } else if (child.exitCode === null && child.signalCode === null) {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => child.kill());
    killer.on('exit', code => { if (code && child.exitCode === null) child.kill(); });
  }
  // Descendants can keep an inherited pipe open after the entry process exits.
  child.stdout.destroy();
  child.stderr.destroy();
}

// Count Unicode code points so a split after an emoji does not shift the column.
// Retain the first differing region even when the ordinary preview is truncated.
function outputDifference(stream, wanted, received) {
  const a = Array.from(wanted), b = Array.from(received);
  let i = 0, line = 1, column = 1;
  while (i < a.length && a[i] === b[i]) {
    if (a[i++] === '\n') { line++; column = 1; } else column++;
  }
  if (i === a.length && i === b.length) return null;
  return { stream, line, column, prefix: a.slice(Math.max(i-32,0), i).join(''),
    expected: a.slice(i,i+64).join(''), actual: b.slice(i,i+64).join('') };
}

// Diagnostics only. Backslashes can be intentional data (regexes, file
// paths, or JSON inside CSV). Never change a test vector or rerun the CLI.
function stdioEscapeHints(steps, sent, eof, finalInput, finalStdout, expectedStderr, expected, stdout, stderr) {
  // Exclude already matching prefixes and suffixes, including JSON escapes
  // immediately after an unrelated missing character such as a BOM.
  function differingRange(want, got) {
    let start = 0, end = want.length, tail = got.length;
    while (start < end && want[start] === got[start]) start++;
    while (end > start && tail > start && want[end-1] === got[tail-1]) { end--; tail--; }
    return {start, end};
  }
  const outRange = differingRange(expected,stdout);
  let offset = 0;
  const hints = [];
  function inspect(field, text, range, base=0) {
    if (typeof text !== 'string') return;
    for (const match of text.matchAll(/\\(?:[rnt]|u[\da-fA-F]{4})/g)) {
      if (range && (base+match.index >= range.end || base+match.index+match[0].length <= range.start)) continue;
      hints.push({field, byteOffset:Buffer.byteLength(text.slice(0,match.index)),
        literal:match[0], bytes:Buffer.from(match[0]).toString('hex')});
      break;
    }
  }
  for (let i=0; i<sent; i++) {
    inspect('stdio.steps[' + i + '].input', steps[i].input);
    inspect('stdio.steps[' + i + '].expectStdout', steps[i].expectStdout, outRange, offset);
    offset += steps[i].expectStdout.length;
  }
  if (eof) {
    inspect('stdio.finalInput', finalInput);
    inspect('stdio.finalStdout', finalStdout, outRange, offset);
    inspect('stdio.expectedStderr', expectedStderr, differingRange(expectedStderr,stderr));
  }
  return hints;
}

export async function checkStdio(workspace, plan, signal, directory = '.', timeoutSeconds = 5) {
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 270)
    throw Error('标准输入检查的 timeoutSeconds 范围为 1 到 270 秒，默认 5 秒。');
  const { base, root, directory: selected } = projectDirectory(workspace, directory);
  const { script, finalStdout = '', expectedStderr = '', expectedExitCode = 0 } = plan ?? {};
  if (!Number.isInteger(expectedExitCode) || expectedExitCode < 0 || expectedExitCode > 255)
    throw Error('stdio.expectedExitCode 应为 0 到 255 的整数，例如 2。默认值为 0。');
  const decode = (text,hex) => {
    if (hex === undefined) return text;
    if (text !== undefined || typeof hex !== 'string' || hex.length > 65536 ||
        hex.length % 2 || /[^a-fA-F0-9]/.test(hex))
      throw Error('input 和 inputHex 只能选一个。十六进制输入每字节两位，不含空格，例如 0d0a。');
    return Buffer.from(hex,'hex');
  };
  const steps = Array.isArray(plan?.steps) && plan.steps.length <= 12
    ? plan.steps.map(s=>({input:decode(s?.input,s?.inputHex),expectStdout:s?.expectStdout})) : null;
  const finalInput = plan?.finalInput === undefined && plan?.finalInputHex === undefined ? '' : decode(plan?.finalInput,plan?.finalInputHex);
  const validInput = value => typeof value === 'string' || Buffer.isBuffer(value);
  if (typeof script !== 'string' || !script.trim() || path.isAbsolute(script) || path.win32.parse(script).root || script.includes(':'))
    throw Error('stdio.script 需要填写所选目录内的 Node 或 Python 脚本相对路径。');
  const file = realpathSync(path.resolve(root, script));
  const rel = path.relative(root, file);
  const extension = path.extname(file).toLowerCase();
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ||
      !['.js', '.mjs', '.cjs', '.py'].includes(extension) || !statSync(file).isFile())
    throw Error('stdio.script 必须是所选目录内的有效 Node 或 Python 文件。');
  const eofOnly = Array.isArray(steps) && typeof plan.finalStdout === 'string' &&
    (steps.length === 0 || (steps.length === 1 && steps[0]?.input?.length === 0 && steps[0]?.expectStdout === ''));
  if (!Array.isArray(steps) || steps.length > 12 ||
      steps.some(step => !validInput(step.input) || typeof step.expectStdout !== 'string') ||
      // An atomic CLI may have to withhold every byte until EOF. Keep each
      // silence window and require an explicit final assertion for this case.
      (!eofOnly && !steps.some(step => step.expectStdout) &&
        (typeof plan.finalStdout !== 'string' || !steps.some(step => step.input?.length))) ||
      !validInput(finalInput) || [finalStdout, expectedStderr].some(value => typeof value !== 'string'))
    throw Error('每步需提供输入和 expectStdout，最多 12 步。若每步都要求静默，请提供非空输入并显式填写 finalStdout。仅验收结束结果时用 steps: [] 和 finalStdout。');
  const byteLimit = 32 * 1024;
  const bytes = parts => parts.reduce((count, part) => count + Buffer.byteLength(part), 0);
  if (bytes([...steps.map(step => step.input), finalInput]) > byteLimit ||
      bytes([...steps.map(step => step.expectStdout), finalStdout, expectedStderr]) > byteLimit)
    throw Error('标准输入计划和预期输出分别限制为 32 KiB。');

  const interpreter = extension === '.py' ? 'python' : 'node';
  const executable = interpreter === 'python' ? pythonExecutable(base, root) : process.execPath;
  signal?.throwIfAborted();
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(executable, [file], {
      cwd: root, windowsHide: true, detached: process.platform !== 'win32',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', expected = '', stopReason = '', launchError;
    let sent = 0, confirmed = 0, eof = false;
    let quietTimer, silenceChecks = 0, prematureOutput = false;
    let sentBytes = 0, completedLines = 0, partialLineBytes = 0, continuedLineBytes = 0;
    const trackInput = input => {
      continuedLineBytes = partialLineBytes;
      sentBytes += Buffer.byteLength(input);
      for (const byte of Buffer.isBuffer(input) ? input : Buffer.from(input)) {
        if (byte === 10) { completedLines++; partialLineBytes=0; }
        else partialLineBytes++;
      }
    };
    const stop = reason => {
      if (stopReason) return;
      stopReason = reason;
      clearTimeout(quietTimer);
      child.stdin.destroy();
      stopCheckProcess(child);
    };
    const advance = () => {
      if (stopReason) return;
      if (!expected.startsWith(stdout)) {
        prematureOutput = !!quietTimer;
        stop('stdout_mismatch');
        return;
      }
      if (quietTimer) return;
      if (stdout !== expected || eof || child.exitCode !== null || child.signalCode !== null) return;
      confirmed = sent;
      while (sent < steps.length) {
        const step = steps[sent++];
        expected += step.expectStdout;
        trackInput(step.input);
        child.stdin.write(step.input);
        if (stdout !== expected) return;
        // Do not coalesce a negative assertion with the next write.
        if (!eofOnly) {
          quietTimer = setTimeout(() => {
            quietTimer = undefined;
            if (stopReason || child.exitCode !== null || child.signalCode !== null) return;
            silenceChecks++;
            advance();
          }, sent === 1 ? 400 : 150);
          return;
        }
        confirmed = sent;
      }
      eof = true;
      expected += finalStdout;
      trackInput(finalInput);
      child.stdin.end(finalInput);
    };
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout = (stdout + chunk).slice(0, byteLimit + 1);
      advance();
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr = (stderr + chunk).slice(0, byteLimit + 1);
      if (!expectedStderr.startsWith(stderr)) stop('stderr_mismatch');
    });
    child.stdin.on('error', () => stop('stdin_closed'));
    child.once('spawn', advance);
    child.once('error', error => { launchError = error; });
    const cancel = () => stop('cancelled');
    const timer = setTimeout(() => stop('timed_out'), timeoutSeconds * 1000);
    signal?.addEventListener('abort', cancel, { once: true });
    process.once('exit', cancel);
    child.once('close', (exitCode, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      process.off('exit', cancel);
      clearTimeout(quietTimer);
      const reason = launchError ? 'not_started' : stopReason ||
        (!eof ? 'exited_before_eof' : exitSignal || exitCode !== expectedExitCode ? 'exit_failed' :
          stdout !== expected ? 'stdout_mismatch' : stderr !== expectedStderr ? 'stderr_mismatch' : '');
      const passed = !reason;
      const beforeEofChecks = steps.slice(0, confirmed).filter(step => step.expectStdout).length;
      const phase = eof ? 'after_eof' : 'before_eof';
      const output = eofOnly ? '仅核对关闭输入后的结果，未检测实时输出。' :
        `关闭标准输入前已核对 ${beforeEofChecks} 个输出阶段。` +
        (silenceChecks ? `另有 ${silenceChecks} 个等待窗口未观察到标准输出。` : '');
      const escapeHints = ['stdout_mismatch','stderr_mismatch','exit_failed','timed_out','exited_before_eof'].includes(reason)
        ? stdioEscapeHints(steps,sent,eof,finalInput,finalStdout,expectedStderr,expected,stdout,stderr) : [];
      const failureSummary = launchError ? `无法启动 ${interpreter}：${launchError.message}` : ({
        timed_out:
          eof ? '关闭输入后，进程未在时限内完成。' : `第 ${sent} 步在输入保持开放时未收到完整预期输出。`,
        cancelled: '标准输入检查已取消。',
        exited_before_eof: '进程在完成输入计划前已退出。',
        exit_failed: `预期退出码 ${expectedExitCode}，实际${exitSignal ? '收到信号 ' + exitSignal : '退出码为 ' + exitCode}。`,
        stdout_mismatch: prematureOutput ? '第 ' + sent + ' 步应保持安静，但程序提前输出了内容。' : eof ? '关闭输入后的标准输出与预期不符。' : `第 ${sent} 步的标准输出与预期不符。`,
        stderr_mismatch: '标准错误与预期不符。',
        stdin_closed: '进程提前关闭了标准输入。',
      })[reason];
      const difference = reason === 'stderr_mismatch' ? outputDifference('stderr', expectedStderr, stderr)
        : reason === 'stdout_mismatch' || reason === 'timed_out' ? outputDifference('stdout', expected, stdout) : null;
      const point = s => s ? 'U+'+s.codePointAt(0).toString(16).toUpperCase().padStart(4,'0') : 'EOF';
      const mismatch = difference && !prematureOutput && reason !== 'timed_out'
        ? ' 首处差异位于第 '+difference.line+' 行第 '+difference.column+' 列，预期 '+point(difference.expected)+'，实际 '+point(difference.actual)+'。' : '';
      resolve({ id: 'stdio', timeoutSeconds, passed, status: reason || 'passed', directory: selected, script: rel, interpreter, phase,
        silenceChecks, prematureOutput,
        ...(!passed ? { inputContext: { sentBytes, completedLines, partialLineBytes, continuedLineBytes } } : {}),
        eofOnly, beforeEofChecks, confirmedSteps: confirmed, expectedSteps: steps.length, expectedExitCode, exitCode, exitSignal,
        durationMs: Date.now() - started, output, stdout: stdout.slice(0, 3200), stderr: stderr.slice(0, 3200),
        truncated: stdout.length > 3200 || stderr.length > 3200,
        ...(difference ? { difference } : {}),
        ...(escapeHints.length ? {escapeHints, failureSummary:failureSummary + mismatch +
          ' 以下字段含反斜杠字面量，请核对是否符合原意：' +
          escapeHints.map(h=>h.field+' ('+h.literal+')').join('、') +
          '。若需要换行，JSON 仅转义一次。输入也可改用 inputHex 或 finalInputHex（LF=0a，CRLF=0d0a）。若本意是字面量，请保留并检查程序。'}
          : failureSummary ? {failureSummary:failureSummary + mismatch} : {}),
      });
    });
  });
}

// Only exposed with the host's full-access grant. Keep source out of
// process arguments and receipts. This is an execution tool, not a sandbox.
export async function checkProbe(workspace, probe, signal, directory, timeoutSeconds = 120, logDir, scripts) {
  if (!probe || typeof probe !== 'object' || Array.isArray(probe) ||
      Object.keys(probe).some(k=>!['language','source','ref','oldText','newText','changes'].includes(k)))
    throw Error('probe 需要 language 和 source，或 ref 与可选的 oldText、newText。未执行。');
  let { language, source } = probe;
  const single = 'oldText' in probe || 'newText' in probe;
  const edit = single || 'changes' in probe;
  const saved = typeof probe.ref === 'string' && scripts?.get(probe.ref);
  if ('ref' in probe) {
    if ('source' in probe || (saved && 'language' in probe && language !== saved.language))
      throw Error('已有 ref 时不要混传 source 或更换语言。未执行。');
    if (!saved) throw Error('断言编号未知或已过期，请重新提供 probe.language 和完整 probe.source。未执行。');
    ({language,source}=saved);
    if (edit) {
      if (single && 'changes' in probe) throw Error('单处替换与 changes 不能混用。未执行。');
      const changes=single ? [{oldText:probe.oldText,newText:probe.newText}] : probe.changes;
      if (!Array.isArray(changes) || !changes.length || changes.length>8)
        throw Error('changes 需要 1 到 8 处替换。未执行。');
      const spans=changes.map((change,index)=>{
        const {oldText,newText}=change ?? {};
        if (typeof oldText!=='string' || !oldText || typeof newText!=='string' || oldText===newText ||
            Object.keys(change).some(k=>k!=='oldText' && k!=='newText') || newText.length>32768)
          throw Error('第 '+(index+1)+' 处修改需要非空 oldText 和不同的字符串 newText。未执行。');
        const at=source.indexOf(oldText);
        if (at<0 || source.indexOf(oldText,at+1)!==-1)
          throw Error('第 '+(index+1)+' 处 oldText 必须在原断言中恰好出现一次，请核对原文或增加上下文。未执行。');
        return {at,end:at+oldText.length,newText};
      }).sort((a,b)=>b.at-a.at);
      let boundary=source.length;
      for (const {at,end,newText} of spans) {
        if (end>boundary) throw Error('多处修改不能重叠。未执行。');
        source=source.slice(0,at)+newText+source.slice(end);
        boundary=at;
      }
    }
  } else if (edit) throw Error('修改断言需要 probe.ref。未执行。');
  if (!['node','python'].includes(language) || typeof source !== 'string' || !source.trim() ||
      source.includes('\0') || Buffer.byteLength(source) > 32768)
    throw Error('probe.language 请选择 node 或 python，probe.source 需要非空脚本，最大 32 KiB。');
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 270)
    throw Error('一次性断言的 timeoutSeconds 范围为 1 到 270 秒。');
  const {base, root, directory: selected} = projectDirectory(workspace, directory === undefined ? saved?.directory || '.' : directory);
  if (saved && saved.root !== root) throw Error('断言编号与项目目录不匹配。未执行。');
  // The bundled Node 24 detects ESM syntax on stdin before evaluating it.
  // Never retry in another mode: even a failed probe can have side effects.
  const check = language === 'node'
    ? {id:'probe',language,command:process.execPath,args:['--use-strict','-']}
    : {id:'probe',language,command:'python',args:['-X','utf8','-B','-']};
  if (scripts) {
    // One immutable entry per script version, at most 512 KiB UTF-8 per live bridge.
    // Store no outcomes. Every explicit request invokes the runtime exactly once.
    check.probeRef = saved && !edit ? probe.ref : randomUUID().replaceAll('-','').slice(0,16);
    if (edit) check.revisedFrom = probe.ref;
  }
  const result = await runCheck(check,{base,root,directory:selected,signal,timeoutSeconds,logDir,probeInput:source},timeoutSeconds*1000);
  if (scripts) {
    scripts.delete(check.probeRef);
    scripts.set(check.probeRef,{language,source,root,directory:selected});
    if (scripts.size>16) scripts.delete(scripts.keys().next().value);
  }
  return result;
}

export async function checkProject(workspace, id, signal, directory = '.', timeoutSeconds = 120, logDir) {
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 270) {
    throw Error('timeoutSeconds 需要填写 1 到 270 之间的整数秒数。');
  }
  const { base, root, directory: relative } = projectDirectory(workspace, directory);
  const {checks, jestInput} = projectChecks(root, base);
  if (!id) return { directory: relative || '.', checks };
  const check = checks.find(row => row.id === id);
  if (!check) throw Error('当前项目没有声明这项检查。请先查看可用检查。');
  if (check.unavailable) return {id, directory: relative || '.', status: 'not_started', passed: false,
    exitCode: null, exitSignal: null, stopped: false, stopReason: null, timeoutSeconds, durationMs: 0,
    emptySuite: false, output: '', truncated: false, errorCode: 'missing_test_dependency', failureSummary: check.unavailable};
  const started = Date.now();
  const scope = {base, root, directory: relative || '.', signal, timeoutSeconds, jestInput, logDir};
  if (!check.includes) return runCheck(check, scope, timeoutSeconds * 1000);
  const completed = [];
  for (const groupId of check.includes) {
    const remaining = timeoutSeconds * 1000 - (Date.now() - started);
    if (remaining <= 0 || signal?.aborted) {
      const status = signal?.aborted ? 'cancelled' : 'timed_out';
      return {...check, directory: scope.directory, passed: false, status, stopped: true, stopReason: status,
        exitCode: null, completed, durationMs: Date.now() - started, timeoutSeconds,
        failureSummary: '剩余分组尚未完成。'};
    }
    const group = checks.find(row => row.id === groupId);
    const result = await runCheck(group, scope, remaining);
    completed.push({id: groupId, status: result.status, durationMs: result.durationMs,
      ...(result.logId ? {logId: result.logId} : {}), ...(result.logError ? {logError: result.logError} : {})});
    if (!result.passed) return {...result, id, failedGroup: groupId, completed, includes: check.includes, durationMs: Date.now() - started};
  }
  return {...check, directory: scope.directory, passed: true, status: 'passed', exitCode: 0, stopped: false,
    stopReason: null, completed, durationMs: Date.now() - started, timeoutSeconds};
}

// A successful process can still have executed no tests. Match the runner's
// summary, never a skip marker from an individual test or arbitrary log line.
function skippedSuite(check, output) {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  if (check.id === 'pytest') {
    return /^=*\s*[1-9]\d* skipped(?:, \d+ (?:warnings?|deselected))* in \d+(?:\.\d+)?s(?: \([^)]+\))?\s*=*\s*$/m.test(text);
  }
  if (/^unittest(?:-|$)/.test(check.id)) {
    const summary = /^Ran ([1-9]\d*) tests? in [^\n]+\n\s*OK \(skipped=(\d+)\)\s*$/m.exec(text);
    return Boolean(summary && summary[1] === summary[2]);
  }
  if (/^node-test(?:-|$)/.test(check.id) || check.runner === 'node') {
    if (/^(?:\(node:\d+\) )?Warning: node:test run\(\) is being called recursively within a test file\. skipping running files\./m.test(text)) return true;
    const counts = /^([#ℹ]) tests ([1-9]\d*)\n\1 suites \d+\n\1 pass 0\n\1 fail 0\n\1 cancelled 0\n\1 skipped (\d+)\n\1 todo (\d+)\s*$/m.exec(text);
    return Boolean(counts && Number(counts[2]) === Number(counts[3]) + Number(counts[4]));
  }
  return false;
}

// Jest writes to stderr, Vitest normally to stdout. A package wrapper
// may redirect either. Count tests only, never count suites as cases.
function runnerSummary(line) {
  const jest = /^(Test Suites|Tests):\s+(?:(.+),\s+)?(\d{1,9}) total$/.exec(line);
  const match = jest || /^(Test Files|Tests)\s+(.+)\s+\((\d{1,9})\)$/.exec(line);
  if (!match) return;
  const total = Number(match[3]);
  const counts = new Map();
  for (const item of match[2]?.split(jest ? /,\s*/ : /\s*\|\s*/) || []) {
    const part = /^(\d{1,9}) (passed|failed|skipped|todo)$/.exec(item);
    if (!part || counts.has(part[2])) return;
    counts.set(part[2],Number(part[1]));
  }
  const passed = counts.get('passed') || 0, failed = counts.get('failed') || 0;
  const skipped = (counts.get('skipped') || 0)+(counts.get('todo') || 0);
  if (passed+failed+skipped !== total) return;
  return {suite:match[1]!=='Tests',passed,failed,skipped};
}

// Capture complete Node summaries as they arrive. A posttest hook can evict the
// entire test report from the 12k output tail, or mask a failing exit status.
function nodeResults(check) {
  if (check.id !== 'test' && !/^node-test(?:-|$)/.test(check.id)) return null;
  const fields = ['tests','suites','pass','fail','cancelled','skipped','todo'];
  const counts = {summaryCount:0, passedTests:0, failedTests:0, skippedTests:0, fileOnly:0};
  let prefix, values = [], placeholders = 0, emptyPlan = false;
  return {
    line(raw) {
      const line = raw.replace(/\x1b\[[0-9;]*m/g,'').trimEnd();
      // Filtered files with no matching tests can be reported as a file-level
      // success. In TAP this follows a zero-test plan, in spec it is a JS path.
      if (check.filteredNode) {
        const spec = /^✔ (.+\.[cm]?[jt]s) \([\d.]+ms\)$/.exec(line);
        if ((spec && check.testPaths.has(path.normalize(spec[1]))) ||
            (emptyPlan && /^# Subtest: .+\.[cm]?[jt]s$/.test(line))) placeholders++;
        emptyPlan = line === '1..0';
      }
      const m = /^([#ℹ]) (tests|suites|pass|fail|cancelled|skipped|todo) (\d{1,9})$/.exec(line);
      if (m?.[2] === 'tests') { values = []; prefix = m[1]; }
      if (!m || m[1] !== prefix || m[2] !== fields[values.length]) { values = []; return; }
      values.push(Number(m[3]));
      if (values.length !== fields.length) return;
      const [total,,pass,fail,cancelled,skipped,todo] = values;
      values = [];
      if (total === pass+fail+cancelled+skipped+todo) {
        const files = Math.min(placeholders,pass);
        counts.summaryCount++;
        counts.fileOnly += files;
        counts.passedTests += pass-files;
        counts.failedTests += fail+cancelled;
        counts.skippedTests += skipped+todo;
      }
      placeholders = 0;
    },
    counts,
  };
}

async function runCheck(check, {base, root, directory, signal, timeoutSeconds, jestInput, logDir, probeInput}, timeLeftMs) {
  const {id} = check;
  const windows = process.platform === 'win32';
  // On Windows the package manager can be a .cmd shim. Only fixed command tokens reach cmd.
  const shim = windows && ['pnpm','yarn','npm','bun'].includes(check.command);
  const executable = shim ? process.env.ComSpec || 'cmd.exe' :
    check.command === 'python' ? pythonExecutable(base, root) : check.command;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const args = shim ? ['/d','/s','/c',[check.command,...check.args].join(' ')] : check.args;
    const input = id === 'probe' ? probeInput : id === 'jest' && jestInput;
    // The project is a separate test run. Inheriting Node's runner marker
    // makes node --test skip every file and exit successfully.
    const env = { ...process.env, CI: '1', PYTHONDONTWRITEBYTECODE: '1' };
    // -B prevents writes but can still load old bytecode when a source edit
    // preserves size and mtime. Give this check its own empty cache lookup.
    if (id === 'pytest' || id.startsWith('unittest'))
      env.PYTHONPYCACHEPREFIX = path.join(tmpdir(), 'py-' + randomUUID());
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(executable, args, { cwd: root, windowsHide: true, detached: !windows,
      env, stdio: [input ? 'pipe' : 'ignore','pipe','pipe'] });
    let inputError = false;
    if (input) {
      child.stdin.on('error', err => {
        if (id === 'probe') inputError = true;
        else if (err.code !== 'EPIPE') reject(err);
      });
      child.stdin.end(input);
    }
    let output = '', truncated = false, stopReason = '';
    const collect = data => {
      output += data;
      if (output.length > 12000) { output = output.slice(-12000); truncated = true; }
    };
    const node = nodeResults(check);
    const diagnostics = [], failedReports = [];
    const isJest = id === 'jest' || check.runner === 'jest';
    const runnerCounts = {summaryCount:0, passedTests:0, failedTests:0, skippedTests:0, fileOnly:0};
    let jestFoundNoTests = false, failedSuites = 0;
    // Node includes an error code between the class and colon. Retain the first
    // short diff from stderr before stack frames push it out of the tail.
    const assertion = [];
    let readingDiff = false;
    const remember = (line,stream) => {
      if (stream === 'stdout') node?.line(line);
      if (stream === 'stderr' && assertion.length < 5) {
        const text = line.slice(0,640).replace(/\x1b\[[0-9;]*m/g,'').trim();
        if (!assertion.length && /^AssertionError \[ERR_ASSERTION\]:/.test(text)) {
          assertion.push(text.slice(0,320));
          readingDiff = true;
        } else if (readingDiff && text) {
          if (/^(?:[+-] |.{1,160} (?:!==|===|!=|==) )/.test(text)) assertion.push(text.slice(0,320));
          else readingDiff = false;
        }
      }
      if (isJest || id === 'test') {
        const plain = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (isJest && /^No tests found, exiting with code [01]$/.test(plain)) jestFoundNoTests = true;
        const report = runnerSummary(plain);
        if (report?.failed && failedReports.length < 2) failedReports.push(plain.slice(0,320));
        if (report?.suite) failedSuites += report.failed;
        else if (report) {
          runnerCounts.summaryCount++;
          runnerCounts.passedTests += report.passed;
          runnerCounts.failedTests += report.failed;
          runnerCounts.skippedTests += report.skipped;
        }
      }
      if (diagnostics.length < 6 && /(?:\b(?:error|fatal|exception|panic)\b|\b\w+(?:Error|Exception):|^not ok |^FAIL(?:ED)?\b)/i.test(line)) {
        diagnostics.push(line.trim().slice(0, 320));
      }
    };
    const archive = {stdout: '', stderr: '', clipped: {stdout: false, stderr: false}};
    for (const stream of ['stdout', 'stderr']) {
      const channel = child[stream];
      let fragment = '';
      channel.setEncoding('utf8');
      channel.on('data', chunk => {
        if (logDir && !archive.clipped[stream]) {
          const space = 1024 * 1024 - archive[stream].length;
          archive[stream] += chunk.slice(0, space);
          archive.clipped[stream] = chunk.length > space;
        }
        collect(chunk);
        const lines = (fragment + chunk).split(/\r?\n/);
        fragment = lines.pop().slice(-2000);
        for (const line of lines) remember(line,stream);
      });
      channel.on('end', () => remember(fragment,stream));
    }
    const stop = reason => {
      if (stopReason || !child.pid) return;
      stopReason = reason;
      stopCheckProcess(child);
    };
    const abort = () => stop('cancelled');
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); process.off('exit', abort); };
    const timer = setTimeout(() => stop('timed_out'), timeLeftMs);
    signal?.addEventListener('abort', abort, { once: true });
    process.once('exit', abort);
    child.once('error', err => {
      cleanup();
      if (child.pid) { reject(err); return; }
      const failureSummary = err.code === 'ENOENT'
        ? `找不到检查所需的可执行文件「${executable}」。请核对安装位置和项目环境。`
        : `无法启动检查「${id}」：${err.message}`;
      resolve({ ...check, directory, passed: false, status: 'not_started',
        exitCode: null, exitSignal: null, stopped: false, stopReason: null, timeoutSeconds,
        emptySuite: false, durationMs: Date.now() - started, output: err.message,
        truncated: false, failureSummary, errorCode: err.code });
    });
    child.once('close', (exitCode, exitSignal) => {
      cleanup();
      if (node) for (const key of Object.keys(runnerCounts)) runnerCounts[key] += node.counts[key];
      const stats = runnerCounts.summaryCount ? runnerCounts : null;
      const failedSummary = Boolean(stats?.failedTests || failedSuites);
      const skippedAll = exitCode === 0 && (stats
        ? !failedSummary && !stats.passedTests && stats.skippedTests > 0
        : skippedSuite(check, output));
      const emptySuite = failedSummary ? false : stats ? !stats.passedTests :
        (id === 'pytest' && exitCode === 5) || jestFoundNoTests || skippedAll ||
        /(?:^Ran 0 tests?\b|No tests were found|^(?:#|ℹ) tests 0\s*$)/m.test(output);
      const stopped = Boolean(stopReason);
      const passed = exitCode === 0 && !stopped && !emptySuite && !inputError && !failedSummary;
      const lines = output.split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
      const tail = lines.slice(-12).join('\n').slice(-1100);
      const missingPytest = id === 'pytest' && /: No module named pytest\s*$/m.test(output);
      const mixedNodeProbe = id === 'probe' && check.language === 'node' &&
      /(?:ERR_AMBIGUOUS_MODULE_SYNTAX|ReferenceError: require is not defined in ES module scope)/.test(output);
    const hint = stopReason === 'timed_out' ? `检查超过 ${timeoutSeconds} 秒，已停止等待，尚未确认通过。` :
        stopReason === 'cancelled' ? '本次检查已取消，尚未确认通过。' :
        inputError ? '未能完整传入断言脚本。' :
        mixedNodeProbe ? "请在 probe.source 统一模块格式。使用顶层 await 或 import 时，用 import fs from 'node:fs' 等导入替代 require()。若必须加载 CommonJS，可用 import {createRequire} from 'node:module' 和 const require = createRequire(import.meta.url)。" :
        failedSummary && exitCode === 0 ? '测试报告包含失败或取消的用例，即使脚本返回 0 也不能认定通过。请检查原始测试命令和失败日志。' :
        emptySuite && stats?.fileOnly ? '筛选后只看到测试文件加载成功，未确认任何用例通过。请核对测试名称或去掉筛选后重跑。' :
        skippedAll ? '测试全部标记为跳过或待办，没有执行用例。请检查跳过条件和运行环境。' :
        emptySuite ? '测试运行器没有发现可执行的用例。请核对测试目录和文件命名。' : missingPytest ? '当前 Python 环境缺少 pytest。请先按项目声明配置测试依赖，再重新运行 pytest 检查。' : '';
      const failureSummary = passed ? '' : [hint, ...[...failedReports,...assertion,...diagnostics].slice(0,6).filter(line => line && !tail.includes(line)), tail].filter(Boolean).join('\n').trim();
      const status = stopReason || (passed ? 'passed' : emptySuite ? 'empty_suite' : 'failed');
      const log = {};
      // Hermes clips tool events at 5000 characters, including the escaped MCP envelope.
      // Archive first, then bound only the preview so the receipt stays parseable.
      const receipt = { ...check, directory, passed, status, ...stats, ...(failedSuites ? {failedSuites} : {}),
        exitCode, exitSignal, stopped, stopReason: stopReason || null, timeoutSeconds, emptySuite,
        durationMs: Date.now() - started, ...(failureSummary ? { failureSummary } : {}) };
      const fits = () => JSON.stringify({result: JSON.stringify({...receipt, ...log, output, truncated})}).length <= 4800;
      if (logDir && (truncated || !fits())) {
        try {
          mkdirSync(logDir, {recursive: true});
          const logId = randomUUID();
          writeFileSync(path.join(logDir, logId + '.json.gz'), gzipSync(JSON.stringify(archive)), {flag: 'wx'});
          log.logId = logId;
          log.sourceTruncated = archive.clipped;
          truncated = true;
          while (output && !fits()) output = output.slice(Math.ceil(output.length / 2));
          while (receipt.failureSummary && !fits())
            receipt.failureSummary = receipt.failureSummary.slice(0, Math.floor(receipt.failureSummary.length / 2));
        } catch (err) { log.logError = '检查已结束，日志保存失败：' + err.code; }
      }
      resolve({...receipt, ...log, output, truncated});
    });
  });
}

// Both Work's native API worker and the Hermes bridge dispatch the exact
// same checks. The caller provides task-local log and probe storage.
export async function runProjectCheck(workspace, args, {signal, logDir, probeScripts} = {}) {
  const stdioExample = {id:'stdio',stdio:{script:'echo.py',steps:[{input:'x\n',expectStdout:'x\n'}]}};
  if (args.id === 'probe' || 'probe' in args) {
    if (!probeScripts) throw Error('一次性断言仅在允许项目检查的完全访问会话可用。');
    if (args.id !== 'probe' || Object.keys(args).some(k=>!['id','probe','directory','timeoutSeconds'].includes(k)))
      throw Error('一次性断言请使用 id="probe"，不要混入其他检查或日志参数。');
    const result = await checkProbe(workspace,args.probe,signal,args.directory,args.timeoutSeconds,logDir,probeScripts);
    return result;
  }
  if ('logId' in args) {
    if (['id', 'directory', 'timeoutSeconds', 'stdio'].some(key => key in args)) throw Error('回查日志时请只传 logId 和查询条件。');
    return readCheckLog(logDir, args);
  }
  if (['line', 'keyword', 'stream', 'limit'].some(key => key in args)) throw Error('回查日志需要提供 logId。');
  if (args.id === 'stdio') {
    const field = !args.stdio ? 'stdio' :
      !args.stdio.script ? 'stdio.script' : !Array.isArray(args.stdio.steps) ? 'stdio.steps' : '';
    if (field) return {error:'缺少或无效的 ' + field + '，请按实际脚本和预期输出填写示例。未运行任何检查。',
      id:'stdio',status:'not_started',passed:false,field,example:stdioExample};
    const result = await checkStdio(workspace, args.stdio, signal, args.directory, args.timeoutSeconds);
    return result;
  }
  if ('stdio' in args) throw Error('传入 stdio 计划时请使用 id="stdio"。');
  const result = await checkProject(workspace, args.id, signal, args.directory, args.timeoutSeconds, logDir);
  if (!args.id && result.checks.length === 0) {
    result.guidance = 'No recognized checks in this directory. Inspect the project instructions for its test command. If none exists, exercise the changed behavior directly with a representative input and a boundary case. Compare actual and expected output before reporting verification.';
  }
  return result;
}
