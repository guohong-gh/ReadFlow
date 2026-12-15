import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase6');
const SHOTS = path.join(OUT, 'prod');
const LOG = path.join(OUT, 'mock-ai-prod.log');
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

function latestRecord() {
  if (!fs.existsSync(LOG)) return null;
  const lines = fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean);
  try {
    return JSON.parse(lines.at(-1));
  } catch {
    return null;
  }
}

function containsKey(dir, key) {
  const hits = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'safety') continue;
        walk(full);
      } else if (entry.isFile() && fs.statSync(full).size < 20_000_000) {
        if (fs.readFileSync(full).includes(Buffer.from(key))) hits.push(full);
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return hits;
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((context) => context.pages()).find((item) => item.url().includes('tauri.localhost'));
if (!page) throw new Error('生产页面未找到');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));
const wait = (ms = 600) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const waitReader = () => page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
const openPanel = async () => {
  if (!(await page.locator('.reader-ai-panel').count())) {
    await page.click('.reader-tools button[aria-label="AI 阅读助手"]');
    await wait(500);
  }
};
const closePanel = async () => {
  if (await page.locator('.reader-ai-panel').count()) {
    await page.click('.reader-ai-head [aria-label="关闭 AI 面板"]');
    await wait(450);
  }
};
const waitAssistant = async (count = 1) => {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.reader-ai-msg.assistant:not(.is-streaming)').length >= expected,
    count,
    { timeout: 20000 },
  );
  await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant.is-streaming').length === 0, null, {
    timeout: 20000,
  });
};
const bookSelector = async () => ((await page.locator('.book-card').count()) ? '.book-card' : '.book-row');
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');

async function shelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  }
}
async function open(title) {
  await shelf();
  await page.locator(await bookSelector(), { hasText: title }).first().click();
  await wait(450);
  check(`${title} 详情可开始阅读`, (await page.locator('.detail-read-btn').count()) === 1);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
}
async function selectText(selector = '.text-content p') {
  return page.evaluate((target) => {
    const block = document.querySelector(target);
    const node = block?.firstChild;
    if (!block || !node) return '';
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(18, node.textContent?.length ?? 0));
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    return selection?.toString() ?? '';
  }, selector);
}
async function selectEpub() {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    const doc = iframe?.contentDocument;
    const win = iframe?.contentWindow;
    const block = doc?.querySelector('h1, p');
    const node = block?.firstChild;
    if (!doc || !win || !block || !node) return '';
    const range = doc.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(18, node.textContent?.length ?? 0));
    const selection = win.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    doc.dispatchEvent(new Event('selectionchange'));
    return selection?.toString() ?? '';
  });
}
async function selectPdf() {
  return page.evaluate(() => {
    const span = document.querySelector('.pdf-text-layer span');
    const node = span?.firstChild;
    if (!span || !node) return '';
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(14, node.textContent?.length ?? 0));
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.querySelector('.pdf-scroll')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    return selection?.toString() ?? '';
  });
}
async function clearBookConversations() {
  await openPanel();
  await page.click('.reader-ai-head [aria-label="历史对话"]');
  await wait(250);
  const clear = page.locator('.reader-ai-link.danger', { hasText: '清空' });
  if (await clear.count()) {
    await clear.click();
    await wait(300);
    await page.click('.modal-foot button:has-text("清空")');
    await wait(450);
  }
  await closePanel();
}

await wait(1200);
await shelf();
await wait(700);
const info = await page.evaluate(() => ({
  url: location.href,
  devHook: Boolean(window.__readflowDev),
  version: document.querySelector('.foot-version')?.textContent?.trim() ?? '',
  cards: document.querySelectorAll('.book-card').length,
  rows: document.querySelectorAll('.book-row').length,
}));
check('生产版地址为 tauri.localhost', info.url.startsWith('http://tauri.localhost/'), info.url);
check('生产版无 DEV hook', info.devHook === false, String(info.devHook));
check('生产版渲染 5 本书', info.cards + info.rows === 5, `cards=${info.cards} rows=${info.rows}`);
check('生产版版本为 v0.7.0 · AI', info.version === 'v0.7.0 · AI', info.version);
await shot('00-shelf');

// 设置页 AI
await page.click('a.nav-item[href="/settings"]');
await wait(700);
check('生产版设置页 AI 区块存在', (await page.locator('.ai-settings').count()) === 1);
const inputs = page.locator('.ai-settings input');
check('生产版 AI 配置已持久化', (await inputs.nth(0).inputValue()).includes(':8798') && (await inputs.nth(1).inputValue()) === 'mock-readflow');
check('生产版 Key 状态为已保存', (await page.locator('.ai-key-status').innerText()) === '已保存');
await page.locator('.ai-settings button', { hasText: '测试连接' }).click();
await page.waitForFunction(() => document.querySelector('.ai-test-result')?.textContent?.includes('连接成功'), null, { timeout: 15000 });
check('生产版 Provider 连通性测试成功', (await page.locator('.ai-test-result').innerText()).includes('mock-readflow'));
await shot('01-settings-ai');

