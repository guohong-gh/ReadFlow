/**
 * 全书问答语料加载与缓存：优先读 textcache 里的 qa 索引，未命中时整书抽取 → 分块 → 建索引并落盘。
 *
 * 索引构建可能较慢（EPUB/PDF 抽取），通过 onProgress/onDetail 汇报进度，并响应取消信号；
 * 缓存写入失败只影响下次打开速度，不阻塞本次问答（内存语料照常返回）。
 */
import type { Book } from '@/types';
import { extractBookPlainDoc } from '../bookPlainDoc.ts';
import { deleteTextCache, textCacheKey } from '../textCache.ts';
import { chunkBookPlainDoc } from './chunker.ts';
import { deleteQaIndex, loadQaIndex, saveQaIndex } from './indexCache.ts';
import { buildLexicalIndex } from './lexicalIndex.ts';
import type { QaCorpus } from './retriever.ts';

export interface EnsureQaCorpusOptions {
  signal?: { aborted: boolean };
  onProgress?: (done: number, total: number) => void;
  onDetail?: (label: string) => void;
}

const MAX_MEMORY_CORPORA = 4;
const memoryCorpora = new Map<string, QaCorpus>();

function cacheBookOf(book: Pick<Book, 'id' | 'format' | 'contentHash'>) {
  return { id: book.id, format: book.format, contentHash: book.contentHash ?? null };
}

function memoryKeyOf(book: Pick<Book, 'id' | 'contentHash'>): string {
  return `${book.id}:${book.contentHash ?? ''}`;
}

function rememberCorpus(book: Pick<Book, 'id' | 'contentHash'>, corpus: QaCorpus): void {
  const key = memoryKeyOf(book);
  if (memoryCorpora.has(key)) memoryCorpora.delete(key);
  memoryCorpora.set(key, corpus);
  while (memoryCorpora.size > MAX_MEMORY_CORPORA) {
    const oldest = memoryCorpora.keys().next().value;
    if (!oldest) break;
    memoryCorpora.delete(oldest);
  }
}

/** 清理内存语料缓存（不传 bookId 则全部清理）。 */
export function clearQaCorpusMemory(bookId?: string): void {
  if (!bookId) {
    memoryCorpora.clear();
    return;
  }
  for (const key of Array.from(memoryCorpora.keys())) {
    if (key.startsWith(`${bookId}:`)) memoryCorpora.delete(key);
  }
}

/** 读取或构建整本书的问答语料（分块 + 倒排索引），带内存 LRU 与 textcache 落盘复用。 */
export async function ensureQaCorpus(book: Book, options: EnsureQaCorpusOptions = {}): Promise<QaCorpus> {
  const memKey = memoryKeyOf(book);
  const cachedMemory = memoryCorpora.get(memKey);
  if (cachedMemory) {
    memoryCorpora.delete(memKey);
    memoryCorpora.set(memKey, cachedMemory);
    return cachedMemory;
  }
  if (options.signal?.aborted) throw { code: 'QA_ABORTED', message: '已取消' };

  const cacheBook = cacheBookOf(book);
  const cachedDisk = await loadQaIndex(cacheBook);
  if (options.signal?.aborted) throw { code: 'QA_ABORTED', message: '已取消' };
  if (cachedDisk) {
    const corpus: QaCorpus = { chunks: cachedDisk.chunks, index: cachedDisk.index };
    rememberCorpus(book, corpus);
    return corpus;
  }

  const doc = await extractBookPlainDoc(book, {
    signal: options.signal,
    onProgress: options.onProgress,
    onDetail: options.onDetail,
  });
  if (options.signal?.aborted) throw { code: 'QA_ABORTED', message: '已取消' };

  const chunks = chunkBookPlainDoc(doc);
  const index = buildLexicalIndex(chunks);
  const corpus: QaCorpus = { chunks, index };
  rememberCorpus(book, corpus);

  if (chunks.length) {
    try {
      await saveQaIndex(cacheBook, corpus);
    } catch {
      /* 落盘失败只影响下次建索引速度，本次已用内存语料 */
    }
  }
  return corpus;
}

/** 删书时清理该书的问答索引、内存语料与整书抽取缓存（全部尽力而为）。 */
export async function deleteQaCorpusCache(
  book: Pick<Book, 'id' | 'format' | 'contentHash'>,
): Promise<void> {
  clearQaCorpusMemory(book.id);
  try {
    await deleteQaIndex(cacheBookOf(book));
  } catch {
    /* 清理失败不影响删书 */
  }
  try {
    await deleteTextCache(textCacheKey(book.format, book.id, book.contentHash));
  } catch {
    /* 清理失败不影响删书 */
  }
}