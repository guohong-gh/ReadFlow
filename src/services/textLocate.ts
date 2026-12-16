/**
 * 文本定位算法：归一化 + 偏移映射 + 三轮匹配（整段精确 → 骨架精确 → 分片 → LCS 近似）。
 *
 * 纯函数模块，不依赖 Tauri、不依赖 DOM，可直接被 Node 断言脚本导入
 * （`node scripts/check-text-locate.mjs`），也可在渲染进程里复用。
 *
 * 设计见 docs/FEATURE_TEXT_LOCATE.md 4.2 / 4.3 节。
 */

import { simplifyHanChar } from './hanzi.ts';

export interface NormalizedText {
  /** 归一化后的文本 */
  text: string;
  /** 每个归一化码元回指原文的 UTF-16 索引，长度与 text 相同；用 Uint32Array 控制内存 */
  map: Uint32Array;
}

export interface TextIndex {
  raw: string;
  /** 归一化文本：全角转半角、空白折叠、引号破折号省略号归一 */
  norm: NormalizedText;
  /** 骨架文本：去掉标点与空白并小写，用于容忍标点差异；首次需要时才构建 */
  skeleton?: NormalizedText;
}

export interface LocateMatch {
  /** 命中起点（归一化文本索引） */
  start: number;
  /** 命中终点（归一化文本索引，不含） */
  end: number;
  /** 0~1，越大越可信 */
  score: number;
  /** 是否属于"精确"档（整段一致或仅标点差异） */
  exact: boolean;
}

export interface LocateSearchResult {
  matches: LocateMatch[];
  /** 没找到时的相近段落，供面板提示"可能出自第 X 章" */
  nearMisses: LocateMatch[];
  /** 输入过短（< 6 字），只返回全部精确命中，提示用户加长片段 */
  short: boolean;
}

export interface LocateSearchOptions {
  /** 最终保留条数，默认 5 */
  limit?: number;
  /** 限定搜索区间（归一化索引），用于"本章"范围 */
  window?: { start: number; end: number };
  /** 精确轮召回上限，默认 200 */
  maxExact?: number;
  /** 分片轮召回上限，默认 100 */
  maxFragment?: number;
  /** 短输入返回上限，默认 50 */
  shortLimit?: number;
  /** 近似候选保留条数，默认 3 */
  nearMissLimit?: number;
}

export interface Excerpt {
  text: string;
  /** excerpt 内命中区间的起止，供 UI 加粗 */
  matchStart: number;
  matchEnd: number;
}

export type LocateIntent =
  | { kind: 'text'; query: string }
  | { kind: 'percent'; percent: number; raw: string }
  | { kind: 'chapter'; index: number; raw: string }
  | { kind: 'page'; page: number; raw: string };

// ---------- 归一化 ----------

