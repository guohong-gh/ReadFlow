import type { Book } from '@/types';

/** 阅读、缺失检查都用这条路径：有副本用副本，没有才回原文件。 */
export function readPathOf(book: Pick<Book, 'storagePath' | 'filePath'>): string {
  return book.storagePath || book.filePath;
}