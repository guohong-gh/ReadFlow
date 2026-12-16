import { getDb } from '@/database/db';

export type LocateHistoryKind = 'text' | 'chapter' | 'percent' | 'page';

export interface LocateHistoryEntry {
  id: number;
  bookId: string;
  query: string;
  kind: LocateHistoryKind;
  target: string;
  chapterTitle: string | null;
  percent: number | null;
  createdAt: string;
}

interface HistoryRow {
  id: number;
  bookId: string;
  query: string;
  kind: string;
  target: string;
  chapterTitle: string | null;
  percent: number | null;
  createdAt: string;
}

/** 每本书只保留最近 5 条定位记录。 */
export const LOCATE_HISTORY_LIMIT = 5;

const KINDS: LocateHistoryKind[] = ['text', 'chapter', 'percent', 'page'];

/** 读取某本书的定位历史，按时间倒序最多 5 条；数据库不可用时返回空列表。 */
export async function listLocateHistory(bookId: string): Promise<LocateHistoryEntry[]> {
  try {
    const db = await getDb();
    const rows = await db.select<HistoryRow[]>(
      `SELECT id, book_id AS bookId, query, kind, target, chapter_title AS chapterTitle,
              percent, created_at AS createdAt
       FROM locate_history WHERE book_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?`,
      [bookId, LOCATE_HISTORY_LIMIT],
    );
    const entries: LocateHistoryEntry[] = [];
    for (const row of rows) {
      const kind = KINDS.includes(row.kind as LocateHistoryKind) ? (row.kind as LocateHistoryKind) : 'text';
      entries.push({
        id: row.id,
        bookId: row.bookId,
        query: row.query,
        kind,
        target: row.target,
        chapterTitle: row.chapterTitle,
        percent: typeof row.percent === 'number' && Number.isFinite(row.percent) ? row.percent : null,
        createdAt: row.createdAt,
      });
    }
    return entries;
  } catch {
    return [];
  }
}

/** 记录一次定位：相同输入先去重，再插入并裁剪为最近 5 条。 */
export async function addLocateHistory(
  entry: Omit<LocateHistoryEntry, 'id' | 'createdAt'>,
): Promise<void> {
  try {
    const db = await getDb();
    await db.execute('DELETE FROM locate_history WHERE book_id = ? AND query = ?', [entry.bookId, entry.query]);
    await db.execute(
      `INSERT INTO locate_history (book_id, query, kind, target, chapter_title, percent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.bookId,
        entry.query,
        entry.kind,
        entry.target,
        entry.chapterTitle,
        entry.percent,
        new Date().toISOString(),
      ],
    );
    await db.execute(
      `DELETE FROM locate_history WHERE book_id = ? AND id NOT IN (
         SELECT id FROM locate_history WHERE book_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ?
       )`,
      [entry.bookId, entry.bookId, LOCATE_HISTORY_LIMIT],
    );
  } catch {
    /* 历史只是便利功能，写失败不打断定位 */
  }
}

export async function clearLocateHistory(bookId: string): Promise<void> {
  try {
    const db = await getDb();
    await db.execute('DELETE FROM locate_history WHERE book_id = ?', [bookId]);
  } catch {
    /* 忽略 */
  }
}