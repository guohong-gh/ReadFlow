import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase8');
const SHOTS = path.join(OUT, 'e2e');
const BACKUP_DIR = path.join(OUT, 'backup-runs');
const SAMPLE = (name) => path.join(ROOT, 'testdata', name);
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const BASE = 'http://localhost:1420';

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
const waitReader = () => page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 45000 });
const waitShelf = () => page.waitForFunction(() => location.pathname === '/', null, { timeout: 15000 });
const bodyText = () => page.locator('body').innerText();

async function backToShelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await waitShelf();
    await wait(800);
  }
}

async function openBook(book, resetProgress = true) {
  if (page.url().includes('/read/')) {
    await backToShelf();
  } else if (!page.url().endsWith('/')) {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(700);
  }
  if (resetProgress) await dev((id) => window.__readflowDev.resetProgress(id), book.id);
  const card = page.locator('.book-card', { hasText: book.title }).first();
  await card.waitFor({ timeout: 15000 });
  await card.click();
  await wait(500);
  await page.locator('.detail-read-btn').click();
  await waitReader();
}

async function removeByTitles(keywords) {
  const current = await dev(() => window.__readflowDev.list());
  for (const book of current) {
    if (keywords.some((keyword) => book.title.includes(keyword))) {
      await dev((id) => window.__readflowDev.remove(id), book.id).catch(() => {});
    }
  }
  await wait(600);
}

function webviewMemoryBytes() {
  try {
    const output = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "(Get-Process msedgewebview2 -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum",
      ],
      { encoding: 'utf8', timeout: 15000 },
    ).trim();
    return Number(output.replace(/[^0-9]/g, '')) || 0;
  } catch {
    return 0;
  }
}

const NEW_FILES = [
  SAMPLE('ReadFlow PDF 100页性能样本.pdf'),
  SAMPLE('ReadFlow PDF 双栏样本.pdf'),
  SAMPLE('ReadFlow PDF 扫描样本.pdf'),
  SAMPLE('ReadFlow TXT 大文件样本.txt'),
  SAMPLE('ReadFlow TXT GB18030 样本.txt'),
  SAMPLE('ReadFlow EPUB 无封面样本.epub'),
  SAMPLE('ReadFlow EPUB 单章样本.epub'),
  SAMPLE('ReadFlow EPUB 长章节样本.epub'),
  SAMPLE('ReadFlow EPUB 极简样本.epub'),
  SAMPLE('ReadFlow Markdown 深目录样本.md'),
  SAMPLE('ReadFlow Markdown 无标题样本.md'),
  SAMPLE('ReadFlow Markdown 大文档样本.md'),
];
const NEW_KEYWORDS = [
  '100页性能',
  'PDF 双栏样本',
  'PDF 扫描样本',
  'TXT 大文件样本',
  'TXT GB18030 样本',
  'EPUB 无封面样本',
  'EPUB 单章样本',
  'EPUB 长章节样本',
  'EPUB 极简样本',
  'Markdown 深目录样本',
  'Markdown 无标题样本',
  'Markdown 大文档样本',
];
const badEpub = path.join(OUT, 'bad-sample.epub');
const badPdf = path.join(OUT, 'bad-sample.pdf');
fs.writeFileSync(badEpub, 'not an epub file', 'utf8');
fs.writeFileSync(badPdf, '%PDF-1.4 broken', 'utf8');

