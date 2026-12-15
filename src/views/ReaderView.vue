<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Coffee,
  List,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Highlighter,
  MessagesSquare,
  Minus,
  Moon,
  NotebookPen,
  Plus,
  Settings2,
  Sun,
  TriangleAlert,
  X,
} from 'lucide-vue-next';
import type {
  AiAskRequest,
  AiChatMode,
  Annotation,
  Book,
  HighlightColor,
  Locator,
  NoteDraft,
  NoteSeed,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';
import type { ReaderEngine } from '@/engines/reader';
import { openEpub } from '@/engines/epub';
import { openPdf, PDF_DEFAULT_ZOOM, PDF_MAX_ZOOM, PDF_MIN_ZOOM } from '@/engines/pdf';
import { openMarkdown, openTxt } from '@/engines/text';
import { getBook } from '@/database/repositories/books';
import { createNote, getNote } from '@/database/repositories/notes';
import { readBookBytes, readBookText, type TextContent } from '@/services/bookFiles';
import { markBookOpened, loadReadingProgress, persistReadingPosition } from '@/services/readingService';
import {
  addAnnotation,
  editAnnotationNote,
  loadAnnotations,
  removeAnnotation,
} from '@/services/annotationService';
import { readSetting, writeSetting } from '@/services/settingsService';
import { useLibraryStore } from '@/stores/library';
import { useUiStore, type Theme } from '@/stores/ui';
import BaseModal from '@/components/BaseModal.vue';
import ReaderAnnotationsPanel from '@/components/ReaderAnnotationsPanel.vue';
import AiPanel from '@/components/AiPanel.vue';
import NoteEditorModal from '@/components/NoteEditorModal.vue';

interface ReaderError {
  title: string;
  message: string;
}

const route = useRoute();
const router = useRouter();
const library = useLibraryStore();
const ui = useUiStore();

const bookId = computed(() => String(route.params.bookId ?? ''));
const book = ref<Book | null>(null);
const viewer = ref<HTMLElement | null>(null);
const loading = ref(true);
const engineReady = ref(false);
const error = ref<ReaderError | null>(null);
const toc = ref<ReaderTocItem[]>([]);
const location = ref<ReaderLocation | null>(null);
const tocOpen = ref(false);
const styleOpen = ref(false);
const notesOpen = ref(false);
const aiOpen = ref(false);
const aiSelection = ref<ReaderSelection | null>(null);
const aiRequest = ref<AiAskRequest | null>(null);
const aiRequestId = ref(0);
const aiPanelRef = ref<InstanceType<typeof AiPanel> | null>(null);
const annotations = ref<Annotation[]>([]);
const selection = ref<ReaderSelection | null>(null);
const hoveredAnnotation = ref<Annotation | null>(null);
const hoverPoint = ref({ x: 0, y: 0 });
const noteOpen = ref(false);
const noteDraft = ref('');
const noteSaving = ref(false);
const noteSource = ref<
  { mode: 'selection'; selection: ReaderSelection } | { mode: 'annotation'; annotation: Annotation } | null
>(null);
const noteDocOpen = ref(false);
const noteDocSeed = ref<NoteSeed | null>(null);
const noteDocSaving = ref(false);
const navBusy = ref(false);
const fontSize = ref(18);
const lineHeight = ref(1.8);
const pdfZoom = ref(PDF_DEFAULT_ZOOM);
const pdfScanned = ref(false);
const previouslyFocused = ref<HTMLElement | null>(null);

const HIGHLIGHT_COLORS: Array<{ key: HighlightColor; label: string }> = [
  { key: 'yellow', label: '黄色高亮' },
  { key: 'green', label: '绿色高亮' },
  { key: 'blue', label: '蓝色高亮' },
  { key: 'pink', label: '粉色高亮' },
  { key: 'purple', label: '紫色高亮' },
];

const CHAPTER_LABEL = '正文';
const MIN_FONT = 14;
const MAX_FONT = 28;
const previousTitle = document.title;

const THEME_MAP: Record<Theme, Omit<ReaderStyle, 'fontSize' | 'lineHeight'>> = {
  light: { background: '#f7f7f5', foreground: '#252525', muted: '#858585', accent: '#647d75' },
  dark: { background: '#191a1c', foreground: '#e7e6e2', muted: '#9c9c98', accent: '#7e9a90' },
  warm: { background: '#f5f1ea', foreground: '#2b2721', muted: '#857a69', accent: '#6f8477' },
};

const themes: Array<{ key: Theme; label: string; icon: typeof Sun }> = [
  { key: 'light', label: '明亮', icon: Sun },
  { key: 'dark', label: '暗色', icon: Moon },
  { key: 'warm', label: '暖色', icon: Coffee },
];

const lineHeights = [1.6, 1.8, 2.0];

const readerStyle = computed<ReaderStyle>(() => ({
  ...THEME_MAP[ui.theme],
  fontSize: fontSize.value,
  lineHeight: lineHeight.value,
}));

const readerVars = computed<Record<string, string>>(() => ({
  '--reader-bg': readerStyle.value.background,
  '--reader-fg': readerStyle.value.foreground,
  '--reader-muted': readerStyle.value.muted,
  '--reader-accent': readerStyle.value.accent,
}));

const isPdf = computed(() => book.value?.format === 'pdf');
const isText = computed(() => book.value?.format === 'txt' || book.value?.format === 'markdown');
const chapterLabel = computed(() => location.value?.chapterTitle || CHAPTER_LABEL);
const percent = computed(() => Math.round((location.value?.percent ?? 0) * 100));
const zoomPercent = computed(() => Math.round(pdfZoom.value * 100));
const pageLabel = computed(() => {
  if (!isPdf.value) return '';
  const page = location.value?.page;
  const total = location.value?.totalPages;
  if (!page || !total) return '';
  return `第 ${page} / ${total} 页`;
});
const canPrev = computed(() => engineReady.value && !navBusy.value && !location.value?.atStart);
const canNext = computed(() => engineReady.value && !navBusy.value && !location.value?.atEnd);
const annotationCount = computed(() => annotations.value.length);
const currentBookmark = computed(() => annotations.value.find((item) => item.type === 'bookmark' && sameBookmark(item, pointLocator())));
const selectionMenuStyle = computed<Record<string, string>>(() => {
  const rect = selection.value?.rect;
  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
  const width = Math.min(590, viewportWidth - 24);
  const anchorLeft = rect ? rect.left + rect.width / 2 : viewportWidth / 2;
  const left = Math.min(viewportWidth - width - 12, Math.max(12, anchorLeft - width / 2));
  const preferredTop = rect ? rect.top - 54 : viewportHeight - 148;
  const top = Math.min(viewportHeight - 70, Math.max(64, preferredTop));
  return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, width: `${width}px` };
});
const noteQuote = computed(() => {
  const source = noteSource.value;
  if (!source) return '';
  return source.mode === 'selection' ? source.selection.text : source.annotation.quoteText ?? '';
});
const noteChapter = computed(() => {
  const source = noteSource.value;
  if (!source) return '';
  return source.mode === 'selection' ? source.selection.chapterTitle ?? '' : source.annotation.chapterTitle ?? '';
});
const hoverTypeLabel = computed(() => (hoveredAnnotation.value?.noteText ? '批注' : '高亮'));
const hoverQuoteText = computed(() => (hoveredAnnotation.value?.quoteText ?? '').replace(/\s+/g, ' ').trim());
const hoverNoteText = computed(() => (hoveredAnnotation.value?.noteText ?? '').trim());
const hoverTipStyle = computed<Record<string, string>>(() => {
  const width = 292;
  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
  const left = Math.min(viewportWidth - width - 12, Math.max(12, hoverPoint.value.x + 14));
  const above = hoverPoint.value.y > Math.min(220, viewportHeight - 120);
  const top = above ? hoverPoint.value.y - 12 : hoverPoint.value.y + 18;
  return {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
    width: `${width}px`,
    transform: above ? 'translateY(-100%)' : 'none',
    '--tip-bg': readerStyle.value.background,
    '--tip-fg': readerStyle.value.foreground,
    '--tip-muted': readerStyle.value.muted,
  };
});

