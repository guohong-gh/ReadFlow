import { getDb } from '@/database/db';
import type { Locator, ReadingProgress } from '@/types';

interface ProgressRow {
  bookId: string;
  locatorJson: string;
  chapterTitle: string | null;
  percent: number;
  updatedAt: string;
}

export function parseLocator(raw: string): Locator | null {
  try {
    const value = JSON.parse(raw) as Partial<Locator> & { page?: unknown };
    if (value?.v !== 1) return null;
    if (value.format === 'pdf') {
      if (typeof value.page !== 'number' || !Number.isFinite(value.page) || value.page < 1) return null;
      return { ...value, v: 1, format: 'pdf', page: Math.round(value.page) } as Locator;
    }
    if (value.format === 'epub') {
      return { ...value, v: 1, format: 'epub' } as Locator;
    }
    if (value.format === 'txt' || value.format === 'markdown') {
      if (typeof value.charOffset !== 'number' || !Number.isFinite(value.charOffset) || value.charOffset < 0) {
        return null;
      }
      return {
        ...value,
        v: 1,
        format: value.format,
        charOffset: Math.round(value.charOffset),
      } as Locator;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getReadingProgress(bookId: string): Promise<ReadingProgress | null> {
  const db = await getDb();
  const rows = await db.select<ProgressRow[]>(
    `SELECT book_id AS bookId, locator_json AS locatorJson, chapter_title AS chapterTitle,
            percent, updated_at AS updatedAt
     FROM reading_progress WHERE book_id = ?`,
    [bookId],
  );
  if (!rows.length) return null;
  const row = rows[0];
  const locator = parseLocator(row.locatorJson);
  if (!locator) return null;
  return {
    bookId,
    locator,
    chapterTitle: row.chapterTitle,
    percent: Math.min(1, Math.max(0, row.percent)),
    updatedAt: row.updatedAt,
  };
}

/** 最近阅读页用：一次取回全部进度，按更新时间倒序。 */
export async function listReadingProgress(): Promise<ReadingProgress[]> {
  const db = await getDb();
  const rows = await db.select<ProgressRow[]>(
    `SELECT book_id AS bookId, locator_json AS locatorJson, chapter_title AS chapterTitle,
            percent, updated_at AS updatedAt
     FROM reading_progress ORDER BY updated_at DESC`,
  );
  const result: ReadingProgress[] = [];
  for (const row of rows) {
    const locator = parseLocator(row.locatorJson);
    if (!locator) continue;
    result.push({
      bookId: row.bookId,
      locator,
      chapterTitle: row.chapterTitle,
      percent: Math.min(1, Math.max(0, row.percent)),
      updatedAt: row.updatedAt,
    });
  }
  return result;
}

export async function saveReadingProgress(progress: ReadingProgress): Promise<void> {
  const db = await getDb();
  const percent = Math.min(1, Math.max(0, progress.percent));
  await db.execute(
    `INSERT INTO reading_progress (book_id, locator_json, chapter_title, percent, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       locator_json = excluded.locator_json,
       chapter_title = excluded.chapter_title,
       percent = excluded.percent,
       updated_at = excluded.updated_at`,
    [progress.bookId, JSON.stringify(progress.locator), progress.chapterTitle, percent, progress.updatedAt],
  );
}

/** 仅用于开发期验收脚本重置阅读位置。 */
export async function clearReadingProgress(bookId: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM reading_progress WHERE book_id = ?', [bookId]);
}
