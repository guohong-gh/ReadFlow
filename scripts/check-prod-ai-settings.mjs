import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes('tauri.localhost'));
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
const wait = (ms) => page.waitForTimeout(ms);

const backToShelf = page.locator('[aria-label="返回书架"]');
if (await backToShelf.count()) {
  await backToShelf.first().click();
  await wait(800);
}

await page.click('a.nav-item[href="/settings"]');
await wait(900);

const selects = page.locator('.ai-config-form select');
check('设置页存在三个下拉（服务商 / 模型 / 思考模式）', (await selects.count()) === 3, `count=${await selects.count()}`);
const providerOpts = await selects.nth(0).locator('option').allInnerTexts();
const modelOpts = await selects.nth(1).locator('option').allInnerTexts();
check('服务商含 DeepSeek', providerOpts.some(t => t.includes('DeepSeek')), providerOpts.join(' | '));
check('模型下拉含 deepseek-flash 与 deepseek-v4-pro', modelOpts.some(t => t.includes('deepseek-flash')) && modelOpts.some(t => t.includes('deepseek-v4-pro')), modelOpts.join(' | '));
const providerValue = await selects.nth(0).inputValue();
const modelValue = await selects.nth(1).inputValue();
const thinkingOptions = await selects.nth(2).locator('option').evaluateAll((items) => items.map((item) => item.value));
const thinkingValue = await selects.nth(2).inputValue();
check('当前服务商为 deepseek', providerValue === 'deepseek', providerValue);
check('当前模型为 deepseek-flash', modelValue === 'deepseek-flash', modelValue);
check(
  '思考模式下拉含 auto 与 disabled',
  thinkingOptions.includes('auto') && thinkingOptions.includes('disabled'),
  thinkingOptions.join(' | '),
);
check('Base URL 以只读提示展示', (await page.locator('.ai-baseurl-note').innerText()).includes('https://api.deepseek.com'), (await page.locator('.ai-baseurl-note').innerText()).replace(/\n/g, ' '));

const keyStatus = await page.locator('.ai-key-status').innerText();
check('Key 状态显示掩码', /已保存\s*••••/.test(keyStatus), keyStatus);

const settingsPath = path.join(os.homedir(), 'AppData', 'Roaming', 'com.readflow.app', 'settings.json');
const raw = fs.readFileSync(settingsPath, 'utf8');
const cfg = JSON.parse(raw).aiSettings;
check('settings.json 落盘 deepseek 服务商', cfg.provider === 'deepseek', cfg.provider);
check('settings.json baseUrl 为 DeepSeek', String(cfg.baseUrl).startsWith('https://api.deepseek.com'), cfg.baseUrl);
check('settings.json 模型为 deepseek-flash', cfg.model === 'deepseek-flash', cfg.model);
check('思考模式与落盘配置一致', thinkingValue === (cfg.thinkingMode === 'disabled' ? 'disabled' : 'auto'), `ui=${thinkingValue} json=${cfg.thinkingMode ?? 'auto'}`);
check('settings.json 不含密钥明文', !raw.includes('sk-') && !/apiKey|api_key/i.test(raw));

const started = Date.now();
await page.locator('.ai-actions .btn-ghost').click();
await page.waitForFunction(() => document.querySelector('.ai-test-result')?.textContent?.includes('连接成功'), null, { timeout: 20000 }).catch(() => {});
const elapsed = Date.now() - started;
const testText = await page.locator('.ai-test-result').innerText().catch(() => '');
check('生产版真实 DeepSeek 连接测试成功', testText.includes('连接成功'), `${testText.replace(/\n/g, ' ')}（${elapsed} ms）`);

check('设置页控制台零 error', errors.length === 0, errors.slice(0, 2).join(' | ') || 'none');
await page.screenshot({ path: 'artifacts/phase8/prod/16-prod-ai-settings.png' });

fs.writeFileSync('artifacts/phase8/prod-ai-settings.json', JSON.stringify({ results, testText, elapsedMs: elapsed }, null, 2));
console.log(`TOTAL ${results.length} PASS ${results.filter(r => r.ok).length} FAIL ${results.filter(r => !r.ok).length}`);
await browser.close();
