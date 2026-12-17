/**
 * 全书问答编排器（纯逻辑 + 依赖注入）。
 *
 * 检索阶梯（最多 2 次扩检，默认 maxExpansions=2）：
 *   第 0 步：有章节锚点时先搜本章（scope='chapter'），否则直接搜全书；
 *   扩检 1：全书检索（scope='book'，原始问题）；
 *   扩检 2：最多 1 次 LLM 查询改写（只发问题、已命中章节标题、未覆盖词，不含正文），
 *           用改写后的 2~4 条查询再搜全书，并把高分命中块向同章/同页邻块扩 1。
 * 每次检索后用 sufficiency.evaluateSufficiency 判断是否足够，足够即停止。
 *
 * 回答阶段：
 *   - 始终只调用 1 次流式回答（system + 历史 + 带【证据 n】的 user）；
 *   - 一个证据都没检到时不调用模型，直接返回确定性“未找到直接依据”文案；
 *   - 回答里的 [n] 用 citations.buildCitationRecords 解析为引用记录，越界编号记入 invalidCitationRefs。
 *
 * LLM 调用预算：每次提问最多 2 次（改写 1 次 + 回答 1 次）；不需要改写时只有回答 1 次。
 * 本模块不直接依赖 Tauri/DOM，真实调用方在 UI 层注入 complete/answer。
 */
import type { EvidenceChunk } from './chunker.ts';
import { buildCitationRecords, type CitationRecord } from './citations.ts';
import {
  buildGroundedMessages,
  type GroundedEvidence,
  type GroundedEvidenceInput,
  type PromptHistoryMessage,
  type PromptRole,
} from './groundedPrompt.ts';
import {
  expandNeighbors,
  hasChapterAnchor,
  mergeRetrievalHits,
  retrieveWithQueries,
  type ChapterAnchor,
  type QaCorpus,
  type RetrievalHit,
} from './retriever.ts';
import {
  evaluateSufficiency,
  type SufficiencyOptions,
  type SufficiencyResult,
} from './sufficiency.ts';

export interface QaChatMessage {
  role: PromptRole;
  content: string;
}

export interface QaAbortSignal {
  aborted: boolean;
}

export interface QaOrchestratorDeps {
  /** 加载/构建本书语料（分块 + 倒排索引），可来自 indexCache 或现建 */
  loadCorpus: () => Promise<QaCorpus>;
  /** 非流式补全，仅用于最多一次的查询改写 */
  complete: (messages: QaChatMessage[], context: { signal?: QaAbortSignal }) => Promise<string>;
  /** 流式最终回答：通过 onDelta 接收增量，返回完整回答文本 */
  answer: (
    messages: QaChatMessage[],
    handlers: { onDelta: (delta: string) => void; signal?: QaAbortSignal },
  ) => Promise<string>;
}

export interface QaRoundInfo {
  round: number;
  scope: 'chapter' | 'book' | 'rewrite';
  queries: string[];
  hitCount: number;
  topScore: number;
  sufficient: boolean;
  coverage: number;
}

export type QaStageEvent =
  | { type: 'retrieving'; round: number; scope: 'chapter' | 'book' | 'rewrite'; label: string }
  | { type: 'rewriting'; round: number }
  | { type: 'prompting'; evidenceCount: number }
  | { type: 'answering' };

export interface QaRunOptions {
  /** 第 0 步之后最多再扩检几次，默认 2（取值范围 0~2） */
  maxExpansions?: number;
  /** 每次检索/最终证据最多取几块，默认 6 */
  limit?: number;
  evidenceBudget?: number;
  totalBudget?: number;
  sufficiency?: SufficiencyOptions;
  onStage?: (stage: QaStageEvent) => void;
}

export interface QaRunInput {
  book: { title: string; author?: string | null };
  question: string;
  history?: PromptHistoryMessage[];
  chapterTitle?: string | null;
  anchor?: ChapterAnchor | null;
  /** 用户手动选中的文字，会作为证据 1 置顶（原文优先于检索片段） */
  selection?: { text: string; chapterTitle?: string | null } | null;
  signal?: QaAbortSignal;
  options?: QaRunOptions;
}

export interface QaResult {
  status: 'answered' | 'not_found' | 'cancelled';
  answer: string;
  citations: CitationRecord[];
  invalidCitationRefs: number[];
  evidence: GroundedEvidence[];
  rounds: QaRoundInfo[];
  llmCalls: number;
  estimatedTokens?: number;
  trimmed?: boolean;
}

export const NOT_FOUND_ANSWER_PREFIX = '全书中未找到直接依据';
const REWRITE_SYSTEM_PROMPT = [
  '你是阅读检索助手。用户在一本书里提问，前面的检索没有找到足够依据。',
  '请把问题改写成 2~4 条用于在整本书中检索的关键词或短句：每条 2~20 字，优先书中可能出现的表达、同义词和相关概念。',
  '不要输出解释或编号前缀以外的多余文字，每行输出一条。',
].join('\n');

