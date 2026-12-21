import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import type { Book, BookStatus, Category, ImportSummary } from '@/types';
import {
  addCategory,
  backfillBookCopies,
  checkMissingFiles,
  loadLibrary,
  purgeBookRecord,
  relocateBook,
  removeBookFromShelf,
  removeCategory,
  restoreBookToShelf,
  setBookCategory,
  setBookFavorite,
  setBookStatus,
  updateCategoryName,
} from '@/services/libraryService';
import { importPaths } from '@/services/importService';
import { readSetting, writeSetting } from '@/services/settingsService';
import { useUiStore } from '@/stores/ui';
import { errorMessage as messageOf } from '@/utils/error';

export type LibraryFilter = 'all' | 'unread' | 'reading' | 'finished' | 'favorite' | 'missing';
export type ViewMode = 'grid' | 'list';

export const useLibraryStore = defineStore('library', () => {
  const books = ref<Book[]>([]);
  const categories = ref<Category[]>([]);
  const loading = ref(false);
  const ready = ref(false);
  const error = ref<string | null>(null);
  const search = ref('');
  const filter = ref<LibraryFilter>('all');
  const viewMode = ref<ViewMode>('grid');
  const checkedOnce = ref(false);

  const ui = useUiStore();

  const filteredBooks = computed(() => {
    const keyword = search.value.trim().toLowerCase();
    const visible = books.value.filter((book) => {
      if (filter.value === 'favorite' && !book.favorite) return false;
      if (filter.value === 'missing' && !book.missing) return false;
      if (
        filter.value !== 'all' &&
        filter.value !== 'favorite' &&
        filter.value !== 'missing' &&
        book.status !== filter.value
      ) {
        return false;
      }
      if (!keyword) return true;
      return (
        book.title.toLowerCase().includes(keyword) ||
        (book.author ?? '').toLowerCase().includes(keyword)
      );
    });
    // 最近读过/打开过的书始终排在最前；从未打开过的按导入时间倒序。
    return visible.sort((a, b) => {
      const aTime = a.lastOpenedAt ?? a.addedAt;
      const bTime = b.lastOpenedAt ?? b.addedAt;
      const byTime = bTime.localeCompare(aTime);
      if (byTime !== 0) return byTime;
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return b.addedAt.localeCompare(a.addedAt);
    });
  });

  const stats = computed(() => ({
    total: books.value.length,
    unread: books.value.filter((b) => b.status === 'unread').length,
    reading: books.value.filter((b) => b.status === 'reading').length,
    finished: books.value.filter((b) => b.status === 'finished').length,
    favorite: books.value.filter((b) => b.favorite).length,
    missing: books.value.filter((b) => b.missing).length,
  }));

  const recentBooks = computed(() =>
    books.value
      .filter((book) => book.lastOpenedAt)
      .slice()
      .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))
      .slice(0, 6),
  );

  async function init() {
    if (ready.value) return;
    viewMode.value = await readSetting<ViewMode>('viewMode', 'grid');
    await load();
  }

  async function load(force = false) {
    if (loading.value) return;
    if (ready.value && !force) return;
    loading.value = true;
    try {
      const data = await loadLibrary();
      books.value = data.books;
      categories.value = data.categories;
      error.value = null;
      ready.value = true;
      if (!checkedOnce.value) {
        checkedOnce.value = true;
        books.value = await checkMissingFiles(books.value);
        void backfillCopies();
      }
    } catch (err) {
      error.value = messageOf(err);
      ui.toast(`书架加载失败：${error.value}`, 'error');
    } finally {
      loading.value = false;
    }
  }

  async function refresh() {
    loading.value = true;
    try {
      const data = await loadLibrary();
      books.value = await checkMissingFiles(data.books);
      categories.value = data.categories;
      error.value = null;
      ui.toast('书架已刷新', 'success');
      void backfillCopies();
    } catch (err) {
      error.value = messageOf(err);
      ui.toast(`刷新失败：${error.value}`, 'error');
    } finally {
      loading.value = false;
    }
  }

  async function importFiles(paths: string[]): Promise<ImportSummary> {
    const summary = await importPaths(paths);
    await load(true);
    const removedItems = summary.items.filter(
      (item) => item.status === 'removed-duplicate' && item.bookId,
    );
    if (removedItems.length) {
      const names = removedItems.map((item) => `《${item.title ?? '未命名'}》`).join('、');
      const restore = await ui.askConfirm({
        title: '发现已从书架移除的书籍',
        message: `${names} 仍在本机书库记录中（内容哈希唯一），阅读进度、标注、笔记与 AI 对话均已保留。是否恢复到书架？\n如需作为新书重新导入，请先到 设置 → 已移除的书籍 彻底删除对应记录。`,
        confirmText: '恢复到书架',
      });
      if (restore) {
        for (const item of removedItems) {
          try {
            if (item.bookId) await restoreBookToShelf(item.bookId);
          } catch {
            /* 单本恢复失败不影响其他 */
          }
        }
        await load(true);
        ui.toast(`已恢复 ${removedItems.length} 本书到书架`, 'success');
      }
    }

    const parts: string[] = [];
    if (summary.imported) parts.push(`导入 ${summary.imported} 本`);
    if (summary.duplicates) parts.push(`跳过重复 ${summary.duplicates} 本`);
    if (summary.removedDuplicates) parts.push(`已移除书籍 ${summary.removedDuplicates} 本`);
    if (summary.failed) parts.push(`失败 ${summary.failed} 本`);
    const message = parts.join('，') || '没有可导入的文件';
    ui.toast(message, summary.failed ? 'error' : 'success');
    const firstWarning = summary.items.find((item) => item.warning)?.warning;
    if (firstWarning) ui.toast(firstWarning, 'info');
    return summary;
  }

  async function toggleFavorite(book: Book) {
    const value = !book.favorite;
    try {
      await setBookFavorite(book.id, value);
      updateLocal(book.id, { favorite: value });
    } catch (err) {
      ui.toast(`收藏失败：${messageOf(err)}`, 'error');
    }
  }

  async function setFavorite(book: Book, favorite: boolean) {
    try {
      await setBookFavorite(book.id, favorite);
      updateLocal(book.id, { favorite });
    } catch (err) {
      ui.toast(`收藏失败：${messageOf(err)}`, 'error');
    }
  }

  async function setStatus(book: Book, status: BookStatus) {
    try {
      await setBookStatus(book.id, status);
      updateLocal(book.id, { status });
    } catch (err) {
      ui.toast(`状态更新失败：${messageOf(err)}`, 'error');
    }
  }

  async function assignCategory(book: Book, categoryId: string | null) {
    try {
      await setBookCategory(book.id, categoryId);
      updateLocal(book.id, { categoryId });
      ui.toast('分类已更新', 'success');
    } catch (err) {
      ui.toast(`分类更新失败：${messageOf(err)}`, 'error');
    }
  }

  async function relocate(bookId: string, path: string, skipHash = false) {
    const result = await relocateBook(bookId, path, skipHash);
    updateLocal(bookId, result.book);
    return result;
  }

  async function remove(book: Book) {
    // 从书架移除只打 removed_at，不删除副本、进度、标注、对话或笔记。
    await removeBookFromShelf(book.id);
    books.value = books.value.filter((item) => item.id !== book.id);
    if (ui.detailBookId === book.id) ui.closeDetail();
  }

  async function restore(book: Book) {
    const restored = await restoreBookToShelf(book.id);
    await load(true);
    return restored;
  }

  async function purge(book: Book) {
    const pending = await purgeBookRecord(book);
    books.value = books.value.filter((item) => item.id !== book.id);
    if (ui.detailBookId === book.id) ui.closeDetail();
    return pending;
  }

  async function createCategory(name: string): Promise<Category | null> {
    const trimmed = name.trim();
    if (!trimmed) {
      ui.toast('分类名称不能为空', 'error');
      return null;
    }
    if (categories.value.some((item) => item.name === trimmed)) {
      ui.toast('已存在同名分类', 'error');
      return null;
    }
    try {
      const sortOrder =
        categories.value.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1;
      const category = await addCategory(trimmed, sortOrder);
      categories.value.push(category);
      ui.toast('分类已创建', 'success');
      return category;
    } catch (err) {
      ui.toast(`创建失败：${messageOf(err)}`, 'error');
      return null;
    }
  }

  async function renameCategory(id: string, name: string) {
    try {
      await updateCategoryName(id, name);
      const target = categories.value.find((item) => item.id === id);
      if (target) target.name = name.trim();
      ui.toast('分类已重命名', 'success');
    } catch (err) {
      ui.toast(`重命名失败：${messageOf(err)}`, 'error');
    }
  }

  async function deleteCategory(id: string) {
    try {
      await removeCategory(id);
      categories.value = categories.value.filter((item) => item.id !== id);
      for (const book of books.value) {
        if (book.categoryId === id) book.categoryId = null;
      }
      ui.toast('分类已删除', 'success');
    } catch (err) {
      ui.toast(`删除失败：${messageOf(err)}`, 'error');
    }
  }

  async function setViewMode(mode: ViewMode) {
    viewMode.value = mode;
    await writeSetting('viewMode', mode);
  }

  /** 后台补齐旧记录的本地副本，不阻塞书架展示。 */
  async function backfillCopies() {
    try {
      await backfillBookCopies(books.value, (id, storagePath) => updateLocal(id, { storagePath }));
    } catch {
      /* 补建失败保持原文件引用，不打扰用户 */
    }
  }

  function updateLocal(id: string, patch: Partial<Book>) {
    const index = books.value.findIndex((item) => item.id === id);
    if (index >= 0) {
      books.value[index] = { ...books.value[index], ...patch };
    }
  }

  return {
    books,
    categories,
    loading,
    ready,
    error,
    search,
    filter,
    viewMode,
    filteredBooks,
    stats,
    recentBooks,
    init,
    load,
    refresh,
    importFiles,
    toggleFavorite,
    setFavorite,
    setStatus,
    assignCategory,
    relocate,
    remove,
    restore,
    purge,
    createCategory,
    renameCategory,
    deleteCategory,
    setViewMode,
    updateLocal,
  };
});
