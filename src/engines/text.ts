import type {
  Annotation,
  Locator,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';
import type { OpenTextOptions, ReaderEngine } from '@/engines/reader';

const PAGE_STEP = 0.86;
const MAX_PARAGRAPH = 2400;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function isChapterLine(line: string): boolean {
  const value = line.trim();
  if (!value || value.length > 80) return false;
  return /^(第[一二三四五六七八九十百千万零〇0-9]+[章节卷部篇回]|序章|序言|前言|后记|尾声|终章|楔子|引子)\s*/.test(value);
}

interface TextDocument {
  content: HTMLElement;
  toc: ReaderTocItem[];
  targets: Map<string, HTMLElement>;
}

function addParagraph(parent: HTMLElement, raw: string): HTMLElement | null {
  let text = raw.trim();
  if (!text) return null;
  let first: HTMLElement | null = null;
  while (text.length > MAX_PARAGRAPH) {
    let cut = text.lastIndexOf('\n', MAX_PARAGRAPH);
    if (cut < 400) cut = MAX_PARAGRAPH;
    const part = text.slice(0, cut).trim();
    text = text.slice(cut).trimStart();
    if (!part) continue;
    const p = document.createElement('p');
    p.textContent = part;
    parent.appendChild(p);
    first ??= p;
  }
  if (text) {
    const p = document.createElement('p');
    p.textContent = text;
    parent.appendChild(p);
    first ??= p;
  }
  return first;
}

function buildTxtDocument(text: string): TextDocument {
  const content = document.createElement('div');
  content.className = 'txt-content';
  const targets = new Map<string, HTMLElement>();
  const toc: ReaderTocItem[] = [];
  let paragraphLines: string[] = [];
  let firstBlock: HTMLElement | null = null;
  let chapterIndex = 0;

  const flush = () => {
    if (!paragraphLines.length) return;
    const block = addParagraph(content, paragraphLines.join('\n'));
    firstBlock ??= block;
    paragraphLines = [];
  };

  for (const line of normalizeText(text).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    if (isChapterLine(trimmed)) {
      flush();
      const id = `txt-h-${chapterIndex++}`;
      const heading = document.createElement('h2');
      heading.id = id;
      heading.className = 'text-chapter';
      heading.textContent = trimmed;
      content.appendChild(heading);
      targets.set(`heading:${id}`, heading);
      toc.push({ id, label: trimmed, href: `heading:${id}`, depth: 0 });
      firstBlock ??= heading;
    } else {
      paragraphLines.push(trimmed);
    }
  }
  flush();

  if (!toc.length) {
    const first = firstBlock ?? addParagraph(content, '这份文本没有可显示的内容。');
    if (first) {
      first.id = 'txt-start';
      targets.set('heading:txt-start', first);
      toc.push({ id: 'txt-start', label: '正文', href: 'heading:txt-start', depth: 0 });
    }
  }

  return { content, toc, targets };
}

async function buildMarkdownDocument(text: string): Promise<TextDocument> {
  const { default: MarkdownIt } = await import('markdown-it');
  const renderer = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: false,
  });
  const content = document.createElement('div');
  content.className = 'markdown-content';
  content.innerHTML = renderer.render(normalizeText(text));

  const toc: ReaderTocItem[] = [];
  const targets = new Map<string, HTMLElement>();
  let index = 0;
  for (const heading of Array.from(content.querySelectorAll('h1, h2, h3, h4, h5, h6')) as HTMLElement[]) {
    const id = `md-h-${index++}`;
    heading.id = id;
    heading.classList.add('md-heading');
    const label = (heading.textContent ?? '').replace(/\s+/g, ' ').trim() || '未命名章节';
    const level = Number.parseInt(heading.tagName.slice(1), 10);
    toc.push({
      id,
      label,
      href: `heading:${id}`,
      depth: Math.max(0, Math.min(3, level - 1)),
    });
    targets.set(`heading:${id}`, heading);
  }

  if (!toc.length) {
    const first = content.firstElementChild as HTMLElement | null;
    if (first) {
      first.id = 'md-start';
      targets.set('heading:md-start', first);
      toc.push({ id: 'md-start', label: '正文', href: 'heading:md-start', depth: 0 });
    }
  }

  return { content, toc, targets };
}

