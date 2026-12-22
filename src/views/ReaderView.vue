<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { appLogDir } from '@tauri-apps/api/path';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openPath } from '@tauri-apps/plugin-opener';
import {
  ArrowLeft,
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  List,
  Loader2,
  MapPin,
  MessageSquarePlus,
  Highlighter,
  MessagesSquare,
  NotebookPen,
  Settings2,
  TriangleAlert,
  X,
} from 'lucide-vue-next';
import type {
  AiCitation,
  Annotation,
  Book,
  HighlightColor,
  ReaderLocation,
  ReaderSelection,
  ReaderTocItem,
} from '@/types';
import type { LocateHit, ReaderEngine } from '@/engines/reader';
import { errorMessage } from '@/utils/error';
import { useBookActions } from '@/composables/useBookActions';
import { getNote } from '@/database/repositories/notes';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import { useReaderAppearance } from '@/composables/useReaderAppearance';
import { useReaderProgress } from '@/composables/useReaderProgress';
import { useReaderNotes } from '@/composables/useReaderNotes';
import { useReaderAnnotations, locatorTarget } from '@/composables/useReaderAnnotations';
import { useReaderAiSession } from '@/composables/useReaderAiSession';
import { useReaderPanels } from '@/composables/useReaderPanels';
import { useReaderEngine, type ReaderError } from '@/composables/useReaderEngine';
import { useTextLocate } from '@/composables/useTextLocate';
import BaseModal from '@/components/BaseModal.vue';
import ReaderAnnotationsPanel from '@/components/ReaderAnnotationsPanel.vue';
import ReaderLocatePanel from '@/components/ReaderLocatePanel.vue';
import ReaderStylePanel from '@/components/ReaderStylePanel.vue';
import AiPanel from '@/components/AiPanel.vue';
import NoteEditorModal from '@/components/NoteEditorModal.vue';
import { citationQueryText, planCitationJump } from '@/services/qa/citationJump';
import type { ChapterAnchor } from '@/services/qa/retriever';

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
const selection = ref<ReaderSelection | null>(null);
const navBusy = ref(false);
const pdfScanned = ref(false);

const HIGHLIGHT_COLORS: Array<{ key: HighlightColor; label: string }> = [
  { key: 'yellow', label: '黄色高亮' },
  { key: 'green', label: '绿色高亮' },
  { key: 'blue', label: '蓝色高亮' },
  { key: 'pink', label: '粉色高亮' },
  { key: 'purple', label: '紫色高亮' },
];

const CHAPTER_LABEL = '正文';

const isPdf = computed(() => book.value?.format === 'pdf');
const isEpub = computed(() => book.value?.format === 'epub');
const isText = computed(() => book.value?.format === 'txt' || book.value?.format === 'markdown');
const engine = shallowRef<ReaderEngine | null>(null);

const {
  fontSize,
  lineHeight,
  pdfZoom,
  themes,
  lineHeights,
  readerStyle,
  readerVars,
  zoomPercent,
  flowMode,
  readReaderSettings,
  changeFont,
  changeZoom,
  fitPdfWidth,
  chooseLineHeight,
  chooseTheme,
  chooseFlowMode,
} = useReaderAppearance({
  engine: () => engine.value,
  isPdf,
  isText,
  cfi: () => location.value?.cfi,
});

const { scheduleSave, flushSave, startSaveHeartbeat, handleVisibility, reset, dispose, pointLocator } =
  useReaderProgress({
    book: () => book.value,
    bookId: () => bookId.value,
    location: () => location.value,
  });

const chapterLabel = computed(() => location.value?.chapterTitle || CHAPTER_LABEL);

let aiSession: ReturnType<typeof useReaderAiSession> | undefined;
let locateSession: ReturnType<typeof useTextLocate> | undefined;
const { tocOpen, styleOpen, notesOpen, closePanels, closeOtherPanels, openPanel, rememberFocus } =
  useReaderPanels({
    isAiOpen: () => aiSession?.aiOpen.value ?? false,
    closeAi: async () => {
      await aiSession?.closeAiPanel();
    },
    isLocateOpen: () => locateSession?.open.value ?? false,
    closeLocate: () => locateSession?.close(),
  });

