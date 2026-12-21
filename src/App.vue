<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { Upload } from 'lucide-vue-next';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import {
  getLibraryInfo,
  resumeLibraryMigration,
  rollbackLibraryMigration,
} from '@/services/libraryLocationService';
import { errorMessage } from '@/utils/error';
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

function migrationProgressText(log: NonNullable<Awaited<ReturnType<typeof getLibraryInfo>>['migration']>): string {
  const items = log.items;
  const done = items.filter((item) =>
    ['committed', 'adopted', 'conflict', 'oldDeleted'].includes(item.state),
  ).length;
  return `${done}/${items.length}`;
}

async function handlePendingMigration() {
  try {
    const info = await getLibraryInfo();
    const log = info.migration;
    if (!log) return;
    if (log.state === 'running') {
      const proceed = await ui.askConfirm({
        title: '书库迁移未完成',
        message: `上次迁移到新书库尚未完成（${migrationProgressText(log)}）。继续会从断点补齐未完成项，不删除旧副本；如旧副本缺失或磁盘不足会停止并给出说明。`,
        confirmText: '继续完成',
        cancelText: '稍后决定',
      });
      if (proceed) {
        try {
          const summary = await resumeLibraryMigration();
          ui.toast(
            summary.state === 'completed_pending_cleanup'
              ? '迁移已完成，旧副本保留 7 天'
              : `迁移尚未完成：失败 ${summary.failed}，冲突 ${summary.conflicts}`,
            summary.state === 'completed_pending_cleanup' ? 'success' : 'error',
          );
          await library.refresh();
        } catch (err) {
          ui.toast(`继续迁移失败：${errorMessage(err)}`, 'error');
        }
        return;
      }
      const rollback = await ui.askConfirm({
        title: '是否回滚迁移',
        message:
          '回滚会恢复迁移前的书籍路径并清理本次迁移生成的新副本；若旧副本缺失会拒绝自动恢复并列出缺失文件。取消可前往设置查看详情。',
        confirmText: '回滚迁移',
        cancelText: '查看详情',
        danger: true,
      });
      if (rollback) {
        try {
          await rollbackLibraryMigration();
          ui.toast('已回滚到迁移前的书库位置', 'success');
          await library.refresh();
        } catch (err) {
          ui.toast(`回滚失败：${errorMessage(err)}`, 'error');
        }
      } else {
        void router.push('/settings');
      }
      return;
    }
    if (log.state === 'rollback_required') {
      const rollback = await ui.askConfirm({
        title: '书库迁移异常',
        message: '上次迁移未能安全完成，需要回滚或人工处理。是否立即回滚迁移？',
        confirmText: '回滚迁移',
        cancelText: '查看详情',
        danger: true,
      });
      if (rollback) {
        try {
          await rollbackLibraryMigration();
          ui.toast('已回滚到迁移前的书库位置', 'success');
          await library.refresh();
        } catch (err) {
          ui.toast(`回滚失败：${errorMessage(err)}`, 'error');
        }
      } else {
        void router.push('/settings');
      }
    }
  } catch {
    /* 迁移状态检查失败不影响正常使用 */
  }
}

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
  await handlePendingMigration();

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
