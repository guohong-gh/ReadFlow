/**
 * 带证据的全书问答提示词拼装与预算裁剪（纯函数）。
 *
 * - 证据按调用方给的顺序编号为 [1]..[n]（调用方按相关度从高到低传入）；
 * - 先受 evidenceBudget（默认 4000 tokens）约束，超了从末尾（相关度最低）裁证据；
 * - 再受 totalBudget（默认 7500 tokens）约束，依次裁最旧历史 → 末尾证据 → 压缩单条证据；
 * - 至少保留 1 条证据；无证据时明确写入“没有检索到原文片段”，配合系统提示词拒答。
 * 不依赖 Tauri/DOM，可被 Node 断言脚本直接导入。
 */
import { estimateTokens } from '../aiContext.ts';

export type PromptRole = 'system' | 'user' | 'assistant';

export interface PromptHistoryMessage {
  role: PromptRole;
  content: string;
}

export interface GroundedEvidenceInput {
  /** 文档块 id（便于回查与测试） */
  chunkId?: string;
  /** 发送给模型的证据文本（折叠空白、按预算裁剪） */
  text: string;
  /** 原文逐字文本（不折叠空白），用于引用记录与“片段逐字存在”校验；缺省退回 text */
  verbatimText?: string;
  chapterTitle?: string | null;
  page?: number | null;
  href?: string | null;
  rawStart?: number;
  rawEnd?: number;
  score?: number;
  source?: string;
}

export interface GroundedEvidence extends GroundedEvidenceInput {
  /** 1 起始的证据编号，与回答里的 [n] 对应 */
  ref: number;
  chapterTitle: string | null;
  page: number | null;
  href: string | null;
  text: string;
}

export interface GroundedPromptOptions {
  /** 证据原文合计 token 预算，默认 4000 */
  evidenceBudget?: number;
  /** 系统提示词 + 历史 + 用户消息（含证据）总 token 预算，默认 7500 */
  totalBudget?: number;
  /** 单条证据最大字符数（折叠空白后），默认 600 */
  maxEvidenceChars?: number;
  /** 最多使用几条证据，默认 8 */
  maxEvidenceCount?: number;
  /** 历史最多保留几条，默认 8 */
  historyLimit?: number;
  /** 单条历史最大字符数，默认 700 */
  historyMessageChars?: number;
  /** 问题最大字符数，默认 1200 */
  maxQuestionChars?: number;
}

export const DEFAULT_GROUNDED_PROMPT_OPTIONS: Required<GroundedPromptOptions> = {
  evidenceBudget: 4000,
  totalBudget: 7500,
  maxEvidenceChars: 600,
  maxEvidenceCount: 8,
  historyLimit: 8,
  historyMessageChars: 700,
  maxQuestionChars: 1200,
};

export const GROUNDED_SYSTEM_PROMPT = [
  '你是 ReadFlow 的阅读助手。',
  '只依据用户消息中给出的【证据】和对话回答，不编造书中不存在的内容。',
  '每个结论后用 [n] 标注依据的证据编号；引用原文用「」。',
  '证据不足以回答时直接说明“全书中未找到直接依据”，并指出还缺什么，不得用常识或推测冒充书中内容。',
  '证据之间有矛盾时指出分歧。',
  '回答简洁、准确；解释和总结使用轻量的分段或短列表，不输出与问题无关的内容。',
].join('\n');

export interface GroundedPromptInput {
  bookTitle: string;
  author?: string | null;
  question: string;
  chapterTitle?: string | null;
  /** 按相关度从高到低传入 */
  evidence: GroundedEvidenceInput[];
  history?: PromptHistoryMessage[];
  options?: GroundedPromptOptions;
}

export interface GroundedPromptResult {
  messages: Array<{ role: PromptRole; content: string }>;
  /** 实际使用的证据（已编号、已裁剪） */
  evidence: GroundedEvidence[];
  userContent: string;
  systemPrompt: string;
  estimatedTokens: number;
  trimmed: boolean;
}

