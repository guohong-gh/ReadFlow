<script setup lang="ts">
import { toRef } from 'vue';
import type { Book } from '@/types';
import { useCover } from '@/composables/useCover';
import { useUiStore } from '@/stores/ui';
import { FORMAT_LABEL, formatRelativeTime } from '@/utils/format';

const props = defineProps<{ book: Book }>();
const ui = useUiStore();
const cover = useCover(toRef(props, 'book'));
</script>

<template>
  <button class="recent-item" type="button" @click="ui.openDetail(book.id)">
    <div class="recent-cover">
      <img v-if="cover" :src="cover" :alt="book.title" />
      <span v-else>{{ FORMAT_LABEL[book.format] }}</span>
    </div>
    <div class="recent-info">
      <span class="recent-title">{{ book.title }}</span>
      <span class="recent-time">{{ formatRelativeTime(book.lastOpenedAt) }}</span>
    </div>
  </button>
</template>
