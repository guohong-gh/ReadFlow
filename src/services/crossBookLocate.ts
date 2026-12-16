/**
 * 跨书定位（P2）：把书库里其他书的正文抽成纯文本，在内存里用同一套 textLocate 算法匹配。
 *
 * - 不新建索引表、不写数据库；EPUB/PDF 优先复用 textcache 落盘缓存，未命中时才抽取并回写。
 * - TXT/MD 直接读文件文本；EPUB 只读原始 XHTML 不挂渲染容器；PDF 逐页 getTextContent。
 * - 抽取结果按「书 id + 内容哈希 + 文件大小」缓存在内存（最多 6 本），避免重复解析。
 * - 全流程本地，不联网。
 */
import type { Book, BookFormat } from '@/types';
import type { LocateMatch } from '@/services/textLocate';
import { createTextIndex, excerptAround, rawSpan, searchIndex } from '@/services/textLocate';
import { readBookBytes, readBookText } from '@/services/bookFiles';
import { readPathOf } from '@/utils/bookPath';
import { errorCode, errorMessage } from '@/utils/error';
import { textCacheKey } from '@/services/textCache';
import { extractEpubBookText } from '@/engines/epub';
import { extractPdfBookText } from '@/engines/pdf';

/** 与 Rust 侧 books.rs 的上限保持一致。 */
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
const MAX_READ_BYTES = 256 * 1024 * 1024;
const MAX_PDF_BYTES = 512 * 1024 * 1024;
/** 内存里最多缓存几本书的抽取文本，超出按最久未用淘汰。 */
const MEMORY_CACHE_BOOKS = 6;

interface TextSegment {
  start: number;
  end: number;
  title: string | null;
}

interface BookPlainText {
  text: string;
  segments: TextSegment[];
}

export interface CrossBookHit {
  bookId: string;
  bookTitle: string;
  format: BookFormat;
  chapterTitle: string | null;
  percent: number | null;
  excerpt: string;
  excerptSpan?: { start: number; end: number };
  score: number;
  exact: boolean;
  nearMiss?: boolean;
  /** 原文命中起点，仅用于跨书候选去重 */
  position?: number;
}

export interface CrossBookSkipped {
  bookTitle: string;
  reason: string;
}

export interface CrossBookSearchResult {
  hits: CrossBookHit[];
  nearMisses: CrossBookHit[];
  skipped: CrossBookSkipped[];
  searchedBooks: number;
  totalBooks: number;
}

export interface CrossBookSearchOptions {
  query: string;
  /** 排除当前正在阅读的书（当前书用「全书 / 本章」即可） */
  excludeBookId?: string | null;
  limit?: number;
  nearLimit?: number;
  onProgress?: (done: number, total: number) => void;
  /** 当前正在处理的阶段说明（如「正在检索《书名》…」） */
  onStage?: (label: string) => void;
  /** 单本内部读取细节（如「正在读取《书名》 12 / 100 页」），由调用方节流展示 */
  onDetail?: (label: string) => void;
  /** 外部取消标记：切面板/关阅读页时置为 true，循环尽快退出 */
  signal?: { aborted: boolean };
}

/** 在逐本切换之间让出主线程，让取消按钮/关闭面板的点击能及时响应。 */
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

const memoryCache = new Map<string, BookPlainText>();

function cacheKeyOf(book: Book): string {
  return `${book.id}:${book.contentHash ?? ''}:${book.fileSize}`;
}

function touchCache(key: string, value: BookPlainText) {
  memoryCache.delete(key);
  memoryCache.set(key, value);
  while (memoryCache.size > MEMORY_CACHE_BOOKS) {
    const oldest = memoryCache.keys().next().value;
    if (oldest === undefined) break;
    memoryCache.delete(oldest);
  }
}

