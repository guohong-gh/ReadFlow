import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase5');
const SHOTS = path.join(OUT, 'e2e');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('ReadFlow 开发页面未找到');
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));

const dev = (fn, ...args) => page.evaluate(fn, ...args);
const wait = (ms = 600) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
const waitReader = () =>
  page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
const bookSelector = async () => ((await page.locator('.book-card').count()) ? '.book-card' : '.book-row');

async function ensureShelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  } else {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(400);
  }
}

async function openBook(title, id) {
  await ensureShelf();
  if (id) await dev((value) => window.__readflowDev.resetProgress(value), id);
  const selector = await bookSelector();
  const card = page.locator(selector, { hasText: title }).first();
  await card.click();
  await wait(450);
  check(`${title} 详情可开始阅读`, (await page.locator('.detail-read-btn').count()) === 1);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
}

async function openNotes() {
  if (!(await page.locator('.reader-notes-panel').count())) {
    await page.click('.reader-tools button[aria-label="标注"]');
    await wait(350);
  }
}

async function closeNotes() {
  if (await page.locator('.reader-notes-panel').count()) {
    await page.click('.reader-notes-panel [aria-label="关闭标注"]');
    await wait(300);
  }
}

async function allAnnotationCount(books) {
  let total = 0;
  for (const book of books) {
    total += (await dev((id) => window.__readflowDev.annotations(id), book.id)).length;
  }
  return total;
}

async function clearAllAnnotations(books) {
  for (const book of books) {
    const list = await dev((id) => window.__readflowDev.annotations(id), book.id);
    for (const item of list) {
      await dev((id) => window.__readflowDev.deleteAnnotation(id), item.id);
    }
  }
}

await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
const baselineSamples = [
  { title: 'ReadFlow TXT 样本', file: 'ReadFlow TXT 样本.txt' },
  { title: 'ReadFlow PDF 多页样本', file: 'ReadFlow PDF 多页样本.pdf' },
  { title: 'ReadFlow 验证样书', file: 'ReadFlow 验证样书.epub' },
  { title: 'ReadFlow Markdown 样本', file: 'ReadFlow Markdown 样本.md' },
];
async function ensureBaseline(sample) {
  const list = await dev(() => window.__readflowDev.list());
  if (list.some((book) => book.title === sample.title)) return;
  const imported = await dev(
    (file) => window.__readflowDev.importPaths([file]),
    path.join(ROOT, 'testdata', sample.file),
  );
  check(`补齐基线 ${sample.title}`, imported.imported === 1, JSON.stringify(imported));
  await wait(500);
}
for (const sample of baselineSamples) await ensureBaseline(sample);
const seeded = await dev(() => window.__readflowDev.list());
if (seeded.length < 5) {
  const imported = await dev(
    (file) => window.__readflowDev.importPaths([file]),
    path.join(ROOT, 'testdata', 'ReadFlow PDF 样本.pdf'),
  );
  check('补齐第 5 本基线', imported.imported === 1, JSON.stringify(imported));
  await wait(500);
}

const books = await dev(() => window.__readflowDev.list());
const byTitle = (title) => books.find((book) => book.title === title);
const txtBook = byTitle('ReadFlow TXT 样本');
const pdfBook = byTitle('ReadFlow PDF 多页样本');
const epubBook = byTitle('ReadFlow 验证样书');
const mdBook = byTitle('ReadFlow Markdown 样本');
check('书库基线为 5 本', books.length === 5, `books=${books.length}`);
for (const book of [txtBook, pdfBook, epubBook, mdBook]) {
  check(`基线包含 ${book?.title}`, Boolean(book), book?.id ?? 'missing');
}
if (!txtBook || !pdfBook || !epubBook || !mdBook) throw new Error('基线书籍缺失');

await ensureShelf();
await clearAllAnnotations(books);
check('测试前标注清零', (await allAnnotationCount(books)) === 0);
await dev((id) => window.__readflowDev.resetProgress(id), pdfBook.id);

