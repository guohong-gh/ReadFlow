import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const wait = (ms) => page.waitForTimeout(ms);
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
const books = await page.evaluate(() => window.__readflowDev.list());
const pdf = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
for (let i = 0; i < 10; i += 1) {
  const disabled = await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled();
  if (disabled) break;
  await page.click('.reader-nav-btn:has-text("下一页")');
  await wait(1100);
}
console.log('end', await footer());
console.log('next disabled', await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled());
console.log('prev disabled', await page.locator('.reader-nav-btn:has-text("上一页")').isDisabled());
const saved = await page.evaluate((id) => window.__readflowDev.progress(id), pdf.id);
console.log('saved', JSON.stringify(saved));
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase3/03-last-page.png' });
await browser.close();
