<script setup lang="ts">
import { computed, toRef } from 'vue';
import { AlertTriangle } from 'lucide-vue-next';
import type { Book, ReadingProgress } from '@/types';
import { useCover } from '@/composables/useCover';
import { useUiStore } from '@/stores/ui';
import { FORMAT_LABEL, formatRelativeTime } from '@/utils/format';

const props = defineProps<{ book: Book; progress: ReadingProgress | null }>();
const ui = useUiStore();
const cover = useCover(toRef(props, 'book'));

const percent = computed(() => Math.round((props.progress?.percent ?? 0) * 100));
const chapter = computed(() => {
  const value = props.progress?.chapterTitle?.trim() || '';
  return value === props.book.title.trim() ? '' : value;
});
</script>

<template>
  <article
    class="history-row"
    tabindex="0"
    @click="ui.openDetail(book.id)"
    @keydown.enter="ui.openDetail(book.id)"
  >
    <div class="history-cover">
      <img v-if="cover" :src="cover" :alt="book.title" />
      <span v-else class="history-cover-ph">{{ FORMAT_LABEL[book.format] }}</span>
    </div>

    <div class="history-main">
      <div class="history-title-line">
        <h3 class="history-title">{{ book.title }}</h3>
        <span v-if="book.missing" class="missing-inline" title="文件缺失">
          <AlertTriangle :size="12" /> 缺失
        </span>
      </div>
      <p class="history-sub">
        {{ book.author || '未知作者' }}<template v-if="chapter"> · {{ chapter }}</template>
      </p>
      <div v-if="percent > 0" class="history-bar" aria-hidden="true">
        <span :style="{ width: `${percent}%` }"></span>
      </div>
    </div>

    <div class="history-side">
      <span class="history-time">{{ formatRelativeTime(book.lastOpenedAt) }}</span>
      <span v-if="percent > 0" class="history-pct">{{ percent }}%</span>
    </div>
  </article>
</template>