/** 超出既有文件上限时给出和阅读页/导入一致的明确提示；可检索返回 null。 */
export function crossBookLimitReason(book: Book): string | null {
  if (book.format === 'txt' || book.format === 'markdown') {
    if (book.fileSize > MAX_TEXT_BYTES) return '文本文件超过 32MB，暂不支持检索';
    return null;
  }
  if (book.format === 'epub') {
    if (book.fileSize > MAX_READ_BYTES) return 'EPUB 超过 256MB，暂不支持跨书检索';
    return null;
  }
  if (book.format === 'pdf') {
    if (book.fileSize > MAX_PDF_BYTES) return 'PDF 超过 512MB，暂不支持检索';
    if (book.fileSize > MAX_READ_BYTES) return 'PDF 超过 256MB，跨书检索暂不支持整书读取，可在书内定位';
    return null;
  }
  return '暂不支持该格式';
}

function buildSegments(
  parts: Array<{ text: string; title: string | null }>,
): BookPlainText {
  const textParts: string[] = [];
  const segments: TextSegment[] = [];
  let offset = 0;
  for (const part of parts) {
    if (!part.text.trim()) continue;
    segments.push({ start: offset, end: offset + part.text.length, title: part.title });
    textParts.push(part.text, '\n');
    offset += part.text.length + 1;
  }
  return { text: textParts.join(''), segments };
}

async function extractPlainText(
  book: Book,
  onPageProgress?: (done: number, total: number) => void,
  onDetail?: (label: string) => void,
  signal?: { aborted: boolean },
): Promise<BookPlainText> {
  const path = readPathOf(book);
  if (book.format === 'txt' || book.format === 'markdown') {
    const { text } = await readBookText(path);
    return buildSegments([{ text, title: null }]);
  }
  const cacheKey = textCacheKey(book.format, book.id, book.contentHash);
  if (book.format === 'epub') {
    const data = await readBookBytes(path);
    const sections = await extractEpubBookText(data, {
      cacheKey,
      signal,
      onProgress: (done, total) => {
        onDetail?.(`正在读取《${book.title}》 ${done} / ${total} 章`);
        onPageProgress?.(done, total);
      },
    });
    return buildSegments(sections.map((section) => ({ text: section.text, title: section.title })));
  }
  if (book.format === 'pdf') {
    const data = await readBookBytes(path);
    const pages = await extractPdfBookText(data, {
      cacheKey,
      signal,
      onProgress: (done, total) => {
        onDetail?.(`正在读取《${book.title}》 ${done} / ${total} 页`);
        onPageProgress?.(done, total);
      },
    });
    return buildSegments(pages.map((page) => ({ text: page.text, title: `第 ${page.page} 页` })));
  }
  return { text: '', segments: [] };
}

function toCrossHit(
  book: Book,
  plain: BookPlainText,
  index: ReturnType<typeof createTextIndex>,
  match: LocateMatch,
): CrossBookHit | null {
  const span = rawSpan(plain.text, index.norm, match.start, match.end);
  const excerpt = excerptAround(plain.text, span.start, span.end, 24);
  const segment = plain.segments.find((item) => span.start >= item.start && span.start < item.end) ?? null;
  const percent = plain.text.length ? Math.min(1, Math.max(0, span.start / plain.text.length)) : null;
  return {
    bookId: book.id,
    bookTitle: book.title,
    format: book.format,
    chapterTitle: segment?.title ?? null,
    percent,
    excerpt: excerpt.text,
    excerptSpan: { start: excerpt.matchStart, end: excerpt.matchEnd },
    score: match.score,
    exact: match.exact,
    position: span.start,
  };
}

// 每本书只建一次索引：跨书检索同一本里多轮匹配共享。
const indexByPlain = new WeakMap<BookPlainText, ReturnType<typeof createTextIndex>>();
function createTextIndexSafe(plain: BookPlainText): ReturnType<typeof createTextIndex> {
  let index = indexByPlain.get(plain);
  if (!index) {
    index = createTextIndex(plain.text);
    indexByPlain.set(plain, index);
  }
  return index;
}

