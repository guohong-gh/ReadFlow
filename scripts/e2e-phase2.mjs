import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'artifacts', 'phase2');
fs.mkdirSync(OUT, { recursive: true });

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
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`PAGEERROR ${String(err)}`));

const dev = (fn, ...args) => page.evaluate(fn, ...args);
const wait = (ms = 800) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');
const readerFrame = () => {
  const frames = page.frames().filter((f) => f.url().startsWith('blob:'));
  return frames[frames.length - 1] ?? null;
};
const waitReader = () =>
  page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });

async function openReader(epub) {
  await page.click(`.book-card:has-text("${epub.title}")`);
  await wait(600);
  const button = page.locator('.detail-read-btn');
  check('详情抽屉显示开始阅读', (await button.count()) === 1);
  await button.click();
  await waitReader();
  await wait(700);
}

async function resetReaderDefaults() {
  if (!(await page.locator('[aria-label="显示设置"]').count())) return;
  await page.click('[aria-label="显示设置"]');
  await wait(400);
  let current = Number.parseInt(await page.locator('.reader-stepper-value').innerText(), 10);
  while (current > 18) {
    await page.click('[aria-label="减小字号"]');
    await wait(300);
    current = Number.parseInt(await page.locator('.reader-stepper-value').innerText(), 10);
  }
  while (current < 18) {
    await page.click('[aria-label="增大字号"]');
    await wait(300);
    current = Number.parseInt(await page.locator('.reader-stepper-value').innerText(), 10);
  }
  await page.locator('.reader-choice', { hasText: '1.8' }).click();
  await wait(500);
  await page.locator('.reader-theme', { hasText: '明亮' }).click();
  await wait(800);
  await page.click('[aria-label="关闭显示设置"]');
  await wait(500);
}

