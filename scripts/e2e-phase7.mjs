import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase7');
const SHOTS = path.join(OUT, 'e2e');
const PORT = 8798;
const BASE = 'http://localhost:1420';
const MOCK_LOG = path.join(OUT, 'mock-ai-notes-e2e.log');
fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(MOCK_LOG, { force: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
const toastText = async () => (await page.locator('.toast').last().innerText().catch(() => '')).trim();
const gotoNotes = async () => {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  }
  if (page.url().includes('/notes')) {
    await page.click('a.nav-item[href="/notes"]').catch(() => {});
  } else {
    await page.click('a.nav-item[href="/notes"]').catch(() => {});
  }
  await wait(700);
  await page.waitForSelector('.notes-view', { timeout: 15000 });
};
const gotoReader = async (book) => {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  } else {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(500);
  }
  await dev((id) => window.__readflowDev.resetProgress(id), book.id);
  await page.locator('.book-card, .book-row', { hasText: book.title }).first().click();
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

async function selectText(selector = '.text-content p') {
  return dev((target) => {
    const block = document.querySelector(target);
    if (!block) return '';
    const range = document.createRange();
    range.selectNodeContents(block);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    return range.toString();
  }, selector);
}

async function selectPdf() {
  await page.locator('.pdf-text-layer span').first().waitFor({ timeout: 15000 });
  return dev(() => {
    const span = document.querySelector('.pdf-text-layer span');
    const node = span?.firstChild;
    if (!span || !node) return '';
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.querySelector('.pdf-scroll')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    return range.toString();
  });
}

async function selectEpub() {
  await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 20000 });
  return dev(() => {
    const frame = document.querySelector('.reader-viewport iframe');
    const doc = frame?.contentDocument;
    const block = doc?.querySelector('h1, p');
    const node = block?.firstChild;
    if (!block || !node) return '';
    const range = doc.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(16, node.textContent?.length ?? 0));
    const selection = frame.contentWindow?.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    doc.dispatchEvent(new Event('selectionchange'));
    return range.toString();
  });
}

const books = await dev(() => window.__readflowDev.list());
const byTitle = (keyword) => books.find((book) => book.title.includes(keyword));
const txtBook = byTitle('TXT 样本');
const pdfBook = byTitle('PDF 多页样本');
const epubBook = byTitle('验证样书');
if (!txtBook || !pdfBook || !epubBook) throw new Error('缺少测试书籍');

// ---------- 准备 ----------
await page.goto(`${BASE}/notes`);
await wait(600);
await dev(() => window.__readflowDev.clearNotes());
const existingTxtAnnotations = await dev((id) => window.__readflowDev.annotations(id), txtBook.id);
for (const annotation of existingTxtAnnotations) {
  await dev((id) => window.__readflowDev.deleteAnnotation(id), annotation.id);
}
for (const book of [txtBook, pdfBook, epubBook]) {
  await dev((id) => window.__readflowDev.clearAiConversations(id), book.id);
}
await dev((id) => window.__readflowDev.resetProgress(id), txtBook.id);
await page.evaluate(async (port) => {
  const service = await import('/src/services/aiService.ts');
  await service.saveAiSettings({
    providerId: 'default',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-readflow',
    temperature: 0.3,
    maxOutputTokens: 1200,
    contextBudget: 2000,
  });
  await service.setAiKey('mock-key');
}, PORT);
await page.goto(`${BASE}/notes`);
await wait(800);

check('笔记页可打开', (await page.locator('.notes-view').count()) === 1, page.url());
check('笔记页初始为空', (await page.locator('.note-card').count()) === 0);
check('空态标题与入口正确', (await page.locator('.state-panel h3, .notes-view h3').innerText().catch(() => '')).includes('还没有阅读笔记'));
check('空态说明包含摘录与 AI 入口', (await page.locator('.notes-view').innerText()).includes('AI 回答下点“存为笔记”'));
await shot('00-notes-empty');

