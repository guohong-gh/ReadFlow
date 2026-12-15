import { useUiStore } from '@/stores/ui';
import { persistReadingPosition } from '@/services/readingService';
import { errorMessage } from '@/utils/error';
import type { Book, Locator, ReaderLocation } from '@/types';

interface ReaderProgressOptions {
  book: () => Book | null;
  bookId: () => string;
  location: () => ReaderLocation | null;
}

function locatorFor(next: ReaderLocation, format: Book['format']): Locator {
  if (format === 'pdf') {
    return {
      v: 1,
      format: 'pdf',
      page: next.page ?? 1,
      chapterTitle: next.chapterTitle ?? undefined,
      percent: next.percent,
    };
  }
  if (format === 'txt' || format === 'markdown') {
    return {
      v: 1,
      format,
      charOffset: next.charOffset ?? 0,
      chapterTitle: next.chapterTitle ?? undefined,
      percent: next.percent,
    };
  }
  return {
    v: 1,
    format: 'epub',
    anchor: next.cfi,
    href: next.href,
    chapterTitle: next.chapterTitle ?? undefined,
    percent: next.percent,
    page: next.page ?? undefined,
  };
}

/** 阅读进度节流保存：500ms 防抖、5s 心跳，页面隐藏时立即落库。 */
export function useReaderProgress(options: ReaderProgressOptions) {
  const ui = useUiStore();
  let saveTimer: number | null = null;
  let saveHeartbeat = 0;
  let saveQueue: Promise<void> = Promise.resolve();
  let pendingLocation: ReaderLocation | null = null;
  let saveWarningShown = false;

  function scheduleSave(next: ReaderLocation) {
    pendingLocation = next;
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      void flushSave();
    }, 500);
  }

  function flushSave(): Promise<void> {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    const next = pendingLocation;
    const record = options.book();
    if (!next || !record) return saveQueue;
    pendingLocation = null;
    const bookIdValue = options.bookId();
    const locator = locatorFor(next, record.format);
    const chapterTitleValue = next.chapterTitle;
    const percentValue = next.percent;
    saveQueue = saveQueue
      .catch(() => {})
      .then(async () => {
        try {
          await persistReadingPosition(bookIdValue, locator, chapterTitleValue, percentValue);
        } catch (err) {
          if (!saveWarningShown) {
            saveWarningShown = true;
            ui.toast(`阅读位置保存失败：${errorMessage(err)}`, 'error');
          }
        }
      });
    return saveQueue;
  }

  function startSaveHeartbeat() {
    stopSaveHeartbeat();
    saveHeartbeat = window.setInterval(() => {
      if (pendingLocation) void flushSave();
    }, 5000);
  }

  function stopSaveHeartbeat() {
    if (saveHeartbeat) {
      window.clearInterval(saveHeartbeat);
      saveHeartbeat = 0;
    }
  }

  function handleVisibility() {
    if (document.visibilityState === 'hidden') void flushSave();
  }

  function reset() {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    pendingLocation = null;
    saveWarningShown = false;
  }

  function dispose() {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    stopSaveHeartbeat();
  }

  function pointLocator(): Locator | null {
    const current = options.location();
    const record = options.book();
    if (!current || !record) return null;
    return locatorFor(current, record.format);
  }

  return { scheduleSave, flushSave, startSaveHeartbeat, stopSaveHeartbeat, handleVisibility, reset, dispose, pointLocator };
}