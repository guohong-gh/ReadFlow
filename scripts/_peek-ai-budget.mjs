import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('1420'));
if (!page) throw new Error('no page');
const result = await page.evaluate(async () => {
  const mod = await import('/src/services/aiContext.ts');
  const long = '这是一段很长的上下文字'.repeat(2000);
  const request = {
    book: { title: '压力测试书', author: '测试', format: 'txt' },
    selection: {
      text: long,
      paragraphText: long,
      contextBefore: long,
      contextAfter: long,
      chapterTitle: '长章节',
    },
    chapterTitle: '长章节',
    mode: 'ask',
    question: '请总结这一大段内容，尽量简短。',
    history: [],
    settings: {
      providerId: 'default',
      baseUrl: 'http://127.0.0.1:8788/v1',
      model: 'mock-readflow',
      temperature: 0.3,
      maxOutputTokens: 1200,
      contextBudget: 2000,
    },
  };
  const built = mod.buildAiContext(request);
  return {
    estimatedTokens: built.estimatedTokens,
    budget: 2000,
    effective: Math.floor(2000 * 0.8),
    length: built.messages.at(-1).content.length,
    prompt: built.messages.at(-1).content.slice(0, 120),
    contextJson: mod.serializeContext(built.contextSummary),
  };
});
console.log(result);
await browser.close();