let engine: ReaderEngine | null = null;
let unsubscribeLocation: (() => void) | null = null;
let unsubscribeKey: (() => void) | null = null;
let unsubscribeSelection: (() => void) | null = null;
let unsubscribeAnnotation: (() => void) | null = null;
let unsubscribeHover: (() => void) | null = null;
let resizeObserver: ResizeObserver | null = null;
let resizeFrame = 0;
let saveTimer: number | null = null;
let saveHeartbeat = 0;
let saveQueue: Promise<void> = Promise.resolve();
let pendingLocation: ReaderLocation | null = null;
let saveWarningShown = false;
let unmounted = false;

function messageOf(err: unknown): string {
  if (err && typeof err === 'object') {
    const value = err as { message?: unknown; code?: unknown };
    if (typeof value.message === 'string' && value.message) return value.message;
    if (typeof value.code === 'string' && value.code) return value.code;
  }
  return String(err);
}

function errorOf(err: unknown): ReaderError {
  const code = (err as { code?: string } | null)?.code;
  const message = messageOf(err);
  if (code === 'FILE_MISSING' || /不存在|missing/i.test(message)) {
    return { title: '文件缺失', message: '原始电子书文件已被移动或删除，请回到书架重新定位后再阅读。' };
  }
  if (code === 'UNSUPPORTED_FORMAT') {
    return { title: '格式不支持', message: '当前仅接入 EPUB、PDF、TXT 和 Markdown 阅读器，其他格式会在后续阶段开放。' };
  }
  const formatLabel = book.value ? { epub: 'EPUB', pdf: 'PDF', txt: 'TXT', markdown: 'Markdown' }[book.value.format] : '电子书';
  return { title: '无法打开这本书', message: `请确认文件完整且为有效 ${formatLabel}。${message}` };
}

function clampFont(value: number): number {
  return Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(value)));
}

async function readReaderSettings() {
  const [size, height, zoom] = await Promise.all([
    readSetting<number>('readerFontSize', 18),
    readSetting<number>('readerLineHeight', 1.8),
    readSetting<number>('pdfZoom', PDF_DEFAULT_ZOOM),
  ]);
  fontSize.value = clampFont(size);
  lineHeight.value = Math.min(2.2, Math.max(1.5, height));
  pdfZoom.value = Number.isFinite(zoom)
    ? Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, zoom))
    : PDF_DEFAULT_ZOOM;
}

function applyReaderStyle(keepPosition = true) {
  if (!engine) return;
  engine.applyStyle(readerStyle.value);
  if (isPdf.value || isText.value) return;
  const cfi = keepPosition ? location.value?.cfi : undefined;
  if (cfi) {
    void engine.display(cfi).catch(() => {
      /* 重排后 CFI 失效时保持当前页 */
    });
  }
}

function scheduleSave(next: ReaderLocation) {
  pendingLocation = next;
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void flushSave();
  }, 500);
}

