import { chromium } from 'playwright';

const TXT = 'bd96bd14-20d2-4b79-aed0-8592fd701377';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('localhost:1420'));
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
await page.evaluate(async () => {
  const service = await import('/src/services/aiService.ts');
  await service.saveAiSettings({
    providerId: 'default',
    baseUrl: 'http://127.0.0.1:8788/v1',
    model: 'mock-readflow',
    temperature: 0.3,
    maxOutputTokens: 1200,
    contextBudget: 2000,
  });
  await service.setAiKey('mock-key');
});
await page.goto(`http://localhost:1420/read/${TXT}`);
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await page.waitForTimeout(900);
const selected = await page.evaluate(() => {
  const block = document.querySelector('.text-content p');
  const node = block?.firstChild;
  if (!block || !node) return '';
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(18, node.textContent?.length ?? 0));
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return sel?.toString() ?? '';
});
await page.waitForTimeout(500);
await page.locator('.reader-selection-menu button:has-text("解释")').click();
await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant:not(.is-streaming)').length >= 1, null, { timeout: 20000 });
console.log('answer', (await page.locator('.reader-ai-msg.assistant').innerText()).slice(0, 80));
await page.click('.reader-ai-note-btn');
await page.waitForTimeout(500);
console.log('modal', await page.locator('.note-editor').count());
console.log('title', await page.locator('.note-field input').first().inputValue());
console.log('content', (await page.locator('.note-textarea').inputValue()).slice(0, 300));
console.log('link banner', await page.locator('.note-link-banner').innerText().catch(() => 'none'));
await page.click('.modal-foot button:has-text("保存笔记")');
await page.waitForTimeout(900);
console.log('panel still open', await page.locator('.reader-ai-panel').count());
const notes = await page.evaluate(() => window.__readflowDev.notes());
const aiNote = notes.find((n) => n.title.startsWith('AI 回答'));
console.log('ai note', JSON.stringify({ title: aiNote?.title, book: aiNote?.bookTitle, chapter: aiNote?.chapterTitle, locator: aiNote?.locator, content: aiNote?.contentMd?.slice(0, 120) }, null, 2));
console.log('errors', errors);
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase7/ai-note-saved.png' });
await browser.close();