// TXT
await page.click('a.nav-item[href="/"]');
await wait(500);
await open('ReadFlow TXT 样本');
const txtSelected = await selectText();
await wait(450);
check('生产版 TXT 划词工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, txtSelected);
const menuText = (await page.locator('.reader-selection-menu').innerText()).replace(/\n/g, ' ');
check('生产版工具条含 AI 四入口', ['提问', '解释', '翻译', '总结'].every((label) => menuText.includes(label)), menuText);
await page.locator('.reader-selection-menu button', { hasText: '解释' }).click();
await wait(400);
check('生产版 AI 面板打开', (await page.locator('.reader-ai-panel').count()) === 1);
const panelBox = await page.locator('.reader-ai-panel').boundingBox();
check('生产版 AI 面板宽度 380px', Boolean(panelBox && Math.abs(panelBox.width - 380) <= 1), JSON.stringify(panelBox));
await waitAssistant(1);
const answer = await page.locator('.reader-ai-msg.assistant').innerText();
check('生产版 AI 流式回答成功', answer.includes('模拟解释'), answer.slice(0, 80));
const record = latestRecord();
check('生产版请求为流式且含选区上下文', record?.stream === true && (record?.messages?.at(-1)?.content ?? '').includes('【选中文本】'), record?.model);
await shot('02-txt-explain');

await page.click('.reader-ai-head [aria-label="历史对话"]');
await wait(300);
check('生产版历史会话可见', (await page.locator('.reader-ai-history-row').count()) >= 1);
await shot('03-history');
await closePanel();

// PDF
await open('ReadFlow PDF 多页样本');
await page.waitForSelector('.pdf-text-layer span', { timeout: 20000 });
await wait(1000);
const pdfSelected = await selectPdf();
await wait(550);
check('生产版 PDF 划词 AI 工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, pdfSelected);
await page.locator('.reader-selection-menu button', { hasText: '提问' }).click();
await wait(400);
await page.locator('.reader-ai-input').fill('这段文字讲了什么？');
await page.locator('.reader-ai-input').press('Enter');
await waitAssistant(1);
check('生产版 PDF AI 回答成功', (await page.locator('.reader-ai-msg.assistant').innerText()).includes('模拟'));
const pdfRecord = latestRecord();
check('生产版 PDF 上下文含所在段落', (pdfRecord?.messages?.at(-1)?.content ?? '').includes('【所在段落】'));
await shot('04-pdf-ai');
await closePanel();

// EPUB
await open('ReadFlow 验证样书');
const epubSelected = await selectEpub();
await wait(750);
check('生产版 EPUB 划词 AI 工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, epubSelected.trim());
await page.locator('.reader-selection-menu button', { hasText: '翻译' }).click();
await waitAssistant(1);
check('生产版 EPUB 翻译回答成功', (await page.locator('.reader-ai-msg.assistant').innerText()).includes('模拟译文'));
await shot('05-epub-ai');
await closePanel();

// Markdown
await open('ReadFlow Markdown 样本');
const mdSelected = await selectText();
await wait(450);
check('生产版 Markdown 划词 AI 工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, mdSelected);
await page.locator('.reader-selection-menu button', { hasText: '总结' }).click();
await waitAssistant(1);
check('生产版 Markdown 总结回答成功', (await page.locator('.reader-ai-msg.assistant').innerText()).includes('模拟总结'));
await shot('06-md-ai');
await closePanel();

// 清理生产测试会话
for (const title of ['ReadFlow TXT 样本', 'ReadFlow PDF 多页样本', 'ReadFlow 验证样书', 'ReadFlow Markdown 样本']) {
  await open(title);
  await clearBookConversations();
}

const settingsPath = path.join(os.homedir(), 'AppData', 'Roaming', 'com.readflow.app', 'settings.json');
const settingsRaw = fs.readFileSync(settingsPath, 'utf8');
check('生产版 settings.json 不含 Key', !settingsRaw.includes('mock-key'));
check('生产版数据目录不含 Key', containsKey(path.join(os.homedir(), 'AppData', 'Roaming', 'com.readflow.app'), 'mock-key').length === 0);
check('生产版模拟日志不含 Key', !fs.readFileSync(LOG, 'utf8').includes('mock-key'));
check('生产版模拟请求均带 Authorization', (fs.readFileSync(LOG, 'utf8').includes('"authorizationPresent":true')));
check('生产版控制台零 error', errors.length === 0, errors.slice(0, 5).join(' | '));

fs.writeFileSync(
  path.join(OUT, 'prod-result.json'),
  JSON.stringify({ total: results.length, passed: results.filter((item) => item.ok).length, results, errors }, null, 2),
);
console.log(`\nTOTAL ${results.length} PASS ${results.filter((item) => item.ok).length} FAIL ${results.filter((item) => !item.ok).length}`);
await browser.close();
process.exit(results.some((item) => !item.ok) ? 1 : 0);
