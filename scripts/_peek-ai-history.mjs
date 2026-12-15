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
const wait = (ms = 500) => page.waitForTimeout(ms);

if (await page.locator('.reader-ai-panel').count()) {
  await page.click('.reader-ai-head [aria-label="关闭 AI 面板"]');
  await wait(600);
}
console.log('closed', await page.locator('.reader-ai-panel').count());
await page.click('.reader-tools button[aria-label="AI 阅读助手"]');
await wait(900);
console.log('reopened', await page.locator('.reader-ai-panel').count());
console.log('messages', await page.locator('.reader-ai-msg').count());
console.log('panel text', (await page.locator('.reader-ai-panel').innerText()).slice(0, 300));
await page.click('.reader-ai-head [aria-label="历史对话"]');
await wait(400);
console.log('history rows', await page.locator('.reader-ai-history-row').count());
console.log('history text', (await page.locator('.reader-ai-history').innerText()).slice(0, 300));
await page.screenshot({ path: path.join(OUT, 'ai-history.png') });
await page.click('.reader-ai-history-row .reader-ai-history-open');
await wait(600);
console.log('loaded msgs', await page.locator('.reader-ai-msg').count());
console.log('loaded text', (await page.locator('.reader-ai-panel').innerText()).slice(0, 400));
console.log('errors', errors);
await browser.close();
