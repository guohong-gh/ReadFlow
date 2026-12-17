/**
 * 本地词法索引：字符二元组（中文）+ 小写英文/数字词的倒排索引，BM25 打分。
 *
 * 纯函数模块，不依赖 Tauri/DOM，可被 Node 断言脚本直接导入。
 *
 * - 中文按连续汉字段切二元组（单字成词时保留按单字），标点/空白/换行会切断二元组，
 *   不产生跨词边界的噪音。
 * - 索引结构可 JSON 序列化；支持按 chunk 区间分片（LexicalShard）与合并，
 *   供 indexCache 分文件落盘（单个 textcache 文件上限 64MB）。
 * - 打分：BM25（k1=1.2, b=0.75），章节标题命中的块额外加 idf × TITLE_WEIGHT。
 */
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;
export const BM25_TITLE_WEIGHT = 0.35;

export interface LexicalIndex {
  v: 1;
  totalChunks: number;
  totalTokens: number;
  avgLen: number;
  /** 每个块的长度（token 数），下标 = chunkIdx */
  chunkLens: number[];
  /** term → 扁平数组 [chunkIdx, tf, chunkIdx, tf, ...]，按 chunkIdx 升序 */
  terms: Record<string, number[]>;
  /** 章节标题词 → 命中的 chunkIdx 列表 */
  titleTerms: Record<string, number[]>;
}

export interface LexicalShard {
  v: 1;
  from: number;
  to: number;
  chunkLens: number[];
  terms: Record<string, number[]>;
  titleTerms: Record<string, number[]>;
}

export interface LexicalSearchOptions {
  limit?: number;
  /** 限定候选块（如“仅本章”）；返回 false 的块不参与打分 */
  allowed?: (chunkIdx: number) => boolean;
}

export interface LexicalSearchHit {
  chunkIdx: number;
  score: number;
  matchedTerms: string[];
}

/** 高频疑问/指代词二元组：仅查询侧过滤，索引入口保持完整以免误伤正文词。 */
export const DEFAULT_STOP_TOKENS: ReadonlySet<string> = new Set([
  '什么',
  '为什',
  '怎么',
  '怎样',
  '如何',
  '为何',
  '是否',
  '可以',
  '能否',
  '请问',
  '这本',
  '本书',
  '书中',
  '这个',
  '那个',
  '这些',
  '那些',
  '哪里',
  '哪个',
  '哪些',
  '我们',
  '你们',
  '他们',
  '一下',
  '一个',
  '的是',
  '了吗',
]);

const CJK_RUN = /[\u3400-\u9fff\uf900-\ufaff]+/;
const TOKEN_RE = /[\u3400-\u9fff\uf900-\ufaff]+|[A-Za-z0-9]+/g;

function isCjkChar(char: string): boolean {
  return CJK_RUN.test(char) && char.length === 1;
}

/** 文本 → token 列表（保留重复，用于词频统计）。 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  if (!text) return tokens;
  const re = new RegExp(TOKEN_RE.source, TOKEN_RE.flags);
  let match: RegExpExecArray | null = re.exec(text);
  while (match) {
    const piece = match[0];
    if (isCjkChar(piece[0])) {
      if (piece.length === 1) {
        tokens.push(piece);
      } else {
        for (let index = 0; index < piece.length - 1; index += 1) {
          tokens.push(piece.slice(index, index + 2));
        }
      }
    } else {
      const lower = piece.toLowerCase();
      if (lower.length >= 2) tokens.push(lower);
    }
    match = re.exec(text);
  }
  return tokens;
}

/** 查询侧分词：过滤高频疑问词；若全被过滤（例如只问“为什么”）则回退到原始 token。 */
export function queryTokens(query: string): string[] {
  const raw = tokenize(query);
  if (!raw.length) return [];
  const kept = raw.filter((token) => !DEFAULT_STOP_TOKENS.has(token));
  return kept.length ? kept : raw;
}