let importedIds = [];
try {
  // ---------- 样本库：导入 12 个新样本 ----------
  await page.goto(`${BASE}/`);
  await wait(900);
  await removeByTitles(NEW_KEYWORDS);
  const before = await dev(() => window.__readflowDev.list());
  const summary = await dev((paths) => window.__readflowDev.importPaths(paths), NEW_FILES);
  check('12 个发布前样本全部导入', summary.imported === 12 && summary.failed === 0, JSON.stringify(summary));
  const allBooks = await dev(() => window.__readflowDev.list());
  check('导入后书架书籍数增加 12', allBooks.length === before.length + 12, `${before.length} → ${allBooks.length}`);
  const byTitle = (keyword) => allBooks.find((book) => book.title.includes(keyword));
  const perfBook = byTitle('100页性能');
  const columnBook = byTitle('PDF 双栏样本');
  const scanBook = byTitle('PDF 扫描样本');
  const bigTxtBook = byTitle('TXT 大文件样本');
  const gbBook = byTitle('TXT GB18030 样本');
  const epubBook = byTitle('验证样书');
  const noCoverBook = byTitle('EPUB 无封面样本');
  const singleBook = byTitle('EPUB 单章样本');
  const longEpubBook = byTitle('EPUB 长章节样本');
  const minimalBook = byTitle('EPUB 极简样本');
  const deepMdBook = byTitle('Markdown 深目录样本');
  const plainMdBook = byTitle('Markdown 无标题样本');
  const largeMdBook = byTitle('Markdown 大文档样本');
  if (
    !perfBook ||
    !columnBook ||
    !scanBook ||
    !bigTxtBook ||
    !gbBook ||
    !epubBook ||
    !noCoverBook ||
    !singleBook ||
    !longEpubBook ||
    !minimalBook ||
    !deepMdBook ||
    !plainMdBook ||
    !largeMdBook
  ) {
    throw new Error('缺少新导入样本或 EPUB 基线书籍');
  }
  importedIds = [
    perfBook.id,
    columnBook.id,
    scanBook.id,
    bigTxtBook.id,
    gbBook.id,
    noCoverBook.id,
    singleBook.id,
    longEpubBook.id,
    minimalBook.id,
    deepMdBook.id,
    plainMdBook.id,
    largeMdBook.id,
  ];

  // ---------- 100 页 PDF：首屏耗时、页槽、文本层、翻页与目录跳转 ----------
  const perfStart = Date.now();
  await openBook(perfBook);
  const perfReadyMs = Date.now() - perfStart;
  const perfPages = await page.locator('.pdf-page').count();
  await page.locator('.pdf-text-layer span').first().waitFor({ timeout: 20000 });
  const perfSpans = await page.locator('.pdf-text-layer span').count();
  const perfText = (await page.locator('.pdf-text-layer').first().innerText()).trim();
  const scanNoteOnPerf = await page.locator('.reader-pdf-scan-note').count();
  check('100 页 PDF 首屏在 6000ms 内就绪', perfReadyMs < 6000, `${perfReadyMs}ms`);
  check('100 页 PDF 创建 100 个页槽', perfPages === 100, `${perfPages} 页槽`);
  check('100 页 PDF 首屏有文本层', perfSpans > 0 && perfText.length > 10, `${perfSpans} spans / ${perfText.slice(0, 24)}`);
  check('可选中文本 PDF 不显示扫描版提示', scanNoteOnPerf === 0, `${scanNoteOnPerf} 个提示`);
  await shot('00-pdf-100p');

  const footerBefore = (await page.locator('.reader-footer-meta').innerText()).trim();
  await page.locator('.reader-nav-btn').last().click();
  await wait(1100);
  const footerAfter = (await page.locator('.reader-footer-meta').innerText()).trim();
  check('100 页 PDF 下一页翻页生效', footerBefore !== footerAfter && footerAfter.includes('/ 100'), `${footerBefore} → ${footerAfter}`);

  await page.click('[aria-label="目录"]');
  await page.locator('.reader-toc-item', { hasText: '技术与人' }).click();
  await wait(1300);
  const footerToc = (await page.locator('.reader-footer-meta').innerText()).trim();
  check('100 页 PDF 目录跳到第 81 页', footerToc.includes('81') && footerToc.includes('/ 100'), footerToc);
  await shot('01-pdf-100p-toc');
  await backToShelf();

  // ---------- 双栏 PDF ----------
  await openBook(columnBook);
  await page.locator('.pdf-page canvas').first().waitFor({ timeout: 20000 });
  const columnSpans = await page.locator('.pdf-text-layer span').count();
  const columnText = (await page.locator('.pdf-text-layer').first().innerText()).trim();
  const columnScanNote = await page.locator('.reader-pdf-scan-note').count();
  check('双栏 PDF 页面与文本层正常渲染', columnSpans > 0 && columnText.includes('左栏') && columnText.includes('右栏'), `${columnSpans} spans`);
  check('双栏 PDF 不误报扫描版', columnScanNote === 0, `${columnScanNote} 个提示`);
  await shot('02-two-column');
  await backToShelf();

  // ---------- 扫描 PDF：明确提示、无文本层 ----------
  await openBook(scanBook);
  await page.locator('.pdf-page canvas').first().waitFor({ timeout: 20000 });
  await page.locator('.reader-pdf-scan-note').waitFor({ state: 'visible', timeout: 20000 });
  await wait(500);
  const scanSpans = await page.locator('.pdf-text-layer span').count();
  const scanNotice = (await page.locator('.reader-pdf-scan-note').innerText()).trim();
  check('扫描 PDF 显示无文本层提示', scanNotice.includes('扫描版') && scanNotice.includes('没有文本层'), scanNotice.slice(0, 48));
  check('扫描 PDF 没有可选文本 span', scanSpans === 0, `${scanSpans} spans`);
  await shot('03-scanned');
  await backToShelf();

  // ---------- 4MB TXT：大文件首屏、完整 DOM、滚动到底 ----------
  const txtStart = Date.now();
  await openBook(bigTxtBook);
  const txtReadyMs = Date.now() - txtStart;
  const txtParagraphs = await page.locator('.txt-content p').count();
  const txtChapters = await page.locator('.txt-content .text-chapter').count();
  check('4MB TXT 首屏在 12000ms 内就绪', txtReadyMs < 12000, `${txtReadyMs}ms / ${(fs.statSync(SAMPLE('ReadFlow TXT 大文件样本.txt')).size / 1024 / 1024).toFixed(1)}MB`);
  check('4MB TXT 段落与章节完整生成', txtParagraphs > 5000 && txtChapters > 100, `${txtParagraphs} 段 / ${txtChapters} 章`);
  await shot('04-big-txt');

  await page.evaluate(() => {
    const scroll = document.querySelector('.text-scroll');
    if (!scroll) return;
    scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await wait(1000);
  const txtFooter = (await page.locator('.reader-footer-meta').innerText()).trim();
  check('4MB TXT 滚动到底部进度更新', txtFooter.includes('100%') || txtFooter.includes('99%'), txtFooter);
  await backToShelf();

  // ---------- GB18030 TXT ----------
  await openBook(gbBook);
  const gbText = (await page.locator('.txt-content').innerText()).trim();
  check('GB18030 TXT 解码正确、无替换字符', gbText.includes('GB18030') && !gbText.includes('\uFFFD'), gbText.slice(0, 36));
  await shot('05-gb18030');
  await backToShelf();

  // ---------- 其余 EPUB 样本 ----------
  await openBook(noCoverBook);
  await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 20000 });
  await wait(800);
  const noCoverTitle = (await page.locator('.reader-title').innerText().catch(() => '')).trim();
  const noCoverFrameText = await page.evaluate(() => {
    const frame = document.querySelector('.reader-viewport iframe');
    return (frame?.contentDocument?.body?.innerText ?? '').slice(0, 60);
  });
  check('EPUB 无封面样本可读', noCoverFrameText.includes('阅读') || noCoverTitle.includes('无封面'), `${noCoverTitle} / ${noCoverFrameText.slice(0, 30)}`);
  await backToShelf();

  await openBook(singleBook);
  await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 20000 });
  await page.click('[aria-label="目录"]');
  await wait(500);
  const singleTocCount = await page.locator('.reader-toc-item').count();
  check('EPUB 单章样本只有一个目录项', singleTocCount === 1, `${singleTocCount} 项`);
  await page.click('[aria-label="目录"]').catch(() => {});
  await backToShelf();

  const longStart = Date.now();
  await openBook(longEpubBook);
  await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 25000 });
  const longReadyMs = Date.now() - longStart;
  const longParagraphs = await page.evaluate(() => {
    const frame = document.querySelector('.reader-viewport iframe');
    return frame?.contentDocument?.querySelectorAll('p').length ?? 0;
  });
  check('EPUB 长章节样本 1200 段可读', longParagraphs > 1000 && longReadyMs < 8000, `${longParagraphs} 段 / ${longReadyMs}ms`);
  await shot('06-epub-long');
  await backToShelf();

  await openBook(minimalBook);
  await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 20000 });
  const minimalFrameText = await page.evaluate(() => {
    const frame = document.querySelector('.reader-viewport iframe');
    return (frame?.contentDocument?.body?.innerText ?? '').slice(0, 60);
  });
  check('EPUB 极简元数据样本可读', minimalFrameText.includes('阅读') || minimalFrameText.includes('第一章'), minimalFrameText.slice(0, 30));
  await backToShelf();

  // ---------- 其余 Markdown 样本 ----------
  await openBook(deepMdBook);
  const deepStats = await page.evaluate(() => ({
    headings: document.querySelectorAll('.markdown-content h1, .markdown-content h2, .markdown-content h3, .markdown-content h4').length,
    text: document.querySelector('.markdown-content')?.innerText.slice(0, 120) ?? '',
  }));
  check('Markdown 深目录样本多级标题可读', deepStats.headings >= 90 && deepStats.text.includes('深目录'), `${deepStats.headings} 个标题`);
  await shot('07-md-deep');
  await backToShelf();

  await openBook(plainMdBook);
  const plainText = await page.locator('.markdown-content').innerText();
  check('Markdown 无标题样本回退正文可读', plainText.includes('无标题样本') && plainText.includes('列表项一'), plainText.slice(0, 38));
  await backToShelf();

  const largeMdStart = Date.now();
  await openBook(largeMdBook);
  const largeMdReadyMs = Date.now() - largeMdStart;
  const largeMdParagraphs = await page.locator('.markdown-content p').count();
  check('Markdown 大文档样本可读', largeMdParagraphs > 1000 && largeMdReadyMs < 8000, `${largeMdParagraphs} 段 / ${largeMdReadyMs}ms`);
  await shot('08-md-large');
  await backToShelf();

  // ---------- 异常导入：坏 EPUB、坏 PDF、不存在路径 ----------
  await wait(1000);
  const badItems = [];
  for (const badPath of [badEpub, badPdf, path.join(OUT, 'does-not-exist.txt')]) {
    let single;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        single = await dev((paths) => window.__readflowDev.importPaths(paths), [badPath]);
        break;
      } catch (err) {
        if (!String(err).includes('garbage collected') || attempt === 1) throw err;
        await wait(900);
      }
    }
    badItems.push(...single.items);
  }
  const badSummary = {
    imported: badItems.filter((item) => item.status === 'imported').length,
    duplicates: badItems.filter((item) => item.status === 'duplicate').length,
    failed: badItems.filter((item) => item.status === 'failed').length,
    items: badItems,
  };
  const badItemsView = badSummary.items.map((item) => ({ status: item.status, message: item.message }));
  check('坏 EPUB / 坏 PDF / 不存在路径均导入失败', badSummary.failed === 3 && badSummary.imported === 0, JSON.stringify(badItemsView));
  const afterBad = await dev(() => window.__readflowDev.list());
  check('异常文件没有写入书架', afterBad.length === allBooks.length, `${afterBad.length} 本`);
  check('异常导入返回可读错误信息', badItemsView.every((item) => Boolean(item.message)), JSON.stringify(badItemsView));

  // ---------- 备份可创建、可校验 ----------
  const backup = await dev((dir) => window.__readflowDev.createBackup(dir), BACKUP_DIR);
  const backupRead = await dev((dir) => window.__readflowDev.validateBackup(dir), backup.path);
  check('备份创建成功且目录存在', fs.existsSync(backup.path), backup.path);
  check('备份清单书籍数与当前一致', backupRead.bookCount === afterBad.length, `${backupRead.bookCount} 本`);
  check('备份包含数据库与清单', fs.existsSync(path.join(backup.path, 'manifest.json')) && fs.existsSync(path.join(backup.path, 'readflow.db')), backup.path);
  check('备份可再次校验', backupRead.formatVersion === 1 && backupRead.sizeBytes > 0, `${backupRead.formatVersion} / ${backupRead.sizeBytes} bytes`);

  // ---------- EPUB 资源释放：预热一次，再开合 6 次 ----------
  await openBook(epubBook);
  await wait(1000);
  await backToShelf();
  await wait(1500);
  const memBefore = webviewMemoryBytes();
  for (let index = 0; index < 6; index += 1) {
    await openBook(epubBook);
    await wait(700);
    await backToShelf();
    await wait(700);
  }
  await wait(1800);
  const memAfter = webviewMemoryBytes();
  const growthMb = Math.round(((memAfter - memBefore) / 1024 / 1024) * 10) / 10;
  const leftoverCanvas = await page.locator('.pdf-page canvas, .reader-viewport iframe').count();
  check('EPUB 开合 6 次后阅读器 DOM 已清理', leftoverCanvas === 0, `${leftoverCanvas} 个残留节点`);
  check('EPUB 开合 6 次后 WebView2 内存增长低于 120MB', memBefore > 0 && growthMb < 120, `${(memBefore / 1024 / 1024).toFixed(1)}MB → ${(memAfter / 1024 / 1024).toFixed(1)}MB（+${growthMb}MB）`);

  // ---------- 控制台 ----------
  const realErrors = errors.filter((message) => !message.includes('favicon.ico'));
  check('全流程控制台零 error', realErrors.length === 0, realErrors.slice(0, 5).join(' | '));
} finally {
  await backToShelf().catch(() => {});
  await removeByTitles(NEW_KEYWORDS.concat(['bad-sample', 'does-not-exist']));
  for (const file of [badEpub, badPdf]) fs.rmSync(file, { force: true });
  const passed = results.filter((item) => item.ok).length;
  const payload = {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed,
    failed: results.length - passed,
    consoleErrors: errors,
    backup: path.join(BACKUP_DIR),
    results,
  };
  fs.writeFileSync(path.join(OUT, 'e2e-result.json'), JSON.stringify(payload, null, 2));
  console.log(`\nPHASE8_E2E ${passed}/${results.length}`);
  if (passed !== results.length) process.exitCode = 1;
  await browser.close().catch(() => {});
}
