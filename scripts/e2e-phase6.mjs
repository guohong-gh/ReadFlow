import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase6');
const SHOTS = path.join(OUT, 'e2e');
const PORT = 8798;
const MOCK_LOG = path.join(OUT, 'mock-ai-e2e.log');
fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(MOCK_LOG, { force: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function latestMockRecord() {
  if (!fs.existsSync(MOCK_LOG)) return null;
  const lines = fs.readFileSync(MOCK_LOG, 'utf8').trim().split('\n').filter(Boolean);
  if (!lines.length) return null;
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
        const data = fs.readFileSync(full);
        if (data.includes(Buffer.from(key))) hits.push(full);
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return hits;
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((context) => context.pages()).find((item) => item.url().includes('1420'));
if (!page) throw new Error('ReadFlow 开发页面未找到');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));

const dev = (fn, ...args) => page.evaluate(fn, ...args);
const wait = (ms = 500) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const waitReader = () => page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
const openPanel = async () => {
  if (!(await page.locator('.reader-ai-panel').count())) {
    await page.click('.reader-tools button[aria-label="阅读助手"]');
    await wait(500);
  }
};
const closePanel = async () => {
  if (await page.locator('.reader-ai-panel').count()) {
    await page.click('.reader-ai-head [aria-label="关闭阅读助手"]');
    await wait(500);
  }
};
const newChat = async () => {
  await openPanel();
  await page.click('.reader-ai-head [aria-label="新建会话"]');
  await wait(250);
};

async function shelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(1000);
  } else {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(400);
  }
}

async function openBook(book) {
  await shelf();
  await dev((id) => window.__readflowDev.resetProgress(id), book.id);
  await page.locator('.book-card, .book-row', { hasText: book.title }).first().click();
  await wait(450);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
}