export function buildLexicalIndex(
  chunks: ReadonlyArray<{ text: string; chapterTitle?: string | null }>,
): LexicalIndex {
  const totalChunks = chunks.length;
  const chunkLens = new Array<number>(totalChunks).fill(0);
  const terms = new Map<string, number[]>();
  const titleTerms = new Map<string, number[]>();
  let totalTokens = 0;

  for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx += 1) {
    const chunk = chunks[chunkIdx];
    const tokens = tokenize(chunk.text ?? '');
    chunkLens[chunkIdx] = tokens.length;
    totalTokens += tokens.length;

    const frequency = new Map<string, number>();
    for (const token of tokens) {
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
    }
    for (const [term, count] of frequency) {
      let postings = terms.get(term);
      if (!postings) {
        postings = [];
        terms.set(term, postings);
      }
      postings.push(chunkIdx, count);
    }

    if (chunk.chapterTitle) {
      for (const term of new Set(tokenize(chunk.chapterTitle))) {
        let hits = titleTerms.get(term);
        if (!hits) {
          hits = [];
          titleTerms.set(term, hits);
        }
        hits.push(chunkIdx);
      }
    }
  }

  return {
    v: 1,
    totalChunks,
    totalTokens,
    avgLen: totalChunks ? totalTokens / totalChunks : 0,
    chunkLens,
    terms: Object.fromEntries(terms),
    titleTerms: Object.fromEntries(titleTerms),
  };
}

function addScore(
  scores: Map<number, number>,
  matched: Map<number, Set<string>>,
  chunkIdx: number,
  term: string,
  delta: number,
) {
  scores.set(chunkIdx, (scores.get(chunkIdx) ?? 0) + delta);
  let set = matched.get(chunkIdx);
  if (!set) {
    set = new Set<string>();
    matched.set(chunkIdx, set);
  }
  set.add(term);
}

export function searchLexical(
  index: LexicalIndex,
  query: string,
  options: LexicalSearchOptions = {},
): LexicalSearchHit[] {
  const limit = Math.max(1, Math.floor(options.limit ?? 8));
  const totalChunks = index.totalChunks;
  if (totalChunks <= 0) return [];
  const queryTerms = Array.from(new Set(queryTokens(query)));
  if (!queryTerms.length) return [];

  const avgLen = index.avgLen > 0 ? index.avgLen : 1;
  const scores = new Map<number, number>();
  const matched = new Map<number, Set<string>>();

  for (const term of queryTerms) {
    const postings = index.terms[term];
    const titleHits = index.titleTerms?.[term];
    const bodyDf = postings ? Math.floor(postings.length / 2) : 0;
    const titleDf = titleHits ? titleHits.length : 0;
    const df = Math.min(totalChunks, bodyDf + titleDf);
    if (df <= 0) continue;
    const idf = Math.log(1 + (totalChunks - df + 0.5) / (df + 0.5));

    if (postings) {
      for (let i = 0; i + 1 < postings.length; i += 2) {
        const chunkIdx = postings[i];
        const tf = postings[i + 1];
        if (chunkIdx < 0 || chunkIdx >= totalChunks) continue;
        if (options.allowed && !options.allowed(chunkIdx)) continue;
        const dl = index.chunkLens[chunkIdx] || 1;
        const norm = (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / avgLen));
        addScore(scores, matched, chunkIdx, term, idf * norm);
      }
    }

    if (titleHits) {
      for (const chunkIdx of titleHits) {
        if (chunkIdx < 0 || chunkIdx >= totalChunks) continue;
        if (options.allowed && !options.allowed(chunkIdx)) continue;
        addScore(scores, matched, chunkIdx, term, idf * BM25_TITLE_WEIGHT);
      }
    }
  }

  return Array.from(scores.entries())
    .map(([chunkIdx, score]) => ({
      chunkIdx,
      score,
      matchedTerms: Array.from(matched.get(chunkIdx) ?? []),
    }))
    .sort((a, b) => b.score - a.score || a.chunkIdx - b.chunkIdx)
    .slice(0, limit);
}

// ---------- 序列化与校验 ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIndexInt(value: unknown, totalChunks: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < totalChunks;
}

function isValidPostings(value: unknown, totalChunks: number): value is number[] {
  if (!Array.isArray(value) || value.length % 2 !== 0) return false;
  for (let i = 0; i + 1 < value.length; i += 2) {
    if (!isIndexInt(value[i], totalChunks)) return false;
    const tf = value[i + 1];
    if (typeof tf !== 'number' || !Number.isFinite(tf) || tf <= 0) return false;
  }
  return true;
}

