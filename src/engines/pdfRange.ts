import type { PDFDataRangeTransport } from 'pdfjs-dist';

import { getBookFileSize, readBookRange } from '@/services/bookFiles';

/** 首段数据用于 PDF.js 读取文件头与交叉引用表。 */
const INITIAL_BYTES = 2 * 1024 * 1024;
const RETRY_DELAYS = [250, 1000];

type RangeTarget = PDFDataRangeTransport & {
  requestDataRange: (begin: number, end: number) => void;
  abort: () => void;
};

/**
 * 用本地文件的按需范围读取替代整文件读入。
 * PDF.js 只在需要某一页/对象时请求字节区间，内存峰值与单页数据量相关，而不是文件总大小。
 */
export async function createLocalPdfTransport(
  Transport: new (
    length: number,
    initialData: Uint8Array | null,
    progressiveDone?: boolean,
  ) => PDFDataRangeTransport,
  path: string,
): Promise<PDFDataRangeTransport> {
  const size = await getBookFileSize(path);
  const initialLength = Math.min(size, INITIAL_BYTES);
  const initial = new Uint8Array(await readBookRange(path, 0, initialLength));
  const target = new Transport(size, initial, initialLength >= size) as RangeTarget;
  let aborted = false;

  const load = async (begin: number, end: number): Promise<void> => {
    const length = Math.max(1, end - begin);
    for (let attempt = 0; ; attempt += 1) {
      if (aborted) return;
      try {
        const chunk = new Uint8Array(await readBookRange(path, begin, length));
        if (aborted) return;
        target.onDataRange(begin, chunk);
        return;
      } catch (err) {
        if (aborted) return;
        if (attempt >= RETRY_DELAYS.length) {
          console.error('[pdf] 范围读取失败', { begin, end, error: err });
          target.onDataRange(begin, null);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]));
      }
    }
  };

  target.requestDataRange = (begin, end) => {
    void load(begin, end);
  };
  target.abort = () => {
    aborted = true;
  };
  return target;
}