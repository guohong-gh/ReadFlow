import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e}`));
const wait = (ms) => page.waitForTimeout(ms);
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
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
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await wait(1600);
const info = await page.evaluate(() => {
  const layers = [...document.querySelectorAll('.pdf-text-layer')];
  return layers.map((layer) => ({ spans: layer.querySelectorAll('span').length, text: layer.textContent.slice(0, 50) })).slice(0, 4);
});
console.log('layers', JSON.stringify(info));
const sel = await page.evaluate(() => {
  const layer = [...document.querySelectorAll('.pdf-text-layer')].find((l) => l.querySelector('span'));
  if (!layer) return null;
  const span = layer.querySelector('span');
  const r = span.getBoundingClientRect();
  return { text: span.textContent, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
});
console.log('sel', sel);
if (sel) {
  await page.mouse.move(sel.rect.x + 2, sel.rect.y + sel.rect.h / 2);
  await page.mouse.down();
  await page.mouse.move(sel.rect.x + sel.rect.w - 2, sel.rect.y + sel.rect.h / 2, { steps: 8 });
  await page.mouse.up();
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  console.log('selected', JSON.stringify(selected));
}
await page.click('.reader-nav-btn:has-text("下一页")');
await wait(1200);
console.log('p2', await footer());
await page.click('.reader-nav-btn:has-text("下一页")');
await wait(1200);
console.log('p3', await footer());
await page.click('.reader-nav-btn:has-text("下一页")');
await wait(1200);
console.log('p4', await footer());
console.log('errors', errors);
await browser.close();