function isValidTitleHits(value: unknown, totalChunks: number): value is number[] {
  if (!Array.isArray(value)) return false;
  for (const chunkIdx of value) {
    if (!isIndexInt(chunkIdx, totalChunks)) return false;
  }
  return true;
}

export function isValidLexicalIndex(value: unknown): value is LexicalIndex {
  if (!isRecord(value) || value.v !== 1) return false;
  const totalChunks = value.totalChunks;
  if (typeof totalChunks !== 'number' || !Number.isInteger(totalChunks) || totalChunks < 0) return false;
  if (typeof value.totalTokens !== 'number' || !Number.isFinite(value.totalTokens) || value.totalTokens < 0) {
    return false;
  }
  if (typeof value.avgLen !== 'number' || !Number.isFinite(value.avgLen) || value.avgLen < 0) return false;
  if (!Array.isArray(value.chunkLens) || value.chunkLens.length !== totalChunks) return false;
  for (const len of value.chunkLens) {
    if (typeof len !== 'number' || !Number.isFinite(len) || len < 0) return false;
  }
  if (!isRecord(value.terms)) return false;
  for (const postings of Object.values(value.terms)) {
    if (!isValidPostings(postings, totalChunks)) return false;
  }
  if (value.titleTerms !== undefined && !isRecord(value.titleTerms)) return false;
  if (isRecord(value.titleTerms)) {
    for (const hits of Object.values(value.titleTerms)) {
      if (!isValidTitleHits(hits, totalChunks)) return false;
    }
  }
  return true;
}

export function serializeLexicalIndex(index: LexicalIndex): string {
  return JSON.stringify(index);
}

export function deserializeLexicalIndex(raw: string | null | undefined): LexicalIndex | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isValidLexicalIndex(parsed) ? parsed : null;
}

// ---------- 分片与合并（供 indexCache 分文件落盘） ----------

export function serializeLexicalShard(shard: LexicalShard): string {
  return JSON.stringify(shard);
}

export function parseLexicalShard(raw: string | null | undefined): LexicalShard | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1) return null;
  const from = parsed.from;
  const to = parsed.to;
  if (typeof from !== 'number' || !Number.isInteger(from) || from < 0) return null;
  if (typeof to !== 'number' || !Number.isInteger(to) || to <= from) return null;
  if (!Array.isArray(parsed.chunkLens) || parsed.chunkLens.length !== to - from) return null;
  if (!isRecord(parsed.terms)) return null;
  const titleTerms = parsed.titleTerms === undefined ? {} : parsed.titleTerms;
  if (!isRecord(titleTerms)) return null;
  return {
    v: 1,
    from,
    to,
    chunkLens: parsed.chunkLens as number[],
    terms: parsed.terms as Record<string, number[]>,
    titleTerms: titleTerms as Record<string, number[]>,
  };
}

/** 把整本索引按每片 `chunksPerShard` 个块切成分片；片内 postings 保持升序。 */
export function splitLexicalShards(index: LexicalIndex, chunksPerShard = 256): LexicalShard[] {
  const per = Math.max(1, Math.floor(chunksPerShard));
  const totalChunks = index.totalChunks;
  if (totalChunks <= 0) return [];
  const shardCount = Math.ceil(totalChunks / per);
  const shardTerms: Array<Map<string, number[]>> = Array.from({ length: shardCount }, () => new Map());
  const shardTitleTerms: Array<Map<string, number[]>> = Array.from({ length: shardCount }, () => new Map());

  for (const [term, flat] of Object.entries(index.terms)) {
    if (!Array.isArray(flat)) continue;
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const chunkIdx = flat[i];
      const tf = flat[i + 1];
      const shardIdx = Math.floor(chunkIdx / per);
      if (shardIdx < 0 || shardIdx >= shardCount) continue;
      let postings = shardTerms[shardIdx].get(term);
      if (!postings) {
        postings = [];
        shardTerms[shardIdx].set(term, postings);
      }
      postings.push(chunkIdx, tf);
    }
  }

  for (const [term, hits] of Object.entries(index.titleTerms ?? {})) {
    if (!Array.isArray(hits)) continue;
    for (const chunkIdx of hits) {
      const shardIdx = Math.floor(chunkIdx / per);
      if (shardIdx < 0 || shardIdx >= shardCount) continue;
      let list = shardTitleTerms[shardIdx].get(term);
      if (!list) {
        list = [];
        shardTitleTerms[shardIdx].set(term, list);
      }
      list.push(chunkIdx);
    }
  }

  const shards: LexicalShard[] = [];
  for (let shardIdx = 0; shardIdx < shardCount; shardIdx += 1) {
    const from = shardIdx * per;
    const to = Math.min(totalChunks, from + per);
    shards.push({
      v: 1,
      from,
      to,
      chunkLens: index.chunkLens.slice(from, to),
      terms: Object.fromEntries(shardTerms[shardIdx]),
      titleTerms: Object.fromEntries(shardTitleTerms[shardIdx]),
    });
  }
  return shards;
}

