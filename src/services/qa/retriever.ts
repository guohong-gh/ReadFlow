/**
 * 检索器：在已分块的全书语料上按「本章 / 全书」检索，并支持多查询合并与邻近块扩展。
 *
 * 纯函数模块（不依赖 Tauri/DOM，可被 Node 断言脚本直接导入）。
 * - 主召回：lexicalIndex 的 BM25（含章节标题加权）。
 * - 补充召回：问题里被引号括起的短语做逐块精确包含匹配（高分置顶）。
 * - 范围过滤：本章通过 ChapterAnchor（EPUB href / PDF 页 / TXT 章节名）换算成块过滤谓词。
 */
import type { EvidenceChunk } from './chunker.ts';
import { queryTokens, searchLexical, type LexicalIndex } from './lexicalIndex.ts';

export interface QaCorpus {
  chunks: EvidenceChunk[];
  index: LexicalIndex;
}

export interface ChapterAnchor {
  href?: string | null;
  page?: number | null;
  chapterTitle?: string | null;
}

export interface RetrievalOptions {
  scope?: 'chapter' | 'book';
  anchor?: ChapterAnchor | null;
  limit?: number;
}

export type RetrievalSource = 'lexical' | 'exact' | 'neighbor';

export interface RetrievalHit {
  chunkIdx: number;
  score: number;
  matchedTerms: string[];
  source: RetrievalSource;
  chunk: EvidenceChunk;
}

export const EXACT_PHRASE_SCORE = 100;

const SOURCE_RANK: Record<RetrievalSource, number> = {
  neighbor: 0,
  lexical: 1,
  exact: 2,
};

function uniqueStrings(values: Iterable<string>): string[] {
  return Array.from(new Set(values));
}

/** 提取问题中被引号括起的短语（「」『』“”""），用于精确短语补召回。 */
export function extractQuotedPhrases(query: string): string[] {
  const phrases: string[] = [];
  const re = /[「『“"]([^「」『』“”"\n]{2,40})[」』”"]/g;
  let match: RegExpExecArray | null = re.exec(query);
  while (match) {
    const phrase = match[1].trim();
    if (phrase.length >= 2) phrases.push(phrase);
    match = re.exec(query);
  }
  return uniqueStrings(phrases);
}

/** 当前章节是否有可用于过滤的锚点（href / page / chapterTitle 任一即可）。 */
export function hasChapterAnchor(anchor: ChapterAnchor | null | undefined): boolean {
  if (!anchor) return false;
  if (anchor.href && anchor.href.trim()) return true;
  if (typeof anchor.page === 'number' && Number.isInteger(anchor.page)) return true;
  if (anchor.chapterTitle && anchor.chapterTitle.trim()) return true;
  return false;
}

/** 把章节锚点换算成块过滤谓词；优先级 href（EPUB）→ page（PDF）→ chapterTitle（TXT/MD）。 */
export function chapterPredicate(
  corpus: QaCorpus,
  anchor: ChapterAnchor | null | undefined,
): ((chunkIdx: number) => boolean) | null {
  if (!anchor) return null;
  const href = anchor.href?.trim();
  if (href) {
    return (chunkIdx) => corpus.chunks[chunkIdx]?.href === href;
  }
  if (typeof anchor.page === 'number' && Number.isInteger(anchor.page)) {
    const page = anchor.page;
    return (chunkIdx) => corpus.chunks[chunkIdx]?.page === page;
  }
  const title = anchor.chapterTitle?.trim();
  if (title) {
    return (chunkIdx) => corpus.chunks[chunkIdx]?.chapterTitle === title;
  }
  return null;
}

function sortHits(hits: RetrievalHit[]): RetrievalHit[] {
  return hits.sort((a, b) => b.score - a.score || a.chunkIdx - b.chunkIdx);
}

function upsertHit(
  target: Map<number, RetrievalHit>,
  corpus: QaCorpus,
  chunkIdx: number,
  score: number,
  matchedTerms: readonly string[],
  source: RetrievalSource,
): void {
  const chunk = corpus.chunks[chunkIdx];
  if (!chunk) return;
  const existing = target.get(chunkIdx);
  if (!existing) {
    target.set(chunkIdx, {
      chunkIdx,
      score,
      matchedTerms: uniqueStrings(matchedTerms),
      source,
      chunk,
    });
    return;
  }
  existing.score = Math.max(existing.score, score);
  existing.matchedTerms = uniqueStrings([...existing.matchedTerms, ...matchedTerms]);
  if (SOURCE_RANK[source] > SOURCE_RANK[existing.source]) existing.source = source;
}

