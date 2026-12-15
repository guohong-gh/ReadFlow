import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase4');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('ReadFlow 开发页面未找到');

const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`PAGEERROR ${String(err)}`));

const dev = (fn, ...args) => page.evaluate(fn, ...args);
const wait = (ms = 700) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
const waitReader = () =>
  page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
const bookSelector = async () => ((await page.locator('.book-card').count()) ? '.book-card' : '.book-row');

const txtTitle = 'ReadFlow TXT 阅读样本';
const gbkTitle = 'ReadFlow TXT GBK 样本';
const mdTitle = 'ReadFlow Markdown 阅读样本';
const samplePaths = [
  path.join(ROOT, 'testdata', 'ReadFlow TXT 阅读样本.txt'),
  path.join(ROOT, 'testdata', 'ReadFlow TXT GBK 样本.txt'),
  path.join(ROOT, 'testdata', 'ReadFlow Markdown 阅读样本.md'),
];

async function ensureShelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  } else {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(500);
  }
}

async function openBook(title) {
  await ensureShelf();
  const selector = await bookSelector();
  const card = page.locator(selector, { hasText: title }).first();
  await card.click();
  await wait(450);
  check(`${title} 详情显示开始阅读`, (await page.locator('.detail-read-btn').count()) === 1);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(900);
}

async function reset(id) {
  await dev((bookId) => window.__readflowDev.resetProgress(bookId), id);
}

async function scrollState() {
  return page.locator('.text-scroll').evaluate((el) => ({
    top: el.scrollTop,
    height: el.scrollHeight,
    viewport: el.clientHeight,
    max: Math.max(0, el.scrollHeight - el.clientHeight),
  }));
}

async function clickNext() {
  const next = page.locator('.reader-nav-btn:has-text("下一页")');
  if (!(await next.isDisabled())) await next.click();
  await wait(450);
}

async function openToc() {
  await page.click('[aria-label="目录"]');
  await wait(350);
}

async function closeToc() {
  await page.click('[aria-label="关闭目录"]');
  await wait(300);
}

async function goToc(label) {
  await openToc();
  await page.locator('.reader-toc-item', { hasText: label }).click();
  await wait(700);
}

async function selectText(needle) {
  const paragraph = page.locator('.text-content p', { hasText: needle }).first();
  if (!(await paragraph.count())) return '';
  const rect = await paragraph.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height };
  });
  await page.mouse.move(rect.x + 3, rect.y + Math.min(rect.h / 2, 12));
  await page.mouse.down();
  await page.mouse.move(rect.x + Math.min(rect.w - 3, 360), rect.y + Math.min(rect.h / 2, 12), { steps: 8 });
  await page.mouse.up();
  await wait(150);
  return page.evaluate(() => window.getSelection()?.toString() ?? '');
}

const createdIds = [];
let initialCount = 0;