let openNoteEditorFn: (annotation: Annotation) => void = () => {};
const {
  annotations,
  hoveredAnnotation,
  annotationCount,
  currentBookmark,
  hoverTypeLabel,
  hoverQuoteText,
  hoverNoteText,
  hoverTipStyle,
  setAnnotations,
  reset: resetAnnotations,
  applyToEngine: applyAnnotationsToEngine,
  handleHover: handleAnnotationHover,
  openById: openAnnotationById,
  createHighlight,
  toggleBookmark,
  jumpTo: jumpToAnnotation,
  remove: deleteAnnotationAction,
} = useReaderAnnotations({
  book: () => book.value,
  engine: () => engine.value,
  selection: () => selection.value,
  pointLocator,
  clearSelection: () => {
    engine.value?.clearSelection?.();
    selection.value = null;
  },
  closePanels: (restoreFocus = true) => closePanels(restoreFocus),
  openNoteEditor: (annotation) => openNoteEditorFn(annotation),
  readerStyle: () => readerStyle.value,
});

const {
  noteOpen,
  noteDraft,
  noteSaving,
  noteSource,
  noteDocOpen,
  noteDocSeed,
  noteDocSaving,
  noteQuote,
  noteChapter,
  openNoteEditor,
  startSelectionNote,
  closeNoteEditor,
  openSelectionNoteDoc,
  openAnnotationNoteDoc,
  openNoteDoc,
  closeNoteDoc,
  saveNoteDoc,
  saveNote,
} = useReaderNotes({
  book: () => book.value,
  selection: () => selection.value,
  chapterLabel: () => chapterLabel.value,
  annotations: () => annotations.value,
  setAnnotations,
  applyAnnotationsToEngine,
  clearSelection: () => {
    engine.value?.clearSelection?.();
    selection.value = null;
  },
});
openNoteEditorFn = openNoteEditor;

const ai = useReaderAiSession({
  book: () => book.value,
  selection: () => selection.value,
  chapterLabel: () => chapterLabel.value,
  closePanels,
  closeOtherPanels,
  clearSelection: () => {
    engine.value?.clearSelection?.();
    selection.value = null;
  },
  openNoteDoc,
});
const { aiOpen, aiSelection, aiRequest, aiPanelRef, openAiPanel, closeAiPanel, openAiNoteDoc } = ai;
aiSession = ai;

const aiAnchor = computed<ChapterAnchor | null>(() => {
  const loc = location.value;
  if (loc && (loc.href || loc.page !== null || loc.chapterTitle)) {
    return { href: loc.href || null, page: loc.page, chapterTitle: loc.chapterTitle ?? null };
  }
  const sel = aiSelection.value;
  const locator = sel?.locator;
  if (locator) {
    return {
      href: locator.href ?? null,
      page: locator.page ?? null,
      chapterTitle: locator.chapterTitle ?? sel?.chapterTitle ?? null,
    };
  }
  return null;
});

const citationBusy = ref(false);
const citationOpen = ref(false);
const citationCandidates = ref<LocateHit[]>([]);

function citationCandidateLabel(hit: LocateHit): string {
  const chapter = hit.chapterTitle?.trim();
  const pageLabel = typeof hit.page === 'number' ? `第 ${hit.page} 页` : '';
  const where = chapter || pageLabel || '正文';
  const percentText = typeof hit.percent === 'number' ? ` · ${Math.round(hit.percent * 100)}%` : '';
  return `${where}${percentText}`;
}

async function jumpToCitation(citation: AiCitation) {
  const currentEngine = engine.value;
  if (!currentEngine?.locateText || citationBusy.value) return;
  const query = citationQueryText(citation.quote);
  if (!query) {
    ui.toast('这条引用没有可定位的原文。', 'error');
    return;
  }
  citationBusy.value = true;
  try {
    const hits = await currentEngine.locateText(query, { scope: 'book', limit: 5 });
    const plan = planCitationJump(citation, hits);
    if (plan.kind === 'not_found') {
      ui.toast('未在书中找到这段引用原文，可能书籍内容已变化，引用已失效。', 'error');
      return;
    }
    if (plan.kind === 'jump') {
      await currentEngine.display(plan.hit.target);
      currentEngine.flash?.(plan.hit);
      return;
    }
    citationCandidates.value = plan.candidates;
    citationOpen.value = true;
  } catch (err) {
    ui.toast(`无法跳到引用位置：${errorMessage(err)}`, 'error');
  } finally {
    citationBusy.value = false;
  }
}

