import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase7-regression');
const SHOTS = path.join(OUT, 'prod');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((context) => context.pages()).find((item) => item.url().includes('tauri.localhost'));
if (!page) throw new Error('生产页面未找到');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));
const wait = (ms = 600) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const waitReader = () => page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
const bookSelector = async () => ((await page.locator('.book-card').count()) ? '.book-card' : '.book-row');

async function shelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  }
  if (!page.url().endsWith('/') && !page.url().includes('/?')) {
    await page.click('a.nav-item[href="/"]');
    await wait(700);
  }
}
async function open(title) {
  await shelf();
  await page.locator(await bookSelector(), { hasText: title }).first().click();
  await wait(450);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
}
async function selectText(selector = '.text-content p') {
  return page.evaluate((target) => {
    const block = document.querySelector(target);
    const node = block?.firstChild;
    if (!block || !node) return '';
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(12, node.textContent?.length ?? 0));
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    return selection?.toString() ?? '';
  }, selector);
}

await wait(1200);
await shelf();
await wait(700);
const info = await page.evaluate(() => ({
  version: document.querySelector('.foot-version')?.textContent?.trim() ?? '',
  cards: document.querySelectorAll('.book-card').length + document.querySelectorAll('.book-row').length,
  devHook: Boolean(window.__readflowDev),
}));
check('0.8.0 生产版书架 5 本', info.cards === 5, String(info.cards));
check('0.8.0 生产版无 DEV hook', info.devHook === false);
check('0.8.0 生产版版本标记', info.version === 'v0.8.0 · 笔记', info.version);

// PDF
await open('ReadFlow PDF 多页样本');
await page.waitForSelector('.pdf-text-layer span', { timeout: 20000 });
await wait(900);
check('PDF 页槽 8 个', (await page.locator('.pdf-page').count()) === 8);
check('PDF 文本层可用', (await page.locator('.pdf-text-layer span').count()) > 0);
check('PDF 页脚含页码与百分比', (await footer()).includes('页') && (await footer()).includes('%'));
await page.click('.reader-tools button[aria-label="标注"]');
await wait(350);
check('PDF 标注面板可打开', (await page.locator('.reader-notes-panel').count()) === 1);
check('PDF 标注面板空态', (await page.locator('.reader-notes-panel').innerText()).includes('还没有标注'));
await page.click('.reader-notes-panel [aria-label="关闭标注"]');
await wait(250);
await shot('10-reg-pdf');

// TXT 真实标注
await open('ReadFlow TXT 样本');
check('TXT 打开文本阅读器', (await page.locator('.text-content').count()) === 1);
const selected = await selectText();
await wait(450);
check('TXT 划词工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, selected);
await page.click('.reader-color-dot.is-green');
await wait(650);
check('TXT 高亮写入并渲染', (await page.locator('.text-content mark.reader-hl').count()) === 1);
check('TXT 标注角标为 1', (await page.locator('.reader-count').innerText()) === '1');
const mark = page.locator('.text-content mark.reader-hl').first();
const shadow = await mark.evaluate((el) => getComputedStyle(el).boxShadow);
check('TXT 高亮底部色带 3px', shadow.includes('3px'), shadow);
await mark.hover();
await wait(350);
check('TXT 悬停出现标注浮层', (await page.locator('.reader-annotation-tip').count()) === 1);
check('TXT 悬停浮层含原文', (await page.locator('.reader-annotation-tip').innerText()).includes(selected));
await shot('11-reg-txt-hover');
await page.mouse.move(12, 420);
await wait(250);
await page.click('.reader-tools button[aria-label="标注"]');
await wait(350);
check('TXT 标注面板出现高亮', (await page.locator('.reader-notes-panel').innerText()).includes('高亮'));
await page.locator('.reader-annotation').first().locator('[aria-label="删除标注"]').click();
await wait(350);
await page.click('.modal-foot button:has-text("删除")');
await wait(600);
check('TXT 删除后高亮归零', (await page.locator('.text-content mark.reader-hl').count()) === 0);
await page.click('.reader-notes-panel [aria-label="关闭标注"]').catch(() => {});
await shot('12-reg-txt');

// EPUB
await open('ReadFlow 验证样书');
await wait(1000);
check('EPUB 渲染 iframe', (await page.locator('iframe').count()) === 1);
check('EPUB 标注入口存在', (await page.locator('.reader-tools button[aria-label="标注"]').count()) === 1);
await shot('13-reg-epub');

// Markdown
await open('ReadFlow Markdown 样本');
check('Markdown 打开渲染', (await page.locator('.markdown-content h1').count()) > 0);
check('Markdown 页脚含进度', (await footer()).includes('%'));

// Settings
await shelf();
await page.click('a.nav-item[href="/settings"]');
await wait(500);
const settingsText = await page.locator('.settings-view, main').first().innerText();
check('设置页含备份与恢复', settingsText.includes('备份与恢复'));
check('备份导出按钮存在', (await page.locator('button:has-text("导出备份")').count()) === 1);
check('恢复选择按钮存在', (await page.locator('button:has-text("选择备份")').count()) === 1);
check('设置页关于版本 0.8.0', settingsText.includes('0.8.0'));
await shot('14-reg-settings');

check('生产版控制台零 error', errors.length === 0, errors.slice(0, 5).join(' | '));

fs.writeFileSync(
  path.join(OUT, 'prod-notes-regression.json'),
  JSON.stringify({ total: results.length, passed: results.filter((item) => item.ok).length, results, errors }, null, 2),
);
console.log(`\nTOTAL ${results.length} PASS ${results.filter((item) => item.ok).length} FAIL ${results.filter((item) => !item.ok).length}`);
await browser.close();
process.exit(results.some((item) => !item.ok) ? 1 : 0);