class TextReader implements ReaderEngine {
  readonly toc: ReaderTocItem[];
  private readonly scrollEl: HTMLDivElement;
  private readonly contentEl: HTMLElement;
  private readonly targets: Map<string, HTMLElement>;
  private readonly blocks: HTMLElement[] = [];
  private readonly listeners = new Set<(location: ReaderLocation) => void>();
  private readonly selectionListeners = new Set<(selection: ReaderSelection | null) => void>();
  private readonly annotationListeners = new Set<(id: string) => void>();
  private readonly annotationHoverListeners = new Set<(hover: ReaderAnnotationHover | null) => void>();
  private readonly initialOffset: number;
  private readonly format: 'txt' | 'markdown';
  private readonly onScroll = () => this.scheduleEmit();
  private readonly onPointerUp = () => {
    window.setTimeout(() => this.emitSelection(), 0);
  };
  private readonly onContentClick = (event: MouseEvent) => {
    const mark = (event.target as HTMLElement | null)?.closest?.('mark[data-annotation-id]');
    const id = mark?.getAttribute('data-annotation-id');
    if (!id) return;
    for (const listener of this.annotationListeners) listener(id);
  };
  private readonly onContentPointerMove = (event: PointerEvent) => {
    if (event.buttons !== 0) {
      this.clearHover();
      return;
    }
    const mark = (event.target as HTMLElement | null)?.closest?.('mark[data-annotation-id]');
    const id = mark?.getAttribute('data-annotation-id');
    if (!id) {
      this.clearHover();
      return;
    }
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    for (const listener of this.annotationHoverListeners) {
      listener({ id, x: event.clientX, y: event.clientY });
    }
  };
  private readonly onContentPointerLeave = () => this.clearHover();
  private currentOffset = 0;
  private hoveredId: string | null = null;
  private selection: Selection | null = null;
  private currentPage = 1;
  private totalPages = 1;
  private spacer: HTMLElement | null = null;
  private raf = 0;
  private destroyed = false;

  constructor(
    container: HTMLElement,
    doc: TextDocument,
    style: ReaderStyle,
    initialOffset: number,
    format: 'txt' | 'markdown',
  ) {
    this.toc = doc.toc;
    this.contentEl = doc.content;
    this.contentEl.classList.add('text-content');
    this.targets = doc.targets;
    this.initialOffset = initialOffset;
    this.format = format;

    this.scrollEl = document.createElement('div');
    this.scrollEl.className = 'text-scroll';
    this.scrollEl.setAttribute('role', 'region');
    this.scrollEl.setAttribute('aria-label', '文本内容');
    this.scrollEl.appendChild(this.contentEl);
    container.replaceChildren(this.scrollEl);

    this.collectBlocks();
    this.applyStyle(style, false);
    this.scrollEl.addEventListener('scroll', this.onScroll, { passive: true });
    this.scrollEl.addEventListener('pointerup', this.onPointerUp);
    this.contentEl.addEventListener('click', this.onContentClick);
    this.contentEl.addEventListener('pointermove', this.onContentPointerMove, { passive: true });
    this.contentEl.addEventListener('pointerleave', this.onContentPointerLeave);
  }

  private collectBlocks(): void {
    const children = Array.from(this.contentEl.children) as HTMLElement[];
    let offset = 0;
    for (const child of children) {
      child.dataset.offset = String(offset);
      this.blocks.push(child);
      offset += Math.max(1, (child.textContent ?? '').length);
    }
    this.totalPages = this.pageCount();
  }

  private pageCount(): number {
    return Math.max(1, Math.ceil(this.scrollEl.scrollHeight / Math.max(1, this.scrollEl.clientHeight)));
  }

  private blockTop(block: HTMLElement): number {
    return block.getBoundingClientRect().top - this.scrollEl.getBoundingClientRect().top + this.scrollEl.scrollTop;
  }

  private maxScroll(): number {
    return Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
  }

  private offsetAtScroll(): number {
    if (!this.blocks.length) return 0;
    const threshold = this.scrollEl.scrollTop + Math.min(72, this.scrollEl.clientHeight * 0.2);
    let offset = 0;
    for (const block of this.blocks) {
      const top = this.blockTop(block);
      if (top > threshold) break;
      offset = Number.parseInt(block.dataset.offset ?? '0', 10) || 0;
    }
    return offset;
  }

