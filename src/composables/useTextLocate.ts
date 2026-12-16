import { computed, nextTick, ref } from 'vue';
import type { Book, ReaderLocation, ReaderTocItem } from '@/types';
import type { LocateHit, ReaderEngine } from '@/engines/reader';
import { parseLocateInput, looksLikeProse } from '@/services/textLocate';
import { listBooks } from '@/database/repositories/books';
import {
  searchLibraryLocate,
  type CrossBookHit,
  type CrossBookSearchResult,
} from '@/services/crossBookLocate';
import { generateLocateKeywords } from '@/services/locateAi';
import {
  buildExportFileName,
  copyLocateExport,
  formatLocateExport,
  saveLocateExport,
} from '@/services/locateExport';
import { addLocateHistory, listLocateHistory, type LocateHistoryEntry, type LocateHistoryKind } from '@/database/repositories/locateHistory';
import { errorCode, errorMessage } from '@/utils/error';

export type LocateStatus = 'idle' | 'ready' | 'empty' | 'error';
export type LocateScope = 'book' | 'chapter' | 'library';

/** 粘贴过长时只取前 4000 字匹配，避免把整章塞进三轮算法。 */
const QUERY_LIMIT = 4000;

/** 面板里的一条候选：命中 + 已切好的上下文。 */
export interface LocateCandidate {
  hit: LocateHit;
  chapterTitle: string;
  percentText: string;
  before: string;
  match: string;
  after: string;
  exact: boolean;
  scoreText: string;
  /** 跨书候选：所属书 id 与书名；当前书内的候选不填 */
  bookId?: string;
  bookTitle?: string;
  source?: 'library';
}

interface UseTextLocateOptions {
  book: () => Book | null;
  engine: () => ReaderEngine | null;
  toc: () => ReaderTocItem[];
  location: () => ReaderLocation | null;
  isPdf: () => boolean;
  /** 当前书籍 id，用于按书读写定位历史；不传则不记录 */
  bookId?: () => string | null;
  toast: (message: string, type?: 'info' | 'success' | 'error') => void;
  /** 打开面板前先收起目录/显示/标注/AI，避免两个侧栏叠在一起 */
  beforeOpen: () => void;
  /** 跨书候选：跳到另一本书的阅读页，由目标页重新定位并闪烁 */
  openBookAt?: (bookId: string, query: string, percent: number | null, chapterTitle: string | null) => void;
}

const CHINESE_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 1~999 的阿拉伯数字转中文，用来匹配「第十二章」这类目录标题。 */
function toChineseNumber(value: number): string {
  if (value <= 0 || value > 999) return String(value);
  if (value < 10) return CHINESE_DIGITS[value];
  if (value < 20) return `十${value % 10 ? CHINESE_DIGITS[value % 10] : ''}`;
  if (value < 100) {
    const tens = Math.floor(value / 10);
    return `${CHINESE_DIGITS[tens]}十${value % 10 ? CHINESE_DIGITS[value % 10] : ''}`;
  }
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  if (!rest) return `${CHINESE_DIGITS[hundreds]}百`;
  return `${CHINESE_DIGITS[hundreds]}百${rest < 10 ? `零${CHINESE_DIGITS[rest]}` : toChineseNumber(rest)}`;
}

/** 章节号候选写法：既匹配「第12章」，也匹配「第十二章」「Chapter 12」。 */
function chapterPatterns(index: number): string[] {
  return [
    `第${index}章`,
    `第${toChineseNumber(index)}章`,
    `${index}章`,
    `chapter${index}`,
    `ch${index}`,
  ];
}

function findChapter(items: ReaderTocItem[], index: number): ReaderTocItem | null {
  const patterns = chapterPatterns(index);
  for (const item of items) {
    const label = item.label.replace(/\s+/g, '').toLowerCase();
    if (patterns.some((pattern) => label.startsWith(pattern))) return item;
  }
  for (const item of items) {
    const label = item.label.replace(/\s+/g, '').toLowerCase();
    if (patterns.some((pattern) => label.includes(pattern))) return item;
  }
  // 目录标题不规范时按序号兜底。
  const top = items.filter((item) => item.depth === 0);
  return top[index - 1] ?? items[index - 1] ?? null;
}

