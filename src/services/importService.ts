import { invoke } from '@tauri-apps/api/core';
import type { Book, BookFormat, ImportOutcome, ImportSummary, InspectResult } from '@/types';
import { extractMetadata, fileNameOf } from '@/services/metadata';
import { createBookCopy, deleteBookCopy } from '@/services/bookStorage';
import { errorMessage as asMessage } from '@/utils/error';
import { findByHash, insertBook } from '@/database/repositories/books';

function nowIso(): string {
  return new Date().toISOString();
}

function withWarning(current: string | undefined, next: string): string {
  return current ? `${current}；${next}` : next;
}

async function inspect(path: string): Promise<InspectResult> {
  const result = await invoke<InspectResult>('book_inspect', { path });
  if (!['epub', 'pdf', 'txt', 'markdown'].includes(result.format)) {
    throw { code: 'UNSUPPORTED_FORMAT', message: '暂不支持该文件格式' };
  }
  return result;
}

async function importOne(path: string): Promise<ImportOutcome> {
  let info: InspectResult;
  try {
    info = await inspect(path);
  } catch (err) {
    return { path, status: 'failed', message: asMessage(err) };
  }

  try {
    const existing = await findByHash(info.hash);
    if (existing) {
      const removed = Boolean(existing.removedAt);
      return {
        path,
        status: removed ? 'removed-duplicate' : 'duplicate',
        bookId: existing.id,
        title: existing.title,
        message: removed
          ? '同一文件仍在本机书库记录中（内容哈希唯一），可恢复到书架；如需作为新书重新导入请先彻底删除该记录'
          : '该书已在书架中',
      };
    }
  } catch (err) {
    return { path, status: 'failed', message: `去重检查失败：${asMessage(err)}` };
  }

  const format = info.format as BookFormat;
  let warning: string | undefined;
  let meta;
  try {
    meta = await extractMetadata(path, info, format);
  } catch (err) {
    if (format === 'epub' || format === 'pdf') {
      return { path, status: 'failed', message: `文件损坏或无法读取：${asMessage(err)}` };
    }
    warning = `元数据解析失败，已使用文件名：${asMessage(err)}`;
    meta = { title: fileNameOf(path), author: null, coverDataUrl: null };
  }

  const id = crypto.randomUUID();
  const timestamp = nowIso();
  const title = meta.title || fileNameOf(path);

  // 顺序：封面 → 副本 → 记录。任一步失败只降级并提示，不阻断导入；
  // 记录写入失败时清理已落盘的文件，避免留下孤儿文件。
  let coverPath: string | null = null;
  if (meta.coverDataUrl) {
    try {
      coverPath = await invoke<string>('cover_save', { bookId: id, dataUrl: meta.coverDataUrl });
    } catch (err) {
      warning = withWarning(warning, `封面保存失败：${asMessage(err)}`);
    }
  }

  let storagePath: string;
  let storageRelpath: string | null;
  try {
    const copy = await createBookCopy(id, path, title);
    storagePath = copy.path;
    storageRelpath = copy.storageRelpath || null;
    if (copy.fellBack) {
      warning = withWarning(warning, `安装目录不可写，副本已保存到 ${copy.dir}`);
    }
  } catch (err) {
    if (coverPath) {
      try {
        await invoke('cover_delete', { path: coverPath });
      } catch {
        /* 清理失败不掩盖主错误 */
      }
    }
    return { path, status: 'failed', message: `无法写入安装目录书库，导入失败：${asMessage(err)}` };
  }

  const book: Book = {
    id,
    title,
    author: meta.author,
    format,
    filePath: path,
    storagePath,
    storageRelpath,
    fileSize: info.size,
    fileMtime: info.mtime,
    contentHash: info.hash,
    coverPath,
    categoryId: null,
    status: 'unread',
    favorite: false,
    missing: false,
    lastOpenedAt: null,
    addedAt: timestamp,
    updatedAt: timestamp,
  };

  try {
    await insertBook(book);
  } catch (err) {
    if (coverPath) {
      try {
        await invoke('cover_delete', { path: coverPath });
      } catch {
        /* 清理失败不掩盖主错误 */
      }
    }
    await deleteBookCopy(storagePath);
    return { path, status: 'failed', message: `写入数据库失败：${asMessage(err)}` };
  }

  return {
    path,
    status: 'imported',
    bookId: id,
    title: book.title,
    warning,
  };
}

export async function importPaths(paths: string[]): Promise<ImportSummary> {
  const unique = Array.from(new Set(paths.filter(Boolean)));
  const items: ImportOutcome[] = [];
  for (const path of unique) {
    items.push(await importOne(path));
  }
  return {
    imported: items.filter((i) => i.status === 'imported').length,
    duplicates: items.filter((i) => i.status === 'duplicate').length,
    removedDuplicates: items.filter((i) => i.status === 'removed-duplicate').length,
    failed: items.filter((i) => i.status === 'failed').length,
    items,
  };
}