function flushSave(): Promise<void> {
  const next = pendingLocation;
  if (!next || !book.value) return saveQueue;
  pendingLocation = null;
  const format = book.value.format;
  const bookIdValue = bookId.value;
  let locator: Locator;
  if (format === 'pdf') {
    locator = {
      v: 1,
      format: 'pdf',
      page: next.page ?? 1,
      chapterTitle: next.chapterTitle ?? undefined,
      percent: next.percent,
    };
  } else if (format === 'txt' || format === 'markdown') {
    locator = {
      v: 1,
      format,
      charOffset: next.charOffset ?? 0,
      chapterTitle: next.chapterTitle ?? undefined,
      percent: next.percent,
    };
  } else {
    locator = {
      v: 1,
      format: 'epub',
      anchor: next.cfi,
      href: next.href,
      chapterTitle: next.chapterTitle ?? undefined,
      percent: next.percent,
      page: next.page ?? undefined,
    };
  }
  const chapterTitleValue = next.chapterTitle;
  const percentValue = next.percent;
  saveQueue = saveQueue
    .catch(() => {})
    .then(async () => {
      try {
        await persistReadingPosition(
          bookIdValue,
          locator,
          chapterTitleValue,
          percentValue,
        );
      } catch (err) {
        if (!saveWarningShown) {
          saveWarningShown = true;
          ui.toast(`阅读位置保存失败：${messageOf(err)}`, 'error');
        }
      }
    });
  return saveQueue;
}

function startSaveHeartbeat() {
  stopSaveHeartbeat();
  saveHeartbeat = window.setInterval(() => {
    if (pendingLocation) void flushSave();
  }, 5000);
}

function stopSaveHeartbeat() {
  if (saveHeartbeat) {
    window.clearInterval(saveHeartbeat);
    saveHeartbeat = 0;
  }
}

function handleVisibility() {
  if (document.visibilityState === 'hidden') void flushSave();
}

function handleLocation(next: ReaderLocation) {
  location.value = next;
  scheduleSave(next);
}

function pointLocator(): Locator | null {
  const current = location.value;
  const record = book.value;
  if (!current || !record) return null;
  if (record.format === 'pdf') {
    return {
      v: 1,
      format: 'pdf',
      page: current.page ?? 1,
      chapterTitle: current.chapterTitle ?? undefined,
      percent: current.percent,
    };
  }
  if (record.format === 'txt' || record.format === 'markdown') {
    return {
      v: 1,
      format: record.format,
      charOffset: current.charOffset ?? 0,
      chapterTitle: current.chapterTitle ?? undefined,
      percent: current.percent,
    };
  }
  return {
    v: 1,
    format: 'epub',
    anchor: current.cfi,
    href: current.href,
    chapterTitle: current.chapterTitle ?? undefined,
    percent: current.percent,
  };
}

function sameBookmark(annotation: Annotation, locator: Locator | null): boolean {
  if (!locator || annotation.locator.format !== locator.format) return false;
  if (locator.format === 'pdf') return annotation.locator.page === locator.page;
  if (locator.format === 'txt' || locator.format === 'markdown') {
    return annotation.locator.charOffset === locator.charOffset;
  }
  return annotation.locator.anchor === locator.anchor;
}

function handleSelection(next: ReaderSelection | null) {
  selection.value = next;
}

function openAiPanel(mode?: AiChatMode) {
  if (aiOpen.value) {
    void closePanels();
    return;
  }
  const source = selection.value ?? aiSelection.value;
  if (source) aiSelection.value = source;
  tocOpen.value = false;
  styleOpen.value = false;
  notesOpen.value = false;
  aiOpen.value = true;
  if (mode) {
    aiRequestId.value += 1;
    aiRequest.value = {
      id: aiRequestId.value,
      mode,
      selection: source,
      chapterTitle: source?.chapterTitle ?? chapterLabel.value,
    };
  } else {
    aiRequest.value = null;
  }
  engine?.clearSelection?.();
  selection.value = null;
}

function handleAnnotationHover(next: ReaderAnnotationHover | null) {
  if (!next) {
    hoveredAnnotation.value = null;
    return;
  }
  if (hoveredAnnotation.value?.id === next.id) return;
  hoveredAnnotation.value = annotations.value.find((item) => item.id === next.id) ?? null;
  hoverPoint.value = { x: next.x, y: next.y };
}

function applyAnnotationsToEngine() {
  engine?.setAnnotations?.(annotations.value);
}

async function refreshAnnotations() {
  if (!bookId.value) return;
  annotations.value = await loadAnnotations(bookId.value);
  applyAnnotationsToEngine();
}

function openAnnotationById(id: string) {
  const annotation = annotations.value.find((item) => item.id === id);
  if (annotation) openNoteEditor(annotation);
}

function openNoteEditor(annotation: Annotation) {
  noteSource.value = { mode: 'annotation', annotation };
  noteDraft.value = annotation.noteText ?? '';
  noteOpen.value = true;
}

function startSelectionNote() {
  if (!selection.value) return;
  noteSource.value = { mode: 'selection', selection: selection.value };
  noteDraft.value = '';
  noteOpen.value = true;
}

function closeNoteEditor() {
  if (noteSaving.value) return;
  noteOpen.value = false;
  noteSource.value = null;
  noteDraft.value = '';
}

function openSelectionNoteDoc() {
  if (!book.value || !selection.value) return;
  const source = selection.value;
  const chapter = source.chapterTitle || chapterLabel.value || '';
  noteDocSeed.value = {
    bookId: book.value.id,
    bookTitle: book.value.title,
    chapterTitle: chapter || null,
    title: `摘录 · ${chapter || book.value.title}`.slice(0, 120),
    contentMd: `> 「${source.text.replace(/\s+/g, ' ').trim()}」\n\n`,
    locator: source.locator,
  };
  noteDocOpen.value = true;
  engine?.clearSelection?.();
  selection.value = null;
}

function openAnnotationNoteDoc(annotation: Annotation) {
  if (!book.value) return;
  const chapter = annotation.chapterTitle || chapterLabel.value || '';
  const quote = (annotation.quoteText ?? '').replace(/\s+/g, ' ').trim();
  const body: string[] = [];
  if (quote) body.push(`> 「${quote}」`);
  if (annotation.noteText?.trim()) body.push(annotation.noteText.trim());
  body.push('');
  noteDocSeed.value = {
    bookId: book.value.id,
    bookTitle: book.value.title,
    chapterTitle: chapter || null,
    title: `摘录 · ${chapter || book.value.title}`.slice(0, 120),
    contentMd: body.join('\n\n'),
    annotationId: annotation.id,
    locator: annotation.locator,
  };
  noteDocOpen.value = true;
}

