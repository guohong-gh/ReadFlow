import { ref, watch, type Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { Book } from '@/types';

const cache = new Map<string, Promise<string | null>>();

function loadCover(path: string): Promise<string | null> {
  let pending = cache.get(path);
  if (!pending) {
    pending = invoke<string>('cover_read', { path }).catch(() => null);
    cache.set(path, pending);
  }
  return pending;
}

export function useCover(book: Ref<Book | null>) {
  const url = ref<string | null>(null);

  watch(
    () => book.value?.coverPath ?? null,
    async (path) => {
      url.value = path ? await loadCover(path) : null;
    },
    { immediate: true },
  );

  return url;
}
