import { invoke } from '@tauri-apps/api/core';
import type { Book, BookFormat, ImportOutcome, ImportSummary, InspectResult } from '@/types';
import { extractMetadata, fileNameOf } from '@/services/metadata';
import { findByHash, insertBook } from '@/database/repositories/books';

function nowIso(): string {
  return new Date().toISOString();
}

function asMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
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
      return {
        path,
        status: 'duplicate',
        bookId: existing.id,
        title: existing.title,
        message: '该书已在书架中',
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

  // 先落封面再写记录：books 单表插入，避免“有记录无封面”的中间态；
  // 若插入失败则清理刚写入的封面文件。
  let coverPath: string | null = null;
  if (meta.coverDataUrl) {
    try {
      coverPath = await invoke<string>('cover_save', { bookId: id, dataUrl: meta.coverDataUrl });
    } catch (err) {
      warning = [warning, `封面保存失败：${asMessage(err)}`].filter(Boolean).join('；');
    }
  }

  const book: Book = {
    id,
    title: meta.title || fileNameOf(path),
    author: meta.author,
    format,
    filePath: path,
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
    failed: items.filter((i) => i.status === 'failed').length,
    items,
  };
}
