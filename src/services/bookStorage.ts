import { invoke } from '@tauri-apps/api/core';

export type CopyLocation = 'install' | 'appdata' | 'custom' | 'library';

export interface BookCopyInfo {
  path: string;
  dir: string;
  location: CopyLocation;
  /** 安装目录不可写、已回退到用户数据目录 */
  fellBack: boolean;
  /** 相对当前书库根的路径 */
  storageRelpath: string;
}

export interface BooksDirInfo {
  dir: string;
  location: CopyLocation;
  installDir: string;
  fellBack: boolean;
}

export const COPY_LOCATION_LABEL: Record<CopyLocation, string> = {
  install: '软件安装目录',
  appdata: '用户数据目录',
  custom: '自定义目录',
  library: 'ReadFlow 书库',
};

/** 把书复制进 books 目录；同名（同书同书名）会覆盖旧副本。 */
export function createBookCopy(
  bookId: string,
  sourcePath: string,
  title: string,
): Promise<BookCopyInfo> {
  return invoke<BookCopyInfo>('book_copy', { bookId, sourcePath, title });
}

/** 只允许删除 books 目录内的文件；失败不抛给调用方。 */
export async function deleteBookCopy(path: string | null | undefined): Promise<void> {
  if (!path) return;
  try {
    await invoke('book_copy_delete', { path });
  } catch {
    /* 副本清理失败不应阻塞书架操作 */
  }
}

export function getBooksDirInfo(): Promise<BooksDirInfo> {
  return invoke<BooksDirInfo>('book_dir_info');
}