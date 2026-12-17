/**
 * 检索充分性门控：判断当前召回证据是否足以回答用户问题，
 * 供编排器决定是否进入下一轮扩检（本章 → 全书 → 查询改写/邻块）。
 *
 * 纯函数，不依赖 Tauri/DOM，可被 Node 断言脚本直接导入。
 * 只用查询词覆盖率与命中词数两个可解释指标，不设依赖库规模的绝对分数阈值。
 */
import { queryTokens } from './lexicalIndex.ts';

export interface SufficiencyOptions {
  /** 查询词被证据命中词覆盖的最低比例，默认 0.5 */
  minCoverage?: number;
  /** 至少命中的不同查询词数，默认 min(2, 查询词数) */
  minMatchedTerms?: number;
}

export type SufficiencyReason = 'ok' | 'no_hits' | 'low_coverage' | 'weak_match';

export interface SufficiencyResult {
  sufficient: boolean;
  reason: SufficiencyReason;
  /** 0~1 的查询词覆盖率 */
  coverage: number;
  matchedTerms: string[];
  missingTerms: string[];
}

export interface SufficiencyHit {
  matchedTerms: readonly string[];
}

export function evaluateSufficiency(
  question: string,
  hits: readonly SufficiencyHit[],
  options: SufficiencyOptions = {},
): SufficiencyResult {
  const terms = Array.from(new Set(queryTokens(question)));
  const minCoverage = Math.min(1, Math.max(0, options.minCoverage ?? 0.5));

  if (!hits.length) {
    return {
      sufficient: false,
      reason: 'no_hits',
      coverage: 0,
      matchedTerms: [],
      missingTerms: terms,
    };
  }

  const hitTerms = new Set<string>();
  for (const hit of hits.slice(0, 5)) {
    for (const term of hit.matchedTerms) hitTerms.add(term);
  }
  const matchedTerms = terms.filter((term) => hitTerms.has(term));
  const missingTerms = terms.filter((term) => !hitTerms.has(term));
  const coverage = terms.length ? matchedTerms.length / terms.length : 0;

  if (!terms.length || coverage < minCoverage) {
    return {
      sufficient: false,
      reason: 'low_coverage',
      coverage,
      matchedTerms,
      missingTerms,
    };
  }

  const minMatchedTerms = Math.max(1, Math.floor(options.minMatchedTerms ?? Math.min(2, terms.length)));
  if (matchedTerms.length < minMatchedTerms) {
    return {
      sufficient: false,
      reason: 'weak_match',
      coverage,
      matchedTerms,
      missingTerms,
    };
  }

  return {
    sufficient: true,
    reason: 'ok',
    coverage,
    matchedTerms,
    missingTerms,
  };
}