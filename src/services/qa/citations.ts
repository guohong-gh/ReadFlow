/**
 * 回答中的引用标记解析与引用记录生成（纯函数）。
 *
 * - 回答文本里模型用 `[n]` 标注依据的证据编号；
 * - 解析出引用顺序，映射回本次实际使用的 GroundedEvidence，生成可持久化/可跳转的引用记录；
 * - 指向不存在证据的编号收集为 invalidRefs（用于验收“不得伪造引用”）。
 */
import type { GroundedEvidence } from './groundedPrompt.ts';

export interface CitationRecord {
  ref: number;
  chunkId?: string;
  chapterTitle: string | null;
  page: number | null;
  href: string | null;
  /** 原文逐字片段（折叠空白后 ≤120 字），供跳转重新定位 */
  quote: string;
  rawStart?: number;
  rawEnd?: number;
  source?: string;
}

export interface CitationResolution {
  citations: CitationRecord[];
  invalidRefs: number[];
}

const CITATION_MARKER = /\[(\d{1,3})\]/g;
const MAX_QUOTE_CHARS = 120;

/** 解析回答中的 `[n]` 引用编号（去重，按首次出现顺序）。 */
export function parseCitationRefs(answer: string): number[] {
  const refs: number[] = [];
  const seen = new Set<number>();
  const re = new RegExp(CITATION_MARKER.source, CITATION_MARKER.flags);
  let match: RegExpExecArray | null = re.exec(answer);
  while (match) {
    const ref = Number(match[1]);
    if (Number.isInteger(ref) && ref > 0 && !seen.has(ref)) {
      seen.add(ref);
      refs.push(ref);
    }
    match = re.exec(answer);
  }
  return refs;
}

/** 原文引用片段：保持逐字（不折叠空白、不加省略号），最多 120 字；超长只截前缀。 */
export function citationQuote(text: string): string {
  return text.slice(0, MAX_QUOTE_CHARS);
}

/** 把回答中的引用编号解析为引用记录；不存在的编号进入 invalidRefs。 */
export function buildCitationRecords(
  answer: string,
  evidence: ReadonlyArray<
    Pick<
      GroundedEvidence,
      'ref' | 'text' | 'verbatimText' | 'chapterTitle' | 'page' | 'href' | 'chunkId' | 'rawStart' | 'rawEnd' | 'source'
    >
  >,
): CitationResolution {
  const byRef = new Map<number, (typeof evidence)[number]>();
  for (const item of evidence) byRef.set(item.ref, item);
  const citations: CitationRecord[] = [];
  const invalidRefs: number[] = [];
  for (const ref of parseCitationRefs(answer)) {
    const item = byRef.get(ref);
    if (!item) {
      invalidRefs.push(ref);
      continue;
    }
    const record: CitationRecord = {
      ref,
      chapterTitle: item.chapterTitle ?? null,
      page: item.page ?? null,
      href: item.href ?? null,
      quote: citationQuote(item.verbatimText ?? item.text),
    };
    if (item.chunkId) record.chunkId = item.chunkId;
    if (typeof item.rawStart === 'number') record.rawStart = item.rawStart;
    if (typeof item.rawEnd === 'number') record.rawEnd = item.rawEnd;
    if (item.source) record.source = item.source;
    citations.push(record);
  }
  return { citations, invalidRefs };
}