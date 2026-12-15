import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'artifacts', 'phase3');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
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
const wait = (ms = 800) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
const waitReader = () =>
  page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
const samplePath = path.join(ROOT, 'testdata', 'ReadFlow PDF 多页样本.pdf');

async function ensureShelf() {
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  } else {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(700);
  }
}

async function openPdf(book) {
  await page.click(`.book-card:has-text("${book.title}")`);
  await wait(500);
  const button = page.locator('.detail-read-btn');
  check('PDF 详情抽屉显示开始阅读', (await button.count()) === 1);
  await button.click();
  await waitReader();
  await wait(1000);
}

async function setZoomTo(target) {
  await page.click('[aria-label="显示设置"]');
  await wait(300);
  let current = Number.parseInt((await page.locator('.reader-stepper-value').innerText()).replace('%', ''), 10);
  while (current > target) {
    await page.click('[aria-label="缩小"]');
    await wait(250);
    current = Number.parseInt((await page.locator('.reader-stepper-value').innerText()).replace('%', ''), 10);
  }
  while (current < target) {
    await page.click('[aria-label="放大"]');
    await wait(250);
    current = Number.parseInt((await page.locator('.reader-stepper-value').innerText()).replace('%', ''), 10);
  }
  await page.click('[aria-label="关闭显示设置"]');
  await wait(500);
  return current;
}