/** 把候选按命中位置合并去重：同一书内目标相同或 excerpt 相同的只留分高的。 */
function dedupeHits(hits: LocateHit[], limit: number): LocateHit[] {
  const sorted = [...hits].sort((a, b) => b.score - a.score);
  const kept: LocateHit[] = [];
  for (const hit of sorted) {
    const duplicate = kept.some(
      (item) =>
        (item.target && hit.target && item.target === hit.target && item.percent === hit.percent) ||
        (item.excerpt && item.excerpt === hit.excerpt && item.excerptSpan?.start === hit.excerptSpan?.start),
    );
    if (duplicate) continue;
    kept.push(hit);
    if (kept.length >= limit) break;
  }
  return kept;
}

function dedupeCrossHits(hits: CrossBookHit[], limit: number): CrossBookHit[] {
  const sorted = [...hits].sort((a, b) => b.score - a.score);
  const kept: CrossBookHit[] = [];
  for (const hit of sorted) {
    const duplicate = kept.some(
      (item) =>
        item.bookId === hit.bookId &&
        ((item.position !== undefined && hit.position !== undefined && Math.abs(item.position - hit.position) < 32) ||
          (item.excerpt === hit.excerpt && item.excerptSpan?.start === hit.excerptSpan?.start)),
    );
    if (duplicate) continue;
    kept.push(hit);
    if (kept.length >= limit) break;
  }
  return kept;
}

/**
 * 文本定位面板：输入解析、候选列表、跳转与闪烁；P2 增加书库范围与 AI 大意关键词。
 * 面板打开或只浏览候选时不碰阅读位置；只有真正跳转才 display()（会更新进度，属预期）。
 */
