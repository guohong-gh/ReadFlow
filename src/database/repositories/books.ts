import { invoke } from '@tauri-apps/api/core';
import { getDb } from '@/database/db';
import type { Book, BookFormat, BookStatus, Category } from '@/types';

interface BookRow {
  id: string;
  title: string;
  author: string | null;
  format: BookFormat;
  filePath: string;
  storagePath: string | null;
  storageRelpath: string | null;
  removedAt?: string | null;
  fileSize: number;
  fileMtime: number | null;
  contentHash: string | null;
  coverPath: string | null;
  categoryId: string | null;
  status: BookStatus;
  favorite: number;
  missing: number;
  lastOpenedAt: string | null;
  addedAt: string;
  updatedAt: string;
}

function mapBook(row: BookRow): Book {
  // 旧数据兜底：从未打开过的书不应显示为“在读”。
  const status = row.status === 'reading' && !row.lastOpenedAt ? 'unread' : row.status;
  return {
    ...row,
    status,
    fileMtime: row.fileMtime ?? 0,
    favorite: row.favorite === 1,
    missing: row.missing === 1,
  };
}

const SELECT_BOOK = `
SELECT id, title, author, format, file_path AS filePath, storage_path AS storagePath,
       storage_relpath AS storageRelpath,
       removed_at AS removedAt,
       file_size AS fileSize,
       file_mtime AS fileMtime, content_hash AS contentHash, cover_path AS coverPath,
       category_id AS categoryId, status, favorite, missing,
       last_opened_at AS lastOpenedAt, added_at AS addedAt, updated_at AS updatedAt
FROM books`;

export async function listBooks(): Promise<Book[]> {
  const db = await getDb();
  const rows = await db.select<BookRow[]>(
    `${SELECT_BOOK} WHERE removed_at IS NULL ORDER BY favorite DESC, COALESCE(last_opened_at, added_at) DESC`,
  );
  return rows.map(mapBook);
}

export async function listRemovedBooks(): Promise<Book[]> {
  const db = await getDb();
  const rows = await db.select<BookRow[]>(
    `${SELECT_BOOK} WHERE removed_at IS NOT NULL ORDER BY removed_at DESC`,
  );
  return rows.map(mapBook);
}

export async function getBook(id: string): Promise<Book | null> {
  const db = await getDb();
  const rows = await db.select<BookRow[]>(`${SELECT_BOOK} WHERE id = ?`, [id]);
  return rows.length ? mapBook(rows[0]) : null;
}

export async function findByHash(hash: string): Promise<Book | null> {
  if (!hash) return null;
  const db = await getDb();
  const rows = await db.select<BookRow[]>(`${SELECT_BOOK} WHERE content_hash = ?`, [hash]);
  return rows.length ? mapBook(rows[0]) : null;
}

export async function insertBook(book: Book): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO books (id, title, author, format, file_path, storage_path, storage_relpath, file_size, file_mtime, content_hash,
       cover_path, category_id, status, favorite, missing, last_opened_at, added_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      book.id,
      book.title,
      book.author,
      book.format,
      book.filePath,
      book.storagePath,
      book.storageRelpath ?? null,
      book.fileSize,
      book.fileMtime,
      book.contentHash,
      book.coverPath,
      book.categoryId,
      book.status,
      book.favorite ? 1 : 0,
      book.missing ? 1 : 0,
      book.lastOpenedAt,
      book.addedAt,
      book.updatedAt,
    ],
  );
}

type BookPatch = Partial<
  Pick<
    Book,
    | 'title'
    | 'author'
    | 'categoryId'
    | 'status'
    | 'favorite'
    | 'missing'
    | 'filePath'
    | 'storagePath'
    | 'storageRelpath'
    | 'removedAt'
    | 'fileSize'
    | 'fileMtime'
    | 'contentHash'
    | 'coverPath'
    | 'lastOpenedAt'
    | 'updatedAt'
  >
>;

const COLUMN_MAP: Record<string, string> = {
  title: 'title',
  author: 'author',
  categoryId: 'category_id',
  status: 'status',
  favorite: 'favorite',
  missing: 'missing',
  filePath: 'file_path',
  storagePath: 'storage_path',
  storageRelpath: 'storage_relpath',
  removedAt: 'removed_at',
  fileSize: 'file_size',
  fileMtime: 'file_mtime',
  contentHash: 'content_hash',
  coverPath: 'cover_path',
  lastOpenedAt: 'last_opened_at',
  updatedAt: 'updated_at',
};

export async function updateBook(id: string, patch: BookPatch): Promise<void> {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  if (!entries.length) return;

  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of entries) {
    sets.push(`${COLUMN_MAP[key]} = ?`);
    values.push(typeof value === 'boolean' ? (value ? 1 : 0) : value);
  }
  values.push(id);

  const db = await getDb();
  await db.execute(`UPDATE books SET ${sets.join(', ')} WHERE id = ?`, values);
}

export async function updateMissingFlags(flags: Array<{ id: string; missing: boolean }>): Promise<void> {
  if (!flags.length) return;
  const db = await getDb();
  // 一次启动可能检查上千本书，按状态分组批量更新，避免逐本执行。
  for (const missing of [true, false]) {
    const ids = flags.filter((flag) => flag.missing === missing).map((flag) => flag.id);
    for (let index = 0; index < ids.length; index += 400) {
      const chunk = ids.slice(index, index + 400);
      const placeholders = chunk.map(() => '?').join(', ');
      await db.execute(`UPDATE books SET missing = ? WHERE id IN (${placeholders})`, [
        missing ? 1 : 0,
        ...chunk,
      ]);
    }
  }
}

export interface BookDeletionImpact {
  annotations: number;
  conversations: number;
  notes: number;
}

export async function getBookDeletionImpact(bookId: string): Promise<BookDeletionImpact> {
  const db = await getDb();
  const count = async (table: string) => {
    const rows = await db.select<Array<{ n: number }>>(
      `SELECT COUNT(*) AS n FROM ${table} WHERE book_id = ?`,
      [bookId],
    );
    return Number(rows[0]?.n ?? 0);
  };
  const [annotations, conversations, notes] = await Promise.all([
    count('annotations'),
    count('ai_conversations'),
    count('notes'),
  ]);
  return { annotations, conversations, notes };
}

export async function deleteBookRecord(id: string, bookTitle: string): Promise<void> {
  // 事务在 Rust 侧执行：书籍、标注、进度、会话在同一连接内原子删除，笔记保留。
  await invoke('delete_book_record', { bookId: id, bookTitle });
}

export async function listCategories(): Promise<Category[]> {
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; name: string; sortOrder: number; createdAt: string }>>(
    'SELECT id, name, sort_order AS sortOrder, created_at AS createdAt FROM categories ORDER BY sort_order, name',
  );
  return rows;
}

export async function createCategory(category: Category): Promise<void> {
  const db = await getDb();
  await db.execute('INSERT INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)', [
    category.id,
    category.name,
    category.sortOrder,
    category.createdAt,
  ]);
}

export async function renameCategory(id: string, name: string): Promise<void> {
  const db = await getDb();
  await db.execute('UPDATE categories SET name = ? WHERE id = ?', [name, id]);
}

export async function deleteCategory(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('UPDATE books SET category_id = NULL WHERE category_id = ?', [id]);
  await db.execute('DELETE FROM categories WHERE id = ?', [id]);
}
