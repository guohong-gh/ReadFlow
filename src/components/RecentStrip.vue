<script setup lang="ts">
import type { Book } from '@/types';
import RecentItem from '@/components/RecentItem.vue';

defineProps<{ books: Book[] }>();
</script>

<template>
  <section class="recent-strip">
    <h2 class="section-title">继续阅读</h2>
    <div class="recent-items">
      <RecentItem v-for="book in books" :key="book.id" :book="book" />
    </div>
  </section>
</template>
