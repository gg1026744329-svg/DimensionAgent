import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

function listShallow(dir, matcher) {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && matcher(entry.name))
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'));
  } catch {
    return [];
  }
}

// Commands are derived from the selected project's declarations. The caller selects an ID.
function projectChecks(root) {
  const has = file => existsSync(path.join(root, file));
  const checks = [];
  const seenIds = new Set();
  const add = (id, command, ...args) => {
    if (seenIds.has(id)) return;
    seenIds.add(id);
    checks.push({ id, command, args });
  };
  let hasPkgTest = false;
  if (has('package.json')) {
    const manifest = path.join(root, 'package.json');
    if (statSync(manifest).size > 2_000_000) throw Error('package.json 太大，无法读取。');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
    const declared = String(pkg.packageManager || '').split('@')[0];
    const manager = ['pnpm', 'yarn', 'npm', 'bun'].includes(declared) ? declared :
      has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') ? 'bun' : 'npm';
    for (const id of ['test', 'typecheck', 'check', 'lint', 'verify', 'build']) {
      if (typeof pkg.scripts?.[id] === 'string' && pkg.scripts[id].trim() && !pkg.scripts[id].includes('no test specified')) {
        add(id, manager, 'run', id);
        if (id === 'test') hasPkgTest = true;
      }
    }
  }
  if (!hasPkgTest) {
    const jsTests = [
      ...listShallow(path.join(root, 'tests'), n => /\.test\.[cm]?js$/i.test(n)).map(n => `tests/${n}`),
      ...listShallow(path.join(root, 'test'), n => /\.test\.[cm]?js$/i.test(n)).map(n => `test/${n}`),
      ...listShallow(root, n => /\.test\.[cm]?js$/i.test(n)),
    ];
    if (jsTests.length) add('node-test', process.execPath, '--test', ...jsTests.slice(0, 32));
  }
  const pyTestsInDir = listShallow(path.join(root, 'tests'), n => /^test_.*\.py$/i.test(n));
  const pySuffixTestsInDir = listShallow(path.join(root, 'tests'), n => /^.+_test\.py$/i.test(n));
  const pyTestsAtRoot = listShallow(root, n => /^test_.*\.py$/i.test(n));
  if (has('pytest.ini') || (has('pyproject.toml') && statSync(path.join(root, 'pyproject.toml')).size < 2_000_000 &&
      /\[tool\.pytest(?:\.ini_options)?\]/.test(readFileSync(path.join(root,'pyproject.toml'),'utf8')))) {
    add('pytest', 'python', '-m', 'pytest', '-q');
  } else if (has('tests/__init__.py') || pyTestsInDir.length) {
    add('unittest', 'python', '-m', 'unittest', 'discover', '-s', 'tests');
  } else if (pySuffixTestsInDir.length) {
    add('unittest', 'python', '-m', 'unittest', 'discover', '-s', 'tests', '-p', '*_test.py');
  } else if (pyTestsAtRoot.length) {
    add('unittest', 'python', '-m', 'unittest', 'discover', '-s', '.', '-p', 'test_*.py');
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
  return checks;
}

export async function checkProject(root, id, signal) {
  const checks = projectChecks(root);
  if (!id) return { checks };
  const check = checks.find(row => row.id === id);
  if (!check) throw Error('当前项目没有声明这项检查。请先查看可用检查。');
  const windows = process.platform === 'win32';
  // On Windows the package manager can be a .cmd shim. Only fixed command tokens reach cmd.
  const shim = windows && ['pnpm','yarn','npm','bun'].includes(check.command);
  let executable = shim ? process.env.ComSpec || 'cmd.exe' : check.command;
  if (check.command === 'python') {
    const python = path.join(root, windows ? '.venv/Scripts/python.exe' : '.venv/bin/python');
    if (existsSync(python)) executable = python;
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const args = shim ? ['/d','/s','/c',[check.command,...check.args].join(' ')] : check.args;
    const child = spawn(executable, args, { cwd: root, windowsHide: true, detached: !windows,
      env: { ...process.env, CI: '1', PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore','pipe','pipe'] });
    let output = '', truncated = false, stopped = false;
    const collect = data => {
      output += data;
      if (output.length > 12000) { output = output.slice(-12000); truncated = true; }
    };
    for (const channel of [child.stdout, child.stderr]) { channel.setEncoding('utf8'); channel.on('data', collect); }
    const stop = () => {
      if (stopped || !child.pid || child.exitCode !== null) return;
      stopped = true;
      if (windows) {
        const killer = spawn('taskkill.exe', ['/PID',String(child.pid),'/T','/F'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); } }
    };
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); process.off('exit', stop); };
    const timer = setTimeout(stop, 120000);
    signal?.addEventListener('abort', stop, { once: true });
    process.once('exit', stop);
    child.once('error', err => { cleanup(); reject(err); });
    child.once('close', (exitCode, exitSignal) => {
      cleanup();
      const emptySuite = /(?:Ran 0 tests\b|No tests were found|^# tests 0$)/m.test(output);
      const passed = exitCode === 0 && !stopped && !emptySuite;
      const lines = output.split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
      const failureSummary = passed ? '' : lines.slice(-12).join('\n').slice(-1800);
      resolve({ ...check, passed,
        exitCode, exitSignal, stopped, emptySuite, durationMs: Date.now() - started, output, truncated,
        ...(failureSummary ? { failureSummary } : {}) });
    });
  });
}