async function openAiNoteDoc(seed: NoteSeed) {  if (aiOpen.value) {
    await aiPanelRef.value?.prepareClose?.();
    aiOpen.value = false;
    aiRequest.value = null;
    aiSelection.value = null;
  }
  noteDocSeed.value = seed;
  noteDocOpen.value = true;
}

function closeNoteDoc() {
  if (noteDocSaving.value) return;
  noteDocOpen.value = false;
  noteDocSeed.value = null;
}

async function saveNoteDoc(draft: NoteDraft) {
  if (noteDocSaving.value) return;
  noteDocSaving.value = true;
  try {
    await createNote(draft);
    ui.toast('已保存到阅读笔记', 'success');
    noteDocOpen.value = false;
    noteDocSeed.value = null;
  } catch (err) {
    ui.toast(`笔记保存失败：${messageOf(err)}`, 'error');
  } finally {
    noteDocSaving.value = false;
  }
}

async function saveNote() {
  if (!noteSource.value || !book.value || noteSaving.value) return;
  const value = noteDraft.value.trim();
  if (!value && noteSource.value.mode === 'selection') {
    ui.toast('批注内容不能为空', 'error');
    return;
  }
  noteSaving.value = true;
  try {
    if (noteSource.value.mode === 'selection') {
      const source = noteSource.value.selection;
      const saved = await addAnnotation(book.value.id, {
        type: 'note',
        color: 'yellow',
        locator: source.locator,
        quoteText: source.text,
        contextBefore: source.contextBefore ?? null,
        contextAfter: source.contextAfter ?? null,
        noteText: value,
        chapterTitle: source.chapterTitle,
      });
      annotations.value = [saved, ...annotations.value];
      applyAnnotationsToEngine();
      engine?.clearSelection?.();
      selection.value = null;
      ui.toast('已添加批注', 'success');
    } else {
      const target = noteSource.value.annotation;
      const nextType: Annotation['type'] = value
        ? 'note'
        : target.locator.charLength && target.locator.charLength > 0
          ? 'highlight'
          : target.type;
      await editAnnotationNote(target.id, value, nextType);
      annotations.value = annotations.value.map((item) =>
        item.id === target.id
          ? {
              ...item,
              type: nextType,
              noteText: value || null,
              updatedAt: new Date().toISOString(),
            }
          : item,
      );
      applyAnnotationsToEngine();
      ui.toast(value ? '批注已更新' : '批注已清空', 'success');
    }
    noteOpen.value = false;
    noteSource.value = null;
    noteDraft.value = '';
  } catch (err) {
    ui.toast(`批注保存失败：${messageOf(err)}`, 'error');
  } finally {
    noteSaving.value = false;
  }
}

async function createHighlight(color: HighlightColor) {
  if (!book.value || !selection.value) return;
  try {
    const source = selection.value;
    const saved = await addAnnotation(book.value.id, {
      type: 'highlight',
      color,
      locator: source.locator,
      quoteText: source.text,
      contextBefore: source.contextBefore ?? null,
      contextAfter: source.contextAfter ?? null,
      chapterTitle: source.chapterTitle,
    });
    annotations.value = [saved, ...annotations.value];
    applyAnnotationsToEngine();
    engine?.clearSelection?.();
    selection.value = null;
    ui.toast('已添加高亮', 'success');
  } catch (err) {
    ui.toast(`高亮失败：${messageOf(err)}`, 'error');
  }
}

async function toggleBookmark() {
  if (!book.value) return;
  const locator = pointLocator();
  if (!locator) return;
  try {
    const current = currentBookmark.value;
    if (current) {
      await removeAnnotation(current.id);
      annotations.value = annotations.value.filter((item) => item.id !== current.id);
      applyAnnotationsToEngine();
      ui.toast('已移除书签');
      return;
    }
    const saved = await addAnnotation(book.value.id, {
      type: 'bookmark',
      locator,
      chapterTitle: locator.chapterTitle ?? null,
    });
    annotations.value = [saved, ...annotations.value];
    applyAnnotationsToEngine();
    ui.toast('已添加书签', 'success');
  } catch (err) {
    ui.toast(`书签操作失败：${messageOf(err)}`, 'error');
  }
}

function locatorTarget(locator: Locator): string | null {
  if (locator.format === 'pdf') return `page:${locator.page ?? 1}`;
  if (locator.format === 'epub') return locator.anchor ?? null;
  return `offset:${locator.charOffset ?? 0}`;
}

async function applyNoteTarget(targetEngine: ReaderEngine) {
  const raw = route.query.note;
  if (!raw || !book.value) return;
  try {
    const note = await getNote(String(raw));
    if (!note) {
      ui.toast('找不到这条笔记', 'error');
      return;
    }
    if (note.bookId !== book.value.id) {
      ui.toast('这条笔记关联的是另一本书', 'error');
      return;
    }
    if (!note.locator) {
      ui.toast('这条笔记没有记录原文位置', 'error');
      return;
    }
    const target = locatorTarget(note.locator);
    if (!target) {
      ui.toast('这条笔记的原文位置不可用', 'error');
      return;
    }
    await targetEngine.display(target);
    ui.toast('已回到笔记引用的位置');
  } catch {
    ui.toast('无法跳转到笔记引用的位置', 'error');
  }
}

async function jumpToAnnotation(annotation: Annotation) {
  if (!engine) return;
  closePanels(false);
  const target = locatorTarget(annotation.locator);
  if (!target) return;
  try {
    await engine.display(target);
  } catch {
    ui.toast('无法跳转到该标注', 'error');
  }
}