export function notFoundAnswer(bookTitle: string): string {
  return `在《${bookTitle}》${NOT_FOUND_ANSWER_PREFIX}。可以换一种说法、补充关键词，或选中相关段落后再问。`;
}

function roundLabel(scope: 'chapter' | 'book' | 'rewrite'): string {
  if (scope === 'chapter') return '正在本章检索';
  if (scope === 'book') return '正在全书检索';
  return '正在改写查询并扩大检索';
}

function chunkLocationText(chunk: EvidenceChunk): string {
  const title = chunk.chapterTitle?.trim();
  if (title) return title;
  if (typeof chunk.page === 'number') return `第 ${chunk.page} 页`;
  return '未知章节';
}

function buildRewriteMessages(question: string, hits: RetrievalHit[], missingTerms: string[]): QaChatMessage[] {
  const locations: string[] = [];
  const seen = new Set<string>();
  for (const hit of hits.slice(0, 5)) {
    const label = chunkLocationText(hit.chunk);
    if (!seen.has(label)) {
      seen.add(label);
      locations.push(label);
    }
  }
  const lines: string[] = [`【问题】\n${question}`];
  if (locations.length) lines.push(`【已命中的章节】\n${locations.join('、')}`);
  if (missingTerms.length) lines.push(`【尚未覆盖的问题词】\n${missingTerms.join('、')}`);
  lines.push('【任务】\n请输出 2~4 条检索查询，每行一条。');
  return [
    { role: 'system', content: REWRITE_SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n\n') },
  ];
}

function cleanQueryLine(line: string): string {
  let value = line.trim();
  value = value.replace(/^(?:[-*•>]+|\(?\d+[.)、）]|[一二三四五六七八九十]+[、.）)]|第[一二三四五六七八九十\d]+[条点])\s*/, '');
  value = value.replace(/^["'`「『“]+|["'`」』”]+$/g, '').trim();
  return value;
}

/** 解析查询改写输出：支持 JSON 字符串数组或“每行一条”；最多 4 条，失败回退原问题。 */
export function parseRewriteQueries(raw: string, fallbackQuestion: string): string[] {
  const text = (raw ?? '').trim();
  const candidates: string[] = [];
  const bracketStart = text.indexOf('[');
  const bracketEnd = text.lastIndexOf(']');
  let parsedJson = false;
  if (bracketStart >= 0 && bracketEnd > bracketStart) {
    try {
      const parsed: unknown = JSON.parse(text.slice(bracketStart, bracketEnd + 1));
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') candidates.push(cleanQueryLine(item));
        }
        parsedJson = true;
      }
    } catch {
      parsedJson = false;
    }
  }
  if (!parsedJson) {
    for (const line of text.split(/[\r\n]+/)) {
      candidates.push(cleanQueryLine(line));
    }
  }
  const seen = new Set<string>();
  const queries: string[] = [];
  for (const candidate of candidates) {
    const value = candidate.replace(/\s+/g, ' ').trim();
    if (value.length < 2 || value.length > 40) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    queries.push(value);
    if (queries.length >= 4) break;
  }
  if (queries.length) return queries;
  const fallback = fallbackQuestion.replace(/\s+/g, ' ').trim().slice(0, 40) || '相关内容';
  return [fallback];
}

