import type {
  AiChatMode,
  AiContextSummary,
  AiMessage,
  AiSettings,
  Book,
  ReaderSelection,
} from '@/types';

export const AI_MODE_LABEL: Record<AiChatMode, string> = {
  ask: '提问',
  explain: '解释',
  translate: '翻译',
  summary: '总结',
};

const AI_SYSTEM_PROMPT = [
  '你是 ReadFlow 的阅读助手。',
  '只依据给出的书籍上下文和对话回答，不编造书中不存在的内容。',
  '引用原文时使用「」，上下文不足时直接说明。',
  '回答简洁、准确；解释和总结使用轻量的分段或短列表，不输出与问题无关的内容。',
].join('');

const MAX_QUESTION_CHARS = 1200;

export interface AiContextRequest {
  book: Book;
  selection: ReaderSelection | null;
  chapterTitle: string | null;
  mode: AiChatMode;
  question: string;
  history: AiMessage[];
  settings: AiSettings;
}

export interface AiContextRequestResult {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  contextSummary: AiContextSummary;
  prompt: string;
  estimatedTokens: number;
}

export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    if (/\s/.test(char)) continue;
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(char)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk + other / 4);
}

export function hashText(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function clip(text: string, max: number): string {
  const value = text.replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function modePrompt(mode: AiChatMode, question: string): string {
  const trimmed = question.trim().slice(0, MAX_QUESTION_CHARS);
  if (mode === 'explain') return '请解释这段选中文字的含义与在上下文中的作用：先用一句话概括，再分点说明。';
  if (mode === 'translate') {
    return '请翻译这段选中文字：原文是中文时翻译成英文，否则翻译成中文；保留语气和术语，不添加解释。';
  }
  if (mode === 'summary') return '请用 3–5 条要点总结这段选中文字，指出关键概念与结论。';
  return trimmed || '请结合当前阅读上下文回答问题。';
}

function compactLocator(locator: ReaderSelection['locator'] | undefined | null): AiContextSummary['locator'] {
  if (!locator) return null;
  return {
    v: 1,
    format: locator.format,
    chapterTitle: locator.chapterTitle,
    percent: locator.percent,
    anchor: locator.anchor,
    href: locator.href,
    page: locator.page,
    charOffset: locator.charOffset,
  };
}

export function buildAiContext(input: AiContextRequest): AiContextRequestResult {
  const budget = Math.max(800, Math.min(8000, Math.round(input.settings.contextBudget)));
  const effectiveBudget = Math.floor(budget * 0.8);
  const selection = input.selection;
  let quote = (selection?.text ?? '').replace(/\s+/g, ' ').trim();
  let paragraph = (selection?.paragraphText ?? '').replace(/\s+/g, ' ').trim();
  let before = (selection?.contextBefore ?? '').replace(/\s+/g, ' ').trim();
  let after = (selection?.contextAfter ?? '').replace(/\s+/g, ' ').trim();
  const history = input.history
    .filter((message) => message.role !== 'system')
    .slice(-8)
    .map((message) => ({
      role: message.role as 'user' | 'assistant',
      content: clip(message.content, 700),
    }));
  const prompt = modePrompt(input.mode, input.question);
  const chapter = input.chapterTitle ?? selection?.chapterTitle ?? null;

  const compose = (): string => {
    const parts = [
      `【书籍】《${input.book.title}》${input.book.author ? ` · ${input.book.author}` : ''}`,
      `【章节】${chapter ?? '未知章节'}`,
    ];
    if (quote) parts.push(`【选中文本】\n${quote}`);
    if (paragraph) parts.push(`【所在段落】\n${paragraph}`);
    if (before) parts.push(`【前文】${before}`);
    if (after) parts.push(`【后文】${after}`);
    if (!quote) parts.push('【选中文本】（本轮没有选中文本，只回答与当前书籍或阅读相关的问题）');
    parts.push(`【任务】\n${prompt}`);
    return parts.join('\n\n');
  };

  let userContent = compose();
  const buildMessages = () => [
    { role: 'system' as const, content: AI_SYSTEM_PROMPT },
    ...history,
    { role: 'user' as const, content: userContent },
  ];
  const total = () =>
    estimateTokens([AI_SYSTEM_PROMPT, ...history.map((message) => message.content), compose()].join('\n'));

  let guard = 0;
  while (total() > effectiveBudget && guard < 80) {
    guard += 1;
    if (before) {
      const half = Math.floor(before.length / 2);
      before = half ? before.slice(-half) : '';
      continue;
    }
    if (after) {
      after = after.slice(0, Math.floor(after.length / 2));
      continue;
    }
    if (paragraph && paragraph.length > 160) {
      paragraph = paragraph.slice(0, Math.max(160, Math.floor(paragraph.length * 0.6)));
      continue;
    }
    if (history.length > 0) {
      history.shift();
      continue;
    }
    if (quote.length > 200) {
      quote = quote.slice(0, Math.max(200, Math.floor(quote.length * 0.6)));
      continue;
    }
    break;
  }
  userContent = compose();
  const messages = buildMessages();
  const contextSummary: AiContextSummary = {
    bookTitle: input.book.title,
    author: input.book.author,
    chapterTitle: chapter,
    quote: quote.slice(0, 40),
    quoteHash: hashText(selection?.text ?? ''),
    mode: input.mode,
    locator: compactLocator(selection?.locator),
  };
  return {
    messages,
    contextSummary,
    prompt,
    estimatedTokens: total(),
  };
}

export function serializeContext(summary: AiContextSummary, extra?: Partial<AiContextSummary>): string {
  return JSON.stringify({ ...summary, ...extra });
}

export function parseContext(json: string | null): AiContextSummary | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as AiContextSummary;
    if (!value || typeof value.bookTitle !== 'string') return null;
    return value;
  } catch {
    return null;
  }
}
