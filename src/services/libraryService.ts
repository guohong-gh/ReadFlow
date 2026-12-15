import { invoke } from '@tauri-apps/api/core';
import {
  createCategory,
  deleteBookRecord,
  deleteCategory,
  getBook,
  listBooks,
  listCategories,
  renameCategory,
  updateBook,
  updateMissingFlags,
} from '@/database/repositories/books';
import type { Book, BookStatus, Category, FileStat, InspectResult } from '@/types';
import { mapLimit } from '@/utils/async';

const STAT_CONCURRENCY = 8;

export async function loadLibrary(): Promise<{ books: Book[]; categories: Category[] }> {
  const [books, categories] = await Promise.all([listBooks(), listCategories()]);
  return { books, categories };
}

export async function checkMissingFiles(books: Book[]): Promise<Book[]> {
  if (!books.length) return books;
  const stats = await mapLimit(books, STAT_CONCURRENCY, async (book) => {
    try {
      const stat = await invoke<FileStat>('file_stat', { path: book.filePath });
      return { book, stat };
    } catch {
      return { book, stat: { exists: false, size: 0, mtime: 0 } as FileStat };
    }
  });

  const changed: Array<{ id: string; missing: boolean }> = [];
  const updated = stats.map(({ book, stat }) => {
    const missing = !stat.exists;
    if (missing !== book.missing) {
      changed.push({ id: book.id, missing });
    }
    return missing === book.missing ? book : { ...book, missing };
  });

  if (changed.length) {
    await updateMissingFlags(changed);
  }
  return updated;
}

export async function setBookStatus(id: string, status: BookStatus): Promise<void> {
  await updateBook(id, { status, updatedAt: new Date().toISOString() });
}

export async function setBookFavorite(id: string, favorite: boolean): Promise<void> {
  await updateBook(id, { favorite, updatedAt: new Date().toISOString() });
}

export async function setBookCategory(id: string, categoryId: string | null): Promise<void> {
  await updateBook(id, { categoryId, updatedAt: new Date().toISOString() });
}

export async function removeBookRecord(id: string): Promise<void> {
  const book = await getBook(id);
  if (!book) throw { code: 'BOOK_NOT_FOUND', message: '书籍记录不存在' };
  await deleteBookRecord(id, book.title);
  if (book.coverPath) {
    try {
      await invoke('cover_delete', { path: book.coverPath });
    } catch {
      /* 封面清理失败不影响记录删除 */
    }
  }
}

export interface RelocateResult {
  book: Book;
  hashMatched: boolean;
}

export async function relocateBook(
  id: string,
  newPath: string,
  skipHash = false,
): Promise<RelocateResult> {
  const book = await getBook(id);
  if (!book) throw { code: 'BOOK_NOT_FOUND', message: '书籍记录不存在' };

  const info = await invoke<InspectResult>('book_inspect', { path: newPath });
  const hashMatched = !book.contentHash || info.hash === book.contentHash;
  if (!hashMatched && !skipHash) {
    throw { code: 'HASH_MISMATCH', message: '新文件内容与原书记录不一致' };
  }

  await updateBook(id, {
    filePath: newPath,
    fileSize: info.size,
    fileMtime: info.mtime,
    contentHash: info.hash,
    missing: false,
    updatedAt: new Date().toISOString(),
  });
  const updated = await getBook(id);
  if (!updated) throw { code: 'BOOK_NOT_FOUND', message: '更新后无法读取记录' };
  return { book: updated, hashMatched };
}

export async function addCategory(name: string, sortOrder: number): Promise<Category> {
  const category: Category = {
    id: crypto.randomUUID(),
    name: name.trim(),
    sortOrder,
    createdAt: new Date().toISOString(),
  };
  await createCategory(category);
  return category;
}

export async function updateCategoryName(id: string, name: string): Promise<void> {
  await renameCategory(id, name.trim());
}

export async function removeCategory(id: string): Promise<void> {
  await deleteCategory(id);
}