async function chooseCitationCandidate(hit: LocateHit) {
  const currentEngine = engine.value;
  if (!currentEngine || citationBusy.value) return;
  citationOpen.value = false;
  citationBusy.value = true;
  try {
    await currentEngine.display(hit.target);
    currentEngine.flash?.(hit);
  } catch (err) {
    ui.toast(`无法跳到引用位置：${errorMessage(err)}`, 'error');
  } finally {
    citationBusy.value = false;
  }
}

const locate = useTextLocate({
  book: () => book.value,
  engine: () => engine.value,
  toc: () => toc.value,
  location: () => location.value,
  isPdf: () => isPdf.value,
  bookId: () => book.value?.id ?? null,
  toast: (text, type) => ui.toast(text, type),
  beforeOpen: () => {
    closeOtherPanels();
    if (aiOpen.value) void closeAiPanel();
  },
  openBookAt: (id, text, percentValue, chapter) => {
    if (!id) return;
    const query: Record<string, string> = { locate: text };
    if (percentValue !== null && Number.isFinite(percentValue)) query.pct = String(percentValue);
    if (chapter) query.ch = chapter;
    void router.push({ path: `/read/${id}`, query });
  },
});
locateSession = locate;
const locateOpen = locate.open;
const locatePanelRef = ref<InstanceType<typeof ReaderLocatePanel> | null>(null);

/** 跨书跳转过来时：引擎就绪后按 query 里的 locate/pct/ch 在本书重新定位并闪烁。 */
let locateResumeHandled = '';
function consumeLocateQuery() {
  const raw = route.query.locate;
  if (!raw) return;
  const key = `${bookId.value}:${String(raw)}:${String(route.query.pct ?? '')}:${String(route.query.ch ?? '')}`;
  if (locateResumeHandled === key) return;
  locateResumeHandled = key;
  const text = String(raw);
  const pctRaw = route.query.pct;
  const pctValue = pctRaw !== undefined && pctRaw !== '' && Number.isFinite(Number(pctRaw)) ? Number(pctRaw) : null;
  const chapter = typeof route.query.ch === 'string' ? route.query.ch : null;
  const rest = { ...route.query };
  delete rest.locate;
  delete rest.pct;
  delete rest.ch;
  void router.replace({ path: route.path, query: rest });
  void nextTick().then(() => locate.resumeFromQuery(text, pctValue, chapter));
}
watch(engineReady, (ready) => {
  if (ready) consumeLocateQuery();
});

function openLocate(mode: 'toggle' | 'focus' = 'toggle', event?: MouseEvent) {
  rememberFocus((event?.currentTarget as HTMLElement | null) ?? null);
  if (!locateOpen.value) locate.openPanel();
  else if (mode === 'toggle') {
    locate.close();
    return;
  }
  void nextTick(() => locatePanelRef.value?.focusInput());
}

/** 面板内的键盘操作：Ctrl/Cmd+Enter 定位，↑↓ 选候选，Enter 跳转。 */
function handleLocateKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    closePanels();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && (event.key === 'f' || event.key === 'F')) {
    event.preventDefault();
    return;
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    void locate.submit();
    return;
  }
  const tag = (event.target as HTMLElement | null)?.tagName;
  if (tag === 'TEXTAREA' || tag === 'INPUT') return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    locate.moveActive(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    locate.moveActive(-1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    locate.confirmActive();
  }
}

const { loadReader, destroy: destroyReader } = useReaderEngine({
  bookId: () => bookId.value,
  book,
  viewer,
  engine,
  loading,
  engineReady,
  error,
  toc,
  location,
  pdfScanned,
  selection,
  pdfZoom: () => pdfZoom.value,
  readerStyle: () => readerStyle.value,
  flowMode: () => flowMode.value,
  readReaderSettings,
  resetProgress: reset,
  scheduleSave,
  resetAnnotations,
  setAnnotations,
  applyAnnotations: applyAnnotationsToEngine,
  openAnnotationById,
  handleHover: handleAnnotationHover,
  handleKey,
  applyNoteTarget,
});