// ---------- 新建：Markdown、书籍、章节、预览 ----------
await openEditor();
check('新建弹窗打开', (await page.locator('.note-editor').count()) === 1);
check('弹窗标题为新建笔记', (await page.locator('.modal-head h3').innerText()) === '新建笔记');
const titleInput = page.locator('.note-field input').nth(0);
const chapterInput = page.locator('.note-field input').nth(1);
await titleInput.fill('阅读方法');
await page.locator('.note-field select').selectOption({ label: txtBook.title });
await chapterInput.fill('第一章 本地阅读');
const noteMarkdown = [
  '## 阅读方法',
  '',
  '- 先看结构，再读细节',
  '- 用自己的话复述',
  '',
  '> 好的阅读工具应当安静地退到内容背后。',
  '',
  '```ts',
  'const quiet = true;',
  '```',
  '',
  '<script>window.__xss = 1</script>',
].join('\n');
await page.locator('.note-textarea').fill(noteMarkdown);
check('编辑器显示字数', (await page.locator('.note-count').innerText()).includes(String(noteMarkdown.length)));
await page.locator('.note-tab', { hasText: '预览' }).click();
await wait(500);
check('预览渲染二级标题', (await page.locator('.note-preview h2').innerText()) === '阅读方法');
check('预览渲染无序列表', (await page.locator('.note-preview li').count()) === 2);
check('预览渲染引用', (await page.locator('.note-preview blockquote').innerText()).includes('安静地退到内容背后'));
check('预览渲染代码块', (await page.locator('.note-preview pre code').innerText()).includes('const quiet = true;'));
check('预览不执行原始 HTML', (await page.locator('.note-preview script').count()) === 0 && (await dev(() => window.__xss)) === undefined);
await page.locator('.note-tab', { hasText: '编辑' }).click();
await page.locator('.note-textarea').focus();
await page.keyboard.press('Control+S');
await wait(900);
check('Ctrl+S 保存并关闭弹窗', (await page.locator('.note-editor').count()) === 0);
check('新建后出现一条笔记', (await page.locator('.note-card').count()) === 1);
const firstNote = (await dev(() => window.__readflowDev.notes()))[0];
check('笔记已写入数据库', Boolean(firstNote?.id) && firstNote.title === '阅读方法', JSON.stringify({ id: firstNote?.id, title: firstNote?.title }));
check('笔记书名与章节已保存', firstNote.bookId === txtBook.id && firstNote.bookTitle === txtBook.title && firstNote.chapterTitle === '第一章 本地阅读');
check('手工笔记无原文 locator', firstNote.locator === null && firstNote.annotationId === null);
check('列表展示 Markdown 摘要', (await page.locator('.note-card-excerpt').innerText()).includes('先看结构'));
check('列表展示书名与章节', (await page.locator('.note-card').innerText()).includes(txtBook.title) && (await page.locator('.note-card').innerText()).includes('第一章 本地阅读'));
await shot('01-note-created');

// ---------- 持久化、编辑 ----------
await page.reload();
await wait(900);
check('刷新后笔记仍在', (await page.locator('.note-card').count()) === 1);
await page.locator('.note-card button[aria-label="编辑笔记"]').click();
await wait(500);
check('编辑弹窗回填标题', (await page.locator('.note-field input').nth(0).inputValue()) === '阅读方法');
check('编辑弹窗回填正文', (await page.locator('.note-textarea').inputValue()).includes('好的阅读工具'));
await page.locator('.note-field input').nth(0).fill('阅读方法（修订）');
await page.locator('.note-textarea').fill('## 修订后的方法\n\n- 先提问\n- 再阅读\n- 最后复述');
await page.locator('.note-tab', { hasText: '预览' }).click();
await wait(450);
check('编辑预览跟随正文', (await page.locator('.note-preview h2').innerText()) === '修订后的方法');
await page.locator('.modal-foot button', { hasText: '保存修改' }).click();
await wait(900);
check('编辑保存后列表更新', (await page.locator('.note-card-title').innerText()) === '阅读方法（修订）');
const editedAt = await dev(async () => {
  const notes = await window.__readflowDev.notes();
  return notes[0] || null;
});
check('编辑后正文持久化', editedAt.contentMd.includes('最后复述') && editedAt.title === '阅读方法（修订）');

// ---------- 搜索、按书筛选 ----------
await page.locator('.notes-search input').fill('最后复述');
await wait(350);
check('正文关键词搜索命中', (await page.locator('.note-card').count()) === 1);
await page.locator('.notes-search input').fill('不存在的关键词');
await wait(350);
check('搜索无结果显示专用空态', (await page.locator('.notes-filter-empty').count()) === 1);
await page.locator('.notes-filter-empty button', { hasText: '清除筛选' }).click();
await wait(350);
check('清除筛选后恢复', (await page.locator('.note-card').count()) === 1);
await page.locator('.notes-book-filter').selectOption({ label: pdfBook.title });
await wait(350);
check('按书筛选无关联项为空', (await page.locator('.note-card').count()) === 0 && (await page.locator('.notes-filter-empty').count()) === 1);
await page.locator('.notes-book-filter').selectOption({ label: txtBook.title });
await wait(350);
check('按书筛选命中关联笔记', (await page.locator('.note-card').count()) === 1);

