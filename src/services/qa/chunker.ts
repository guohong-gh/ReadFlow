/**
 * 全书分块：把 BookPlainDoc 按段（章节/页）切成证据块（EvidenceChunk）。
 *
 * 纯函数模块，不依赖 Tauri/DOM，可被 Node 断言脚本直接导入。
 *
 * 不变量：
 * - 块绝不跨段边界：每块都可以带上确定的 chapterTitle / href / page。
 * - chunk.text === doc.text.slice(rawStart, rawEnd)，偏移可逐字回查原文。
 * - 段落内按句边界累积到目标长度，相邻块保留不超过 overlapChars 的句级重叠；
 *   单个超长句按 maxChars 硬切并保留重叠，保证不丢字。
 * - id 确定性：`${bookId}:${rawStart}-${rawEnd}`，同一文档重复切块结果一致。
 */
import type { BookPlainDoc, PlainSegmentKind } from '../bookPlainDoc.ts';

export interface EvidenceChunk {
  id: string;
  /** 全书内从 0 递增的顺序号 */
  index: number;
  bookId: string;
  rawStart: number;
  rawEnd: number;
  text: string;
  chapterTitle: string | null;
  kind: PlainSegmentKind;
  /** EPUB 章节 href */
  href?: string;
  /** PDF 页码（1 基） */
  page?: number;
}

export interface ChunkOptions {
  /** 累积到该长度后结束当前块（默认 450 字） */
  targetChars?: number;
  /** 单块上限；超长句会被硬切（默认 600 字） */
  maxChars?: number;
  /** 相邻块句级重叠上限（默认 60 字） */
  overlapChars?: number;
}

export const DEFAULT_CHUNK_OPTIONS: Required<ChunkOptions> = {
  targetChars: 450,
  maxChars: 600,
  overlapChars: 60,
};

interface ResolvedChunkOptions {
  targetChars: number;
  maxChars: number;
  overlapChars: number;
}

function resolveOptions(options: ChunkOptions = {}): ResolvedChunkOptions {
  const targetChars = Math.max(1, Math.floor(options.targetChars ?? DEFAULT_CHUNK_OPTIONS.targetChars));
  const maxChars = Math.max(targetChars, Math.floor(options.maxChars ?? DEFAULT_CHUNK_OPTIONS.maxChars));
  const requestedOverlap = Math.max(0, Math.floor(options.overlapChars ?? DEFAULT_CHUNK_OPTIONS.overlapChars));
  const overlapChars = Math.min(requestedOverlap, Math.max(0, maxChars - 1));
  return { targetChars, maxChars, overlapChars };
}

/** 句末标点；换行也视为句子边界。 */
const SENTENCE_END = /[。！？!?；;…]/;
/** 句末标点之后紧跟的闭合引号/括号，归入同一句。 */
const SENTENCE_CLOSER = /[”’」』）)】\]》]/;

interface Span {
  start: number;
  end: number;
}

/** 按句切分文本为连续区间；纯空白区间跳过（后续块边界会裁剪空白）。 */
function sentenceSpans(text: string): Span[] {
  const spans: Span[] = [];
  const push = (from: number, to: number) => {
    if (to <= from) return;
    if (!text.slice(from, to).trim()) return;
    spans.push({ start: from, end: to });
  };
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\n' || char === '\r') {
      push(start, index);
      start = index + 1;
      continue;
    }
    if (!SENTENCE_END.test(char)) continue;
    let end = index + 1;
    while (end < text.length && SENTENCE_CLOSER.test(text[end])) end += 1;
    push(start, end);
    start = end;
    index = end - 1;
  }
  push(start, text.length);
  return spans;
}

export function chunkBookPlainDoc(doc: BookPlainDoc, options: ChunkOptions = {}): EvidenceChunk[] {
  const { targetChars, maxChars, overlapChars } = resolveOptions(options);
  const chunks: EvidenceChunk[] = [];
  let nextIndex = 0;

  for (const segment of doc.segments) {
    const text = doc.text.slice(segment.rawStart, segment.rawEnd);
    if (!text.trim()) continue;

    const emitLocal = (localStart: number, localEnd: number) => {
      let start = localStart;
      let end = localEnd;
      while (start < end && /\s/.test(text[start])) start += 1;
      while (end > start && /\s/.test(text[end - 1])) end -= 1;
      if (end <= start) return;
      const rawStart = segment.rawStart + start;
      const rawEnd = segment.rawStart + end;
      const previous = chunks[chunks.length - 1];
      if (previous && previous.rawStart === rawStart && previous.rawEnd === rawEnd) return;
      const chunk: EvidenceChunk = {
        id: `${doc.bookId}:${rawStart}-${rawEnd}`,
        index: nextIndex,
        bookId: doc.bookId,
        rawStart,
        rawEnd,
        text: doc.text.slice(rawStart, rawEnd),
        chapterTitle: segment.title ?? null,
        kind: segment.kind,
      };
      if (segment.href) chunk.href = segment.href;
      if (typeof segment.page === 'number') chunk.page = segment.page;
      chunks.push(chunk);
      nextIndex += 1;
    };

    const spans = sentenceSpans(text);
    let cursor = 0;
    while (cursor < spans.length) {
      const startLocal = spans[cursor].start;
      let endExclusive = cursor;
      let lastEnd = startLocal;
      while (endExclusive < spans.length) {
        const candidateEnd = spans[endExclusive].end;
        if (endExclusive > cursor && candidateEnd - startLocal > maxChars) break;
        lastEnd = candidateEnd;
        endExclusive += 1;
        if (lastEnd - startLocal >= targetChars) break;
      }
      const spanLength = lastEnd - startLocal;

      if (spanLength > maxChars) {
        // 单个超长句（无句末标点/长英文段落）：按 maxChars 硬切，保留 overlap。
        const regionEnd = lastEnd;
        let position = startLocal;
        while (position < regionEnd) {
          const pieceEnd = Math.min(regionEnd, position + maxChars);
          emitLocal(position, pieceEnd);
          if (pieceEnd >= regionEnd) break;
          position = Math.max(position + 1, pieceEnd - overlapChars);
        }
        cursor = endExclusive;
        continue;
      }

      emitLocal(startLocal, lastEnd);
      if (endExclusive >= spans.length) break;

      // 下一块起点：在 (cursor, endExclusive) 里选最早的、满足重叠 ≤ overlapChars 的句子；
      // 若不存在（末句本身比 overlap 更长），则从 endExclusive 开始，不重叠。
      let next = endExclusive;
      for (let k = cursor + 1; k < endExclusive; k += 1) {
        if (lastEnd - spans[k].start <= overlapChars) {
          next = k;
          break;
        }
      }
      cursor = next;
    }
  }

  return chunks;
}