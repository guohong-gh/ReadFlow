<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { AlertTriangle, BookOpen, RefreshCw } from 'lucide-vue-next';
import { useLibraryStore } from '@/stores/library';
import { useImportPicker } from '@/composables/useImportPicker';
import EmptyState from '@/components/EmptyState.vue';
import RecentStrip from '@/components/RecentStrip.vue';
import BookGrid from '@/components/BookGrid.vue';
import BookList from '@/components/BookList.vue';
import type { LibraryFilter } from '@/stores/library';

const library = useLibraryStore();
const { pickFiles } = useImportPicker();

onMounted(() => {
  library.init();
});

const chips = computed(() => {
  const base = [
    { key: 'all' as LibraryFilter, label: '全部', count: library.stats.total },
    { key: 'unread' as LibraryFilter, label: '未读', count: library.stats.unread },
    { key: 'reading' as LibraryFilter, label: '在读', count: library.stats.reading },
    { key: 'finished' as LibraryFilter, label: '已读', count: library.stats.finished },
    { key: 'favorite' as LibraryFilter, label: '收藏', count: library.stats.favorite },
  ];
  if (library.stats.missing > 0) {
    base.push({ key: 'missing' as LibraryFilter, label: '只看缺失', count: library.stats.missing });
  }
  return base;
});

const isReallyEmpty = computed(() => !library.loading && library.books.length === 0);
</script>

<template>
  <div class="view">
    <div v-if="library.loading && !library.books.length" class="skeleton-grid">
      <div v-for="i in 10" :key="i" class="skeleton-card">
        <div class="skeleton-cover"></div>
        <div class="skeleton-line wide"></div>
        <div class="skeleton-line"></div>
      </div>
    </div>

    <div v-else-if="library.error" class="state-panel">
      <AlertTriangle :size="40" class="state-icon danger" />
      <h3>书架加载失败</h3>
      <p>{{ library.error }}</p>
      <button class="btn btn-primary" type="button" @click="library.load(true)">
        <RefreshCw :size="16" /> 重新加载
      </button>
    </div>

    <EmptyState
      v-else-if="isReallyEmpty"
      title="书架还是空的"
      description="支持 EPUB、PDF、TXT 与 Markdown，原文件不会被复制或修改。"
      action-label="导入第一本书"
      @action="pickFiles"
    >
      <template #icon><BookOpen :size="34" /></template>
    </EmptyState>

    <template v-else>
      <div v-if="library.stats.missing" class="alert alert-warning shelf-alert">
        <AlertTriangle :size="16" />
        <div>
          <strong>{{ library.stats.missing }} 本书的文件缺失</strong>
          <p>这些书仍保留进度与标注。你可以刷新检查或逐本重新定位。</p>
        </div>
        <button class="btn btn-ghost small" type="button" @click="library.refresh()">
          <RefreshCw :size="14" /> 重新检查
        </button>
      </div>

      <RecentStrip
        v-if="library.recentBooks.length && !library.search.trim() && library.filter === 'all'"
        :books="library.recentBooks"
      />

      <div class="shelf-toolbar">
        <div class="filter-chips">
          <button
            v-for="chip in chips"
            :key="chip.key"
            class="chip"
            :class="{ active: library.filter === chip.key }"
            type="button"
            @click="library.filter = chip.key"
          >
            {{ chip.label }}
            <span class="chip-count">{{ chip.count }}</span>
          </button>
        </div>
        <div class="shelf-count">共 {{ library.filteredBooks.length }} 本</div>
      </div>

      <div v-if="!library.filteredBooks.length" class="state-panel compact">
        <BookOpen :size="32" class="state-icon" />
        <h3>没有符合条件的书</h3>
        <p>调整筛选条件或清空搜索关键词。</p>
      </div>

      <BookGrid v-else-if="library.viewMode === 'grid'" :books="library.filteredBooks" />
      <BookList v-else :books="library.filteredBooks" />
    </template>
  </div>
</template>