async function deleteAnnotationAction(annotation: Annotation) {
  const ok = await ui.askConfirm({
    title: '删除标注',
    message:
      annotation.type === 'bookmark'
        ? '移除这个书签？'
        : '删除这条标注？原文不会被修改。',
    confirmText: '删除',
    danger: true,
  });
  if (!ok) return;
  try {
    await removeAnnotation(annotation.id);
    annotations.value = annotations.value.filter((item) => item.id !== annotation.id);
    applyAnnotationsToEngine();
    ui.toast('标注已删除');
  } catch (err) {
    ui.toast(`删除失败：${messageOf(err)}`, 'error');
  }
}

function handleKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  if (event.key === 'Escape') {
    if (tocOpen.value || styleOpen.value || notesOpen.value || aiOpen.value) {
      event.preventDefault();
      closePanels();
    }
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'ArrowRight' || event.key === 'PageDown') {
    event.preventDefault();
    void nextPage();
  } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
    event.preventDefault();
    void prevPage();
  }
}

function attachResize() {
  resizeObserver?.disconnect();
  if (!viewer.value) return;
  resizeObserver = new ResizeObserver(() => {
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      if (!engine || !viewer.value) return;
      engine.resize(viewer.value.clientWidth, viewer.value.clientHeight);
    });
  });
  resizeObserver.observe(viewer.value);
}

async function loadReader() {
  loading.value = true;
  error.value = null;
  engineReady.value = false;
  pdfScanned.value = false;
  location.value = null;
  toc.value = [];
  annotations.value = [];
  selection.value = null;
  hoveredAnnotation.value = null;
  saveWarningShown = false;

  try {
    const record = await getBook(bookId.value);
    if (!record) throw { code: 'BOOK_NOT_FOUND', message: '书籍记录不存在' };
    book.value = record;
    document.title = `${record.title} · ReadFlow`;

    if (
      record.format !== 'epub' &&
      record.format !== 'pdf' &&
      record.format !== 'txt' &&
      record.format !== 'markdown'
    ) {
      throw { code: 'UNSUPPORTED_FORMAT', message: '暂不支持该格式' };
    }
    if (record.missing) {
      throw { code: 'FILE_MISSING', message: '文件缺失' };
    }

    const progressPromise = loadReadingProgress(record.id);
    const annotationsPromise = loadAnnotations(record.id);
    const contentPromise: Promise<ArrayBuffer | TextContent> =
      record.format === 'txt' || record.format === 'markdown'
        ? readBookText(record.filePath)
        : readBookBytes(record.filePath);
    await readReaderSettings();
    const [content, progress, savedAnnotations] = await Promise.all([
      contentPromise,
      progressPromise,
      annotationsPromise,
    ]);

    const opened = await markBookOpened(record);
    if (unmounted) return;
    book.value = opened;
    library.updateLocal(opened.id, {
      status: opened.status,
      lastOpenedAt: opened.lastOpenedAt,
      updatedAt: opened.updatedAt,
    });

    await nextTick();
    if (!viewer.value) throw new Error('阅读区域尚未就绪');

    let openedReader: Awaited<ReturnType<typeof openEpub>>;
    if (opened.format === 'pdf') {
      openedReader = await openPdf({
        data: content as ArrayBuffer,
        container: viewer.value,
        initialLocator: progress?.locator ?? null,
        initialZoom: pdfZoom.value,
      });
    } else if (opened.format === 'epub') {
      openedReader = await openEpub({
        data: content as ArrayBuffer,
        container: viewer.value,
        style: readerStyle.value,
        initialLocator: progress?.locator ?? null,
      });
    } else {
      const text = (content as TextContent).text;
      openedReader =
        opened.format === 'markdown'
          ? await openMarkdown({
              text,
              container: viewer.value,
              style: readerStyle.value,
              initialLocator: progress?.locator ?? null,
            })
          : await openTxt({
              text,
              container: viewer.value,
              style: readerStyle.value,
              initialLocator: progress?.locator ?? null,
            });
    }
    if (unmounted) {
      await openedReader.engine.destroy();
      return;
    }

    engine = openedReader.engine;
    toc.value = openedReader.engine.toc;
    annotations.value = savedAnnotations;
    unsubscribeLocation = openedReader.engine.onLocation(handleLocation);
    unsubscribeKey = openedReader.engine.onKey(handleKey);
    unsubscribeSelection = openedReader.engine.onSelection?.(handleSelection) ?? null;
    unsubscribeAnnotation = openedReader.engine.onAnnotationClick?.(openAnnotationById) ?? null;
    unsubscribeHover = openedReader.engine.onAnnotationHover?.(handleAnnotationHover) ?? null;
    await openedReader.render();
    if (unmounted) return;

    engine.setAnnotations?.(annotations.value);
    engineReady.value = true;
    loading.value = false;
    if (opened.format === 'pdf' && engine.hasText) {
      const current = engine;
      const inspectText = engine.hasText.bind(engine);
      void inspectText()
        .then((hasText) => {
          if (engine === current) pdfScanned.value = !hasText;
        })
        .catch(() => {
          /* 文本层探测失败时不误报扫描版。 */
        });
    }
    attachResize();
    await nextTick();
    if (viewer.value) engine.resize(viewer.value.clientWidth, viewer.value.clientHeight);
    await applyNoteTarget(engine);
  } catch (err) {
    if (unmounted) return;
    loading.value = false;
    error.value = errorOf(err);
  }
}

