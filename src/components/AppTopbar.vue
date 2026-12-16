<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { LayoutGrid, List, RefreshCw, Search } from 'lucide-vue-next';
import { useLibraryStore } from '@/stores/library';
import ImportButton from '@/components/ImportButton.vue';

const route = useRoute();
const library = useLibraryStore();

const title = computed(() => {
  if (route.name === 'category') {
    const id = String(route.params.id ?? '');
    return library.categories.find((item) => item.id === id)?.name ?? '分类';
  }
  return String(route.meta.title ?? '书架');
});
const showSearch = computed(() => !['settings', 'notes', 'download'].includes(String(route.name)));
const showViews = computed(() => ['library', 'recent', 'category'].includes(String(route.name)));
const showRefresh = computed(() => ['library', 'recent', 'category'].includes(String(route.name)));
</script>

<template>
  <header class="topbar">
    <h1 class="page-title">{{ title }}</h1>

    <div v-if="showSearch" class="search-box">
      <Search :size="16" />
      <input v-model="library.search" type="search" placeholder="搜索书名或作者" aria-label="搜索书名或作者" />
    </div>

    <div class="topbar-spacer"></div>

    <button
      v-if="showRefresh"
      class="icon-btn"
      type="button"
      aria-label="刷新书架"
      :disabled="library.loading"
      @click="library.refresh()"
    >
      <RefreshCw :size="17" :class="{ spinning: library.loading }" />
    </button>

    <div v-if="showViews" class="segmented">
      <button
        class="segmented-btn"
        :class="{ active: library.viewMode === 'grid' }"
        type="button"
        aria-label="网格视图"
        @click="library.setViewMode('grid')"
      >
        <LayoutGrid :size="16" />
      </button>
      <button
        class="segmented-btn"
        :class="{ active: library.viewMode === 'list' }"
        type="button"
        aria-label="列表视图"
        @click="library.setViewMode('list')"
      >
        <List :size="16" />
      </button>
    </div>

    <ImportButton compact />
  </header>
</template>