export function useTextLocate(options: UseTextLocateOptions) {
  const open = ref(false);
  const query = ref('');
  const scope = ref<LocateScope>('book');
  const busy = ref(false);
  const status = ref<LocateStatus>('idle');
  const message = ref('');
  const candidates = ref<LocateCandidate[]>([]);
  const nearMisses = ref<LocateCandidate[]>([]);
  const activeIndex = ref(0);
  const short = ref(false);
  /** 首次建索引 / 跨书检索的进度；空闲时为 null */
  const progress = ref<{ done: number; total: number } | null>(null);
  /** 当前阶段说明（如「正在检索《书名》…」） */
  const progressStage = ref('');
  /** 单本内部进度细节（如「正在读取《书名》 12 / 100 页」） */
  const progressDetail = ref('');
  /** 非错误提示（例如取消检索） */
  const notice = ref('');
  /** 正在导出定位结果 */
  const exporting = ref(false);
  /** 按书保存的最近 5 条定位记录 */
  const history = ref<LocateHistoryEntry[]>([]);
  /** 本次输入来自剪贴板自动填入（显示提示） */
  const clipboardFilled = ref(false);
  /** AI 辅助开关：默认关闭，每次打开面板都需要用户重新显式开启 */
  const aiAssist = ref(false);
  /** 最近一次 AI 生成的关键词（展示给用户核对） */
  const aiKeywords = ref<string[]>([]);
  /** 跨书跳过的书与原因（超限/无文本等） */
  const skippedNote = ref('');
  /** 最近一次提交的原始输入，用于给候选命中记历史 */
  let submittedText = '';
  /** 请求代号：新搜索或关闭面板后旧异步结果直接丢弃 */
  let requestToken = 0;
  let librarySignal: { aborted: boolean } | null = null;
  let bookSignal: { aborted: boolean } | null = null;
  let aiCancel: (() => Promise<void>) | null = null;

  const hasResults = computed(() => candidates.value.length > 0);
  const canExport = computed(() => candidates.value.length > 0 || nearMisses.value.length > 0);
  const canJump = computed(() => Boolean(options.engine()) || Boolean(options.openBookAt));
  const progressPercent = computed(() => {
    const value = progress.value;
    if (!value || value.total <= 0) return 0;
    return Math.min(100, Math.round((value.done / value.total) * 100));
  });

  function resetResult() {
    status.value = 'idle';
    candidates.value = [];
    nearMisses.value = [];
    activeIndex.value = 0;
    short.value = false;
    progress.value = null;
    progressStage.value = '';
    progressDetail.value = '';
    notice.value = '';
    skippedNote.value = '';
  }

  function cancelActive() {
    requestToken += 1;
    if (bookSignal) {
      bookSignal.aborted = true;
      bookSignal = null;
    }
    if (librarySignal) {
      librarySignal.aborted = true;
      librarySignal = null;
    }
    if (aiCancel) {
      const cancel = aiCancel;
      aiCancel = null;
      void cancel();
    }
  }

  async function loadHistory() {
    const id = options.bookId?.() ?? null;
    if (!id) {
      history.value = [];
      return;
    }
    const entries = await listLocateHistory(id);
    history.value = entries;
  }

  function recordHistory(
    text: string,
    kind: LocateHistoryKind,
    target: string,
    chapterTitle: string | null,
    percent: number | null,
  ) {
    const bookId = options.bookId?.() ?? null;
    const queryText = text.trim();
    if (!bookId || !queryText) return;
    void addLocateHistory({ bookId, query: queryText, kind, target, chapterTitle, percent });
  }

  /** 打开面板时若剪贴板像正文且输入框为空，自动填入并给出提示；读取被拒绝则静默跳过。 */
  async function fillFromClipboard() {
    clipboardFilled.value = false;
    if (query.value.trim()) return;
    let raw: string;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) return;
      raw = await navigator.clipboard.readText();
    } catch {
      return;
    }
    if (!open.value || query.value.trim()) return;
    const text = raw.trim();
    if (!looksLikeProse(text)) return;
    query.value = text;
    clipboardFilled.value = true;
  }

  function toCandidate(hit: LocateHit): LocateCandidate {
    const span = hit.excerptSpan;
    const before = span ? hit.excerpt.slice(0, span.start) : hit.excerpt;
    const match = span ? hit.excerpt.slice(span.start, span.end) : '';
    const after = span ? hit.excerpt.slice(span.end) : '';
    return {
      hit,
      chapterTitle: hit.chapterTitle ?? (options.isPdf() ? '第 1 页' : '正文'),
      percentText: hit.percent === null ? '' : `${Math.round(hit.percent * 100)}%`,
      before,
      match,
      after,
      exact: hit.exact,
      scoreText: `${Math.round(hit.score * 100)}%`,
    };
  }

  function toCrossCandidate(cross: CrossBookHit): LocateCandidate {
    const span = cross.excerptSpan;
    const before = span ? cross.excerpt.slice(0, span.start) : cross.excerpt;
    const match = span ? cross.excerpt.slice(span.start, span.end) : '';
    const after = span ? cross.excerpt.slice(span.end) : '';
    const hit: LocateHit = {
      target: '',
      chapterTitle: cross.chapterTitle,
      percent: cross.percent,
      excerpt: cross.excerpt,
      excerptSpan: cross.excerptSpan,
      score: cross.score,
      exact: cross.exact,
      nearMiss: cross.nearMiss,
    };
    return {
      hit,
      chapterTitle: cross.chapterTitle ?? '正文',
      percentText: cross.percent === null ? '' : `${Math.round(cross.percent * 100)}%`,
      before,
      match,
      after,
      exact: cross.exact,
      scoreText: `${Math.round(cross.score * 100)}%`,
      bookId: cross.bookId,
      bookTitle: cross.bookTitle,
      source: 'library',
    };
  }

  function reset() {
    resetResult();
    message.value = '';
    aiKeywords.value = [];
  }

  /** 显式取消正在进行的检索 / AI 关键词生成；旧任务的异步结果会按 token 丢弃。 */
  function cancel() {
    if (!busy.value) return;
    cancelActive();
    busy.value = false;
    progress.value = null;
    progressStage.value = '';
    progressDetail.value = '';
    status.value = 'idle';
    notice.value = '已取消本次定位。';
  }

  function openPanel() {
    cancelActive();
    options.beforeOpen();
    open.value = true;
    // 每次打开面板回到「全书」并关闭 AI，避免上次的书库/大意模式意外沿用。
    scope.value = 'book';
    aiAssist.value = false;
    reset();
    void loadHistory();
    void fillFromClipboard();
  }

  function close() {
    cancelActive();
    open.value = false;
    busy.value = false;
    aiAssist.value = false;
    reset();
  }

  function toggle() {
    if (open.value) close();
    else openPanel();
  }

  function describe(hit: LocateHit): string {
    const chapter = hit.chapterTitle ?? (hit.page ? `第 ${hit.page} 页` : '正文');
    return hit.percent === null ? chapter : `${chapter} · ${Math.round(hit.percent * 100)}%`;
  }

  async function jumpTo(candidate: LocateCandidate) {
    if (candidate.source === 'library' && candidate.bookId) {
      if (busy.value) return;
      if (!options.openBookAt) {
        options.toast('当前环境不支持打开其他书籍。', 'error');
        return;
      }
      const text = submittedText;
      const percent = candidate.hit.percent;
      const chapter = candidate.hit.chapterTitle;
      const title = candidate.bookTitle ?? '另一本书';
      close();
      options.toast(`正在打开《${title}》…`, 'info');
      options.openBookAt(candidate.bookId, text, percent, chapter);
      return;
    }
    const engine = options.engine();
    if (!engine || busy.value) return;
    busy.value = true;
    close();
    try {
      // 面板先关闭，等布局回稳再滚动，避免测量到带侧栏的宽度。
      await nextTick();
      await engine.display(candidate.hit.target);
      engine.flash?.(candidate.hit);
      recordHistory(submittedText, 'text', candidate.hit.target, candidate.hit.chapterTitle, candidate.hit.percent);
      options.toast(`已定位到 ${describe(candidate.hit)}`, 'success');
    } catch (err) {
      options.toast(`无法跳转到该位置：${errorMessage(err)}`, 'error');
    } finally {
      busy.value = false;
    }
  }

  async function jumpPercent(percent: number) {
    const engine = options.engine();
    if (!engine) return;
    if (!engine.locatePercent) {
      status.value = 'error';
      message.value = '当前格式不支持按百分比跳转。';
      return;
    }
    busy.value = true;
    try {
      const hit = await engine.locatePercent(percent);
      if (!hit) {
        status.value = 'error';
        message.value = '这本书没有可用的百分比位置。';
        return;
      }
      close();
      recordHistory(submittedText, 'percent', hit.target, hit.chapterTitle, hit.percent ?? percent);
      options.toast(`已跳到 ${Math.round(percent * 100)}%`, 'success');
    } catch (err) {
      status.value = 'error';
      message.value = `按百分比跳转失败：${errorMessage(err)}`;
    } finally {
      busy.value = false;
    }
  }

  async function jumpChapter(index: number) {
    const engine = options.engine();
    if (!engine) return;
    const item = findChapter(options.toc(), index);
    if (!item) {
      status.value = 'error';
      message.value = `这本书没有找到第 ${index} 章。`;
      return;
    }
    busy.value = true;
    try {
      close();
      await nextTick();
      await engine.display(item.href);
      recordHistory(submittedText, 'chapter', item.href, item.label, null);
      options.toast(`已跳到 ${item.label}`, 'success');
    } catch (err) {
      options.toast(`无法跳到该章节：${errorMessage(err)}`, 'error');
    } finally {
      busy.value = false;
    }
  }

  async function jumpPage(page: number) {
    const engine = options.engine();
    if (!engine) return;
    if (!options.isPdf()) {
      status.value = 'error';
      message.value = '只有 PDF 支持按页码跳转，这本书请用「第 12 章」或粘贴原文。';
      return;
    }
    const total = options.location()?.totalPages ?? null;
    if (total && page > total) {
      status.value = 'error';
      message.value = `这本书只有 ${total} 页。`;
      return;
    }
    busy.value = true;
    try {
      close();
      await nextTick();
      await engine.display(`page:${page}`);
      recordHistory(submittedText, 'page', `page:${page}`, `第 ${page} 页`, null);
      options.toast(`已跳到第 ${page} 页`, 'success');
    } catch (err) {
      options.toast(`无法跳到该页：${errorMessage(err)}`, 'error');
    } finally {
      busy.value = false;
    }
  }

  /** 当前书内匹配（全书/本章）；错误码统一转换为面板提示。 */
  async function searchBook(text: string) {
    const engine = options.engine();
    if (!engine) return;
    if (!engine.locateText) {
      status.value = 'error';
      message.value = '当前格式暂不支持文本定位。';
      return;
    }
    const token = ++requestToken;
    const trimmed = text.length > QUERY_LIMIT ? text.slice(0, QUERY_LIMIT) : text;
    const activeScope = scope.value === 'chapter' ? 'chapter' : 'book';
    const signal = { aborted: false };
    bookSignal = signal;
    busy.value = true;
    resetResult();
    message.value = trimmed.length < text.length ? `内容较长，只匹配前 ${QUERY_LIMIT} 字。` : '';
    try {
      // 进度条只用于首次建索引的慢任务：0/total 时亮起，节流刷新，结束后清除。
      let lastTick = 0;
      let lastDetailTick = 0;
      const onProgress = (done: number, total: number) => {
        if (token !== requestToken) return;
        const now = Date.now();
        if (done === 0 || done >= total || now - lastTick > 80) {
          lastTick = now;
          progress.value = { done: Math.min(total, Math.round(done)), total };
        }
      };
      const onDetail = (label: string) => {
        if (token !== requestToken) return;
        const now = Date.now();
        if (now - lastDetailTick > 80) {
          lastDetailTick = now;
          progressDetail.value = label;
        }
      };
      const hits = await engine.locateText(trimmed, { scope: activeScope, limit: 5, onProgress, onDetail, signal });
      if (token !== requestToken) return;
      const matched = hits.filter((hit) => !hit.nearMiss);
      const near = hits.filter((hit) => hit.nearMiss);
      if (matched.length) {
        candidates.value = matched.map(toCandidate);
        status.value = 'ready';
        short.value = matched.length >= 5 && text.replace(/\s/g, '').length < 12;
        return;
      }
      nearMisses.value = near.slice(0, 3).map(toCandidate);
      status.value = 'empty';
    } catch (err) {
      if (token !== requestToken) return;
      if (errorCode(err) === 'LOCATE_ABORTED') return;
      status.value = 'error';
      const code = errorCode(err);
      message.value =
        code === 'UNSUPPORTED_NO_TEXT_LAYER'
          ? '该 PDF 没有文字层（扫描版），暂不支持文本定位。可先用外部 OCR 工具生成带文字层的 PDF 后再试。'
          : `定位失败：${errorMessage(err)}`;
    } finally {
      if (bookSignal === signal) bookSignal = null;
      if (token === requestToken) {
        busy.value = false;
        progress.value = null;
        progressDetail.value = '';
      }
    }
  }

  /** 跨书检索：书库其他书（不含当前这本）里找原文。 */
  async function searchLibrary(text: string) {
    if (!options.openBookAt) {
      status.value = 'error';
      message.value = '当前环境不支持跨书打开。';
      return;
    }
    const token = ++requestToken;
    const trimmed = text.length > QUERY_LIMIT ? text.slice(0, QUERY_LIMIT) : text;
    busy.value = true;
    resetResult();
    message.value = trimmed.length < text.length ? `内容较长，只匹配前 ${QUERY_LIMIT} 字。` : '';
    const signal = { aborted: false };
    librarySignal = signal;
    progressStage.value = '正在准备书库检索…';
    try {
      const books = await listBooks();
      let lastTick = 0;
      let lastDetail = 0;
      const result = await searchLibraryLocate(books, {
        query: trimmed,
        excludeBookId: options.bookId?.() ?? null,
        limit: 5,
        signal,
        onStage: (label) => {
          if (token === requestToken) {
            progressStage.value = label;
            progressDetail.value = '';
          }
        },
        onDetail: (label) => {
          if (token !== requestToken) return;
          const now = Date.now();
          if (now - lastDetail > 80) {
            lastDetail = now;
            progressDetail.value = label;
          }
        },
        onProgress: (done, total) => {
          if (token !== requestToken) return;
          const now = Date.now();
          if (done === 0 || done >= total || now - lastTick > 80) {
            lastTick = now;
            progress.value = { done: Math.min(total, Math.round(done)), total };
          }
        },
      });
      if (token !== requestToken) return;
      applyLibraryResult(result);
    } catch (err) {
      if (token !== requestToken) return;
      status.value = 'error';
      message.value = `书库检索失败：${errorMessage(err)}`;
    } finally {
      if (token === requestToken) {
        busy.value = false;
        progress.value = null;
        progressStage.value = '';
        progressDetail.value = '';
        librarySignal = null;
      }
    }
  }

  function applyLibraryResult(result: CrossBookSearchResult) {
    if (result.skipped.length) {
      const first = result.skipped.slice(0, 2).map((item) => `《${item.bookTitle}》${item.reason}`);
      skippedNote.value =
        result.skipped.length > 2
          ? `已跳过 ${result.skipped.length} 本：${first.join('；')} 等`
          : `已跳过：${first.join('；')}`;
    }
    if (result.hits.length) {
      candidates.value = result.hits.map(toCrossCandidate);
      status.value = 'ready';
      return;
    }
    nearMisses.value = result.nearMisses.map(toCrossCandidate);
    status.value = 'empty';
    if (!result.totalBooks) {
      message.value = '书库里没有其他可检索的书。';
    } else if (!result.searchedBooks) {
      message.value = '书库里的其他书暂时无法提取文本，未完成检索。';
    }
  }

  /** AI 关键词在当前书内逐个匹配后合并；无关键词命中时用第一轮 nearMiss 兜底。 */
  async function searchBookWithKeywords(keywords: string[], token: number, signal: { aborted: boolean }) {
    const engine = options.engine();
    if (!engine?.locateText) {
      status.value = 'error';
      message.value = '当前格式暂不支持文本定位。';
      return;
    }
    const activeScope = scope.value === 'chapter' ? 'chapter' : 'book';
    const hits: LocateHit[] = [];
    const near: LocateHit[] = [];
    let lastTick = 0;
    let lastDetailTick = 0;
    const onProgress = (done: number, total: number) => {
      if (token !== requestToken) return;
      const now = Date.now();
      if (done === 0 || done >= total || now - lastTick > 80) {
        lastTick = now;
        progress.value = { done: Math.min(total, Math.round(done)), total };
      }
    };
    const onDetail = (label: string) => {
      if (token !== requestToken) return;
      const now = Date.now();
      if (now - lastDetailTick > 80) {
        lastDetailTick = now;
        progressDetail.value = label;
      }
    };
    for (const keyword of keywords) {
      if (token !== requestToken || signal.aborted) return;
      progressStage.value = `正在使用关键词「${keyword}」匹配…`;
      const found = await engine.locateText(keyword, { scope: activeScope, limit: 3, onProgress, onDetail, signal });
      if (token !== requestToken) return;
      for (const hit of found) {
        if (hit.nearMiss) near.push(hit);
        else hits.push(hit);
      }
    }
    const merged = dedupeHits(hits, 5);
    if (merged.length) {
      candidates.value = merged.map(toCandidate);
      status.value = 'ready';
      return;
    }
    nearMisses.value = dedupeHits(near, 3).map(toCandidate);
    status.value = 'empty';
  }

  /** AI 关键词在书库范围逐个检索后合并。 */
  async function searchLibraryWithKeywords(keywords: string[], token: number, signal: { aborted: boolean }) {
    const books = await listBooks();
    const hits: CrossBookHit[] = [];
    const near: CrossBookHit[] = [];
    const skipped: CrossBookSearchResult['skipped'] = [];
    let searchedBooks = 0;
    let totalBooks = 0;
    for (const keyword of keywords) {
      if (token !== requestToken) return;
      progressStage.value = `正在用关键词「${keyword}」检索书库…`;
      progressDetail.value = '';
      let lastDetail = 0;
      const result = await searchLibraryLocate(books, {
        query: keyword,
        excludeBookId: options.bookId?.() ?? null,
        limit: 3,
        signal,
        onStage: (label) => {
          if (token === requestToken) progressDetail.value = label;
        },
        onDetail: (label) => {
          if (token !== requestToken) return;
          const now = Date.now();
          if (now - lastDetail > 80) {
            lastDetail = now;
            progressDetail.value = label;
          }
        },
        onProgress: (done, total) => {
          if (token !== requestToken) return;
          progress.value = {
            done: Math.min(total, Math.round(done)),
            total: total || 1,
          };
        },
      });
      if (token !== requestToken) return;
      hits.push(...result.hits);
      near.push(...result.nearMisses);
      searchedBooks = Math.max(searchedBooks, result.searchedBooks);
      totalBooks = Math.max(totalBooks, result.totalBooks);
      for (const item of result.skipped) {
        if (!skipped.some((prev) => prev.bookTitle === item.bookTitle && prev.reason === item.reason)) {
          skipped.push(item);
        }
      }
    }
    applyLibraryResult({
      hits: dedupeCrossHits(hits, 5),
      nearMisses: near.length ? dedupeCrossHits(near, 3) : [],
      skipped,
      searchedBooks,
      totalBooks,
    });
  }

  /** AI 辅助：把大意描述交给 AI 生成关键词，再回本地匹配；仅发送用户输入的大意。 */
  async function runAiAssist(description: string) {
    const token = ++requestToken;
    busy.value = true;
    resetResult();
    aiKeywords.value = [];
    message.value = '';
    progressStage.value = '正在请 AI 把大意转成检索关键词…';
    try {
      const keywords = await generateLocateKeywords({
        description,
        onStream: (cancel) => {
          aiCancel = cancel;
        },
      });
      aiCancel = null;
      if (token !== requestToken) return;
      aiKeywords.value = keywords;
      progressStage.value = '正在用 AI 关键词在本机匹配…';
      if (scope.value === 'library') {
        const signal = { aborted: false };
        librarySignal = signal;
        await searchLibraryWithKeywords(keywords, token, signal);
        if (token === requestToken) librarySignal = null;
      } else {
        const signal = { aborted: false };
        bookSignal = signal;
        await searchBookWithKeywords(keywords, token, signal);
        if (bookSignal === signal) bookSignal = null;
      }
    } catch (err) {
      if (token !== requestToken) return;
      status.value = 'error';
      const code = errorCode(err);
      message.value =
        code === 'AI_KEY_MISSING' || code === 'AI_CANCELLED' || code === 'AI_NO_KEYWORDS'
          ? errorMessage(err)
          : code === 'EMPTY_DESCRIPTION' || code === 'DESCRIPTION_TOO_LONG'
            ? errorMessage(err)
            : `AI 辅助定位失败：${errorMessage(err)}`;
    } finally {
      if (token === requestToken) {
        busy.value = false;
        progress.value = null;
        progressStage.value = '';
        progressDetail.value = '';
        aiCancel = null;
      }
    }
  }

  async function search(text: string) {
    if (scope.value === 'library') await searchLibrary(text);
    else await searchBook(text);
  }

  /** 提交输入：先解析百分比/章节/页码；AI 开启且为文本时先转关键词；书库范围只做原文匹配。 */
  async function submit() {
    if (busy.value) return;
    notice.value = '';
    const value = query.value.trim();
    if (!value) {
      status.value = 'error';
      message.value = '请先粘贴一段原文，或输入章节号、页码。';
      return;
    }
    clipboardFilled.value = false;
    submittedText = value;
    const intent = parseLocateInput(value);
    if (scope.value === 'library') {
      if (intent.kind !== 'text') {
        status.value = 'error';
        message.value = '书库范围只支持原文匹配；章节、页码或百分比请切回「全书 / 本章」再跳转。';
        return;
      }
      if (aiAssist.value) await runAiAssist(value);
      else await searchLibrary(value);
      return;
    }
    if (aiAssist.value && intent.kind === 'text') {
      await runAiAssist(value);
      return;
    }
    if (intent.kind === 'percent') {
      await jumpPercent(intent.percent);
      return;
    }
    if (intent.kind === 'chapter') {
      await jumpChapter(intent.index);
      return;
    }
    if (intent.kind === 'page') {
      await jumpPage(intent.page);
      return;
    }
    await searchBook(intent.query);
  }

  /**
   * 从跨书跳转进入目标书后调用：按原查询重新在本书全书范围定位，
   * 用跨书候选的百分比/章节名选最接近的一条并跳转闪烁。
   */
  async function resumeFromQuery(text: string, percent: number | null, chapterTitle: string | null) {
    if (busy.value || !options.engine()) return;
    const value = text.trim();
    if (!value) return;
    clipboardFilled.value = false;
    query.value = value;
    submittedText = value;
    scope.value = 'book';
    aiAssist.value = false;
    await searchBook(value);
    if (!candidates.value.length) {
      options.toast('未在这本书中找到这段文字，可能版本不同。', 'error');
      return;
    }
    let best = candidates.value[0];
    if (percent !== null && Number.isFinite(percent)) {
      let diff = Number.POSITIVE_INFINITY;
      for (const candidate of candidates.value) {
        const valuePercent = candidate.hit.percent;
        if (valuePercent === null) continue;
        const current = Math.abs(valuePercent - percent);
        if (current < diff) {
          diff = current;
          best = candidate;
        }
      }
    } else if (chapterTitle) {
      const matched = candidates.value.find((candidate) => candidate.hit.chapterTitle === chapterTitle);
      if (matched) best = matched;
    }
    await jumpTo(best);
  }

  /** 导出用标签：全书/本章/书库，与面板按钮一致。 */
  function scopeLabel(): string {
    if (scope.value === 'library') return '书库';
    return scope.value === 'chapter' ? '本章' : '全书';
  }

  function buildExportPayload() {
    const now = new Date();
    const bookTitle = options.book()?.title ?? '';
    const content = formatLocateExport({
      bookTitle,
      query: submittedText || query.value,
      scopeLabel: scopeLabel(),
      exportedAt: now,
      candidates: candidates.value,
      nearMisses: nearMisses.value,
      skippedNote: skippedNote.value || undefined,
      aiKeywords: aiKeywords.value,
    });
    return { content, fileName: buildExportFileName(bookTitle, now) };
  }

  /** 复制当前候选/近似段落为 Markdown 到剪贴板。 */
  async function copyResults() {
    if (!canExport.value) return;
    const { content } = buildExportPayload();
    const ok = await copyLocateExport(content);
    options.toast(ok ? '已复制定位结果到剪贴板' : '复制失败：没有剪贴板权限', ok ? 'success' : 'error');
  }

  /** 弹出保存对话框，把当前候选/近似段落导出为 .md / .txt。 */
  async function exportResults() {
    if (exporting.value || !canExport.value) return;
    exporting.value = true;
    try {
      const { content, fileName } = buildExportPayload();
      const result = await saveLocateExport(content, fileName);
      if (result.cancelled) return;
      const name = (result.path ?? '').split(/[\\/]/).pop() || '定位结果';
      options.toast(`已导出定位结果：${name}`, 'success');
    } catch (err) {
      options.toast(`导出定位结果失败：${errorMessage(err)}`, 'error');
    } finally {
      exporting.value = false;
    }
  }

  function moveActive(delta: number) {
    if (!candidates.value.length) return;
    const total = candidates.value.length;
    activeIndex.value = (activeIndex.value + delta + total) % total;
  }

  function confirmActive() {
    const candidate = candidates.value[activeIndex.value];
    if (candidate) void jumpTo(candidate);
  }

  /** 点历史记录：把输入填回去并立刻重新定位。 */
  function useHistory(entry: LocateHistoryEntry) {
    if (busy.value) return;
    clipboardFilled.value = false;
    query.value = entry.query;
    void submit();
  }

  return {
    open,
    query,
    scope,
    busy,
    status,
    message,
    candidates,
    nearMisses,
    activeIndex,
    short,
    progress,
    progressStage,
    progressDetail,
    progressPercent,
    notice,
    exporting,
    canExport,
    history,
    clipboardFilled,
    aiAssist,
    aiKeywords,
    skippedNote,
    hasResults,
    canJump,
    openPanel,
    close,
    toggle,
    submit,
    cancel,
    search,
    copyResults,
    exportResults,
    jumpTo,
    jumpChapter,
    jumpPage,
    jumpPercent,
    moveActive,
    confirmActive,
    useHistory,
    resumeFromQuery,
    reset,
  };
}

export type TextLocateSession = ReturnType<typeof useTextLocate>;