// ---------- TXT ----------
await openBook(txtBook.title, txtBook.id);
check('TXT 阅读页渲染', (await page.locator('.text-content').count()) === 1);
check('TXT 初始无高亮', (await page.locator('.text-content mark.reader-hl').count()) === 0);
const txtSelected = await dev(() => {
  const block = document.querySelector('.text-content p');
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
});
await wait(450);
check('TXT 划词工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, txtSelected);
check('工具条五色齐全', (await page.locator('.reader-color-dot').count()) === 5);
await shot('01-txt-selection');
await page.click('.reader-color-dot.is-green');
await wait(650);
check('TXT 高亮写入并渲染', (await page.locator('.text-content mark.reader-hl').count()) === 1);
check('TXT 高亮角标为 1', (await page.locator('.reader-count').innerText()) === '1');
await page.locator('.text-content mark.reader-hl').first().click();
await wait(400);
check('TXT 点击高亮打开批注弹窗', (await page.locator('.modal').count()) === 1);
await page.fill('.reader-note-input', '测试批注：好的阅读工具应当安静地退到内容背后。');
await page.click('.modal .btn-primary');
await wait(700);
check('TXT 批注保存后关闭弹窗', (await page.locator('.modal').count()) === 0);
check('TXT 批注高亮带 is-note', (await page.locator('.text-content mark.reader-hl.is-note').count()) === 1);
const txtMark = page.locator('.text-content mark.reader-hl').first();
const txtMarkStyle = await txtMark.evaluate((el) => ({
  shadow: getComputedStyle(el).boxShadow,
  background: getComputedStyle(el).backgroundColor,
}));
check('TXT 高亮底部色带为 3px', txtMarkStyle.shadow.includes('3px'), txtMarkStyle.shadow);
await txtMark.hover();
await wait(350);
check('TXT 悬停标注出现浮层', (await page.locator('.reader-annotation-tip').count()) === 1);
const txtTipText = await page.locator('.reader-annotation-tip').innerText();
check(
  'TXT 浮层显示类型、原文与批注',
  txtTipText.includes('批注') && txtTipText.includes('测试批注') && txtTipText.includes('好的阅读工具'),
  txtTipText.replace(/\n/g, ' | '),
);
await shot('02a-txt-hover');
await page.mouse.move(12, 420);
await wait(280);
check('TXT 移出标注后浮层消失', (await page.locator('.reader-annotation-tip').count()) === 0);
await openNotes();
const txtPanelText = await page.locator('.reader-notes-panel').innerText();
check('TXT 标注面板显示批注', txtPanelText.includes('测试批注') && txtPanelText.includes('批注'), txtPanelText.replace(/\n/g, ' | '));
await shot('02-txt-note-panel');
await closeNotes();
await page.click('.reader-tools button[aria-label="书签"]');
await wait(600);
check('TXT 书签按钮进入激活态', (await page.locator('.reader-tools button[aria-label="书签"]').getAttribute('class')).includes('active'));
check('TXT 书签后角标为 2', (await page.locator('.reader-count').innerText()) === '2');
await openNotes();
const txtPanelWithBookmark = await page.locator('.reader-notes-panel').innerText();
check('TXT 面板出现书签项', txtPanelWithBookmark.includes('书签'), txtPanelWithBookmark.replace(/\n/g, ' | '));
await shot('03-txt-bookmark-panel');
await closeNotes();
await dev((id) => window.__readflowDev.resetProgress(id), txtBook.id);

await ensureShelf();
await page.locator((await bookSelector()), { hasText: txtBook.title }).first().click();
await wait(450);
await page.click('.detail-read-btn');
await waitReader();
await wait(900);
check('TXT 重开后高亮仍在', (await page.locator('.text-content mark.reader-hl').count()) === 1);
check('TXT 重开后书签仍在', (await page.locator('.reader-tools button[aria-label="书签"]').getAttribute('class')).includes('active'));
check('TXT 重开后角标为 2', (await page.locator('.reader-count').innerText()) === '2');
await shot('04-txt-reopen');
await openNotes();
const txtRow = page.locator('.reader-annotation', { hasText: '测试批注' }).first();
await txtRow.locator('[aria-label="删除标注"]').click();
await wait(400);
check('TXT 删除确认弹窗出现', (await page.locator('.modal').count()) === 1);
await page.click('.modal-foot button:has-text("删除")');
await wait(650);
check('TXT 批注删除后高亮消失', (await page.locator('.text-content mark.reader-hl').count()) === 0);
check('TXT 删除批注后仅剩书签', (await page.locator('.reader-count').innerText()) === '1');
await closeNotes();
await page.click('.reader-tools button[aria-label="书签"]');
await wait(600);
check('TXT 再次点击移除书签', (await page.locator('.reader-tools button[aria-label="书签"]').getAttribute('class')).includes('active') === false);
check('TXT 标注全部清空', (await dev((id) => window.__readflowDev.annotations(id), txtBook.id)).length === 0);

// ---------- PDF ----------
await openBook(pdfBook.title, pdfBook.id);
await page.waitForSelector('.pdf-text-layer span', { timeout: 15000 });
await wait(1200);
const pdfSelected = await dev(() => {
  const span = document.querySelector('.pdf-text-layer span');
  const node = span?.firstChild;
  if (!span || !node) return null;
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(10, node.textContent?.length ?? 0));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const scroll = document.querySelector('.pdf-scroll');
  scroll?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return { text: selection?.toString(), rect: range.getBoundingClientRect().toJSON() };
});
await wait(500);
check('PDF 划词工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, JSON.stringify(pdfSelected));
await page.click('.reader-color-dot.is-pink');
await wait(700);
check('PDF 高亮 overlay 渲染', (await page.locator('.reader-pdf-hl').count()) === 1);
check('PDF 高亮角标为 1', (await page.locator('.reader-count').innerText()) === '1');
await shot('05-pdf-highlight');
const pdfBox = await page.locator('.reader-pdf-hl').first().boundingBox();
if (pdfBox) await page.mouse.click(pdfBox.x + pdfBox.width / 2, pdfBox.y + pdfBox.height / 2);
await wait(400);
check('PDF 点击高亮打开批注弹窗', (await page.locator('.modal').count()) === 1);
await page.fill('.reader-note-input', 'PDF 批注：阅读的深度取决于停留的时间。');
await page.click('.modal .btn-primary');
await wait(700);
check('PDF 批注高亮带 is-note', (await page.locator('.reader-pdf-hl.is-note').count()) === 1);
check('PDF 高亮批注后角标为 1', (await page.locator('.reader-count').innerText()) === '1');
const pdfMarkStyle = await page.locator('.reader-pdf-hl').first().evaluate((el) => getComputedStyle(el).boxShadow);
check('PDF 高亮底部色带为 3px', pdfMarkStyle.includes('3px'), pdfMarkStyle);
const pdfHoverBox = await page.locator('.reader-pdf-hl').first().boundingBox();
if (pdfHoverBox) await page.mouse.move(pdfHoverBox.x + pdfHoverBox.width / 2, pdfHoverBox.y + pdfHoverBox.height / 2);
await wait(350);
check('PDF 悬停标注出现浮层', (await page.locator('.reader-annotation-tip').count()) === 1);
check(
  'PDF 浮层显示批注内容',
  (await page.locator('.reader-annotation-tip').innerText()).includes('PDF 批注'),
  (await page.locator('.reader-annotation-tip').innerText()).replace(/\n/g, ' | '),
);
await shot('06a-pdf-hover');
await openNotes();
check('PDF 面板显示批注', (await page.locator('.reader-notes-panel').innerText()).includes('PDF 批注'));
await shot('06-pdf-note');
await closeNotes();

await ensureShelf();
await page.locator((await bookSelector()), { hasText: pdfBook.title }).first().click();
await wait(450);
await page.click('.detail-read-btn');
await waitReader();
await page.waitForSelector('.pdf-text-layer span', { timeout: 15000 });
await wait(1200);
check('PDF 重开后高亮 overlay 仍在', (await page.locator('.reader-pdf-hl').count()) === 1);
const pdfBox2 = await page.locator('.reader-pdf-hl').first().boundingBox();
if (pdfBox2) await page.mouse.click(pdfBox2.x + pdfBox2.width / 2, pdfBox2.y + pdfBox2.height / 2);
await wait(350);
check('PDF 重开后点击高亮可回开批注', (await page.locator('.modal').count()) === 1);
check('PDF 批注内容已回填', (await page.inputValue('.reader-note-input')).includes('阅读的深度'));
await page.click('.modal-foot button:has-text("取消")');
await wait(300);
await openNotes();
await page.locator('.reader-annotation').first().locator('[aria-label="删除标注"]').click();
await wait(400);
await page.click('.modal-foot button:has-text("删除")');
await wait(650);
check('PDF 删除后 overlay 归零', (await page.locator('.reader-pdf-hl').count()) === 0);
check('PDF 标注记录清空', (await dev((id) => window.__readflowDev.annotations(id), pdfBook.id)).length === 0);
await closeNotes();

await dev((id) => window.__readflowDev.resetProgress(id), pdfBook.id);
await page.evaluate(() => {
  const target = document.querySelector('.pdf-page[data-page="5"]');
  const scroll = document.querySelector('.pdf-scroll');
  if (target && scroll) scroll.scrollTop = target.offsetTop;
});
await wait(120);
await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
await wait(450);
const pagehideProgress = await dev((id) => window.__readflowDev.progress(id), pdfBook.id);
check('pagehide 立即落盘第 5 页', pagehideProgress?.locator?.page === 5, JSON.stringify(pagehideProgress?.locator));

await dev((id) => window.__readflowDev.resetProgress(id), pdfBook.id);
const heartbeatStarted = Date.now();
for (let index = 0; index < 26; index += 1) {
  const targetPage = (index % 7) + 2;
  await dev((pageNumber) => {
    const target = document.querySelector(`.pdf-page[data-page="${pageNumber}"]`);
    const scroll = document.querySelector('.pdf-scroll');
    if (target && scroll) scroll.scrollTop = target.offsetTop;
  }, targetPage);
  await wait(240);
}
const heartbeatProgress = await dev((id) => window.__readflowDev.progress(id), pdfBook.id);
check(
  '持续滚动时 5 秒心跳落盘',
  Number.isFinite(heartbeatProgress?.locator?.page) && heartbeatProgress.locator.page > 1,
  `elapsed=${Date.now() - heartbeatStarted}ms page=${heartbeatProgress?.locator?.page}`,
);

// ---------- EPUB ----------
await openBook(epubBook.title, epubBook.id);
await wait(1200);
const epubSelected = await dev(() => {
  const iframe = document.querySelector('iframe');
  const doc = iframe?.contentDocument;
  const win = iframe?.contentWindow;
  const block = doc?.querySelector('h1, p');
  const node = block?.firstChild;
  if (!doc || !win || !block || !node) return '';
  const range = doc.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(14, node.textContent?.length ?? 0));
  const selection = win.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  doc.dispatchEvent(new Event('selectionchange'));
  return selection?.toString() ?? '';
});
await wait(650);
check('EPUB 划词工具条出现', (await page.locator('.reader-selection-menu').count()) === 1, epubSelected);
await page.click('.reader-color-dot.is-blue');
await wait(900);
check('EPUB 高亮 SVG 渲染', (await page.locator('[ref*="reader-epub-hl"]').count()) === 1);
check('EPUB 高亮角标为 1', (await page.locator('.reader-count').innerText()) === '1');
await shot('07-epub-highlight');
await page.locator('[ref*="reader-epub-hl"]').first().click({ force: true });
await wait(400);
check('EPUB 点击高亮打开批注弹窗', (await page.locator('.modal').count()) === 1);
await page.fill('.reader-note-input', 'EPUB 批注：未来的阅读器应当理解上下文。');
await page.click('.modal .btn-primary');
await wait(750);
check('EPUB 批注保存后高亮保留', (await page.locator('[ref*="reader-epub-hl"]').count()) === 1);
await page.locator('[ref*="reader-epub-hl"]').first().hover({ force: true });
await wait(450);
check('EPUB 悬停标注出现浮层', (await page.locator('.reader-annotation-tip').count()) === 1);
const epubTipText = (await page.locator('.reader-annotation-tip').innerText()).replace(/\n/g, ' | ');
check('EPUB 浮层显示批注内容', epubTipText.includes('EPUB 批注'), epubTipText);
await shot('08a-epub-hover');
await openNotes();
check('EPUB 面板显示批注', (await page.locator('.reader-notes-panel').innerText()).includes('EPUB 批注'));
await shot('08-epub-note');
await closeNotes();

