import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const OUT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'artifacts', 'phase3');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages())[0];
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.waitForTimeout(2000);

const info = await page.evaluate(() => ({
  url: location.href,
  devHook: Boolean(window.__readflowDev),
  cards: document.querySelectorAll('.book-card').length,
  rows: document.querySelectorAll('.book-row').length,
  version: document.querySelector('.foot-version')?.textContent?.trim() ?? '',
}));
check('生产版无 DEV hook', info.devHook === false, String(info.devHook));
check('生产版渲染 5 本书', info.cards + info.rows === 5, `cards=${info.cards} rows=${info.rows}`);
check('生产版版本标记 0.4.0 PDF', info.version === 'v0.4.0 · PDF', info.version);

const selector = info.cards ? '.book-card' : '.book-row';
await page.locator(selector, { hasText: 'ReadFlow PDF 多页样本' }).click();
await page.waitForTimeout(600);
check('生产版 PDF 详情显示开始阅读', (await page.locator('.detail-read-btn').count()) === 1);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await page.waitForTimeout(1200);

const footer = (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
check('生产版恢复末页 100%', footer.includes('第 8 / 8 页') && footer.includes('100%'), footer);
check('生产版 PDF 页槽 8 个', (await page.locator('.pdf-page').count()) === 8);
const canvasState = await page.evaluate(() => {
  const pageEl = [...document.querySelectorAll('.pdf-page')].find((el) => el.dataset.page === '8');
  const canvas = pageEl?.querySelector('canvas');
  const ctx = canvas?.getContext('2d');
  let dark = 0;
  if (canvas && ctx) {
    const data = ctx.getImageData(0, 0, Math.min(canvas.width, 500), Math.min(canvas.height, 500)).data;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 230) dark += 1;
  }
  return { dark, spans: pageEl?.querySelectorAll('.pdf-text-layer span').length ?? 0 };
});
check('生产版 PDF 画布已绘制', canvasState.dark > 300, `darkPixels=${canvasState.dark}`);
check('生产版 PDF 文本层可用', canvasState.spans > 0, `spans=${canvasState.spans}`);

await page.click('[aria-label="目录"]');
await page.waitForTimeout(500);
check('生产版 PDF 目录 8 项', (await page.locator('.reader-toc-item').count()) === 8);
await page.locator('.reader-toc-item', { hasText: '第一章' }).click();
await page.waitForTimeout(1200);
check('生产版目录跳转第一章', (await page.locator('.reader-footer-meta').innerText()).includes('第 1 / 8 页'));

const cMapStatus = await page.evaluate(async () => {
  const response = await fetch('/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap');
  return response.status;
});
check('生产版 PDF CMap 资源可访问', cMapStatus === 200, String(cMapStatus));

await page.screenshot({ path: path.join(OUT, '08-production.png') });
check('生产版 PDF 流程无控制台错误', errors.length === 0, errors.join(' | '));

fs.writeFileSync(path.join(OUT, 'prod-result.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
await browser.close();
if (failed) process.exitCode = 1;
