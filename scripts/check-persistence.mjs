import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'artifacts', 'phase1');

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no page');
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
await page.waitForTimeout(1200);

const books = await page.evaluate(() => window.__readflowDev.list());
const categories = await page.evaluate(() => window.__readflowDev.categories());
const epub = books.find((b) => b.format === 'epub');
const md = books.find((b) => b.format === 'markdown');
const pdf = books.find((b) => b.format === 'pdf');
const checks = [
  ['重启后书籍记录保留 4 本', books.length === 4, books.length],
  ['重启后阅读状态保留', epub?.status === 'reading', epub?.status],
  ['重启后收藏状态保留', epub?.favorite === true, epub?.favorite],
  ['重启后分类保留', categories.length === 1 && md?.categoryId === categories[0].id, `${categories.length}/${md?.categoryId}`],
  ['重启后封面路径保留', Boolean(epub?.coverPath) && Boolean(pdf?.coverPath), `${Boolean(epub?.coverPath)}/${Boolean(pdf?.coverPath)}`],
];
for (const [name, ok, detail] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  — ${detail}`);

const grid = await page.evaluate(() => ({
  cards: document.querySelectorAll('.book-card').length,
  covers: Array.from(document.querySelectorAll('.cover-img')).map((img) => ({ complete: img.complete, w: img.naturalWidth })),
  firstPlaceholder: Boolean(document.querySelector('.ph-book-icon')),
}));
console.log('grid:', JSON.stringify(grid));
await page.screenshot({ path: path.join(OUT, '09-restart-grid.png') });

await page.click('a.nav-item[href="/settings"]');
await page.waitForTimeout(700);
await page.click('.theme-option:has-text("暗色")');
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, '10-settings-dark-final.png') });

console.log('console errors:', errors.length ? errors : 'none');
await browser.close();
process.exitCode = checks.some(([, ok]) => !ok) || errors.length ? 1 : 0;
