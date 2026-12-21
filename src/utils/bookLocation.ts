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
 * 只展示当前安装目录书库里的本地副本；不再声称直接读取导入来源文件。
 */
export function resolveBookLocation(
  book: Pick<Book, 'filePath' | 'storagePath'>,
): BookLocation {
  const usingCopy = Boolean(book.storagePath);
  return {
    path: book.storagePath ?? '',
    usingCopy,
    label: usingCopy ? '本地副本' : '未入库',
    caption: usingCopy
      ? '实际阅读文件的存储位置'
      : '当前安装目录书库中没有这本书的文件',
    hasSourceDetail: false,
  };
}