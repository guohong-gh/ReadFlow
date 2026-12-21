import { nextTick, type Ref, type ShallowRef } from 'vue';
import type {
  Annotation,
  Book,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';
import type { ReaderEngine, ReaderFlow } from '@/engines/reader';
import { openEpub } from '@/engines/epub';
import { openPdf } from '@/engines/pdf';
import { openMarkdown, openTxt } from '@/engines/text';
import { getBook } from '@/database/repositories/books';
import { markBookOpened, loadReadingProgress } from '@/services/readingService';
import { loadAnnotations } from '@/services/annotationService';
import { readBookBytes, readBookText, type TextContent } from '@/services/bookFiles';
import { textCacheKey } from '@/services/textCache';
import { useLibraryStore } from '@/stores/library';
import { logError } from '@/services/logger';
import { readPathOf } from '@/utils/bookPath';
import { errorMessage } from '@/utils/error';

export interface ReaderError {
  type: 'missing' | 'format' | 'read';
  title: string;
  message: string;
  /** 原始错误文本，用于诊断信息复制 */
  raw: string;
}

interface ReaderEngineOptions {
  bookId: () => string;
  book: Ref<Book | null>;
  viewer: Ref<HTMLElement | null>;
  engine: ShallowRef<ReaderEngine | null>;
  loading: Ref<boolean>;
  engineReady: Ref<boolean>;
  error: Ref<ReaderError | null>;
  toc: Ref<ReaderTocItem[]>;
  location: Ref<ReaderLocation | null>;
  pdfScanned: Ref<boolean>;
  selection: Ref<ReaderSelection | null>;
  pdfZoom: () => number;
  readerStyle: () => ReaderStyle;
  flowMode: () => ReaderFlow;
  readReaderSettings: () => Promise<void>;
  resetProgress: () => void;
  scheduleSave: (next: ReaderLocation) => void;
  resetAnnotations: () => void;
  setAnnotations: (next: Annotation[]) => void;
  applyAnnotations: () => void;
  openAnnotationById: (id: string) => void;
  handleHover: (next: ReaderAnnotationHover | null) => void;
  handleKey: (event: KeyboardEvent) => void;
  applyNoteTarget: (engine: ReaderEngine) => Promise<void>;
}

/** 阅读器加载与引擎生命周期：格式分发、订阅、重排与销毁。 */
export function useReaderEngine(options: ReaderEngineOptions) {
  const library = useLibraryStore();
  const previousTitle = document.title;
  let unsubscribeLocation: (() => void) | null = null;
  let unsubscribeKey: (() => void) | null = null;
  let unsubscribeSelection: (() => void) | null = null;
  let unsubscribeAnnotation: (() => void) | null = null;
  let unsubscribeHover: (() => void) | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let resizeFrame = 0;
  let unmounted = false;

  function errorOf(err: unknown): ReaderError {
    const code = (err as { code?: string } | null)?.code;
    const message = errorMessage(err);
    if (code === 'FILE_MISSING' || /不存在|missing/i.test(message)) {
      return {
        type: 'missing',
        title: '文件缺失',
        message: '原始电子书文件已被移动或删除，请重新定位文件、重新导入，或返回书架。',
        raw: `${code ?? ''} ${message}`.trim(),
      };
    }
    if (code === 'UNSUPPORTED_FORMAT') {
      return {
        type: 'format',
        title: '格式不支持',
        message: '当前仅接入 EPUB、PDF、TXT 和 Markdown 阅读器，其他格式会在后续阶段开放。',
        raw: `${code ?? ''} ${message}`.trim(),
      };
    }
    const formatLabel = options.book.value
      ? { epub: 'EPUB', pdf: 'PDF', txt: 'TXT', markdown: 'Markdown' }[options.book.value.format]
      : '电子书';
    return {
      type: 'read',
      title: '无法打开这本书',
      message: `读取失败。请确认文件完整且为有效 ${formatLabel}，或重试。${message}`,
      raw: `${code ?? ''} ${message}`.trim(),
    };
  }

  function handleLocation(next: ReaderLocation) {
    options.location.value = next;
    options.scheduleSave(next);
  }

  function handleSelection(next: ReaderSelection | null) {
    options.selection.value = next;
  }

  function attachResize() {
    resizeObserver?.disconnect();
    if (!options.viewer.value) return;
    resizeObserver = new ResizeObserver(() => {
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        const engine = options.engine.value;
        if (!engine || !options.viewer.value) return;
        engine.resize(options.viewer.value.clientWidth, options.viewer.value.clientHeight);
      });
    });
    resizeObserver.observe(options.viewer.value);
  }

  async function loadReader() {
    options.loading.value = true;
    options.error.value = null;
    options.engineReady.value = false;
    options.pdfScanned.value = false;
    options.location.value = null;
    options.toc.value = [];
    options.resetAnnotations();
    options.selection.value = null;
    options.resetProgress();

    try {
      const record = await getBook(options.bookId());
      if (!record) throw { code: 'BOOK_NOT_FOUND', message: '书籍记录不存在' };
      options.book.value = record;
      document.title = `${record.title} · ReadFlow`;

      if (
        record.format !== 'epub' &&
        record.format !== 'pdf' &&
        record.format !== 'txt' &&
        record.format !== 'markdown'
      ) {
        throw { code: 'UNSUPPORTED_FORMAT', message: '暂不支持该格式' };
      }
      if (record.missing) {
        throw { code: 'FILE_MISSING', message: '文件缺失' };
      }

      const progressPromise = loadReadingProgress(record.id);
      const annotationsPromise = loadAnnotations(record.id);
      const contentPromise: Promise<ArrayBuffer | TextContent | null> =
        record.format === 'txt' || record.format === 'markdown'
          ? readBookText(readPathOf(record))
          : record.format === 'pdf'
            ? Promise.resolve(null)
            : readBookBytes(readPathOf(record));
      await options.readReaderSettings();
      const [content, progress, savedAnnotations] = await Promise.all([
        contentPromise,
        progressPromise,
        annotationsPromise,
      ]);

      await nextTick();
      if (!options.viewer.value) throw new Error('阅读区域尚未就绪');

      let openedReader: Awaited<ReturnType<typeof openEpub>>;
      // 文本定位缓存键：格式+版本+书 id+内容哈希前缀，与跨书定位共用同一规则。
      const cacheKey = textCacheKey(record.format, record.id, record.contentHash);
      if (record.format === 'pdf') {
        openedReader = await openPdf({
          path: readPathOf(record),
          container: options.viewer.value,
          initialLocator: progress?.locator ?? null,
          initialZoom: options.pdfZoom(),
          cacheKey,
        });
      } else if (record.format === 'epub') {
        openedReader = await openEpub({
          data: content as ArrayBuffer,
          container: options.viewer.value,
          style: options.readerStyle(),
          initialLocator: progress?.locator ?? null,
          flow: options.flowMode(),
          cacheKey,
        });
      } else {
        const text = (content as TextContent).text;
        openedReader =
          record.format === 'markdown'
            ? await openMarkdown({
                text,
                container: options.viewer.value,
                style: options.readerStyle(),
                initialLocator: progress?.locator ?? null,
              })
            : await openTxt({
                text,
                container: options.viewer.value,
                style: options.readerStyle(),
                initialLocator: progress?.locator ?? null,
              });
      }
      if (unmounted) {
        await openedReader.engine.destroy();
        return;
      }

      const engine = openedReader.engine;
      options.engine.value = engine;
      options.toc.value = engine.toc;
      options.setAnnotations(savedAnnotations);
      unsubscribeLocation = engine.onLocation(handleLocation);
      unsubscribeKey = engine.onKey(options.handleKey);
      unsubscribeSelection = engine.onSelection?.(handleSelection) ?? null;
      unsubscribeAnnotation = engine.onAnnotationClick?.(options.openAnnotationById) ?? null;
      unsubscribeHover = engine.onAnnotationHover?.(options.handleHover) ?? null;
      await openedReader.render();
      if (unmounted) return;

      // 只有真正渲染成功才标记为“在读”，避免打开失败的书被误记为已读。
      const opened = await markBookOpened(record);
      if (unmounted) return;
      options.book.value = opened;
      library.updateLocal(opened.id, {
        status: opened.status,
        lastOpenedAt: opened.lastOpenedAt,
        updatedAt: opened.updatedAt,
      });
      options.applyAnnotations();
      options.engineReady.value = true;
      options.loading.value = false;
      if (record.format === 'pdf' && engine.hasText) {
        const inspectText = engine.hasText.bind(engine);
        void inspectText()
          .then((hasText) => {
            if (options.engine.value === engine) options.pdfScanned.value = !hasText;
          })
          .catch(() => {
            /* 文本层探测失败时不误报扫描版。 */
          });
      }
      attachResize();
      await nextTick();
      if (options.viewer.value) engine.resize(options.viewer.value.clientWidth, options.viewer.value.clientHeight);
      await options.applyNoteTarget(engine);
    } catch (err) {
      if (unmounted) return;
      options.loading.value = false;
      const readerError = errorOf(err);
      options.error.value = readerError;
      logError('reader', readerError.message, {
        bookId: options.bookId(),
        title: readerError.title,
      });
    }
  }

  function destroy() {
    unmounted = true;
    document.title = previousTitle;
    resizeObserver?.disconnect();
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    unsubscribeLocation?.();
    unsubscribeKey?.();
    unsubscribeSelection?.();
    unsubscribeAnnotation?.();
    unsubscribeHover?.();
    unsubscribeLocation = null;
    unsubscribeKey = null;
    unsubscribeSelection = null;
    unsubscribeAnnotation = null;
    unsubscribeHover = null;
    if (options.engine.value) {
      void options.engine.value.destroy();
      options.engine.value = null;
    }
  }

  return { loadReader, destroy };
}