function searchBook(book: Book, plain: BookPlainText, query: string, limit: number) {
  const index = createTextIndexSafe(plain);
  const outcome = searchIndex(index, query, { limit });
  const hits: CrossBookHit[] = [];
  for (const match of outcome.matches) {
    const hit = toCrossHit(book, plain, index, match);
    if (hit) hits.push(hit);
  }
  const nearMisses: CrossBookHit[] = [];
  for (const match of outcome.nearMisses) {
    const hit = toCrossHit(book, plain, index, match);
    if (hit) nearMisses.push({ ...hit, nearMiss: true });
  }
  return { hits, nearMisses };
}

/**
 * 在书库其他书里定位一段原文：逐本抽取/复用缓存 → 逐本匹配 → 跨书合并取 Top N。
 * 单本抽取失败只记录到 skipped，不中断其它书。
 */
export async function searchLibraryLocate(
  books: Book[],
  options: CrossBookSearchOptions,
): Promise<CrossBookSearchResult> {
  const limit = Math.max(1, Math.min(10, options.limit ?? 5));
  const nearLimit = Math.max(1, Math.min(5, options.nearLimit ?? 3));
  const excluded = options.excludeBookId ?? null;
  const candidates = books.filter((book) => book.id !== excluded && !book.missing);
  const skipped: CrossBookSkipped[] = [];
  const hits: CrossBookHit[] = [];
  const nearMisses: CrossBookHit[] = [];
  const total = candidates.length;
  let done = 0;
  let searched = 0;
  options.onProgress?.(0, total);

  for (const book of candidates) {
    if (options.signal?.aborted) break;
    const reason = crossBookLimitReason(book);
    if (reason) {
      skipped.push({ bookTitle: book.title, reason });
      done += 1;
      options.onProgress?.(done, total);
      continue;
    }
    options.onStage?.(`正在检索《${book.title}》…`);
    try {
      const key = cacheKeyOf(book);
      let plain = memoryCache.get(key);
      if (plain) {
        touchCache(key, plain);
      } else {
        plain = await extractPlainText(
          book,
          (pageDone, pageTotal) => {
            // 大 PDF/EPUB 内部进度折算进当前书的进度里，让进度条持续有变化。
            if (pageTotal > 0 && pageDone > 0 && pageDone < pageTotal) {
              options.onProgress?.(done + pageDone / pageTotal, total);
            }
          },
          (label) => options.onDetail?.(label),
          options.signal,
        );
        touchCache(key, plain);
      }
      if (options.signal?.aborted) break;
      if (!plain.text.trim()) {
        skipped.push({ bookTitle: book.title, reason: '没有可检索的文本' });
      } else {
        searched += 1;
        const found = searchBook(book, plain, options.query, limit);
        hits.push(...found.hits);
        nearMisses.push(...found.nearMisses);
      }
    } catch (err) {
      if (options.signal?.aborted || errorCode(err) === 'LOCATE_ABORTED') break;
      const reason =
        errorCode(err) === 'UNSUPPORTED_NO_TEXT_LAYER'
          ? '扫描版 PDF 没有文字层，需先 OCR 后再检索'
          : errorMessage(err, '读取或解析失败');
      skipped.push({ bookTitle: book.title, reason });
    }
    done += 1;
    options.onProgress?.(done, total);
    // 每本结束后让出一次主线程，长书库检索期间关闭/取消按钮不会卡住。
    await yieldToMain();
  }

  if (options.signal?.aborted) {
    return { hits: [], nearMisses: [], skipped, searchedBooks: searched, totalBooks: total };
  }

  const rank = (items: CrossBookHit[]) =>
    [...items]
      .sort((a, b) => b.score - a.score || (b.percent ?? 0) - (a.percent ?? 0))
      .filter((hit, index, list) => {
        // 同一本书里相隔不到 32 字的候选去重，跨书不比。
        return !list
          .slice(0, index)
          .some(
            (prev) =>
              prev.bookId === hit.bookId &&
              Math.abs((prev.position ?? 0) - (hit.position ?? 0)) < 32,
          );
      });

  const rankedHits = rank(hits).slice(0, limit);
  return {
    hits: rankedHits,
    nearMisses: rankedHits.length ? [] : rank(nearMisses).slice(0, nearLimit),
    skipped,
    searchedBooks: searched,
    totalBooks: total,
  };
}