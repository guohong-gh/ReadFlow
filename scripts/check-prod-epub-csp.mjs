import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright';

const OUT = 'F:/vibeCoding/ReadFlow/artifacts/phase8';
const SHOTS = path.join(OUT, 'prod');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('tauri.localhost'));
if (!page) throw new Error('生产页面未找到');

const errors = [];
const violations = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(`PAGEERROR ${String(e)}`));
await page.evaluate(() => {
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (e) => {
    window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`);
  });
});

const wait = (ms = 500) => page.waitForTimeout(ms);

// 回到书架
if (page.url().includes('/read/')) {
  await page.click('[aria-label="返回书架"]');
  await wait(900);
}
await page.click('a.nav-item[href="/"]').catch(() => {});
await wait(700);

const card = page.locator('.book-card', { hasText: 'ReadFlow 验证样书' }).first();
await card.waitFor({ timeout: 15000 });
await card.click();
await wait(400);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 20000 });
await wait(1500);

const iframeCount = await page.locator('.reader-viewport iframe').count();
check('生产版 EPUB iframe 已挂载', iframeCount === 1, `${iframeCount} 个 iframe`);

async function clearAnnotations() {
  await page.click('.reader-tools button[aria-label="标注"]').catch(() => {});
  await page.waitForTimeout(600);
  for (let i = 0; i < 8; i += 1) {
    const delBtn = page.locator('.reader-annotation').first().locator('[aria-label="删除标注"]');
    if (!(await delBtn.count())) break;
    await delBtn.click();
    await page.waitForTimeout(450);
    const confirm = page.locator('.modal button:has-text("删除")').last();
    if (await confirm.count()) await confirm.click();
    await page.waitForTimeout(750);
  }
}

// 先清空历史标注，保证计数基线为 0
await clearAnnotations();
if (await page.locator('.reader-notes-panel').count()) {
  await page.click('.reader-tools button[aria-label="标注"]');
  await wait(400);
}
check('读取前标注清空', (await page.locator('[ref*="reader-epub-hl"]').count()) === 0);

const frameInfo = await page.evaluate(() => {
  const iframe = document.querySelector('.reader-viewport iframe');
  const doc = iframe?.contentDocument;
  const body = doc?.body;
  return {
    hasDoc: Boolean(doc),
    textLength: body ? body.innerText.trim().length : 0,
    paragraphs: doc ? doc.querySelectorAll('p').length : 0,
    csp: doc ? doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? null : null,
  };
});
check('EPUB 正文已渲染', frameInfo.textLength > 40, `${frameInfo.textLength} 字 / ${frameInfo.paragraphs} 段`);
check('EPUB iframe 自身 CSP 仍为 script-src none', (frameInfo.csp ?? '').includes("script-src 'none'"), frameInfo.csp ?? '无');

const selected = await page.evaluate(() => {
  const iframe = document.querySelector('.reader-viewport iframe');
  const doc = iframe?.contentDocument;
  const win = iframe?.contentWindow;
  const block = doc?.querySelector('p');
  const node = block?.firstChild;
  if (!doc || !win || !node) return '';
  const text = node.textContent ?? '';
  const range = doc.createRange();
  range.setStart(node, 0);
  range.setEnd(node, Math.min(24, text.length));
  const sel = win.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  doc.dispatchEvent(new Event('selectionchange', { bubbles: true }));
  return text.slice(0, 24);
});
await wait(800);
check('EPUB 划词工具条出现（CSP 下脚本注入正常）', (await page.locator('.reader-selection-menu').count()) === 1, selected);

await page.click('.reader-color-dot.is-blue');
await wait(1000);
const hlCount = await page.locator('[ref*="reader-epub-hl"]').count();
check('EPUB 高亮 SVG 渲染', hlCount === 1, `${hlCount} 个`);
check('EPUB 标注角标为 1', (await page.locator('.reader-count').innerText()).trim() === '1');

let tip = '';
for (let attempt = 0; attempt < 3 && !tip; attempt += 1) {
  const hl = page.locator('[ref*="reader-epub-hl"]').first();
  const box = await hl.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
  await wait(700);
  tip = (await page.locator('.reader-annotation-tip').innerText().catch(() => '')).trim();
}
check('EPUB 悬停浮层可显示', tip.length > 0, tip.replace(/\n/g, ' | ').slice(0, 40));
await page.screenshot({ path: path.join(SHOTS, '07-epub-csp-highlight.png') });

// 重开验证持久化
await page.click('[aria-label="返回书架"]');
await wait(900);
await page.locator('.book-card', { hasText: 'ReadFlow 验证样书' }).first().click();
await wait(400);
await page.click('.detail-read-btn');
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 30000 });
await page.locator('.reader-viewport iframe').first().waitFor({ timeout: 20000 });
await wait(1600);
const reopened = await page.locator('[ref*="reader-epub-hl"]').count();
check('EPUB 重开后高亮仍在', reopened === 1, `${reopened} 个`);

// 清理：标注面板删除（需二次确认）
await clearAnnotations();
const afterDelete = await page.locator('[ref*="reader-epub-hl"]').count();
check('EPUB 删除后高亮归零', afterDelete === 0, `${afterDelete} 个`);

const cspViolations = await page.evaluate(() => window.__cspViolations ?? []);
const realErrors = errors.filter((m) => !m.includes('favicon.ico'));
check('EPUB 全流程无 CSP 违规', cspViolations.length === 0, cspViolations.slice(0, 3).join(' | '));
check('EPUB 全流程控制台零 error', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

await page.click('[aria-label="返回书架"]').catch(() => {});
await wait(600);

fs.writeFileSync(
  path.join(OUT, 'prod-epub-csp.json'),
  JSON.stringify({ total: results.length, passed: results.filter((r) => r.ok).length, results, cspViolations, errors }, null, 2),
);
console.log(`\nEPUB_CSP ${results.filter((r) => r.ok).length}/${results.length}`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
await browser.close();