await ensureShelf();
await page.locator((await bookSelector()), { hasText: epubBook.title }).first().click();
await wait(450);
await page.click('.detail-read-btn');
await waitReader();
await wait(1300);
check('EPUB 重开后高亮仍在', (await page.locator('[ref*="reader-epub-hl"]').count()) === 1);
await page.locator('[ref*="reader-epub-hl"]').first().click({ force: true });
await wait(350);
check('EPUB 重开后点击高亮可回开批注', (await page.locator('.modal').count()) === 1);
await page.click('.modal-foot button:has-text("取消")');
await wait(300);
await openNotes();
await page.locator('.reader-annotation').first().locator('[aria-label="删除标注"]').click();
await wait(400);
await page.click('.modal-foot button:has-text("删除")');
await wait(700);
check('EPUB 删除后 SVG 归零', (await page.locator('[ref*="reader-epub-hl"]').count()) === 0);
check('EPUB 标注记录清空', (await dev((id) => window.__readflowDev.annotations(id), epubBook.id)).length === 0);
await closeNotes();

// ---------- Markdown ----------
await openBook(mdBook.title, mdBook.id);
check('Markdown 渲染标题', (await page.locator('.text-content h1').count()) >= 1);
const mdSelected = await dev(() => {
  const block = document.querySelector('.text-content p');
  const first = block?.firstChild;
  const strong = block?.querySelector('strong')?.firstChild;
  if (!block || !first || !strong) return null;
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(strong, Math.min(8, strong.textContent?.length ?? 0));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  block.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return { text: selection?.toString(), html: block.innerHTML };
});
await wait(500);
check('Markdown 跨 inline 划词成功', (await page.locator('.reader-selection-menu').count()) === 1, JSON.stringify(mdSelected));
await page.click('.reader-color-dot.is-purple');
await wait(650);
check('Markdown 跨 strong 生成两段高亮', (await page.locator('.text-content p mark.reader-hl').count()) === 2);
const mdText = await page.locator('.text-content p').first().innerText();
check('Markdown 高亮未改变正文', mdText === '这是一份用于验证 Markdown 解析 与书架导入的测试文档。', mdText);
await shot('09-md-cross-inline');
await ensureShelf();
await page.locator((await bookSelector()), { hasText: mdBook.title }).first().click();
await wait(450);
await page.click('.detail-read-btn');
await waitReader();
await wait(900);
check('Markdown 重开后高亮仍在', (await page.locator('.text-content p mark.reader-hl').count()) === 2);

