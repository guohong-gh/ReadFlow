#!/usr/bin/env node
/**
 * Run one ReadFlow dev E2E script against an isolated app-data directory.
 *
 * Usage:
 *   node scripts/e2e-isolated.mjs e2e-phase1.mjs
 *   pnpm test:e2e e2e-phase1.mjs
 *
 * The dev app is started with a per-run Tauri identifier, so its database,
 * covers and settings live under %APPDATA%\<identifier> instead of the real
 * %APPDATA%\com.readflow.app. The isolated directory is removed afterwards,
 * and the real readflow.db mtime/size is checked before and after the run.
 * Testdata files are still used by the E2E scripts themselves; keep them clean
 * before running.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_DIR = path.join(ROOT, 'scripts');
const CDP_PORT = 9222;
const DEV_PORT = 1420;
const DEV_SCRIPTS = new Set([
  'check-epub-regression.mjs',
  'check-error-display.mjs',
  'check-samples-all.mjs',
  'ui-actions.mjs',
]);
const DEV_SCRIPT_PATTERN = /^e2e-phase\d+\.mjs$/;

function usage() {
  console.error('用法: node scripts/e2e-isolated.mjs <e2e-phaseN.mjs|check-epub-regression.mjs|check-samples-all.mjs|ui-actions.mjs>');
}

const target = process.argv[2];
if (!target) {
  usage();
  process.exit(2);
}
if (!DEV_SCRIPT_PATTERN.test(target) && !DEV_SCRIPTS.has(target)) {
  console.error(`拒绝运行 ${target}: 只允许开发版 E2E 脚本，生产版 check-prod-* 需要单独启动 exe。`);
  usage();
  process.exit(2);
}
if (target === 'e2e-phase6.mjs') {
  // 开发进程已设置 READFLOW_KEYRING_MEMORY=1，凭据只存在进程内存中。
  console.log('[e2e] AI 凭据使用内存后端，不读写真实 Windows 凭据管理器。');
}

const scriptPath = path.join(SCRIPT_DIR, target);
if (!fs.existsSync(scriptPath)) {
  console.error(`脚本不存在: ${scriptPath}`);
  process.exit(2);
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(800);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tail(file, lines = 40) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    console.error(text.slice(-lines).join('\n'));
  } catch {
    // ignore
  }
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

function killDevApp() {
  if (process.platform !== 'win32') return;
  const exe = path.join(ROOT, 'src-tauri', 'target', 'debug', 'readflow.exe');
  const escaped = exe.replace(/'/g, "''");
  const powershell = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  spawnSync(
    powershell,
    [
      '-NoProfile',
      '-Command',
      `Get-Process readflow -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${escaped}' } | Stop-Process -Force`,
    ],
    { stdio: 'ignore' },
  );
}

function removeDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    console.log(`[e2e] 已清理隔离目录: ${dir}`);
  } catch {
    console.warn(`[e2e] 隔离目录清理失败，保留供排查: ${dir}`);
  }
}

function realDbChanged() {
  if (!realDbPath || !realDbBefore || !fs.existsSync(realDbPath)) return false;
  const after = fs.statSync(realDbPath);
  return after.mtimeMs !== realDbBefore.mtimeMs || after.size !== realDbBefore.size;
}

if (await isPortOpen(CDP_PORT)) {
  console.error(`端口 ${CDP_PORT} 已有应用在运行。请先完全退出 ReadFlow，避免误连到真实数据。`);
  process.exit(2);
}
if (await isPortOpen(DEV_PORT)) {
  console.error(`端口 ${DEV_PORT} 已被占用。请先退出正在运行的 Vite / ReadFlow 开发进程。`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const runId = `e2e.${Date.now()}`;
const identifier = `com.readflow.${runId}`;
const runDir = path.join(ROOT, 'artifacts', 'e2e-runs', stamp);
fs.mkdirSync(runDir, { recursive: true });

const configPath = path.join(runDir, 'tauri.e2e.conf.json');
fs.writeFileSync(configPath, `${JSON.stringify({ identifier }, null, 2)}\n`);

const appDataDir = process.env.APPDATA ? path.join(process.env.APPDATA, identifier) : '';
const localAppDataDir = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, identifier) : '';
const realDbPath = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'com.readflow.app', 'readflow.db')
  : '';
const realDbBefore = realDbPath && fs.existsSync(realDbPath) ? fs.statSync(realDbPath) : null;

const env = {
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
  READFLOW_KEYRING_MEMORY: '1',
  READFLOW_E2E_IDENTIFIER: identifier,
};
if (target === 'e2e-phase10.mjs') {
  // 下载功能 E2E：把导入的书籍副本也放进隔离目录，避免写入真实 books 目录。
  env.READFLOW_BOOKS_DIR = path.join(runDir, 'books-root');
}
const cargoBin = process.env.USERPROFILE ? path.join(process.env.USERPROFILE, '.cargo', 'bin') : '';
if (cargoBin && fs.existsSync(cargoBin)) {
  env.PATH = `${cargoBin};${env.PATH ?? env.Path ?? ''}`;
}
const logPath = path.join(runDir, 'app.log');
const logStream = fs.createWriteStream(logPath, { flags: 'a' });
const pnpmCli = process.env.npm_execpath;
const usePnpmCli = Boolean(pnpmCli && fs.existsSync(pnpmCli));
const pnpmBinDir = usePnpmCli ? path.resolve(path.dirname(pnpmCli), '..', '..', '..') : '';
if (pnpmBinDir && fs.existsSync(pnpmBinDir)) {
  env.PATH = `${pnpmBinDir};${env.PATH ?? env.Path ?? ''}`;
}
const appCommand = usePnpmCli ? process.execPath : process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const appArgs = usePnpmCli
  ? [pnpmCli, 'tauri', 'dev', '--no-watch', '--config', configPath]
  : ['tauri', 'dev', '--no-watch', '--config', configPath];

console.log(`[e2e] 独立 identifier: ${identifier}`);
console.log(`[e2e] 隔离应用数据: ${appDataDir || '(unknown)'}`);
console.log(`[e2e] 启动开发版，日志: ${logPath}`);

const app = spawn(appCommand, appArgs, {
  cwd: ROOT,
  env,
  shell: !usePnpmCli && process.platform === 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stdout.pipe(logStream);
app.stderr.pipe(logStream);

let appError = null;
app.once('error', (err) => {
  appError = err;
});

async function waitForPage(timeoutMs = 180_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (appError) throw appError;
    if (app.exitCode !== null) throw new Error(`开发版提前退出，exit=${app.exitCode}`);
    try {
      const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) {
        const pages = await response.json();
        if (pages.some((page) => typeof page.url === 'string' && page.url.includes(`:${DEV_PORT}`))) {
          return;
        }
      }
    } catch {
      // dev server / webview not ready yet
    }
    await sleep(1000);
  }
  throw new Error(`等待开发窗口超时（${timeoutMs / 1000}s）`);
}

let exitCode = 1;
try {
  await waitForPage();
  console.log('[e2e] 开发窗口就绪，开始执行:', target);
  const test = spawn(process.execPath, [scriptPath, ...process.argv.slice(3)], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  exitCode = await new Promise((resolve, reject) => {
    test.once('error', reject);
    test.once('exit', (code) => resolve(code ?? 1));
  });
} catch (err) {
  console.error('[e2e] 启动或执行失败:', err instanceof Error ? err.message : String(err));
  console.error('[e2e] app.log 末尾:');
  tail(logPath);
  exitCode = 1;
} finally {
  killTree(app);
  killDevApp();
  logStream.end();
  await sleep(3000);
  removeDir(appDataDir);
  removeDir(localAppDataDir);
  if (realDbChanged()) {
    console.error('[e2e] 真实数据库发生变化，隔离失败；请检查 app.log 与 tauri 配置。');
    exitCode = 1;
  } else if (realDbBefore) {
    console.log('[e2e] 真实数据库未发生变化。');
  } else {
    console.log('[e2e] 未找到真实数据库，跳过隔离校验。');
  }
  console.log(`[e2e] 运行目录已保留: ${runDir}`);
  console.log('[e2e] 下次运行前确认端口已释放。');
}

process.exitCode = exitCode;