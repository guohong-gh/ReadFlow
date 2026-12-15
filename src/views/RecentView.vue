<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Clock3 } from 'lucide-vue-next';
import type { ReadingProgress } from '@/types';
import { useLibraryStore } from '@/stores/library';
import { listReadingProgress } from '@/database/repositories/reading';
import EmptyState from '@/components/EmptyState.vue';
import HistoryRow from '@/components/HistoryRow.vue';

const library = useLibraryStore();
const router = useRouter();
const progressMap = ref<Record<string, ReadingProgress>>({});

onMounted(async () => {
  void library.init();
  try {
    const rows = await listReadingProgress();
    progressMap.value = Object.fromEntries(rows.map((row) => [row.bookId, row]));
  } catch {
    progressMap.value = {};
  }
});

const recent = computed(() =>
  library.books
    .filter((book) => book.lastOpenedAt)
    .slice()
    .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '')),
);
</script>

<template>
  <div class="view">
    <div v-if="recent.length" class="history-list">
      <HistoryRow
        v-for="book in recent"
        :key="book.id"
        :book="book"
        :progress="progressMap[book.id] ?? null"
      />
    </div>

    <EmptyState
      v-else
      title="还没有阅读记录"
      description="在书籍详情页点「开始阅读」，这里会按时间列出最近读过的书。"
      action-label="浏览书架"
      @action="router.push('/')"
    >
      <template #icon><Clock3 :size="40" /></template>
    </EmptyState>
  </div>
</template>