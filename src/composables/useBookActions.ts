import { open } from '@tauri-apps/plugin-dialog';
import type { Book } from '@/types';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import { FORMAT_LABEL } from '@/utils/format';

const FILTERS = [
  {
    name: '电子书',
    extensions: ['epub', 'pdf', 'txt', 'md', 'markdown'],
  },
];

function errorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code: unknown }).code);
  }
  return '';
}

function errorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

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
    const confirmed = await ui.askConfirm({
      title: '移除书架记录',
      message: `将移除《${book.title}》的书架记录，并删除该书的阅读进度、标注与阅读助手对话；笔记会保留。\n原始电子书文件不会被删除。`,
      confirmText: '移除记录',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await library.remove(book);
      ui.toast('已移除书架记录', 'success');
    } catch (err) {
      ui.toast(`移除失败：${errorMessage(err)}`, 'error');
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

  return { relocate, remove, toggleFinished, toggleFavorite };
}
