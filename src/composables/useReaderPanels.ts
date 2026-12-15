import { nextTick, ref } from 'vue';

interface ReaderPanelsOptions {
  isAiOpen: () => boolean;
  closeAi: () => Promise<void>;
}

/** 阅读器侧栏面板：目录、显示、标注与 AI 面板的互斥和焦点恢复。 */
export function useReaderPanels(options: ReaderPanelsOptions) {
  const tocOpen = ref(false);
  const styleOpen = ref(false);
  const notesOpen = ref(false);
  const previouslyFocused = ref<HTMLElement | null>(null);

  function restoreFocus() {
    const target = previouslyFocused.value;
    if (target) void nextTick(() => target.focus());
  }

  function closePanels(restore = true) {
    const wasOpen = tocOpen.value || styleOpen.value || notesOpen.value || options.isAiOpen();
    tocOpen.value = false;
    styleOpen.value = false;
    notesOpen.value = false;
    if (options.isAiOpen()) {
      void options.closeAi().then(() => {
        if (wasOpen && restore) restoreFocus();
      });
      return;
    }
    if (wasOpen && restore) restoreFocus();
  }

  function closeOtherPanels() {
    tocOpen.value = false;
    styleOpen.value = false;
    notesOpen.value = false;
  }

  function openPanel(panel: 'toc' | 'style' | 'notes', event: MouseEvent) {
    previouslyFocused.value = event.currentTarget as HTMLElement;
    if (options.isAiOpen()) void closePanels(false);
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

  return {
    tocOpen,
    styleOpen,
    notesOpen,
    closePanels,
    closeOtherPanels,
    openPanel,
  };
}