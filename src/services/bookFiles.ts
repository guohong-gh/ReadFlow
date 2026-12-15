import { invoke } from '@tauri-apps/api/core';

export interface TextContent {
  text: string;
  encoding: string;
}

export function readBookBytes(path: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('book_read_file', { path });
}

export function readBookText(path: string): Promise<TextContent> {
  return invoke<TextContent>('book_read_text', { path });
}
