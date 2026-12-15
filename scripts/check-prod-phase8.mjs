import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase8');
const SHOTS = path.join(OUT, 'prod');
const PORT = 8798;
const MOCK_LOG = path.join(OUT, 'mock-ai-notes-prod-0.9.log');
fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(MOCK_LOG, { force: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 该脚本末尾会把 AI 配置改回 OpenAI 默认值并删除 Key。
// 若当前配置来自真实服务商（如 DeepSeek），Key 无法恢复，因此默认拒绝运行。
const SETTINGS_FILE = path.join(os.homedir(), 'AppData', 'Roaming', 'com.readflow.app', 'settings.json');
if (fs.existsSync(SETTINGS_FILE)) {
  const current = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))?.aiSettings;
  const realProvider = current?.provider && current.provider !== 'custom';
  if (realProvider && process.env.READFLOW_ALLOW_KEY_REWRITE !== '1') {
    console.error(`REFUSE: 当前 AI 配置使用真实服务商（${current.provider}），本脚本会覆盖配置并删除 Key，且 Key 不可恢复。`);
    console.error('确认可以接受后设置环境变量 READFLOW_ALLOW_KEY_REWRITE=1 再运行；仅验证 0.9.3 设置区请改用 scripts/check-prod-ai-settings.mjs。');
    process.exit(2);
  }
}

