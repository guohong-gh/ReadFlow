import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const OUT = path.join(ROOT, 'artifacts', 'phase5');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('tauri.localhost'));
if (!page) throw new Error('生产页面未找到');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));
const wait = (ms = 600) => page.waitForTimeout(ms);
const waitReader = () =>
  page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
const bookSelector = async () => ((await page.locator('.book-card').count()) ? '.book-card' : '.book-row');
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');

await wait(1200);
const info = await page.evaluate(() => ({
  url: location.href,
  devHook: Boolean(window.__readflowDev),
  version: document.querySelector('.foot-version')?.textContent?.trim() ?? '',
  cards: document.querySelectorAll('.book-card').length,
  rows: document.querySelectorAll('.book-row').length,
}));
check('生产版地址为 tauri.localhost', info.url.startsWith('http://tauri.localhost/'), info.url);
check('生产版无 DEV hook', info.devHook === false, String(info.devHook));
check('生产版渲染 5 本书', info.cards + info.rows === 5, `cards=${info.cards} rows=${info.rows}`);
check('生产版版本为 v0.6.0 · 标注', info.version === 'v0.6.0 · 标注', info.version);
await page.screenshot({ path: path.join(OUT, 'prod-shelf.png') });

const selector = await bookSelector();
async function open(title) {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  }
  await page.locator(selector, { hasText: title }).first().click();
  await wait(450);
  check(`${title} 详情可开始阅读`, (await page.locator('.detail-read-btn').count()) === 1);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
}

// PDF
await open('ReadFlow PDF 多页样本');
await page.waitForSelector('.pdf-text-layer span', { timeout: 20000 });
await wait(1200);
const pdfFooter = await footer();
check('生产版 PDF 页脚含页码与百分比', pdfFooter.includes('页') && pdfFooter.includes('%'), pdfFooter);
check('生产版 PDF 页槽 8 个', (await page.locator('.pdf-page').count()) === 8);
check('生产版 PDF 文本层可用', (await page.locator('.pdf-text-layer span').count()) > 0);
check('生产版 PDF 标注入口存在', (await page.locator('.reader-tools button[aria-label="标注"]').count()) === 1);
await page.click('.reader-tools button[aria-label="标注"]');
await wait(350);
check('生产版 PDF 标注面板可打开', (await page.locator('.reader-notes-panel').count()) === 1);
check('生产版 PDF 标注面板空态', (await page.locator('.reader-notes-panel').innerText()).includes('还没有标注'));
await page.click('.reader-notes-panel [aria-label="关闭标注"]');
await wait(250);
await page.screenshot({ path: path.join(OUT, 'prod-pdf.png') });

// TXT：生产版真实生成并删除一条高亮
await open('ReadFlow TXT 样本');
check('生产版 TXT 打开文本阅读器', (await page.locator('.text-content').count()) === 1);
const selected = await page.evaluate(() => {
  const block = document.querySelector('.text-content p');
  const node = block?.firstChild;
  if (!block || !node) return '';
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(12, node.textContent?.length ?? 0));
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return sel?.toString() ?? '';
});
await wait(450);
check('生产版 TXT 划词工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, selected);
await page.click('.reader-color-dot.is-green');
await wait(650);
check('生产版 TXT 高亮写入并渲染', (await page.locator('.text-content mark.reader-hl').count()) === 1);
check('生产版 TXT 标注角标为 1', (await page.locator('.reader-count').innerText()) === '1');
const prodMark = page.locator('.text-content mark.reader-hl').first();
const prodMarkShadow = await prodMark.evaluate((el) => getComputedStyle(el).boxShadow);
check('生产版 TXT 高亮底部色带为 3px', prodMarkShadow.includes('3px'), prodMarkShadow);
await prodMark.hover();
await wait(350);
check('生产版 TXT 悬停标注出现浮层', (await page.locator('.reader-annotation-tip').count()) === 1);
check(
  '生产版悬停浮层显示原文',
  (await page.locator('.reader-annotation-tip').innerText()).includes(selected),
  (await page.locator('.reader-annotation-tip').innerText()).replace(/\n/g, ' | '),
);
await page.screenshot({ path: path.join(OUT, 'prod-txt-hover.png') });
await page.mouse.move(12, 420);
await wait(250);
await page.click('.reader-tools button[aria-label="标注"]');
await wait(350);
check('生产版 TXT 面板出现高亮', (await page.locator('.reader-notes-panel').innerText()).includes('高亮'));
await page.locator('.reader-annotation').first().locator('[aria-label="删除标注"]').click();
await wait(350);
await page.click('.modal-foot button:has-text("删除")');
await wait(600);
check('生产版 TXT 删除后高亮归零', (await page.locator('.text-content mark.reader-hl').count()) === 0);
await page.click('.reader-notes-panel [aria-label="关闭标注"]').catch(() => {});
await page.screenshot({ path: path.join(OUT, 'prod-txt.png') });

// Markdown
await open('ReadFlow Markdown 样本');
check('生产版 Markdown 打开渲染', (await page.locator('.markdown-content h1').count()) > 0);
check('生产版 Markdown 页脚含进度', (await footer()).includes('%'));

// EPUB
await open('ReadFlow 验证样书');
await wait(1100);
check('生产版 EPUB 渲染 iframe', (await page.locator('iframe').count()) === 1);
check('生产版 EPUB 标注入口存在', (await page.locator('.reader-tools button[aria-label="标注"]').count()) === 1);
await page.screenshot({ path: path.join(OUT, 'prod-epub.png') });
await page.click('[aria-label="返回书架"]');
await wait(900);

// Settings
await page.click('a.nav-item[href="/settings"]');
await wait(500);
const settingsText = await page.locator('.settings-view, main').first().innerText();
check('生产版设置页含备份与恢复', settingsText.includes('备份与恢复'), settingsText.slice(0, 200).replace(/\n/g, ' | '));
check('生产版备份导出按钮存在', (await page.locator('button:has-text("导出备份")').count()) === 1);
check('生产版恢复选择按钮存在', (await page.locator('button:has-text("选择备份")').count()) === 1);
check('生产版关于版本为 0.6.0', settingsText.includes('0.6.0'));
await page.screenshot({ path: path.join(OUT, 'prod-settings.png') });

check('生产版控制台无 error', errors.length === 0, errors.join(' | '));
const payload = {
  phase: 'phase5',
  mode: 'production',
  generatedAt: new Date().toISOString(),
  passed: results.filter((item) => item.ok).length,
  total: results.length,
  results,
  consoleErrors: errors,
};
fs.writeFileSync(path.join(OUT, 'prod-result.json'), JSON.stringify(payload, null, 2));
const failed = results.filter((item) => !item.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
await browser.close();
if (failed) process.exitCode = 1;
