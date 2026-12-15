import { chromium } from 'playwright';

const TXT = 'bd96bd14-20d2-4b79-aed0-8592fd701377';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('localhost:1420'));
await page.goto('http://localhost:1420/');
await page.waitForTimeout(600);
const note = await page.evaluate(async (bookId) => {
  return window.__readflowDev.createNote({
    bookId,
    bookTitle: 'ReadFlow TXT 样本',
    title: '跳转压力测试',
    contentMd: '跳到后文。',
    chapterTitle: '第五章 判断与选择',
    locator: { v: 1, format: 'txt', charOffset: 5000, chapterTitle: '第五章 判断与选择' },
  });
}, TXT);
console.log('created', note.id);
await page.goto(`http://localhost:1420/read/${TXT}?note=${note.id}`);
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await page.waitForTimeout(1500);
console.log('footer', (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' | '));
console.log('toast', await page.locator('.toast').innerText().catch(() => 'none'));
console.log('progress', await page.evaluate((id) => window.__readflowDev.progress(id), TXT));
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase7/note-jump-late.png' });
await browser.close();
