import { computed, ref } from 'vue';
import type {
  Annotation,
  Book,
  HighlightColor,
  Locator,
  ReaderAnnotationHover,
  ReaderSelection,
  ReaderStyle,
} from '@/types';
import type { ReaderEngine } from '@/engines/reader';
import { addAnnotation, removeAnnotation } from '@/services/annotationService';
import { useUiStore } from '@/stores/ui';
import { errorMessage } from '@/utils/error';

interface ReaderAnnotationsOptions {
  book: () => Book | null;
  engine: () => ReaderEngine | null;
  selection: () => ReaderSelection | null;
  pointLocator: () => Locator | null;
  clearSelection: () => void;
  closePanels: (restoreFocus?: boolean) => void;
  openNoteEditor: (annotation: Annotation) => void;
  readerStyle: () => ReaderStyle;
}

/** 阅读器标注：高亮、书签、悬浮提示与删除/跳转。 */
export function useReaderAnnotations(options: ReaderAnnotationsOptions) {
  const ui = useUiStore();
  const annotations = ref<Annotation[]>([]);
  const hoveredAnnotation = ref<Annotation | null>(null);
  const hoverPoint = ref({ x: 0, y: 0 });

  const annotationCount = computed(() => annotations.value.length);
  const currentBookmark = computed(() =>
    annotations.value.find((item) => item.type === 'bookmark' && sameBookmark(item, options.pointLocator())),
  );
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
    const style = options.readerStyle();
    return {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
      width: `${width}px`,
      transform: above ? 'translateY(-100%)' : 'none',
      '--tip-bg': style.background,
      '--tip-fg': style.foreground,
      '--tip-muted': style.muted,
    };
  });

  function setAnnotations(next: Annotation[]) {
    annotations.value = next;
  }

  function reset() {
    annotations.value = [];
    hoveredAnnotation.value = null;
  }

  function applyToEngine() {
    options.engine()?.setAnnotations?.(annotations.value);
  }

  function handleHover(next: ReaderAnnotationHover | null) {
    if (!next) {
      hoveredAnnotation.value = null;
      return;
    }
    if (hoveredAnnotation.value?.id === next.id) return;
    hoveredAnnotation.value = annotations.value.find((item) => item.id === next.id) ?? null;
    hoverPoint.value = { x: next.x, y: next.y };
  }

  function openById(id: string) {
    const annotation = annotations.value.find((item) => item.id === id);
    if (annotation) options.openNoteEditor(annotation);
  }

  async function createHighlight(color: HighlightColor) {
    const book = options.book();
    const selection = options.selection();
    if (!book || !selection) return;
    try {
      const saved = await addAnnotation(book.id, {
        type: 'highlight',
        color,
        locator: selection.locator,
        quoteText: selection.text,
        contextBefore: selection.contextBefore ?? null,
        contextAfter: selection.contextAfter ?? null,
        chapterTitle: selection.chapterTitle,
      });
      annotations.value = [saved, ...annotations.value];
      applyToEngine();
      options.clearSelection();
      ui.toast('已添加高亮', 'success');
    } catch (err) {
      ui.toast(`高亮失败：${errorMessage(err)}`, 'error');
    }
  }

  async function toggleBookmark() {
    const book = options.book();
    const locator = options.pointLocator();
    if (!book || !locator) return;
    try {
      const current = currentBookmark.value;
      if (current) {
        await removeAnnotation(current.id);
        annotations.value = annotations.value.filter((item) => item.id !== current.id);
        applyToEngine();
        ui.toast('已移除书签');
        return;
      }
      const saved = await addAnnotation(book.id, {
        type: 'bookmark',
        locator,
        chapterTitle: locator.chapterTitle ?? null,
      });
      annotations.value = [saved, ...annotations.value];
      applyToEngine();
      ui.toast('已添加书签', 'success');
    } catch (err) {
      ui.toast(`书签操作失败：${errorMessage(err)}`, 'error');
    }
  }

  async function jumpTo(annotation: Annotation) {
    const engine = options.engine();
    if (!engine) return;
    options.closePanels(false);
    const target = locatorTarget(annotation.locator);
    if (!target) return;
    try {
      await engine.display(target);
    } catch {
      ui.toast('无法跳转到该标注', 'error');
    }
  }

  async function remove(annotation: Annotation) {
    const ok = await ui.askConfirm({
      title: '删除标注',
      message: annotation.type === 'bookmark' ? '移除这个书签？' : '删除这条标注？原文不会被修改。',
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await removeAnnotation(annotation.id);
      annotations.value = annotations.value.filter((item) => item.id !== annotation.id);
      applyToEngine();
      ui.toast('标注已删除');
    } catch (err) {
      ui.toast(`删除失败：${errorMessage(err)}`, 'error');
    }
  }

  return {
    annotations,
    hoveredAnnotation,
    hoverPoint,
    annotationCount,
    currentBookmark,
    hoverTypeLabel,
    hoverQuoteText,
    hoverNoteText,
    hoverTipStyle,
    setAnnotations,
    reset,
    applyToEngine,
    handleHover,
    openById,
    createHighlight,
    toggleBookmark,
    jumpTo,
    remove,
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

export function locatorTarget(locator: Locator): string | null {
  if (locator.format === 'pdf') return `page:${locator.page ?? 1}`;
  if (locator.format === 'epub') return locator.anchor ?? null;
  return `offset:${locator.charOffset ?? 0}`;
}