/**
 * 全书纯文本文档（问答检索的公共输入层）。
 *
 * - 复用阅读页 / 跨书定位同一套整书抽取与 textcache 缓存：
 *   TXT/MD 直接读文本，EPUB 按脊柱逐章抽纯文本，PDF 逐页抽文本。
 * - 输出「全文 + 分段（章节/页）」，每段带 rawStart/rawEnd，供 chunker 按段切块、
 *   让块与章节/页码一一对应，不跨段。
 * - 纯装配函数 `assembleBookPlainDoc` 不依赖 Tauri/DOM，可直接被 Node 断言脚本导入；
 *   依赖应用环境的抽取函数在调用时动态导入，避免 Node 侧加载引擎模块。
 */
import type { Book, BookFormat } from '@/types';

export type PlainSegmentKind = 'text' | 'chapter' | 'page';

export interface BookPlainSegment {
  /** 段落在 doc.text 中的起点（含） */
  rawStart: number;
  /** 段落在 doc.text 中的终点（不含） */
  rawEnd: number;
  title: string | null;
  kind: PlainSegmentKind;
  /** EPUB 章节 href，用于引用定位锚点 */
  href?: string;
  /** PDF 页码（1 基） */
  page?: number;
}

export interface BookPlainDoc {
  bookId: string;
  format: BookFormat;
  /** 全文：各段正文之间以单个 '\n' 连接，与既有跨书定位的拼接口径一致 */
  text: string;
  segments: BookPlainSegment[];
}

export interface PlainDocSectionInput {
  text: string;
  title: string | null;
  kind: PlainSegmentKind;
  href?: string;
  page?: number;
}

export interface ExtractBookPlainDocOptions {
  onProgress?: (done: number, total: number) => void;
  onDetail?: (label: string) => void;
  signal?: { aborted: boolean };
}

export type BookPlainDocSource = Pick<
  Book,
  'id' | 'title' | 'format' | 'storagePath' | 'filePath' | 'contentHash'
>;

/** 把各段纯文本拼成统一文档；空段跳过，段间插入 '\n' 并记录精确偏移。 */
export function assembleBookPlainDoc(input: {
  bookId: string;
  format: BookFormat;
  sections: PlainDocSectionInput[];
}): BookPlainDoc {
  const parts: string[] = [];
  const segments: BookPlainSegment[] = [];
  let offset = 0;
  for (const section of input.sections) {
    if (!section.text.trim()) continue;
    const rawStart = offset;
    const rawEnd = offset + section.text.length;
    const segment: BookPlainSegment = {
      rawStart,
      rawEnd,
      title: section.title ?? null,
      kind: section.kind,
    };
    if (section.href) segment.href = section.href;
    if (typeof section.page === 'number') segment.page = section.page;
    segments.push(segment);
    parts.push(section.text, '\n');
    offset = rawEnd + 1;
  }
  return {
    bookId: input.bookId,
    format: input.format,
    text: parts.join(''),
    segments,
  };
}

/** 抽取整本纯文本文档；与跨书定位共用 textcache 键与抽取结果。 */
export async function extractBookPlainDoc(
  book: BookPlainDocSource,
  options: ExtractBookPlainDocOptions = {},
): Promise<BookPlainDoc> {
  const [
    { readBookBytes, readBookText },
    { readPathOf },
    { textCacheKey },
    { extractEpubBookText },
    { extractPdfBookText },
  ] = await Promise.all([
    import('@/services/bookFiles'),
    import('@/utils/bookPath'),
    import('@/services/textCache'),
    import('@/engines/epub'),
    import('@/engines/pdf'),
  ]);
  const path = readPathOf(book);

  if (book.format === 'txt' || book.format === 'markdown') {
    const { text } = await readBookText(path);
    return assembleBookPlainDoc({
      bookId: book.id,
      format: book.format,
      sections: [{ text, title: null, kind: 'text' }],
    });
  }

  const cacheKey = textCacheKey(book.format, book.id, book.contentHash);

  if (book.format === 'epub') {
    const data = await readBookBytes(path);
    const sections = await extractEpubBookText(data, {
      cacheKey,
      signal: options.signal,
      onProgress: (done, total) => {
        options.onProgress?.(done, total);
        options.onDetail?.(`正在读取《${book.title}》 ${done} / ${total} 章`);
      },
    });
    return assembleBookPlainDoc({
      bookId: book.id,
      format: book.format,
      sections: sections.map((section) => ({
        text: section.text,
        title: section.title,
        kind: 'chapter' as const,
        href: section.href,
      })),
    });
  }

  if (book.format === 'pdf') {
    const data = await readBookBytes(path);
    const pages = await extractPdfBookText(data, {
      cacheKey,
      signal: options.signal,
      onProgress: (done, total) => {
        options.onProgress?.(done, total);
        options.onDetail?.(`正在读取《${book.title}》 ${done} / ${total} 页`);
      },
    });
    return assembleBookPlainDoc({
      bookId: book.id,
      format: book.format,
      sections: pages.map((page) => ({
        text: page.text,
        title: `第 ${page.page} 页`,
        kind: 'page' as const,
        page: page.page,
      })),
    });
  }

  return assembleBookPlainDoc({ bookId: book.id, format: book.format, sections: [] });
}