const percent = computed(() => Math.round((location.value?.percent ?? 0) * 100));
const pageLabel = computed(() => {
  if (!isPdf.value) return '';
  const page = location.value?.page;
  const total = location.value?.totalPages;
  if (!page || !total) return '';
  return `第 ${page} / ${total} 页`;
});
const canPrev = computed(() => engineReady.value && !navBusy.value && !location.value?.atStart);
const canNext = computed(() => engineReady.value && !navBusy.value && !location.value?.atEnd);
const isEpubScroll = computed(() => isEpub.value && flowMode.value === 'scroll');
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

function handleKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const editable =
    !!target &&
    (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable === true);
  const mod = event.ctrlKey || event.metaKey;

  // Ctrl+F：屏蔽 WebView2 原生查找，聚焦书内搜索面板。
  if (mod && (event.key === 'f' || event.key === 'F')) {
    event.preventDefault();
    openLocate('focus');
    return;
  }
  // Ctrl+D：唯一书签快捷键；无论焦点在哪都屏蔽 WebView2 收藏栏默认行为。
  if (mod && (event.key === 'd' || event.key === 'D')) {
    event.preventDefault();
    if (!editable) void toggleBookmark();
    return;
  }
  // Ctrl+G：跳转页码/进度。
  if (mod && (event.key === 'g' || event.key === 'G')) {
    event.preventDefault();
    if (!editable) openLocate('focus');
    return;
  }
  // Ctrl+=/-/0：PDF 缩放，其它格式调整字号；屏蔽 WebView2 页面缩放。
  if (mod && ['=', '+', '-', '_', '0'].includes(event.key)) {
    event.preventDefault();
    if (editable) return;
    if (event.key === '=' || event.key === '+') {
      if (isPdf.value) changeZoom(0.1);
      else changeFont(1);
    } else if (event.key === '-' || event.key === '_') {
      if (isPdf.value) changeZoom(-0.1);
      else changeFont(-1);
    } else if (isPdf.value) {
      fitPdfWidth();
    } else {
      changeFont(18 - fontSize.value);
    }
    return;
  }
  // Ctrl+W/T/F12/B 不绑定功能，但屏蔽 WebView2 默认行为。
  if (mod && ['w', 'W', 't', 'T', 'b', 'B', 'F12'].includes(event.key)) {
    event.preventDefault();
    return;
  }

  if (editable) return;
  if (event.key === 'Escape') {
    if (tocOpen.value || styleOpen.value || notesOpen.value || aiOpen.value || locateOpen.value) {
      event.preventDefault();
      closePanels();
    } else if (selection.value) {
      event.preventDefault();
      engine.value?.clearSelection?.();
      selection.value = null;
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
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (isPdf.value) return;
    event.preventDefault();
    if (flowMode.value === 'scroll' && engine.value?.scrollBy) {
      engine.value.scrollBy(event.key === 'ArrowDown' ? 120 : -120);
    } else if (event.key === 'ArrowDown') {
      void nextPage();
    } else {
      void prevPage();
    }
  } else if (event.key === ' ') {
    // 焦点在按钮/链接/菜单项时 Space 激活控件，不翻页；有选区时不翻页。
    const tag = target?.tagName;
    const interactive =
      tag === 'BUTTON' ||
      tag === 'A' ||
      tag === 'SUMMARY' ||
      target?.getAttribute('role') === 'menuitem' ||
      target?.getAttribute('role') === 'button';
    if (interactive || selection.value) return;
    event.preventDefault();
    if (event.shiftKey) void prevPage();
    else void nextPage();
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    const percent = event.key === 'Home' ? 0 : 1;
    void (async () => {
      const hit = await engine.value?.locatePercent?.(percent);
      if (hit) await engine.value?.display(hit.target);
    })();
  }
}

async function nextPage() {
  if (!engine.value || navBusy.value) return;
  navBusy.value = true;
  try {
    await engine.value.next();
  } catch {
    /* 已到书末 */
  } finally {
    navBusy.value = false;
  }
}

async function prevPage() {
  if (!engine.value || navBusy.value) return;
  navBusy.value = true;
  try {
    await engine.value.prev();
  } catch {
    /* 已到书首 */
  } finally {
    navBusy.value = false;
  }
}

