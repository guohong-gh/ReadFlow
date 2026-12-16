import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e}`));

const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
const wait = (ms) => page.waitForTimeout(ms);

await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
if (page.url().includes('/read/')) {
  await page.click('[aria-label="返回书架"]');
  await wait(900);
}
const books = await page.evaluate(() => window.__readflowDev.list());
const pdf = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
await page.evaluate((id) => window.__readflowDev.resetProgress(id), pdf.id);
await page.click(`.book-card:has-text("${pdf.title}")`);
await wait(600);
console.log('detail button', await page.locator('.detail-read-btn').count());
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await wait(1200);
console.log('initial', await footer());

await page.click('[aria-label="目录"]');
await wait(500);
console.log('toc count', await page.locator('.reader-toc-item').count());
console.log('toc labels', (await page.locator('.reader-toc-item').allInnerTexts()).join(' | '));
console.log('active', await page.locator('.reader-toc-item.active').allInnerTexts());
await page.locator('.reader-toc-item', { hasText: '第四章' }).click();
await wait(1500);
console.log('after toc', await footer());
console.log('toc closed', await page.locator('.reader-toc-panel').count());

await page.click('.reader-nav-btn:has-text("上一页")');
await wait(1200);
console.log('prev', await footer());
await page.click('.reader-nav-btn:has-text("下一页")');
await wait(1200);
console.log('next', await footer());

await page.click('[aria-label="显示设置"]');
await wait(400);
console.log('zoom value', await page.locator('.reader-stepper-value').innerText());
console.log('font section', await page.locator('.reader-setting-head:has-text("字号")').count());
const before = await page.locator('.pdf-page').first().boundingBox();
await page.click('[aria-label="放大"]');
await wait(1200);
const after = await page.locator('.pdf-page').first().boundingBox();
console.log('zoom boxes', before, after);
await page.click('.reader-fit-btn');
await wait(1200);
console.log('fit zoom', await page.locator('.reader-stepper-value').innerText());
const fit = await page.locator('.pdf-page').first().boundingBox();
console.log('fit box', fit);

const selection = await page.evaluate(() => {
  const layer = document.querySelector('.pdf-text-layer');
  const span = layer?.querySelector('span');
  if (!span) return null;
  const r = span.getBoundingClientRect();
  return { text: span.textContent, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
});
console.log('selection span', selection);

await page.click('[aria-label="关闭显示设置"]');
await page.click('[aria-label="返回书架"]');
await wait(900);
const saved = await page.evaluate((id) => window.__readflowDev.progress(id), pdf.id);
console.log('saved', JSON.stringify(saved));
console.log('errors', errors);
await browser.close();
