import ePub from 'epubjs';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { BookFormat, InspectResult } from '@/types';
import { readBookBytes } from '@/services/bookFiles';
import { createLocalPdfTransport } from '@/engines/pdfRange';

export interface ExtractedMeta {
  title: string;
  author: string | null;
  coverDataUrl: string | null;
  warning?: string;
}

export function fileNameOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length ? text : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject({ code: 'BOOK_CORRUPTED', message });
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function imageUrlToDataUrl(url: string, maxWidth = 640): Promise<string | null> {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    return null;
  }
  const scale = Math.min(1, maxWidth / (image.naturalWidth || maxWidth));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((image.naturalWidth || maxWidth) * scale));
  canvas.height = Math.max(1, Math.round((image.naturalHeight || maxWidth) * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

async function extractEpub(path: string): Promise<ExtractedMeta> {
  const buffer = await readBookBytes(path);
  const book = ePub(buffer);
  try {
    await withTimeout(book.ready, 6000, 'EPUB 文件损坏或读取超时');
    // epubjs 在 opened 之后仍有资源替换链在跑；等待其收敛后再读取/销毁，
    // 否则 destroy() 会让异步 replaceCss 读到 undefined（控制台报错）。
    await Promise.race([
      book.opened,
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
    const metadata = await withTimeout(book.loaded.metadata, 5000, 'EPUB 元数据读取超时');
    let coverDataUrl: string | null = null;
    try {
      const coverUrl = await withTimeout(book.coverUrl(), 5000, 'EPUB 封面读取超时');
      if (coverUrl) {
        coverDataUrl = await withTimeout(imageUrlToDataUrl(coverUrl), 5000, 'EPUB 封面解码超时');
      }
    } catch {
      coverDataUrl = null;
    }
    return {
      title: clean(metadata.title) ?? fileNameOf(path),
      author: clean(metadata.creator),
      coverDataUrl,
    };
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      book.destroy();
    } catch {
      /* 已销毁 */
    }
  }
}

async function extractPdf(path: string): Promise<ExtractedMeta> {
  const pdfjs = await import('pdfjs-dist');
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
  const transport = await createLocalPdfTransport(pdfjs.PDFDataRangeTransport, path);
  const task = pdfjs.getDocument({ range: transport, disableAutoFetch: true });
  try {
    const pdf = await withTimeout(task.promise, 12000, 'PDF 文件损坏或读取超时');
    let title: string | null = null;
    let author: string | null = null;
    try {
      const meta = await pdf.getMetadata();
      const info = (meta.info ?? {}) as { Title?: string; Author?: string };
      title = clean(info.Title);
      author = clean(info.Author);
    } catch {
      /* 元数据缺失不影响导入 */
    }

    let coverDataUrl: string | null = null;
    try {
      const page = await pdf.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(2, 480 / base.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        await withTimeout(
          page.render({ canvasContext: ctx, viewport, canvas }).promise,
          10000,
          'PDF 封面渲染超时',
        );
        coverDataUrl = canvas.toDataURL('image/jpeg', 0.82);
      }
    } catch {
      coverDataUrl = null;
    }

    return {
      title: title ?? fileNameOf(path),
      author,
      coverDataUrl,
    };
  } finally {
    try {
      await task.destroy();
    } catch {
      /* 忽略销毁异常 */
    }
  }
}

export async function extractMetadata(
  path: string,
  inspect: InspectResult,
  format: BookFormat,
): Promise<ExtractedMeta> {
  switch (format) {
    case 'epub':
      return extractEpub(path);
    case 'pdf':
      return extractPdf(path);
    case 'markdown': {
      const heading = /^#\s+(.+)$/m.exec(inspect.textPrefix ?? '')?.[1]?.trim();
      return {
        title: heading || fileNameOf(path),
        author: null,
        coverDataUrl: null,
      };
    }
    case 'txt':
    default:
      return {
        title: fileNameOf(path),
        author: null,
        coverDataUrl: null,
      };
  }
}