export function retrieveLexical(
  corpus: QaCorpus,
  query: string,
  options: RetrievalOptions = {},
): RetrievalHit[] {
  const scope = options.scope ?? 'book';
  const limit = Math.max(1, Math.floor(options.limit ?? 8));
  let allowed: ((chunkIdx: number) => boolean) | undefined;
  if (scope === 'chapter') {
    const predicate = chapterPredicate(corpus, options.anchor);
    if (!predicate) return [];
    allowed = predicate;
  }

  const best = new Map<number, RetrievalHit>();
  for (const hit of searchLexical(corpus.index, query, { limit: limit * 2, allowed })) {
    upsertHit(best, corpus, hit.chunkIdx, hit.score, hit.matchedTerms, 'lexical');
  }

  for (const phrase of extractQuotedPhrases(query)) {
    let added = 0;
    for (let chunkIdx = 0; chunkIdx < corpus.chunks.length && added < limit; chunkIdx += 1) {
      if (allowed && !allowed(chunkIdx)) continue;
      const chunk = corpus.chunks[chunkIdx];
      if (!chunk || !chunk.text.includes(phrase)) continue;
      upsertHit(
        best,
        corpus,
        chunkIdx,
        EXACT_PHRASE_SCORE + phrase.length,
        queryTokens(phrase),
        'exact',
      );
      added += 1;
    }
  }

  return sortHits(Array.from(best.values())).slice(0, limit);
}

/** 合并两组候选：同块保留较高分、合并命中词，按分数降序取前 limit。 */
export function mergeRetrievalHits(
  first: readonly RetrievalHit[],
  second: readonly RetrievalHit[],
  limit?: number,
): RetrievalHit[] {
  const merged = new Map<number, RetrievalHit>();
  const add = (hit: RetrievalHit) => {
    const existing = merged.get(hit.chunkIdx);
    if (!existing) {
      merged.set(hit.chunkIdx, {
        ...hit,
        matchedTerms: uniqueStrings(hit.matchedTerms),
      });
      return;
    }
    existing.score = Math.max(existing.score, hit.score);
    existing.matchedTerms = uniqueStrings([...existing.matchedTerms, ...hit.matchedTerms]);
    if (SOURCE_RANK[hit.source] > SOURCE_RANK[existing.source]) {
      existing.source = hit.source;
      existing.chunk = hit.chunk;
    }
  };
  for (const hit of first) add(hit);
  for (const hit of second) add(hit);
  const sorted = sortHits(Array.from(merged.values()));
  return typeof limit === 'number' ? sorted.slice(0, Math.max(1, Math.floor(limit))) : sorted;
}

/** 依次用多条查询检索并合并去重（查询改写后的多查询召回）。 */
export function retrieveWithQueries(
  corpus: QaCorpus,
  queries: readonly string[],
  options: RetrievalOptions = {},
): RetrievalHit[] {
  const limit = Math.max(1, Math.floor(options.limit ?? 8));
  let merged: RetrievalHit[] = [];
  for (const query of queries) {
    if (!query.trim()) continue;
    const hits = retrieveLexical(corpus, query, { ...options, limit });
    merged = mergeRetrievalHits(merged, hits, limit);
  }
  return merged;
}

function segmentIdentity(chunk: EvidenceChunk): string {
  return [chunk.kind, chunk.href ?? '', chunk.page ?? '', chunk.chapterTitle ?? ''].join('|');
}

/** 给高分命中补上同章/同页的相邻块（±radius），分数按距离衰减，供证据更完整。 */
export function expandNeighbors(
  corpus: QaCorpus,
  hits: readonly RetrievalHit[],
  options: { radius?: number; limit?: number } = {},
): RetrievalHit[] {
  const radius = Math.max(1, Math.floor(options.radius ?? 1));
  const limit = Math.max(1, Math.floor(options.limit ?? hits.length + radius * 2 * hits.length));
  const result = new Map<number, RetrievalHit>();
  for (const hit of hits.slice(0, 3)) {
    for (let distance = 1; distance <= radius; distance += 1) {
      for (const direction of [-1, 1]) {
        const chunkIdx = hit.chunkIdx + direction * distance;
        const chunk = corpus.chunks[chunkIdx];
        if (!chunk) continue;
        if (segmentIdentity(chunk) !== segmentIdentity(hit.chunk)) continue;
        if (result.has(chunkIdx)) continue;
        result.set(chunkIdx, {
          chunkIdx,
          score: hit.score * (0.5 / distance),
          matchedTerms: [],
          source: 'neighbor',
          chunk,
        });
      }
    }
  }
  return sortHits(Array.from(result.values())).slice(0, limit);
}