try {
  await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
  await ensureShelf();
  let books = await dev(() => window.__readflowDev.list());
  const existing = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
  if (!existing) {
    const imported = await dev((file) => window.__readflowDev.importPaths([file]), samplePath);
    check('导入 PDF 多页样本', imported.imported === 1, JSON.stringify(imported));
    books = await dev(() => window.__readflowDev.list());
  }
  const pdf = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
  if (!pdf) throw new Error('PDF 多页样本缺失');
  await dev((id) => window.__readflowDev.resetProgress(id), pdf.id);

  if (await page.locator('[aria-label="网格视图"]').count()) {
    await page.click('[aria-label="网格视图"]');
    await wait(500);
  }
  check('书架渲染 PDF 卡片', (await page.locator(`.book-card:has-text("${pdf.title}")`).count()) === 1);

  await openPdf(pdf);
  await page.click('[aria-label="显示设置"]');
  await wait(300);
  await page.locator('.reader-theme', { hasText: '明亮' }).click();
  await wait(600);
  await page.click('[aria-label="关闭显示设置"]');
  await wait(300);
  await setZoomTo(120);
  check('进入 PDF 沉浸式阅读路由', page.url().includes(`/read/${pdf.id}`), page.url());
  check('顶栏显示 PDF 书名', (await page.locator('.reader-title strong').innerText()) === pdf.title);
  check('首屏章节名', (await footer()).includes('第一章 阅读的意义'), await footer());
  check('首屏页码与进度', (await footer()).includes('第 1 / 8 页') && (await footer()).includes('0%'), await footer());
  check('连续滚动生成 8 个页槽', (await page.locator('.pdf-page').count()) === 8);

  const firstPage = await page.evaluate(() => {
    const pageEl = document.querySelector('.pdf-page');
    const canvas = pageEl?.querySelector('canvas');
    const ctx = canvas?.getContext('2d');
    let dark = 0;
    if (canvas && ctx) {
      const data = ctx.getImageData(0, 0, Math.min(canvas.width, 600), Math.min(canvas.height, 600)).data;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 230) dark += 1;
    }
    return {
      dark,
      spans: pageEl?.querySelectorAll('.pdf-text-layer span').length ?? 0,
      cssWidth: canvas ? Number.parseFloat(canvas.style.width) : 0,
      cssHeight: canvas ? Number.parseFloat(canvas.style.height) : 0,
    };
  });
  check('首屏画布已绘制内容', firstPage.dark > 500, `darkPixels=${firstPage.dark}`);
  check('首屏文本层已生成', firstPage.spans > 0, `spans=${firstPage.spans}`);
  check('页面保持 A4 比例', Math.abs(firstPage.cssWidth / firstPage.cssHeight - 595 / 842) < 0.01, `${firstPage.cssWidth}x${firstPage.cssHeight}`);

  const selection = await page.evaluate(() => {
    const layer = [...document.querySelectorAll('.pdf-text-layer')].find((l) => l.querySelector('span'));
    const span = layer?.querySelector('span');
    if (!span) return null;
    const r = span.getBoundingClientRect();
    return { text: span.textContent, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
  });
  if (selection) {
    await page.mouse.move(selection.rect.x + 2, selection.rect.y + selection.rect.h / 2);
    await page.mouse.down();
    await page.mouse.move(selection.rect.x + selection.rect.w - 2, selection.rect.y + selection.rect.h / 2, { steps: 8 });
    await page.mouse.up();
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
    check('PDF 文本层可选择', selected.includes('第一章'), `selected=${selected}`);
  } else {
    check('PDF 文本层可选择', false, '没有文本层 span');
  }
  await page.click('.reader-title').catch(() => {});
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  check('首页上一页禁用', await page.locator('.reader-nav-btn:has-text("上一页")').isDisabled());
  check('首页下一页可用', !(await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled()));
  await shot('01-first-page');

  await page.click('[aria-label="目录"]');
  await wait(500);
  check('PDF 目录共 8 项', (await page.locator('.reader-toc-item').count()) === 8);
  const tocLabels = await page.locator('.reader-toc-item').allInnerTexts();
  check('PDF 目录含两级标题', tocLabels.includes('第一章 阅读的意义') && tocLabels.includes('1.1 安静的力量'), tocLabels.join(' | '));
  check('目录当前页高亮', (await page.locator('.reader-toc-item.active').innerText()) === '第一章 阅读的意义');
  const paddings = await page.locator('.reader-toc-item').evaluateAll((els) => els.slice(0, 2).map((el) => Number.parseFloat(getComputedStyle(el).paddingLeft)));
  check('子目录缩进层级', paddings[1] > paddings[0], `p1=${paddings[0]} p2=${paddings[1]}`);
  await shot('02-toc');
  await page.locator('.reader-toc-item', { hasText: '第四章 工具与存在' }).click();
  await wait(1200);
  check('目录跳转到第四章起始页', (await footer()).includes('第 7 / 8 页') && (await footer()).includes('第四章'), await footer());
  check('目录跳转后自动关闭', (await page.locator('.reader-toc-panel').count()) === 0);

  await page.click('.reader-nav-btn:has-text("上一页")');
  await wait(1000);
  check('上一页回到 3.1 尾声前', (await footer()).includes('3.1 理解与判断') && (await footer()).includes('第 6 / 8 页'), await footer());
  await page.click('.reader-nav-btn:has-text("下一页")');
  await wait(1000);
  check('下一页回到第四章起始页', (await footer()).includes('第 7 / 8 页'), await footer());
  await page.click('.reader-nav-btn:has-text("下一页")');
  await wait(1000);
  check('末页页码与进度', (await footer()).includes('第 8 / 8 页') && (await footer()).includes('100%'), await footer());
  check('末页下一页禁用', await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled());
  check('末页上一页可用', !(await page.locator('.reader-nav-btn:has-text("上一页")').isDisabled()));
  await shot('03-last-page');

  // 连续滚动：直接滚动到第三页，页码随位置变化。
  await page.evaluate(() => {
    const scroll = document.querySelector('.pdf-scroll');
    const target = document.querySelectorAll('.pdf-page')[2];
    if (scroll && target) {
      scroll.scrollTop += target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8;
    }
  });
  await wait(700);
  check('连续滚动到第三页', (await footer()).includes('第 3 / 8 页'), await footer());
  await page.evaluate(() => {
    const scroll = document.querySelector('.pdf-scroll');
    if (scroll) scroll.scrollTop = 0;
  });
  await wait(700);
  check('滚回第一页页码同步', (await footer()).includes('第 1 / 8 页'), await footer());

  await page.click('[aria-label="显示设置"]');
  await wait(400);
  check('PDF 显示面板展示缩放', (await page.locator('.reader-setting-head:has-text("缩放")').count()) === 1);
  check('PDF 隐藏字号与行高', (await page.locator('.reader-setting-head:has-text("字号")').count()) === 0 && (await page.locator('.reader-setting-head:has-text("行高")').count()) === 0);
  check('PDF 提供适合宽度', (await page.locator('.reader-fit-btn').count()) === 1);
  const zoomBefore = Number.parseInt((await page.locator('.reader-stepper-value').innerText()).replace('%', ''), 10);
  await page.click('[aria-label="缩小"]');
  await wait(1000);
  const zoomAfter = Number.parseInt((await page.locator('.reader-stepper-value').innerText()).replace('%', ''), 10);
  check('缩放按钮生效', zoomAfter < zoomBefore, `${zoomBefore}% → ${zoomAfter}%`);
  await page.click('.reader-fit-btn');
  await wait(1200);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const widths = await page.evaluate(() => {
    const scroll = document.querySelector('.pdf-scroll');
    const pageEl = document.querySelector('.pdf-page');
    return {
      scroll: scroll?.clientWidth ?? 0,
      page: pageEl?.getBoundingClientRect().width ?? 0,
    };
  });
  check('适合宽度铺满阅读区', Math.abs(widths.page - (widths.scroll - 64)) <= 6, `${widths.page} vs ${widths.scroll}`);
  const zoomFit = Number.parseInt((await page.locator('.reader-stepper-value').innerText()).replace('%', ''), 10);
  check('适合宽度后缩放值更新', zoomFit > 100, `${zoomFit}%`);
  await shot('04-fit-zoom');

  await page.locator('.reader-theme', { hasText: '暗色' }).click();
  await wait(1000);
  const darkColors = await page.evaluate(() => ({
    shell: getComputedStyle(document.querySelector('.reader-shell')).backgroundColor,
    paper: getComputedStyle(document.querySelector('.pdf-page')).backgroundColor,
  }));
  check('暗色主题应用阅读壳', darkColors.shell === 'rgb(25, 26, 28)', darkColors.shell);
  check('PDF 纸面保持白色', darkColors.paper === 'rgb(255, 255, 255)', darkColors.paper);
  await shot('05-dark');
  await page.locator('.reader-theme', { hasText: '明亮' }).click();
  await wait(800);
  check('明亮主题恢复', (await page.locator('.reader-theme.active').innerText()).includes('明亮'));
  await page.click('[aria-label="关闭显示设置"]');
  await wait(400);

  await dev(() => window.__readflowDev.setWindowSize(1920, 1080));
  await wait(1200);
  const wide = await page.locator('.pdf-page').first().boundingBox();
  check('1920×1080 PDF 页面可见', Boolean(wide && wide.width > 600 && wide.height > 700), JSON.stringify(wide));
  check('1920×1080 页码仍为第 1 页', (await footer()).includes('第 1 / 8 页'), await footer());
  await shot('06-1920');
  await dev(() => window.__readflowDev.setWindowSize(1280, 720));
  await wait(1000);

  for (let i = 0; i < 7; i += 1) {
    if (await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled()) break;
    await page.click('.reader-nav-btn:has-text("下一页")');
    await wait(800);
  }
  check('返回前位于末页', (await footer()).includes('第 8 / 8 页'), await footer());

  await page.click('[aria-label="返回书架"]');
  await wait(900);
  check('返回书架', !page.url().includes('/read/'), page.url());
  const saved = await dev((id) => window.__readflowDev.progress(id), pdf.id);
  check('PDF 进度落库', saved?.locator?.format === 'pdf' && saved?.locator?.page === 8, JSON.stringify(saved?.locator ?? null));
  check('PDF 落库章节为 4.1 尾声', saved?.chapterTitle === '4.1 尾声', saved?.chapterTitle ?? 'null');
  check('PDF 落库百分比为 100%', saved?.percent === 1, String(saved?.percent));
  const openedBook = (await dev(() => window.__readflowDev.list())).find((b) => b.id === pdf.id);
  check('打开后状态变为在读', openedBook?.status === 'reading', openedBook?.status);
  check('lastOpenedAt 已更新', Boolean(openedBook?.lastOpenedAt), openedBook?.lastOpenedAt ?? 'null');

  await dev(() => window.__readflowDev.setWindowSize(1280, 720));
  await page.click('.book-card:has-text("ReadFlow PDF 多页样本")');
  await wait(500);
  await page.click('.detail-read-btn');
  await waitReader();
  await wait(1000);
  check('重开恢复末页', (await footer()).includes('第 8 / 8 页') && (await footer()).includes('4.1 尾声'), await footer());
  await page.click('[aria-label="显示设置"]');
  await wait(400);
  const savedZoom = Number.parseInt((await page.locator('.reader-stepper-value').innerText()).replace('%', ''), 10);
  check('PDF 缩放设置持久化', savedZoom === zoomFit, `saved=${savedZoom} fit=${zoomFit}`);
  await page.click('[aria-label="关闭显示设置"]');
  await wait(600);
  await setZoomTo(120);
  await shot('07-resumed');
  await page.click('[aria-label="返回书架"]');
  await wait(900);

  await page.click('a.nav-item[href="/recent"]');
  await wait(700);
  check('最近阅读出现 PDF', (await page.locator('.view').innerText()).includes(pdf.title));

  const txt = (await dev(() => window.__readflowDev.list())).find((b) => b.format === 'txt');
  if (txt) {
    await page.goto(`http://localhost:1420/read/${txt.id}`);
    await page.waitForSelector('.text-scroll', { timeout: 15000 }).catch(() => {});
    check('TXT 已由文本阅读器打开', (await page.locator('.text-scroll').count()) > 0);
    await page.click('[aria-label="返回书架"]');
    await wait(800);
  } else {
    check('TXT 已由文本阅读器打开', false, '没有 TXT 书籍');
  }

  check('PDF 阅读流程无控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (err) {
  check('E2E 执行完成', false, String(err));
} finally {
  fs.writeFileSync(path.join(OUT, 'e2e-result.json'), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close();
  if (failed) process.exitCode = 1;
}