// ---------- 未关联笔记与删除确认 ----------
await page.locator('.notes-book-filter').selectOption('');
await wait(250);
await openEditor();
await page.locator('.note-field input').nth(0).fill('独立想法');
await page.locator('.note-textarea').fill('这条笔记不关联任何书，用来记录跨书的想法。');
await saveEditor();
check('未关联笔记创建成功', (await page.locator('.note-card').count()) === 2);
const unlinked = (await dev(() => window.__readflowDev.notes())).find((note) => note.title === '独立想法');
check('未关联笔记 bookId 为空', unlinked && unlinked.bookId === null && unlinked.bookTitle === null);
const unlinkedCard = page.locator('.note-card', { hasText: '独立想法' });
check('未关联笔记显示位置不可用', (await unlinkedCard.innerText()).includes('未记录原文位置'));
check('未关联笔记跳转禁用', await unlinkedCard.locator('button[aria-label="跳回原文"]').isDisabled());
await unlinkedCard.locator('button[aria-label="删除笔记"]').click();
await wait(400);
check('删除确认弹窗出现', (await page.locator('.modal-head h3').innerText()) === '删除笔记');
await page.locator('.modal-foot button', { hasText: '取消' }).click();
await wait(350);
check('取消删除后笔记保留', (await page.locator('.note-card').count()) === 2);
await unlinkedCard.locator('button[aria-label="删除笔记"]').click();
await wait(350);
await page.locator('.modal-foot button', { hasText: '删除笔记' }).click();
await wait(800);
check('确认删除后仅剩一条', (await page.locator('.note-card').count()) === 1);
check('删除后数据库同步', (await dev(() => window.__readflowDev.notes())).length === 1);

// ---------- TXT 选区存笔记 ----------
await gotoReader(txtBook);
const txtQuote = await selectText();
await wait(600);
check('TXT 划词工具条含笔记入口', (await page.locator('.reader-selection-menu').innerText()).includes('笔记'), txtQuote);
await page.locator('.reader-selection-menu button', { hasText: '笔记' }).click();
await wait(500);
check('选区笔记弹窗打开', (await page.locator('.note-editor').count()) === 1);
check('选区笔记显示已关联原文', (await page.locator('.note-link-banner').count()) === 1);
const seedTitle = await page.locator('.note-field input').nth(0).inputValue();
const seedChapter = await page.locator('.note-field input').nth(1).inputValue();
check('选区笔记预填标题与章节', seedTitle.startsWith('摘录 ·') && seedChapter === '第一章 本地阅读', `${seedTitle} / ${seedChapter}`);
const seedContent = await page.locator('.note-textarea').inputValue();
check('选区笔记预填原文引用', seedContent.includes(txtQuote) && seedContent.includes('> 「'), seedContent.slice(0, 80));
check('选区笔记锁定关联书籍', await page.locator('.note-field select').isDisabled());
await page.locator('.note-field input').nth(0).fill('TXT 选区摘录');
await saveEditor();
const txtNote = (await dev(() => window.__readflowDev.notes())).find((note) => note.title === 'TXT 选区摘录');
check('TXT 选区笔记落库', Boolean(txtNote?.id));
check('TXT 选区笔记 locator 正确', txtNote?.locator?.format === 'txt' && txtNote?.locator?.charOffset === 0 && txtNote?.chapterTitle === '第一章 本地阅读', JSON.stringify(txtNote?.locator));
check('TXT 选区笔记保存后阅读器仍在', (await page.locator('.text-content').count()) === 1);
await shot('02-txt-note-saved');

// ---------- 笔记跳回原文 ----------
await gotoNotes();
const txtCard = page.locator('.note-card', { hasText: 'TXT 选区摘录' });
check('笔记页出现选区摘录', (await txtCard.count()) === 1);
await txtCard.locator('.note-jump-link').click();
await waitReader();
await wait(900);
check('跳回原文 URL 带 note 参数', page.url().includes(`note=${txtNote.id}`), page.url());
check('跳回原文 toast 提示', (await toastText()).includes('已回到笔记引用的位置'));
check('跳回后定位到引用章节', (await page.locator('.reader-footer-meta').innerText()).includes('第一章'));
await shot('03-note-jump');

