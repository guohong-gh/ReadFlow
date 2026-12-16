import { nextTick, ref } from 'vue';

interface ReaderPanelsOptions {
  isAiOpen: () => boolean;
  closeAi: () => Promise<void>;
  /** 文本定位面板与其它侧栏互斥；由 ReaderView 注入，避免面板组合式函数反向依赖 */
  isLocateOpen?: () => boolean;
  closeLocate?: () => void;
}

/** 阅读器侧栏面板：目录、显示、标注、定位与 AI 面板的互斥和焦点恢复。 */
export function useReaderPanels(options: ReaderPanelsOptions) {
  const tocOpen = ref(false);
  const styleOpen = ref(false);
  const notesOpen = ref(false);
  const previouslyFocused = ref<HTMLElement | null>(null);

  function restoreFocus() {
    const target = previouslyFocused.value;
    if (target) void nextTick(() => target.focus());
  }

  /** 记录触发面板的元素，关闭后把焦点还回去（键盘用户）。 */
  function rememberFocus(element: HTMLElement | null) {
    if (element) previouslyFocused.value = element;
  }

  function closeLocate() {
    if (options.isLocateOpen?.()) options.closeLocate?.();
  }

  function closePanels(restore = true) {
    const wasOpen =
      tocOpen.value || styleOpen.value || notesOpen.value || options.isAiOpen() || Boolean(options.isLocateOpen?.());
    tocOpen.value = false;
    styleOpen.value = false;
    notesOpen.value = false;
    closeLocate();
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
    closeLocate();
  }

  function openPanel(panel: 'toc' | 'style' | 'notes', event: MouseEvent) {
    previouslyFocused.value = event.currentTarget as HTMLElement;
    if (options.isAiOpen()) void closePanels(false);
    closeLocate();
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
    rememberFocus,
  };
}