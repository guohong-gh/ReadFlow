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
import type { OpenEpubOptions, ReaderEngine } from '@/engines/reader';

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

class EpubReader implements ReaderEngine {
  readonly toc: ReaderTocItem[];
  private readonly book: EpubBook;
  private readonly rendition: Rendition;
  private readonly listeners = new Set<(location: ReaderLocation) => void>();
  private readonly keyListeners = new Set<(event: KeyboardEvent) => void>();
  private readonly selectionListeners = new Set<(selection: ReaderSelection | null) => void>();
  private readonly annotationListeners = new Set<(id: string) => void>();
  private readonly annotationHoverListeners = new Set<(hover: ReaderAnnotationHover | null) => void>();
  private readonly onRelocated = (raw: Location) => this.emit(raw);
  private readonly onSelected = (cfiRange: string, contents: unknown) => this.emitSelection(cfiRange, contents);
  private readonly applied = new Map<string, { anchor: string; element?: SVGElement }>();
  private destroyed = false;
  private locationsReady = false;
  private selection: Selection | null = null;
  private hoveredId: string | null = null;
  private style: ReaderStyle;
  private currentAnnotations: Annotation[] = [];

  constructor(book: EpubBook, rendition: Rendition, toc: ReaderTocItem[], style: ReaderStyle) {
    this.book = book;
    this.rendition = rendition;
    this.toc = toc;
    this.style = style;
    this.rendition.on('relocated', this.onRelocated);
    this.rendition.on('selected', this.onSelected);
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
    this.notifySelection(null);
    await this.rendition.display(target);
    this.reportCurrent();
  }

  async next(): Promise<void> {
    await this.rendition.next();
    this.reportCurrent();
  }

  async prev(): Promise<void> {
    await this.rendition.prev();
    this.reportCurrent();
  }

  resize(width: number, height: number): void {
    if (this.destroyed || width < 10 || height < 10) return;
    this.rendition.resize(width, height);
  }

  applyStyle(style: ReaderStyle): void {
    this.style = style;
    applyTheme(this.rendition, style);
    for (const annotation of this.currentAnnotations) {
      this.styleMark(this.applied.get(annotation.id)?.element, annotation);
    }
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
    flow: 'paginated',
    spread: 'none',
    manager: 'default',
    // WebView2 对 about:srcdoc 更敏感；blobUrl 可避免首次渲染的 sandbox 报错。
    method: 'blobUrl',
    allowScriptedContent: true,
  } as Parameters<typeof book.renderTo>[1]);

  applyTheme(rendition, style);
  const engine = new EpubReader(book, rendition, toc, style);

  // 阅读内容在 iframe 内，键盘事件不会冒泡到宿主窗口。
  rendition.hooks.content.register((contents: unknown) => {
    const doc = (contents as { document?: Document }).document;
    doc?.addEventListener('keydown', (event: KeyboardEvent) => engine.emitKey(event));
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
