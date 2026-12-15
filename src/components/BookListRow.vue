<script setup lang="ts">
import { toRef } from 'vue';
import { AlertTriangle, Star } from 'lucide-vue-next';
import type { Book } from '@/types';
import { useCover } from '@/composables/useCover';
import { useUiStore } from '@/stores/ui';
import { useLibraryStore } from '@/stores/library';
import { FORMAT_LABEL, STATUS_LABEL, formatDate, formatFileSize } from '@/utils/format';
import BookActionsMenu from '@/components/BookActionsMenu.vue';

const props = defineProps<{ book: Book }>();
const ui = useUiStore();
const library = useLibraryStore();
const cover = useCover(toRef(props, 'book'));

async function toggleFavorite(event: MouseEvent) {
  event.stopPropagation();
  await library.toggleFavorite(props.book);
}
</script>

<template>
  <article class="book-row" tabindex="0" @click="ui.openDetail(book.id)" @keydown.enter="ui.openDetail(book.id)">
    <div class="row-cover">
      <img v-if="cover" :src="cover" :alt="book.title" />
      <span v-else class="row-cover-ph">{{ FORMAT_LABEL[book.format] }}</span>
    </div>

    <div class="row-main">
      <div class="row-title-line">
        <h3 class="row-title">{{ book.title }}</h3>
        <span v-if="book.missing" class="missing-inline" title="文件缺失">
          <AlertTriangle :size="12" /> 缺失
        </span>
      </div>
      <p class="row-author">{{ book.author || '未知作者' }}</p>
    </div>

    <span class="row-format">{{ FORMAT_LABEL[book.format] }}</span>
    <span class="row-status" :class="`status-${book.status}`">{{ STATUS_LABEL[book.status] }}</span>
    <span class="row-size">{{ formatFileSize(book.fileSize) }}</span>
    <span class="row-date">{{ formatDate(book.addedAt) }}</span>

    <div class="row-actions">
      <button
        class="icon-btn row-favorite"
        :class="{ active: book.favorite }"
        type="button"
        :aria-label="book.favorite ? '取消收藏' : '加入收藏'"
        @click="toggleFavorite"
      >
        <Star :size="16" :fill="book.favorite ? 'currentColor' : 'none'" />
      </button>
      <BookActionsMenu :book="book" />
    </div>
  </article>
</template>