function closePanels(restoreFocus = true) {
  const wasOpen = tocOpen.value || styleOpen.value || notesOpen.value || aiOpen.value;
  tocOpen.value = false;
  styleOpen.value = false;
  notesOpen.value = false;
  if (aiOpen.value) {
    const closing = aiPanelRef.value?.prepareClose?.() ?? Promise.resolve(true);
    void closing.then(() => {
      aiOpen.value = false;
      aiRequest.value = null;
      aiSelection.value = null;
      if (wasOpen && restoreFocus) {
        const target = previouslyFocused.value;
        void nextTick(() => target?.focus());
      }
    });
    return;
  }
  if (wasOpen && restoreFocus) {
    const target = previouslyFocused.value;
    void nextTick(() => target?.focus());
  }
}

function openPanel(panel: 'toc' | 'style' | 'notes', event: MouseEvent) {
  previouslyFocused.value = event.currentTarget as HTMLElement;
  if (aiOpen.value) {
    void closePanels(false);
  }
  const nextToc = panel === 'toc';
  const nextStyle = panel === 'style';
  const nextNotes = panel === 'notes';
  const wasOpen =
    (nextToc && tocOpen.value) ||
    (nextStyle && styleOpen.value) ||
    (nextNotes && notesOpen.value);
  tocOpen.value = wasOpen ? false : nextToc;
  styleOpen.value = wasOpen ? false : nextStyle;
  notesOpen.value = wasOpen ? false : nextNotes;
}

async function nextPage() {
  if (!engine || navBusy.value) return;
  navBusy.value = true;
  try {
    await engine.next();
  } catch {
    /* 已到书末 */
  } finally {
    navBusy.value = false;
  }
}

async function prevPage() {
  if (!engine || navBusy.value) return;
  navBusy.value = true;
  try {
    await engine.prev();
  } catch {
    /* 已到书首 */
  } finally {
    navBusy.value = false;
  }
}

async function goToChapter(item: ReaderTocItem) {
  if (!engine) return;
  closePanels(false);
  try {
    await engine.display(item.href);
  } catch {
    ui.toast('无法跳转到该章节', 'error');
  }
}

function changeFont(delta: number) {
  const next = clampFont(fontSize.value + delta);
  if (next === fontSize.value) return;
  fontSize.value = next;
  applyReaderStyle();
  void writeSetting('readerFontSize', next).catch(() => {});
}

function changeZoom(delta: number) {
  if (!engine || !isPdf.value) return;
  const next = Math.round(Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, pdfZoom.value + delta)) * 10) / 10;
  if (Math.abs(next - pdfZoom.value) < 0.001) return;
  pdfZoom.value = next;
  engine.setZoom?.(next);
  void writeSetting('pdfZoom', next).catch(() => {});
}

function fitPdfWidth() {
  if (!engine || !isPdf.value) return;
  const scale = engine.fitWidth?.();
  if (!scale) return;
  pdfZoom.value = scale;
  void writeSetting('pdfZoom', scale).catch(() => {});
}

function chooseLineHeight(value: number) {
  if (lineHeight.value === value) return;
  lineHeight.value = value;
  applyReaderStyle();
  void writeSetting('readerLineHeight', value).catch(() => {});
}

async function chooseTheme(value: Theme) {
  if (ui.theme === value) return;
  try {
    await ui.setTheme(value);
    applyReaderStyle();
  } catch (err) {
    ui.toast(`主题切换失败：${messageOf(err)}`, 'error');
  }
}

async function goBack() {
  if (saveTimer) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (aiOpen.value) {
    await aiPanelRef.value?.prepareClose?.();
  }
  await flushSave();
  void router.push('/');
}

function isCurrentChapter(item: ReaderTocItem): boolean {
  if (isPdf.value) {
    const page = location.value?.page;
    if (!page) return false;
    let active: ReaderTocItem | null = null;
    for (const entry of toc.value) {
      if (typeof entry.page === 'number' && entry.page <= page) active = entry;
    }
    return active?.id === item.id;
  }
  const current = location.value?.href ?? '';
  const currentPath = current.split('#')[0];
  const target = item.href.split('#')[0];
  return currentPath === target || currentPath.endsWith(`/${target}`);
}

function handlePageHide() {
  void flushSave();
}

onMounted(() => {
  window.addEventListener('keydown', handleKey);
  window.addEventListener('beforeunload', handlePageHide);
  window.addEventListener('pagehide', handlePageHide);
  document.addEventListener('visibilitychange', handleVisibility);
  startSaveHeartbeat();
  void loadReader();
});

onBeforeUnmount(() => {
  unmounted = true;
  document.title = previousTitle;
  window.removeEventListener('keydown', handleKey);
  window.removeEventListener('beforeunload', handlePageHide);
  window.removeEventListener('pagehide', handlePageHide);
  document.removeEventListener('visibilitychange', handleVisibility);
  stopSaveHeartbeat();
  resizeObserver?.disconnect();
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  if (saveTimer) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  void flushSave();
  unsubscribeLocation?.();
  unsubscribeKey?.();
  unsubscribeSelection?.();
  unsubscribeAnnotation?.();
  unsubscribeHover?.();
  unsubscribeLocation = null;
  unsubscribeKey = null;
  unsubscribeSelection = null;
  unsubscribeAnnotation = null;
  unsubscribeHover = null;
  if (engine) {
    void engine.destroy();
    engine = null;
  }
});
</script>

