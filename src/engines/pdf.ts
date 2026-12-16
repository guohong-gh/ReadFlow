import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import type {
  Annotation,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';
import type { OpenPdfOptions, LocateHit, LocateOptions, ReaderEngine } from '@/engines/reader';
import { createLocalPdfTransport } from '@/engines/pdfRange';
import {
  createTextIndex,
  excerptAround,
  rawSpan,
  searchIndex,
  type LocateMatch,
  type TextIndex,
} from '@/services/textLocate';
import { readTextCache, writeTextCache } from '@/services/textCache';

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

/** 归一化到页面宽高的矩形（0~1），与标注 locator 的 rect 同口径。 */
interface NormRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 单页里的一个文本 item：字符区间 + 归一化包围盒（旋转文本为 null，只跳页不闪烁）。 */
interface PageItem {
  start: number;
  end: number;
  rect: NormRect | null;
}

/** 单页文本与每个 item 的字符区间、坐标；定位命中时据此换算闪烁矩形。 */
interface PageText {
  text: string;
  items: PageItem[];
}

/** 把 pdf.js 的文本 item 包围盒换算成页面归一化矩形（原点左上，y 向下）。 */
function itemRect(item: { transform?: number[]; width?: number }, pageWidth: number, pageHeight: number): NormRect | null {
  const t = item.transform;
  if (!t || t.length < 6) return null;
  const [a, b, c, d, e, f] = t;
  // 旋转/斜切文本（|b| 或 |c| 明显非零）或倒置文本不做矩形，避免高亮错位。
  if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01 || a <= 0 || d <= 0) return null;
  const width = item.width ?? 0;
  if (!Number.isFinite(width) || width <= 0) return null;
  // PDF 用户坐标原点在左下、y 向上；d 是字号高度，框体从基线向上约一个字高、向下留一点降部。
  const height = d * 1.1;
  const left = e;
  const top = pageHeight - (f + d);
  const x = left / pageWidth;
  const y = top / pageHeight;
  const w = width / pageWidth;
  const h = height / pageHeight;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return { x, y, w, h };
}

/** 把 pdf.js 单页文本内容按坐标拼成纯文本，并记录每个 item 的字符区间与矩形。 */
function assemblePageText(
  content: Awaited<ReturnType<PDFPageProxy['getTextContent']>>,
  viewport: { width: number; height: number },
): PageText {
  const pageWidth = viewport.width || 1;
  const pageHeight = viewport.height || 1;
  let text = '';
  let lastX: number | null = null;
  let lastY: number | null = null;
  const items: PageItem[] = [];
  for (const raw of content.items) {
    const item = raw as { str?: string; transform?: number[]; width?: number; hasEOL?: boolean };
    const value = item.str;
    if (typeof value !== 'string' || !value) continue;
    const transform = item.transform;
    const x = transform ? transform[4] : null;
    const y = transform ? transform[5] : null;
    const font = transform ? Math.abs(transform[3]) || Math.hypot(transform[2], transform[3]) || 10 : 10;
    if (text && y !== null && lastY !== null) {
      if (Math.abs(y - lastY) > font * 0.5) text += '\n';
      else if (x !== null && lastX !== null && x - lastX > font * 0.16) text += ' ';
    }
    items.push({ start: text.length, end: text.length + value.length, rect: itemRect(item, pageWidth, pageHeight) });
    text += value;
    lastY = y;
    lastX = x !== null ? x + (item.width ?? 0) : null;
    if (item.hasEOL) {
      text += '\n';
      lastX = null;
    }
  }
  return { text, items };
}

