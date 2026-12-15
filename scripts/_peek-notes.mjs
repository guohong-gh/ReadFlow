import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('localhost:1420'));
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto('http://localhost:1420/notes');
await page.waitForTimeout(1200);
console.log('title', await page.title());
console.log('notes cards', await page.locator('.note-card').count());
console.log('empty', await page.locator('.empty-state').innerText().catch(() => 'none'));
console.log('errors', errors);
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase7/notes-empty.png' });
await browser.close();