<template>
  <div class="reader-shell" :style="readerVars" :data-theme="ui.theme">
    <header class="reader-bar">
      <button class="reader-icon-btn" type="button" aria-label="返回书架" @click="goBack">
        <ArrowLeft :size="19" />
      </button>
      <div class="reader-title">
        <strong>{{ book?.title || '正在打开' }}</strong>
        <span>{{ chapterLabel }}</span>
      </div>
      <div class="reader-tools">
        <button
          class="reader-icon-btn"
          :class="{ active: currentBookmark }"
          type="button"
          aria-label="书签"
          :title="currentBookmark ? '移除书签' : '添加书签'"
          :disabled="!engineReady"
          @click="toggleBookmark"
        >
          <Bookmark :size="19" :fill="currentBookmark ? 'currentColor' : 'none'" />
        </button>
        <button
          class="reader-icon-btn"
          :class="{ active: aiOpen }"
          type="button"
          aria-label="阅读助手"
          :aria-expanded="aiOpen"
          title="阅读助手"
          :disabled="!book"
          @click="openAiPanel()"
        >
          <MessagesSquare :size="19" />
        </button>
        <button
          class="reader-icon-btn"
          type="button"
          aria-label="标注"
          :aria-expanded="notesOpen"
          @click="openPanel('notes', $event)"
        >
          <Highlighter :size="19" />
          <span v-if="annotationCount" class="reader-count">{{ annotationCount > 99 ? '99+' : annotationCount }}</span>
        </button>
        <button
          class="reader-icon-btn"
          type="button"
          aria-label="目录"
          :aria-expanded="tocOpen"
          @click="openPanel('toc', $event)"
        >
          <List :size="19" />
        </button>
        <button
          class="reader-icon-btn"
          type="button"
          aria-label="显示设置"
          :aria-expanded="styleOpen"
          @click="openPanel('style', $event)"
        >
          <Settings2 :size="19" />
        </button>
      </div>
    </header>

    <div class="reader-progress-track" aria-hidden="true">
      <div class="reader-progress-fill" :style="{ width: `${percent}%` }"></div>
    </div>

    <main
      class="reader-stage"
      :class="{
        'is-ai-open': aiOpen,
        'is-notes-open': notesOpen,
      }"
    >
      <div v-if="pdfScanned" class="reader-pdf-scan-note" role="status">
        <TriangleAlert :size="14" />
        <span>扫描版 PDF：没有文本层，只能阅读，无法划词、标注或引用原文。</span>
      </div>
      <div ref="viewer" class="reader-viewport" :class="{ 'is-ready': engineReady }"></div>

      <div v-if="loading" class="reader-loading" aria-live="polite">
        <Loader2 :size="22" class="spinning" />
        <span>正在打开{{ book ? `《${book.title}》` : '书籍' }}…</span>
      </div>

      <div v-if="error && !loading" class="reader-error">
        <div class="reader-error-mark"><TriangleAlert :size="24" /></div>
        <h1>{{ error.title }}</h1>
        <p>{{ error.message }}</p>
        <button class="btn btn-primary" type="button" @click="goBack">返回书架</button>
      </div>
    </main>

    <footer v-if="!error" class="reader-footer">
      <button class="reader-nav-btn" type="button" :disabled="!canPrev" @click="prevPage">
        <ChevronLeft :size="17" /> 上一页
      </button>
      <div class="reader-footer-meta">
        <span>{{ chapterLabel }}</span>
        <span class="reader-dot">·</span>
        <span>{{ percent }}%</span>
        <span v-if="pageLabel" class="reader-page">{{ pageLabel }}</span>
      </div>
      <button class="reader-nav-btn" type="button" :disabled="!canNext" @click="nextPage">
        下一页 <ChevronRight :size="17" />
      </button>
    </footer>

    <Transition name="fade">
      <div v-if="tocOpen || styleOpen || notesOpen || aiOpen" class="reader-backdrop" @mousedown.self="closePanels()"></div>
    </Transition>

    <Transition name="reader-panel">
      <aside v-if="tocOpen" class="reader-toc-panel" aria-label="目录">
        <header class="reader-panel-head">
          <h2>目录</h2>
          <button class="reader-icon-btn small" type="button" aria-label="关闭目录" @click="closePanels()">
            <X :size="17" />
          </button>
        </header>
        <nav class="reader-toc-list">
          <button
            v-for="item in toc"
            :key="item.id"
            class="reader-toc-item"
            :class="{ active: isCurrentChapter(item) }"
            :style="{ paddingLeft: `${16 + item.depth * 14}px` }"
            type="button"
            @click="goToChapter(item)"
          >
            {{ item.label }}
          </button>
          <p v-if="!toc.length" class="reader-panel-empty">这本书没有提供目录。</p>
        </nav>
      </aside>
    </Transition>

    <Transition name="reader-panel">
      <ReaderAnnotationsPanel
        v-if="notesOpen"
        :annotations="annotations"
        @close="closePanels()"
        @jump="jumpToAnnotation"
        @edit="openNoteEditor"
        @delete="deleteAnnotationAction"
        @save-note="openAnnotationNoteDoc"
      />
    </Transition>

    <Transition name="reader-panel">
      <aside v-if="styleOpen" class="reader-style-panel" aria-label="显示设置">
        <header class="reader-panel-head">
          <h2>显示</h2>
          <button class="reader-icon-btn small" type="button" aria-label="关闭显示设置" @click="closePanels()">
            <X :size="17" />
          </button>
        </header>

        <section v-if="isPdf" class="reader-setting">
          <div class="reader-setting-head"><span>缩放</span><strong>{{ zoomPercent }}%</strong></div>
          <div class="reader-stepper">
            <button type="button" aria-label="缩小" :disabled="pdfZoom <= PDF_MIN_ZOOM" @click="changeZoom(-0.1)">
              <Minus :size="15" />
            </button>
            <div class="reader-stepper-value">{{ zoomPercent }}%</div>
            <button type="button" aria-label="放大" :disabled="pdfZoom >= PDF_MAX_ZOOM" @click="changeZoom(0.1)">
              <Plus :size="15" />
            </button>
          </div>
          <button class="reader-fit-btn" type="button" @click="fitPdfWidth">
            <Maximize2 :size="14" />
            适合宽度
          </button>
        </section>

        <section v-if="!isPdf" class="reader-setting">
          <div class="reader-setting-head"><span>字号</span><strong>{{ fontSize }} px</strong></div>
          <div class="reader-stepper">
            <button type="button" aria-label="减小字号" :disabled="fontSize <= MIN_FONT" @click="changeFont(-1)">
              <Minus :size="15" />
            </button>
            <div class="reader-stepper-value">{{ fontSize }}</div>
            <button type="button" aria-label="增大字号" :disabled="fontSize >= MAX_FONT" @click="changeFont(1)">
              <Plus :size="15" />
            </button>
          </div>
        </section>

        <section v-if="!isPdf" class="reader-setting">
          <div class="reader-setting-head"><span>行高</span><strong>{{ lineHeight.toFixed(1) }}</strong></div>
          <div class="reader-choice-row">
            <button
              v-for="value in lineHeights"
              :key="value"
              class="reader-choice"
              :class="{ active: lineHeight === value }"
              type="button"
              @click="chooseLineHeight(value)"
            >
              {{ value.toFixed(1) }}
            </button>
          </div>
        </section>

        <section class="reader-setting">
          <div class="reader-setting-head"><span>主题</span></div>
          <div class="reader-theme-row">
            <button
              v-for="item in themes"
              :key="item.key"
              class="reader-theme"
              :class="{ active: ui.theme === item.key }"
              type="button"
              @click="chooseTheme(item.key)"
            >
              <component :is="item.icon" :size="15" />
              {{ item.label }}
            </button>
          </div>
        </section>
      </aside>
    </Transition>

    <Transition name="reader-panel">
      <AiPanel
        v-if="aiOpen && book"
        ref="aiPanelRef"
        :book="book"
        :selection="aiSelection"
        :chapter-title="aiSelection?.chapterTitle ?? chapterLabel"
        :request="aiRequest"
        :open="aiOpen"
        @close="closePanels()"
        @save-note="openAiNoteDoc"
      />
    </Transition>

    <Teleport to="body">
      <div
        v-if="
          hoveredAnnotation &&
          !selection &&
          !noteOpen &&
          !noteDocOpen &&
          !tocOpen &&
          !styleOpen &&
          !notesOpen
        "
        class="reader-annotation-tip"
        :style="hoverTipStyle"
        role="tooltip"
      >
        <div class="reader-annotation-tip-head">
          <span
            class="reader-annotation-tip-mark"
            :class="`is-${hoveredAnnotation.color ?? 'yellow'}`"
            aria-hidden="true"
          ></span>
          <strong>{{ hoverTypeLabel }}</strong>
          <span v-if="hoveredAnnotation.chapterTitle" class="reader-annotation-tip-chapter">
            {{ hoveredAnnotation.chapterTitle }}
          </span>
        </div>
        <p class="reader-annotation-tip-quote">{{ hoverQuoteText }}</p>
        <p v-if="hoverNoteText" class="reader-annotation-tip-note">{{ hoverNoteText }}</p>
      </div>

      <div
        v-if="selection && !noteOpen && !noteDocOpen"
        class="reader-selection-menu"
        :style="selectionMenuStyle"
        role="toolbar"
        aria-label="选区操作"
        @mousedown.prevent
      >
        <span class="reader-selection-label">高亮</span>
        <button
          v-for="color in HIGHLIGHT_COLORS"
          :key="color.key"
          class="reader-color-dot"
          :class="`is-${color.key}`"
          type="button"
          :aria-label="color.label"
          :title="color.label"
          @click="createHighlight(color.key)"
        ></button>
        <span class="reader-selection-divider"></span>
        <button class="reader-selection-action" type="button" @click="startSelectionNote">
          <MessageSquarePlus :size="14" />
          批注
        </button>
        <button class="reader-selection-action compact" type="button" @click="openSelectionNoteDoc">
          <NotebookPen :size="14" />
          笔记
        </button>
        <span class="reader-selection-divider"></span>
        <span class="reader-selection-label is-ai">AI</span>
        <button class="reader-selection-action compact" type="button" @click="openAiPanel('ask')">提问</button>
        <button class="reader-selection-action compact" type="button" @click="openAiPanel('explain')">解释</button>
        <button class="reader-selection-action compact" type="button" @click="openAiPanel('translate')">翻译</button>
        <button class="reader-selection-action compact" type="button" @click="openAiPanel('summary')">总结</button>
        <button
          class="reader-icon-btn small"
          type="button"
          aria-label="取消选区"
          @click="engine?.clearSelection?.(); selection = null"
        >
          <X :size="14" />
        </button>
      </div>
    </Teleport>

    <BaseModal
      :open="noteOpen"
      :title="noteSource?.mode === 'annotation' ? '编辑批注' : '添加批注'"
      width="480px"
      @close="closeNoteEditor"
    >
      <div v-if="noteQuote" class="reader-note-source">
        <span class="reader-note-quote">{{ noteQuote }}</span>
        <span v-if="noteChapter" class="reader-note-chapter">{{ noteChapter }}</span>
      </div>
      <textarea
        v-model="noteDraft"
        class="reader-note-input"
        rows="6"
        maxlength="2000"
        placeholder="写下这段文字给你的想法；保存后会出现在标注面板。"
        autofocus
      ></textarea>
      <div class="reader-note-count">{{ noteDraft.length }} / 2000</div>
      <template #footer>
        <button class="btn btn-ghost" type="button" :disabled="noteSaving" @click="closeNoteEditor">取消</button>
        <button class="btn btn-primary" type="button" :disabled="noteSaving" @click="saveNote">
          {{ noteSaving ? '保存中…' : '保存批注' }}
        </button>
      </template>
    </BaseModal>

    <NoteEditorModal
      :open="noteDocOpen"
      :seed="noteDocSeed"
      :books="library.books"
      :saving="noteDocSaving"
      @close="closeNoteDoc"
      @save="saveNoteDoc"
    />
  </div>
</template>
