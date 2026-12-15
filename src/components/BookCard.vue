<script setup lang="ts">
import { computed, toRef } from 'vue';
import { AlertTriangle, Star } from 'lucide-vue-next';
import type { Book } from '@/types';
import { useCover } from '@/composables/useCover';
import { useUiStore } from '@/stores/ui';
import { useLibraryStore } from '@/stores/library';
import { FORMAT_LABEL, STATUS_LABEL } from '@/utils/format';
import BookActionsMenu from '@/components/BookActionsMenu.vue';

const props = defineProps<{ book: Book }>();
const ui = useUiStore();
const library = useLibraryStore();
const cover = useCover(toRef(props, 'book'));

const statusClass = computed(() => `status-${props.book.status}`);

async function toggleFavorite(event: MouseEvent) {
  event.stopPropagation();
  await library.toggleFavorite(props.book);
}
</script>

<template>
  <article class="book-card" tabindex="0" @click="ui.openDetail(book.id)" @keydown.enter="ui.openDetail(book.id)">
    <div class="cover-wrap">
      <img v-if="cover" class="cover-img" :src="cover" :alt="book.title" />
      <div v-else class="cover-placeholder">
        <span class="ph-format">{{ FORMAT_LABEL[book.format] }}</span>
        <span class="ph-title">{{ book.title }}</span>
        <span class="ph-author">{{ book.author || '未知作者' }}</span>
      </div>

      <span v-if="book.missing" class="missing-badge" title="文件缺失">
        <AlertTriangle :size="12" /> 文件缺失
      </span>

      <button
        class="icon-btn favorite-btn"
        :class="{ active: book.favorite }"
        type="button"
        :aria-label="book.favorite ? '取消收藏' : '加入收藏'"
        @click="toggleFavorite"
      >
        <Star :size="14" :fill="book.favorite ? 'currentColor' : 'none'" />
      </button>

      <BookActionsMenu :book="book" />
    </div>

    <div class="book-meta">
      <h3 class="book-title" :title="book.title">{{ book.title }}</h3>
      <p class="book-author">{{ book.author || '未知作者' }}</p>
      <div class="book-tags">
        <span class="status-dot" :class="statusClass"></span>
        <span class="status-text">{{ STATUS_LABEL[book.status] }}</span>
        <span class="dot-sep">·</span>
        <span class="format-text">{{ FORMAT_LABEL[book.format] }}</span>
      </div>
    </div>
  </article>
</template>
