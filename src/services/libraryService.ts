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
import { createBookCopy, deleteBookCopy } from '@/services/bookStorage';
import { deleteQaCorpusCache } from '@/services/qa/qaCorpus';
import { readPathOf } from '@/utils/bookPath';
import { mapLimit } from '@/utils/async';

const STAT_CONCURRENCY = 8;
const COPY_CONCURRENCY = 2;

export async function loadLibrary(): Promise<{ books: Book[]; categories: Category[] }> {
  const [books, categories] = await Promise.all([listBooks(), listCategories()]);
  return { books, categories };
}

export async function checkMissingFiles(books: Book[]): Promise<Book[]> {
  if (!books.length) return books;
  const stats = await mapLimit(books, STAT_CONCURRENCY, async (book) => {
    try {
      const stat = await invoke<FileStat>('file_stat', { path: readPathOf(book) });
      if (!stat.exists && book.storagePath) {
        // 副本被手工删掉时回退原文件，并清空副本记录，等待下次补建。
        const origin = await invoke<FileStat>('file_stat', { path: book.filePath });
        return { book, stat: origin, lostCopy: origin.exists };
      }
      return { book, stat, lostCopy: false };
    } catch {
      return { book, stat: { exists: false, size: 0, mtime: 0 } as FileStat, lostCopy: false };
    }
  });

  const changed: Array<{ id: string; missing: boolean }> = [];
  const lostCopies: string[] = [];
  const updated = stats.map(({ book, stat, lostCopy }) => {
    const missing = !stat.exists;
    if (missing !== book.missing) {
      changed.push({ id: book.id, missing });
    }
    if (lostCopy) lostCopies.push(book.id);
    if (missing === book.missing && !lostCopy) return book;
    return { ...book, missing, ...(lostCopy ? { storagePath: null } : {}) };
  });

  if (changed.length) {
    await updateMissingFlags(changed);
  }
  if (lostCopies.length) {
    await mapLimit(lostCopies, 4, async (id) => {
      try {
        await updateBook(id, { storagePath: null });
      } catch {
        /* 清空副本记录失败不影响本次展示 */
      }
    });
  }
  return updated;
}

/**
 * 为没有副本的记录补建副本（升级前导入、或副本被清掉的书）。
 * 原文件已不可读时保持引用模式，下次启动继续尝试。
 */
export async function backfillBookCopies(
  books: Book[],
  onCopied: (id: string, storagePath: string) => void,
): Promise<number> {
  const pending = books.filter((book) => !book.storagePath && !book.missing);
  if (!pending.length) return 0;
  let done = 0;
  await mapLimit(pending, COPY_CONCURRENCY, async (book) => {
    try {
      const copy = await createBookCopy(book.id, book.filePath, book.title);
      await updateBook(book.id, { storagePath: copy.path });
      onCopied(book.id, copy.path);
      done += 1;
    } catch {
      /* 单本失败不影响其它书；保持原文件引用 */
    }
  });
  return done;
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
  try {
    await deleteQaCorpusCache(book);
  } catch {
    /* 缓存清理失败不影响记录删除 */
  }
  if (book.coverPath) {
    try {
      await invoke('cover_delete', { path: book.coverPath });
    } catch {
      /* 封面清理失败不影响记录删除 */
    }
  }
  // 只删 books 目录内的副本，原始文件始终保留。
  await deleteBookCopy(book.storagePath);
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
  try {
    storagePath = (await createBookCopy(id, newPath, book.title)).path;
  } catch {
    storagePath = null;
  }
  if (book.storagePath && book.storagePath !== storagePath) {
    await deleteBookCopy(book.storagePath);
  }

  await updateBook(id, {
    filePath: newPath,
    storagePath,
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
