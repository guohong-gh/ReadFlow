import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'artifacts', 'phase3');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('ReadFlow dev page not found');
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e}`));

await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 20000 });
const summary = await page.evaluate(() => window.__readflowDev.importPaths(['F:\\vibeCoding\\ReadFlow\\testdata\\ReadFlow PDF 多页样本.pdf']));
console.log('import', JSON.stringify(summary));
const books = await page.evaluate(() => window.__readflowDev.list());
const pdf = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
console.log('book', JSON.stringify(pdf));
if (!pdf) throw new Error('sample not imported');

await page.goto(`http://localhost:1420/read/${pdf.id}`);
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await page.waitForTimeout(1400);
const footer = await page.locator('.reader-footer-meta').innerText();
console.log('footer', footer.replace(/\n/g, ' '));
console.log('pages', await page.locator('.pdf-page').count());
console.log('canvas', await page.locator('.pdf-page-canvas').count());
console.log('text spans', await page.locator('.pdf-text-layer span').count());
console.log('toc', await page.evaluate(() => window.__readflowDev.progress ? null : null));
await page.screenshot({ path: path.join(OUT, '01-first-open.png') });
console.log('errors', errors);
await browser.close();
