import { ref } from 'vue';
import type AiPanel from '@/components/AiPanel.vue';
import type { AiAskRequest, AiChatMode, Book, NoteSeed, ReaderSelection } from '@/types';

interface ReaderAiSessionOptions {
  book: () => Book | null;
  selection: () => ReaderSelection | null;
  chapterLabel: () => string;
  closePanels: (restoreFocus?: boolean) => void;
  closeOtherPanels: () => void;
  clearSelection: () => void;
  openNoteDoc: (seed: NoteSeed) => void;
}

/** 阅读器内的 AI 会话入口：面板开关、请求快照与“存为笔记”衔接。 */
export function useReaderAiSession(options: ReaderAiSessionOptions) {
  const aiOpen = ref(false);
  const aiSelection = ref<ReaderSelection | null>(null);
  const aiRequest = ref<AiAskRequest | null>(null);
  const aiRequestId = ref(0);
  const aiPanelRef = ref<InstanceType<typeof AiPanel> | null>(null);

  function openAiPanel(mode?: AiChatMode) {
    if (aiOpen.value) {
      options.closePanels();
      return;
    }
    const source = options.selection() ?? aiSelection.value;
    if (source) aiSelection.value = source;
    options.closeOtherPanels();
    aiOpen.value = true;
    if (mode) {
      aiRequestId.value += 1;
      aiRequest.value = {
        id: aiRequestId.value,
        mode,
        selection: source,
        chapterTitle: source?.chapterTitle ?? options.chapterLabel(),
      };
    } else {
      aiRequest.value = null;
    }
    options.clearSelection();
  }

  async function closeAiPanel() {
    if (!aiOpen.value) return;
    await (aiPanelRef.value?.prepareClose?.() ?? Promise.resolve(true));
    aiOpen.value = false;
    aiRequest.value = null;
    aiSelection.value = null;
  }

  async function openAiNoteDoc(seed: NoteSeed) {
    if (aiOpen.value) await closeAiPanel();
    options.openNoteDoc(seed);
  }

  return {
    aiOpen,
    aiSelection,
    aiRequest,
    aiPanelRef,
    openAiPanel,
    closeAiPanel,
    openAiNoteDoc,
  };
}