  private targetFor(item: ReaderTocItem): HTMLElement | null {
    return this.targets.get(item.href) ?? this.targets.get(item.id) ?? null;
  }

  private chapterFor(thresholdTop: number): { item: ReaderTocItem; top: number } | null {
    let active: { item: ReaderTocItem; top: number } | null = null;
    for (const item of this.toc) {
      const target = this.targetFor(item);
      if (!target) continue;
      const top = this.blockTop(target);
      if (top <= thresholdTop + 1) active = { item, top };
    }
    if (!active && this.toc.length) {
      const first = this.toc[0];
      const target = this.targetFor(first);
      if (target) return { item: first, top: this.blockTop(target) };
    }
    return active;
  }

  private location(): ReaderLocation {
    const maxScroll = this.maxScroll();
    const atStart = this.scrollEl.scrollTop <= 2;
    const atEnd = maxScroll <= 2 || this.scrollEl.scrollTop >= maxScroll - 2;
    const offset = this.offsetAtScroll();
    this.currentOffset = offset;
    const percent = maxScroll <= 2 ? 0 : atEnd ? 1 : clamp(this.scrollEl.scrollTop / maxScroll, 0, 0.999);
    this.totalPages = this.pageCount();
    this.currentPage = Math.min(
      this.totalPages,
      Math.max(1, Math.floor(this.scrollEl.scrollTop / Math.max(1, this.scrollEl.clientHeight)) + 1),
    );
    if (atEnd) this.currentPage = this.totalPages;
    const threshold = this.scrollEl.scrollTop + Math.min(96, this.scrollEl.clientHeight * 0.24);
    const chapter = this.chapterFor(threshold);
    return {
      cfi: '',
      href: chapter?.item.href ?? `offset:${offset}`,
      chapterTitle: chapter?.item.label ?? null,
      percent,
      page: this.totalPages > 0 ? this.currentPage : null,
      totalPages: this.totalPages,
      atStart,
      atEnd,
      charOffset: offset,
    };
  }

