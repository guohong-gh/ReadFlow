/**
 * 引用跳转候选判定（纯函数）：
 * 优先使用引用里的章节/页码/href 锚点，在引擎重新定位到的精确命中里选中；多命中不猜测，交给用户选择。
 * 未找到精确命中视为引用失效（书籍内容可能已更新）。
 */
import type { LocateHit } from '../../engines/reader.ts';
import type { AiCitation } from '../../types/index.ts';

export type CitationJumpPlan =
  | { kind: 'jump'; hit: LocateHit }
  | { kind: 'choose'; candidates: LocateHit[] }
  | { kind: 'not_found'; candidates: [] };

function normalizeLabel(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

export function citationMatchesAnchor(citation: AiCitation, hit: LocateHit): boolean {
  // 锚点字段双方都有时，不一致即判定不属于该锚点，不能回退到章节名误选。
  if (citation.href && hit.href) return citation.href === hit.href;
  if (typeof citation.page === 'number' && typeof hit.page === 'number') {
    return citation.page === hit.page;
  }
  const citationTitle = normalizeLabel(citation.chapterTitle);
  const hitTitle = normalizeLabel(hit.chapterTitle);
  return Boolean(citationTitle && hitTitle && citationTitle === hitTitle);
}

/** 引用原文查询文本：去掉末尾省略号，避免把截断标记当原文匹配。 */
export function citationQueryText(quote: string): string {
  return quote.replace(/…\s*$/, '').replace(/\s+/g, ' ').trim();
}

export function planCitationJump(citation: AiCitation, hits: readonly LocateHit[]): CitationJumpPlan {
  const exact = hits.filter((hit) => !hit.nearMiss && hit.exact !== false);
  if (!exact.length) return { kind: 'not_found', candidates: [] };
  if (exact.length === 1) return { kind: 'jump', hit: exact[0] };
  const anchored = exact.filter((hit) => citationMatchesAnchor(citation, hit));
  if (anchored.length === 1) return { kind: 'jump', hit: anchored[0] };
  const pool = anchored.length ? anchored : exact;
  if (pool.length === 1) return { kind: 'jump', hit: pool[0] };
  return { kind: 'choose', candidates: pool };
}