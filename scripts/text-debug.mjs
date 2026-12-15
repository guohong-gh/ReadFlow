import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no page');
const wait = (ms = 700) => page.waitForTimeout(ms);
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
let books = await page.evaluate(() => window.__readflowDev.list());
const title = 'ReadFlow TXT 阅读样本';
let book = books.find((b) => b.title === title);
if (!book) {
  await page.evaluate((file) => window.__readflowDev.importPaths([file]), path.join(ROOT, 'testdata', 'ReadFlow TXT 阅读样本.txt'));
  await wait(800);
  books = await page.evaluate(() => window.__readflowDev.list());
  book = books.find((b) => b.title === title);
}
await page.evaluate((id) => window.__readflowDev.resetProgress(id), book.id);
if (page.url().includes('/read/')) {
  await page.click('[aria-label="返回书架"]');
  await wait(800);
}
await page.click(`.book-card:has-text("${title}")`);
await wait(400);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await wait(700);
await page.click('[aria-label="目录"]');
await wait(300);
await page.locator('.reader-toc-item', { hasText: '第十章 结尾' }).click();
await wait(800);
console.log('footer', await footer());
console.log('scroll', await page.locator('.text-scroll').evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight, height: el.scrollHeight, client: el.clientHeight, spacer: el.querySelector('.text-end-spacer')?.style.height ?? 'none' })));
console.log('next disabled', await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled());
console.log('next attr', await page.locator('.reader-nav-btn:has-text("下一页")').evaluate((el) => ({ disabled: el.hasAttribute('disabled'), cls: el.className, text: el.textContent })));
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase4/debug-txt-last.png' });
