import { getDb } from '@/database/db';
import type { Book, BookFormat, BookStatus, Category } from '@/types';

interface BookRow {
  id: string;
  title: string;
  author: string | null;
  format: BookFormat;
  filePath: string;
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
  return {
    ...row,
    fileMtime: row.fileMtime ?? 0,
    favorite: row.favorite === 1,
    missing: row.missing === 1,
  };
}

const SELECT_BOOK = `
SELECT id, title, author, format, file_path AS filePath, file_size AS fileSize,
       file_mtime AS fileMtime, content_hash AS contentHash, cover_path AS coverPath,
       category_id AS categoryId, status, favorite, missing,
       last_opened_at AS lastOpenedAt, added_at AS addedAt, updated_at AS updatedAt
FROM books`;

export async function listBooks(): Promise<Book[]> {
  const db = await getDb();
  const rows = await db.select<BookRow[]>(
    `${SELECT_BOOK} ORDER BY favorite DESC, COALESCE(last_opened_at, added_at) DESC`,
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
    `INSERT INTO books (id, title, author, format, file_path, file_size, file_mtime, content_hash,
       cover_path, category_id, status, favorite, missing, last_opened_at, added_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      book.id,
      book.title,
      book.author,
      book.format,
      book.filePath,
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
  const db = await getDb();
  for (const flag of flags) {
    await db.execute('UPDATE books SET missing = ? WHERE id = ?', [flag.missing ? 1 : 0, flag.id]);
  }
}

export async function deleteBookRecord(id: string, bookTitle: string): Promise<void> {
  const db = await getDb();
  // 笔记是独立资产：保留并快照书名
  await db.execute('UPDATE notes SET book_id = NULL, book_title = COALESCE(book_title, ?) WHERE book_id = ?', [
    bookTitle,
    id,
  ]);
  await db.execute(
    'DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE book_id = ?)',
    [id],
  );
  await db.execute('DELETE FROM ai_conversations WHERE book_id = ?', [id]);
  await db.execute('DELETE FROM annotations WHERE book_id = ?', [id]);
  await db.execute('DELETE FROM reading_progress WHERE book_id = ?', [id]);
  await db.execute('DELETE FROM reading_sessions WHERE book_id = ?', [id]);
  await db.execute('DELETE FROM books WHERE id = ?', [id]);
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
