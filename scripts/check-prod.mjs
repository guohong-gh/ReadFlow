import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const OUT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'artifacts', 'phase1');

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages())[0];
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.waitForTimeout(2500);
const info = await page.evaluate(() => ({
  url: location.href,
  title: document.title,
  hook: Boolean(window.__readflowDev),
  cards: document.querySelectorAll('.book-card').length,
  covers: Array.from(document.querySelectorAll('.cover-img')).map((img) => ({ complete: img.complete, w: img.naturalWidth })),
  bg: getComputedStyle(document.body).backgroundColor,
  text: document.body.innerText.slice(0, 260),
}));
console.log(JSON.stringify(info, null, 2));
console.log('console errors:', errors.length ? errors : 'none');
await page.screenshot({ path: path.join(OUT, '20-production.png') });
await browser.close();
process.exitCode = errors.length || info.cards !== 4 || info.covers.length !== 2 ? 1 : 0;
