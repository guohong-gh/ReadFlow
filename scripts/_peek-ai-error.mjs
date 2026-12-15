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

if (!(await page.locator('.reader-ai-panel').count())) {
  await page.click('.reader-tools button[aria-label="AI 阅读助手"]');
  await wait(700);
}
await page.click('.reader-ai-head [aria-label="新建会话"]');
await wait(300);
const input = page.locator('.reader-ai-input');
await input.fill('RATE_LIMIT 请回答问题');
await input.press('Enter');
await wait(1200);
console.log('error blocks', await page.locator('.reader-ai-error').count());
console.log('error text', await page.locator('.reader-ai-error').allInnerTexts());
console.log('retry', await page.locator('.reader-ai-retry').count());
await page.screenshot({ path: path.join(OUT, 'ai-error-429.png') });
await input.fill('恢复正常');
await input.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant').length >= 1, null, { timeout: 10000 });
await wait(700);
console.log('recovered assistant', await page.locator('.reader-ai-msg.assistant').allInnerTexts());
console.log('errors', errors);
await browser.close();