function cancelledResult(rounds: QaRoundInfo[], llmCalls: number): QaResult {
  return {
    status: 'cancelled',
    answer: '',
    citations: [],
    invalidCitationRefs: [],
    evidence: [],
    rounds,
    llmCalls,
  };
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export async function runBookQuestion(input: QaRunInput, deps: QaOrchestratorDeps): Promise<QaResult> {
  const options = input.options ?? {};
  const maxExpansions = clampInt(options.maxExpansions, 2, 0, 2);
  const limit = clampInt(options.limit, 6, 1, 12);
  const signal = input.signal;
  const rounds: QaRoundInfo[] = [];
  let llmCalls = 0;

  if (signal?.aborted) return cancelledResult(rounds, llmCalls);

  let corpus: QaCorpus;
  try {
    corpus = await deps.loadCorpus();
  } catch (error) {
    if (signal?.aborted) return cancelledResult(rounds, llmCalls);
    throw error;
  }
  if (signal?.aborted) return cancelledResult(rounds, llmCalls);

  const question = input.question.trim();
  const ladder: Array<'chapter' | 'book' | 'rewrite'> = [];
  if (hasChapterAnchor(input.anchor)) ladder.push('chapter');
  ladder.push('book');
  ladder.push('rewrite');

  let evidenceHits: RetrievalHit[] = [];
  let lastEval: SufficiencyResult | null = null;

  for (let index = 0; index < ladder.length; index += 1) {
    if (index > maxExpansions) break;
    if (signal?.aborted) return cancelledResult(rounds, llmCalls);
    const scope = ladder[index];
    options.onStage?.({ type: 'retrieving', round: index, scope, label: roundLabel(scope) });

    if (scope === 'chapter' || scope === 'book') {
      const hits = retrieveWithQueries(corpus, [question], {
        scope,
        anchor: scope === 'chapter' ? input.anchor : null,
        limit,
      });
      evidenceHits = mergeRetrievalHits(evidenceHits, hits, limit);
      lastEval = evaluateSufficiency(question, evidenceHits, options.sufficiency);
      rounds.push({
        round: index,
        scope,
        queries: [question],
        hitCount: evidenceHits.length,
        topScore: evidenceHits[0]?.score ?? 0,
        sufficient: lastEval.sufficient,
        coverage: lastEval.coverage,
      });
      if (lastEval.sufficient) break;
      continue;
    }

    // 扩检 2：最多一次 LLM 查询改写
    options.onStage?.({ type: 'rewriting', round: index });
    llmCalls += 1;
    const rewriteMessages = buildRewriteMessages(question, evidenceHits, lastEval?.missingTerms ?? []);
    let rawQueries: string;
    try {
      rawQueries = await deps.complete(rewriteMessages, { signal });
    } catch (error) {
      if (signal?.aborted) return cancelledResult(rounds, llmCalls);
      throw error;
    }
    if (signal?.aborted) return cancelledResult(rounds, llmCalls);
    const queries = parseRewriteQueries(rawQueries, question);
    const rewritten = retrieveWithQueries(corpus, queries, { scope: 'book', anchor: null, limit });
    let merged = mergeRetrievalHits(evidenceHits, rewritten, limit);
    if (merged.length) {
      const neighbors = expandNeighbors(corpus, merged, { radius: 1, limit: limit * 2 });
      merged = mergeRetrievalHits(merged, neighbors, limit);
    }
    evidenceHits = merged;
    // 改写后的检索是否足够，按改写查询词评估（原问题可能完全不含书中用词）
    lastEval = evaluateSufficiency(queries.join('\n'), evidenceHits, options.sufficiency);
    rounds.push({
      round: index,
      scope: 'rewrite',
      queries,
      hitCount: evidenceHits.length,
      topScore: evidenceHits[0]?.score ?? 0,
      sufficient: lastEval.sufficient,
      coverage: lastEval.coverage,
    });
  }

  if (signal?.aborted) return cancelledResult(rounds, llmCalls);

  if (!evidenceHits.length) {
    return {
      status: 'not_found',
      answer: notFoundAnswer(input.book.title),
      citations: [],
      invalidCitationRefs: [],
      evidence: [],
      rounds,
      llmCalls,
    };
  }

  const evidenceInputs: GroundedEvidenceInput[] = [];
  const selectionText = input.selection?.text?.trim();
  if (selectionText) {
    evidenceInputs.push({
      text: selectionText.slice(0, 1200),
      verbatimText: selectionText.slice(0, 1200),
      chapterTitle: input.selection?.chapterTitle ?? input.chapterTitle ?? null,
      source: 'selection',
    });
  }
  const chunkLimit = selectionText ? Math.max(0, limit - 1) : limit;
  for (const hit of evidenceHits.slice(0, chunkLimit)) {
    evidenceInputs.push({
      chunkId: hit.chunk.id,
      text: hit.chunk.text,
      verbatimText: hit.chunk.text,
      chapterTitle: hit.chunk.chapterTitle,
      page: hit.chunk.page ?? null,
      href: hit.chunk.href ?? null,
      rawStart: hit.chunk.rawStart,
      rawEnd: hit.chunk.rawEnd,
      score: hit.score,
      source: hit.source,
    });
  }

  const prompt = buildGroundedMessages({
    bookTitle: input.book.title,
    author: input.book.author ?? null,
    question,
    chapterTitle: input.chapterTitle ?? null,
    evidence: evidenceInputs,
    history: input.history,
    options: { evidenceBudget: options.evidenceBudget, totalBudget: options.totalBudget },
  });

  if (signal?.aborted) return cancelledResult(rounds, llmCalls);
  options.onStage?.({ type: 'prompting', evidenceCount: prompt.evidence.length });
  options.onStage?.({ type: 'answering' });

  llmCalls += 1;
  let streamed = '';
  let answerText: string;
  try {
    answerText = await deps.answer(prompt.messages, {
      onDelta: (delta) => {
        streamed += delta;
      },
      signal,
    });
  } catch (error) {
    if (signal?.aborted) return cancelledResult(rounds, llmCalls);
    throw error;
  }
  if (signal?.aborted) return cancelledResult(rounds, llmCalls);

  const finalAnswer = (answerText || streamed).trim() || '（模型未返回内容）';
  const { citations, invalidRefs } = buildCitationRecords(finalAnswer, prompt.evidence);
  return {
    status: 'answered',
    answer: finalAnswer,
    citations,
    invalidCitationRefs: invalidRefs,
    evidence: prompt.evidence,
    rounds,
    llmCalls,
    estimatedTokens: prompt.estimatedTokens,
    trimmed: prompt.trimmed,
  };
}