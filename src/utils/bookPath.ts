import type { Book } from '@/types';

/** 书籍只用当前书库目录里的本地副本；不再回退到导入时的外部原文件路径。 */
export function readPathOf(book: Pick<Book, 'storagePath'>): string {
  return book.storagePath ?? '';
}