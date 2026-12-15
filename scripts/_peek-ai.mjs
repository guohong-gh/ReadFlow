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
await page.waitForTimeout(800);
console.log('url', page.url());
console.log('ai section', await page.locator('.ai-settings').count());
console.log('ai text', (await page.locator('.ai-settings').innerText().catch(() => '')).slice(0, 800));
console.log('version', await page.locator('.about p').first().innerText().catch(() => ''));
await page.screenshot({ path: path.join(OUT, 'settings-ai.png') });
console.log('errors', errors);
await browser.close();
