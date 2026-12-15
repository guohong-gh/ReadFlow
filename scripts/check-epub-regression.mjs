import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('ReadFlow 开发页面未找到');
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};
const wait = (ms) => page.waitForTimeout(ms);
const footer = async () => (await page.locator('.reader-footer-meta').innerText()).replace(/\n/g, ' ');

try {
  await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
  if (page.url().includes('/read/')) {
    await page.click('[aria-label="返回书架"]');
    await wait(900);
  }
  const books = await page.evaluate(() => window.__readflowDev.list());
  const epub = books.find((b) => b.format === 'epub');
  if (!epub) throw new Error('EPUB 样书缺失');
  await page.click(`.book-card:has-text("${epub.title}")`);
  await wait(500);
  check('EPUB 详情仍显示开始阅读', (await page.locator('.detail-read-btn').count()) === 1);
  await page.click('.detail-read-btn');
  await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
  await wait(900);
  check('EPUB 重开仍恢复第三章', (await footer()).includes('第三章') && (await footer()).includes('100%'), await footer());
  const frames = page.frames().filter((f) => f.url().startsWith('blob:'));
  const frame = frames[frames.length - 1];
  check('EPUB iframe 仍渲染', Boolean(frame), frame?.url() ?? 'no frame');
  if (frame) {
    const text = await frame.locator('body').innerText();
    check('EPUB 正文仍可读', text.includes('第三章 未来的想象'), text.slice(0, 40));
    check('EPUB 章节 CSP 仍在', (await frame.locator('meta[data-readflow-csp]').count()) === 1);
  }
  await page.click('[aria-label="目录"]');
  await wait(400);
  check('EPUB 目录仍为 3 项', (await page.locator('.reader-toc-item').count()) === 3);
  await page.locator('.reader-toc-item', { hasText: '第一章' }).click();
  await wait(800);
  check('EPUB 目录跳转仍正常', (await footer()).includes('第一章'), await footer());
  await page.click('[aria-label="目录"]');
  await wait(400);
  await page.locator('.reader-toc-item', { hasText: '第三章' }).click();
  await wait(900);
  check('EPUB 可回到第三章', (await footer()).includes('第三章'), await footer());
  await page.click('[aria-label="显示设置"]');
  await wait(400);
  check('EPUB 显示面板仍含字号', (await page.locator('.reader-setting-head:has-text("字号")').count()) === 1);
  check('EPUB 显示面板仍含行高', (await page.locator('.reader-setting-head:has-text("行高")').count()) === 1);
  await page.click('[aria-label="关闭显示设置"]');
  await page.click('[aria-label="返回书架"]');
  await wait(900);
  const saved = await page.evaluate((id) => window.__readflowDev.progress(id), epub.id);
  check('EPUB 进度仍为第三章', saved?.chapterTitle === '第三章 未来的想象', saved?.chapterTitle ?? 'null');
  check('EPUB 回归无控制台错误', errors.length === 0, errors.join(' | '));
} catch (err) {
  check('EPUB 回归执行完成', false, String(err));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close();
  if (failed) process.exitCode = 1;
}
