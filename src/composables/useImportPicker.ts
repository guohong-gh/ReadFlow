import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { open } from '@tauri-apps/plugin-dialog';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';

export function useImportPicker() {
  const library = useLibraryStore();
  const ui = useUiStore();
  const router = useRouter();
  const busy = ref(false);

  async function pickFiles() {
    if (busy.value) return;
    busy.value = true;
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        title: '导入电子书',
        filters: [{ name: '电子书', extensions: ['epub', 'pdf', 'txt', 'md', 'markdown'] }],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (!paths.length) return;
      await library.importFiles(paths);
      await router.push('/');
    } catch (err) {
      const message =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : String(err);
      ui.toast(`导入失败：${message}`, 'error');
    } finally {
      busy.value = false;
    }
  }

  return { busy, pickFiles };
}
