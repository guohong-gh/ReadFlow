import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const logs = [];
page.on('console', (msg) => {
  if (msg.type() !== 'debug') logs.push(`${msg.type()}: ${msg.text()}`);
});
page.on('pageerror', (err) => logs.push(`pageerror: ${String(err)}`));
console.log('url before', page.url());
await page.reload();
await page.waitForTimeout(3000);
const info = await page.evaluate(async () => {
  const id = '92b49268-0079-453e-8211-f04eeebdc34a';
  const anns = await window.__readflowDev.annotations(id);
  const groups = Array.from(document.querySelectorAll('[ref*="reader-epub-hl"]')).map((g) => ({
    ref: g.getAttribute('ref'),
    cls: g.getAttribute('class'),
    connected: g.isConnected,
    html: g.outerHTML.slice(0, 300),
  }));
  return { anns: anns.length, types: anns.map((a) => a.type), groups, progress: await window.__readflowDev.progress(id) };
});
console.log(JSON.stringify(info, null, 2));
console.log('LOGS\n' + logs.join('\n'));
await page.screenshot({ path: 'F:/vibeCoding/ReadFlow/artifacts/phase5/debug-epub-reopen.png' });
await browser.close();
