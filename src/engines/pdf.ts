import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import type {
  Annotation,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';
import type { OpenPdfOptions, ReaderEngine } from '@/engines/reader';
import { createLocalPdfTransport } from '@/engines/pdfRange';

type PdfModule = typeof import('pdfjs-dist');
type TextLayerCtor = new (options: {
  textContentSource: ReturnType<PDFPageProxy['streamTextContent']>;
  container: HTMLElement;
  viewport: ReturnType<PDFPageProxy['getViewport']>;
}) => TextLayer;

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2.5;
const DEFAULT_ZOOM = 1.2;
const PAGE_PAD_X = 32;

let pdfModulePromise: Promise<PdfModule> | null = null;

async function loadPdfjs(): Promise<PdfModule> {
  if (!pdfModulePromise) {
    pdfModulePromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([pdfjs, worker]) => {
      if (!pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      }
      return pdfjs;
    });
  }
  return pdfModulePromise;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pageTarget(target?: string): number | null {
  if (!target) return null;
  const match = /^page:(\d+)$/.exec(target) ?? /^#?page=(\d+)$/.exec(target);
  if (!match) return null;
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

interface PageSlot {
  index: number;
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  textLayerEl: HTMLDivElement;
  highlightLayerEl: HTMLDivElement;
  baseWidth: number;
  baseHeight: number;
  rendered: boolean;
  rendering: boolean;
  renderTask: RenderTask | null;
  textLayer: TextLayer | null;
  page: PDFPageProxy | null;
}

class PdfReader implements ReaderEngine {
  readonly toc: ReaderTocItem[];
  private readonly doc: PDFDocumentProxy;
  private readonly task: PDFDocumentLoadingTask;
  private readonly scrollEl: HTMLDivElement;
  private readonly pagesEl: HTMLDivElement;
  private readonly slots: PageSlot[] = [];
  private readonly pageCache = new Map<number, PDFPageProxy>();
  private readonly listeners = new Set<(location: ReaderLocation) => void>();
  private readonly keyListeners = new Set<(event: KeyboardEvent) => void>();
  private readonly selectionListeners = new Set<(selection: ReaderSelection | null) => void>();
  private readonly annotationListeners = new Set<(id: string) => void>();
  private readonly annotationHoverListeners = new Set<(hover: ReaderAnnotationHover | null) => void>();
  private readonly observer: IntersectionObserver;
  private readonly onScroll = () => this.handleScroll();
  private readonly onPointerUp = () => {
    window.setTimeout(() => this.emitSelection(), 0);
  };
  private readonly onClick = (event: MouseEvent) => this.handleAnnotationClick(event);
  private readonly onPointerMove = (event: PointerEvent) => this.handleAnnotationHover(event);
  private readonly onPointerLeave = () => this.clearHover();
  private annotations: Annotation[] = [];
  private selection: Selection | null = null;
  private hoveredId: string | null = null;
  private readonly TextLayerClass: TextLayerCtor;
  private scale: number;
  private currentPage = 1;
  private totalPages: number;
  private firstWidth: number;
  private firstHeight: number;
  private epoch = 0;
  private destroyed = false;
  private raf = 0;
  private queue: number[] = [];
  private draining = false;

  constructor(
    doc: PDFDocumentProxy,
    task: PDFDocumentLoadingTask,
    container: HTMLElement,
    toc: ReaderTocItem[],
    scale: number,
    TextLayerClass: TextLayerCtor,
    initialPage: number,
  ) {
    this.doc = doc;
    this.task = task;
    this.totalPages = doc.numPages;
    this.toc = toc;
    this.TextLayerClass = TextLayerClass;
    this.scale = clamp(scale, MIN_ZOOM, MAX_ZOOM);
    this.firstWidth = 595;
    this.firstHeight = 842;

    this.scrollEl = document.createElement('div');
    this.scrollEl.className = 'pdf-scroll';
    this.scrollEl.setAttribute('role', 'region');
    this.scrollEl.setAttribute('aria-label', 'PDF 页面');
    this.pagesEl = document.createElement('div');
    this.pagesEl.className = 'pdf-pages';
    this.scrollEl.appendChild(this.pagesEl);
    container.replaceChildren(this.scrollEl);

    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = Number.parseInt((entry.target as HTMLElement).dataset.page ?? '', 10);
          if (Number.isFinite(index)) this.enqueue(index - 1);
        }
      },
      { root: this.scrollEl, rootMargin: '900px 0px', threshold: 0.01 },
    );

    this.scrollEl.addEventListener('scroll', this.onScroll, { passive: true });
    this.scrollEl.addEventListener('pointerup', this.onPointerUp);
    this.scrollEl.addEventListener('click', this.onClick);
    this.scrollEl.addEventListener('pointermove', this.onPointerMove, { passive: true });
    this.scrollEl.addEventListener('pointerleave', this.onPointerLeave);
    this.createSlots(initialPage);
  }

  private getPage(index: number): Promise<PDFPageProxy> {
    const cached = this.pageCache.get(index + 1);
    if (cached) return Promise.resolve(cached);
    return this.doc.getPage(index + 1).then((page) => {
      this.pageCache.set(index + 1, page);
      return page;
    });
  }

  private createSlots(initialPage: number): void {
    for (let index = 0; index < this.totalPages; index += 1) {
      const el = document.createElement('div');
      el.className = 'pdf-page';
      el.dataset.page = String(index + 1);
      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-page-canvas';
      const textLayerEl = document.createElement('div');
      textLayerEl.className = 'pdf-text-layer textLayer';
      const highlightLayerEl = document.createElement('div');
      highlightLayerEl.className = 'pdf-highlight-layer';
      highlightLayerEl.setAttribute('aria-hidden', 'true');
      el.append(canvas, textLayerEl, highlightLayerEl);
      this.pagesEl.appendChild(el);
      this.observer.observe(el);

      const slot: PageSlot = {
        index,
        el,
        canvas,
        textLayerEl,
        highlightLayerEl,
        baseWidth: this.firstWidth,
        baseHeight: this.firstHeight,
        rendered: false,
        rendering: false,
        renderTask: null,
        textLayer: null,
        page: null,
      };
      this.slots.push(slot);
      this.applySlotSize(slot);
    }
    this.currentPage = clamp(initialPage, 1, this.totalPages);
  }

  private applySlotSize(slot: PageSlot): void {
    const width = Math.round(slot.baseWidth * this.scale);
    const height = Math.round(slot.baseHeight * this.scale);
    slot.el.style.width = `${width}px`;
    slot.el.style.height = `${height}px`;
    slot.canvas.style.width = `${width}px`;
    slot.canvas.style.height = `${height}px`;
    slot.textLayerEl.style.width = `${width}px`;
    slot.textLayerEl.style.height = `${height}px`;
    slot.el.style.setProperty('--total-scale-factor', String(this.scale));
    slot.el.style.setProperty('--scale-factor', String(this.scale));
  }

  private pageTop(index: number): number {
    const el = this.slots[index]?.el;
    if (!el) return 0;
    return el.getBoundingClientRect().top - this.scrollEl.getBoundingClientRect().top + this.scrollEl.scrollTop;
  }

  private scrollToPage(page: number, behavior: ScrollBehavior = 'auto'): void {
    const index = clamp(page - 1, 0, this.totalPages - 1);
    this.scrollEl.scrollTo({ top: Math.max(0, this.pageTop(index) - 8), behavior });
    this.currentPage = index + 1;
  }

  private enqueue(index: number): void {
    if (this.destroyed || index < 0 || index >= this.slots.length) return;
    const slot = this.slots[index];
    if (!slot || slot.rendered || slot.rendering) return;
    if (this.queue.includes(index)) return;
    this.queue.push(index);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining || this.destroyed) return;
    this.draining = true;
    try {
      while (!this.destroyed && this.queue.length) {
        const index = this.queue.shift();
        if (index === undefined) break;
        await this.renderPage(index);
      }
    } finally {
      this.draining = false;
    }
  }

  private async renderPage(index: number): Promise<void> {
    if (this.destroyed) return;
    const slot = this.slots[index];
    if (!slot || slot.rendered || slot.rendering) return;
    const epoch = this.epoch;
    slot.rendering = true;
    slot.el.classList.add('is-rendering');
    try {
      const page = await this.getPage(index);
      if (this.destroyed || epoch !== this.epoch) return;
      slot.page = page;
      const base = page.getViewport({ scale: 1 });
      if (index === 0) {
        this.firstWidth = base.width;
        this.firstHeight = base.height;
      }
      if (Math.abs(base.width - slot.baseWidth) > 0.5 || Math.abs(base.height - slot.baseHeight) > 0.5) {
        slot.baseWidth = base.width;
        slot.baseHeight = base.height;
        this.applySlotSize(slot);
      }

      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const renderViewport = page.getViewport({ scale: this.scale * pixelRatio });
      const canvas = slot.canvas;
      canvas.width = Math.floor(renderViewport.width);
      canvas.height = Math.floor(renderViewport.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('无法创建 PDF 画布');
      const task = page.render({ canvasContext: ctx, viewport: renderViewport, canvas });
      slot.renderTask = task;
      await task.promise;
      if (this.destroyed || epoch !== this.epoch) return;

      slot.textLayer?.cancel();
      slot.textLayerEl.replaceChildren();
      const textViewport = page.getViewport({ scale: this.scale });
      const textLayer = new this.TextLayerClass({
        textContentSource: page.streamTextContent(),
        container: slot.textLayerEl,
        viewport: textViewport,
      });
      slot.textLayer = textLayer;
      await textLayer.render();
      if (this.destroyed || epoch !== this.epoch) return;

      this.renderHighlights(slot);
      slot.rendered = true;
      slot.el.classList.remove('is-rendering');
    } catch {
      if (!this.destroyed && epoch === this.epoch) {
        slot.el.classList.add('is-error');
        slot.el.title = `第 ${index + 1} 页渲染失败`;
      }
    } finally {
      slot.rendering = false;
      slot.renderTask = null;
      if (!slot.rendered) slot.el.classList.remove('is-rendering');
      if (!this.destroyed && this.queue.length) void this.drain();
    }
  }

  private notifySelection(selection: ReaderSelection | null): void {
    for (const listener of this.selectionListeners) listener(selection);
  }

  private emitSelection(): void {
    if (this.destroyed) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      this.selection = null;
      this.notifySelection(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!this.scrollEl.contains(range.commonAncestorContainer)) {
      this.selection = null;
      this.notifySelection(null);
      return;
    }
    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement;
    const pageEl = startEl?.closest('.pdf-page') as HTMLElement | null;
    if (!pageEl) {
      this.notifySelection(null);
      return;
    }
    const page = Number.parseInt(pageEl.dataset.page ?? '', 10);
    if (!Number.isFinite(page)) {
      this.notifySelection(null);
      return;
    }
    const text = selection.toString().replace(/\s+/g, ' ').trim();
    if (!text) {
      this.notifySelection(null);
      return;
    }
    const pageRect = pageEl.getBoundingClientRect();
    const rects = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 1 && rect.height > 1 && rect.bottom > pageRect.top && rect.top < pageRect.bottom)
      .map((rect) => ({
        x: (rect.left - pageRect.left) / pageRect.width,
        y: (rect.top - pageRect.top) / pageRect.height,
        w: rect.width / pageRect.width,
        h: rect.height / pageRect.height,
      }));
    if (!rects.length) {
      this.notifySelection(null);
      return;
    }
    const first = range.getClientRects()[0] ?? range.getBoundingClientRect();
    const chapter = this.chapterFor(page);
    const pageText = (pageEl.querySelector('.pdf-text-layer')?.textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const selectedAt = pageText.indexOf(text);
    const paragraphText =
      selectedAt >= 0
        ? pageText.slice(Math.max(0, selectedAt - 500), selectedAt + text.length + 500)
        : pageText.slice(0, 1200) || null;
    const contextBefore =
      selectedAt >= 0 ? pageText.slice(Math.max(0, selectedAt - 80), selectedAt) || null : null;
    const contextAfter =
      selectedAt >= 0
        ? pageText.slice(selectedAt + text.length, selectedAt + text.length + 80) || null
        : null;
    this.selection = selection;
    const payload: ReaderSelection = {
      text,
      chapterTitle: chapter?.label ?? null,
      paragraphText,
      contextBefore,
      contextAfter,
      rect: { left: first.left, top: first.top, width: first.width, height: first.height },
      locator: {
        v: 1,
        format: 'pdf',
        page,
        rect: rects[0],
        rects,
        chapterTitle: chapter?.label ?? undefined,
        percent: this.percentFor(page),
      },
    };
    this.notifySelection(payload);
  }

  private renderHighlights(slot: PageSlot): void {
    const layer = slot.highlightLayerEl;
    layer.replaceChildren();
    const page = slot.index + 1;
    for (const annotation of this.annotations) {
      if (annotation.type === 'bookmark' || annotation.locator.format !== 'pdf' || annotation.locator.page !== page) continue;
      if (!annotation.color) continue;
      const rects = annotation.locator.rects ?? (annotation.locator.rect ? [annotation.locator.rect] : []);
      for (const rect of rects) {
        if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.w) || !Number.isFinite(rect.h)) continue;
        const overlay = document.createElement('div');
        overlay.className = `reader-pdf-hl hl-${annotation.color}${annotation.type === 'note' ? ' is-note' : ''}`;
        overlay.dataset.annotationId = annotation.id;
        overlay.style.left = `${rect.x * 100}%`;
        overlay.style.top = `${rect.y * 100}%`;
        overlay.style.width = `${rect.w * 100}%`;
        overlay.style.height = `${rect.h * 100}%`;
        layer.appendChild(overlay);
      }
    }
  }

  setAnnotations(annotations: Annotation[]): void {
    if (this.destroyed) return;
    this.clearHover();
    this.annotations = annotations;
    for (const slot of this.slots) {
      if (slot.rendered) this.renderHighlights(slot);
    }
  }

  onSelection(callback: (selection: ReaderSelection | null) => void): () => void {
    this.selectionListeners.add(callback);
    return () => this.selectionListeners.delete(callback);
  }

  onAnnotationClick(callback: (id: string) => void): () => void {
    this.annotationListeners.add(callback);
    return () => this.annotationListeners.delete(callback);
  }

  private handleAnnotationClick(event: MouseEvent): void {
    if (this.destroyed || !this.annotationListeners.size) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const target = event.target as HTMLElement | null;
    const slot = target ? this.slots.find((item) => item.el.contains(target)) : undefined;
    if (!slot) return;
    const bounds = slot.el.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const page = Number.parseInt(slot.el.dataset.page ?? '', 10);
    if (!Number.isFinite(page)) return;
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const hit = this.annotationAt(page, x, y);
    if (hit) {
      event.preventDefault();
      event.stopPropagation();
      for (const listener of this.annotationListeners) listener(hit.id);
    }
  }

  private annotationAt(page: number, x: number, y: number): Annotation | null {
    for (const annotation of this.annotations) {
      if (annotation.type === 'bookmark' || annotation.locator.format !== 'pdf') continue;
      if (annotation.locator.page !== page) continue;
      const rects = annotation.locator.rects?.length
        ? annotation.locator.rects
        : annotation.locator.rect
          ? [annotation.locator.rect]
          : [];
      for (const rect of rects) {
        if (x >= rect.x - 0.01 && x <= rect.x + rect.w + 0.01 && y >= rect.y - 0.01 && y <= rect.y + rect.h + 0.01) {
          return annotation;
        }
      }
    }
    return null;
  }

  private handleAnnotationHover(event: PointerEvent): void {
    if (this.destroyed || !this.annotationHoverListeners.size) return;
    if (event.buttons !== 0) {
      this.clearHover();
      return;
    }
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) {
      this.clearHover();
      return;
    }
    const target = event.target as HTMLElement | null;
    const slot = target ? this.slots.find((item) => item.el.contains(target)) : undefined;
    if (!slot) {
      this.clearHover();
      return;
    }
    const page = Number.parseInt(slot.el.dataset.page ?? '', 10);
    if (!Number.isFinite(page)) {
      this.clearHover();
      return;
    }
    const bounds = slot.el.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) {
      this.clearHover();
      return;
    }
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const hit = this.annotationAt(page, x, y);
    if (!hit) {
      this.clearHover();
      return;
    }
    if (this.hoveredId === hit.id) return;
    this.hoveredId = hit.id;
    for (const listener of this.annotationHoverListeners) {
      listener({ id: hit.id, x: event.clientX, y: event.clientY });
    }
  }

  private clearHover(): void {
    if (!this.hoveredId) return;
    this.hoveredId = null;
    for (const listener of this.annotationHoverListeners) listener(null);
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

  private handleScroll(): void {
    if (this.destroyed || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const page = this.pageFromScroll();
      if (page !== this.currentPage) {
        this.currentPage = page;
        this.emit();
      }
      for (let index = Math.max(0, page - 2); index <= Math.min(this.totalPages - 1, page + 1); index += 1) {
        this.enqueue(index);
      }
    });
  }

  private pageFromScroll(): number {
    if (this.totalPages <= 1) return 1;
    const top = this.scrollEl.scrollTop + Math.min(80, this.scrollEl.clientHeight * 0.22);
    let page = 1;
    for (let index = 0; index < this.slots.length; index += 1) {
      if (this.pageTop(index) <= top) page = index + 1;
      else break;
    }
    return page;
  }

  private percentFor(page: number): number {
    if (this.totalPages <= 1) return 0;
    if (page >= this.totalPages) return 1;
    return clamp((page - 1) / (this.totalPages - 1), 0, 1);
  }

  private chapterFor(page: number): ReaderTocItem | null {
    let found: ReaderTocItem | null = null;
    for (const item of this.toc) {
      if (typeof item.page !== 'number' || item.page > page) continue;
      found = item;
    }
    return found;
  }

  private emit(): void {
    if (this.destroyed) return;
    const page = clamp(this.currentPage, 1, this.totalPages);
    const chapter = this.chapterFor(page);
    const location: ReaderLocation = {
      cfi: '',
      href: `page:${page}`,
      chapterTitle: chapter?.label ?? null,
      percent: this.percentFor(page),
      page,
      totalPages: this.totalPages,
      atStart: page <= 1,
      atEnd: page >= this.totalPages,
    };
    for (const listener of this.listeners) listener(location);
  }

  async hasText(): Promise<boolean> {
    if (this.destroyed) return false;
    const end = Math.min(this.totalPages, 3);
    for (let pageNumber = 1; pageNumber <= end; pageNumber += 1) {
      try {
        const page = await this.getPage(pageNumber - 1);
        const content = await page.getTextContent();
        const hasText = content.items.some((item) => {
          const text = (item as { str?: string }).str;
          return typeof text === 'string' && text.trim().length > 0;
        });
        if (hasText) return true;
      } catch {
        /* 某一页解析失败不阻断整体判断，继续检查下一页。 */
      }
    }
    return false;
  }

  async display(target?: string): Promise<void> {
    this.clearHover();
    this.notifySelection(null);
    const requested = pageTarget(target) ?? this.currentPage;
    const page = clamp(requested, 1, this.totalPages);
    this.scrollToPage(page);
    await this.renderPage(page - 1);
    this.emit();
  }

  async next(): Promise<void> {
    if (this.currentPage >= this.totalPages) return;
    await this.display(`page:${this.currentPage + 1}`);
  }

  async prev(): Promise<void> {
    if (this.currentPage <= 1) return;
    await this.display(`page:${this.currentPage - 1}`);
  }

  resize(_width: number, _height: number): void {
    if (this.destroyed) return;
    // 页面宽度由缩放决定；容器尺寸变化交给浏览器滚动，不强行改变用户缩放。
  }

  applyStyle(_style: ReaderStyle): void {
    /* PDF 页面内容不重排；外围主题由 ReaderView 的 CSS 变量控制。 */
  }

  setZoom(scale: number): void {
    if (this.destroyed) return;
    const next = clamp(scale, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(next - this.scale) < 0.005) return;
    const page = this.currentPage;
    this.scale = next;
    this.epoch += 1;
    this.queue = [];
    for (const slot of this.slots) {
      slot.renderTask?.cancel();
      slot.renderTask = null;
      slot.textLayer?.cancel();
      slot.textLayer = null;
      slot.page = null;
      slot.rendered = false;
      slot.canvas.width = 0;
      slot.canvas.height = 0;
      slot.textLayerEl.replaceChildren();
      this.applySlotSize(slot);
    }
    this.scrollToPage(page);
    this.enqueue(page - 1);
    this.emit();
  }

  fitWidth(): number {
    const available = Math.max(240, this.scrollEl.clientWidth - PAGE_PAD_X * 2);
    const scale = clamp(available / (this.firstWidth || 595), MIN_ZOOM, MAX_ZOOM);
    this.setZoom(scale);
    return scale;
  }

  onLocation(callback: (location: ReaderLocation) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  onKey(callback: (event: KeyboardEvent) => void): () => void {
    this.keyListeners.add(callback);
    return () => this.keyListeners.delete(callback);
  }

  async render(): Promise<void> {
    await this.display(`page:${this.currentPage}`);
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.epoch += 1;
    this.queue = [];
    this.observer.disconnect();
    this.scrollEl.removeEventListener('scroll', this.onScroll);
    this.scrollEl.removeEventListener('pointerup', this.onPointerUp);
    this.scrollEl.removeEventListener('click', this.onClick);
    this.scrollEl.removeEventListener('pointermove', this.onPointerMove);
    this.scrollEl.removeEventListener('pointerleave', this.onPointerLeave);
    if (this.raf) cancelAnimationFrame(this.raf);
    this.listeners.clear();
    this.keyListeners.clear();
    this.selectionListeners.clear();
    this.annotationListeners.clear();
    this.annotationHoverListeners.clear();
    for (const slot of this.slots) {
      slot.renderTask?.cancel();
      slot.textLayer?.cancel();
    }
    this.scrollEl.remove();
    try {
      await this.task.destroy();
    } catch {
      /* 已销毁 */
    }
  }
}