/** 校验分片连续性并合并为整本索引；任何结构异常返回 null（由调用方按缓存损坏重建）。 */
export function mergeLexicalShards(shards: unknown, totalChunks: number): LexicalIndex | null {
  if (!Number.isInteger(totalChunks) || totalChunks < 0) return null;
  if (!Array.isArray(shards)) return null;
  if (totalChunks === 0) {
    if (shards.length) return null;
    return { v: 1, totalChunks: 0, totalTokens: 0, avgLen: 0, chunkLens: [], terms: {}, titleTerms: {} };
  }
  if (!shards.length) return null;

  const chunkLens: number[] = [];
  const terms = new Map<string, number[]>();
  const titleTerms = new Map<string, number[]>();
  let expectedFrom = 0;

  for (const rawShard of shards) {
    if (!isRecord(rawShard) || rawShard.v !== 1) return null;
    const from = rawShard.from;
    const to = rawShard.to;
    if (typeof from !== 'number' || typeof to !== 'number') return null;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
    if (from !== expectedFrom || to <= from || to > totalChunks) return null;
    if (!Array.isArray(rawShard.chunkLens) || rawShard.chunkLens.length !== to - from) return null;
    for (const len of rawShard.chunkLens) {
      if (typeof len !== 'number' || !Number.isFinite(len) || len < 0) return null;
      chunkLens.push(len);
    }
    if (!isRecord(rawShard.terms)) return null;
    for (const [term, flat] of Object.entries(rawShard.terms)) {
      if (!Array.isArray(flat) || flat.length % 2 !== 0) return null;
      let merged = terms.get(term);
      if (!merged) {
        merged = [];
        terms.set(term, merged);
      }
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const chunkIdx = flat[i];
        const tf = flat[i + 1];
        if (!isIndexInt(chunkIdx, totalChunks) || chunkIdx < from || chunkIdx >= to) return null;
        if (typeof tf !== 'number' || !Number.isFinite(tf) || tf <= 0) return null;
        merged.push(chunkIdx, tf);
      }
    }
    const rawTitleTerms = rawShard.titleTerms === undefined ? {} : rawShard.titleTerms;
    if (!isRecord(rawTitleTerms)) return null;
    for (const [term, hits] of Object.entries(rawTitleTerms)) {
      if (!Array.isArray(hits)) return null;
      let merged = titleTerms.get(term);
      if (!merged) {
        merged = [];
        titleTerms.set(term, merged);
      }
      for (const chunkIdx of hits) {
        if (!isIndexInt(chunkIdx, totalChunks) || chunkIdx < from || chunkIdx >= to) return null;
        merged.push(chunkIdx);
      }
    }
    expectedFrom = to;
  }

  if (expectedFrom !== totalChunks || chunkLens.length !== totalChunks) return null;
  let totalTokens = 0;
  for (const len of chunkLens) totalTokens += len;
  return {
    v: 1,
    totalChunks,
    totalTokens,
    avgLen: totalChunks ? totalTokens / totalChunks : 0,
    chunkLens,
    terms: Object.fromEntries(terms),
    titleTerms: Object.fromEntries(titleTerms),
  };
}