// ---------- 标注面板存笔记 ----------
const beforeAnnotationCount = (await dev((id) => window.__readflowDev.annotations(id), txtBook.id)).length;
await selectText();
await wait(500);
await page.locator('.reader-selection-menu .reader-color-dot').first().click();
await wait(600);
check('高亮已创建', (await dev((id) => window.__readflowDev.annotations(id), txtBook.id)).length === beforeAnnotationCount + 1);
await page.click('.reader-tools button[aria-label="标注"]');
await wait(500);
const annotationRow = page.locator('.reader-annotation').first();
check('标注面板显示高亮项', (await annotationRow.count()) === 1);
await annotationRow.locator('button[aria-label="存为笔记"]').click();
await wait(500);
check('标注存笔记弹窗打开', (await page.locator('.note-editor').count()) === 1);
check('标注存笔记预填原文', (await page.locator('.note-textarea').inputValue()).includes('> 「'));
check('标注存笔记关联标注', Boolean((await page.locator('.note-link-banner').count())));
await page.locator('.note-field input').nth(0).fill('标注转笔记');
await saveEditor();
const annotationNote = (await dev(() => window.__readflowDev.notes())).find((note) => note.title === '标注转笔记');
const annotationsAfter = await dev((id) => window.__readflowDev.annotations(id), txtBook.id);
const latestAnnotation = annotationsAfter.find((annotation) => annotation.id === annotationNote?.annotationId);
check('标注笔记落库并带 annotationId', Boolean(annotationNote?.annotationId) && Boolean(latestAnnotation?.id), `${annotationNote?.annotationId} / ${latestAnnotation?.id}`);
check('标注笔记 locator 与标注一致', JSON.stringify(annotationNote?.locator) === JSON.stringify(latestAnnotation?.locator));
await page.click('.reader-notes-panel [aria-label="关闭标注"]').catch(() => {});
await wait(400);

// ---------- AI 回答存笔记 ----------
await selectText();
await wait(600);
await page.locator('.reader-selection-menu button', { hasText: '解释' }).click();
await page.waitForFunction(() => document.querySelector('.reader-ai-note-btn'), null, { timeout: 20000 });
const assistantText = (await page.locator('.reader-ai-msg.assistant').last().innerText()).replace(/存为笔记/g, '').trim();
check('AI 解释回答已生成', assistantText.length > 10, assistantText.slice(0, 60));
await page.locator('.reader-ai-note-btn').last().click();
await wait(500);
check('AI 存笔记弹窗打开', (await page.locator('.note-editor').count()) === 1);
const aiSeedContent = await page.locator('.note-textarea').inputValue();
check('AI 笔记包含问题与回答', aiSeedContent.includes('**问题**') && aiSeedContent.includes('**回答**') && aiSeedContent.includes('> 「'));
await page.locator('.note-field input').nth(0).fill('AI 解释笔记');
await saveEditor();
check('AI 笔记保存后面板关闭', (await page.locator('.reader-ai-panel').count()) === 0);
const aiNote = (await dev(() => window.__readflowDev.notes())).find((note) => note.title === 'AI 解释笔记');
check('AI 笔记落库', Boolean(aiNote?.id));
check('AI 笔记 locator 已压缩', aiNote?.locator?.format === 'txt' && aiNote?.locator?.charOffset === 0 && !('rects' in (aiNote?.locator ?? {})), JSON.stringify(aiNote?.locator));
check('AI 笔记引用与回答完整', aiNote?.contentMd.includes('**回答**') && aiNote?.contentMd.includes('模拟解释'), (aiNote?.contentMd ?? '').slice(0, 100));
await shot('04-ai-note-saved');

// ---------- PDF 选笔记 ----------
await gotoReader(pdfBook);
const pdfQuote = await selectPdf();
await wait(600);
check('PDF 划词工具条含笔记入口', (await page.locator('.reader-selection-menu').innerText()).includes('笔记'), pdfQuote);
await page.locator('.reader-selection-menu button', { hasText: '笔记' }).click();
await wait(500);
await page.locator('.note-field input').nth(0).fill('PDF 页面摘录');
await saveEditor();
const pdfNote = (await dev(() => window.__readflowDev.notes())).find((note) => note.title === 'PDF 页面摘录');
check('PDF 笔记 locator 带页码', pdfNote?.locator?.format === 'pdf' && pdfNote?.locator?.page === 1, JSON.stringify(pdfNote?.locator));
await gotoNotes();
await page.locator('.note-card', { hasText: 'PDF 页面摘录' }).locator('.note-jump-link').click();
await waitReader();
await page.waitForFunction(
  () => {
    const pages = document.querySelectorAll('.pdf-page').length;
    return pages > 0 && document.querySelectorAll('.pdf-text-layer').length === pages;
  },
  null,
  { timeout: 15000 },
).catch(() => {});
await wait(600);
check('PDF 笔记跳回 PDF 原文', page.url().includes(`note=${pdfNote.id}`) && (await page.locator('.pdf-page').count()) > 0, page.url());
check('PDF 跳转后 toast 正常', (await toastText()).includes('已回到笔记引用的位置'));
await shot('05-pdf-note-jump');