const ZERO_WIDTH = /[\u200b-\u200d\ufeff]/;
const SPACE = /[\s\u00a0\u3000]/;
const HYPHEN = /[-\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/;
const QUOTE_MAP: Record<string, string> = {
  '\u201c': '"',
  '\u201d': '"',
  '\u2018': '"',
  '\u2019': '"',
  '\u300c': '"',
  '\u300d': '"',
  '\u300e': '"',
  '\u300f': '"',
  '\u00ab': '"',
  '\u00bb': '"',
};

const SKELETON_CHAR = /[\p{L}\p{N}]/u;

/** NFKC 不覆盖的中日文标点，一并归一到 ASCII 等价物（其余全角标点由 NFKC 处理）。 */
const PUNCT_MAP: Record<string, string> = {
  '\u3002': '.',
  '\u3001': ',',
};

function isHyphen(value: string): boolean {
  return HYPHEN.test(value);
}

function isSpace(value: string): boolean {
  return SPACE.test(value);
}

function isSkeletonChar(value: string): boolean {
  return SKELETON_CHAR.test(value);
}

function isLineBreakAt(raw: string, index: number): boolean {
  const char = raw[index];
  return char === '\n' || char === '\r';
}

function skipLineBreak(raw: string, index: number): number {
  if (raw[index] === '\r' && raw[index + 1] === '\n') return index + 2;
  return index + 1;
}

/**
 * 归一化并保留回指原文的索引映射。
 *
 * 规则顺序：删零宽字符 → `-\n` 断词连字符删除 → 空白折叠为单个空格 →
 * NFKC（全角字母数字、兼容字符）→ 引号/破折号/省略号归一到 ASCII 等价物 →
 * 繁简/异体字映射（OpenCC TSCharacters，1:1 码点，保留回指）。
 * `skeleton` 打开时再去掉标点、空白并小写，只保留文字与数字。
 */
export function normalizeWithMap(raw: string): NormalizedText {
  return buildNormalized(raw, false);
}

/** 骨架归一化：去掉标点与空白，用于容忍中英标点混用与空格差异。 */
export function skeletonWithMap(raw: string): NormalizedText {
  return buildNormalized(raw, true);
}

function buildNormalized(raw: string, skeleton: boolean): NormalizedText {
  const chunks: string[] = [];
  let buffer = '';
  let map = new Uint32Array(Math.max(64, Math.ceil(raw.length / 2)));
  let size = 0;
  let last = '';

  const emit = (value: string, index: number) => {
    const char = skeleton ? value.toLowerCase() : value;
    if (skeleton && !isSkeletonChar(char)) return;
    // 空白、重复的省略号与破折号折叠，保证两边按同一规则归一后可直接比较。
    if (char === ' ' && last === ' ') return;
    if ((char === '.' || char === '-') && last === char) return;
    // 按 UTF-16 码元逐个入表，保证 map 与归一化串的下标一一对应（含代理对）。
    for (let unit = 0; unit < char.length; unit += 1) {
      if (size >= map.length) {
        const grown = new Uint32Array(map.length * 2);
        grown.set(map);
        map = grown;
      }
      map[size] = index;
      size += 1;
      buffer += char[unit];
    }
    if (buffer.length >= 8192) {
      chunks.push(buffer);
      buffer = '';
    }
    last = char;
  };

  let index = 0;
  while (index < raw.length) {
    const code = raw.codePointAt(index);
    if (code === undefined) break;
    const char = String.fromCodePoint(code);
    const width = char.length;

    if (ZERO_WIDTH.test(char)) {
      index += width;
      continue;
    }
    // `-\n` 形式的断词连字符连同换行一起删掉，不产生空格。
    if (isHyphen(char) && isLineBreakAt(raw, index + width)) {
      index = skipLineBreak(raw, index + width);
      continue;
    }
    if (isSpace(char)) {
      emit(' ', index);
      index += width;
      continue;
    }

    for (const unit of char.normalize('NFKC')) {
      const punctuation = PUNCT_MAP[unit];
      const quote = QUOTE_MAP[unit];
      if (punctuation !== undefined) emit(punctuation, index);
      else if (quote !== undefined) emit(quote, index);
      else if (isHyphen(unit)) emit('-', index);
      else if (unit === '\u2026') emit('.', index);
      else emit(simplifyHanChar(unit), index);
    }
    index += width;
  }

  chunks.push(buffer);
  return { text: chunks.join(''), map: map.subarray(0, size) };
}

function trimNormalized(value: NormalizedText): NormalizedText {
  let start = 0;
  let end = value.text.length;
  while (start < end && value.text[start] === ' ') start += 1;
  while (end > start && value.text[end - 1] === ' ') end -= 1;
  if (start === 0 && end === value.text.length) return value;
  return { text: value.text.slice(start, end), map: value.map.slice(start, end) };
}

/** 把归一化索引换算回原文索引；越界时回落到末尾。 */
export function rawIndexAt(normalized: NormalizedText, index: number): number {
  if (!normalized.map.length) return 0;
  const clamped = Math.min(normalized.map.length - 1, Math.max(0, index));
  return normalized.map[clamped];
}

/**
 * 把原文索引换算回归一化索引：返回第一个回指位置 ≥ rawIndex 的下标。
 * 可能返回 map.length（表示落在文本末尾之后），便于拼出「本章区间」这类左闭右开窗口。
 */
export function normIndexOf(normalized: NormalizedText, rawIndex: number): number {
  const map = normalized.map;
  let low = 0;
  let high = map.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (map[mid] < rawIndex) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** 把归一化区间换算成原文区间（左闭右开）。 */
export function rawSpan(
  raw: string,
  normalized: NormalizedText,
  start: number,
  end: number,
): { start: number; end: number } {
  const from = rawIndexAt(normalized, start);
  const lastIndex = Math.max(start, end - 1);
  const to = Math.min(raw.length, rawIndexAt(normalized, lastIndex) + 1);
  return { start: from, end: Math.max(from, to) };
}

// ---------- 索引 ----------

/** 预先归一化整本书，供多次定位复用；TXT/MD 与 EPUB/PDF 的分段文本都用它。骨架索引首次需要时才构建。 */
export function createTextIndex(raw: string): TextIndex {
  return { raw, norm: normalizeWithMap(raw) };
}

function skeletonOf(index: TextIndex): NormalizedText {
  index.skeleton ??= skeletonWithMap(index.raw);
  return index.skeleton;
}

// ---------- 分片 ----------

const SENTENCE_BREAK = /[。！？!?；;\n\r]/;

/** 按句切分，返回长度 ≥ minLength 的片段及其在输入中的起点。 */
export function splitSentences(text: string, minLength = 10): Array<{ text: string; offset: number }> {
  const out: Array<{ text: string; offset: number }> = [];
  let start = 0;
  const push = (from: number, to: number) => {
    let left = from;
    let right = to;
    while (left < right && text[left] === ' ') left += 1;
    while (right > left && text[right - 1] === ' ') right -= 1;
    if (right - left >= minLength) out.push({ text: text.slice(left, right), offset: left });
  };
  for (let index = 0; index < text.length; index += 1) {
    if (!SENTENCE_BREAK.test(text[index])) continue;
    push(start, index);
    start = index + 1;
  }
  push(start, text.length);
  return out;
}

// ---------- LCS ----------

/** 最长公共子序列长度；两串都做过度量，尽量避免超长输入。 */
export function lcsLength(left: string, right: string): number {
  return lcsSpan(left, right).length;
}

/** 返回 LCS 长度与匹配区间在 right 中的首尾索引。 */
function lcsSpan(left: string, right: string): { length: number; first: number; last: number } {
  const rows = left.length;
  const cols = right.length;
  if (!rows || !cols) return { length: 0, first: 0, last: -1 };
  const width = cols + 1;
  const table = new Uint32Array((rows + 1) * width);
  for (let i = 1; i <= rows; i += 1) {
    const code = left.charCodeAt(i - 1);
    for (let j = 1; j <= cols; j += 1) {
      table[i * width + j] =
        code === right.charCodeAt(j - 1)
          ? table[(i - 1) * width + j - 1] + 1
          : Math.max(table[(i - 1) * width + j], table[i * width + j - 1]);
    }
  }
  let i = rows;
  let j = cols;
  let first = -1;
  let last = -1;
  let length = 0;
  while (i > 0 && j > 0) {
    if (left.charCodeAt(i - 1) === right.charCodeAt(j - 1)) {
      if (last < 0) last = j - 1;
      first = j - 1;
      length += 1;
      i -= 1;
      j -= 1;
      continue;
    }
    if (table[(i - 1) * width + j] >= table[i * width + j - 1]) i -= 1;
    else j -= 1;
  }
  return { length, first, last };
}

// ---------- 匹配 ----------

const SHORT_QUERY = 6;
const MIN_FRAGMENT = 10;
const APPROXIMATE_FLOOR = 0.6;
const NEAR_MISS_FLOOR = 0.25;
const APPROXIMATE_CONTEXT = 300;
const LCS_LIMIT = 600;

function findAll(haystack: string, needle: string, limit: number): number[] {
  const found: number[] = [];
  if (!needle || !haystack || limit <= 0) return found;
  let at = haystack.indexOf(needle);
  while (at >= 0 && found.length < limit) {
    found.push(at);
    at = haystack.indexOf(needle, at + Math.max(1, needle.length));
  }
  return found;
}

function withinWindow(match: LocateMatch, window: LocateSearchOptions['window']): boolean {
  if (!window) return true;
  return match.start >= window.start && match.start < window.end;
}

function dedupe(matches: LocateMatch[], tolerance = 8): LocateMatch[] {
  const sorted = [...matches].sort((a, b) => b.score - a.score || a.start - b.start);
  const kept: LocateMatch[] = [];
  for (const match of sorted) {
    if (kept.some((item) => Math.abs(item.start - match.start) <= tolerance)) continue;
    kept.push(match);
  }
  return kept;
}

/**
 * 在索引上定位查询文本。
 *
 * 三轮由严到宽：整段归一化精确 → 骨架精确（仅标点/空白差异）→ 按句分片精确（≥0.5 片段命中）→
 * 命中点 ±300 字窗口做 LCS 近似（覆盖率 ≥0.6）。分数与精确标记用于面板排序和「精确/近似」标注。
 */
export function searchIndex(index: TextIndex, query: string, options: LocateSearchOptions = {}): LocateSearchResult {
  const limit = options.limit ?? 5;
  const maxExact = options.maxExact ?? 200;
  const maxFragment = options.maxFragment ?? 100;
  const shortLimit = options.shortLimit ?? 50;
  const nearMissLimit = options.nearMissLimit ?? 3;

  const normalizedQuery = trimNormalized(normalizeWithMap(query));
  if (!normalizedQuery.text.trim()) return { matches: [], nearMisses: [], short: false };

  const text = index.norm.text;
  const isShort = normalizedQuery.text.replace(/\s/g, '').length < SHORT_QUERY;
  const needle = normalizedQuery.text;

  // 1 轮：整段精确
  const exactHits = findAll(text, needle, isShort ? shortLimit : maxExact).map<LocateMatch>((start) => ({
    start,
    end: start + needle.length,
    score: 1,
    exact: true,
  }));
  if (isShort) {
    const shortMatches = exactHits.filter((match) => withinWindow(match, options.window)).slice(0, shortLimit);
    return { matches: shortMatches, nearMisses: [], short: true };
  }
  if (exactHits.length) {
    return {
      matches: exactHits.filter((match) => withinWindow(match, options.window)).slice(0, limit),
      nearMisses: [],
      short: false,
    };
  }

  // 1.5 轮：骨架精确（标点、空白、全半角差异）
  const skeletonQuery = trimNormalized(skeletonWithMap(query));
  if (skeletonQuery.text.length >= SHORT_QUERY) {
    const skeleton = skeletonOf(index);
    const skeletonMatches = findAll(skeleton.text, skeletonQuery.text, maxExact)
      .map<LocateMatch>((position) => {
        const start = skeletonToNorm(index.norm, skeleton, position);
        const last = skeletonToNorm(index.norm, skeleton, position + skeletonQuery.text.length - 1);
        return { start, end: Math.max(start + 1, last + 1), score: 0.95, exact: true };
      })
      .filter((match) => withinWindow(match, options.window));
    if (skeletonMatches.length) {
      return { matches: skeletonMatches.slice(0, limit), nearMisses: [], short: false };
    }
  }

  // 2 轮：按句分片，用"片段命中 → 反推整段起点"聚类
  const fragments = splitSentences(needle, MIN_FRAGMENT);
  const seeds: number[] = [];
  const clusters = new Map<number, { implied: number[]; fragments: Set<number> }>();
  if (fragments.length) {
    const perFragment = Math.max(6, Math.floor(maxFragment / fragments.length));
    fragments.forEach((fragment, fragmentIndex) => {
      for (const position of findAll(text, fragment.text, perFragment)) {
        seeds.push(position);
        const implied = position - fragment.offset;
        if (implied < 0) continue;
        const key = Math.round(implied / 4);
        const cluster = clusters.get(key) ?? { implied: [], fragments: new Set<number>() };
        cluster.implied.push(implied);
        cluster.fragments.add(fragmentIndex);
        clusters.set(key, cluster);
      }
    });
  }

  if (clusters.size) {
    const matches: LocateMatch[] = [];
    for (const cluster of clusters.values()) {
      const ratio = cluster.fragments.size / Math.max(1, fragments.length);
      if (ratio < 0.5) continue;
      const implied = [...cluster.implied].sort((a, b) => a - b);
      const start = implied[Math.floor(implied.length / 2)];
      matches.push({
        start,
        end: Math.min(text.length, start + needle.length),
        score: Math.min(0.92, 0.5 + ratio * 0.4),
        exact: false,
      });
    }
    const kept = dedupe(matches).filter((match) => withinWindow(match, options.window));
    if (kept.length) return { matches: kept.slice(0, limit), nearMisses: [], short: false };
  }

  // 3 轮：命中点 ±300 字窗口做 LCS 覆盖率
  if (!seeds.length) {
    // 完全没有片段命中：用输入的头/中/尾 8 字各取一个锚点，仍找不到就判定无结果。
    const probes = [0, Math.floor(needle.length / 3), Math.floor((needle.length * 2) / 3)];
    for (const probe of probes) {
      const slice = needle.slice(probe, probe + 8);
      if (slice.length < SHORT_QUERY) continue;
      seeds.push(...findAll(text, slice, 3));
    }
  }

  const snippet = needle.slice(0, LCS_LIMIT);
  const approximate: LocateMatch[] = [];
  const seen = new Set<number>();
  for (const seed of seeds) {
    const bucket = Math.floor(seed / APPROXIMATE_CONTEXT);
    if (seen.has(bucket)) continue;
    seen.add(bucket);
    const from = Math.max(0, seed - APPROXIMATE_CONTEXT);
    const to = Math.min(text.length, seed + snippet.length + APPROXIMATE_CONTEXT);
    const span = lcsSpan(snippet, text.slice(from, to));
    if (!span.length || span.last < 0) continue;
    const coverage = span.length / Math.max(1, snippet.length);
    if (coverage < NEAR_MISS_FLOOR) continue;
    approximate.push({
      start: from + Math.max(0, span.first),
      end: from + span.last + 1,
      score: Math.min(0.9, coverage * 0.9),
      exact: false,
    });
  }

  const ranked = dedupe(approximate, 30).filter((match) => withinWindow(match, options.window));
  // score = min(0.9, coverage * 0.9)，因此 score ≥ 0.54 等价于覆盖率 ≥ 0.6。
  const floor = APPROXIMATE_FLOOR * 0.9;
  return {
    matches: ranked.filter((match) => match.score >= floor).slice(0, limit),
    nearMisses: ranked.filter((match) => match.score < floor).slice(0, nearMissLimit),
    short: false,
  };
}

/** 骨架索引换算回归一化索引：骨架字符是归一化文本的子序列，按原文索引二分对齐。 */
function skeletonToNorm(
  norm: NormalizedText,
  skeleton: NormalizedText,
  skeletonIndex: number,
): number {
  const rawIndex = rawIndexAt(skeleton, skeletonIndex);
  return Math.min(Math.max(0, norm.map.length - 1), normIndexOf(norm, rawIndex));
}

// ---------- 展示 ----------

/** 取命中前后各 radius 字的上下文；空白折叠为单空格，并给出命中部分在 excerpt 内的区间。 */
export function excerptAround(raw: string, start: number, end: number, radius = 24): Excerpt {
  const from = Math.max(0, Math.min(raw.length, start));
  const to = Math.max(from, Math.min(raw.length, end));
  const before = raw.slice(Math.max(0, from - radius), from).replace(/\s+/g, ' ');
  const match = raw.slice(from, to).replace(/\s+/g, ' ');
  const after = raw.slice(to, Math.min(raw.length, to + radius)).replace(/\s+/g, ' ');
  const text = `${before}${match}${after}`;
  return { text, matchStart: before.length, matchEnd: before.length + match.length };
}

// ---------- 输入解析 ----------

const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 解析「十二」「二十三」「一百零八」这类中文数字；失败返回 null。 */
export function chineseNumber(text: string): number | null {
  if (!text) return null;
  let section = 0;
  let current = 0;
  for (const char of text) {
    const digit = CHINESE_DIGITS[char];
    if (digit !== undefined) {
      current = digit;
      continue;
    }
    const unit = char === '十' ? 10 : char === '百' ? 100 : char === '千' ? 1000 : 0;
    if (!unit) return null;
    section += (current || 1) * unit;
    current = 0;
  }
  return section + current;
}

/**
 * 解析定位输入：纯数字或 `42%` → 百分比；`第12章`/`第十二章`/`ch.3` → 章节；
 * `p.120`/`第120页` → 页码；其余按文本匹配。
 */
export function parseLocateInput(raw: string): LocateIntent {
  const value = raw.trim();
  if (!value) return { kind: 'text', query: '' };

  const percentMatch = /^(\d{1,3}(?:\.\d+)?)\s*[%％]$/.exec(value);
  if (percentMatch) {
    const percent = Number(percentMatch[1]);
    if (Number.isFinite(percent) && percent >= 0 && percent <= 100) {
      return { kind: 'percent', percent: percent / 100, raw: value };
    }
  }

  const bareNumber = /^(\d{1,3}(?:\.\d+)?)$/.exec(value);
  if (bareNumber) {
    const percent = Number(bareNumber[1]);
    if (Number.isFinite(percent) && percent <= 100) return { kind: 'percent', percent: percent / 100, raw: value };
    return { kind: 'text', query: value };
  }

  const pageMatch =
    /^(?:p|pg|page)\.?\s*(\d{1,5})$/i.exec(value) ?? /^第\s*(\d{1,5})\s*页$/.exec(value);
  if (pageMatch) {
    const page = Number(pageMatch[1]);
    if (Number.isFinite(page) && page > 0) return { kind: 'page', page, raw: value };
  }

  const chapterMatch =
    /^第\s*([0-9一二三四五六七八九十百千两零〇]+)\s*[章节回卷篇]$/.exec(value) ??
    /^(?:ch|chap|chapter)\.?\s*(\d{1,4})$/i.exec(value);
  if (chapterMatch) {
    const token = chapterMatch[1];
    const index = /^\d+$/.test(token) ? Number(token) : chineseNumber(token);
    if (index !== null && Number.isFinite(index) && index > 0) {
      return { kind: 'chapter', index, raw: value };
    }
  }

  return { kind: 'text', query: value };
}

/**
 * 判断剪贴板内容是否「像正文」，供面板打开时自动填入；只是启发式，宁可少填不误填。
 * 过滤链接、代码/JSON、HTML、纯数字与过短的单个词。
 */
export function looksLikeProse(raw: string): boolean {
  const text = raw.replace(/[\u200b-\u200d\ufeff]/g, '').trim();
  if (text.length < 8 || text.length > 8000) return false;
  if (/^[[{].*[\]}]$/s.test(text)) return false;
  if (/^https?:\/\/\S+$/i.test(text)) return false;
  if (/<\/?[a-z][^>]*>/i.test(text)) return false;
  const compact = text.replace(/\s+/g, '');
  if (!compact) return false;
  let letters = 0;
  let cjk = 0;
  for (const ch of compact) {
    if (/[A-Za-z]/.test(ch)) {
      letters += 1;
    } else if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch)) {
      letters += 1;
      cjk += 1;
    }
  }
  if (letters / compact.length < 0.5) return false;
  // 至少要像「一段话」：有空白分隔，或有足够的连续汉字。
  if (!/\s/.test(text) && cjk < 8) return false;
  return true;
}

