import type { Book } from '@/types';

/** 用户视角的“书籍存储位置”：只呈现实际读取的那一份文件。 */
export interface BookLocation {
  /** 实际用于阅读、缺失检查与打开文件夹的路径 */
  path: string;
  /** 是否来自导入时创建的本地副本 */
  usingCopy: boolean;
  /** 当前存储位置的来源标签 */
  label: string;
  /** 一句话说明实际读取的是哪份文件 */
  caption: string;
  /** 是否还有需要折叠展示的导入来源 */
  hasSourceDetail: boolean;
}

/**
 * 把内部双路径（filePath / storagePath）收敛成单一用户概念“书籍存储位置”。
 * 有本地副本时读取副本；副本尚未创建时退回导入来源。
 */
export function resolveBookLocation(
  book: Pick<Book, 'filePath' | 'storagePath'>,
): BookLocation {
  const usingCopy = Boolean(book.storagePath);
  return {
    path: book.storagePath || book.filePath,
    usingCopy,
    label: usingCopy ? '本地副本' : '导入来源',
    caption: usingCopy
      ? '实际阅读文件的存储位置'
      : '尚未创建本地副本，ReadFlow 直接读取导入来源文件',
    hasSourceDetail: usingCopy,
  };
}