import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase8');
const SHOTS = path.join(OUT, 'e2e');
const TESTDATA = path.join(ROOT, 'testdata');
const EXTS = ['.epub', '.pdf', '.txt', '.md', '.markdown'];
const SAMPLE_FILES = fs
  .readdirSync(TESTDATA)
  .filter((name) => name.startsWith('ReadFlow ') && EXTS.some((ext) => name.toLowerCase().endsWith(ext)))
  .sort();

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((context) => context.pages()).find((item) => item.url().includes('1420'));
if (!page) throw new Error('ReadFlow 开发页面未找到');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));

const dev = (fn, ...args) => page.evaluate(fn, ...args);
const waitReader = () => page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 45000 });
const waitShelf = () => page.waitForFunction(() => location.pathname === '/', null, { timeout: 15000 });

async function backToShelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await waitShelf();
    await page.waitForTimeout(700);
  }
}

function normalize(filePath) {
  return path.resolve(filePath).toLowerCase();
}

const originals = await dev(() => window.__readflowDev.list());
const originalIds = originals.map((book) => book.id);
const originalPaths = new Set(originals.map((book) => normalize(book.filePath)));

const samplePaths = SAMPLE_FILES.map((name) => path.join(TESTDATA, name));
const summary = await dev((paths) => window.__readflowDev.importPaths(paths), samplePaths);
const afterImport = await dev(() => window.__readflowDev.list());
const byPath = new Map(afterImport.map((book) => [normalize(book.filePath), book]));

check('测试样本目录包含四格式 20 个文件', SAMPLE_FILES.length === 20, `${SAMPLE_FILES.length} 个`);
check('全部 20 个样本在书架中可用', samplePaths.every((file) => byPath.has(normalize(file))), `书架 ${afterImport.length} 本`);
check('导入摘要符合预期（15 新增 + 5 已存在）', summary.imported === 15 && summary.duplicates === 5 && summary.failed === 0, JSON.stringify({ imported: summary.imported, duplicates: summary.duplicates, failed: summary.failed }));

const expectedFormats = {
  '.epub': 'epub',
  '.pdf': 'pdf',
  '.txt': 'txt',
  '.md': 'markdown',
  '.markdown': 'markdown',
};

for (const name of SAMPLE_FILES) {
  const fullPath = path.join(TESTDATA, name);
  const book = byPath.get(normalize(fullPath));
  const format = expectedFormats[path.extname(name).toLowerCase()];
  if (!book) {
    check(`样本可打开：${name}`, false, '书架找不到记录');
    continue;
  }
  try {
    if (page.url().includes('/read/')) await backToShelf();
    else if (!page.url().endsWith('/')) {
      await page.click('a.nav-item[href="/"]');
      await page.waitForTimeout(600);
    }
    const card = page.locator('.book-card', { hasText: book.title }).first();
    await card.waitFor({ timeout: 15000 });
    await card.scrollIntoViewIfNeeded();
    await card.click();
    await page.locator('.detail-read-btn').click();
    await waitReader();
    if (format === 'pdf') await page.locator('.pdf-page canvas').first().waitFor({ timeout: 30000 });
    if (format === 'epub') await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 30000 });
    if (format === 'txt') await page.locator('.txt-content').waitFor({ timeout: 10000 });
    if (format === 'markdown') await page.locator('.markdown-content').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    const readerTitle = (await page.locator('.reader-title strong').innerText()).trim();
    const contentLength = await page.evaluate(() => {
      const el = document.querySelector('.txt-content, .markdown-content');
      return el ? el.innerText.trim().length : 0;
    });
    const ok = readerTitle.includes(book.title) && (format === 'pdf' || format === 'epub' || contentLength > 0);
    check(`样本可打开：${name}`, ok, `${format} · ${readerTitle}${contentLength ? ` · ${contentLength} 字` : ''}`);
  } catch (err) {
    check(`样本可打开：${name}`, false, String(err).slice(0, 160));
  }
}

await backToShelf();
const shelfCount = (await dev(() => window.__readflowDev.list())).length;
check('全部样本可打开后书架为 20 本', shelfCount === 20, `${shelfCount} 本`);
await page.screenshot({ path: path.join(SHOTS, '09-all-20-samples.png'), fullPage: true });

for (const book of await dev(() => window.__readflowDev.list())) {
  if (!originalIds.includes(book.id)) {
    await dev((id) => window.__readflowDev.remove(id), book.id).catch(() => {});
  }
}
await sleep(800);
const restored = await dev(() => window.__readflowDev.list());
check('清理后恢复为原 5 本基线', restored.length === 5 && restored.every((book) => originalIds.includes(book.id)), `${restored.length} 本`);
check('全样本检查控制台零 error', errors.filter((msg) => !msg.includes('favicon.ico')).length === 0, errors.slice(0, 5).join(' | '));

const payload = {
  generatedAt: new Date().toISOString(),
  total: results.length,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length,
  samples: SAMPLE_FILES,
  consoleErrors: errors,
  results,
};
fs.writeFileSync(path.join(OUT, 'samples-coverage.json'), JSON.stringify(payload, null, 2));
console.log(`\nSAMPLES ${payload.passed}/${payload.total}`);
if (payload.passed !== payload.total) process.exitCode = 1;
await browser.close().catch(() => {});