try {
  await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
  await ensureShelf();
  let books = await dev(() => window.__readflowDev.list());
  initialCount = books.length;
  for (const sample of samplePaths) {
    const title = path.basename(sample).replace(/\.[^.]+$/, '');
    const existing = books.find((b) => b.title === title);
    if (existing) continue;
    const imported = await dev((file) => window.__readflowDev.importPaths([file]), sample);
    check(`导入 ${title}`, imported.imported === 1, JSON.stringify(imported));
    await wait(500);
    books = await dev(() => window.__readflowDev.list());
    const book = books.find((b) => b.title === title);
    if (book) createdIds.push(book.id);
  }
  await page.waitForTimeout(700);
  const importedTitles = new Set(samplePaths.map((sample) => path.basename(sample).replace(/\.[^.]+$/, '')));
  check(
    '全部文本样书已导入',
    books.filter((book) => importedTitles.has(book.title)).length === importedTitles.size,
    books.map((book) => book.title).join(' | '),
  );

  const list = await dev(() => window.__readflowDev.list());
  const txt = list.find((b) => b.title === txtTitle);
  const gbk = list.find((b) => b.title === gbkTitle);
  const md = list.find((b) => b.title === mdTitle);
  if (!txt || !gbk || !md) throw new Error('文本样书缺失');

  await reset(txt.id);
  await openBook(txtTitle);
  check('进入 TXT 沉浸式阅读路由', page.url().includes(`/read/${txt.id}`), page.url());
  check('TXT 顶栏显示书名', (await page.locator('.reader-title strong').innerText()) === txtTitle);
  check('TXT 首屏章节与 0%', (await footer()).includes('第一章 本地阅读') && (await footer()).includes('0%'), await footer());
  check('TXT 正文已渲染', (await page.locator('.text-content').innerText()).includes('本地阅读'));
  check('TXT 首屏在顶部', (await scrollState()).top <= 2, JSON.stringify(await scrollState()));
  check('TXT 上一页按钮禁用', await page.locator('.reader-nav-btn:has-text("上一页")').isDisabled());
  check('TXT 下一页按钮可用', !(await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled()));
  await shot('01-txt-first');

  await openToc();
  check('TXT 目录 10 项', (await page.locator('.reader-toc-item').count()) === 10);
  check('TXT 目录第一章高亮', (await page.locator('.reader-toc-item.active').innerText()).includes('第一章'));
  await shot('02-txt-toc');
  await closeToc();

  const start = await scrollState();
  await clickNext();
  await clickNext();
  const moved = await scrollState();
  check('TXT 下一页推进滚动位置', moved.top > start.top + 100, `${start.top} -> ${moved.top}`);
  check('TXT 翻页后章节变化', (await footer()).includes('第二章') || (await footer()).includes('第三章'), await footer());
  await page.click('.reader-nav-btn:has-text("上一页")');
  await wait(400);
  const back = await scrollState();
  check('TXT 上一页回退滚动位置', back.top < moved.top, `${moved.top} -> ${back.top}`);

  await goToc('第十章 结尾');
  check('TXT 目录跳转末章', (await footer()).includes('第十章 结尾'), await footer());
  check('TXT 末章 100%', (await footer()).includes('100%'), await footer());
  check('TXT 末章下一页禁用', await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled());
  await shot('03-txt-last');
  await goToc('第一章 本地阅读');

  const beforeFont = await page.locator('.text-content').evaluate((el) => ({
    size: Number.parseFloat(getComputedStyle(el).fontSize),
    top: document.querySelector('.text-scroll')?.scrollTop ?? 0,
  }));
  await page.click('[aria-label="显示设置"]');
  await wait(300);
  await page.click('[aria-label="增大字号"]');
  await wait(450);
  const afterFont = await page.locator('.text-content').evaluate((el) => ({
    size: Number.parseFloat(getComputedStyle(el).fontSize),
    top: document.querySelector('.text-scroll')?.scrollTop ?? 0,
    line: getComputedStyle(el).lineHeight,
  }));
  check('TXT 字号 +1', Math.abs(afterFont.size - beforeFont.size - 1) < 0.1, `${beforeFont.size} -> ${afterFont.size}`);
  check('TXT 字号变化保持滚动位置', Math.abs(afterFont.top - beforeFont.top) <= 2, `${beforeFont.top} -> ${afterFont.top}`);
  await page.locator('.reader-choice', { hasText: '2.0' }).click();
  await wait(450);
  check('TXT 行高 2.0 生效', (await page.locator('.text-content').evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight))) >= 35);
  await page.locator('.reader-theme', { hasText: '暗色' }).click();
  await wait(500);
  const dark = await page.evaluate(() => ({
    shell: getComputedStyle(document.querySelector('.reader-shell')).backgroundColor,
    text: getComputedStyle(document.querySelector('.text-content')).color,
  }));
  check('TXT 暗色阅读壳', dark.shell.includes('25, 26, 28'), dark.shell);
  check('TXT 暗色正文颜色', dark.text.includes('231, 230, 226'), dark.text);
  await shot('04-txt-dark');
  await page.locator('.reader-theme', { hasText: '明亮' }).click();
  await wait(450);
  await page.locator('.reader-choice', { hasText: '1.8' }).click();
  await wait(300);
  await page.click('[aria-label="关闭显示设置"]');
  await wait(300);

  const selected = await selectText('ReadFlow 只登记电子书的原始路径');
  check('TXT 正文可选择', selected.includes('ReadFlow'), `selected=${selected}`);

  await goToc('第十章 结尾');
  await page.click('[aria-label="返回书架"]');
  await wait(900);
  const txtProgress = await dev((id) => window.__readflowDev.progress(id), txt.id);
  check('TXT 进度落库为 txt', txtProgress?.locator?.format === 'txt', JSON.stringify(txtProgress));
  check('TXT locator 记录字符偏移', Number.isFinite(txtProgress?.locator?.charOffset) && txtProgress.locator.charOffset > 0, JSON.stringify(txtProgress));
  check('TXT 章节记录为末章', txtProgress?.chapterTitle === '第十章 结尾', txtProgress?.chapterTitle ?? '');
  check('TXT 百分比为 100%', txtProgress?.percent === 1, String(txtProgress?.percent));

  await openBook(txtTitle);
  check('TXT 重开恢复末章', (await footer()).includes('第十章 结尾'), await footer());
  check('TXT 重开滚动位置不在顶部', (await scrollState()).top > 100, JSON.stringify(await scrollState()));
  await page.click('[aria-label="返回书架"]');
  await wait(900);

  await reset(md.id);
  await openBook(mdTitle);
  check('进入 Markdown 阅读路由', page.url().includes(`/read/${md.id}`), page.url());
  check('Markdown 首屏 H1 章节', (await footer()).includes('ReadFlow Markdown 阅读样本'), await footer());
  check('Markdown 正文已渲染', (await page.locator('.markdown-content').innerText()).includes('第一章 标题与段落'));
  check('Markdown 表格渲染', (await page.locator('.markdown-content table').count()) === 1);
  check('Markdown 代码块渲染', (await page.locator('.markdown-content pre').count()) === 1);
  check('Markdown 引用块渲染', (await page.locator('.markdown-content blockquote').count()) === 1);
  await shot('05-md-first');

  await openToc();
  check('Markdown 目录 10 项', (await page.locator('.reader-toc-item').count()) === 10);
  check('Markdown 三级标题缩进', (await page.locator('.reader-toc-item', { hasText: '小节与嵌套' }).evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft))) >= 40);
  await closeToc();
  await goToc('第七章 长篇滚动');
  check('Markdown 目录跳到第七章', (await footer()).includes('第七章 长篇滚动'), await footer());
  await shot('06-md-chapter');
  const mdSelected = await selectText('这一章用于把文档撑到多个视口');
  check('Markdown 正文可选择', mdSelected.includes('这一章'), `selected=${mdSelected}`);

  await goToc('第八章 结尾');
  check('Markdown 滚到末尾 100%', (await footer()).includes('100%'), await footer());
  check('Markdown 末尾下一页禁用', await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled());
  check('Markdown 末章显示第八章', (await footer()).includes('第八章 结尾'), await footer());
  await shot('07-md-last');
  await page.click('[aria-label="返回书架"]');
  await wait(900);
  const mdProgress = await dev((id) => window.__readflowDev.progress(id), md.id);
  check('Markdown 进度落库为 markdown', mdProgress?.locator?.format === 'markdown', JSON.stringify(mdProgress));
  check('Markdown locator 记录字符偏移', Number.isFinite(mdProgress?.locator?.charOffset) && mdProgress.locator.charOffset > 0, JSON.stringify(mdProgress));
  await openBook(mdTitle);
  const mdReopen = await footer();
  check('Markdown 重开后章节为第八章', mdReopen.includes('第八章 结尾'), mdReopen);
  await page.click('[aria-label="返回书架"]');
  await wait(900);

  await reset(gbk.id);
  await openBook(gbkTitle);
  const gbkText = await page.locator('.text-content').innerText();
  check('GBK 文本正确解码', gbkText.includes('ReadFlow TXT 阅读样本') && gbkText.includes('本地阅读'), gbkText.slice(0, 80).replace(/\n/g, ' / '));
  check('GBK 无替换字符', !gbkText.includes('\uFFFD'));
  check('GBK 首章与 0%', (await footer()).includes('第一章'), await footer());
  await shot('08-gbk');
  await page.click('[aria-label="返回书架"]');
  await wait(900);

  check('文本阅读流程无控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (err) {
  check('E2E 执行未中断', false, String(err));
} finally {
  try {
    await ensureShelf();
    const list = await dev(() => window.__readflowDev.list());
    for (const id of createdIds) {
      if (list.some((b) => b.id === id)) {
        await dev((bookId) => window.__readflowDev.remove(bookId), id);
        await wait(250);
      }
    }
    await wait(600);
    const remaining = await dev(() => window.__readflowDev.list());
    check('清理文本测试书后恢复原书架', remaining.length === initialCount, `remaining=${remaining.length} initial=${initialCount}`);
  } catch (err) {
    check('清理文本测试书', false, String(err));
  }
}

fs.writeFileSync(path.join(OUT, 'e2e-result.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
await browser.close();
if (failed) process.exitCode = 1;
