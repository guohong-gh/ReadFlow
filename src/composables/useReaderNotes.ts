import { computed, ref } from 'vue';
import type { Annotation, Book, NoteDraft, NoteSeed, ReaderSelection } from '@/types';
import { addAnnotation, editAnnotationNote } from '@/services/annotationService';
import { createNote } from '@/database/repositories/notes';
import { useUiStore } from '@/stores/ui';
import { errorMessage } from '@/utils/error';

interface ReaderNotesOptions {
  book: () => Book | null;
  selection: () => ReaderSelection | null;
  chapterLabel: () => string;
  annotations: () => Annotation[];
  setAnnotations: (next: Annotation[]) => void;
  applyAnnotationsToEngine: () => void;
  clearSelection: () => void;
}

/** 阅读器内的批注编辑与“存为笔记”流程。 */
export function useReaderNotes(options: ReaderNotesOptions) {
  const ui = useUiStore();
  const noteOpen = ref(false);
  const noteDraft = ref('');
  const noteSaving = ref(false);
  const noteSource = ref<
    { mode: 'selection'; selection: ReaderSelection } | { mode: 'annotation'; annotation: Annotation } | null
  >(null);
  const noteDocOpen = ref(false);
  const noteDocSeed = ref<NoteSeed | null>(null);
  const noteDocSaving = ref(false);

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

  function openNoteEditor(annotation: Annotation) {
    noteSource.value = { mode: 'annotation', annotation };
    noteDraft.value = annotation.noteText ?? '';
    noteOpen.value = true;
  }

  function startSelectionNote() {
    const selection = options.selection();
    if (!selection) return;
    noteSource.value = { mode: 'selection', selection };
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
    const book = options.book();
    const source = options.selection();
    if (!book || !source) return;
    const chapter = source.chapterTitle || options.chapterLabel() || '';
    noteDocSeed.value = {
      bookId: book.id,
      bookTitle: book.title,
      chapterTitle: chapter || null,
      title: `摘录 · ${chapter || book.title}`.slice(0, 120),
      contentMd: `> 「${source.text.replace(/\s+/g, ' ').trim()}」\n\n`,
      locator: source.locator,
    };
    noteDocOpen.value = true;
    options.clearSelection();
  }

  function openAnnotationNoteDoc(annotation: Annotation) {
    const book = options.book();
    if (!book) return;
    const chapter = annotation.chapterTitle || options.chapterLabel() || '';
    const quote = (annotation.quoteText ?? '').replace(/\s+/g, ' ').trim();
    const body: string[] = [];
    if (quote) body.push(`> 「${quote}」`);
    if (annotation.noteText?.trim()) body.push(annotation.noteText.trim());
    body.push('');
    noteDocSeed.value = {
      bookId: book.id,
      bookTitle: book.title,
      chapterTitle: chapter || null,
      title: `摘录 · ${chapter || book.title}`.slice(0, 120),
      contentMd: body.join('\n\n'),
      annotationId: annotation.id,
      locator: annotation.locator,
    };
    noteDocOpen.value = true;
  }

  function openNoteDoc(seed: NoteSeed) {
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
      ui.toast(`笔记保存失败：${errorMessage(err)}`, 'error');
    } finally {
      noteDocSaving.value = false;
    }
  }

  async function saveNote() {
    const book = options.book();
    const source = noteSource.value;
    if (!source || !book || noteSaving.value) return;
    const value = noteDraft.value.trim();
    if (!value && source.mode === 'selection') {
      ui.toast('批注内容不能为空', 'error');
      return;
    }
    noteSaving.value = true;
    try {
      if (source.mode === 'selection') {
        const selection = source.selection;
        const saved = await addAnnotation(book.id, {
          type: 'note',
          color: 'yellow',
          locator: selection.locator,
          quoteText: selection.text,
          contextBefore: selection.contextBefore ?? null,
          contextAfter: selection.contextAfter ?? null,
          noteText: value,
          chapterTitle: selection.chapterTitle,
        });
        options.setAnnotations([saved, ...options.annotations()]);
        options.applyAnnotationsToEngine();
        options.clearSelection();
        ui.toast('已添加批注', 'success');
      } else {
        const target = source.annotation;
        const nextType: Annotation['type'] = value
          ? 'note'
          : target.locator.charLength && target.locator.charLength > 0
            ? 'highlight'
            : target.type;
        await editAnnotationNote(target.id, value, nextType);
        options.setAnnotations(
          options.annotations().map((item) =>
            item.id === target.id
              ? {
                  ...item,
                  type: nextType,
                  noteText: value || null,
                  updatedAt: new Date().toISOString(),
                }
              : item,
          ),
        );
        options.applyAnnotationsToEngine();
        ui.toast(value ? '批注已更新' : '批注已清空', 'success');
      }
      noteOpen.value = false;
      noteSource.value = null;
      noteDraft.value = '';
    } catch (err) {
      ui.toast(`批注保存失败：${errorMessage(err)}`, 'error');
    } finally {
      noteSaving.value = false;
    }
  }

  return {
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
  };
}