import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TD = path.join(ROOT, 'testdata');
const OUT = path.join(ROOT, 'artifacts', 'phase1');
const FILES = {
  epub: `${TD}/ReadFlow 验证样书.epub`,
  pdf: `${TD}/ReadFlow PDF 样本.pdf`,
  txt: `${TD}/ReadFlow TXT 样本.txt`,
  md: `${TD}/ReadFlow Markdown 样本.md`,
};
const MOVED = `${TD}/moved-copy.epub`;
const MISMATCH = `${TD}/hash-mismatch.epub`;

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const pages = browser.contexts().flatMap((c) => c.pages());
const page = pages.find((p) => p.url().includes('1420'));
if (!page) throw new Error('ReadFlow 页面未找到');

const consoleErrors = [];
const consoleWarnings = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
  if (msg.type() === 'warning') consoleWarnings.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`PAGEERROR ${String(err)}`));

const dev = (fn, ...args) => page.evaluate(fn, ...args);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const wait = (ms = 700) => page.waitForTimeout(ms);

try {
  await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
  await wait(500);
  const identifier = process.env.READFLOW_E2E_IDENTIFIER;
  const logPath = path.join(process.env.LOCALAPPDATA ?? '', identifier ?? 'com.readflow.app', 'logs', 'readflow.log');
  const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  check('持久化日志已写入', logText.includes('"target":"app"') && logText.includes('"level":"info"'), logPath);
  await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'E2E 日志探针' })));
  await wait(400);
  const logAfter = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  check('前端异常已落盘', logAfter.includes('E2E 日志探针'));
  check('日志不含测试 Key', !logAfter.includes('mock-key'));

  // 1. 四格式导入
  const summary = await dev((paths) => window.__readflowDev.importPaths(paths), Object.values(FILES));
  console.log('import summary:', JSON.stringify(summary, null, 2));
  check('导入 4 个不同格式文件', summary.imported === 4 && summary.duplicates === 0 && summary.failed === 0,
    JSON.stringify({ imported: summary.imported, duplicates: summary.duplicates, failed: summary.failed }));

  let books = await dev(() => window.__readflowDev.list());
  check('数据库记录数为 4', books.length === 4, `count=${books.length}`);
  const formats = books.map((b) => b.format).sort().join(',');
  check('格式覆盖 epub/markdown/pdf/txt', formats === 'epub,markdown,pdf,txt', formats);
  check('EPUB 元数据标题', books.find((b) => b.format === 'epub')?.title === 'ReadFlow 验证样书',
    books.find((b) => b.format === 'epub')?.title);
  check('EPUB 元数据作者', books.find((b) => b.format === 'epub')?.author === 'ReadFlow 测试组',
    books.find((b) => b.format === 'epub')?.author);
  check('Markdown 首个 H1 作为标题', books.find((b) => b.format === 'markdown')?.title === 'ReadFlow Markdown 样本',
    books.find((b) => b.format === 'markdown')?.title);
  check('TXT 使用文件名作为标题', books.find((b) => b.format === 'txt')?.title === 'ReadFlow TXT 样本',
    books.find((b) => b.format === 'txt')?.title);
  const withCover = books.filter((b) => b.coverPath);
  check('EPUB 与 PDF 封面已生成并落盘', withCover.length === 2, `coverPath=${withCover.length}`);
  for (const b of withCover) {
    check(`封面文件存在：${b.format}`, fs.existsSync(b.coverPath ?? ''), b.coverPath ?? '');
  }
  await wait(1200);
  await shot('02-grid-4-books');

  // 2. 重复导入拦截
  const dup = await dev((paths) => window.__readflowDev.importPaths(paths), Object.values(FILES));
  books = await dev(() => window.__readflowDev.list());
  check('重复导入全部拦截', dup.duplicates === 4 && dup.imported === 0 && books.length === 4,
    JSON.stringify({ duplicates: dup.duplicates, imported: dup.imported, count: books.length }));

  // 3. 文件缺失与恢复
  fs.renameSync(FILES.txt, `${FILES.txt}.bak`);
  await dev(() => window.__readflowDev.refresh());
  let list = await dev(() => window.__readflowDev.list());
  check('移动源文件后标记缺失', list.find((b) => b.format === 'txt')?.missing === true);
  fs.renameSync(`${FILES.txt}.bak`, FILES.txt);
  await dev(() => window.__readflowDev.refresh());
  list = await dev(() => window.__readflowDev.list());
  check('文件恢复后缺失标记清除', list.find((b) => b.format === 'txt')?.missing === false);

  // 4. 重定位：同内容成功、不同内容拒绝
  const epubBook = list.find((b) => b.format === 'epub');
  fs.copyFileSync(FILES.epub, MOVED);
  const relocated = await dev(([id, p]) => window.__readflowDev.relocate(id, p), [epubBook.id, MOVED]);
  check('同哈希重定位成功', relocated.filePath === MOVED && relocated.contentHash === epubBook.contentHash);

  fs.copyFileSync(MOVED, MISMATCH);
  fs.appendFileSync(MISMATCH, Buffer.from('readflow-mismatch'));
  const mismatchResult = await dev(async ([id, p]) => {
    try {
      await window.__readflowDev.relocate(id, p);
      return { ok: true };
    } catch (err) {
      return { ok: false, code: err?.code, message: err?.message };
    }
  }, [epubBook.id, MISMATCH]);
  check('不同内容重定位抛出 HASH_MISMATCH', mismatchResult.code === 'HASH_MISMATCH', JSON.stringify(mismatchResult));

  const restored = await dev(([id, p, skip]) => window.__readflowDev.relocate(id, p, skip), [epubBook.id, FILES.epub, true]);
  check('确认后可跳过哈希重新关联', restored.filePath === FILES.epub && restored.contentHash === epubBook.contentHash,
    JSON.stringify({ path: restored.filePath, hashMatches: restored.contentHash === epubBook.contentHash }));
  await dev(() => window.__readflowDev.refresh());

  // 5. 分类创建与归类（真实 UI 流程）
  await page.click('[aria-label="新建分类"]');
  await page.fill('#category-name', '技术');
  await page.click('.modal-foot button:has-text("创建")');
  await wait();
  const categories = await dev(() => window.__readflowDev.categories());
  check('侧栏创建分类', categories.length === 1 && categories[0].name === '技术', JSON.stringify(categories));
  await page.click('a.nav-item[href="/"]');
  await wait();

  const mdBook = (await dev(() => window.__readflowDev.list())).find((b) => b.format === 'markdown');
  await dev((id) => window.__readflowDev.openDetail(id), mdBook.id);
  await wait();
  await page.selectOption('#detail-category', { label: '技术' });
  await wait();
  let afterCategorize = await dev(() => window.__readflowDev.list());
  check('详情抽屉归类生效', afterCategorize.find((b) => b.id === mdBook.id)?.categoryId === categories[0].id);
  await shot('03-detail-drawer');
  await page.click('[aria-label="关闭详情"]');
  await wait();

  // 6. 状态与收藏
  await dev((id) => window.__readflowDev.setStatus(id, 'reading'), epubBook.id);
  await dev((id) => window.__readflowDev.setFavorite(id, true), epubBook.id);
  afterCategorize = await dev(() => window.__readflowDev.list());
  const updatedEpub = afterCategorize.find((b) => b.id === epubBook.id);
  check('阅读状态持久化', updatedEpub.status === 'reading', updatedEpub.status);
  check('收藏状态持久化', updatedEpub.favorite === true);

  // 7. 搜索与视图切换
  await page.fill('.search-box input', 'Markdown');
  await wait(400);
  const visibleCards = await page.locator('.book-card').count();
  check('搜索过滤命中 1 本', visibleCards === 1, `cards=${visibleCards}`);
  await page.fill('.search-box input', '');
  await wait(400);

  await shot('04-grid-4-books');
  await page.click('[aria-label="列表视图"]');
  await wait(700);
  const rows = await page.locator('.book-row').count();
  check('列表视图渲染 4 行', rows === 4, `rows=${rows}`);
  await shot('05-list-view');
  await page.click('[aria-label="网格视图"]');
  await wait(500);

  // 8. 移除记录：确认弹窗 + 原文件保留
  const txtBook = (await dev(() => window.__readflowDev.list())).find((b) => b.format === 'txt');
  await dev((id) => window.__readflowDev.openDetail(id), txtBook.id);
  await wait();
  await page.click('.detail-footer button:has-text("移除书架记录")');
  await wait(400);
  const confirmText = await page.locator('.confirm-message').innerText();
  check('移除前出现确认弹窗并说明原文件保留', confirmText.includes('原始电子书文件不会被删除'), confirmText.split('\n')[0]);
  await shot('06-remove-confirm');
  await page.click('.modal-foot button:has-text("移除记录")');
  await wait();
  const afterRemove = await dev(() => window.__readflowDev.list());
  check('移除后记录数减为 3', afterRemove.length === 3, `count=${afterRemove.length}`);
  check('移除记录未删除原文件', fs.existsSync(FILES.txt), FILES.txt);

  const reimport = await dev((p) => window.__readflowDev.importPaths([p]), FILES.txt);
  check('移除后可重新导入', reimport.imported === 1, JSON.stringify({ imported: reimport.imported, failed: reimport.failed }));
  await wait(900);

  // 9. 设置与主题
  await page.click('a.nav-item[href="/settings"]');
  await wait(900);
  await page.click('.theme-option:has-text("暗色")');
  await wait(600);
  const darkTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  check('暗色主题切换生效', darkTheme === 'dark', darkTheme);
  await shot('07-settings-dark');
  await page.click('.theme-option:has-text("暖色")');
  await wait(600);
  const warmTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  check('暖色主题切换生效', warmTheme === 'warm', warmTheme);
  await page.click('.theme-option:has-text("明亮")');
  await wait(600);
  await page.click('a.nav-item[href="/"]');
  await wait(800);

  // 10. 三分辨率与溢出
  for (const [w, h] of [[1280, 720], [1440, 900], [1920, 1080]]) {
    await dev(([width, height]) => window.__readflowDev.setWindowSize(width, height), [w, h]);
    await wait(900);
    const info = await page.evaluate(() => {
      const content = document.querySelector('.content');
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        contentClientWidth: content?.clientWidth ?? 0,
        contentScrollWidth: content?.scrollWidth ?? 0,
      };
    });
    check(`${w}×${h} 无横向溢出`, info.scrollWidth <= info.innerWidth && info.bodyScrollWidth <= info.innerWidth && info.contentScrollWidth <= info.contentClientWidth + 1, JSON.stringify(info));
    await shot(`08-${w}x${h}`);
  }

  // 11. 最近阅读 / 笔记 / 设置 页面无假功能
  for (const [href, label] of [['/recent', '最近阅读'], ['/notes', '阅读笔记'], ['/settings', '设置']]) {
    await page.click(`a.nav-item[href="${href}"]`);
    await wait(500);
    const text = await page.locator('.view').innerText();
    check(`${label} 页面渲染`, text.length > 20, text.slice(0, 80).replace(/\n/g, ' / '));
  }

  // 12. 控制台
  check('控制台零 error', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 600));
  check('无页面级异常', !consoleErrors.some((e) => e.startsWith('PAGEERROR')));

  const finalBooks = await dev(() => window.__readflowDev.list());
  console.log('final books:', JSON.stringify(finalBooks.map((b) => ({ title: b.title, format: b.format, status: b.status, favorite: b.favorite, missing: b.missing, category: b.categoryId })), null, 2));
} catch (err) {
  console.error('E2E ABORTED:', err);
  results.push({ name: 'e2e-execution', ok: false, detail: String(err) });
  try {
    await shot('99-failure');
  } catch {}
} finally {
  for (const p of [MOVED, MISMATCH]) {
    try { if (fs.existsSync(p)) fs.rmSync(p); } catch {}
  }
  try { if (fs.existsSync(`${FILES.txt}.bak`)) fs.renameSync(`${FILES.txt}.bak`, FILES.txt); } catch {}
  const failed = results.filter((r) => !r.ok);
  console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log('FAILED:', JSON.stringify(failed, null, 2));
  if (consoleWarnings.length) console.log('WARNINGS:', JSON.stringify(consoleWarnings.slice(0, 10), null, 2));
  await browser.close();
  process.exitCode = failed.length ? 1 : 0;
}
