<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  List,
  Loader2,
  MapPin,
  Maximize2,
  MessageSquarePlus,
  Highlighter,
  MessagesSquare,
  Minus,
  NotebookPen,
  Plus,
  Settings2,
  TriangleAlert,
  X,
} from 'lucide-vue-next';
import type {
  Annotation,
  Book,
  HighlightColor,
  ReaderLocation,
  ReaderSelection,
  ReaderTocItem,
} from '@/types';
import type { ReaderEngine } from '@/engines/reader';
import { PDF_MAX_ZOOM, PDF_MIN_ZOOM } from '@/engines/pdf';
import { getNote } from '@/database/repositories/notes';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import { MIN_FONT, MAX_FONT, useReaderAppearance } from '@/composables/useReaderAppearance';
import { useReaderProgress } from '@/composables/useReaderProgress';
import { useReaderNotes } from '@/composables/useReaderNotes';
import { useReaderAnnotations, locatorTarget } from '@/composables/useReaderAnnotations';
import { useReaderAiSession } from '@/composables/useReaderAiSession';
import { useReaderPanels } from '@/composables/useReaderPanels';
import { useReaderEngine, type ReaderError } from '@/composables/useReaderEngine';
import { useTextLocate } from '@/composables/useTextLocate';
import BaseModal from '@/components/BaseModal.vue';
import ReaderAnnotationsPanel from '@/components/ReaderAnnotationsPanel.vue';
import AiPanel from '@/components/AiPanel.vue';
import NoteEditorModal from '@/components/NoteEditorModal.vue';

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
  readReaderSettings,
  changeFont,
  changeZoom,
  fitPdfWidth,
  chooseLineHeight,
  chooseTheme,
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
const locateQuery = locate.query;
const locateScope = locate.scope;
const locateBusy = locate.busy;
const locateStatus = locate.status;
const locateMessage = locate.message;
const locateCandidates = locate.candidates;
const locateNearMisses = locate.nearMisses;
const locateActive = locate.activeIndex;
const locateShort = locate.short;
const locateProgress = locate.progress;
const locateProgressStage = locate.progressStage;
const locateProgressDetail = locate.progressDetail;
const locateProgressPercent = locate.progressPercent;
const locateNotice = locate.notice;
const locateExporting = locate.exporting;
const locateCanExport = locate.canExport;
const locateHistory = locate.history;
const locateClipboardFilled = locate.clipboardFilled;
const locateAiAssist = locate.aiAssist;
const locateAiKeywords = locate.aiKeywords;
const locateSkippedNote = locate.skippedNote;
const locateInput = ref<HTMLTextAreaElement | null>(null);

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
  void nextTick(() => locateInput.value?.focus());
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
  // 先处理快捷键，保证在输入框里按 Ctrl/Cmd+F 也不会触发 WebView 原生查找。
  if ((event.ctrlKey || event.metaKey) && (event.key === 'f' || event.key === 'F')) {
    event.preventDefault();
    openLocate('focus');
    return;
  }
  const target = event.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  if (event.key === 'Escape') {
    if (tocOpen.value || styleOpen.value || notesOpen.value || aiOpen.value || locateOpen.value) {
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
      <aside
        v-if="locateOpen"
        class="reader-toc-panel reader-locate-panel"
        aria-label="定位到正文"
        @keydown="handleLocateKeydown"
      >
        <header class="reader-panel-head">
          <h2>定位到正文</h2>
          <button class="reader-icon-btn small" type="button" aria-label="关闭定位" @click="closePanels()">
            <X :size="17" />
          </button>
        </header>

        <div class="reader-locate-form">
          <textarea
            ref="locateInput"
            v-model="locateQuery"
            class="reader-locate-input"
            rows="3"
            spellcheck="false"
            :placeholder="locateAiAssist ? '用一两句话描述你记得的大意…' : '粘贴在别处看到的原文…'"
          ></textarea>
          <p v-if="locateClipboardFilled" class="reader-locate-hint is-clipboard">
            已从剪贴板自动填入，确认后点「定位」。
          </p>
          <div class="reader-locate-scope" role="group" aria-label="定位范围">
            <button
              type="button"
              class="reader-choice"
              :class="{ active: locateScope === 'book' }"
              :aria-pressed="locateScope === 'book'"
              @click="locateScope = 'book'"
            >
              全书
            </button>
            <button
              type="button"
              class="reader-choice"
              :class="{ active: locateScope === 'chapter' }"
              :aria-pressed="locateScope === 'chapter'"
              @click="locateScope = 'chapter'"
            >
              本章
            </button>
            <button
              type="button"
              class="reader-choice"
              :class="{ active: locateScope === 'library' }"
              :aria-pressed="locateScope === 'library'"
              title="在整个书库（不含当前这本）里查找"
              @click="locateScope = 'library'"
            >
              书库
            </button>
          </div>
          <label class="reader-locate-ai">
            <input v-model="locateAiAssist" type="checkbox" :disabled="locateBusy" />
            <span>只记得大意？用 AI 先想关键词</span>
          </label>
          <p v-if="locateAiAssist" class="reader-locate-hint is-ai">
            仅把上面的大意描述发给已配置的 AI 服务生成关键词；书籍正文不会上传，匹配仍在本机完成。
          </p>
          <div class="reader-locate-form-actions">
            <button class="reader-locate-submit" type="button" :disabled="locateBusy" @click="locate.submit()">
              <MapPin :size="14" />
              {{ locateBusy ? '定位中…' : '定位' }}
            </button>
            <button
              v-if="locateBusy && (locateProgress || locateProgressStage)"
              class="reader-locate-cancel"
              type="button"
              @click="locate.cancel()"
            >
              取消
            </button>
          </div>
          <div
            v-if="locateBusy && locateProgress"
            class="reader-locate-progress"
            role="progressbar"
            :aria-valuenow="locateProgressPercent"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <div class="reader-locate-progress-track">
              <div class="reader-locate-progress-bar" :style="{ width: `${locateProgressPercent}%` }"></div>
            </div>
            <span class="reader-locate-progress-text">
              {{ locateProgressStage || '正在建立文本索引' }} {{ locateProgress.done }} / {{ locateProgress.total }}（{{ locateProgressPercent }}%）
            </span>
            <span v-if="locateProgressDetail" class="reader-locate-progress-detail">{{ locateProgressDetail }}</span>
          </div>
          <p v-else-if="locateBusy && locateProgressStage" class="reader-locate-hint">
            {{ locateProgressStage }}
          </p>
          <p class="reader-locate-tip">
            也可以输入「第12章」「42%」「p.120」直接跳转；「书库」可查找其他书。全书/本章全程本地处理，不联网。
          </p>
        </div>

        <div class="reader-locate-results">
          <p v-if="locateMessage" class="reader-locate-hint is-error">{{ locateMessage }}</p>
          <p v-if="locateNotice" class="reader-locate-hint">{{ locateNotice }}</p>
          <p v-if="locateAiKeywords.length" class="reader-locate-hint is-ai">
            AI 关键词：{{ locateAiKeywords.join('、') }}
          </p>
          <p v-if="locateSkippedNote" class="reader-locate-hint">{{ locateSkippedNote }}</p>
          <div v-if="locateCanExport && !locateBusy" class="reader-locate-result-actions">
            <button type="button" class="reader-locate-action" @click="locate.copyResults()">
              复制结果
            </button>
            <button
              type="button"
              class="reader-locate-action"
              :disabled="locateExporting"
              @click="locate.exportResults()"
            >
              {{ locateExporting ? '导出中…' : '导出 .md' }}
            </button>
          </div>

          <div v-if="locateHistory.length && locateStatus === 'idle' && !locateBusy" class="reader-locate-history">
            <p class="reader-locate-history-title">最近定位</p>
            <button
              v-for="entry in locateHistory"
              :key="entry.id"
              class="reader-locate-history-item"
              type="button"
              :title="entry.query"
              @click="locate.useHistory(entry)"
            >
              {{ entry.query }}
            </button>
          </div>

          <button
            v-for="(item, index) in locateCandidates"
            :key="`hit-${index}`"
            class="reader-locate-item"
            :class="{ active: index === locateActive }"
            type="button"
            @click="locate.jumpTo(item)"
          >
            <div class="reader-locate-item-head">
              <span v-if="item.bookTitle" class="reader-locate-book">《{{ item.bookTitle }}》</span>
              <span class="reader-locate-chapter">{{ item.chapterTitle }}</span>
              <span v-if="item.percentText" class="reader-locate-percent">{{ item.percentText }}</span>
              <span class="reader-locate-tag" :class="{ exact: item.exact }">
                {{ item.exact ? '精确' : `近似 ${item.scoreText}` }}
              </span>
            </div>
            <p class="reader-locate-excerpt">
              {{ item.before }}<mark>{{ item.match }}</mark>{{ item.after }}
            </p>
          </button>

          <p v-if="locateStatus === 'empty' && locateNearMisses.length" class="reader-locate-hint">
            没找到完全一致的内容。可能是译本、OCR 或改写差异，下面是 3 段最相近的位置：
          </p>
          <p v-else-if="locateStatus === 'empty'" class="reader-panel-empty">
            没找到完全一致的内容。可以多粘贴几个字，或换成其他范围再试。
          </p>

          <button
            v-for="(item, index) in locateNearMisses"
            :key="`near-${index}`"
            class="reader-locate-item is-near"
            type="button"
            @click="locate.jumpTo(item)"
          >
            <div class="reader-locate-item-head">
              <span v-if="item.bookTitle" class="reader-locate-book">《{{ item.bookTitle }}》</span>
              <span class="reader-locate-chapter">可能出自 {{ item.chapterTitle }}</span>
              <span v-if="item.percentText" class="reader-locate-percent">{{ item.percentText }}</span>
            </div>
            <p class="reader-locate-excerpt">
              {{ item.before }}<mark>{{ item.match }}</mark>{{ item.after }}
            </p>
          </button>

          <p v-if="locateShort" class="reader-locate-hint">命中较多，多粘贴几个字能更准。</p>
        </div>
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
