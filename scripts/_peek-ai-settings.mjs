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

await page.click('a.nav-item[href="/settings"]').catch(async () => {
  await page.goto('http://localhost:1420/settings');
});
await page.waitForTimeout(500);

const fields = page.locator('.ai-settings input');
await fields.nth(0).fill('http://127.0.0.1:8788/v1');
await fields.nth(1).fill('mock-readflow');
await fields.nth(2).fill('2000');
await fields.nth(3).fill('0.3');
await fields.nth(4).fill('1200');
await page.locator('.ai-settings button', { hasText: '保存连接配置' }).click();
await page.waitForTimeout(300);

const keyInput = page.locator('.ai-key-controls input');
await keyInput.fill('mock-key');
await page.locator('.ai-key-controls button', { hasText: '保存 Key' }).click();
await page.waitForTimeout(1200);
console.log('key status', await page.locator('.ai-key-status').innerText());
console.log('toast', await page.locator('.toast, .ui-toast, [role="status"]').allInnerTexts().catch(() => []));

const testBtn = page.locator('.ai-settings button', { hasText: '测试连接' });
console.log('test disabled', await testBtn.isDisabled());
await testBtn.click();
await page.waitForTimeout(1500);
console.log('test result', await page.locator('.ai-test-result').innerText().catch(() => 'none'));
await page.screenshot({ path: path.join(OUT, 'settings-ai-key.png'), fullPage: true });
console.log('errors', errors);
await browser.close();
