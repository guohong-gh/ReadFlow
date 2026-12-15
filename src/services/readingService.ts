import { getBook, updateBook } from '@/database/repositories/books';
import { getReadingProgress, saveReadingProgress } from '@/database/repositories/reading';
import type { Book, Locator, ReadingProgress } from '@/types';

export async function markBookOpened(book: Book): Promise<Book> {
  const now = new Date().toISOString();
  const patch = book.status === 'unread'
    ? { status: 'reading' as const, lastOpenedAt: now, updatedAt: now }
    : { lastOpenedAt: now, updatedAt: now };
  await updateBook(book.id, patch);
  const updated = await getBook(book.id);
  if (!updated) throw { code: 'BOOK_NOT_FOUND', message: '书籍记录不存在' };
  return updated;
}

export function loadReadingProgress(bookId: string): Promise<ReadingProgress | null> {
  return getReadingProgress(bookId);
}

export async function persistReadingPosition(
  bookId: string,
  locator: Locator,
  chapterTitle: string | null,
  percent: number,
): Promise<void> {
  const now = new Date().toISOString();
  await saveReadingProgress({
    bookId,
    locator,
    chapterTitle,
    percent: Math.min(1, Math.max(0, percent)),
    updatedAt: now,
  });
}