async function goToChapter(item: ReaderTocItem) {
  if (!engine.value) return;
  closePanels(false);
  try {
    await engine.value.display(item.href);
  } catch {
    ui.toast('无法跳转到该章节', 'error');
  }
}

async function goBack() {
  if (aiOpen.value) {
    await closeAiPanel();
  }
  await flushSave();
  void router.push('/');
}

const actions = useBookActions();

async function retryReader() {
  error.value = null;
  try {
    await loadReader();
  } catch (err) {
    ui.toast(`重试失败：${errorMessage(err)}`, 'error');
  }
}

async function reimportCurrentBook() {
  if (!book.value) return;
  try {
    await library.importFiles([book.value.filePath]);
    void router.push('/');
  } catch (err) {
    ui.toast(`重新导入失败：${errorMessage(err)}`, 'error');
  }
}

async function copyReaderDiagnostics() {
  if (!error.value) return;
  const lines = [
    `ReadFlow 阅读诊断信息`,
    `时间：${new Date().toISOString()}`,
    `书籍：${book.value?.title ?? '未知'}（${bookId.value}）`,
    `格式：${book.value?.format ?? '未知'}`,
    `错误：${error.value.title}`,
    `说明：${error.value.message}`,
    `原始错误：${error.value.raw}`,
  ].join('\n');
  try {
    await navigator.clipboard.writeText(lines);
    ui.toast('诊断信息已复制', 'success');
  } catch {
    ui.toast('复制失败，请手动记录错误信息', 'error');
  }
}

async function openReaderLogs() {
  try {
    const dir = await appLogDir();
    await openPath(dir);
  } catch {
    ui.toast('无法打开日志文件夹', 'error');
  }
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

let unlistenCloseRequested: (() => void) | null = null;
let readerUnmounted = false;
let closingAfterSave = false;

async function closeReaderWindow() {
  const win = getCurrentWindow();
  unlistenCloseRequested?.();
  unlistenCloseRequested = null;
  try {
    await win.destroy();
    return;
  } catch {
    /* destroy 不可用时退回普通 close，避免拦截后窗口无法关闭 */
  }
  try {
    await win.close();
  } catch {
    closingAfterSave = false;
  }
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
  // 点窗口关闭按钮时先等进度落库再真正关闭，避免直接退出丢失最后位置。
  void getCurrentWindow()
    .onCloseRequested(async (event) => {
      event.preventDefault();
      if (closingAfterSave) return;
      closingAfterSave = true;
      try {
        await flushSave();
      } catch {
        /* 保存失败也继续关闭，不把窗口卡死 */
      }
      await closeReaderWindow();
    })
    .then((unlisten) => {
      if (readerUnmounted || closingAfterSave) unlisten();
      else unlistenCloseRequested = unlisten;
    })
    .catch(() => {
      /* 非 Tauri 环境或窗口不可用时保持默认关闭行为 */
    });
  void loadReader();
});

