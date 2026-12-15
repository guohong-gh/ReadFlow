import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const OUT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'artifacts', 'phase1');
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no page');
await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
await page.waitForTimeout(800);
// 清掉可能残留的操作菜单遮罩
if (await page.locator('.menu-backdrop').count()) {
  await page.locator('.menu-backdrop').click({ force: true });
  await page.waitForTimeout(300);
}
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const wait = (ms = 600) => page.waitForTimeout(ms);
const list = () => page.evaluate(() => window.__readflowDev.list());
const cats = () => page.evaluate(() => window.__readflowDev.categories());
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  — ${detail}`);
};

// 分类标题
await page.click('.category-item:has-text("技术")');
await wait(600);
const topTitle = await page.locator('.page-title').innerText();
check('顶栏显示分类名称', topTitle === '技术', topTitle);
await page.click('a.nav-item[href="/"]');
await wait(600);

// 卡片操作菜单
const pdfCard = page.locator('.book-card', { hasText: 'ReadFlow PDF 样本' }).first();
await pdfCard.hover();
await pdfCard.locator('[aria-label="书籍操作"]').click();
await wait(400);
await page.screenshot({ path: `${OUT}/17-actions-menu.png` });
await page.click('.menu-item:has-text("加入收藏")');
await wait(700);
let books = await list();
let pdf = books.find((b) => b.format === 'pdf');
check('菜单加入收藏生效', pdf?.favorite === true, String(pdf?.favorite));

await pdfCard.hover();
await pdfCard.locator('[aria-label="书籍操作"]').click();
await wait(300);
await page.click('.menu-item:has-text("移动到分类")');
await page.click('.menu-sub-item:has-text("技术")');
await wait(700);
books = await list();
pdf = books.find((b) => b.format === 'pdf');
const tech = (await cats())[0];
check('菜单移动到分类生效', pdf?.categoryId === tech.id, `${pdf?.categoryId}/${tech.id}`);

await pdfCard.hover();
await pdfCard.locator('[aria-label="书籍操作"]').click();
await wait(300);
await page.click('.menu-item:has-text("标记为已读完")');
await wait(700);
books = await list();
pdf = books.find((b) => b.format === 'pdf');
check('菜单标记已读完生效', pdf?.status === 'finished', pdf?.status);

await pdfCard.hover();
await pdfCard.locator('[aria-label="书籍操作"]').click();
await wait(300);
await page.click('.menu-item:has-text("标记为未读")');
await wait(700);
books = await list();
pdf = books.find((b) => b.format === 'pdf');
check('菜单恢复未读生效', pdf?.status === 'unread', pdf?.status);

// 分类重命名
const catItem = page.locator('.category-item', { hasText: '技术' }).first();
await catItem.hover();
await catItem.locator('[aria-label="重命名"]').click();
await wait(400);
await page.fill('#category-name', '技术资料');
await page.click('.modal-foot button:has-text("保存")');
await wait(700);
let categories = await cats();
check('分类重命名生效', categories[0]?.name === '技术资料', categories[0]?.name);
const cat2 = page.locator('.category-item', { hasText: '技术资料' }).first();
await cat2.hover();
await cat2.locator('[aria-label="重命名"]').click();
await wait(400);
await page.fill('#category-name', '技术');
await page.click('.modal-foot button:has-text("保存")');
await wait(700);
categories = await cats();
check('分类名称可改回', categories[0]?.name === '技术', categories[0]?.name);

// 临时分类创建与删除
await page.click('[aria-label="新建分类"]');
await page.fill('#category-name', '临时分类');
await page.click('.modal-foot button:has-text("创建")');
await wait(700);
categories = await cats();
check('临时分类已创建', categories.some((c) => c.name === '临时分类'), categories.map((c) => c.name).join(','));
const tempItem = page.locator('.category-item', { hasText: '临时分类' }).first();
await tempItem.hover();
await tempItem.locator('[aria-label="删除分类"]').click();
await wait(400);
await page.screenshot({ path: `${OUT}/18-category-delete-confirm.png` });
await page.click('.modal-foot button:has-text("删除分类")');
await wait(700);
categories = await cats();
check('临时分类已删除', !categories.some((c) => c.name === '临时分类'), categories.map((c) => c.name).join(','));

await page.click('a.nav-item[href="/"]');
await wait(700);
await page.screenshot({ path: `${OUT}/19-final-grid.png` });

// 清理 PDF 的收藏，恢复原状态
await page.evaluate(async (id) => {
  await window.__readflowDev.setFavorite(id, false);
}, (await list()).find((b) => b.format === 'pdf').id);
// 分类归属清理通过菜单
await pdfCard.hover();
await pdfCard.locator('[aria-label="书籍操作"]').click();
await wait(300);
await page.click('.menu-item:has-text("移动到分类")');
await page.click('.menu-sub-item:has-text("无分类")');
await wait(600);
books = await list();
pdf = books.find((b) => b.format === 'pdf');
check('PDF 恢复无分类', pdf?.categoryId === null, String(pdf?.categoryId));
check('控制台零 error', errors.length === 0, errors.join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log(JSON.stringify(failed, null, 2));
await browser.close();
process.exitCode = failed.length ? 1 : 0;
