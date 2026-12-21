import { open } from '@tauri-apps/plugin-dialog';
import type { Book } from '@/types';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import { getBookDeletionImpact } from '@/database/repositories/books';
import { errorCode, errorMessage } from '@/utils/error';
import { FORMAT_LABEL, formatFileSize } from '@/utils/format';

const FILTERS = [
  {
    name: '电子书',
    extensions: ['epub', 'pdf', 'txt', 'md', 'markdown'],
  },
];

export function useBookActions() {
  const library = useLibraryStore();
  const ui = useUiStore();

  async function relocate(book: Book) {
    const selected = await open({
      multiple: false,
      directory: false,
      title: `重新定位《${book.title}》`,
      filters: FILTERS,
    });
    if (!selected || Array.isArray(selected)) return;

    try {
      await library.relocate(book.id, selected);
      ui.toast('已重新定位书籍文件', 'success');
    } catch (err) {
      if (errorCode(err) === 'HASH_MISMATCH') {
        const confirmed = await ui.askConfirm({
          title: '文件内容不一致',
          message: `所选文件与《${book.title}》记录的 ${FORMAT_LABEL[book.format]} 内容不一致。若确认这是正确的文件，仍可建立关联；原书进度与标注将按新文件位置尝试恢复。`,
          confirmText: '仍然关联',
          danger: true,
        });
        if (!confirmed) return;
        try {
          await library.relocate(book.id, selected, true);
          ui.toast('已按新文件重新关联', 'success');
        } catch (inner) {
          ui.toast(`重新定位失败：${errorMessage(inner)}`, 'error');
        }
        return;
      }
      ui.toast(`重新定位失败：${errorMessage(err)}`, 'error');
    }
  }

  async function remove(book: Book) {
    try {
      await library.remove(book);
      ui.toast(`《${book.title}》已从书架移除，阅读成果已保留`, 'success', {
        actionLabel: '撤销',
        action: async () => {
          try {
            await library.restore(book);
            ui.toast(`已恢复《${book.title}》到书架`, 'success');
          } catch (err) {
            ui.toast(`撤销失败：${errorMessage(err)}`, 'error');
          }
        },
      });
    } catch (err) {
      ui.toast(`从书架移除失败：${errorMessage(err)}`, 'error');
    }
  }

  async function purge(book: Book) {
    let impact = { annotations: 0, conversations: 0, notes: 0 };
    try {
      impact = await getBookDeletionImpact(book.id);
    } catch {
      /* 计数失败时仍展示基础后果 */
    }
    const copySize = book.storagePath ? `本地副本（${formatFileSize(book.fileSize)}）` : '无本地副本';
    const confirmed = await ui.askConfirm({
      title: `彻底删除《${book.title}》`,
      message: `将永久删除：\n· ${copySize}与封面缓存\n· 阅读进度\n· ${impact.annotations} 条标注/书签\n· ${impact.conversations} 条 AI 对话\n\n将保留 ${impact.notes} 条笔记（原书删除后仍可查阅，但无法回到原文）。\n原始导入文件不会被删除。\n\n彻底删除后无法通过 ReadFlow 撤销。`,
      confirmText: '彻底删除',
      danger: true,
    });
    if (!confirmed) return;
    try {
      const pending = await library.purge(book);
      if (pending.lastError) {
        ui.toast(`书籍记录已删除，但残留文件清理失败：${pending.lastError}`, 'error');
      } else {
        ui.toast(`已彻底删除《${book.title}》`, 'success');
      }
    } catch (err) {
      ui.toast(`彻底删除失败：${errorMessage(err)}`, 'error');
    }
  }

  async function toggleFinished(book: Book) {
    const status = book.status === 'finished' ? 'unread' : 'finished';
    await library.setStatus(book, status);
    ui.toast(status === 'finished' ? '已标记为已读完' : '已标记为未读', 'success');
  }

  async function toggleFavorite(book: Book) {
    await library.toggleFavorite(book);
  }

  return { relocate, remove, purge, toggleFinished, toggleFavorite };
}