// ---------- 备份（带 1 条标注） ----------
await ensureShelf();
await page.click('a.nav-item[href="/settings"]');
await wait(500);
await page.locator('.theme-option', { hasText: '暗色' }).click();
await wait(500);
await page.click('a.nav-item[href="/"]');
await wait(500);
await page.locator((await bookSelector()), { hasText: mdBook.title }).first().click();
await wait(450);
await page.click('.detail-read-btn');
await waitReader();
await wait(900);

const backupCount = await allAnnotationCount(books);
check('备份前标注计数可读', backupCount === 1, `count=${backupCount}`);
const backupParent = path.join(OUT, 'backup-runs');
fs.mkdirSync(backupParent, { recursive: true });
const backup = await dev((parent) => window.__readflowDev.createBackup(parent), backupParent.replace(/\\/g, '/'));
check('备份目录创建成功', fs.existsSync(backup.path), backup.path);
check('备份数据库存在', fs.existsSync(path.join(backup.path, 'readflow.db')));
check('备份清单存在', fs.existsSync(path.join(backup.path, 'manifest.json')));
check('备份封面已包含', backup.coversIncluded === true);
check('备份设置快照已包含', backup.settingsIncluded === true);
check('备份书籍数记录正确', backup.bookCount === 5, `bookCount=${backup.bookCount}`);
check('备份标注数记录正确', backup.annotationCount === 1, `manifest=${backup.annotationCount} db=${backupCount}`);
const validation = await dev((dir) => window.__readflowDev.validateBackup(dir), backup.path);
check('备份可再次校验', validation.formatVersion === 1 && validation.sizeBytes === backup.sizeBytes);
const invalid = await page.evaluate(async (dir) => {
  try {
    await window.__readflowDev.validateBackup(dir);
    return { ok: true, message: '' };
  } catch (err) {
    const message = typeof err === 'string' ? err : err?.message ?? JSON.stringify(err);
    return { ok: false, message };
  }
}, path.join(ROOT, 'testdata'));
check('非备份目录被拒绝', invalid.ok === false, String(invalid.message));
await shot('10-backup-info');

