import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const OUT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'artifacts', 'phase2');

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages())[0];
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.waitForTimeout(2500);

const info = await page.evaluate(() => ({
  url: location.href,
  devHook: Boolean(window.__readflowDev),
  cards: document.querySelectorAll('.book-card').length,
  rows: document.querySelectorAll('.book-row').length,
  version: document.querySelector('.foot-version')?.textContent?.trim(),
}));
console.log(JSON.stringify(info, null, 2));
const assert = (name, ok, detail = '') => console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);

assert('生产版无 DEV hook', info.devHook === false, String(info.devHook));
assert('生产版渲染 4 本书', info.cards + info.rows === 4, `cards=${info.cards} rows=${info.rows}`);
assert('生产版版本标记', info.version === 'v0.3.0 · 阶段 2', info.version ?? 'missing');

const selector = info.cards ? '.book-card' : '.book-row';
await page.locator(selector, { hasText: 'ReadFlow 验证样书' }).click();
await page.waitForTimeout(600);
const readButton = page.locator('.detail-read-btn');
assert('生产版详情显示开始阅读', (await readButton.count()) === 1);
await readButton.click();
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await page.waitForTimeout(1000);

const footer = (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
assert('生产版恢复第三章', footer.includes('第三章'), footer);
const frames = page.frames().filter((f) => f.url().startsWith('blob:'));
const frame = frames[frames.length - 1];
assert('生产版 iframe 正文', Boolean(frame), frame?.url() ?? 'no frame');
if (frame) {
  const text = await frame.locator('body').innerText();
  assert('生产版正文内容', text.includes('第三章 未来的想象'));
  assert('生产版 CSP 已注入', (await frame.locator('meta[data-readflow-csp]').count()) === 1);
  assert('生产版 EPUB 无脚本', (await frame.locator('script').count()) === 0);
}
await page.screenshot({ path: path.join(OUT, '08-production.png') });
assert('生产版阅读流程无控制台错误', errors.length === 0, errors.join(' | '));
await browser.close();
process.exitCode = errors.length || info.devHook || info.cards + info.rows !== 4 ? 1 : 0;
