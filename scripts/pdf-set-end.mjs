import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const wait = (ms) => page.waitForTimeout(ms);
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
const books = await page.evaluate(() => window.__readflowDev.list());
const pdf = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
if (page.url().includes('/read/')) {
  await page.click('[aria-label="返回书架"]');
  await wait(900);
}
await page.click(`.book-card:has-text("${pdf.title}")`);
await wait(500);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await wait(1200);
for (let i = 0; i < 12; i += 1) {
  const disabled = await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled();
  if (disabled) break;
  await page.click('.reader-nav-btn:has-text("下一页")');
  await wait(1000);
}
console.log('footer', (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' '));
await page.click('[aria-label="返回书架"]');
await wait(1000);
const saved = await page.evaluate((id) => window.__readflowDev.progress(id), pdf.id);
console.log('saved', JSON.stringify(saved));
await browser.close();
