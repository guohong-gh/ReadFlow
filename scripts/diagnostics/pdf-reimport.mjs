import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const wait = (ms) => page.waitForTimeout(ms);
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
if (page.url().includes('/read/')) {
  await page.click('[aria-label="返回书架"]');
  await wait(1000);
}
let books = await page.evaluate(() => window.__readflowDev.list());
const existing = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
if (existing) {
  await page.evaluate((id) => window.__readflowDev.remove(id), existing.id);
  await wait(500);
}
const result = await page.evaluate(() => window.__readflowDev.importPaths(['F:\\vibeCoding\\ReadFlow\\testdata\\ReadFlow PDF 多页样本.pdf']));
console.log(JSON.stringify(result));
books = await page.evaluate(() => window.__readflowDev.list());
const fresh = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
console.log(JSON.stringify(fresh));
await browser.close();
