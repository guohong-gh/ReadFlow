import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase5');
const DATA = path.join(process.env.APPDATA, 'com.readflow.app');
const BACKUP = path.join(OUT, 'backup-runs', 'ReadFlow 备份 2026-12-14 12-20-13');
const mode = process.argv[2] ?? 'verify';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('tauri.localhost'));
if (!page) throw new Error('生产页面未找到');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));
await page.waitForTimeout(1200);
const wait = (ms = 600) => page.waitForTimeout(ms);
const invoke = (command, args = {}) =>
  page.evaluate(
    async ({ command: name, args: payload }) => window.__TAURI_INTERNALS__.invoke(name, payload),
    { command, args },
  );
const theme = () => page.evaluate(() => document.documentElement.dataset.theme ?? '');

if (mode === 'prepare') {
  check('恢复前页面为生产版', page.url().startsWith('http://tauri.localhost/'));
  check('恢复前生产版无 DEV hook', (await page.evaluate(() => Boolean(window.__readflowDev))) === false);
  check('恢复前主题为暗色', (await theme()) === 'dark', await theme());
  check('备份目录存在', fs.existsSync(BACKUP), BACKUP);
  const info = await invoke('backup_restore_prepare', { dir: BACKUP.replace(/\\/g, '\\') });
  check('准备恢复返回备份信息', info?.bookCount === 5 && info?.annotationCount === 1, JSON.stringify(info));
  const pending = await invoke('backup_has_pending_restore');
  check('恢复标记已写入', pending === true, String(pending));
  fs.writeFileSync(
    path.join(OUT, 'restore-prepare.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), mode, results, backup: BACKUP, info, pending }, null, 2),
  );
} else {
  check('恢复后页面为生产版', page.url().startsWith('http://tauri.localhost/'));
  check('恢复后生产版无 DEV hook', (await page.evaluate(() => Boolean(window.__readflowDev))) === false);
  check('恢复后主题回到备份中的浅色', (await theme()) === 'light', await theme());
  const pending = await invoke('backup_has_pending_restore');
  check('启动后恢复标记已清除', pending === false, String(pending));
  const result = await invoke('backup_take_restore_result');
  check('恢复结果 ok', result?.ok === true, JSON.stringify(result));
  check('恢复结果来源为所选备份', String(result?.sourceDir ?? '').includes('ReadFlow 备份'), String(result?.sourceDir));
  check('恢复前安全副本存在', fs.existsSync(result?.safetyBackup ?? ''), String(result?.safetyBackup));
  const settings = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
  check('设置文件主题已恢复为 light', settings.theme === 'light', JSON.stringify(settings));
  check('书架仍为 5 本', (await page.locator('.book-card, .book-row').count()) === 5);

  // 打开 Markdown，验证备份中的那条紫色高亮（跨 strong 两段 mark）已回来。
  await page.locator('.book-card, .book-row', { hasText: 'ReadFlow Markdown 样本' }).first().click();
  await wait(450);
  await page.click('.detail-read-btn');
  await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
  await wait(900);
  check('恢复后 Markdown 高亮仍在', (await page.locator('.text-content p mark.reader-hl').count()) === 2);
  check('恢复后标注角标为 1', (await page.locator('.reader-count').innerText()) === '1');
  await page.locator('.reader-tools button[aria-label="标注"]').click();
  await wait(350);
  check('恢复后标注面板显示高亮', (await page.locator('.reader-notes-panel').innerText()).includes('高亮'));
  await page.screenshot({ path: path.join(OUT, 'restored-md.png') });

  check('恢复流程控制台无 error', errors.length === 0, errors.join(' | '));
  fs.writeFileSync(
    path.join(OUT, 'restore-result.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), mode, results, backup: BACKUP, restoreResult: result }, null, 2),
  );
}

const failed = results.filter((item) => !item.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
await browser.close();
if (failed) process.exitCode = 1;