await openNotes();
await page.locator('.reader-annotation').first().locator('[aria-label="删除标注"]').click();
await wait(400);
await page.click('.modal-foot button:has-text("删除")');
await wait(650);
check('Markdown 删除后高亮归零', (await page.locator('.text-content mark.reader-hl').count()) === 0);
await closeNotes();

// ---------- 收尾回归 ----------
await ensureShelf();
check('书架仍为 5 本', (await page.locator('.book-card, .book-row').count()) === 5);
await openBook(epubBook.title, null);
check('EPUB 回归可打开', (await page.locator('.reader-viewport.is-ready').count()) === 1);
await ensureShelf();
await openBook(pdfBook.title, null);
await page.waitForSelector('.pdf-text-layer span', { timeout: 15000 });
check('PDF 回归可打开且有文本层', (await page.locator('.pdf-text-layer span').count()) > 0);
await ensureShelf();
await openBook(txtBook.title, null);
check('TXT 回归可打开', (await page.locator('.text-content').count()) === 1);
await ensureShelf();
await openBook(mdBook.title, null);
check('Markdown 回归可打开', (await page.locator('.text-content h1').count()) >= 1);
await shot('11-final-md');

check('控制台无 error', errors.length === 0, errors.join(' | '));
const passed = results.filter((item) => item.ok).length;
const payload = {
  phase: 'phase5',
  generatedAt: new Date().toISOString(),
  passed,
  total: results.length,
  results,
  consoleErrors: errors,
  backup,
};
fs.writeFileSync(path.join(OUT, 'e2e-result.json'), JSON.stringify(payload, null, 2));
console.log(`\n${passed}/${results.length} passed`);
await browser.close();
if (passed !== results.length) process.exitCode = 1;
