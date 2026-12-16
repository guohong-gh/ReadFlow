/**
 * 阶段 10（0.10.0 电子书下载）端到端验证。
 *
 * 覆盖：
 *  - 侧栏进入下载页、默认选中内置古腾堡源
 *  - 古腾堡真实搜索（alice）并下载 EPUB，自动导入书架
 *  - 书源管理：模板填入、保存自定义章节书源、非法 JSON 报错
 *  - 本地模拟章节书源（127.0.0.1）搜索 → 目录 → 逐章抓取拼装 TXT → 导入书架
 *  - TXT 章节标题规范化为「第N章」并可被阅读器识别为目录
 *  - 导入后临时下载文件被清理
 *
 * 运行：pnpm test:e2e e2e-phase10.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = 'F:/vibeCoding/ReadFlow';
const OUT = path.join(ROOT, 'artifacts', 'phase10');
const SHOTS = path.join(OUT, 'e2e');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

// ---- 本地模拟章节书源 ----
const CHAPTERS = [
  { chapterId: 'c1', title: '第一章 开端', html: '<p>第一段正文。</p><p>第二段 &amp; 内容。</p>' },
  { chapterId: 'c2', title: '风起', html: '<p>风起了。</p>' },
  { chapterId: 'c3', title: '第3章 终局', html: '<p>终局正文。</p>' },
];
let searchHits = 0;
const chapterHits = new Set();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (url.pathname === '/search') {
    searchHits += 1;
    res.end(
      JSON.stringify({
        data: { hasMore: false, list: [{ bookId: 'b1', bookName: '测试修仙传', author: '测试作者' }] },
      }),
    );
    return;
  }
  if (url.pathname === '/book/b1/chapters') {
    res.end(
      JSON.stringify({
        data: { chapters: CHAPTERS.map(({ chapterId, title }) => ({ chapterId, title })) },
      }),
    );
    return;
  }
  const match = /^\/chapter\/(\w+)$/.exec(url.pathname);
  if (match) {
    const hit = CHAPTERS.find((item) => item.chapterId === match[1]);
    if (hit) chapterHits.add(hit.chapterId);
    res.end(JSON.stringify({ data: { content: hit?.html ?? '' } }));
    return;
  }
  res.statusCode = 404;
  res.end('{}');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const customSource = {
  name: '本地测试书源',
  mode: 'chapters',
  search: {
    url: `http://127.0.0.1:${port}/search?q={query}&page={page}`,
    items: 'data.list',
    fields: { id: 'bookId', title: 'bookName', author: 'author' },
  },
  chapters: {
    url: `http://127.0.0.1:${port}/book/{id}/chapters`,
    items: 'data.chapters',
    fields: { id: 'chapterId', title: 'title' },
  },
  content: {
    url: `http://127.0.0.1:${port}/chapter/{chapterId}`,
    text: 'data.content',
    html: true,
  },
};

try {
  // 1. 下载页入口与默认书源
  await page.click('a.nav-item[href="/download"]');
  await page.waitForFunction(() => location.pathname === '/download', null, { timeout: 10000 });
  await wait(700);
  const selectValue = await page.locator('.download-source-select').inputValue();
  check('侧栏可进入下载页并默认选中古腾堡', selectValue === 'builtin:gutenberg', selectValue);
  const options = await page.locator('.download-source-select option').allInnerTexts();
  check(
    '书源下拉包含古腾堡计划',
    options.some((text) => text.includes('古腾堡计划')),
    options.join(' | '),
  );
  check('书源管理入口可见', await page.locator('button:has-text("书源管理")').isVisible());
  await shot('01-download-home');

  // 2. 内置古腾堡真实搜索
  await page.fill('.download-search-box input', 'alice');
  await page.click('.download-search button[type="submit"]');
  await page.waitForSelector('.download-item', { timeout: 45000 });
  const firstTitle = (await page.locator('.download-item .download-title').first().innerText()).trim();
  const itemCount = await page.locator('.download-item').count();
  check('古腾堡搜索返回结果', /alice/i.test(firstTitle), firstTitle);
  check('搜索结果列表非空', itemCount > 0, `items=${itemCount}`);
  await wait(2000);
  await shot('02-gutenberg-results');

  // 3. 下载 EPUB 并自动入库
  await page.locator('.download-item').first().locator('button:has-text("下载")').click();
  await page.waitForFunction(
    () => document.querySelector('.download-task.is-done, .download-task.is-failed'),
    null,
    { timeout: 90000 },
  );
  const taskClass = await page.locator('.download-item .download-task').first().getAttribute('class');
  check('古腾堡下载任务完成', taskClass?.includes('is-done') === true, taskClass ?? '');
  await wait(600);
  await shot('03-gutenberg-downloaded');
  const booksAfterEpub = await dev(() => window.__readflowDev.list());
  const epubBook = booksAfterEpub.find((book) => /alice/i.test(book.title));
  check(
    '下载的 EPUB 自动导入书架',
    Boolean(epubBook) && epubBook.format === 'epub' && Boolean(epubBook.storagePath),
    epubBook ? `${epubBook.title} / ${epubBook.format}` : 'not found',
  );

  // 4. 书源管理：模板 + 新增自定义章节书源
  await page.click('button:has-text("书源管理")');
  await page.waitForSelector('.source-manager', { timeout: 5000 });
  await page.click('button:has-text("填入章节源模板")');
  const templateVal = await page.locator('.source-json').inputValue();
  check('章节源模板可填入编辑框', templateVal.includes('"chapters"'));
  await page.fill('.source-json', JSON.stringify(customSource, null, 2));
  await page.click('button:has-text("保存书源")');
  await page.waitForSelector('.source-row strong:has-text("本地测试书源")', { timeout: 5000 });
  check('自定义书源已保存', await page.locator('.source-row strong:has-text("本地测试书源")').isVisible());
  await shot('04-source-manager');
  await page.click('.modal-foot button:has-text("完成")');
  await wait(500);

  // 5. 非法书源给出校验错误
  await page.click('button:has-text("书源管理")');
  await page.waitForSelector('.source-manager', { timeout: 5000 });
  await page.fill('.source-json', '{"name":"坏源","mode":"file"}');
  await page.click('button:has-text("保存书源")');
  await page.waitForSelector('.source-error', { timeout: 3000 });
  const errText = (await page.locator('.source-error').innerText()).trim();
  check('非法书源给出明确错误', errText.length > 0, errText);
  await page.click('.modal-foot button:has-text("完成")');
  await wait(500);

  // 6. 切换自定义源，搜索并下载章节书
  await page.selectOption('.download-source-select', { label: '本地测试书源' });
  await wait(400);
  await page.fill('.download-search-box input', '修仙');
  await page.click('.download-search button[type="submit"]');
  await page.waitForSelector('.download-item .download-title:has-text("测试修仙传")', { timeout: 15000 });
  const mockTitle = (await page.locator('.download-item .download-title').first().innerText()).trim();
  check('自定义书源搜索命中', mockTitle === '测试修仙传', mockTitle);
  await shot('05-custom-source-result');

  await page.locator('.download-item').first().locator('button:has-text("下载")').click();
  await page.waitForFunction(
    () => document.querySelector('.download-task.is-done, .download-task.is-failed'),
    null,
    { timeout: 60000 },
  );
  const chapterTaskClass = await page.locator('.download-item .download-task').first().getAttribute('class');
  check('章节书源下载并导入完成', chapterTaskClass?.includes('is-done') === true, chapterTaskClass ?? '');
  await wait(600);
  await shot('06-custom-source-done');
  check(
    '章节接口按规则逐章请求',
    searchHits >= 1 && chapterHits.size === 3,
    `search=${searchHits}, chapters=${[...chapterHits].join(',')}`,
  );

  const booksAfterTxt = await dev(() => window.__readflowDev.list());
  const novel = booksAfterTxt.find((book) => book.title === '测试修仙传');
  check(
    '章节书拼装为 TXT 并入库',
    Boolean(novel) && novel.format === 'txt' && Boolean(novel.storagePath),
    novel ? `${novel.title} / ${novel.format}` : 'not found',
  );

  // 7. 校验文件内容与章节标题规范化
  const booksRoot = process.env.READFLOW_BOOKS_DIR ?? '';
  let novelText = '';
  const copiedDir = booksRoot ? path.join(booksRoot, 'books') : '';
  if (copiedDir && fs.existsSync(copiedDir)) {
    const file = fs
      .readdirSync(copiedDir)
      .find((name) => name.startsWith('测试修仙传') && name.endsWith('.txt'));
    if (file) novelText = fs.readFileSync(path.join(copiedDir, file), 'utf8');
  }
  check(
    'TXT 含作者与规范章节标题',
    novelText.includes('作者：测试作者') &&
      novelText.includes('第一章 开端\n\n第一段正文。\n第二段 & 内容。') &&
      novelText.includes('第2章 风起\n\n风起了。') &&
      novelText.includes('第3章 终局\n\n终局正文。'),
    novelText.slice(0, 120).replace(/\n/g, '\\n'),
  );

  // 8. 临时下载文件已清理
  const appDataDir = path.join(process.env.APPDATA ?? '', process.env.READFLOW_E2E_IDENTIFIER ?? '');
  const downloadsDir = path.join(appDataDir, 'downloads');
  const leftovers = fs.existsSync(downloadsDir) ? fs.readdirSync(downloadsDir) : [];
  check('导入后临时下载文件已清理', leftovers.length === 0, leftovers.join(', ') || '(empty)');

  // 9. 打开导入的 TXT，阅读器识别章节目录
  await page.click('a.nav-item[href="/"]');
  await page.waitForFunction(() => location.pathname === '/', null, { timeout: 10000 });
  await wait(800);
  await dev((id) => window.__readflowDev.openDetail(id), novel.id);
  await wait(600);
  await page.click('.detail-read-btn');
  await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, {
    timeout: 30000,
  });
  await wait(700);
  await page.click('[aria-label="目录"]');
  await wait(500);
  const tocItems = await page.locator('.reader-toc-item').allInnerTexts();
  check(
    'TXT 阅读器识别 3 个章节',
    tocItems.length === 3 &&
      tocItems[0].includes('第一章') &&
      tocItems[1].includes('第2章 风起') &&
      tocItems[2].includes('第3章 终局'),
    tocItems.join(' | '),
  );
  await page.locator('.reader-toc-item').nth(1).click();
  await wait(600);
  const bodyText = await page.locator('.reader-viewport').innerText();
  check('点击目录可跳转到第二章正文', bodyText.includes('风起了'), bodyText.slice(0, 60).replace(/\n/g, ' '));
  await shot('07-reader-txt-toc');
} catch (err) {
  check('脚本执行未抛异常', false, err instanceof Error ? err.message : String(err));
} finally {
  for (const item of results) if (!item.ok) console.error(`FAILED: ${item.name} — ${item.detail}`);
  if (errors.length) console.error(`控制台错误 ${errors.length} 条: ${errors.slice(0, 5).join(' | ')}`);
  check('无控制台错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 通过`);
  server.closeAllConnections?.();
  server.close();
}

process.exit(results.every((r) => r.ok) ? 0 : 1);