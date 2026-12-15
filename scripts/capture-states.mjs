import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TD = path.join(ROOT, 'testdata');
const OUT = path.join(ROOT, 'artifacts', 'phase1');
const TXT = path.join(TD, 'ReadFlow TXT 样本.txt');
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no page');
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
await page.evaluate(() => window.__readflowDev.setWindowSize(1280, 860));
await page.waitForTimeout(900);

const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const wait = (ms = 700) => page.waitForTimeout(ms);

// 明亮主题
await page.click('a.nav-item[href="/settings"]');
await wait(500);
await page.click('.theme-option:has-text("明亮")');
await wait(500);
await page.click('a.nav-item[href="/"]');
await wait(700);

// 文件缺失视图
fs.renameSync(TXT, `${TXT}.bak`);
await page.evaluate(() => window.__readflowDev.refresh());
await wait(1000);
await shot('11-missing-file');
fs.renameSync(`${TXT}.bak`, TXT);
await page.evaluate(() => window.__readflowDev.refresh());
await wait(700);

// 搜索空结果
await page.fill('.search-box input', 'zzzz-no-match');
await wait(500);
await shot('12-search-empty');
await page.fill('.search-box input', '');
await wait(500);

// 分类视图
await page.click('.category-item:has-text("技术")');
await wait(700);
const categoryTitle = await page.locator('.page-title').innerText();
console.log('category page title:', categoryTitle);
await shot('13-category-view');

// 最近阅读
await page.click('a.nav-item[href="/recent"]');
await wait(600);
await shot('14-recent-empty');

// 阅读笔记
await page.click('a.nav-item[href="/notes"]');
await wait(600);
await shot('15-notes-placeholder');

// 设置底部
await page.click('a.nav-item[href="/settings"]');
await wait(500);
await page.evaluate(() => {
  const content = document.querySelector('.content');
  if (content) content.scrollTop = content.scrollHeight;
});
await wait(600);
await shot('16-settings-bottom');

// 回到书架并保持明亮
await page.click('a.nav-item[href="/"]');
await wait(700);
await shot('21-final-light');

// 最终详情
await page.click('.book-card:first-child');
await wait(700);
await shot('22-final-detail');
await page.click('button[aria-label="关闭详情"]');

console.log('console errors:', errors.length ? errors : 'none');
await browser.close();
process.exitCode = errors.length ? 1 : 0;
