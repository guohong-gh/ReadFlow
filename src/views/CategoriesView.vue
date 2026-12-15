<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Folder, FolderOpen } from 'lucide-vue-next';
import { useLibraryStore } from '@/stores/library';
import EmptyState from '@/components/EmptyState.vue';
import BookGrid from '@/components/BookGrid.vue';
import BookList from '@/components/BookList.vue';

const library = useLibraryStore();
const route = useRoute();
const router = useRouter();

onMounted(() => {
  library.init();
});

const categoryId = computed(() => String(route.params.id));
const category = computed(() => library.categories.find((item) => item.id === categoryId.value) ?? null);
const books = computed(() => library.books.filter((book) => book.categoryId === categoryId.value));
</script>

<template>
  <div class="view">
    <div v-if="!library.ready" class="state-panel compact">
      <p>正在加载分类…</p>
    </div>

    <template v-else-if="category">
      <div class="view-head">
        <h2>
          <Folder :size="18" /> {{ category.name }}
        </h2>
        <p>{{ books.length }} 本书</p>
      </div>

      <EmptyState
        v-if="!books.length"
        title="这个分类还是空的"
        description="在书籍详情中把书移动到该分类，或先创建其他分类整理书架。"
        action-label="查看全部书籍"
        @action="router.push('/')"
      >
        <template #icon><FolderOpen :size="34" /></template>
      </EmptyState>

      <BookGrid v-else-if="library.viewMode === 'grid'" :books="books" />
      <BookList v-else :books="books" />
    </template>

    <EmptyState
      v-else
      title="分类不存在"
      description="它可能已被删除。"
      action-label="返回书架"
      @action="router.push('/')"
    >
      <template #icon><FolderOpen :size="34" /></template>
    </EmptyState>
  </div>
</template>
