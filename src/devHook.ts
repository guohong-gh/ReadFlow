import type { Book, Category, ImportSummary, BookStatus, ReadingProgress, Annotation, Locator, Note, NoteDraft } from '@/types';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { LogicalSize } from '@tauri-apps/api/dpi';
import { getVersion } from '@tauri-apps/api/app';
import { getBook, listBooks, listCategories } from '@/database/repositories/books';
import { getReadingProgress, clearReadingProgress } from '@/database/repositories/reading';
import { persistReadingPosition } from '@/services/readingService';
import { importPaths } from '@/services/importService';
import {
  createBackup as createBackupFile,
  hasPendingRestore,
  prepareRestore as prepareRestoreFile,
  takeRestoreResult,
  validateBackup as validateBackupFolder,
  type BackupInfo,
  type RestoreResult,
} from '@/services/backupService';
import { listAnnotations } from '@/database/repositories/annotations';
import { createNote, deleteNote, getNote, listNotes, updateNote } from '@/database/repositories/notes';
import {
  deleteBookConversations,
  listConversations,
  listMessages,
} from '@/database/repositories/ai';
import type { AiConversation, AiMessage } from '@/types';
import { removeAnnotation as deleteAnnotationRecord } from '@/services/annotationService';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';

export interface DevHook {
  importPaths(paths: string[]): Promise<ImportSummary>;
  list(): Promise<Book[]>;
  categories(): Promise<Category[]>;
  progress(bookId: string): Promise<ReadingProgress | null>;
  resetProgress(bookId: string): Promise<void>;
  refresh(): Promise<void>;
  relocate(id: string, path: string, skipHash?: boolean): Promise<Book>;
  remove(id: string): Promise<void>;
  setStatus(id: string, status: BookStatus): Promise<void>;
  setFavorite(id: string, favorite: boolean): Promise<void>;
  openDetail(id: string): void;
  setWindowSize(width: number, height: number): Promise<void>;
  state(): { books: Book[]; categories: Category[]; filter: string; viewMode: string };
  annotations(bookId: string): Promise<Annotation[]>;
  deleteAnnotation(id: string): Promise<void>;
  notes(): Promise<Note[]>;
  note(id: string): Promise<Note | null>;
  createNote(draft: NoteDraft): Promise<Note>;
  updateNote(id: string, draft: NoteDraft): Promise<Note | null>;
  deleteNote(id: string): Promise<void>;
  clearNotes(): Promise<void>;
  aiConversations(bookId: string): Promise<AiConversation[]>;
  aiMessages(conversationId: string): Promise<AiMessage[]>;
  clearAiConversations(bookId: string): Promise<void>;
  setProgress(bookId: string, locator: Locator, chapterTitle?: string, percent?: number): Promise<void>;
  createBackup(parentDir: string): Promise<BackupInfo>;
  validateBackup(dir: string): Promise<BackupInfo>;
  prepareRestore(dir: string): Promise<BackupInfo>;
  pendingRestore(): Promise<boolean>;
  takeRestoreResult(): Promise<RestoreResult | null>;
}

declare global {
  interface Window {
    __readflowDev?: DevHook;
  }
}

export function installDevHook() {
  const library = useLibraryStore();
  const ui = useUiStore();

  const hook: DevHook = {
    async importPaths(paths: string[]) {
      const summary = await importPaths(paths);
      await library.load(true);
      return summary;
    },
    list: () => listBooks(),
    categories: () => listCategories(),
    progress: (bookId) => getReadingProgress(bookId),
    resetProgress: (bookId) => clearReadingProgress(bookId),
    async refresh() {
      await library.refresh();
    },
    async relocate(id, path, skipHash = false) {
      const result = await library.relocate(id, path, skipHash);
      return result.book;
    },
    async remove(id) {
      const book = await getBook(id);
      if (!book) throw new Error(`book not found: ${id}`);
      await library.remove(book);
    },
    async setStatus(id, status) {
      const book = await getBook(id);
      if (!book) throw new Error(`book not found: ${id}`);
      await library.setStatus(book, status);
    },
    async setFavorite(id, favorite) {
      const book = await getBook(id);
      if (!book) throw new Error(`book not found: ${id}`);
      await library.setFavorite(book, favorite);
    },
    openDetail(id) {
      ui.openDetail(id);
    },
    async setWindowSize(width, height) {
      await getCurrentWindow().setSize(new LogicalSize(width, height));
    },
    state() {
      return {
        books: library.books,
        categories: library.categories,
        filter: library.filter,
        viewMode: library.viewMode,
      };
    },
    annotations: (bookId) => listAnnotations(bookId),
    async deleteAnnotation(id) {
      await deleteAnnotationRecord(id);
    },
    notes: () => listNotes(),
    note: (id) => getNote(id),
    createNote: (draft) => createNote(draft),
    updateNote: (id, draft) => updateNote(id, draft),
    deleteNote: (id) => deleteNote(id),
    async clearNotes() {
      const current = await listNotes();
      for (const note of current) await deleteNote(note.id);
    },
    aiConversations: (bookId) => listConversations(bookId),
    aiMessages: (conversationId) => listMessages(conversationId),
    clearAiConversations: (bookId) => deleteBookConversations(bookId),
    async setProgress(bookId, locator, chapterTitle, percent) {
      await persistReadingPosition(bookId, locator, chapterTitle ?? null, percent ?? 0);
    },
    async createBackup(parentDir) {
      const appVersion = await getVersion();
      return createBackupFile(parentDir, {
        appVersion,
        bookCount: library.stats.total,
      });
    },
    validateBackup: (dir) => validateBackupFolder(dir),
    prepareRestore: (dir) => prepareRestoreFile(dir),
    pendingRestore: () => hasPendingRestore(),
    takeRestoreResult: () => takeRestoreResult(),
  };

  window.__readflowDev = hook;
}
