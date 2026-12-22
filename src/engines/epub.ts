import ePub from 'epubjs';
import type { Book as EpubBook, Location, NavItem, Rendition } from 'epubjs';
import type {
  Annotation,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';
import type { OpenEpubOptions, LocateHit, LocateOptions, ReaderEngine, ReaderFlow } from '@/engines/reader';
import {
  createTextIndex,
  excerptAround,
  normIndexOf,
  rawSpan,
  searchIndex,
  type LocateMatch,
  type TextIndex,
} from '@/services/textLocate';
import { readTextCache, writeTextCache } from '@/services/textCache';

const READER_FONT = '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "SimSun", serif';

const HIGHLIGHT_FILL: Record<string, string> = {
  yellow: '#f2d98b',
  green: '#bfd8c2',
  blue: '#b9cfe4',
  pink: '#e8c4c8',
  purple: '#cfc3e2',
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDarkBackground(color: string): boolean {
  const match = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return false;
  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.45;
}

function cleanHref(href: string): string {
  return href.split('#')[0].replace(/^\.\//, '');
}

function hrefBase(href: string): string {
  const clean = cleanHref(href);
  return clean.split('/').pop() ?? clean;
}

function flattenToc(items: NavItem[], depth = 0): ReaderTocItem[] {
  return items.flatMap((item, index) => {
    const label = (item.label || '').replace(/\s+/g, ' ').trim() || '未命名章节';
    const href = item.href || '';
    const current: ReaderTocItem = {
      id: `${item.id || href}-${depth}-${index}`,
      label,
      href,
      depth,
    };
    return [current, ...flattenToc(item.subitems ?? [], depth + 1)];
  });
}

function applyTheme(rendition: Rendition, style: ReaderStyle) {
  rendition.themes.default({
    'html, body': {
      'background-color': style.background,
      color: style.foreground,
    },
    body: {
      'max-width': '36em',
      margin: '0 auto',
      padding: '0 48px',
      'font-family': READER_FONT,
      'font-size': `${style.fontSize}px`,
      'line-height': String(style.lineHeight),
      'user-select': 'text',
      '-webkit-user-select': 'text',
    },
    p: {
      margin: '0 0 1em',
      'text-align': 'justify',
      'text-indent': '0',
    },
    'h1, h2, h3, h4, h5, h6': {
      color: style.foreground,
      'line-height': '1.4',
      margin: '1.4em 0 0.7em',
    },
    a: { color: style.accent },
    img: { 'max-width': '100%', height: 'auto' },
    blockquote: {
      color: style.muted,
      'border-left': `2px solid ${style.accent}`,
      margin: '1em 0',
      padding: '0 0 0 1em',
    },
  });
  rendition.themes.override('background-color', style.background, true);
  rendition.themes.override('color', style.foreground, true);
  rendition.themes.override('font-family', READER_FONT, true);
  rendition.themes.override('font-size', `${style.fontSize}px`, true);
  rendition.themes.override('line-height', String(style.lineHeight), true);
  rendition.themes.update('default');
}

/** epub.js 的 Section 只用到这几项，避免依赖内部类型路径。 */
interface EpubSectionLike {
  index: number;
  href: string;
  linear?: boolean;
  cfiFromRange(range: Range): string;
}

/** 单章抽取结果：文本、文本节点偏移表与所属文档，用于文本 → Range → CFI。 */
interface SectionText {
  section: EpubSectionLike;
  doc: Document;
  text: string;
  nodes: Array<{ node: Text; start: number; end: number }>;
}

interface BookTextEntry {
  href: string;
  index: number;
  title: string | null;
  rawStart: number;
  rawEnd: number;
  normStart: number;
  normEnd: number;
}

interface BookTextBundle {
  index: TextIndex;
  entries: BookTextEntry[];
}

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'blockquote',
  'li',
  'ul',
  'ol',
  'dl',
  'dt',
  'dd',
  'tr',
  'td',
  'th',
  'figure',
  'figcaption',
  'pre',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);

/**
 * 从章节文档抽纯文本：块级元素之间插入换行，`<br>` 也当换行，
 * 同时记录每个文本节点的偏移，命中后可反查出节点与节点内偏移。
 */
function extractDocumentText(doc: Document): { text: string; nodes: Array<{ node: Text; start: number; end: number }> } {
  const chunks: string[] = [];
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  let length = 0;
  let lastChar = '';

  const emitText = (value: string) => {
    if (!value) return;
    chunks.push(value);
    length += value.length;
    lastChar = value[value.length - 1];
  };
  const emitBreak = () => {
    if (!length || lastChar === '\n') return;
    chunks.push('\n');
    length += 1;
    lastChar = '\n';
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text;
      if (!text.data) return;
      nodes.push({ node: text, start: length, end: length + text.data.length });
      emitText(text.data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'head' || tag === 'title') return;
    if (tag === 'br') {
      emitBreak();
      return;
    }
    const block = BLOCK_TAGS.has(tag);
    if (block) emitBreak();
    for (const child of Array.from(element.childNodes)) walk(child);
    if (block) emitBreak();
  };

  const root = doc.body ?? doc.documentElement;
  if (root) {
    for (const child of Array.from(root.childNodes)) walk(child);
  }
  return { text: chunks.join(''), nodes };
}

/** 文本偏移 → { 文本节点, 节点内偏移 }；落在分隔符上时吸附到前一个节点末尾。 */
function pointAt(
  nodes: Array<{ node: Text; start: number; end: number }>,
  offset: number,
): { node: Text; offset: number } | null {
  if (!nodes.length) return null;
  let low = 0;
  let high = nodes.length - 1;
  let found = nodes[0];
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (nodes[mid].start <= offset) {
      found = nodes[mid];
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return { node: found.node, offset: Math.min(found.node.length, Math.max(0, offset - found.start)) };
}

interface EpubViewManager {
  container?: HTMLElement;
  settings?: { overflow?: string };
  stage?: { overflow?: (value: string) => void };
  clear?: () => void;
}

class EpubReader implements ReaderEngine {
  readonly toc: ReaderTocItem[];
  private readonly book: EpubBook;
  private readonly rendition: Rendition;
  private readonly listeners = new Set<(location: ReaderLocation) => void>();
  private readonly keyListeners = new Set<(event: KeyboardEvent) => void>();
  private readonly selectionListeners = new Set<(selection: ReaderSelection | null) => void>();
  private readonly annotationListeners = new Set<(id: string) => void>();
  private readonly annotationHoverListeners = new Set<(hover: ReaderAnnotationHover | null) => void>();
  private readonly onRelocated = (raw: Location) => {
    if (this.suppressRelocate) return;
    this.emit(raw);
  };
  private readonly onSelected = (cfiRange: string, contents: unknown) => this.emitSelection(cfiRange, contents);
  private readonly onHostWheel = (event: WheelEvent) => this.handleWheel(event);
  private readonly hostContainer: HTMLElement;
  private flowMode: ReaderFlow;
  /** 重排/缩放期间屏蔽中间 relocated，防止把临时位置当成进度写入。 */
  private suppressRelocate = false;
  private relayoutToken = 0;
  private lastResizeWidth = 0;
  private lastResizeHeight = 0;
  private lastWheelAt = 0;
  private chapterTurnPending = false;
  private readonly applied = new Map<string, { anchor: string; element?: SVGElement }>();
  private destroyed = false;
  private locationsReady = false;
  private selection: Selection | null = null;
  private hoveredId: string | null = null;
  private style: ReaderStyle;
  private currentAnnotations: Annotation[] = [];
  /** 每章抽取的纯文本与节点表；值为 null 表示该章抽取失败，避免反复重试 */
  private readonly sectionTexts = new Map<string, SectionText | null>();
  private readonly sections = new Map<string, EpubSectionLike>();
  private bookText: BookTextBundle | null = null;
  private bookTextPending: Promise<BookTextBundle> | null = null;
  private flashCfi: string | null = null;
  private flashTimer = 0;
  private flashRetry = 0;
  private readonly cacheKey: string | null;
  /** 磁盘缓存读到的各章纯文本（href → text）；建全书文本时优先使用，省去逐章解析 XHTML */
  private readonly cachedSectionTexts = new Map<string, string>();
  private cacheLoaded = false;

  constructor(
    book: EpubBook,
    rendition: Rendition,
    toc: ReaderTocItem[],
    style: ReaderStyle,
    cacheKey: string | null,
    container: HTMLElement,
    flow: ReaderFlow,
  ) {
    this.book = book;
    this.rendition = rendition;
    this.toc = toc;
    this.style = style;
    this.cacheKey = cacheKey;
    this.hostContainer = container;
    this.flowMode = flow;
    this.rendition.on('relocated', this.onRelocated);
    this.rendition.on('selected', this.onSelected);
    this.hostContainer.addEventListener('wheel', this.onHostWheel, { passive: false });
  }

  private currentCfi(): string | null {
    try {
      const current = this.rendition.currentLocation() as unknown as Location;
      return current?.start?.cfi ?? null;
    } catch {
      return null;
    }
  }

  private managerInternal(): EpubViewManager | null {
    return (this.rendition as unknown as { manager?: EpubViewManager }).manager ?? null;
  }

  private scroller(): HTMLElement | null {
    const container = this.managerInternal()?.container;
    if (container) return container;
    return this.hostContainer.querySelector<HTMLElement>('.epub-container');
  }

  /** epub.js 的默认 manager 在渲染时直接读取 settings.overflow，切换模式前必须同步改掉。 */
  private applyScrollerOverflow(flow: ReaderFlow): void {
    const overflow = flow === 'scroll' ? 'auto' : 'hidden';
    const manager = this.managerInternal();
    if (manager?.settings) manager.settings.overflow = overflow;
    const settings = (this.rendition as unknown as { settings?: { overflow?: string } }).settings;
    if (settings) settings.overflow = overflow;
  }

  /** 重排后回到原 CFI；期间屏蔽 relocated，恢复完成才向外部报告位置。 */
  private restoreWithCfi(cfi: string | null): void {
    const token = ++this.relayoutToken;
    this.suppressRelocate = true;
    if (!cfi) {
      window.setTimeout(() => {
        if (this.destroyed || token !== this.relayoutToken) return;
        this.suppressRelocate = false;
        this.reportCurrent();
      }, 60);
      return;
    }
    void (async () => {
      await delay(40);
      if (this.destroyed || token !== this.relayoutToken) return;
      try {
        await this.rendition.display(cfi);
      } catch {
        /* CFI 失效时保留当前重排结果 */
      }
      if (this.destroyed || token !== this.relayoutToken) return;
      this.suppressRelocate = false;
      this.reportCurrent();
    })();
  }

  private cancelRelayout(): void {
    this.relayoutToken += 1;
    this.suppressRelocate = false;
  }

  /** iframe 内滚轮不会冒泡到宿主，交给引擎统一处理翻页或滚动。 */
  forwardWheel(event: WheelEvent): void {
    this.handleWheel(event);
  }

  private handleWheel(event: WheelEvent): void {
    if (this.destroyed || event.ctrlKey) return;
    const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 1) return;
    if (this.flowMode === 'scroll') {
      const scroller = this.scroller();
      if (!scroller) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(scroller.clientHeight, 200) : 1;
      const delta = rawDelta * unit;
      event.preventDefault();
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (max > 2) {
        const next = Math.max(0, Math.min(max, scroller.scrollTop + delta));
        if (next !== scroller.scrollTop) scroller.scrollTop = next;
        const atBoundary = delta > 0 ? next >= max - 1 : next <= 1;
        if (!atBoundary) {
          this.lastWheelAt = 0;
          return;
        }
      }
      // 到达当前章节头尾后再切到相邻章节，限频并加锁，避免惯性滚动连跳多章。
      if (this.chapterTurnPending) return;
      const now = performance.now();
      if (now - this.lastWheelAt < 500) return;
      this.lastWheelAt = now;
      this.chapterTurnPending = true;
      const turn = delta > 0 ? this.next() : this.prev();
      void Promise.resolve(turn)
        .catch(() => {
          /* 已到书首/书末 */
        })
        .finally(() => {
          this.chapterTurnPending = false;
        });
      return;
    }
    event.preventDefault();
    if (Math.abs(rawDelta) < 4) return;
    const now = performance.now();
    if (now - this.lastWheelAt < 260) return;
    this.lastWheelAt = now;
    if (rawDelta > 0) void this.next();
    else void this.prev();
  }

  private chapterFor(href: string): ReaderTocItem | null {
    const target = cleanHref(href);
    return (
      this.toc.find((item) => cleanHref(item.href) === target) ??
      this.toc.find((item) => hrefBase(item.href) === hrefBase(target)) ??
      null
    );
  }

  private percentFor(raw: Location): number {
    if (raw.atEnd) return 1;
    if (raw.atStart) return 0;
    const start = raw.start;
    if (!start) return 0;
    if (this.locationsReady || this.book.locations.length()) {
      const percent = this.book.locations.percentageFromCfi(start.cfi);
      if (Number.isFinite(percent) && percent > 0) return Math.min(1, Math.max(0, percent));
    }
    if (Number.isFinite(start.percentage) && start.percentage > 0) {
      return Math.min(1, Math.max(0, start.percentage));
    }
    const chapter = this.chapterFor(start.href);
    if (!chapter) return 0;
    const index = this.toc.indexOf(chapter);
    const displayed = start.displayed;
    const within =
      displayed && Number.isFinite(displayed.page) && Number.isFinite(displayed.total) && displayed.total
        ? Math.max(0, displayed.page - 1) / displayed.total
        : 0;
    return this.toc.length ? Math.min(0.99, (index + within) / this.toc.length) : 0;
  }

  private mapLocation(raw: Location): ReaderLocation | null {
    const start = raw?.start;
    if (!start?.cfi) return null;
    const chapter = this.chapterFor(start.href);
    return {
      cfi: start.cfi,
      href: start.href,
      chapterTitle: chapter?.label ?? null,
      percent: this.percentFor(raw),
      page: Number.isFinite(start.displayed?.page) ? start.displayed.page : null,
      totalPages: Number.isFinite(start.displayed?.total) ? start.displayed.total : null,
      atStart: Boolean(raw.atStart),
      atEnd: Boolean(raw.atEnd),
    };
  }

  private emit(raw: Location) {
    if (this.destroyed) return;
    const location = this.mapLocation(raw);
    if (!location) return;
    for (const listener of this.listeners) listener(location);
  }

  private reportCurrent() {
    try {
      const current = this.rendition.currentLocation() as unknown as Location;
      if (current?.start?.cfi) this.emit(current);
    } catch {
      /* 当前内容尚未建立 */
    }
  }

  private notifySelection(selection: ReaderSelection | null): void {
    for (const listener of this.selectionListeners) listener(selection);
  }

  private notifyAnnotationClick(id: string): void {
    for (const listener of this.annotationListeners) listener(id);
  }

  private emitSelection(cfiRange: string, contents: unknown): void {
    if (this.destroyed) return;
    const doc = (contents as { document?: Document }).document;
    const win = doc?.defaultView;
    const selection = win?.getSelection();
    if (!doc || !win || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      this.selection = null;
      this.notifySelection(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const text = selection.toString().replace(/\s+/g, ' ').trim();
    if (!text) {
      this.notifySelection(null);
      return;
    }
    const frame = win.frameElement as HTMLElement | null;
    const frameRect = frame?.getBoundingClientRect();
    const local = range.getClientRects()[0] ?? range.getBoundingClientRect();
    const current = this.rendition.currentLocation() as unknown as Location;
    const start = current?.start;
    const chapter = start?.href ? this.chapterFor(start.href) : null;
    const startNode =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement;
    const block = startNode?.closest('p, li, blockquote, h1, h2, h3, h4, h5, h6') ?? startNode;
    const blockText = (block?.textContent ?? '').replace(/\s+/g, ' ').trim();
    let contextBefore: string | null = null;
    let contextAfter: string | null = null;
    if (block) {
      try {
        const pre = doc.createRange();
        pre.selectNodeContents(block);
        pre.setEnd(range.startContainer, range.startOffset);
        contextBefore = pre.toString().replace(/\s+/g, ' ').slice(-80).trim() || null;
        const post = doc.createRange();
        post.selectNodeContents(block);
        post.setStart(range.endContainer, range.endOffset);
        contextAfter = post.toString().replace(/\s+/g, ' ').slice(0, 80).trim() || null;
      } catch {
        contextBefore = null;
        contextAfter = null;
      }
    }
    this.selection = selection;
    this.notifySelection({
      text,
      chapterTitle: chapter?.label ?? null,
      paragraphText: blockText || null,
      contextBefore,
      contextAfter,
      rect: frameRect
        ? {
            left: frameRect.left + local.left,
            top: frameRect.top + local.top,
            width: local.width,
            height: local.height,
          }
        : null,
      locator: {
        v: 1,
        format: 'epub',
        anchor: cfiRange,
        chapterTitle: chapter?.label ?? undefined,
        percent: current ? this.percentFor(current) : 0,
      },
    });
  }

  setAnnotations(annotations: Annotation[]): void {
    if (this.destroyed) return;
    this.clearHover();
    this.currentAnnotations = annotations;
    const wanted = new Map(
      annotations
        .filter(
          (annotation) =>
            annotation.type !== 'bookmark' &&
            annotation.locator.format === 'epub' &&
            Boolean(annotation.locator.anchor),
        )
        .map((annotation) => [annotation.id, annotation]),
    );

    for (const [id, applied] of this.applied) {
      const target = wanted.get(id);
      const keep =
        target &&
        target.locator.anchor === applied.anchor &&
        Boolean(applied.element?.isConnected);
      if (keep) continue;
      try {
        this.rendition.annotations.remove(applied.anchor, 'highlight');
      } catch {
        /* 章节尚未渲染时忽略 */
      }
      this.applied.delete(id);
    }

    for (const annotation of wanted.values()) {
      const existing = this.applied.get(annotation.id);
      if (existing) {
        this.styleMark(existing.element, annotation);
        continue;
      }
      const color = annotation.color ?? 'yellow';
      const anchor = annotation.locator.anchor!;
      try {
        const added = this.rendition.annotations.add(
          'highlight',
          anchor,
          { id: annotation.id },
          () => this.notifyAnnotationClick(annotation.id),
          `reader-epub-hl`,
          {
            fill: HIGHLIGHT_FILL[color] ?? HIGHLIGHT_FILL.yellow,
            'fill-opacity': annotation.type === 'note' ? '0.30' : '0.42',
            'mix-blend-mode': 'multiply',
          },
        ) as unknown as { mark?: { element?: SVGElement } };
        const markElement = added?.mark?.element;
        this.styleMark(markElement, annotation);
        this.applied.set(annotation.id, { anchor, element: markElement });
      } catch {
        /* 非法 CFI 或章节未加载 */
      }
    }
  }

  private spineSections(): EpubSectionLike[] {
    if (!this.sections.size) {
      this.book.spine.each((section: EpubSectionLike) => {
        if (!section?.href || section.linear === false) return;
        if (this.sections.has(section.href)) return;
        this.sections.set(section.href, section);
      });
    }
    return Array.from(this.sections.values());
  }

  /** 抽取单章文本；只读原始 XHTML，不挂到渲染 DOM，也不触发 spine 的 content hooks。 */
  private async sectionTextFor(section: EpubSectionLike): Promise<SectionText | null> {
    const cached = this.sectionTexts.get(section.href);
    if (cached !== undefined) return cached;
    try {
      const loaded = await this.book.load(section.href);
      const doc =
        typeof loaded === 'string'
          ? new DOMParser().parseFromString(loaded, 'application/xhtml+xml')
          : (loaded as unknown as Document);
      const extracted = extractDocumentText(doc);
      const payload: SectionText = { section, doc, text: extracted.text, nodes: extracted.nodes };
      this.sectionTexts.set(section.href, payload);
      return payload;
    } catch {
      this.sectionTexts.set(section.href, null);
      return null;
    }
  }

  private async buildBookText(
    onProgress?: (done: number, total: number) => void,
    onDetail?: (label: string) => void,
    signal?: { aborted: boolean },
  ): Promise<BookTextBundle> {
    const entries: BookTextEntry[] = [];
    const parts: string[] = [];
    const sections = this.spineSections();
    const total = sections.length;
    let done = 0;
    onProgress?.(0, total);
    let rawLength = 0;
    const fresh = new Map<string, string>();
    for (const section of sections) {
      if (this.destroyed) break;
      if (signal?.aborted) throw { code: 'LOCATE_ABORTED', message: '已取消定位' };
      let text: string | null = this.cachedSectionTexts.get(section.href) ?? null;
      if (text === null) {
        try {
          const payload = await this.sectionTextFor(section);
          text = payload ? payload.text : '';
          if (payload) fresh.set(section.href, payload.text);
        } catch {
          text = '';
        }
      }
      done += 1;
      if (signal?.aborted) throw { code: 'LOCATE_ABORTED', message: '已取消定位' };
      if (!this.destroyed) {
        const title = this.chapterFor(section.href)?.label;
        onProgress?.(done, total);
        onDetail?.(`正在读取${title ? `「${title}」` : '本章'}（${done} / ${total} 章）`);
      }
      // 每 8 章让出一次主线程，避免整本书命中内存缓存时连续同步循环卡住取消/重绘。
      if (done % 8 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!text.trim()) continue;
      const rawStart = rawLength;
      parts.push(text, '\n');
      rawLength += text.length + 1;
      entries.push({
        href: section.href,
        index: section.index,
        title: this.chapterFor(section.href)?.label ?? null,
        rawStart,
        rawEnd: rawStart + text.length,
        normStart: 0,
        normEnd: 0,
      });
    }
    // 被取消时不落盘缓存，下次定位重新构建。
    if (signal?.aborted) throw { code: 'LOCATE_ABORTED', message: '已取消定位' };
    const index = createTextIndex(parts.join(''));
    for (const entry of entries) {
      entry.normStart = normIndexOf(index.norm, entry.rawStart);
      entry.normEnd = normIndexOf(index.norm, entry.rawEnd);
    }
    // 有新建的章文本就落盘，下次打开直接读纯文本，不再逐章解析 XHTML。
    // 一并写入章节标题（titles: true），供问答分块/引用直接使用；旧的 v1 缓存无此字段，读取方会补读目录。
    if (this.cacheKey && fresh.size && !this.destroyed) {
      const payload = sections
        .map((section) => ({
          href: section.href,
          title: this.chapterFor(section.href)?.label ?? null,
          text: this.cachedSectionTexts.get(section.href) ?? fresh.get(section.href) ?? '',
        }))
        .filter((item) => item.text);
      void writeTextCache(this.cacheKey, JSON.stringify({ v: 1, titles: true, sections: payload }));
    }
    return { index, entries };
  }

  /** 首次定位时读磁盘缓存（textcache/<key>.json）；损坏或缺失按未命中处理。 */
  private async loadCache(): Promise<void> {
    if (this.cacheLoaded || !this.cacheKey) return;
    this.cacheLoaded = true;
    const raw = await readTextCache(this.cacheKey);
    if (!raw || this.destroyed) return;
    try {
      const stored = JSON.parse(raw) as { v?: unknown; sections?: unknown };
      if (stored?.v !== 1 || !Array.isArray(stored.sections)) return;
      for (const entry of stored.sections as Array<{ href?: unknown; text?: unknown }>) {
        if (typeof entry?.href === 'string' && typeof entry?.text === 'string' && entry.text) {
          this.cachedSectionTexts.set(entry.href, entry.text);
        }
      }
    } catch {
      /* 缓存损坏：忽略，按未命中重建 */
    }
  }

  private async ensureBookText(
    onProgress?: (done: number, total: number) => void,
    onDetail?: (label: string) => void,
    signal?: { aborted: boolean },
  ): Promise<BookTextBundle> {
    if (this.bookText) return this.bookText;
    if (!this.bookTextPending) {
      this.bookTextPending = this.loadCache()
        .then(() => this.buildBookText(onProgress, onDetail, signal))
        .then((bundle) => {
          if (!this.destroyed) this.bookText = bundle;
          return bundle;
        })
        .finally(() => {
          this.bookTextPending = null;
        });
    }
    return this.bookTextPending;
  }

  private currentEntry(bundle: BookTextBundle): BookTextEntry | null {
    let href: string | null;
    try {
      const location = this.rendition.currentLocation() as unknown as Location;
      href = location?.start?.href ?? null;
    } catch {
      href = null;
    }
    if (!href) return null;
    const target = cleanHref(href);
    return bundle.entries.find((entry) => cleanHref(entry.href) === target) ?? null;
  }

  /** 文本偏移 → Range → CFI；失败返回 null，由调用方回退到章节 href。 */
  private cfiFor(payload: SectionText, start: number, end: number): string | null {
    const from = pointAt(payload.nodes, start);
    const to = pointAt(payload.nodes, end);
    if (!from || !to) return null;
    try {
      const range = payload.doc.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      const cfi = payload.section.cfiFromRange(range);
      return typeof cfi === 'string' && cfi ? cfi : null;
    } catch {
      return null;
    }
  }

  private percentForCfi(cfi: string | null, fallback: number | null): number | null {
    if (!cfi) return fallback;
    try {
      if (!this.book.locations.length()) return fallback;
      const percent = this.book.locations.percentageFromCfi(cfi);
      return Number.isFinite(percent) ? Math.min(1, Math.max(0, percent)) : fallback;
    } catch {
      return fallback;
    }
  }

  private async hitFor(bundle: BookTextBundle, match: LocateMatch): Promise<LocateHit | null> {
    const span = rawSpan(bundle.index.raw, bundle.index.norm, match.start, match.end);
    const entry = bundle.entries.find((item) => span.start >= item.rawStart && span.start < item.rawEnd);
    if (!entry) return null;
    const section = this.sections.get(entry.href);
    if (!section) return null;
    const payload = await this.sectionTextFor(section);
    if (!payload) return null;
    const localStart = Math.max(0, Math.min(payload.text.length - 1, span.start - entry.rawStart));
    const localEnd = Math.min(payload.text.length, Math.max(localStart + 1, span.end - entry.rawStart));
    const cfi = this.cfiFor(payload, localStart, localEnd);
    const excerpt = excerptAround(bundle.index.raw, span.start, span.end, 24);
    const fallback = bundle.index.raw.length ? span.start / bundle.index.raw.length : null;
    return {
      // CFI 成功即精确定位；生成失败时退回章节 href，至少落在同一章。
      target: cfi ?? entry.href,
      chapterTitle: entry.title,
      percent: this.percentForCfi(cfi, fallback),
      excerpt: excerpt.text,
      excerptSpan: { start: excerpt.matchStart, end: excerpt.matchEnd },
      score: match.score,
      exact: match.exact,
      span: { start: localStart, end: localEnd },
      href: entry.href,
    };
  }

  async locateText(query: string, options: LocateOptions): Promise<LocateHit[]> {
    if (this.destroyed) return [];
    const bundle = await this.ensureBookText(options.onProgress, options.onDetail, options.signal);
    if (options.signal?.aborted) throw { code: 'LOCATE_ABORTED', message: '已取消定位' };
    if (this.destroyed || !bundle.entries.length) return [];
    let window: { start: number; end: number } | undefined;
    if (options.scope === 'chapter') {
      const current = this.currentEntry(bundle);
      if (current) window = { start: current.normStart, end: Math.max(current.normStart + 1, current.normEnd) };
    }
    const outcome = searchIndex(bundle.index, query, { limit: options.limit ?? 5, window });
    const hits: LocateHit[] = [];
    for (const match of outcome.matches) {
      if (options.signal?.aborted) throw { code: 'LOCATE_ABORTED', message: '已取消定位' };
      const hit = await this.hitFor(bundle, match);
      if (hit) hits.push(hit);
    }
    if (hits.length) return hits;
    // 无命中时给面板 3 条最相近段落，提示可能是译本或 OCR 差异。
    const nearMisses: LocateHit[] = [];
    for (const match of outcome.nearMisses) {
      const hit = await this.hitFor(bundle, match);
      if (hit) nearMisses.push({ ...hit, nearMiss: true });
    }
    return nearMisses;
  }

  async locatePercent(percent: number): Promise<LocateHit | null> {
    if (this.destroyed) return null;
    const clamped = Math.min(1, Math.max(0, percent));
    let cfi: string | null = null;
    try {
      if (this.book.locations.length()) cfi = this.book.locations.cfiFromPercentage(clamped) || null;
    } catch {
      cfi = null;
    }
    if (cfi) {
      await this.display(cfi);
      return {
        target: cfi,
        chapterTitle: this.currentChapterTitle(),
        percent: this.percentForCfi(cfi, clamped) ?? clamped,
        excerpt: '',
        score: 1,
        exact: true,
      };
    }
    // 位置表未就绪时按脊柱序号落到对应章节开头，粗一点但不会失败。
    const sections = this.spineSections();
    if (!sections.length) return null;
    const section = sections[Math.min(sections.length - 1, Math.floor(clamped * sections.length))];
    await this.display(section.href);
    return {
      target: section.href,
      chapterTitle: this.chapterFor(section.href)?.label ?? null,
      percent: clamped,
      excerpt: '',
      score: 1,
      exact: true,
    };
  }

  private currentChapterTitle(): string | null {
    try {
      const location = this.rendition.currentLocation() as unknown as Location;
      const href = location?.start?.href;
      return href ? this.chapterFor(href)?.label ?? null : null;
    } catch {
      return null;
    }
  }

  flash(hit: LocateHit): void {
    if (this.destroyed) return;
    if (!/^epubcfi\(/i.test(hit.target)) return;
    this.clearFlash();
    this.flashCfi = hit.target;
    const draw = () => {
      const cfi = this.flashCfi;
      if (this.destroyed || !cfi) return;
      try {
        this.rendition.annotations.remove(cfi, 'highlight');
      } catch {
        /* 还没画上时忽略 */
      }
      try {
        this.rendition.annotations.add('highlight', cfi, {}, undefined, 'reader-locate-flash', {
          fill: this.style.accent,
          'fill-opacity': '0.45',
          'mix-blend-mode': 'multiply',
        });
      } catch {
        /* 章节尚未渲染时忽略 */
      }
    };
    draw();
    // display 之后 iframe 可能仍在装配，补画一次保证闪烁可见。
    this.flashRetry = window.setTimeout(draw, 240);
    this.flashTimer = window.setTimeout(() => this.clearFlash(), 1400);
  }

  clearFlash(): void {
    if (this.flashTimer) {
      window.clearTimeout(this.flashTimer);
      this.flashTimer = 0;
    }
    if (this.flashRetry) {
      window.clearTimeout(this.flashRetry);
      this.flashRetry = 0;
    }
    const cfi = this.flashCfi;
    this.flashCfi = null;
    if (!cfi) return;
    try {
      this.rendition.annotations.remove(cfi, 'highlight');
    } catch {
      /* 已销毁 */
    }
    // 临时高亮的 CFI 可能与用户已有标注完全重合：annotations.remove 会把那条 SVG 一并删掉，
    // 这里用 setAnnotations 的差量逻辑把丢失的标注补回来（元素已脱离 DOM 时会重新 add）。
    if (!this.destroyed && this.currentAnnotations.length) this.setAnnotations(this.currentAnnotations);
  }

  private styleMark(element: SVGElement | undefined, annotation: Annotation): void {
    if (!element) return;
    // epubjs 的 SVG 覆盖层默认 pointer-events:none，单独打开高亮点击与悬停。
    element.style.pointerEvents = 'all';
    element.style.cursor = 'pointer';
    element.setAttribute('class', `reader-epub-hl${annotation.type === 'note' ? ' is-note' : ''}`);
    const color = annotation.color ?? 'yellow';
    const fill = HIGHLIGHT_FILL[color] ?? HIGHLIGHT_FILL.yellow;
    const dark = isDarkBackground(this.style.background);
    const opacity = annotation.type === 'note' ? (dark ? '0.36' : '0.50') : dark ? '0.44' : '0.68';
    element.querySelectorAll('rect').forEach((rect) => {
      rect.setAttribute('fill', fill);
      rect.setAttribute('fill-opacity', opacity);
      rect.setAttribute('mix-blend-mode', dark ? 'normal' : 'multiply');
    });
    this.bindHover(element, annotation.id);
  }

  private bindHover(element: SVGElement, id: string): void {
    if (element.dataset.readflowHoverBound === id) return;
    element.dataset.readflowHoverBound = id;
    element.addEventListener('pointerenter', (event: PointerEvent) => {
      if (this.destroyed || this.hoveredId === id) return;
      this.hoveredId = id;
      // EPUB 内容在 iframe 内，clientX/Y 是 iframe 坐标系，需要补上 iframe 在宿主中的偏移。
      const frame = element.ownerDocument.defaultView?.frameElement as HTMLElement | null;
      const frameRect = frame?.getBoundingClientRect();
      const x = event.clientX + (frameRect?.left ?? 0);
      const y = event.clientY + (frameRect?.top ?? 0);
      for (const listener of this.annotationHoverListeners) {
        listener({ id, x, y });
      }
    });
    element.addEventListener('pointerleave', () => {
      if (this.hoveredId !== id) return;
      this.hoveredId = null;
      for (const listener of this.annotationHoverListeners) listener(null);
    });
  }

  private clearHover(): void {
    if (!this.hoveredId) return;
    this.hoveredId = null;
    for (const listener of this.annotationHoverListeners) listener(null);
  }

  onSelection(callback: (selection: ReaderSelection | null) => void): () => void {
    this.selectionListeners.add(callback);
    return () => this.selectionListeners.delete(callback);
  }

  onAnnotationClick(callback: (id: string) => void): () => void {
    this.annotationListeners.add(callback);
    return () => this.annotationListeners.delete(callback);
  }

  onAnnotationHover(callback: (hover: ReaderAnnotationHover | null) => void): () => void {
    this.annotationHoverListeners.add(callback);
    return () => this.annotationHoverListeners.delete(callback);
  }

  clearSelection(): void {
    this.selection?.removeAllRanges();
    this.selection = null;
    this.notifySelection(null);
  }

  async display(target?: string): Promise<void> {
    this.cancelRelayout();
    this.notifySelection(null);
    await this.rendition.display(target);
    this.reportCurrent();
  }

  private scrollByViewport(direction: 1 | -1): boolean {
    const scroller = this.scroller();
    if (!scroller) return false;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const step = Math.max(120, scroller.clientHeight * 0.86);
    if (direction > 0) {
      if (scroller.scrollTop >= max - 2) return false;
      scroller.scrollTop = Math.min(max, scroller.scrollTop + step);
    } else {
      if (scroller.scrollTop <= 2) return false;
      scroller.scrollTop = Math.max(0, scroller.scrollTop - step);
    }
    return true;
  }

  async next(): Promise<void> {
    if (this.flowMode === 'scroll' && this.scrollByViewport(1)) {
      this.reportCurrent();
      return;
    }
    this.cancelRelayout();
    await this.rendition.next();
    this.reportCurrent();
  }

  async prev(): Promise<void> {
    if (this.flowMode === 'scroll' && this.scrollByViewport(-1)) {
      this.reportCurrent();
      return;
    }
    this.cancelRelayout();
    await this.rendition.prev();
    this.reportCurrent();
  }

  resize(width: number, height: number): void {
    if (this.destroyed || width < 10 || height < 10) return;
    if (width === this.lastResizeWidth && height === this.lastResizeHeight) return;
    this.lastResizeWidth = width;
    this.lastResizeHeight = height;
    const cfi = this.currentCfi();
    this.suppressRelocate = true;
    this.rendition.resize(width, height);
    this.restoreWithCfi(cfi);
  }

  /** 连续滚动模式下按像素滚动（键盘上下键使用）。 */
  scrollBy(delta: number): void {
    if (this.destroyed || this.flowMode !== 'scroll') return;
    const scroller = this.scroller();
    if (!scroller) return;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const next = Math.max(0, Math.min(max, scroller.scrollTop + delta));
    if (next === scroller.scrollTop) return;
    scroller.scrollTop = next;
    this.reportCurrent();
  }

  setFlow(flow: ReaderFlow): void {
    if (this.destroyed || flow === this.flowMode) return;
    const cfi = this.currentCfi();
    this.cancelRelayout();
    const token = ++this.relayoutToken;
    this.flowMode = flow;
    this.suppressRelocate = true;
    this.chapterTurnPending = false;
    this.lastWheelAt = 0;
    this.applyScrollerOverflow(flow);
    // 暂停 rendition.flow() 内部的自动重显，由下面统一 clear + display，避免两次 display 互相打断。
    const renditionState = this.rendition as unknown as { location?: unknown };
    const previousLocation = renditionState.location;
    renditionState.location = undefined;
    try {
      this.rendition.flow(flow === 'scroll' ? 'scrolled-doc' : 'paginated');
    } finally {
      renditionState.location = previousLocation;
    }
    try {
      this.managerInternal()?.clear?.();
    } catch {
      /* 视图已清空 */
    }
    void (async () => {
      await delay(40);
      if (this.destroyed || token !== this.relayoutToken) return;
      try {
        if (cfi) await this.rendition.display(cfi);
        else await this.rendition.display();
      } catch {
        /* 切换失败时由 reportCurrent 保留可用的当前位置 */
      }
      if (this.destroyed || token !== this.relayoutToken) return;
      if (flow === 'scroll' && !cfi) {
        const scroller = this.scroller();
        if (scroller) scroller.scrollTop = 0;
      }
      this.suppressRelocate = false;
      this.reportCurrent();
    })();
  }

  applyStyle(style: ReaderStyle): void {
    const cfi = this.currentCfi();
    this.style = style;
    this.suppressRelocate = true;
    applyTheme(this.rendition, style);
    for (const annotation of this.currentAnnotations) {
      this.styleMark(this.applied.get(annotation.id)?.element, annotation);
    }
    this.restoreWithCfi(cfi);
  }

  onLocation(callback: (location: ReaderLocation) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  onKey(callback: (event: KeyboardEvent) => void): () => void {
    this.keyListeners.add(callback);
    return () => this.keyListeners.delete(callback);
  }

  emitKey(event: KeyboardEvent) {
    if (this.destroyed || event.defaultPrevented) return;
    for (const listener of this.keyListeners) listener(event);
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.relayoutToken += 1;
    this.hostContainer.removeEventListener('wheel', this.onHostWheel);
    this.clearFlash();
    this.sectionTexts.clear();
    this.bookText = null;
    this.clearHover();
    this.listeners.clear();
    this.selectionListeners.clear();
    this.annotationListeners.clear();
    this.annotationHoverListeners.clear();
    try {
      this.rendition.off('relocated', this.onRelocated);
      this.rendition.off('selected', this.onSelected);
      this.rendition.destroy();
    } catch {
      /* 已销毁 */
    }
    // epubjs 的资源替换链可能仍在异步运行，稍后再销毁 book。
    await delay(220);
    try {
      this.book.destroy();
    } catch {
      /* 已销毁 */
    }
  }

  markLocationsReady() {
    this.locationsReady = true;
    this.reportCurrent();
  }
}

export async function openEpub(options: OpenEpubOptions): Promise<{
  engine: ReaderEngine;
  render: () => Promise<void>;
}> {
  const { data, container, style, initialLocator } = options;
  const flow: ReaderFlow = options.flow === 'scroll' ? 'scroll' : 'paginated';
  const book = ePub(data);
  await book.ready;
  const navigation = await book.loaded.navigation;
  const toc = flattenToc(navigation.toc ?? []);

  // 允许 iframe 执行宿主注入脚本以消除 WebView2 的 sandbox 报错；
  // 同时给每个章节写入 script-src 'none' 的 CSP，EPUB 自带脚本仍无法运行。
  const disableBookScripts = (doc: Document) => {
    const head = doc.getElementsByTagName('head')[0];
    if (!head || head.querySelector('meta[data-readflow-csp]')) return;
    const meta = doc.createElement('meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', "script-src 'none'");
    meta.setAttribute('data-readflow-csp', 'true');
    head.prepend(meta);
  };
  book.spine.hooks.content.register(disableBookScripts);

  const rendition = book.renderTo(container, {
    width: '100%',
    height: '100%',
    flow: flow === 'scroll' ? 'scrolled-doc' : 'paginated',
    // epub.js 默认 manager 创建舞台容器时直接读取 overflow；不传会导致滚动模式容器无法滚动。
    overflow: flow === 'scroll' ? 'auto' : 'hidden',
    spread: 'none',
    manager: 'default',
    // WebView2 对 about:srcdoc 更敏感；blobUrl 可避免首次渲染的 sandbox 报错。
    method: 'blobUrl',
    allowScriptedContent: true,
  } as Parameters<typeof book.renderTo>[1]);

  applyTheme(rendition, style);
  const engine = new EpubReader(book, rendition, toc, style, options.cacheKey ?? null, container, flow);

  // 阅读内容在 iframe 内，键盘/滚轮事件不会冒泡到宿主窗口。
  rendition.hooks.content.register((contents: unknown) => {
    const doc = (contents as { document?: Document }).document;
    doc?.addEventListener('keydown', (event: KeyboardEvent) => engine.emitKey(event));
    doc?.addEventListener('wheel', (event: WheelEvent) => engine.forwardWheel(event), { passive: false });
  });

  const render = async () => {
    const start = initialLocator?.anchor;
    if (start) {
      try {
        await engine.display(start);
        return;
      } catch {
        /* CFI 失效时回退章节 href，最后才回书首 */
      }
      if (initialLocator?.href) {
        try {
          await engine.display(initialLocator.href);
          return;
        } catch {
          /* 章节 href 也失效时回书首 */
        }
      }
    }
    await engine.display();
  };

  // 位置表用于精确百分比与跨章节恢复，不阻塞首屏。
  void book.locations
    .generate(1024)
    .then(() => {
      engine.markLocationsReady();
    })
    .catch(() => {
      /* 位置表生成失败不影响阅读 */
    });

  return { engine, render };
}

export interface ExtractedEpubSection {
  href: string;
  title: string | null;
  text: string;
}

/**
 * 跨书定位 / 问答检索用：不挂渲染容器，直接读原始 XHTML 抽取整本 EPUB 各章纯文本。
 * 优先复用 textcache（与阅读页同一缓存键与格式），未命中时逐章解析并回写缓存。
 * 缓存写入时带章节标题与 `titles: true`；旧缓存只有 href/text，命中时仍读一次目录补回标题并回写。
 */
export async function extractEpubBookText(
  data: ArrayBuffer,
  options: {
    cacheKey?: string | null;
    onProgress?: (done: number, total: number) => void;
    /** 跨书检索取消标记：每章开始前检查，已取消则中止且不写缓存 */
    signal?: { aborted: boolean };
  } = {},
): Promise<ExtractedEpubSection[]> {
  const cacheKey = options.cacheKey ?? null;
  let cachedTexts: Map<string, string> | null = null;
  if (cacheKey) {
    const raw = await readTextCache(cacheKey);
    if (raw) {
      try {
        const stored = JSON.parse(raw) as { v?: unknown; titles?: unknown; sections?: unknown };
        if (stored?.v === 1 && Array.isArray(stored.sections)) {
          const sections: ExtractedEpubSection[] = [];
          let titlesComplete = stored.titles === true;
          for (const entry of stored.sections as Array<{ href?: unknown; text?: unknown; title?: unknown }>) {
            if (typeof entry?.href === 'string' && typeof entry?.text === 'string') {
              const hasTitle = typeof entry?.title === 'string' || entry?.title === null;
              if (!hasTitle) titlesComplete = false;
              sections.push({
                href: entry.href,
                title: typeof entry?.title === 'string' ? entry.title : null,
                text: entry.text,
              });
            }
          }
          if (sections.length && titlesComplete) {
            options.onProgress?.(sections.length, sections.length);
            return sections;
          }
          if (sections.length) {
            // 旧缓存没有章节标题：正文直接复用缓存（免逐章解析 XHTML），只补读目录映射并回写。
            cachedTexts = new Map(sections.map((section) => [section.href, section.text]));
          }
        }
      } catch {
        /* 缓存损坏按未命中重建 */
      }
    }
  }
  const book = ePub(data);
  try {
    await book.ready;
    const titleByHref = new Map<string, string>();
    try {
      const navigation = await book.loaded.navigation;
      for (const item of flattenToc(navigation.toc ?? [])) {
        const key = cleanHref(item.href);
        if (key && !titleByHref.has(key)) titleByHref.set(key, item.label);
      }
    } catch {
      /* 没有目录时章节标题留空 */
    }
    const spine: EpubSectionLike[] = [];
    book.spine.each((section: EpubSectionLike) => {
      if (!section?.href || section.linear === false) return;
      if (spine.some((item) => item.href === section.href)) return;
      spine.push(section);
    });
    const total = spine.length;
    const out: ExtractedEpubSection[] = [];
    let done = 0;
    options.onProgress?.(0, total);
    for (const section of spine) {
      if (options.signal?.aborted) {
        throw { code: 'LOCATE_ABORTED', message: '已取消检索' };
      }
      const title = titleByHref.get(cleanHref(section.href)) ?? null;
      let text = '';
      const cached = cachedTexts?.get(section.href);
      if (typeof cached === 'string') {
        text = cached;
      } else {
        try {
          const loaded = await book.load(section.href);
          const doc =
            typeof loaded === 'string'
              ? new DOMParser().parseFromString(loaded, 'application/xhtml+xml')
              : (loaded as unknown as Document);
          text = extractDocumentText(doc).text;
        } catch {
          text = '';
        }
      }
      out.push({ href: section.href, title, text });
      done += 1;
      options.onProgress?.(done, total);
    }
    if (options.signal?.aborted) {
      throw { code: 'LOCATE_ABORTED', message: '已取消检索' };
    }
    if (cacheKey) {
      const sections = out
        .filter((item) => item.text)
        .map((item) => ({ href: item.href, title: item.title, text: item.text }));
      if (sections.length) await writeTextCache(cacheKey, JSON.stringify({ v: 1, titles: true, sections }));
    }
    return out;
  } finally {
    try {
      book.destroy();
    } catch {
      /* 已销毁 */
    }
  }
}