async function selectText(selector = '.text-content p') {
  return dev((target) => {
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
  return dev(() => {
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
  return dev(() => {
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

async function sendMessage(text) {
  await openPanel();
  const input = page.locator('.reader-ai-input');
  await input.fill(text);
  await input.press('Enter');
}

async function waitAssistant(count = 1) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.reader-ai-msg.assistant:not(.is-streaming)').length >= expected,
    count,
    { timeout: 20000 },
  );
  await page.waitForFunction(() => document.querySelectorAll('.reader-ai-msg.assistant.is-streaming').length === 0, null, {
    timeout: 20000,
  });
}

await page.goto('http://localhost:1420/');
await wait(900);
const baselineSamples = [
  { title: 'ReadFlow TXT 样本', file: 'ReadFlow TXT 样本.txt' },
  { title: 'ReadFlow 验证样书', file: 'ReadFlow 验证样书.epub' },
  { title: 'ReadFlow PDF 多页样本', file: 'ReadFlow PDF 多页样本.pdf' },
  { title: 'ReadFlow Markdown 样本', file: 'ReadFlow Markdown 样本.md' },
];
for (const sample of baselineSamples) {
  const list = await dev(() => window.__readflowDev.list());
  if (list.some((book) => book.title === sample.title)) continue;
  const imported = await dev(
    (file) => window.__readflowDev.importPaths([file]),
    path.join(ROOT, 'testdata', sample.file),
  );
  check(`补齐基线 ${sample.title}`, imported.imported === 1, JSON.stringify(imported));
  await wait(500);
}
const books = await dev(() => window.__readflowDev.list());
const byTitle = (title) => books.find((book) => book.title.includes(title));
const txtBook = byTitle('TXT 样本');
const epubBook = byTitle('验证样书');
const pdfBook = byTitle('PDF 多页样本');
const mdBook = byTitle('Markdown 样本');
if (!txtBook || !epubBook || !pdfBook || !mdBook) throw new Error('缺少测试书籍');

for (const book of [txtBook, epubBook, pdfBook, mdBook]) {
  await dev((id) => window.__readflowDev.clearAiConversations(id), book.id);
}
const beforeAnnotations = await dev((id) => window.__readflowDev.annotations(id), txtBook.id);

// ---------- 设置与模拟 Provider ----------
await page.evaluate(async (port) => {
  const service = await import('/src/services/aiService.ts');
  await service.saveAiSettings({
    providerId: 'custom',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-readflow',
    temperature: 0.3,
    maxOutputTokens: 1200,
    contextBudget: 2000,
  });
  await service.setAiKey('mock-key');
}, PORT);
await page.goto('http://localhost:1420/settings');
await wait(700);
check('设置页 AI 区块存在', (await page.locator('.ai-settings').count()) === 1);
check(
  'AI 配置已持久化',
  (await page.locator('.ai-settings input[type="url"]').inputValue()).includes(`:${PORT}`) &&
    (await page.locator('.ai-settings input[placeholder="gpt-4o-mini"]').inputValue()) === 'mock-readflow',
);
check('Key 状态显示已保存', (await page.locator('.ai-key-status').innerText()).includes('已保存'));
await page.locator('.ai-actions button', { hasText: '仅测试连接' }).click();
await page.waitForFunction(() => document.querySelector('.ai-test-result')?.textContent?.includes('连接成功'), null, { timeout: 15000 });
const testText = await page.locator('.ai-test-result').innerText();
check('Provider 连通性测试成功', testText.includes('连接成功') && testText.includes('mock-readflow'), testText);
const settingsRaw = fs.readFileSync(
  path.join(os.homedir(), 'AppData', 'Roaming', process.env.READFLOW_E2E_IDENTIFIER ?? 'com.readflow.app', 'settings.json'),
  'utf8',
);
check('settings.json 不含明文 Key', !settingsRaw.includes('mock-key'));
check('模拟日志不含明文 Key', !fs.readFileSync(MOCK_LOG, 'utf8').includes('mock-key'));
check('本地数据文件不含明文 Key', containsKey(path.join(os.homedir(), 'AppData', 'Roaming', process.env.READFLOW_E2E_IDENTIFIER ?? 'com.readflow.app'), 'mock-key').length === 0);
await shot('00-settings-ai');

// ---------- TXT：解释、多轮、停止、错误、历史 ----------
await openBook(txtBook);
check('TXT 阅读页正常', (await page.locator('.text-content').count()) === 1);
const txtSelected = await selectText();
await wait(500);
check('TXT 划词工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, txtSelected);
check('工具条保留五色高亮', (await page.locator('.reader-color-dot').count()) === 5);
const menuText = (await page.locator('.reader-selection-menu').innerText()).replace(/\n/g, ' ');
check('工具条含 AI 四入口', ['提问', '解释', '翻译', '总结'].every((label) => menuText.includes(label)), menuText);
await shot('01-txt-selection-ai');
await page.locator('.reader-selection-menu button', { hasText: '解释' }).click();
await wait(350);
check('AI 面板打开', (await page.locator('.reader-ai-panel').count()) === 1);
const panelBox = await page.locator('.reader-ai-panel').boundingBox();
check('AI 面板宽度 380px', Boolean(panelBox && Math.abs(panelBox.width - 380) <= 1), JSON.stringify(panelBox));
await waitAssistant(1);
await wait(500);
check('解释模式自动生成用户与助手消息', (await page.locator('.reader-ai-msg.user').count()) === 1 && (await page.locator('.reader-ai-msg.assistant').count()) === 1);
const explainText = await page.locator('.reader-ai-msg.assistant').innerText();
check('解释回答内容正确', explainText.includes('模拟解释'), explainText.slice(0, 100));
const record = latestMockRecord();
const prompt = record?.messages?.at(-1)?.content ?? '';
check('请求包含书籍、选中文本与任务', prompt.includes('《ReadFlow TXT 样本》') && prompt.includes('【选中文本】') && prompt.includes('【任务】'), prompt.slice(0, 120));
check('请求为流式且模型正确', record?.stream === true && record?.model === 'mock-readflow');
await shot('02-txt-explain');

const conversations = await dev((id) => window.__readflowDev.aiConversations(id), txtBook.id);
const firstConversation = conversations[0];
const firstMessages = await dev((id) => window.__readflowDev.aiMessages(id), firstConversation.id);
const userMessage = firstMessages.find((message) => message.role === 'user');
check('会话已落库', Boolean(firstConversation) && firstMessages.length === 2, firstConversation?.title);
check('context_json 只存摘要', Boolean(userMessage?.contextJson) && userMessage.contextJson.length < 420 && !userMessage.contextJson.includes('【选中文本】'), userMessage?.contextJson);

await sendMessage('再简短一点');
await waitAssistant(2);
await wait(500);
check('多轮追问成功', (await page.locator('.reader-ai-msg.user').count()) === 2 && (await page.locator('.reader-ai-msg.assistant').count()) === 2);
const secondConversationMessages = await dev((id) => window.__readflowDev.aiMessages(id), firstConversation.id);
check('多轮消息按 seq 保存', secondConversationMessages.length === 4, String(secondConversationMessages.length));

await newChat();
await sendMessage('SLOW 请给我一段较长的回答');
await wait(900);
check('流式期间可停止', (await page.locator('.reader-ai-send.stop').count()) === 1);
await page.click('.reader-ai-send.stop');
await wait(2200);
const cancelledText = await page.locator('.reader-ai-msg-status').allInnerTexts();
check('停止后状态为已停止', cancelledText.includes('已停止'), cancelledText.join('|'));
const cancelledConvs = await dev((id) => window.__readflowDev.aiConversations(id), txtBook.id);
const cancelledConversation = cancelledConvs.find((conversation) => (conversation.title ?? '').includes('SLOW'));
const cancelledMessages = cancelledConversation
  ? await dev((id) => window.__readflowDev.aiMessages(id), cancelledConversation.id)
  : [];
const cancelledAssistant = cancelledMessages.find((message) => message.role === 'assistant');
check('取消状态写入 context_json', Boolean(cancelledAssistant?.contextJson?.includes('"status":"cancelled"')), cancelledAssistant?.contextJson);
await shot('03-txt-cancelled');

await newChat();
await sendMessage('RATE_LIMIT 请回答问题');
await wait(1400);
const rateError = await page.locator('.reader-ai-error').innerText().catch(() => '');
check('429 显示可读错误', rateError.includes('请求过于频繁') && !rateError.includes('{"error"'), rateError.replace(/\n/g, ' | '));
check('429 提供重试按钮', (await page.locator('.reader-ai-retry').count()) === 1);
await shot('04-txt-error-429');
await page.locator('.reader-ai-input').fill('恢复正常');
await page.locator('.reader-ai-input').press('Enter');
await waitAssistant(1);
check('429 后同一会话可恢复', (await page.locator('.reader-ai-error').count()) === 0);

await page.evaluate(async () => {
  const service = await import('/src/services/aiService.ts');
  await service.setAiKey('bad-key');
});
await newChat();
await sendMessage('这条消息应该被拒绝');
await wait(1200);
const authError = await page.locator('.reader-ai-error').innerText().catch(() => '');
check('401 映射为 Key 无效', authError.includes('API Key 无效或无权限'), authError.replace(/\n/g, ' | '));
await page.evaluate(async () => {
  const service = await import('/src/services/aiService.ts');
  await service.setAiKey('mock-key');
});

await newChat();
await sendMessage('TRUNCATE 请输出到上限');
await waitAssistant(1);
await wait(500);
const truncateStatus = await page.locator('.reader-ai-msg-status').allInnerTexts();
check('finish_reason=length 显示截断', truncateStatus.includes('达到长度上限'), truncateStatus.join('|'));

await closePanel();
await openPanel();
await wait(600);
check('重开面板恢复最近会话', (await page.locator('.reader-ai-msg').count()) >= 2);
await page.click('.reader-ai-head [aria-label="历史对话"]');
await wait(350);
check('历史列表显示本书会话', (await page.locator('.reader-ai-history-row').count()) >= 3);
await shot('05-txt-history');
await page.click('.reader-ai-history-row .reader-ai-history-open');
await wait(450);
check('历史会话可打开', (await page.locator('.reader-ai-msg').count()) >= 2);
await page.keyboard.press('Escape');
await wait(500);
check('Escape 关闭 AI 面板', (await page.locator('.reader-ai-panel').count()) === 0);

await page.click('.reader-tools button[aria-label="阅读助手"]');
await wait(450);
await page.click('.reader-ai-head [aria-label="新建会话"]');
await wait(250);
check('无选区打开显示空态', (await page.locator('.reader-ai-empty').count()) === 1);
await closePanel();

const budget = await page.evaluate(async () => {
  const module = await import('/src/services/aiContext.ts');
  const long = '这是一段很长的上下文字'.repeat(2000);
  const built = module.buildAiContext({
    book: { title: '压力测试书', author: '测试', format: 'txt' },
    selection: { text: long, paragraphText: long, contextBefore: long, contextAfter: long, chapterTitle: '长章节' },
    chapterTitle: '长章节',
    mode: 'ask',
    question: '请总结这一大段内容，尽量简短。',
    history: [],
    settings: {
      providerId: 'default',
      baseUrl: 'http://127.0.0.1:8798/v1',
      model: 'mock-readflow',
      temperature: 0.3,
      maxOutputTokens: 1200,
      contextBudget: 2000,
    },
  });
  return { estimated: built.estimatedTokens, effective: 1600, promptLength: built.messages.at(-1).content.length };
});
check('上下文裁剪不超过有效预算', budget.estimated <= budget.effective, JSON.stringify(budget));

// ---------- EPUB ----------
await closePanel();
await openBook(epubBook);
const epubSelected = await selectEpub();
await wait(750);
check('EPUB 划词 AI 工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, epubSelected.trim());
await page.locator('.reader-selection-menu button', { hasText: '翻译' }).click();
await waitAssistant(1);
await wait(500);
check('EPUB 翻译回答正确', (await page.locator('.reader-ai-msg.assistant').innerText()).includes('模拟译文'));
const epubRecord = latestMockRecord();
check('EPUB 请求含章节与段落', (epubRecord?.messages?.at(-1)?.content ?? '').includes('《ReadFlow 验证样书》') && (epubRecord?.messages?.at(-1)?.content ?? '').includes('【所在段落】'));
await shot('06-epub-translate');
check('本书会话与 TXT 隔离', (await dev((id) => window.__readflowDev.aiConversations(id), epubBook.id)).length === 1 && (await dev((id) => window.__readflowDev.aiConversations(id), txtBook.id)).length >= 4);
await closePanel();

// ---------- PDF ----------
await openBook(pdfBook);
await page.waitForSelector('.pdf-text-layer span', { timeout: 15000 });
await wait(1000);
const pdfSelected = await selectPdf();
await wait(650);
check('PDF 划词 AI 工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, pdfSelected);
await page.locator('.reader-selection-menu button', { hasText: '提问' }).click();
await wait(450);
check('提问模式不自动发送', (await page.locator('.reader-ai-msg').count()) === 0);
await page.locator('.reader-ai-input').fill('这段文字讲了什么？');
await page.locator('.reader-ai-input').press('Enter');
await waitAssistant(1);
await wait(500);
const pdfRecord = latestMockRecord();
check('PDF 请求含页面段落文本', (pdfRecord?.messages?.at(-1)?.content ?? '').includes('【所在段落】') && (pdfRecord?.messages?.at(-1)?.content ?? '').includes('阅读是一种安静的力量'));
await shot('07-pdf-ask');
await closePanel();

// ---------- Markdown ----------
await openBook(mdBook);
const mdSelected = await selectText();
await wait(500);
check('Markdown 划词 AI 工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, mdSelected);
await page.locator('.reader-selection-menu button', { hasText: '总结' }).click();
await waitAssistant(1);
await wait(500);
const mdRecord = latestMockRecord();
check('Markdown 请求含总结任务', (mdRecord?.messages?.at(-1)?.content ?? '').includes('《ReadFlow Markdown 样本》') && (mdRecord?.messages?.at(-1)?.content ?? '').includes('请用 3–5 条要点总结'));
await shot('08-md-summary');
await closePanel();

// ---------- 断网阅读不受影响 ----------
await dev((id) => window.__readflowDev.resetProgress(id), pdfBook.id);
await openBook(pdfBook);
await page.waitForSelector('.pdf-text-layer span', { timeout: 15000 });
await wait(1000);
const offlineSelected = await selectPdf();
await wait(500);
await page.locator('.reader-selection-menu button', { hasText: '解释' }).click();
mock.kill();
await sleep(900);
await wait(350);
const offlineError = await page.locator('.reader-ai-error').innerText().catch(() => '');
check('断网时 AI 显示连接错误', offlineError.includes('无法连接 AI 服务'), offlineError.replace(/\n/g, ' | '));
await shot('09-offline-error');
await closePanel();
check('断网后 PDF 仍可阅读', (await page.locator('.pdf-scroll').count()) === 1);
const prevPage = page.locator('.reader-nav-btn', { hasText: '上一页' });
for (let i = 0; i < 12 && (await prevPage.isEnabled().catch(() => false)); i += 1) {
  await prevPage.click();
  await wait(400);
}
const beforeFooter = await footer();
await page.locator('.reader-nav-btn', { hasText: '下一页' }).click();
await wait(900);
const afterFooter = await footer();
check('断网后翻页仍可用', beforeFooter !== afterFooter && /第 2 \/ 8 页/.test(afterFooter), `${beforeFooter} -> ${afterFooter}`);

const afterAnnotations = await dev((id) => window.__readflowDev.annotations(id), txtBook.id);
check('AI 流程未改动标注', beforeAnnotations.length === afterAnnotations.length, `${beforeAnnotations.length} -> ${afterAnnotations.length}`);

for (const book of [txtBook, epubBook, pdfBook, mdBook]) {
  await dev((id) => window.__readflowDev.clearAiConversations(id), book.id);
}
check('AI 会话测试数据已清空', (await dev((id) => window.__readflowDev.aiConversations(id), txtBook.id)).length === 0);

check('全流程无控制台错误', errors.length === 0, errors.slice(0, 5).join(' | '));

fs.writeFileSync(
  path.join(OUT, 'e2e-result.json'),
  JSON.stringify({ total: results.length, passed: results.filter((item) => item.ok).length, results, errors }, null, 2),
);
console.log(`\nTOTAL ${results.length} PASS ${results.filter((item) => item.ok).length} FAIL ${results.filter((item) => !item.ok).length}`);
mock.kill();
await browser.close();
process.exit(results.some((item) => !item.ok) ? 1 : 0);
