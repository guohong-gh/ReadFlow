import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((context) => context.pages()).find((item) => item.url().includes('tauri.localhost'));
if (!page) throw new Error('生产页面未找到');
const wait = (ms = 500) => page.waitForTimeout(ms);
if (!page.url().includes('/settings')) {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(800);
  }
  await page.click('a.nav-item[href="/settings"]');
  await wait(600);
}
const inputs = page.locator('.ai-settings input');
await inputs.nth(0).fill('https://api.openai.com/v1');
await inputs.nth(1).fill('gpt-4o-mini');
await page.locator('.ai-settings button', { hasText: '保存连接配置' }).click();
await wait(600);
if ((await page.locator('.ai-key-status').innerText()) === '已保存') {
  await page.locator('.ai-key-controls button:has-text("删除")').click();
  await wait(250);
  await page.click('.modal-foot button:has-text("删除 Key")');
  await wait(500);
}
const status = await page.locator('.ai-key-status').innerText();
const values = [await inputs.nth(0).inputValue(), await inputs.nth(1).inputValue()];
fs.mkdirSync('F:/vibeCoding/ReadFlow/artifacts/phase6/prod', { recursive: true });
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase6/prod/15-settings-ai-reset.png' });
const settings = fs.readFileSync(path.join(process.env.APPDATA, 'com.readflow.app', 'settings.json'), 'utf8');
console.log(JSON.stringify({ status, values, settingsHasMockKey: settings.includes('mock-key'), settingsAi: JSON.parse(settings).aiSettings }, null, 2));
await browser.close();