  private scheduleEmit(): void {
    if (this.destroyed || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.emit();
    });
  }

  private emit(): void {
    if (this.destroyed) return;
    const next = this.location();
    for (const listener of this.listeners) listener(next);
  }

  private scrollToOffset(offset: number): void {
    if (!this.blocks.length) return;
    this.removeSpacer();
    if (offset <= 0) {
      this.scrollEl.scrollTop = 0;
      this.currentOffset = 0;
      return;
    }
    let target = this.blocks[0];
    for (const block of this.blocks) {
      const value = Number.parseInt(block.dataset.offset ?? '0', 10) || 0;
      if (value > offset) break;
      target = block;
    }
    this.ensureSpacer(target);
    const top = this.blockTop(target);
    const next = clamp(top - 10, 0, this.maxScroll());
    this.scrollEl.scrollTop = next >= this.maxScroll() - 8 ? this.maxScroll() : next;
    this.currentOffset = offset;
  }

  private scrollToTarget(target: HTMLElement): void {
    this.removeSpacer();
    this.ensureSpacer(target);
    const top = this.blockTop(target);
    const next = clamp(top - 12, 0, this.maxScroll());
    this.scrollEl.scrollTop = next >= this.maxScroll() - 8 ? this.maxScroll() : next;
  }

  private removeSpacer(): void {
    this.spacer?.remove();
    this.spacer = null;
  }

  private ensureSpacer(target: HTMLElement): void {
    const top = this.blockTop(target);
    const needed = top - 10 + this.scrollEl.clientHeight - this.scrollEl.scrollHeight;
    if (needed <= 0) return;
    const spacer = document.createElement('div');
    spacer.className = 'text-end-spacer';
    spacer.style.height = `${Math.ceil(needed)}px`;
    spacer.setAttribute('aria-hidden', 'true');
    this.scrollEl.appendChild(spacer);
    this.spacer = spacer;
  }

  private async afterScroll(): Promise<void> {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    this.emit();
  }

  async display(target?: string): Promise<void> {
    if (!target) {
      this.scrollEl.scrollTop = 0;
      await this.afterScroll();
      return;
    }
    const offset = /^offset:(\d+)$/.exec(target);
    if (offset) {
      this.scrollToOffset(Number.parseInt(offset[1], 10));
      await this.afterScroll();
      return;
    }
    if (target.startsWith('heading:')) {
      const element = this.targets.get(target);
      if (element) {
        this.scrollToTarget(element);
        await this.afterScroll();
      }
      return;
    }
    this.scrollEl.scrollTop = 0;
    await this.afterScroll();
  }

  async next(): Promise<void> {
    if (this.scrollEl.scrollTop >= this.maxScroll() - 2) return;
    this.scrollEl.scrollTop = clamp(
      this.scrollEl.scrollTop + this.scrollEl.clientHeight * PAGE_STEP,
      0,
      this.maxScroll(),
    );
    await this.afterScroll();
  }

  async prev(): Promise<void> {
    if (this.scrollEl.scrollTop <= 2) return;
    this.scrollEl.scrollTop = clamp(
      this.scrollEl.scrollTop - this.scrollEl.clientHeight * PAGE_STEP,
      0,
      this.maxScroll(),
    );
    await this.afterScroll();
  }

  resize(_width: number, _height: number): void {
    if (this.destroyed) return;
    this.emit();
  }

  applyStyle(style: ReaderStyle, emit = true): void {
    if (this.destroyed) return;
    const top = this.scrollEl.scrollTop;
    this.contentEl.style.fontSize = `${style.fontSize}px`;
    this.contentEl.style.lineHeight = String(style.lineHeight);
    this.contentEl.style.color = style.foreground;
    this.scrollEl.scrollTop = top;
    if (emit) this.emit();
  }

  private blockPoint(node: Node, offset: number): { block: HTMLElement; blockStart: number; local: number } | null {
    let el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    while (el && el.parentElement !== this.contentEl) el = el.parentElement;
    if (!el || !this.contentEl.contains(el)) return null;
    const blockStart = Number.parseInt(el.dataset.offset ?? '0', 10) || 0;
    try {
      const pre = document.createRange();
      pre.setStart(el, 0);
      pre.setEnd(node, offset);
      return { block: el, blockStart, local: pre.toString().length };
    } catch {
      return null;
    }
  }

  private emitSelection(): void {
    if (this.destroyed) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      this.selection = null;
      for (const listener of this.selectionListeners) listener(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!this.contentEl.contains(range.commonAncestorContainer)) {
      this.selection = null;
      for (const listener of this.selectionListeners) listener(null);
      return;
    }
    const start = this.blockPoint(range.startContainer, range.startOffset);
    const end = this.blockPoint(range.endContainer, range.endOffset);
    const text = selection.toString().replace(/\s+/g, ' ').trim();
    if (!start || !end || !text || end.blockStart + end.local <= start.blockStart + start.local) {
      this.selection = null;
      for (const listener of this.selectionListeners) listener(null);
      return;
    }
    const startAbs = start.blockStart + start.local;
    const endAbs = end.blockStart + end.local;
    const chapter = this.chapterFor(this.blockTop(start.block) + 1);
    const percent = this.location().percent;
    const rects = range.getClientRects();
    const first = rects.length ? rects[0] : range.getBoundingClientRect();
    const contextBefore =
      (start.block.textContent ?? '').slice(Math.max(0, start.local - 40), start.local) || null;
    const contextAfter = (end.block.textContent ?? '').slice(end.local, end.local + 40) || null;
    const paragraphText = (start.block.textContent ?? '').replace(/\s+/g, ' ').trim() || null;
    this.selection = selection;
    const payload: ReaderSelection = {
      text,
      chapterTitle: chapter?.item.label ?? null,
      paragraphText,
      contextBefore,
      contextAfter,
      rect: {
        left: first.left,
        top: first.top,
        width: first.width,
        height: first.height,
      },
      locator: {
        v: 1,
        format: this.format,
        charOffset: startAbs,
        charLength: endAbs - startAbs,
        chapterTitle: chapter?.item.label ?? undefined,
        percent,
      },
    };
    for (const listener of this.selectionListeners) listener(payload);
  }

  private clearMarks(): void {
    const marks = Array.from(this.contentEl.querySelectorAll('mark[data-annotation-id]'));
    for (const mark of marks) {
      if (mark.parentNode) mark.replaceWith(...Array.from(mark.childNodes));
    }
    this.contentEl.normalize();
  }

  private applyHighlight(annotation: Annotation): void {
    const start = annotation.locator.charOffset;
    const length = annotation.locator.charLength;
    if (typeof start !== 'number' || typeof length !== 'number' || !Number.isFinite(start) || length <= 0) return;
    const end = start + length;
    if (!annotation.color) return;
    const walker = document.createTreeWalker(this.contentEl, NodeFilter.SHOW_TEXT);
    const nodes: Array<{ node: Text; start: number; end: number }> = [];
    let node: Node | null = walker.nextNode();
    while (node) {
      const point = this.blockPoint(node, 0);
      if (point) {
        const nodeText = node as Text;
        nodes.push({ node: nodeText, start: point.blockStart + point.local, end: point.blockStart + point.local + nodeText.length });
      }
      node = walker.nextNode();
    }
    for (const item of nodes) {
      const from = Math.max(start, item.start);
      const to = Math.min(end, item.end);
      if (from >= to) continue;
      let target = item.node;
      const localFrom = from - item.start;
      const localTo = to - item.start;
      if (localFrom > 0) target = target.splitText(localFrom);
      if (localTo - localFrom < target.length) target.splitText(localTo - localFrom);
      if (!target.length) continue;
      const mark = document.createElement('mark');
      mark.className = `reader-hl hl-${annotation.color}${annotation.type === 'note' ? ' is-note' : ''}`;
      mark.dataset.annotationId = annotation.id;
      target.replaceWith(mark);
      mark.appendChild(target);
    }
  }

  setAnnotations(annotations: Annotation[]): void {
    if (this.destroyed) return;
    this.clearHover();
    const top = this.scrollEl.scrollTop;
    this.clearMarks();
    const highlights = annotations
      .filter(
        (item) =>
          item.type !== 'bookmark' &&
          item.locator.format === this.format &&
          typeof item.locator.charOffset === 'number' &&
          typeof item.locator.charLength === 'number' &&
          item.locator.charLength > 0,
      )
      .sort((a, b) => (a.locator.charOffset ?? 0) - (b.locator.charOffset ?? 0));
    for (const item of highlights) this.applyHighlight(item);
    this.scrollEl.scrollTop = top;
    this.emit();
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

  private clearHover(): void {
    if (!this.hoveredId) return;
    this.hoveredId = null;
    for (const listener of this.annotationHoverListeners) listener(null);
  }

  clearSelection(): void {
    this.selection?.removeAllRanges();
    this.selection = null;
    for (const listener of this.selectionListeners) listener(null);
  }

  onLocation(callback: (location: ReaderLocation) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  onKey(_callback: (event: KeyboardEvent) => void): () => void {
    return () => {};
  }

  async render(): Promise<void> {
    await this.display(this.initialOffset > 0 ? `offset:${this.initialOffset}` : 'offset:0');
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.scrollEl.removeEventListener('scroll', this.onScroll);
    this.scrollEl.removeEventListener('pointerup', this.onPointerUp);
    this.contentEl.removeEventListener('click', this.onContentClick);
    this.contentEl.removeEventListener('pointermove', this.onContentPointerMove);
    this.contentEl.removeEventListener('pointerleave', this.onContentPointerLeave);
    this.listeners.clear();
    this.selectionListeners.clear();
    this.annotationListeners.clear();
    this.annotationHoverListeners.clear();
    this.scrollEl.remove();
  }
}

function textInitialOffset(locator: Locator | null): number {
  if (!locator) return 0;
  return typeof locator.charOffset === 'number' && Number.isFinite(locator.charOffset)
    ? Math.max(0, Math.round(locator.charOffset))
    : 0;
}

export async function openTxt(options: OpenTextOptions): Promise<{
  engine: ReaderEngine;
  render: () => Promise<void>;
}> {
  const doc = buildTxtDocument(options.text);
  const engine = new TextReader(options.container, doc, options.style, textInitialOffset(options.initialLocator), 'txt');
  return { engine, render: () => engine.render() };
}

export async function openMarkdown(options: OpenTextOptions): Promise<{
  engine: ReaderEngine;
  render: () => Promise<void>;
}> {
  const doc = await buildMarkdownDocument(options.text);
  const engine = new TextReader(options.container, doc, options.style, textInitialOffset(options.initialLocator), 'markdown');
  return { engine, render: () => engine.render() };
}
