import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const logs = [];
page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on('pageerror', (e) => logs.push(`PAGEERROR ${e}`));

await page.waitForFunction(() => Boolean(window.__readflowDev), null, { timeout: 15000 });
const books = await page.evaluate(() => window.__readflowDev.list());
const pdf = books.find((b) => b.title === 'ReadFlow PDF 多页样本');
await page.goto(`http://localhost:1420/read/${pdf.id}`);
await page.waitForFunction(() => document.querySelector('.reader-viewport.is-ready'), null, { timeout: 20000 });
await page.waitForTimeout(2500);
const state = await page.evaluate(() => {
  const slot = document.querySelector('.pdf-page');
  const canvas = slot?.querySelector('canvas');
  const ctx = canvas?.getContext('2d');
  const data = ctx && canvas ? ctx.getImageData(0, 0, Math.min(canvas.width, 300), Math.min(canvas.height, 300)).data : null;
  let dark = 0;
  if (data) for (let i = 0; i < data.length; i += 4) if (data[i] < 240) dark += 1;
  return {
    classes: slot?.className,
    canvas: canvas ? { width: canvas.width, height: canvas.height, cssWidth: canvas.style.width, cssHeight: canvas.style.height } : null,
    darkPixelsTop: dark,
    textHTML: slot?.querySelector('.pdf-text-layer')?.innerHTML.slice(0, 400),
    textSpans: slot?.querySelectorAll('.pdf-text-layer span').length,
  };
});
console.log(JSON.stringify(state, null, 2));
console.log(logs.slice(-40).join('\n'));
await browser.close();