interface WorkingEvidence {
  chunkId?: string;
  text: string;
  verbatimText?: string;
  chapterTitle: string | null;
  page: number | null;
  href: string | null;
  rawStart?: number;
  rawEnd?: number;
  score?: number;
  source?: string;
}

function clipCollapsed(text: string, max: number): string {
  const value = text.replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function resolveOptions(options: GroundedPromptOptions = {}): Required<GroundedPromptOptions> {
  const base = DEFAULT_GROUNDED_PROMPT_OPTIONS;
  const int = (value: number | undefined, fallback: number, min: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.floor(value)) : fallback;
  const evidenceBudget = int(options.evidenceBudget, base.evidenceBudget, 64);
  const totalBudget = Math.max(evidenceBudget, int(options.totalBudget, base.totalBudget, 128));
  return {
    evidenceBudget,
    totalBudget,
    maxEvidenceChars: int(options.maxEvidenceChars, base.maxEvidenceChars, 40),
    maxEvidenceCount: int(options.maxEvidenceCount, base.maxEvidenceCount, 1),
    historyLimit: int(options.historyLimit, base.historyLimit, 0),
    historyMessageChars: int(options.historyMessageChars, base.historyMessageChars, 40),
    maxQuestionChars: int(options.maxQuestionChars, base.maxQuestionChars, 40),
  };
}

function evidenceLocation(ev: WorkingEvidence): string {
  const title = ev.chapterTitle?.trim() || '';
  const pageLabel = typeof ev.page === 'number' ? `第 ${ev.page} 页` : '';
  if (title && pageLabel && title !== pageLabel) return `《${title}》 · ${pageLabel}`;
  if (title && pageLabel) return pageLabel;
  if (title) return `《${title}》`;
  if (pageLabel) return pageLabel;
  return '未知章节';
}

function composeUserContent(
  input: Pick<GroundedPromptInput, 'bookTitle' | 'author'>,
  question: string,
  chapterTitle: string | null,
  evidence: GroundedEvidence[],
): string {
  const parts: string[] = [];
  parts.push(`【书籍】《${input.bookTitle}》${input.author ? ` · ${input.author}` : ''}`);
  parts.push(`【当前章节】${chapterTitle?.trim() || '未知章节'}`);
  parts.push(`【问题】\n${question}`);
  if (evidence.length) {
    parts.push('【证据】');
    for (const ev of evidence) {
      parts.push(`【证据 ${ev.ref}】${evidenceLocation(ev)}\n${ev.text}`);
    }
  } else {
    parts.push('【证据】\n（本次没有检索到与问题对应的原文片段）');
  }
  parts.push(
    [
      '【任务】',
      '只依据上面的【证据】回答【问题】。要求：',
      '1. 每个结论后用 [n] 标注对应的证据编号，引用原文用「」；',
      '2. 证据不足以回答时，直接说明“全书中未找到直接依据”，并指出还缺什么，不得用常识冒充书中内容；',
      '3. 证据之间有矛盾时指出分歧；',
      '4. 简洁准确，不输出与问题无关的内容。',
    ].join('\n'),
  );
  return parts.join('\n\n');
}

/** 把单条证据压到 token 预算内：按估算比例截断并追加省略号，最小保留 20 字。 */
function fitEvidenceText(text: string, tokenBudget: number): string {
  if (estimateTokens(text) <= tokenBudget) return text;
  const tokens = estimateTokens(text);
  const targetLength = Math.max(20, Math.floor((text.length * tokenBudget) / Math.max(1, tokens)) - 1);
  if (text.length <= targetLength) return text;
  let end = targetLength;
  let fitted = `${text.slice(0, end).trimEnd()}…`;
  while (estimateTokens(fitted) > tokenBudget && end > 20) {
    end = Math.max(20, Math.floor(end * 0.85));
    fitted = `${text.slice(0, end).trimEnd()}…`;
  }
  return fitted;
}

export function buildGroundedMessages(input: GroundedPromptInput): GroundedPromptResult {
  const options = resolveOptions(input.options);
  const question = input.question.replace(/\s+/g, ' ').trim().slice(0, options.maxQuestionChars) || '请结合证据回答。';
  const chapterTitle = input.chapterTitle?.trim() || null;
  let trimmed = false;

  let history = (input.history ?? [])
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .slice(-Math.max(0, options.historyLimit))
    .map((message) => ({ role: message.role, content: clipCollapsed(message.content ?? '', options.historyMessageChars) }))
    .filter((message) => message.content.length > 0);

  let items: WorkingEvidence[] = (input.evidence ?? [])
    .filter((item) => typeof item.text === 'string' && item.text.trim().length > 0)
    .slice(0, options.maxEvidenceCount)
    .map((item) => {
      const clipped = clipCollapsed(item.text, options.maxEvidenceChars);
      if (clipped !== item.text.replace(/\s+/g, ' ').trim()) trimmed = true;
      return {
        chunkId: item.chunkId,
        text: clipped,
        ...(item.verbatimText ? { verbatimText: item.verbatimText } : {}),
        chapterTitle: item.chapterTitle?.trim() || null,
        page: typeof item.page === 'number' ? item.page : null,
        href: item.href || null,
        rawStart: item.rawStart,
        rawEnd: item.rawEnd,
        score: item.score,
        source: item.source,
      };
    });

  // 1) 证据总预算：从末尾（相关度最低）开始裁；仅剩 1 条时压缩文本。
  const evidenceTokens = () => items.reduce((sum, item) => sum + estimateTokens(item.text), 0);
  while (evidenceTokens() > options.evidenceBudget) {
    if (items.length > 1) {
      items.pop();
      trimmed = true;
      continue;
    }
    const before = items[0].text;
    items[0].text = fitEvidenceText(before, options.evidenceBudget);
    if (items[0].text === before) break;
    trimmed = true;
  }

  const assignRefs = (): GroundedEvidence[] =>
    items.map((item, position) => ({ ...item, ref: position + 1 }));

  const compose = () => {
    const evidence = assignRefs();
    const userContent = composeUserContent(input, question, chapterTitle, evidence);
    const messages: Array<{ role: PromptRole; content: string }> = [
      { role: 'system', content: GROUNDED_SYSTEM_PROMPT },
      ...history.map((message) => ({ role: message.role, content: message.content })),
      { role: 'user', content: userContent },
    ];
    return { evidence, userContent, messages };
  };

  const tokensOf = (parts: ReturnType<typeof compose>) =>
    estimateTokens(
      [GROUNDED_SYSTEM_PROMPT, ...parts.messages.slice(1, -1).map((m) => m.content), parts.userContent].join('\n'),
    );

  // 2) 总预算：先裁最旧历史，再裁末尾证据，最后压缩单条证据。
  let composed = compose();
  while (tokensOf(composed) > options.totalBudget && history.length > 0) {
    history = history.slice(1);
    trimmed = true;
    composed = compose();
  }
  while (tokensOf(composed) > options.totalBudget && items.length > 1) {
    items = items.slice(0, -1);
    trimmed = true;
    composed = compose();
  }
  let shrinkAttempts = 0;
  while (tokensOf(composed) > options.totalBudget && items.length === 1 && shrinkAttempts < 6) {
    shrinkAttempts += 1;
    const overflow = tokensOf(composed) - options.totalBudget;
    const currentTokens = estimateTokens(items[0].text);
    const nextBudget = Math.max(8, currentTokens - overflow - 2);
    const fitted = fitEvidenceText(items[0].text, nextBudget);
    if (fitted === items[0].text) break;
    items[0].text = fitted;
    trimmed = true;
    composed = compose();
  }

  return {
    messages: composed.messages,
    evidence: composed.evidence,
    userContent: composed.userContent,
    systemPrompt: GROUNDED_SYSTEM_PROMPT,
    estimatedTokens: tokensOf(composed),
    trimmed,
  };
}