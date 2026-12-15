import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
const result = await page.evaluate(async () => {
  const service = await import('/src/services/aiService.ts');
  const out = {};
  out.config = await service.loadAiSettings();
  await service.setAiKey('bad-key');
  out.hasAfterBad = await service.hasAiKey();
  try {
    out.badTest = await service.testAiConnection(out.config);
  } catch (error) {
    out.badTest = { error: String(error), shape: service.aiErrorShape(error) };
  }
  await service.setAiKey('mock-key');
  out.hasAfterGood = await service.hasAiKey();
  try {
    out.goodTest = await service.testAiConnection(out.config);
  } catch (error) {
    out.goodTest = { error: String(error), shape: service.aiErrorShape(error) };
  }
  return out;
});
console.log(JSON.stringify(result, null, 2));
await browser.close();