onBeforeUnmount(() => {
  readerUnmounted = true;
  unlistenCloseRequested?.();
  unlistenCloseRequested = null;
  window.removeEventListener('keydown', handleKey);
  window.removeEventListener('beforeunload', handlePageHide);
  window.removeEventListener('pagehide', handlePageHide);
  document.removeEventListener('visibilitychange', handleVisibility);
  dispose();
  void flushSave();
  destroyReader();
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
          :class="{ active: locateOpen }"
          type="button"
          aria-label="定位"
          :aria-expanded="locateOpen"
          title="定位到正文（Ctrl+F）"
          :disabled="!engineReady"
          @click="openLocate('toggle', $event)"
        >
          <MapPin :size="19" />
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
        <div class="reader-error-actions">
          <template v-if="error.type === 'missing'">
            <button class="btn btn-primary" type="button" @click="book && actions.relocate(book)">
              <MapPin :size="15" /> 重新定位文件
            </button>
            <button class="btn btn-ghost" type="button" @click="reimportCurrentBook">重新导入</button>
            <button class="btn btn-ghost" type="button" @click="goBack">返回书架</button>
          </template>
          <template v-else-if="error.type === 'read'">
            <button class="btn btn-primary" type="button" @click="retryReader">重试</button>
            <button class="btn btn-ghost" type="button" @click="openReaderLogs">打开日志文件夹</button>
            <button class="btn btn-ghost" type="button" @click="goBack">返回书架</button>
          </template>
          <template v-else>
            <button class="btn btn-primary" type="button" @click="goBack">返回书架</button>
          </template>
          <button class="btn btn-ghost" type="button" @click="copyReaderDiagnostics">
            复制诊断信息
          </button>
        </div>
      </div>
    </main>

    <footer v-if="!error" class="reader-footer">
      <button class="reader-nav-btn" type="button" :disabled="!canPrev" @click="prevPage">
        <component :is="isEpubScroll ? ChevronUp : ChevronLeft" :size="17" />
        {{ isEpubScroll ? '向上' : '上一页' }}
      </button>
      <div class="reader-footer-center">
        <div class="reader-footer-meta">
          <span>{{ chapterLabel }}</span>
          <span class="reader-dot">·</span>
          <span>{{ percent }}%</span>
          <span v-if="pageLabel" class="reader-page">{{ pageLabel }}</span>
        </div>
        <div v-if="isEpub" class="reader-flow-switch" role="group" aria-label="阅读方式">
          <button
            type="button"
            :class="{ active: flowMode === 'paginated' }"
            :aria-pressed="flowMode === 'paginated'"
            @click="chooseFlowMode('paginated')"
          >
            翻页
          </button>
          <button
            type="button"
            :class="{ active: flowMode === 'scroll' }"
            :aria-pressed="flowMode === 'scroll'"
            @click="chooseFlowMode('scroll')"
          >
            滚动
          </button>
        </div>
      </div>
      <button class="reader-nav-btn" type="button" :disabled="!canNext" @click="nextPage">
        {{ isEpubScroll ? '向下' : '下一页' }}
        <component :is="isEpubScroll ? ChevronDown : ChevronRight" :size="17" />
      </button>
    </footer>

    <Transition name="fade">
      <div
        v-if="tocOpen || styleOpen || notesOpen || aiOpen || locateOpen"
        class="reader-backdrop"
        @mousedown.self="closePanels()"
      ></div>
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
      <ReaderLocatePanel
        v-if="locateOpen"
        ref="locatePanelRef"
        :session="locate"
        @close="closePanels()"
        @keydown="handleLocateKeydown"
      />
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
      <ReaderStylePanel
        v-if="styleOpen"
        :is-pdf="isPdf"
        :zoom-percent="zoomPercent"
        :pdf-zoom="pdfZoom"
        :font-size="fontSize"
        :line-height="lineHeight"
        :line-heights="lineHeights"
        :themes="themes"
        :theme="ui.theme"
        :show-flow="isEpub"
        :flow-mode="flowMode"
        @close="closePanels()"
        @zoom="changeZoom"
        @fit-width="fitPdfWidth"
        @font="changeFont"
        @line-height="chooseLineHeight"
        @theme="chooseTheme"
        @flow="chooseFlowMode"
      />
    </Transition>

    <Transition name="reader-panel">
      <AiPanel
        v-if="aiOpen && book"
        ref="aiPanelRef"
        :book="book"
        :selection="aiSelection"
        :chapter-title="aiSelection?.chapterTitle ?? chapterLabel"
        :anchor="aiAnchor"
        :request="aiRequest"
        :open="aiOpen"
        @close="closePanels()"
        @save-note="openAiNoteDoc"
        @jump-citation="jumpToCitation"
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

    <BaseModal
      :open="citationOpen"
      title="选择引用位置"
      width="480px"
      @close="citationOpen = false"
    >
      <p class="reader-citation-hint">这段原文在书中出现了多次，请选择要跳转的位置：</p>
      <div class="reader-citation-list">
        <button
          v-for="(hit, index) in citationCandidates"
          :key="`${hit.target}:${index}`"
          class="reader-citation-option"
          type="button"
          :disabled="citationBusy"
          @click="chooseCitationCandidate(hit)"
        >
          <strong>{{ citationCandidateLabel(hit) }}</strong>
          <span>{{ hit.excerpt }}</span>
        </button>
      </div>
      <template #footer>
        <button class="btn btn-ghost" type="button" @click="citationOpen = false">取消</button>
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
