import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const OUT = 'F:/vibeCoding/ReadFlow/artifacts/phase6';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no page');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));

await page.goto('http://localhost:1420/');
await page.waitForTimeout(900);
const books = await page.evaluate(() => window.__readflowDev.list());
console.log('books', books.map((b) => `${b.title}|${b.format}|${b.id}`));
const target = books.find((b) => b.format === 'txt' && b.title.includes('TXT 样本'));
if (!target) throw new Error('txt book missing');
await page.evaluate((id) => window.__readflowDev.resetProgress(id), target.id);
await page.evaluate((id) => window.__readflowDev.clearAiConversations(id), target.id);
const card = page.locator('.book-card, .book-row', { hasText: target.title }).first();
await card.click();
await page.waitForTimeout(400);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
await page.waitForTimeout(900);

const selected = await page.evaluate(() => {
  const block = document.querySelector('.text-content p');
  const node = block?.firstChild;
  if (!block || !node) return '';
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(26, node.textContent?.length ?? 0));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return selection?.toString() ?? '';
});
await page.waitForTimeout(500);
console.log('selected', selected);
console.log('menu buttons', await page.locator('.reader-selection-menu button').allInnerTexts());
await page.screenshot({ path: path.join(OUT, 'ai-selection.png') });
await page.locator('.reader-selection-menu button', { hasText: '解释' }).click();
await page.waitForTimeout(500);
console.log('panel count', await page.locator('.reader-ai-panel').count());
console.log('panel width', await page.locator('.reader-ai-panel').boundingBox());
console.log('panel text', (await page.locator('.reader-ai-panel').innerText()).slice(0, 500));
await page.waitForTimeout(3500);
console.log('after text', (await page.locator('.reader-ai-panel').innerText()).slice(0, 800));
console.log('assistant count', await page.locator('.reader-ai-msg.assistant').count());
console.log('user count', await page.locator('.reader-ai-msg.user').count());
console.log('error count', await page.locator('.reader-ai-error').count());
await page.screenshot({ path: path.join(OUT, 'ai-panel-explain.png') });

const convs = await page.evaluate((id) => window.__readflowDev.aiConversations(id), target.id);
console.log('convs', convs);
if (convs[0]) {
  const msgs = await page.evaluate((id) => window.__readflowDev.aiMessages(id), convs[0].id);
  console.log('msgs', msgs.map((m) => `${m.role}:${m.content.slice(0, 80)}`));
}
console.log('errors', errors);
await browser.close();
