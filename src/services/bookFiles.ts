import { invoke } from '@tauri-apps/api/core';

export interface TextContent {
  text: string;
  encoding: string;
}

export interface BookFileStat {
  exists: boolean;
  size: number;
  mtime: number;
}

export function readBookBytes(path: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('book_read_file', { path });
}

export async function getBookFileSize(path: string): Promise<number> {
  const stat = await invoke<BookFileStat>('file_stat', { path });
  if (!stat.exists) {
    throw { code: 'FILE_MISSING', message: '文件缺失' };
  }
  return stat.size;
}

export function readBookRange(path: string, offset: number, length: number): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('book_read_range', { path, offset, length });
}

export function readBookText(path: string): Promise<TextContent> {
  return invoke<TextContent>('book_read_text', { path });
}
