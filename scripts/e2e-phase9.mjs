/**
 * 阶段 9（0.9.5 文本定位 P0）端到端验证。
 *
 * 覆盖设计稿第 8 节的验收项：
 *  - 全角/半角与标点差异仍能命中（TXT）
 *  - 8 字短句给出多候选
 *  - Ctrl+F 打开、Esc 关闭
 *  - 「第12章」「42%」跳转
 *  - 无结果兜底（近似段落 + 提示）且不抛错
 *  - EPUB 命中走 CFI + 临时高亮，PDF 命中走页码、扫描版给错误码
 *
 * 运行：pnpm test:e2e e2e-phase9.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase9');
const SHOTS = path.join(OUT, 'e2e');
const SAMPLE = (name) => path.join(ROOT, 'testdata', name);
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const BASE = 'http://localhost:1420';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser
  .contexts()
  .flatMap((context) => context.pages())
  .find((item) => item.url().includes('1420'));
if (!page) throw new Error('ReadFlow 开发页面未找到');

const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err)}`));

const dev = (fn, ...args) => page.evaluate(fn, ...args);
const wait = (ms = 400) => page.waitForTimeout(ms);
/** 轮询等待某个同步判定成立，返回最终值（超时返回 null）。 */
async function waitUntil(fn, timeout = 6000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await wait(120);
  }
  return null;
}
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const waitReader = () =>
  page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 45000 });
const waitShelf = () => page.waitForFunction(() => location.pathname === '/', null, { timeout: 15000 });
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).trim().replace(/\s+/g, ' ');

/** 全角/半角 + 中文标点互换，用来验证归一化不依赖原文字符形态。 */
function toFullWidthVariant(text) {
  return text
    .replace(/[A-Za-z0-9]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0))
    .replace(/，/g, ',')
    .replace(/。/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

async function backToShelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await waitShelf();
    await wait(700);
  }
}

async function openBook(book) {
  if (page.url().includes('/read/')) {
    await backToShelf();
  } else if (!page.url().endsWith('/')) {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(600);
  }
  const card = page.locator('.book-card', { hasText: book.title }).first();
  await card.waitFor({ timeout: 15000 });
  await card.click();
  await wait(450);
  await page.locator('.detail-read-btn').click();
  await waitReader();
  await wait(400);
}

async function removeByTitles(keywords) {
  const current = await dev(() => window.__readflowDev.list());
  for (const book of current) {
    if (keywords.some((keyword) => book.title.includes(keyword))) {
      await dev((id) => window.__readflowDev.remove(id), book.id).catch(() => {});
    }
  }
  await wait(500);
}

async function openLocatePanel() {
  await page.click('[aria-label="定位"]');
  await page.locator('.reader-locate-panel').waitFor({ timeout: 8000 });
}

async function submitLocate(text) {
  await page.fill('.reader-locate-input', text);
  await page.click('.reader-locate-submit');
  await wait(700);
}

/** 找出全文里出现次数最多的 8 字窗口，用作「短句多候选」的输入。 */
function repeatedWindow(text, size = 8) {
  const counts = new Map();
  const flat = text.replace(/\s+/g, '');
  for (let index = 0; index + size <= flat.length; index += 1) {
    const key = flat.slice(index, index + size);
    if (/^[\d\s]+$/.test(key)) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return { text: best, count: bestCount };
}

const KEYWORDS = [
  'TXT 阅读样本',
  '验证样书',
  'PDF 多页样本',
  'PDF 扫描样本',
  '100页性能样本',
  '长章节样本',
];
const FILES = [
  SAMPLE('ReadFlow TXT 阅读样本.txt'),
  SAMPLE('ReadFlow 验证样书.epub'),
  SAMPLE('ReadFlow PDF 多页样本.pdf'),
  SAMPLE('ReadFlow PDF 扫描样本.pdf'),
  SAMPLE('ReadFlow PDF 100页性能样本.pdf'),
  SAMPLE('ReadFlow EPUB 长章节样本.epub'),
];

/** 隔离环境的 textcache 目录（P1 文本缓存落盘），非隔离运行返回空串。 */
const APP_DATA_DIR =
  process.env.APPDATA && process.env.READFLOW_E2E_IDENTIFIER
    ? path.join(process.env.APPDATA, process.env.READFLOW_E2E_IDENTIFIER)
    : '';
const CACHE_DIR = APP_DATA_DIR ? path.join(APP_DATA_DIR, 'textcache') : '';
const cacheFiles = (prefix = '') =>
  CACHE_DIR && fs.existsSync(CACHE_DIR)
    ? fs.readdirSync(CACHE_DIR).filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
    : [];
const cacheStat = (name) => {
  try {
    return fs.statSync(path.join(CACHE_DIR, name)).mtimeMs;
  } catch {
    return 0;
  }
};
const readCacheJson = (name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, name), 'utf8'));
  } catch {
    return null;
  }
};

