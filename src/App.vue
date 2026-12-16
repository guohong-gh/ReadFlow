<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { Upload } from 'lucide-vue-next';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import AppSidebar from '@/components/AppSidebar.vue';
import AppTopbar from '@/components/AppTopbar.vue';
import BookDetailDrawer from '@/components/BookDetailDrawer.vue';
import ToastHost from '@/components/ToastHost.vue';
import ConfirmHost from '@/components/ConfirmHost.vue';

const library = useLibraryStore();
const ui = useUiStore();
const router = useRouter();
const route = useRoute();
const immersive = computed(() => route.meta.immersive === true);

const dragging = ref(false);
let unlisten: UnlistenFn | null = null;

const IMPORTABLE = ['epub', 'pdf', 'txt', 'md', 'markdown'];

function importable(paths: string[]): string[] {
  return paths.filter((path) => {
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    return IMPORTABLE.includes(ext);
  });
}

onMounted(async () => {
  await ui.initTheme();
  await library.init();

  try {
    unlisten = await getCurrentWebview().onDragDropEvent(async (event) => {
      if (immersive.value) return;
      if (event.payload.type === 'enter' || event.payload.type === 'over') {
        dragging.value = true;
        return;
      }
      if (event.payload.type === 'leave') {
        dragging.value = false;
        return;
      }
      if (event.payload.type === 'drop') {
        dragging.value = false;
        const paths = importable(event.payload.paths ?? []);
        if (!paths.length) {
          ui.toast('请拖入 EPUB、PDF、TXT 或 Markdown 文件', 'error');
          return;
        }
        await library.importFiles(paths);
        await router.push('/');
      }
    });
  } catch (err) {
    console.warn('拖拽导入不可用', err);
  }
});

onBeforeUnmount(() => {
  unlisten?.();
});
</script>

<template>
  <div :class="immersive ? 'app-reader' : 'app-shell'">
    <template v-if="!immersive">
      <AppSidebar />
      <main class="main-area">
        <AppTopbar />
        <div class="content">
          <RouterView />
        </div>
      </main>
    </template>
    <RouterView v-else :key="String(route.params.bookId ?? route.name ?? '')" />

    <BookDetailDrawer v-if="!immersive" />
    <ToastHost />
    <ConfirmHost />

    <Transition name="fade">
      <div v-if="dragging && !immersive" class="drop-overlay">
        <div class="drop-card">
          <Upload :size="34" />
          <h2>松开以导入书籍</h2>
          <p>支持 EPUB、PDF、TXT、Markdown；原始文件不会被移动或修改。</p>
        </div>
      </div>
    </Transition>
  </div>
</template>