// ---------- EPUB 选笔记 ----------
await gotoReader(epubBook);
const epubQuote = await selectEpub();
await wait(700);
if (await page.locator('.reader-selection-menu').count()) {
  check('EPUB 划词工具条含笔记入口', (await page.locator('.reader-selection-menu').innerText()).includes('笔记'), epubQuote);
  await page.locator('.reader-selection-menu button', { hasText: '笔记' }).click();
  await wait(500);
  await page.locator('.note-field input').nth(0).fill('EPUB 章节摘录');
  await saveEditor();
  const epubNote = (await dev(() => window.__readflowDev.notes())).find((note) => note.title === 'EPUB 章节摘录');
  check('EPUB 笔记 locator 带 anchor', epubNote?.locator?.format === 'epub' && Boolean(epubNote?.locator?.anchor), JSON.stringify(epubNote?.locator));
  await gotoNotes();
  await page.locator('.note-card', { hasText: 'EPUB 章节摘录' }).locator('.note-jump-link').click();
  await waitReader();
  await wait(900);
  check('EPUB 笔记跳回原文', page.url().includes(`note=${epubNote.id}`) && (await page.locator('.reader-viewport iframe').count()) === 1);
} else {
  check('EPUB 划词工具条含笔记入口', false, 'EPUB 选区未触发工具条');
}

// ---------- 重载后总数、清理 ----------
await gotoNotes();
const finalCount = (await dev(() => window.__readflowDev.notes())).length;
check('阶段内笔记数量符合预期', finalCount >= 5, `notes=${finalCount}`);
check('笔记页卡片数量与数据库一致', (await page.locator('.note-card').count()) === finalCount);
check('笔记全文搜索跨书可用', await (async () => {
  await page.locator('.notes-search input').fill('最后复述');
  await wait(350);
  return (await page.locator('.note-card').count()) >= 1;
})());
await shot('06-notes-final');

await dev(() => window.__readflowDev.clearNotes());
for (const book of [txtBook, pdfBook, epubBook]) {
  await dev((id) => window.__readflowDev.clearAiConversations(id), book.id);
}
const annotations = await dev((id) => window.__readflowDev.annotations(id), txtBook.id);
for (const annotation of annotations) {
  await dev((id) => window.__readflowDev.deleteAnnotation(id), annotation.id);
}
await dev((id) => window.__readflowDev.resetProgress(id), txtBook.id);
await page.evaluate(async () => {
  const service = await import('/src/services/aiService.ts');
  await service.saveAiSettings({
    providerId: 'default',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    temperature: 0.3,
    maxOutputTokens: 1200,
    contextBudget: 2000,
  });
  await service.deleteAiKey();
});
check('笔记测试数据已清空', (await dev(() => window.__readflowDev.notes())).length === 0);
check('AI 测试 Key 已删除', await dev(async () => {
  const service = await import('/src/services/aiService.ts');
  return !(await service.hasAiKey());
}));
check('AI 配置恢复默认', await dev(async () => {
  const service = await import('/src/services/aiService.ts');
  const settings = await service.loadAiSettings();
  return settings.baseUrl === 'https://api.openai.com/v1' && settings.model === 'gpt-4o-mini';
}));
check('全流程无控制台错误', errors.length === 0, errors.slice(0, 5).join(' | '));

fs.writeFileSync(
  path.join(OUT, 'e2e-result.json'),
  JSON.stringify({ total: results.length, passed: results.filter((item) => item.ok).length, results, errors }, null, 2),
);
console.log(`\nTOTAL ${results.length} PASS ${results.filter((item) => item.ok).length} FAIL ${results.filter((item) => !item.ok).length}`);
mock.kill();
await browser.close();
process.exit(results.some((item) => !item.ok) ? 1 : 0);