/** 合并同一行里相邻或重叠的矩形，让闪烁高亮连成一段而不是碎块。 */
function mergeRects(input: NormRect[]): NormRect[] {
  const sorted = [...input].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: NormRect[] = [];
  for (const rect of sorted) {
    const last = out[out.length - 1];
    const sameLine = last && Math.abs(rect.y - last.y) <= Math.max(last.h, rect.h) * 0.5;
    const touching = last && rect.x <= last.x + last.w + 0.004;
    if (last && sameLine && touching) {
      const right = Math.max(last.x + last.w, rect.x + rect.w);
      const bottom = Math.max(last.y + last.h, rect.y + rect.h);
      last.w = right - last.x;
      last.h = bottom - last.y;
      last.y = Math.min(last.y, rect.y);
    } else {
      out.push({ ...rect });
    }
  }
  return out;
}

/** 校验缓存里读出的矩形字段是否完整。 */
function isNormRect(value: unknown): value is NormRect {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return ['x', 'y', 'w', 'h'].every((key) => typeof record[key] === 'number' && Number.isFinite(record[key] as number));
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
  private readonly pageTexts = new Map<number, PageText>();
  private readonly pageIndexes = new Map<number, TextIndex>();
  private textLayerKnown: boolean | null = null;
  private locateToken = 0;
  private flashEls: HTMLElement[] = [];
  private flashTimer = 0;
  private readonly cacheKey: string | null;
  private cacheLoaded = false;
  private cacheDirty = false;

  constructor(
    doc: PDFDocumentProxy,
    task: PDFDocumentLoadingTask,
    container: HTMLElement,
    toc: ReaderTocItem[],
    scale: number,
    TextLayerClass: TextLayerCtor,
    initialPage: number,
    cacheKey: string | null = null,
  ) {
    this.doc = doc;
    this.task = task;
    this.totalPages = doc.numPages;
    this.toc = toc;
    this.TextLayerClass = TextLayerClass;
    this.scale = clamp(scale, MIN_ZOOM, MAX_ZOOM);
    this.firstWidth = 595;
    this.firstHeight = 842;
    this.cacheKey = cacheKey;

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
    if (this.textLayerKnown !== null) return this.textLayerKnown;
    const end = Math.min(this.totalPages, 3);
    for (let pageNumber = 1; pageNumber <= end; pageNumber += 1) {
      try {
        const page = await this.getPage(pageNumber - 1);
        const content = await page.getTextContent();
        const hasText = content.items.some((item) => {
          const text = (item as { str?: string }).str;
          return typeof text === 'string' && text.trim().length > 0;
        });
        if (hasText) {
          this.textLayerKnown = true;
          return true;
        }
      } catch {
        /* 某一页解析失败不阻断整体判断，继续检查下一页。 */
      }
    }
    this.textLayerKnown = false;
    return false;
  }

  /**
   * 按 PDF.js 返回的 item 顺序拼装单页文本：同一行内按坐标补空格，跨行补换行。
   * 保留每个 item 的字符区间，P1 做矩形高亮时可直接复用。
   */
  private async pageText(page: number): Promise<PageText | null> {
    const cached = this.pageTexts.get(page);
    if (cached) return cached;
    try {
      const proxy = await this.getPage(page - 1);
      const content = await proxy.getTextContent();
      const viewport = proxy.getViewport({ scale: 1 });
      const payload = assemblePageText(content, viewport);
      this.pageTexts.set(page, payload);
      if (this.cacheKey) this.cacheDirty = true;
      return payload;
    } catch {
      return null;
    }
  }

  private async pageIndex(page: number): Promise<TextIndex | null> {
    const cached = this.pageIndexes.get(page);
    if (cached) return cached;
    const payload = await this.pageText(page);
    if (!payload || !payload.text.trim()) return null;
    const index = createTextIndex(payload.text);
    this.pageIndexes.set(page, index);
    return index;
  }

  /** 本章（目录项区间）覆盖的页码；无目录时退化为全书。 */
  private chapterPageRange(): { start: number; end: number } {
    const page = clamp(this.currentPage, 1, this.totalPages);
    const chapter = this.chapterFor(page);
    const start = chapter?.page ?? 1;
    const next = this.toc.find((item) => typeof item.page === 'number' && item.page > start);
    const end = next?.page ? Math.min(this.totalPages, next.page - 1) : this.totalPages;
    return { start: clamp(start, 1, this.totalPages), end: Math.max(start, end) };
  }

  private hitForPage(page: number, index: TextIndex, match: LocateMatch): LocateHit {
    const span = rawSpan(index.raw, index.norm, match.start, match.end);
    const excerpt = excerptAround(index.raw, span.start, span.end, 24);
    return {
      target: `page:${page}`,
      chapterTitle: this.chapterFor(page)?.label ?? null,
      percent: this.percentFor(page),
      excerpt: excerpt.text,
      excerptSpan: { start: excerpt.matchStart, end: excerpt.matchEnd },
      score: match.score,
      exact: match.exact,
      span,
      page,
    };
  }

  async locateText(query: string, options: LocateOptions): Promise<LocateHit[]> {
    if (this.destroyed) return [];
    if (!(await this.hasText())) {
      throw { code: 'UNSUPPORTED_NO_TEXT_LAYER', message: '该 PDF 没有文字层，暂不支持文本定位' };
    }
    if (options.signal?.aborted) return [];
    await this.ensureCacheLoaded();
    if (this.destroyed) return [];
    const token = ++this.locateToken;
    const limit = options.limit ?? 5;
    const range = options.scope === 'chapter' ? this.chapterPageRange() : { start: 1, end: this.totalPages };
    const found: Array<{ hit: LocateHit; score: number }> = [];
    const nearMisses: Array<{ hit: LocateHit; score: number }> = [];
    const total = Math.max(0, range.end - range.start + 1);
    let done = 0;
    options.onProgress?.(0, total);
    for (let page = range.start; page <= range.end; page += 1) {
      if (this.destroyed || token !== this.locateToken) return [];
      if (options.signal?.aborted) return [];
      let index = this.pageIndexes.get(page) ?? null;
      if (!index) index = await this.pageIndex(page);
      if (options.signal?.aborted) return [];
      done += 1;
      if (token !== this.locateToken) return [];
      options.onProgress?.(done, total);
      options.onDetail?.(`正在读取第 ${page} / ${this.totalPages} 页`);
      if (!index) continue;
      const outcome = searchIndex(index, query, { limit });
      for (const match of outcome.matches) {
        found.push({ hit: this.hitForPage(page, index, match), score: match.score });
      }
      for (const match of outcome.nearMisses) {
        nearMisses.push({ hit: this.hitForPage(page, index, match), score: match.score });
      }
      // 每 8 页让出一次主线程，保证取消按钮与进度重绘可响应。
      if (done % 8 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (options.signal?.aborted) return [];
    // 全书范围搜完后把新抽取的页文本 + item 坐标落盘，下次打开直接读。
    if (options.scope === 'book' && !this.destroyed) void this.saveCache();
    // P0 只做页码级定位，按分数取前 N 条。
    const rank = (items: Array<{ hit: LocateHit; score: number }>, size: number) =>
      items
        .sort((a, b) => b.score - a.score || (a.hit.page ?? 0) - (b.hit.page ?? 0))
        .slice(0, size)
        .map((item) => item.hit);
    if (found.length) return rank(found, limit);
    // 无命中时给面板 3 条最相近页面，提示可能是译本或 OCR 差异。
    return rank(nearMisses, 3).map((hit) => ({ ...hit, nearMiss: true }));
  }

  async locatePercent(percent: number): Promise<LocateHit | null> {
    if (this.destroyed) return null;
    const clamped = Math.min(1, Math.max(0, percent));
    const page = clamp(Math.round(clamped * Math.max(0, this.totalPages - 1)) + 1, 1, this.totalPages);
    await this.display(`page:${page}`);
    return {
      target: `page:${page}`,
      chapterTitle: this.chapterFor(page)?.label ?? null,
      percent: this.percentFor(page),
      excerpt: '',
      score: 1,
      exact: true,
      page,
    };
  }

  /** 按命中区间换算闪烁矩形：取页内文本 item 坐标，同行的相邻块合并后临时画在页面上，1.2s 后移除。 */
  flash(hit: LocateHit): void {
    if (this.destroyed || !hit.page || !hit.span) return;
    this.clearFlash();
    const slot = this.slots[hit.page - 1];
    if (!slot || !slot.rendered) return;
    const rects = this.rectsForSpan(hit.page, hit.span);
    if (!rects.length) return;
    for (const rect of rects) {
      const el = document.createElement('div');
      el.className = 'reader-pdf-locate-flash';
      el.style.left = `${clamp(rect.x, 0, 1) * 100}%`;
      el.style.top = `${clamp(rect.y, 0, 1) * 100}%`;
      el.style.width = `${clamp(rect.w, 0, 1) * 100}%`;
      el.style.height = `${clamp(rect.h, 0, 1) * 100}%`;
      slot.highlightLayerEl.appendChild(el);
      this.flashEls.push(el);
    }
    this.flashTimer = window.setTimeout(() => this.clearFlash(), 1200);
  }

  private clearFlash(): void {
    if (this.flashTimer) {
      window.clearTimeout(this.flashTimer);
      this.flashTimer = 0;
    }
    for (const el of this.flashEls) el.remove();
    this.flashEls = [];
  }

  /** 把页内字符区间映射到文本 item 的归一化矩形，并按字符比例裁剪不完整的 item。 */
  private rectsForSpan(page: number, span: { start: number; end: number }): NormRect[] {
    const payload = this.pageTexts.get(page);
    if (!payload) return [];
    const rects: NormRect[] = [];
    for (const item of payload.items) {
      if (!item.rect || item.end <= span.start || item.start >= span.end) continue;
      const length = item.end - item.start;
      if (length <= 0) continue;
      const from = Math.max(0, span.start - item.start);
      const to = Math.min(length, span.end - item.start);
      if (to <= from) continue;
      const r = item.rect;
      const ratioFrom = from / length;
      const ratioTo = to / length;
      rects.push({
        x: r.x + r.w * ratioFrom,
        y: r.y,
        w: Math.max(0.002, r.w * (ratioTo - ratioFrom)),
        h: r.h,
      });
    }
    return mergeRects(rects);
  }

  /** 首次定位时尝试读磁盘缓存（textcache/<key>.json）；损坏或缺失按未命中处理。 */
  private async ensureCacheLoaded(): Promise<void> {
    if (this.cacheLoaded || !this.cacheKey) return;
    this.cacheLoaded = true;
    const raw = await readTextCache(this.cacheKey);
    if (!raw || this.destroyed) return;
    try {
      const stored = JSON.parse(raw) as { v?: unknown; pages?: unknown };
      if (stored?.v !== 1 || !Array.isArray(stored.pages)) return;
      for (const entry of stored.pages as Array<{ page?: unknown; text?: unknown; items?: unknown }>) {
        const page = entry?.page;
        if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > this.totalPages) continue;
        if (this.pageTexts.has(page) || typeof entry.text !== 'string') continue;
        const items: PageItem[] = [];
        if (Array.isArray(entry.items)) {
          for (const rawItem of entry.items as Array<{ start?: unknown; end?: unknown; rect?: unknown }>) {
            if (typeof rawItem?.start !== 'number' || typeof rawItem?.end !== 'number') continue;
            items.push({
              start: rawItem.start,
              end: rawItem.end,
              rect: isNormRect(rawItem.rect) ? { ...rawItem.rect } : null,
            });
          }
        }
        this.pageTexts.set(page, { text: entry.text, items });
      }
    } catch {
      /* 缓存损坏：忽略，按未命中重建 */
    }
  }

  /** 把已抽取的页文本与 item 坐标写入磁盘缓存；写失败静默忽略。 */
  private async saveCache(): Promise<void> {
    if (!this.cacheKey || !this.cacheDirty || this.destroyed) return;
    this.cacheDirty = false;
    const pages = Array.from(this.pageTexts.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([page, payload]) => ({
        page,
        text: payload.text,
        items: payload.items.map((item) => ({ start: item.start, end: item.end, rect: item.rect })),
      }));
    await writeTextCache(this.cacheKey, JSON.stringify({ v: 1, pages }));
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
    this.locateToken += 1;
    this.clearFlash();
    this.pageTexts.clear();
    this.pageIndexes.clear();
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
  const pdf = new PdfReader(doc, task, options.container, toc, options.initialZoom, pdfjs.TextLayer as TextLayerCtor, initialPage, options.cacheKey ?? null);
  return { engine: pdf, render: () => pdf.render() };
}

export const PDF_DEFAULT_ZOOM = DEFAULT_ZOOM;
export const PDF_MIN_ZOOM = MIN_ZOOM;
export const PDF_MAX_ZOOM = MAX_ZOOM;

export interface ExtractedPdfText {
  page: number;
  text: string;
}

/**
 * 跨书定位用：脱离阅读容器提取整本 PDF 的纯文本。
 * 优先读 textcache（与阅读页同一缓存键与格式），未命中时逐页抽取并回写缓存；
 * 缓存里同时保留 item 坐标，后续打开这本书做定位/闪烁时可直接复用。
 */
export async function extractPdfBookText(
  data: ArrayBuffer,
  options: {
    cacheKey?: string | null;
    onProgress?: (done: number, total: number) => void;
    /** 跨书检索取消标记：每页开始前检查，已取消则中止且不写缓存 */
    signal?: { aborted: boolean };
  } = {},
): Promise<ExtractedPdfText[]> {
  const cacheKey = options.cacheKey ?? null;
  if (cacheKey) {
    const raw = await readTextCache(cacheKey);
    if (raw) {
      try {
        const stored = JSON.parse(raw) as { v?: unknown; pages?: unknown };
        if (stored?.v === 1 && Array.isArray(stored.pages)) {
          const pages: ExtractedPdfText[] = [];
          for (const entry of stored.pages as Array<{ page?: unknown; text?: unknown }>) {
            if (typeof entry?.page === 'number' && typeof entry.text === 'string') {
              pages.push({ page: entry.page, text: entry.text });
            }
          }
          if (pages.length) {
            pages.sort((a, b) => a.page - b.page);
            options.onProgress?.(pages.length, pages.length);
            return pages;
          }
        }
      } catch {
        /* 缓存损坏按未命中重建 */
      }
    }
  }
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    cMapUrl: `${import.meta.env.BASE_URL}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${import.meta.env.BASE_URL}pdfjs/standard_fonts/`,
  });
  try {
    const doc = await task.promise;
    const total = doc.numPages;
    const pages: ExtractedPdfText[] = [];
    const cachedPages: Array<{ page: number; text: string; items: PageItem[] }> = [];
    options.onProgress?.(0, total);
    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
      if (options.signal?.aborted) {
        throw { code: 'LOCATE_ABORTED', message: '已取消检索' };
      }
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const payload = assemblePageText(content, page.getViewport({ scale: 1 }));
      pages.push({ page: pageNumber, text: payload.text });
      cachedPages.push({ page: pageNumber, text: payload.text, items: payload.items });
      options.onProgress?.(pageNumber, total);
    }
    if (options.signal?.aborted) {
      throw { code: 'LOCATE_ABORTED', message: '已取消检索' };
    }
    if (cacheKey) {
      await writeTextCache(cacheKey, JSON.stringify({ v: 1, pages: cachedPages }));
    }
    return pages;
  } finally {
    try {
      await task.destroy();
    } catch {
      /* 已销毁 */
    }
  }
}
