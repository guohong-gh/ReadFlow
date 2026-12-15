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
const wait = (ms = 500) => page.waitForTimeout(ms);

await page.goto('http://localhost:1420/');
await wait(800);
const books = await page.evaluate(() => window.__readflowDev.list());
const target = books.find((b) => b.format === 'txt' && b.title.includes('TXT 样本'));
await page.evaluate((id) => window.__readflowDev.clearAiConversations(id), target.id);
await page.evaluate((id) => window.__readflowDev.resetProgress(id), target.id);
await page.locator('.book-card, .book-row', { hasText: target.title }).first().click();
await wait(400);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
await wait(800);
const selected = await page.evaluate(() => {
  const block = document.querySelector('.text-content p');
  const node = block?.firstChild;
  if (!block || !node) return '';
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(20, node.textContent?.length ?? 0));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return selection?.toString() ?? '';
});
await wait(400);
await page.locator('.reader-selection-menu button', { hasText: '总结' }).click();
await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant').length >= 1, null, { timeout: 15000 });
await wait(500);

const input = page.locator('.reader-ai-input');
await input.fill('再短一点');
await input.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant').length >= 2, null, { timeout: 15000 });
await wait(700);
console.log('follow user', await page.locator('.reader-ai-msg.user').count(), 'assistant', await page.locator('.reader-ai-msg.assistant').count());
console.log('follow text', (await page.locator('.reader-ai-panel').innerText()).slice(-500));

await page.click('.reader-ai-head [aria-label="新建会话"]');
await wait(300);
console.log('after new messages', await page.locator('.reader-ai-msg').count());
await input.fill('SLOW 请给我一段较长的回答');
await input.press('Enter');
await wait(1200);
console.log('stop visible', await page.locator('.reader-ai-send.stop').count());
await page.click('.reader-ai-send.stop');
await wait(2500);
console.log('status', await page.locator('.reader-ai-msg-status').allInnerTexts());
console.log('panel tail', (await page.locator('.reader-ai-panel').innerText()).slice(-300));
await page.screenshot({ path: path.join(OUT, 'ai-cancelled.png') });

const convs = await page.evaluate((id) => window.__readflowDev.aiConversations(id), target.id);
console.log('conv count', convs.length);
for (const conv of convs) {
  const msgs = await page.evaluate((id) => window.__readflowDev.aiMessages(id), conv.id);
  console.log('conv', conv.title, msgs.map((m) => `${m.role}:${m.content.slice(0, 40)}:${m.contextJson?.slice(0, 120)}`));
}
console.log('selected', selected);
console.log('errors', errors);
await browser.close();