try {
  await page.goto(`${BASE}/`);
  await wait(800);
  await removeByTitles(KEYWORDS);
  // 清掉上一次运行留下的文本定位缓存，保证「首次构建」断言可复现。
  if (CACHE_DIR && fs.existsSync(CACHE_DIR)) {
    for (const name of fs.readdirSync(CACHE_DIR)) {
      if (/^(epub|pdf)-v1-/.test(name)) fs.rmSync(path.join(CACHE_DIR, name), { force: true });
    }
  }
  const summary = await dev((paths) => window.__readflowDev.importPaths(paths), FILES);
  check('6 个定位样本全部导入', summary.imported === 6 && summary.failed === 0, JSON.stringify(summary));

  const books = await dev(() => window.__readflowDev.list());
  const byTitle = (keyword) => books.find((book) => book.title.includes(keyword));
  const txtBook = byTitle('TXT 阅读样本');
  const epubBook = byTitle('验证样书');
  const pdfBook = byTitle('PDF 多页样本');
  const scanBook = byTitle('PDF 扫描样本');
  const bigPdfBook = byTitle('100页性能样本');
  const longEpubBook = byTitle('长章节样本');
  if (!txtBook || !epubBook || !pdfBook || !scanBook || !bigPdfBook || !longEpubBook) {
    throw new Error('缺少定位样本');
  }
  for (const book of [txtBook, epubBook, pdfBook, scanBook, bigPdfBook, longEpubBook]) {
    await dev((id) => window.__readflowDev.resetProgress(id), book.id);
  }

  // ---------- TXT：面板开关、Ctrl+F、Esc ----------
  await openBook(txtBook);
  check('工具栏有「定位」按钮', (await page.locator('[aria-label="定位"]').count()) === 1);

  // ---------- P3：跨书检索逐本/逐页进度与取消（趁缓存与内存都空） ----------
  await openLocatePanel();
  await page.locator('.reader-locate-scope .reader-choice', { hasText: '书库' }).click();
  await page.fill('.reader-locate-input', 'ReadFlow');
  await page.click('.reader-locate-submit');
  const detailSeen = await waitUntil(async () => {
    const text = await page.locator('.reader-locate-progress-detail').innerText().catch(() => '');
    return text.includes('正在读取') ? text.trim() : null;
  }, 8000);
  const cancelVisible = await page.locator('.reader-locate-cancel').count();
  await page.locator('.reader-locate-cancel').click({ timeout: 2000 }).catch(() => {});
  await wait(600);
  const cancelNotice = await page
    .locator('.reader-locate-hint')
    .filter({ hasText: '已取消' })
    .first()
    .innerText()
    .catch(() => '');
  const remainProgress = await page.locator('.reader-locate-progress').count();
  check(
    'P3 跨书检索显示单本读取进度并可取消',
    Boolean(detailSeen) && cancelVisible === 1 && cancelNotice.includes('已取消') && remainProgress === 0,
    `${detailSeen ?? '未捕获细节'} / cancel=${cancelVisible} / notice=${cancelNotice.slice(0, 12)} / progress=${remainProgress}`,
  );
  await page.keyboard.press('Escape');
  await wait(300);
  // 取消时已处理完的前几本可能已写入缓存，清掉以保证后面「首次建缓存」断言可复现。
  if (CACHE_DIR && fs.existsSync(CACHE_DIR)) {
    for (const name of fs.readdirSync(CACHE_DIR)) {
      if (/^(epub|pdf)-v1-/.test(name)) fs.rmSync(path.join(CACHE_DIR, name), { force: true });
    }
  }

  await openLocatePanel();
  check('点击「定位」打开面板', (await page.locator('.reader-locate-panel').isVisible()) === true);
  await page.keyboard.press('Escape');
  await wait(300);
  check('Esc 关闭定位面板', (await page.locator('.reader-locate-panel').count()) === 0);

  await page.locator('.reader-viewport').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('Control+f');
  await wait(400);
  const ctrlFOpen = (await page.locator('.reader-locate-panel').count()) === 1;
  const ctrlFFocused = await page.evaluate(
    () => document.activeElement?.classList.contains('reader-locate-input') ?? false,
  );
  check('Ctrl+F 打开面板并聚焦输入框', ctrlFOpen && ctrlFFocused, `open=${ctrlFOpen} focused=${ctrlFFocused}`);
  await shot('01-txt-panel');

  // ---------- TXT：只浏览候选不改动进度 ----------
  const fullText = await page.locator('.txt-content').innerText();
  const paragraphs = fullText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 40);
  if (!paragraphs.length) throw new Error('TXT 样本没有可用长段落');
  const midIndex = Math.min(paragraphs.length - 1, Math.max(0, Math.floor(paragraphs.length * 0.5)));
  const target = paragraphs[midIndex].slice(0, 60);
  const variant = toFullWidthVariant(target);

  const footerBefore = await footer();
  await submitLocate(variant);
  const candidateCount = await page.locator('.reader-locate-item:not(.is-near)').count();
  const exactTag = await page
    .locator('.reader-locate-item:not(.is-near)')
    .first()
    .locator('.reader-locate-tag')
    .innerText()
    .catch(() => '');
  check('全角/半角与标点差异仍命中（精确）', candidateCount >= 1 && exactTag.includes('精确'), `${candidateCount} 条 / ${exactTag}`);
  const footerBrowsing = await footer();
  check('只浏览候选不改动阅读进度', footerBefore === footerBrowsing, `${footerBefore} → ${footerBrowsing}`);
  await shot('02-txt-candidates');

  // ---------- TXT：跳转 + 闪烁高亮 ----------
  await page.locator('.reader-locate-item:not(.is-near)').first().click();
  await wait(260);
  const flashDuring = await page.locator('.reader-locate-flash').count();
  const toastText = await page.locator('.toast-success').first().innerText().catch(() => '');
  const footerAfterJump = await footer();
  check('跳转后画面出现临时闪烁高亮', flashDuring >= 1, `${flashDuring} 个 mark`);
  check('跳转后提示已定位', toastText.includes('已定位到'), toastText.replace(/\s+/g, ' ').slice(0, 40));
  check('跳转后定位面板关闭', (await page.locator('.reader-locate-panel').count()) === 0);
  await shot('03-txt-flash');
  await wait(1400);
  check('闪烁高亮 1.2s 后自动移除', (await page.locator('.reader-locate-flash').count()) === 0);
  check('跳转后进度位置改变', footerAfterJump !== footerBefore, `${footerBefore} → ${footerAfterJump}`);

  // ---------- TXT：8 字短句多候选 ----------
  const repeated = repeatedWindow(fullText, 8);
  await openLocatePanel();
  await submitLocate(repeated.text);
  const shortCount = await page.locator('.reader-locate-item:not(.is-near)').count();
  const shortHint = await page.locator('.reader-locate-hint').last().innerText().catch(() => '');
  check(
    '8 字短句给出多候选',
    shortCount >= 2 && repeated.count >= 2,
    `${shortCount} 条 / 「${repeated.text}」出现 ${repeated.count} 次${shortHint ? ` / ${shortHint.slice(0, 16)}` : ''}`,
  );

  // ---------- TXT：第 2 章 / 42% ----------
  await page.fill('.reader-locate-input', '第2章');
  await page.click('.reader-locate-submit');
  await wait(900);
  const footerChapter = await footer();
  check('「第2章」跳到第二章', footerChapter.includes('第二章'), footerChapter);

  await openLocatePanel();
  await page.fill('.reader-locate-input', '42%');
  await page.click('.reader-locate-submit');
  await wait(900);
  const footerPercent = await footer();
  const percentMatch = /(4[0-4])%/.exec(footerPercent);
  check('「42%」按百分比跳转', Boolean(percentMatch), footerPercent);

  // ---------- TXT：无结果兜底 ----------
  await openLocatePanel();
  await submitLocate('量子色动力学中的胶子禁闭现象与低温超导的类比研究综述');
  const emptyText = (
    (await page.locator('.reader-panel-empty').innerText().catch(() => '')) ||
    (await page.locator('.reader-locate-hint').first().innerText().catch(() => ''))
  ).trim();
  const nearCount = await page.locator('.reader-locate-item.is-near').count();
  check('无结果时给出兜底提示且不抛错', emptyText.length > 0, `${nearCount} 条近似 / ${emptyText.slice(0, 24)}`);
  await shot('04-txt-empty');
  await page.keyboard.press('Escape');
  await wait(300);

  // ---------- TXT：定位历史（按书保留最近 5 条） ----------
  await openLocatePanel();
  await wait(400);
  const historyItems = (await page.locator('.reader-locate-history-item').allInnerTexts()).map((text) => text.trim());
  check(
    '定位历史记录最近跳转（按时间倒序）',
    historyItems.length >= 2 && historyItems.length <= 5 && historyItems.some((text) => text.includes('42%')),
    historyItems.map((text) => text.slice(0, 10)).join(' / '),
  );
  await page.locator('.reader-locate-history-item', { hasText: '第2章' }).first().click();
  await wait(900);
  const historyToast = await page.locator('.toast-success').last().innerText().catch(() => '');
  const historyFooter = await footer();
  check(
    '点击历史记录可再次跳转',
    historyToast.includes('第二章') || historyFooter.includes('第二章'),
    `${historyToast.replace(/\s+/g, ' ').slice(0, 30)} / ${historyFooter}`,
  );

  // ---------- TXT：剪贴板自动填入 ----------
  await openLocatePanel();
  await page.fill('.reader-locate-input', '');
  await page.keyboard.press('Escape');
  await wait(300);
  const clipText = '万历十五年春，京察大计即将开始，朝野上下议论纷纷。';
  await page.evaluate((text) => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => text },
      configurable: true,
    });
  }, clipText);
  await openLocatePanel();
  await wait(500);
  const clipValue = await page.inputValue('.reader-locate-input');
  const clipHint = await page.locator('.reader-locate-hint.is-clipboard').count();
  check('剪贴板像正文时自动填入并提示', clipValue === clipText && clipHint === 1, `填入 ${clipValue.length} 字 / 提示 ${clipHint}`);
  await page.evaluate(() => {
    delete navigator.clipboard;
  });
  await page.keyboard.press('Escape');
  await wait(300);
  await backToShelf();

  // ---------- EPUB：命中 → CFI 跳转 ----------
  await openBook(epubBook);
  const epubQuote = await page.evaluate(() => {
    const frame = document.querySelector('.reader-viewport iframe');
    const doc = frame?.contentDocument;
    const paragraphs = Array.from(doc?.querySelectorAll('p') ?? [])
      .map((item) => (item.textContent ?? '').trim())
      .filter((text) => text.length >= 30);
    return paragraphs[Math.min(paragraphs.length - 1, 1)]?.slice(0, 50) ?? '';
  });
  await page.click('[aria-label="目录"]');
  await page.locator('.reader-toc-item', { hasText: '第三章' }).click();
  await wait(1200);
  await page.keyboard.press('Escape');
  await wait(300);
  const epubFooterBefore = await footer();

  await openLocatePanel();
  const epubHistoryBefore = await page.locator('.reader-locate-history-item').count();
  check('定位历史按书隔离（EPUB 新书无历史）', epubHistoryBefore === 0, `${epubHistoryBefore} 条`);
  await page.evaluate(() => {
    window.__locateProgressSeen = 0;
    const watch = new MutationObserver(() => {
      if (document.querySelector('.reader-locate-progress')) window.__locateProgressSeen += 1;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    window.__locateProgressWatch = watch;
  });
  await submitLocate(epubQuote);
  const progressSeen = await page.evaluate(() => {
    window.__locateProgressWatch?.disconnect();
    return window.__locateProgressSeen ?? 0;
  });
  check('首次建立 EPUB 文本索引时出现进度条', progressSeen > 0, `观察到 ${progressSeen} 次`);
  const epubCandidates = await page.locator('.reader-locate-item:not(.is-near)').count();
  const epubChapterLabel = await page
    .locator('.reader-locate-item:not(.is-near)')
    .first()
    .locator('.reader-locate-chapter')
    .innerText()
    .catch(() => '');
  check('EPUB 候选带章节名', epubCandidates >= 1 && epubChapterLabel.length > 0, `${epubCandidates} 条 / ${epubChapterLabel}`);
  const epubCacheNames = cacheFiles('epub-v1-');
  const epubCacheData = epubCacheNames.length ? readCacheJson(epubCacheNames[0]) : null;
  const epubCacheOk =
    Boolean(epubCacheData) &&
    epubCacheData.v === 1 &&
    Array.isArray(epubCacheData.sections) &&
    epubCacheData.sections.length >= 1;
  const epubCacheMtime = epubCacheNames.length ? cacheStat(epubCacheNames[0]) : 0;
  check('EPUB 文本缓存落盘且格式有效', epubCacheOk, `${epubCacheNames.join(',') || '无文件'}`);
  await shot('05-epub-candidates');

  await page.locator('.reader-locate-item:not(.is-near)').first().click();
  await wait(700);
  // epub.js 的高亮 SVG 覆盖层挂在宿主文档的视图容器上，不在 iframe 里。
  const epubFlashCount = await page.locator('g.reader-locate-flash').count();
  check('EPUB 命中处临时高亮出现', epubFlashCount >= 1, `${epubFlashCount} 个高亮组`);
  await wait(500);
  const epubFooterAfter = await footer();
  const epubToast = await page.locator('.toast-success').last().innerText().catch(() => '');
  check('EPUB 跳到命中章节', epubFooterAfter !== epubFooterBefore && epubToast.includes('已定位到'), `${epubFooterBefore} → ${epubFooterAfter}`);
  await shot('06-epub-jump');
  await wait(1400);
  const epubFlashLeft = await page.locator('g.reader-locate-flash').count();
  check('EPUB 临时高亮约 1.4s 后自动移除', epubFlashLeft === 0, `${epubFlashLeft} 个残留`);

  // 重新进入这本书：新会话应从磁盘缓存读 EPUB 文本，不再逐章解析，也不重写缓存文件。
  await wait(1400);
  await backToShelf();
  await openBook(epubBook);
  await openLocatePanel();
  await submitLocate(epubQuote.slice(0, 24));
  const epubSecond = await page.locator('.reader-locate-item:not(.is-near)').count();
  const epubCacheNamesAfter = cacheFiles('epub-v1-');
  const epubCacheMtimeAfter = epubCacheNamesAfter.length ? cacheStat(epubCacheNamesAfter[0]) : 0;
  check('EPUB 重开后再定位仍命中', epubSecond >= 1, `${epubSecond} 条`);
  check(
    'EPUB 二次定位复用磁盘缓存（不重写）',
    epubCacheMtime > 0 && epubCacheMtimeAfter === epubCacheMtime,
    `mtime ${epubCacheMtime} → ${epubCacheMtimeAfter}`,
  );
  await page.keyboard.press('Escape');
  await wait(300);
  await backToShelf();

  // ---------- PDF：页码跳转 + 文本定位 ----------
  await openBook(pdfBook);
  await page.locator('.pdf-page canvas').first().waitFor({ timeout: 20000 });

  await openLocatePanel();
  await page.fill('.reader-locate-input', 'p.3');
  await page.click('.reader-locate-submit');
  await wait(1200);
  const pdfFooterPage = await footer();
  check('「p.3」跳到第 3 页', pdfFooterPage.includes('第 3 /'), pdfFooterPage);

  const pdfText = await page.evaluate(() => {
    const layers = Array.from(document.querySelectorAll('.pdf-text-layer'));
    const active = layers.find((layer) => (layer.textContent ?? '').trim().length > 20);
    return (active?.textContent ?? '').replace(/\s+/g, ' ').trim();
  });
  const pdfQuote = pdfText.slice(0, 40);
  const pdfCacheBefore = cacheFiles('pdf-v1-').length;
  await openLocatePanel();
  await submitLocate(pdfQuote);
  await wait(400);
  const pdfCandidates = await page.locator('.reader-locate-item:not(.is-near)').count();
  check('PDF 文本命中给出候选', pdfCandidates >= 1, `${pdfCandidates} 条 / ${pdfQuote.slice(0, 18)}`);
  const pdfCacheNames = cacheFiles('pdf-v1-');
  const pdfCacheData = pdfCacheNames.length ? readCacheJson(pdfCacheNames[0]) : null;
  const pdfCacheOk =
    Boolean(pdfCacheData) &&
    pdfCacheData.v === 1 &&
    Array.isArray(pdfCacheData.pages) &&
    pdfCacheData.pages.length >= 1 &&
    Array.isArray(pdfCacheData.pages[0].items) &&
    pdfCacheData.pages[0].items.some((item) => item && item.rect && typeof item.rect.x === 'number');
  check(
    'PDF 文本与 item 坐标缓存落盘',
    pdfCacheBefore === 0 && pdfCacheOk,
    `${pdfCacheNames.join(',') || '无文件'} / ${pdfCacheData?.pages?.length ?? 0} 页`,
  );
  await shot('07-pdf-candidates');

  await page.locator('.reader-locate-item:not(.is-near)').first().click();
  await page.locator('.reader-pdf-locate-flash').first().waitFor({ timeout: 4000 }).catch(() => {});
  const pdfFlash = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('.reader-pdf-locate-flash'));
    const first = els[0];
    if (!first) return { count: 0, w: 0, h: 0, relLeft: 0, relTop: 0, page: '' };
    const pageEl = first.closest('.pdf-page');
    const rect = first.getBoundingClientRect();
    const pageRect = pageEl?.getBoundingClientRect();
    return {
      count: els.length,
      w: rect.width,
      h: rect.height,
      relLeft: pageRect ? (rect.left - pageRect.left) / pageRect.width : -1,
      relTop: pageRect ? (rect.top - pageRect.top) / pageRect.height : -1,
      page: pageEl?.dataset.page ?? '',
    };
  });
  check(
    'PDF 命中处出现矩形闪烁高亮且落在页内',
    pdfFlash.count >= 1 &&
      pdfFlash.w > 2 &&
      pdfFlash.h > 2 &&
      pdfFlash.relLeft >= 0 &&
      pdfFlash.relLeft <= 1 &&
      pdfFlash.relTop >= 0 &&
      pdfFlash.relTop <= 1,
    `${pdfFlash.count} 块 ${Math.round(pdfFlash.w)}x${Math.round(pdfFlash.h)} 页 ${pdfFlash.page} 位置 ${pdfFlash.relLeft.toFixed(2)},${pdfFlash.relTop.toFixed(2)}`,
  );
  await shot('08-pdf-jump');
  const pdfToast = await page.locator('.toast-success').last().innerText().catch(() => '');
  check('PDF 命中后按页码跳转并提示', pdfToast.includes('已定位到'), pdfToast.replace(/\s+/g, ' ').slice(0, 40));
  await wait(1400);
  const pdfFlashLeft = await page.locator('.reader-pdf-locate-flash').count();
  check('PDF 矩形高亮约 1.2s 后自动移除', pdfFlashLeft === 0, `${pdfFlashLeft} 块残留`);
  await backToShelf();

  // ---------- PDF 扫描版：明确错误提示 ----------
  await openBook(scanBook);
  await page.locator('.pdf-page canvas').first().waitFor({ timeout: 20000 });
  await openLocatePanel();
  await submitLocate('扫描版没有文字层时定位应当给出明确提示');
  const scanMessage = await page.locator('.reader-locate-hint.is-error').innerText().catch(() => '');
  check(
    '扫描版 PDF 给出无文字层提示并建议 OCR',
    scanMessage.includes('没有文字层') && scanMessage.includes('OCR'),
    scanMessage.slice(0, 46),
  );
  await shot('09-pdf-scan');
  await page.keyboard.press('Escape');
  await backToShelf();

  // ---------- P3：单本首次建索引可取消，取消后不写缓存 ----------
  await openBook(bigPdfBook);
  await page.locator('.pdf-page canvas').first().waitFor({ timeout: 30000 });
  await wait(800);
  await openLocatePanel();
  const singleCancelCacheBefore = cacheFiles('pdf-v1-').length;
  await page.fill('.reader-locate-input', '取消测试：单本首次建索引应当可以中止');
  await page.click('.reader-locate-submit');
  await page.locator('.reader-locate-cancel').waitFor({ timeout: 4000 }).catch(() => {});
  const singleCancelButton = await page.locator('.reader-locate-cancel').count();
  await page.locator('.reader-locate-cancel').click({ timeout: 2000 }).catch(() => {});
  await wait(500);
  const singleCancelNotice = await page.locator('.reader-locate-results .reader-locate-hint').last().innerText().catch(() => '');
  const singleCancelProgress = await page.locator('.reader-locate-progress').count();
  const singleCancelCache = cacheFiles('pdf-v1-').length;
  check(
    'P3 单本建索引可取消且取消后不写缓存',
    singleCancelButton === 1 &&
      singleCancelNotice.includes('已取消') &&
      singleCancelProgress === 0 &&
      singleCancelCache === singleCancelCacheBefore,
    `cancel=${singleCancelButton} / notice=${singleCancelNotice.slice(0, 16)} / progress=${singleCancelProgress} / cache ${singleCancelCacheBefore}→${singleCancelCache}`,
  );
  await page.keyboard.press('Escape');
  await wait(300);
  await backToShelf();

  // ---------- 大样本：100 页 PDF（逐页进度 + 耗时 + 缓存完整 + 复用） ----------
  await openBook(bigPdfBook);
  await page.locator('.pdf-page canvas').first().waitFor({ timeout: 30000 });
  await wait(800);
  const bigPdfQuote = await page.evaluate(() => {
    const layers = Array.from(document.querySelectorAll('.pdf-text-layer'));
    const active = layers
      .map((layer) => (layer.textContent ?? '').replace(/\s+/g, ' ').trim())
      .find((text) => text.length >= 30);
    return (active ?? '').slice(0, 40);
  });
  if (!bigPdfQuote) throw new Error('100 页 PDF 首页未取到文字层');
  await openLocatePanel();
  await page.evaluate(() => {
    window.__bigProgressSeen = 0;
    window.__bigProgressTotal = 0;
    const watch = new MutationObserver(() => {
      const el = document.querySelector('.reader-locate-progress');
      if (!el) return;
      window.__bigProgressSeen += 1;
      const match = /(\d+)\s*\/\s*(\d+)/.exec(el.textContent ?? '');
      if (match) window.__bigProgressTotal = Math.max(window.__bigProgressTotal, Number(match[2]));
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.__bigProgressWatch = watch;
  });
  const bigPdfStarted = Date.now();
  await page.fill('.reader-locate-input', bigPdfQuote);
  await page.click('.reader-locate-submit');
  await page
    .waitForFunction(
      () =>
        document.querySelector('.reader-locate-item:not(.is-near), .reader-locate-history, .reader-locate-hint.is-error') &&
        !document.querySelector('.reader-locate-progress'),
      null,
      { timeout: 30000 },
    )
    .catch(() => {});
  const bigPdfElapsed = Date.now() - bigPdfStarted;
  const bigPdfProgress = await page.evaluate(() => {
    window.__bigProgressWatch?.disconnect();
    return { seen: window.__bigProgressSeen ?? 0, total: window.__bigProgressTotal ?? 0 };
  });
  const bigPdfCandidates = await page.locator('.reader-locate-item:not(.is-near)').count();
  check(
    '100 页 PDF 定位命中并显示逐页进度',
    bigPdfCandidates >= 1 && bigPdfProgress.seen > 0 && bigPdfProgress.total >= 2,
    `候选 ${bigPdfCandidates} / 进度更新 ${bigPdfProgress.seen} 次 total ${bigPdfProgress.total} / ${bigPdfElapsed}ms`,
  );
  const bigPdfCacheName = await waitUntil(() => {
    const names = cacheFiles('pdf-v1-').filter((name) => !pdfCacheNames.includes(name));
    return names[0] ?? '';
  });
  const bigPdfCacheData = bigPdfCacheName ? readCacheJson(bigPdfCacheName) : null;
  const bigPdfPages = Array.isArray(bigPdfCacheData?.pages) ? bigPdfCacheData.pages.length : 0;
  const bigPdfRectOk = Boolean(
    bigPdfCacheData?.pages?.[Math.min(40, bigPdfPages - 1)]?.items?.some?.((item) => item && item.rect),
  );
  check(
    '100 页 PDF 文本与坐标缓存完整落盘',
    bigPdfCacheData?.v === 1 && bigPdfPages === 100 && bigPdfRectOk,
    `${bigPdfCacheName || '无文件'} / ${bigPdfPages} 页 / 坐标 ${bigPdfRectOk}`,
  );
  await page.keyboard.press('Escape');
  await wait(300);
  await backToShelf();

  // 重开同一本 100 页 PDF：从缓存直接匹配，不重写缓存文件。
  await wait(600);
  await openBook(bigPdfBook);
  await page.locator('.pdf-page canvas').first().waitFor({ timeout: 30000 });
  await wait(600);
  await openLocatePanel();
  const bigPdfMtimeBefore = bigPdfCacheName ? cacheStat(bigPdfCacheName) : 0;
  const bigPdfSecondStarted = Date.now();
  await page.fill('.reader-locate-input', bigPdfQuote);
  await page.click('.reader-locate-submit');
  await page
    .waitForFunction(
      () => document.querySelector('.reader-locate-item:not(.is-near), .reader-locate-history') && !document.querySelector('.reader-locate-progress'),
      null,
      { timeout: 20000 },
    )
    .catch(() => {});
  const bigPdfSecondElapsed = Date.now() - bigPdfSecondStarted;
  const bigPdfSecondCandidates = await page.locator('.reader-locate-item:not(.is-near)').count();
  await wait(400);
  const bigPdfMtimeAfter = bigPdfCacheName ? cacheStat(bigPdfCacheName) : 0;
  check(
    '100 页 PDF 重开复用磁盘缓存（不重写）',
    bigPdfSecondCandidates >= 1 && bigPdfMtimeBefore > 0 && bigPdfMtimeAfter === bigPdfMtimeBefore,
    `候选 ${bigPdfSecondCandidates} / ${bigPdfSecondElapsed}ms / mtime ${bigPdfMtimeBefore} → ${bigPdfMtimeAfter}`,
  );
  await page.keyboard.press('Escape');
  await wait(300);
  await backToShelf();

  // ---------- 大样本：长章节 EPUB（单章约 6 万字，进度 + 耗时 + 缓存） ----------
  await wait(600);
  await openBook(longEpubBook);
  await wait(900);
  const longEpubQuote = await page.evaluate(() => {
    const frame = document.querySelector('.reader-viewport iframe');
    const doc = frame?.contentDocument;
    const paragraphs = Array.from(doc?.querySelectorAll('p') ?? [])
      .map((item) => (item.textContent ?? '').trim())
      .filter((text) => text.length >= 30);
    return paragraphs[Math.min(paragraphs.length - 1, Math.floor(paragraphs.length / 2))]?.slice(0, 50) ?? '';
  });
  if (!longEpubQuote) throw new Error('长章节 EPUB 未取到长段落');
  await openLocatePanel();
  await page.evaluate(() => {
    window.__longProgressSeen = 0;
    const watch = new MutationObserver(() => {
      if (document.querySelector('.reader-locate-progress')) window.__longProgressSeen += 1;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    window.__longProgressWatch = watch;
  });
  const longEpubStarted = Date.now();
  await page.fill('.reader-locate-input', longEpubQuote);
  await page.click('.reader-locate-submit');
  await page
    .waitForFunction(
      () => document.querySelector('.reader-locate-item:not(.is-near), .reader-locate-history, .reader-locate-hint.is-error') && !document.querySelector('.reader-locate-progress'),
      null,
      { timeout: 20000 },
    )
    .catch(() => {});
  const longEpubElapsed = Date.now() - longEpubStarted;
  const longProgressSeen = await page.evaluate(() => {
    window.__longProgressWatch?.disconnect();
    return window.__longProgressSeen ?? 0;
  });
  const longEpubCandidates = await page.locator('.reader-locate-item:not(.is-near)').count();
  check(
    '长章节 EPUB（约 6 万字单章）定位命中并显示进度',
    longEpubCandidates >= 1 && longProgressSeen > 0,
    `候选 ${longEpubCandidates} / 进度更新 ${longProgressSeen} 次 / ${longEpubElapsed}ms`,
  );
  await page.keyboard.press('Escape');
  await wait(300);
  await backToShelf();

  // ---------- P2：繁简/异体字、书库范围、跨书跳转、AI 辅助默认关闭 ----------
  await wait(500);
  await openBook(txtBook);
  await openLocatePanel();
  const p2Scopes = await page.locator('.reader-locate-scope .reader-choice').allInnerTexts();
  const p2AiChecked = await page.locator('.reader-locate-ai input').isChecked().catch(() => null);
  check(
    'P2 面板提供书库范围且 AI 辅助默认关闭',
    p2Scopes.map((item) => item.trim()).join('/') === '全书/本章/书库' && p2AiChecked === false,
    `${p2Scopes.map((item) => item.trim()).join('/')} / ai=${p2AiChecked}`,
  );

  const traditionalQuery = '只登記電子書的原始路徑，不複製、不上傳';
  await submitLocate(traditionalQuery);
  const tradCount = await page.locator('.reader-locate-item:not(.is-near)').count();
  const tradTag = await page
    .locator('.reader-locate-item:not(.is-near)')
    .first()
    .locator('.reader-locate-tag')
    .innerText()
    .catch(() => '');
  check('P2 繁体查询命中简体原文', tradCount >= 1 && tradTag.includes('精确'), `${tradCount} 条 / ${tradTag}`);
  await shot('10-p2-traditional');

  // P3：候选可复制/导出为 Markdown 报告（这里验证复制按钮与导出按钮存在，导出对话框不弹原生窗口）。
  const exportButtons = await page.locator('.reader-locate-result-actions .reader-locate-action').allInnerTexts();
  await page.evaluate(() => {
    window.__readflowCopied = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.__readflowCopied = text;
        },
      },
      configurable: true,
    });
  });
  await page.locator('.reader-locate-action', { hasText: '复制结果' }).click();
  await wait(350);
  const copiedMd = await page.evaluate(() => window.__readflowCopied ?? '');
  const copyToast = await page.locator('.toast-success').last().innerText().catch(() => '');
  check(
    'P3 候选可复制为 Markdown 结果且提供导出按钮',
    exportButtons.map((item) => item.trim()).join('/') === '复制结果/导出 .md' &&
      copiedMd.includes('# 文本定位结果') &&
      copiedMd.includes('- 查询：') &&
      copiedMd.includes('精确 ·') &&
      copiedMd.includes('**') &&
      copyToast.includes('已复制'),
    `${exportButtons.map((item) => item.trim()).join('/')} / ${copyToast.replace(/\s+/g, ' ').slice(0, 24)}`,
  );
  await page.evaluate(() => {
    delete navigator.clipboard;
  });

  // 书库范围：数字/百分比等输入解析应明确提示不支持，而不是误跳。
  await page.locator('.reader-locate-scope .reader-choice', { hasText: '书库' }).click();
  const footerBeforeLibrary = await footer();
  await submitLocate('42%');
  const libraryParseHint = await page.locator('.reader-locate-hint.is-error').innerText().catch(() => '');
  const footerAfterLibraryParse = await footer();
  check(
    'P2 书库范围输入百分比给出明确提示且不跳转',
    libraryParseHint.includes('书库范围只支持原文匹配') && footerBeforeLibrary === footerAfterLibraryParse,
    libraryParseHint.slice(0, 36),
  );

  // 跨书：在 TXT 的阅读页用「书库」范围找 EPUB 里的段落 → 跳转目标书并自动定位。
  await page.fill('.reader-locate-input', epubQuote);
  await page.click('.reader-locate-submit');
  await page
    .waitForFunction(
      () =>
        document.querySelector('.reader-locate-item:not(.is-near), .reader-locate-hint.is-error, .reader-panel-empty') &&
        !document.querySelector('.reader-locate-progress'),
      null,
      { timeout: 30000 },
    )
    .catch(() => {});
  const crossCount = await page.locator('.reader-locate-item:not(.is-near)').count();
  const crossBookLabel = await page
    .locator('.reader-locate-item:not(.is-near) .reader-locate-book')
    .first()
    .innerText()
    .catch(() => '');
  await shot('11-p2-library-candidates');
  check(
    'P2 书库范围命中其他书并显示书名',
    crossCount >= 1 && crossBookLabel.includes('验证样书'),
    `${crossCount} 条 / ${crossBookLabel}`,
  );
  await page.locator('.reader-locate-item:not(.is-near)').first().click();
  await page.waitForFunction((id) => location.pathname === `/read/${id}`, epubBook.id, { timeout: 12000 }).catch(() => {});
  const crossOpened = page.url().includes(`/read/${epubBook.id}`);
  let crossResumed = false;
  if (crossOpened) {
    await waitReader();
    crossResumed = Boolean(
      await waitUntil(
        async () => {
          const toast = await page.locator('.toast-success').last().innerText().catch(() => '');
          return toast.includes('已定位到');
        },
        20000,
      ),
    );
  }
  const crossUrl = page.url();
  check('P2 跨书候选跳转到目标书并重新定位', crossOpened && crossResumed, `${crossUrl} / resumed=${crossResumed}`);
  await shot('12-p2-crossbook-resumed');
  await page.keyboard.press('Escape').catch(() => {});
  await wait(300);
  await backToShelf();

  // AI 辅助：默认关闭；显式开启后提示数据边界；隔离环境无 Key 时报明确错误。
  await wait(400);
  await openBook(txtBook);
  await openLocatePanel();
  await page.locator('.reader-locate-ai input').check();
  await wait(200);
  const aiHint = await page.locator('.reader-locate-hint.is-ai').innerText().catch(() => '');
  await page.fill('.reader-locate-input', '我记得有一段讲阅读器只登记原始路径不复制文件的内容');
  await page.click('.reader-locate-submit');
  await page
    .waitForFunction(() => document.querySelector('.reader-locate-hint.is-error'), null, { timeout: 20000 })
    .catch(() => {});
  const aiError = await page.locator('.reader-locate-hint.is-error').innerText().catch(() => '');
  const aiPanelOpen = (await page.locator('.reader-locate-panel').count()) === 1;
  check(
    'P2 AI 辅助提示只发送大意且无 Key 时明确报错不崩溃',
    aiHint.includes('书籍正文不会上传') && aiError.length > 0 && (aiError.includes('AI 密钥') || aiError.includes('AI 辅助定位失败')) && aiPanelOpen,
    `${aiHint.slice(0, 20)} / ${aiError.slice(0, 36)}`,
  );
  await shot('13-p2-ai-error');
  await page.keyboard.press('Escape');
  await wait(300);
  await backToShelf();

  // 设置页：软件更新入口、仓库格式校验与链接规范化（不实际联网检查）。
  await page.click('a.nav-item[href="/settings"]');
  await page.waitForFunction(() => location.pathname === '/settings', null, { timeout: 8000 });
  const updateSection = page.locator('.settings-section', { hasText: '软件更新' }).first();
  const updateSectionVisible = (await updateSection.count()) === 1;
  const updateInput = page.locator('.update-field input');
  await updateInput.fill('bad/repo/extra');
  await page.locator('.settings-section', { hasText: '软件更新' }).locator('button', { hasText: '检查更新' }).click();
  await wait(250);
  const invalidRepoMessage = await page.locator('.update-status.is-bad').innerText().catch(() => '');
  await updateInput.fill('https://github.com/DemoOwner/ReadFlow.git');
  await updateInput.blur();
  await wait(300);
  const normalizedRepo = await updateInput.inputValue();
  check(
    '更新：设置页提供 GitHub 更新源配置并校验仓库格式',
    updateSectionVisible &&
      invalidRepoMessage.includes('owner/repo') &&
      normalizedRepo === 'DemoOwner/ReadFlow',
    `${updateSectionVisible ? 'section ok' : 'section missing'} / ${invalidRepoMessage.slice(0, 24)} / ${normalizedRepo}`,
  );
  await page.click('a.nav-item[href="/"]').catch(() => {});
  await wait(300);

  const realErrors = errors.filter((message) => !message.includes('favicon.ico'));
  check('全流程控制台零 error', realErrors.length === 0, realErrors.slice(0, 4).join(' | '));
} finally {
  await backToShelf().catch(() => {});
  await removeByTitles(KEYWORDS);
  const passed = results.filter((item) => item.ok).length;
  const payload = {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed,
    failed: results.length - passed,
    consoleErrors: errors,
    results,
  };
  fs.writeFileSync(path.join(OUT, 'e2e-result.json'), JSON.stringify(payload, null, 2));
  console.log(`\nPHASE9_E2E ${passed}/${results.length}`);
  if (passed !== results.length) process.exitCode = 1;
  await sleep(200);
  await browser.close().catch(() => {});
}