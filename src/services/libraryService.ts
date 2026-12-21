import { invoke } from '@tauri-apps/api/core';
import {
  createCategory,
  deleteCategory,
  getBook,
  listBooks,
  listCategories,
  renameCategory,
  updateBook,
  updateMissingFlags,
} from '@/database/repositories/books';
import type { Book, BookStatus, Category, FileStat, InspectResult } from '@/types';
import { createBookCopy, deleteBookCopy } from '@/services/bookStorage';
import { deleteQaCorpusCache } from '@/services/qa/qaCorpus';
import { readPathOf } from '@/utils/bookPath';
import { mapLimit } from '@/utils/async';

const STAT_CONCURRENCY = 8;

export async function loadLibrary(): Promise<{ books: Book[]; categories: Category[] }> {
  // 便携版移动目录 / 书库迁移后，按 storage_relpath 修复绝对路径，再加载书架。
  try {
    await invoke('library_repair_paths');
  } catch {
    /* 不影响正常加载 */
  }
  // 启动时重试上次彻底删除残留的待清理文件。
  try {
    await invoke('retry_pending_purges');
  } catch {
    /* 迁移中或无残留时忽略 */
  }
  const [books, categories] = await Promise.all([listBooks(), listCategories()]);
  return { books, categories };
}

export async function checkMissingFiles(books: Book[]): Promise<Book[]> {
  if (!books.length) return books;
  const stats = await mapLimit(books, STAT_CONCURRENCY, async (book) => {
    // 只检查当前书库里的本地副本；没有副本或文件不在书库中即视为缺失，
    // 不再回退到原始导入路径，也不自动从外部路径补建副本。
    if (!book.storagePath) {
      return { book, exists: false };
    }
    try {
      const stat = await invoke<FileStat>('file_stat', { path: readPathOf(book) });
      return { book, exists: stat.exists };
    } catch {
      return { book, exists: false };
    }
  });

  const changed: Array<{ id: string; missing: boolean }> = [];
  const updated = stats.map(({ book, exists }) => {
    const missing = !exists;
    const missingReason = missing ? '书库目录中不存在该书的文件，请重新导入或重新定位' : null;
    if (missing !== book.missing) {
      changed.push({ id: book.id, missing });
    }
    if (missing === book.missing && missingReason === (book.missingReason ?? null)) {
      return book;
    }
    return {
      ...book,
      missing,
      missingReason,
    };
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

export async function removeBookFromShelf(id: string): Promise<Book> {
  await updateBook(id, { removedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const book = await getBook(id);
  if (!book) throw { code: 'BOOK_NOT_FOUND', message: '书籍记录不存在' };
  return book;
}

export async function restoreBookToShelf(id: string): Promise<Book> {
  await updateBook(id, { removedAt: null, updatedAt: new Date().toISOString() });
  const book = await getBook(id);
  if (!book) throw { code: 'BOOK_NOT_FOUND', message: '书籍记录不存在' };
  return book;
}

export async function purgeBookRecord(book: Book): Promise<PendingPurge> {
  const pending = await invoke<PendingPurge>('purge_book_record', { bookId: book.id });
  try {
    await deleteQaCorpusCache(book);
  } catch {
    /* 缓存清理失败不影响彻底删除 */
  }
  return pending;
}

export interface PendingPurge {
  id: string;
  bookId: string;
  copyPath: string | null;
  coverPath: string | null;
  cacheKey: string | null;
  createdAt: string;
  attempts: number;
  lastError: string | null;
}

export function listPendingPurges(): Promise<PendingPurge[]> {
  return invoke<PendingPurge[]>('list_pending_purges');
}

export function retryPendingPurges(): Promise<number> {
  return invoke<number>('retry_pending_purges');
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

  // 重新定位后按新文件重建副本；副本创建失败时退回引用原文件。
  let storagePath: string | null;
  let storageRelpath: string | null = null;
  try {
    const copy = await createBookCopy(id, newPath, book.title);
    storagePath = copy.path;
    storageRelpath = copy.storageRelpath || null;
  } catch {
    storagePath = null;
  }
  if (book.storagePath && book.storagePath !== storagePath) {
    await deleteBookCopy(book.storagePath);
  }

  await updateBook(id, {
    filePath: newPath,
    storagePath,
    storageRelpath,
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
