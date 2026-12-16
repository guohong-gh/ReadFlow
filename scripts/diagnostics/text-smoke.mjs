import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no dev page');
const wait = (ms = 700) => page.waitForTimeout(ms);
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
const books = await page.evaluate(() => window.__readflowDev.list());
const samples = [
  path.join(ROOT, 'testdata/ReadFlow TXT 阅读样本.txt'),
  path.join(ROOT, 'testdata/ReadFlow TXT GBK 样本.txt'),
  path.join(ROOT, 'testdata/ReadFlow Markdown 阅读样本.md'),
];
for (const sample of samples) {
  const title = path.basename(sample).replace(/\.[^.]+$/, '');
  if (!books.find((b) => b.title === title)) {
    const result = await page.evaluate((file) => window.__readflowDev.importPaths([file]), sample);
    console.log('import', title, JSON.stringify(result));
  }
}
await page.waitForTimeout(800);
const all = await page.evaluate(() => window.__readflowDev.list());
console.log('books', all.map((b) => `${b.title}:${b.format}`).join(' | '));

async function open(title) {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait();
  }
  const card = page.locator('.book-card', { hasText: title });
  if (!(await card.count())) throw new Error(`card missing: ${title}`);
  await card.first().click();
  await wait(400);
  await page.click('.detail-read-btn');
  await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
  await wait(900);
}

for (const title of ['ReadFlow TXT 阅读样本', 'ReadFlow TXT GBK 样本', 'ReadFlow Markdown 阅读样本']) {
  await open(title);
  console.log(`\n== ${title} ==`);
  console.log('url', page.url());
  console.log('footer', await footer());
  console.log('toc', await page.locator('.reader-toc-item').count());
  console.log('text', (await page.locator('.text-content').innerText()).slice(0, 80).replace(/\n/g, ' / '));
  console.log('scroll', await page.locator('.text-scroll').evaluate((el) => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight })));
  await page.click('.reader-nav-btn:has-text("下一页")');
  await wait(500);
  console.log('after next', await footer());
  await page.click('[aria-label="目录"]');
  await wait(300);
  console.log('toc items', await page.locator('.reader-toc-item').allInnerTexts());
  await page.click('[aria-label="关闭目录"]');
  await wait(300);
}
await browser.close();