try {
  await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
  let books = await dev(() => window.__readflowDev.list());
  const epub = books.find((b) => b.format === 'epub');
  if (!epub) throw new Error('缺少 EPUB 样书，请先运行阶段 1 E2E');

  // 若停留在阅读页，先正常返回，避免卸载时的进度保存覆盖后续重置。
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  } else {
    await page.click('a.nav-item[href="/"]').catch(() => {});
    await wait(800);
  }
  await dev((id) => window.__readflowDev.resetProgress(id), epub.id);

  // 返回书架并确保网格视图
  if (await page.locator('[aria-label="网格视图"]').count()) {
    await page.click('[aria-label="网格视图"]');
    await wait(600);
  }
  check('书架渲染 EPUB 卡片', (await page.locator(`.book-card:has-text("${epub.title}")`).count()) === 1);

  await openReader(epub);
  await resetReaderDefaults();
  const url = page.url();
  check('进入沉浸式阅读路由', url.includes(`/read/${epub.id}`), url);
  check('阅读页顶栏标题', (await page.locator('.reader-title strong').innerText()) === epub.title);
  check('首屏章节名', (await footer()).includes('第一章'), await footer());
  check('首屏页码与进度', (await footer()).includes('第 1 / 1 页') && (await footer()).includes('0%'), await footer());
  const firstFrame = readerFrame();
  check('iframe 内容已渲染', Boolean(firstFrame), firstFrame?.url() ?? '');
  if (firstFrame) {
    const bodyText = await firstFrame.locator('body').innerText();
    check('正文实际出现', bodyText.includes('阅读是一种安静的力量'), bodyText.slice(0, 40));
    check('iframe 内无 EPUB 脚本', (await firstFrame.locator('script').count()) === 0);
  }
  check('首页上一页禁用', await page.locator('.reader-nav-btn:has-text("上一页")').isDisabled());
  await shot('01-reader-chapter1');

  // 目录
  await page.click('[aria-label="目录"]');
  await wait(500);
  check('目录面板有三级章节', (await page.locator('.reader-toc-item').count()) === 3);
  check('目录当前章节高亮', (await page.locator('.reader-toc-item.active').innerText()) === '第一章 阅读的意义');
  await shot('02-toc');
  await page.locator('.reader-toc-item', { hasText: '第三章' }).click();
  await wait(1600);
  check('目录跳转到第三章', (await footer()).includes('第三章'), await footer());
  check('书末下一页禁用', await page.locator('.reader-nav-btn:has-text("下一页")').isDisabled());

  // 翻页
  await page.click('.reader-nav-btn:has-text("上一页")');
  await wait(1200);
  check('上一页回到第二章', (await footer()).includes('第二章'), await footer());
  check('第二章进度为 50%', (await footer()).includes('50%'), await footer());
  await page.click('.reader-nav-btn:has-text("下一页")');
  await wait(1200);
  check('下一页回到第三章', (await footer()).includes('第三章'), await footer());

  // 键盘翻页（iframe 内事件应转发到宿主）
  const keyFrame = readerFrame();
  if (keyFrame) {
    await keyFrame.locator('body').click();
    await page.keyboard.press('ArrowLeft');
    await wait(1200);
    check('iframe 内方向键左翻页', (await footer()).includes('第二章'), await footer());
    await page.keyboard.press('ArrowRight');
    await wait(1200);
    check('iframe 内方向键右翻页', (await footer()).includes('第三章'), await footer());
  } else {
    check('iframe 内方向键左翻页', false, '无阅读 iframe');
  }

  // 显示设置
  await page.click('[aria-label="显示设置"]');
  await wait(400);
  const beforeFont = Number.parseInt(await page.locator('.reader-stepper-value').innerText(), 10);
  await page.click('[aria-label="增大字号"]');
  await wait(1200);
  const afterFont = Number.parseInt(await page.locator('.reader-stepper-value').innerText(), 10);
  check('字号 +1', afterFont === beforeFont + 1, `${beforeFont} → ${afterFont}`);
  const fontFrame = readerFrame();
  check('字号实际应用到正文', fontFrame ? (await fontFrame.evaluate(() => getComputedStyle(document.body).fontSize)) === `${afterFont}px` : false,
    fontFrame ? await fontFrame.evaluate(() => getComputedStyle(document.body).fontSize) : '无 iframe');
  await page.locator('.reader-choice', { hasText: '2.0' }).click();
  await wait(1200);
  const lineFrame = readerFrame();
  check('行高 2.0 实际生效', lineFrame ? (await lineFrame.evaluate(() => getComputedStyle(document.body).lineHeight)) === '38px' : false,
    lineFrame ? await lineFrame.evaluate(() => getComputedStyle(document.body).lineHeight) : '无 iframe');
  await shot('03-display-panel');
  await page.locator('.reader-theme', { hasText: '暖色' }).click();
  await wait(1200);
  check('暖色主题应用正文', readerFrame() ? (await readerFrame().evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(245, 241, 234)' : false);
  await page.locator('.reader-theme', { hasText: '暗色' }).click();
  await wait(1400);
  const themeFrame = readerFrame();
  check('暗色主题应用阅读壳', (await page.locator('.reader-shell').evaluate((el) => getComputedStyle(el).backgroundColor)) === 'rgb(25, 26, 28)');
  check('暗色主题应用正文', themeFrame ? (await themeFrame.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(25, 26, 28)' : false);
  await shot('04-dark-theme');
  await page.click('[aria-label="关闭显示设置"]');
  await wait(400);

  // 窗口尺寸适配
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    await dev(([w, h]) => window.__readflowDev.setWindowSize(w, h), [width, height]);
    await wait(1200);
    const box = await page.locator('.reader-viewport').boundingBox();
    check(`${width}×${height} 阅读区自适应`, Boolean(box && box.width > 600 && box.height > 300), JSON.stringify(box));
    check(`${width}×${height} 正文仍可见`, readerFrame() ? (await readerFrame().locator('body').innerText()).includes('第三章') : false);
    await shot(`05-resize-${width}x${height}`);
  }
  await dev(() => window.__readflowDev.setWindowSize(1440, 900));
  await wait(1000);

  // 返回书架并落库
  await page.click('[aria-label="返回书架"]');
  await wait(900);
  check('返回书架', page.url().endsWith('localhost:1420/') || page.url().endsWith('localhost:1420'), page.url());
  const saved = await dev((id) => window.__readflowDev.progress(id), epub.id);
  check('reading_progress 已落库', Boolean(saved?.locator?.anchor), JSON.stringify(saved?.locator ?? null));
  check('落库章节为第三章', saved?.chapterTitle === '第三章 未来的想象', saved?.chapterTitle ?? 'null');
  check('落库百分比为 100%', saved?.percent === 1, String(saved?.percent));
  const openedBook = (await dev(() => window.__readflowDev.list())).find((b) => b.id === epub.id);
  check('打开后状态变为在读', openedBook?.status === 'reading', openedBook?.status);
  check('lastOpenedAt 已更新', Boolean(openedBook?.lastOpenedAt), openedBook?.lastOpenedAt ?? 'null');

  // 重开恢复位置与显示设置
  await openReader(epub);
  check('重开恢复到第三章', (await footer()).includes('第三章'), await footer());
  check('重开恢复 100% 进度', (await footer()).includes('100%'), await footer());
  await page.click('[aria-label="显示设置"]');
  await wait(400);
  check('字号设置持久化', (await page.locator('.reader-stepper-value').innerText()) === `${afterFont}`);
  check('行高设置持久化', (await page.locator('.reader-choice.active').innerText()) === '2.0');
  check('主题设置持久化', (await page.locator('.reader-theme.active').innerText()).includes('暗色'));
  await shot('05-resumed-dark');
  await page.click('[aria-label="关闭显示设置"]');
  await wait(400);

  // 复位为默认阅读设置并回书架
  await resetReaderDefaults();
  await page.click('[aria-label="返回书架"]');
  await wait(900);

  // 最近阅读
  await page.click('a.nav-item[href="/recent"]');
  await wait(800);
  const recentRows = await page.locator('.book-row').count();
  const recentCards = await page.locator('.book-card').count();
  check('最近阅读出现 EPUB', recentRows + recentCards === 1, `rows=${recentRows} cards=${recentCards}`);
  check('最近阅读展示正确书名', (await page.locator('.view').innerText()).includes(epub.title));
  check('最近阅读计数文案', (await page.locator('.view-head').innerText()).includes('共 1 本'));
  await shot('06-recent');

  // 非 EPUB 路由错误态
  const pdf = books.find((b) => b.format === 'pdf');
  if (pdf) {
    await page.goto(`http://localhost:1420/read/${pdf.id}`);
    await page.waitForFunction(() => Boolean(document.querySelector('.reader-error')), null, { timeout: 12000 }).catch(() => {});
    const errorTitle = await page.locator('.reader-error h1').innerText().catch(() => '');
    check('非 EPUB 显示格式不支持错误', errorTitle === '格式不支持', errorTitle);
    await shot('07-format-error');
    await page.click('.reader-error button:has-text("返回书架")');
    await wait(800);
  }

  check('阅读流程无控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (err) {
  check('E2E 执行完成', false, String(err));
} finally {
  fs.writeFileSync(path.join(OUT, 'e2e-result.json'), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close();
  if (failed) process.exitCode = 1;
}
