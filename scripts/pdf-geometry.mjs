import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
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
await wait(500);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await wait(1800);
const geometry = await page.evaluate(() => {
  const pageEl = document.querySelector('.pdf-page');
  const layer = pageEl?.querySelector('.pdf-text-layer');
  const span = layer?.querySelector('span');
  const b = (el) => el ? el.getBoundingClientRect().toJSON() : null;
  return {
    viewport: b(document.querySelector('.reader-viewport')),
    scroll: b(document.querySelector('.pdf-scroll')),
    page: b(pageEl),
    layer: b(layer),
    span: b(span),
    spanStyle: span?.getAttribute('style'),
    layerStyle: layer?.getAttribute('style'),
    layerComputed: layer ? { width: getComputedStyle(layer).width, left: getComputedStyle(layer).left, transform: getComputedStyle(layer).transform, fontSize: getComputedStyle(span).fontSize } : null,
  };
});
console.log(JSON.stringify(geometry, null, 2));
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase3/02-geometry.png' });
await browser.close();
