import type {
  Annotation,
  Locator,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';
import type { OpenTextOptions, LocateHit, LocateOptions, ReaderEngine } from '@/engines/reader';
import {
  createTextIndex,
  excerptAround,
  normIndexOf,
  rawSpan,
  searchIndex,
  type LocateMatch,
  type TextIndex,
} from '@/services/textLocate';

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
  /** 定位用的全文：正文块按顺序以换行拼接，偏移与 blockSpans 一致 */
  private searchText = '';
  private readonly blockSpans = new Map<HTMLElement, { start: number; end: number }>();
  private readonly blockList: Array<{ block: HTMLElement; start: number; end: number }> = [];
  private textIndex: TextIndex | null = null;
  private flashMark: HTMLElement | null = null;
  private flashTimer = 0;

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
    let distance = 0;
    for (const child of children) {
      child.dataset.offset = String(offset);
      this.blocks.push(child);
      offset += Math.max(1, (child.textContent ?? '').length);
      // 定位用的全文与块级 data-offset 分开维护：前者要保留段间换行，后者是进度恢复的口径。
      const text = child.textContent ?? '';
      const span = { start: distance, end: distance + text.length };
      this.blockSpans.set(child, span);
      this.blockList.push({ block: child, ...span });
      this.searchText += `${text}\n`;
      distance = span.end + 1;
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

  private ensureIndex(): TextIndex {
    this.textIndex ??= createTextIndex(this.searchText);
    return this.textIndex;
  }

  private blockAt(offset: number): HTMLElement | null {
    if (!this.blockList.length) return null;
    let low = 0;
    let high = this.blockList.length - 1;
    let found = this.blockList[0];
    while (low <= high) {
      const mid = (low + high) >> 1;
      const entry = this.blockList[mid];
      if (entry.start <= offset) {
        found = entry;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return found.block;
  }

  /** 当前章节在全文里的区间；目录项对应标题块。 */
  private chapterRange(): { start: number; end: number } | null {
    const entries: Array<{ start: number; end: number }> = [];
    for (const item of this.toc) {
      const target = this.targetFor(item);
      const span = target ? this.blockSpans.get(target) : undefined;
      if (span) entries.push(span);
    }
    if (!entries.length) return null;
    entries.sort((a, b) => a.start - b.start);
    for (let index = 0; index < entries.length; index += 1) {
      const next = entries[index + 1];
      if (this.currentOffset >= entries[index].start && (!next || this.currentOffset < next.start)) {
        return next ? { start: entries[index].start, end: next.start } : entries[index];
      }
    }
    return entries[entries.length - 1];
  }

  private chapterLabelAt(offset: number): string | null {
    let label: string | null = this.toc[0]?.label ?? null;
    let best = -1;
    for (const item of this.toc) {
      const target = this.targetFor(item);
      const span = target ? this.blockSpans.get(target) : undefined;
      if (!span || span.start > offset || span.start < best) continue;
      best = span.start;
      label = item.label;
    }
    return label;
  }

  /**
   * TXT 的进度百分比是「滚动比例」而不是「字数比例」（页脚与保存的 percent 都用它），
   * 因此候选的百分比也按命中块在滚动高度里的位置估算，跳转后页脚数值才不会对不上。
   */
  private percentAtBlock(block: HTMLElement | null): number {
    if (!block) return 0;
    const maxScroll = this.maxScroll();
    if (maxScroll <= 2) return 0;
    return clamp(this.blockTop(block) / maxScroll, 0, 1);
  }

  private hitFor(index: TextIndex, match: LocateMatch): LocateHit {
    const span = rawSpan(this.searchText, index.norm, match.start, match.end);
    const block = this.blockAt(span.start);
    const excerpt = excerptAround(this.searchText, span.start, span.end, 24);
    return {
      // 命中块的开头；display 已支持 offset:N，块内精确定位交给 flash。
      target: `offset:${block?.dataset.offset ?? '0'}`,
      chapterTitle: this.chapterLabelAt(span.start),
      percent: this.percentAtBlock(block),
      excerpt: excerpt.text,
      excerptSpan: { start: excerpt.matchStart, end: excerpt.matchEnd },
      score: match.score,
      exact: match.exact,
      span,
    };
  }

  async locateText(query: string, options: LocateOptions): Promise<LocateHit[]> {
    if (this.destroyed || !this.searchText) return [];
    const index = this.ensureIndex();
    let window: { start: number; end: number } | undefined;
    if (options.scope === 'chapter') {
      const range = this.chapterRange();
      if (range) {
        window = {
          start: normIndexOf(index.norm, range.start),
          end: Math.min(index.norm.text.length, normIndexOf(index.norm, range.end)),
        };
      }
    }
    const outcome = searchIndex(index, query, { limit: options.limit ?? 5, window });
    if (outcome.matches.length) return outcome.matches.map((match) => this.hitFor(index, match));
    // 无命中时给面板 3 条最相近段落，提示可能是译本或 OCR 差异。
    return outcome.nearMisses.map((match) => ({ ...this.hitFor(index, match), nearMiss: true }));
  }

  async locatePercent(percent: number): Promise<LocateHit | null> {
    if (this.destroyed || !this.blocks.length) return null;
    const clamped = Math.min(1, Math.max(0, percent));
    // 与页脚百分比同一口径：直接滚到 maxScroll 的对应比例，不建索引、不换算字数。
    this.removeSpacer();
    this.scrollEl.scrollTop = Math.round(clamped * this.maxScroll());
    await this.afterScroll();
    const current = this.location();
    return {
      target: `offset:${current.charOffset}`,
      chapterTitle: current.chapterTitle,
      percent: current.percent,
      excerpt: '',
      score: 1,
      exact: true,
    };
  }

  flash(hit: LocateHit): void {
    if (this.destroyed || !hit.span) return;
    this.clearFlash();
    const block = this.blockAt(hit.span.start);
    const span = block ? this.blockSpans.get(block) : undefined;
    if (!block || !span) return;
    const from = Math.max(0, hit.span.start - span.start);
    const to = Math.min(span.end - span.start, Math.max(from + 1, hit.span.end - span.start));
    const mark = this.wrapTextRange(block, from, to);
    if (!mark) return;
    this.flashMark = mark;
    this.flashTimer = window.setTimeout(() => this.clearFlash(), 1200);
  }

  private clearFlash(): void {
    if (this.flashTimer) {
      window.clearTimeout(this.flashTimer);
      this.flashTimer = 0;
    }
    const mark = this.flashMark;
    this.flashMark = null;
    if (!mark?.parentNode) return;
    mark.replaceWith(...Array.from(mark.childNodes));
    this.contentEl.normalize();
  }

  /** 在块内按字符区间包一层 mark，用于一次性闪烁（不写标注、不落库）。 */
  private wrapTextRange(root: HTMLElement, from: number, to: number): HTMLElement | null {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let consumed = 0;
    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;
    let node: Node | null = walker.nextNode();
    while (node) {
      const text = node as Text;
      const nodeStart = consumed;
      const nodeEnd = consumed + text.length;
      if (!startNode && from >= nodeStart && from < nodeEnd) {
        startNode = text;
        startOffset = from - nodeStart;
      }
      if (to > nodeStart && to <= nodeEnd) {
        endNode = text;
        endOffset = to - nodeStart;
        break;
      }
      consumed = nodeEnd;
      node = walker.nextNode();
    }
    if (!startNode || !endNode) return null;
    try {
      const range = document.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
      const mark = document.createElement('mark');
      mark.className = 'reader-locate-flash';
      mark.appendChild(range.extractContents());
      range.insertNode(mark);
      return mark;
    } catch {
      return null;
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
    this.clearFlash();
    this.textIndex = null;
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
