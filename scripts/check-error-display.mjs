import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((context) => context.pages()).find((item) => item.url().includes('1420'));
if (!page) throw new Error('ReadFlow 页面未找到');

await page.click('a.nav-item[href="/settings"]');
await page.waitForTimeout(500);

// 用本地不可达地址触发失败，避免碰到真实服务商配额。
await page.selectOption('.ai-settings .ai-config-form select', 'custom');
await page.waitForTimeout(200);
await page.fill('.ai-settings input[type="url"]', 'http://127.0.0.1:1/v1');
await page.fill('.ai-settings input[placeholder="gpt-4o-mini"]', 'test-model');

const testButton = page.locator('.ai-actions button', { hasText: '仅测试连接' });
await testButton.waitFor({ state: 'visible', timeout: 5000 });
await testButton.click();

const result = page.locator('.ai-test-result');
await result.waitFor({ state: 'visible', timeout: 10000 });
const text = (await result.innerText()).trim();
const toastText = (await page.locator('.toast, .ui-toast, [role="status"]').allInnerTexts().catch(() => [])).join(' | ');
const combined = `${text} | ${toastText}`;

console.log('AI 测试结果:', text);
console.log('Toast:', toastText || '(none)');
console.log(combined.includes('[object Object]') ? 'FAIL  错误显示为 [object Object]' : 'PASS  错误显示为可读文本');

await browser.close();
process.exitCode = combined.includes('[object Object]') ? 1 : 0;