const mock = spawn(process.execPath, ['scripts/mock-ai-provider.mjs'], {
  cwd: ROOT,
  env: { ...process.env, MOCK_AI_PORT: String(PORT), MOCK_AI_LOG: MOCK_LOG },
  stdio: ['ignore', 'pipe', 'pipe'],
});
mock.stdout.on('data', (data) => console.log(`[mock] ${String(data).trim()}`));
mock.stderr.on('data', (data) => console.error(`[mock] ${String(data).trim()}`));
for (let index = 0; index < 30; index += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/health`);
    if (response.ok) break;
  } catch {
    /* 等待启动 */
  }
  await sleep(200);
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
const toastText = async () => (await page.locator('.toast').last().innerText().catch(() => '')).trim();
const waitReader = () => page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
const gotoNotes = async () => {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  }
  await page.click('a.nav-item[href="/notes"]');
  await wait(700);
};
const gotoReader = async (title) => {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  }
  await page.click('a.nav-item[href="/"]').catch(() => {});
  await wait(500);
  await page.locator('.book-card, .book-row', { hasText: title }).first().click();
  await wait(500);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
};
const openEditor = async () => {
  await page.locator('.notes-toolbar button', { hasText: '新建笔记' }).click();
  await page.waitForSelector('.note-editor', { timeout: 10000 });
  await wait(300);
};
const saveEditor = async (label = '保存笔记') => {
  await page.locator(`.modal-foot button:has-text("${label}")`).click();
  await wait(900);
};
async function selectText() {
  return page.evaluate(() => {
    const block = document.querySelector('.text-content p');
    if (!block) return '';
    const range = document.createRange();
    range.selectNodeContents(block);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    return range.toString();
  });
}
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

await page.goto('http://tauri.localhost/notes');
await wait(800);
while ((await page.locator('.note-card').count()) > 0) {
  await page.locator('.note-card button[aria-label="删除笔记"]').first().click();
  await wait(300);
  await page.locator('.modal-foot button', { hasText: '删除笔记' }).click();
  await wait(500);
}
await wait(300);

check('生产版无 DEV hook', await page.evaluate(() => typeof window.__readflowDev === 'undefined'));
check('生产版侧栏版本为 0.9.3', (await page.locator('.foot-version').innerText()) === 'v0.9.3 · 候选版');
check('生产版笔记页可打开', (await page.locator('.notes-view').count()) === 1, page.url());
check('生产版笔记初始为空', (await page.locator('.note-card').count()) === 0);
check('生产版空态说明可见', (await page.locator('.notes-view').innerText()).includes('还没有阅读笔记'));
await shot('00-notes-empty');

// ---------- 新建、Markdown 预览、Ctrl+S ----------
await openEditor();
await page.locator('.note-field input').nth(0).fill('生产版笔记');
await page.locator('.note-field select').selectOption({ label: 'ReadFlow TXT 样本' });
await page.locator('.note-field input').nth(1).fill('第一章 本地阅读');
await page.locator('.note-textarea').fill('## 生产版验证\n\n- 笔记离线保存\n- Markdown 可预览\n\n> 阅读是一条安静的路。');
await page.locator('.note-tab', { hasText: '预览' }).click();
await wait(500);
check('生产版预览标题渲染', (await page.locator('.note-preview h2').innerText()) === '生产版验证');
check('生产版预览列表渲染', (await page.locator('.note-preview li').count()) === 2);
await page.locator('.note-tab', { hasText: '编辑' }).click();
await page.locator('.note-textarea').focus();
await page.keyboard.press('Control+S');
await wait(900);
check('生产版 Ctrl+S 保存成功', (await page.locator('.note-card').count()) === 1);
check('生产版卡片展示书名章节', (await page.locator('.note-card').innerText()).includes('ReadFlow TXT 样本') && (await page.locator('.note-card').innerText()).includes('第一章'));
await page.reload();
await wait(900);
check('生产版刷新后笔记仍在', (await page.locator('.note-card').count()) === 1);
await page.locator('.note-card button[aria-label="编辑笔记"]').click();
await wait(400);
await page.locator('.note-field input').nth(0).fill('生产版笔记（修订）');
await page.locator('.modal-foot button', { hasText: '保存修改' }).click();
await wait(900);
check('生产版编辑保存成功', (await page.locator('.note-card-title').innerText()) === '生产版笔记（修订）');
await page.locator('.notes-search input').fill('离线保存');
await wait(300);
check('生产版正文搜索命中', (await page.locator('.note-card').count()) === 1);
await page.locator('.notes-search input').fill('不存在');
await wait(300);
check('生产版搜索空态可见', (await page.locator('.notes-filter-empty').count()) === 1);
await page.locator('.notes-filter-empty button', { hasText: '清除筛选' }).click();
await wait(300);
await page.locator('.notes-book-filter').selectOption({ label: 'ReadFlow PDF 多页样本' });
await wait(300);
check('生产版按书筛选空态', (await page.locator('.notes-filter-empty').count()) === 1);
await page.locator('.notes-book-filter').selectOption('');
await wait(300);
await shot('01-note-created');

// ---------- 未关联笔记创建与删除 ----------
await openEditor();
await page.locator('.note-field input').nth(0).fill('生产版独立笔记');
await page.locator('.note-textarea').fill('没有关联书籍的独立想法。');
await saveEditor();
check('生产版未关联笔记创建', (await page.locator('.note-card').count()) === 2);
const unlinked = page.locator('.note-card', { hasText: '生产版独立笔记' });
check('生产版未关联笔记提示', (await unlinked.innerText()).includes('未记录原文位置'));
await unlinked.locator('button[aria-label="删除笔记"]').click();
await wait(350);
await page.locator('.modal-foot button', { hasText: '删除笔记' }).click();
await wait(800);
check('生产版删除笔记成功', (await page.locator('.note-card').count()) === 1);

// ---------- 阅读器选区存笔记 ----------
await gotoReader('ReadFlow TXT 样本');
const txtQuote = await selectText();
await wait(600);
check('生产版 TXT 工具条含笔记', (await page.locator('.reader-selection-menu').innerText()).includes('笔记'), txtQuote);
await page.locator('.reader-selection-menu button', { hasText: '笔记' }).click();
await wait(500);
check('生产版选区笔记弹窗预填', (await page.locator('.note-link-banner').count()) === 1 && (await page.locator('.note-textarea').inputValue()).includes('> 「'));
check('生产版选区笔记锁定书籍', await page.locator('.note-field select').isDisabled());
await page.locator('.note-field input').nth(0).fill('生产版选区笔记');
await saveEditor();
check('生产版选区笔记保存 toast', (await toastText()).includes('已保存到阅读笔记'), await toastText());
await gotoNotes();
check('生产版笔记页出现选区笔记', (await page.locator('.note-card', { hasText: '生产版选区笔记' }).count()) === 1);
await page.locator('.note-card', { hasText: '生产版选区笔记' }).locator('.note-jump-link').click();
await waitReader();
await wait(900);
check('生产版跳回原文 URL 带 note', page.url().includes('note='), page.url());
check('生产版跳回原文 toast', (await toastText()).includes('已回到笔记引用的位置'));
await shot('02-note-jump');

// ---------- 标注面板存笔记 ----------
await selectText();
await wait(500);
await page.locator('.reader-selection-menu .reader-color-dot').first().click();
await wait(600);
await page.click('.reader-tools button[aria-label="标注"]');
await wait(500);
const annotationRow = page.locator('.reader-annotation').first();
check('生产版标注面板出现高亮', (await annotationRow.count()) === 1);
await annotationRow.locator('button[aria-label="存为笔记"]').click();
await wait(500);
check('生产版标注存笔记预填', (await page.locator('.note-textarea').inputValue()).includes('> 「'));
await page.locator('.note-field input').nth(0).fill('生产版标注笔记');
await saveEditor();
await page.click('.reader-notes-panel [aria-label="关闭标注"]').catch(() => {});
await wait(400);
check('生产版标注笔记已保存 toast', (await toastText()).includes('已保存到阅读笔记'), await toastText());
await gotoNotes();
check('生产版标注笔记出现在列表', (await page.locator('.note-card', { hasText: '生产版标注笔记' }).count()) === 1);

// ---------- AI 回答存笔记 ----------
await page.click('a.nav-item[href="/settings"]');
await wait(700);
const aiInputs = page.locator('.ai-settings input');
await aiInputs.nth(0).fill(`http://127.0.0.1:${PORT}/v1`);
await aiInputs.nth(1).fill('mock-readflow');
await page.locator('.ai-settings button', { hasText: '保存连接配置' }).click();
await wait(600);
await page.locator('.ai-key-controls input').fill('mock-key');
await page.locator('.ai-settings button', { hasText: '保存 Key' }).click();
await page.waitForFunction(() => document.querySelector('.ai-key-status')?.textContent?.includes('已保存'), null, { timeout: 10000 });
check('生产版 AI Key 已保存', (await page.locator('.ai-key-status').innerText()) === '已保存');
await page.locator('.ai-settings button', { hasText: '测试连接' }).click();
await page.waitForFunction(() => document.querySelector('.ai-test-result')?.textContent?.includes('连接成功'), null, { timeout: 15000 });
check('生产版 AI 连接测试成功', (await page.locator('.ai-test-result').innerText()).includes('mock-readflow'));
const settingsRaw = fs.readFileSync(path.join(os.homedir(), 'AppData', 'Roaming', 'com.readflow.app', 'settings.json'), 'utf8');
check('生产版 settings.json 不含 Key', !settingsRaw.includes('mock-key'));
check('生产版数据目录不含 Key', containsKey(path.join(os.homedir(), 'AppData', 'Roaming', 'com.readflow.app'), 'mock-key').length === 0);
check('生产版模拟日志不含 Key', !fs.readFileSync(MOCK_LOG, 'utf8').includes('mock-key'));

await gotoReader('ReadFlow TXT 样本');
await selectText();
await wait(600);
await page.locator('.reader-selection-menu button', { hasText: '解释' }).click();
await waitAssistant(1);
check('生产版 AI 回答生成', (await page.locator('.reader-ai-msg.assistant').last().innerText()).length > 10);
await page.locator('.reader-ai-note-btn').last().click();
await wait(500);
const aiContent = await page.locator('.note-textarea').inputValue();
check('生产版 AI 笔记包含问题回答', aiContent.includes('**问题**') && aiContent.includes('**回答**'));
check('生产版 AI 笔记压缩 locator', !aiContent.includes('"rects"'));
await page.locator('.note-field input').nth(0).fill('生产版 AI 笔记');
await saveEditor();
check('生产版 AI 笔记保存后面板关闭', (await page.locator('.reader-ai-panel').count()) === 0);
await gotoNotes();
check('生产版 AI 笔记出现在列表', (await page.locator('.note-card', { hasText: '生产版 AI 笔记' }).count()) === 1);
await shot('03-ai-note');
check('生产版共 4 条测试笔记', (await page.locator('.note-card').count()) === 4, `cards=${await page.locator('.note-card').count()}`);

// ---------- 清理笔记 ----------
while ((await page.locator('.note-card').count()) > 0) {
  await page.locator('.note-card button[aria-label="删除笔记"]').first().click();
  await wait(300);
  await page.locator('.modal-foot button', { hasText: '删除笔记' }).click();
  await wait(500);
}
check('生产版笔记数据已清理', (await page.locator('.note-card').count()) === 0);

// ---------- 清理标注、AI 会话与 Key ----------
await gotoReader('ReadFlow TXT 样本');
await page.click('.reader-tools button[aria-label="标注"]');
await wait(500);
while ((await page.locator('.reader-annotation').count()) > 0) {
  await page.locator('.reader-annotation button[aria-label="删除标注"]').first().click();
  await wait(250);
  await page.locator('.modal-foot button', { hasText: '删除' }).click();
  await wait(500);
}
await page.click('.reader-notes-panel [aria-label="关闭标注"]').catch(() => {});
await wait(300);
await page.click('.reader-tools button[aria-label="AI 阅读助手"]');
await wait(500);
await page.click('.reader-ai-head [aria-label="历史对话"]');
await wait(300);
if (await page.locator('.reader-ai-history button', { hasText: '清空' }).count()) {
  await page.locator('.reader-ai-history button', { hasText: '清空' }).click();
  await wait(300);
  await page.locator('.modal-foot button', { hasText: '清空' }).click();
  await wait(500);
}
check('生产版标注已清理', (await page.locator('.reader-count').count()) === 0 && (await page.locator('.reader-annotation').count()) === 0);
await page.click('[aria-label="返回书架"]');
await wait(900);
await page.click('a.nav-item[href="/settings"]');
await wait(700);
await page.locator('.ai-key-controls button', { hasText: '删除' }).click();
await wait(250);
await page.locator('.modal-foot button', { hasText: '删除 Key' }).click();
await wait(500);
await page.locator('.ai-settings input').nth(0).fill('https://api.openai.com/v1');
await page.locator('.ai-settings input').nth(1).fill('gpt-4o-mini');
await page.locator('.ai-settings button', { hasText: '保存连接配置' }).click();
await wait(600);
check('生产版 Key 已删除', (await page.locator('.ai-key-status').innerText()) === '未配置');
check('生产版 AI 配置恢复默认', (await page.locator('.ai-settings input').nth(0).inputValue()) === 'https://api.openai.com/v1' && (await page.locator('.ai-settings input').nth(1).inputValue()) === 'gpt-4o-mini');
await gotoReader('ReadFlow TXT 样本');
await page.click('.reader-tools button[aria-label="AI 阅读助手"]');
await wait(500);
await page.click('.reader-ai-head [aria-label="历史对话"]');
await wait(400);
check('生产版 AI 历史清空后无对话', (await page.locator('.reader-ai-history-empty').count()) === 1);
await page.click('.reader-ai-head [aria-label="关闭 AI 面板"]').catch(() => {});
await wait(300);
await page.click('[aria-label="返回书架"]');
await wait(800);
await page.click('a.nav-item[href="/notes"]').catch(() => {});
await wait(500);
check('生产版全流程无控制台错误', errors.length === 0, errors.slice(0, 5).join(' | '));
await shot('04-final-notes-empty');

fs.writeFileSync(
  path.join(OUT, 'prod-result.json'),
  JSON.stringify({ total: results.length, passed: results.filter((item) => item.ok).length, results, errors }, null, 2),
);
console.log(`\nTOTAL ${results.length} PASS ${results.filter((item) => item.ok).length} FAIL ${results.filter((item) => !item.ok).length}`);
mock.kill();
await browser.close();
process.exit(results.some((item) => !item.ok) ? 1 : 0);