/**
 * 解析 AI 返回的检索关键词：兼容 JSON 数组、每行一个、顿号/逗号分隔、带编号或引号。
 * 纯函数，便于回归脚本断言；最多保留 max 个（默认 5），去重并过滤过短/过长项。
 */
export function parseLocateKeywords(raw: string, max = 5): string[] {
  const out: string[] = [];
  const push = (value: string) => {
    const cleaned = value
      .replace(/^\s*(?:[-*•]|\d+\s*[.、)）]|[一二三四五六七八九十]+\s*[、.])\s*/, '')
      .replace(/^关键词\s*[:：]\s*/, '')
      .replace(/^["'`“”‘’「『《【[(（]+|["'`“”‘’」』》】\])）]+$/g, '')
      .replace(/[，。；;,.\s]+$/g, '')
      .trim();
    if (cleaned.length < 2 || cleaned.length > 40) return;
    if (out.some((item) => item === cleaned)) return;
    if (out.length < max) out.push(cleaned);
  };
  const text = raw.trim();
  if (!text) return out;
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) if (typeof item === 'string') push(item);
        if (out.length) return out;
      }
    } catch {
      /* 不是合法 JSON，按普通文本继续解析 */
    }
  }
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length <= 1) {
    for (const part of text.split(/[、，,;；|]/)) push(part);
  } else {
    for (const line of lines) push(line);
  }
  return out;
}