async function resolveOutline(
  doc: PDFDocumentProxy,
  items: Array<{ title: string; dest: unknown; items?: unknown[] }>,
  depth = 0,
): Promise<ReaderTocItem[]> {
  const out: ReaderTocItem[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const label = (item.title || '').replace(/\s+/g, ' ').trim() || '未命名章节';
    const page = await resolveDestPage(doc, item.dest);
    const current: ReaderTocItem = {
      id: `pdf-${depth}-${index}-${page ?? 0}`,
      label,
      href: page ? `page:${page}` : '',
      depth,
      page: page ?? undefined,
    };
    if (page) out.push(current);
    if (Array.isArray(item.items)) {
      out.push(...(await resolveOutline(doc, item.items as Array<{ title: string; dest: unknown; items?: unknown[] }>, depth + 1)));
    }
  }
  return out;
}

async function resolveDestPage(doc: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  try {
    let target: unknown = dest;
    if (typeof target === 'string') target = await doc.getDestination(target);
    if (!Array.isArray(target) || !target.length) return null;
    const first = target[0];
    if (!first) return null;
    const index = await doc.getPageIndex(first as never);
    return index + 1;
  } catch {
    return null;
  }
}

export async function openPdf(options: OpenPdfOptions): Promise<{
  engine: ReaderEngine;
  render: () => Promise<void>;
}> {
  const pdfjs = await loadPdfjs();
  const source = options.path
    ? {
        range: await createLocalPdfTransport(pdfjs.PDFDataRangeTransport, options.path),
        disableAutoFetch: true,
      }
    : { data: options.data };
  const task = pdfjs.getDocument({
    ...source,
    useSystemFonts: true,
    cMapUrl: `${import.meta.env.BASE_URL}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${import.meta.env.BASE_URL}pdfjs/standard_fonts/`,
  });
  const doc = await task.promise;
  const outline = await doc.getOutline().catch(() => []);
  const toc = outline ? await resolveOutline(doc, outline) : [];
  const initialPage =
    options.initialLocator?.format === 'pdf' && typeof options.initialLocator.page === 'number'
      ? clamp(Math.round(options.initialLocator.page), 1, doc.numPages)
      : 1;
  const pdf = new PdfReader(doc, task, options.container, toc, options.initialZoom, pdfjs.TextLayer as TextLayerCtor, initialPage);
  return { engine: pdf, render: () => pdf.render() };
}

export const PDF_DEFAULT_ZOOM = DEFAULT_ZOOM;
export const PDF_MIN_ZOOM = MIN_ZOOM;
export const PDF_MAX_ZOOM = MAX_ZOOM;
