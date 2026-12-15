import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const OUT = 'F:/vibeCoding/ReadFlow/artifacts/phase6';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no page');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));
const dev = (fn, ...args) => page.evaluate(fn, ...args);
const wait = (ms = 500) => page.waitForTimeout(ms);
const waitReader = () => page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });

async function shelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(1000);
  } else {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(400);
  }
}
async function openBook(book) {
  await shelf();
  await dev((id) => window.__readflowDev.resetProgress(id), book.id);
  await dev((id) => window.__readflowDev.clearAiConversations(id), book.id);
  await page.locator('.book-card, .book-row', { hasText: book.title }).first().click();
  await wait(400);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
}

const books = await dev(() => window.__readflowDev.list());
const epub = books.find((b) => b.format === 'epub');
const pdf = books.find((b) => b.format === 'pdf' && b.title.includes('多页'));
if (!epub || !pdf) throw new Error('books missing');

await openBook(epub);
const epubSelected = await dev(() => {
  const iframe = document.querySelector('iframe');
  const doc = iframe?.contentDocument;
  const win = iframe?.contentWindow;
  const block = doc?.querySelector('h1, p');
  const node = block?.firstChild;
  if (!doc || !win || !block || !node) return '';
  const range = doc.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(18, node.textContent?.length ?? 0));
  const selection = win.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  doc.dispatchEvent(new Event('selectionchange'));
  return selection?.toString() ?? '';
});
await wait(800);
console.log('epub selected', epubSelected.trim());
console.log('epub toolbar', await page.locator('.reader-selection-menu').count());
await page.locator('.reader-selection-menu button', { hasText: '翻译' }).click();
await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant').length >= 1, null, { timeout: 15000 });
await wait(700);
console.log('epub panel', (await page.locator('.reader-ai-panel').innerText()).slice(0, 450));
console.log('epub assistant', await page.locator('.reader-ai-msg.assistant').innerText());
await page.screenshot({ path: path.join(OUT, 'ai-epub-translate.png') });
await page.click('.reader-ai-head [aria-label="关闭 AI 面板"]');
await wait(700);

await openBook(pdf);
await page.waitForSelector('.pdf-text-layer span', { timeout: 15000 });
await wait(1000);
const pdfSelected = await dev(() => {
  const span = document.querySelector('.pdf-text-layer span');
  const node = span?.firstChild;
  if (!span || !node) return '';
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(14, node.textContent?.length ?? 0));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.querySelector('.pdf-scroll')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return selection?.toString() ?? '';
});
await wait(700);
console.log('pdf selected', pdfSelected);
console.log('pdf toolbar', await page.locator('.reader-selection-menu').count());
await page.locator('.reader-selection-menu button', { hasText: '提问' }).click();
await wait(700);
console.log('pdf panel', await page.locator('.reader-ai-panel').count(), 'empty msgs', await page.locator('.reader-ai-msg').count());
const input = page.locator('.reader-ai-input');
await input.fill('这段文字讲了什么？');
await input.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant').length >= 1, null, { timeout: 15000 });
await wait(700);
console.log('pdf panel text', (await page.locator('.reader-ai-panel').innerText()).slice(0, 450));
await page.screenshot({ path: path.join(OUT, 'ai-pdf-ask.png') });
const convs = await dev((id) => window.__readflowDev.aiConversations(id), pdf.id);
if (convs[0]) {
  const msgs = await dev((id) => window.__readflowDev.aiMessages(id), convs[0].id);
  console.log('pdf user content', msgs.find((m) => m.role === 'user')?.content.slice(0, 400));
  console.log('pdf context', msgs.find((m) => m.role === 'user')?.contextJson);
}
console.log('errors', errors);
await browser.close();
