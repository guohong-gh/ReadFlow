<script setup lang="ts">
import type { Book } from '@/types';
import BookListRow from '@/components/BookListRow.vue';

defineProps<{ books: Book[] }>();
</script>

<template>
  <div class="book-list">
    <div class="book-list-head">
      <span></span>
      <span>书籍</span>
      <span>格式</span>
      <span>状态</span>
      <span>大小</span>
      <span>添加日期</span>
      <span></span>
    </div>
    <BookListRow v-for="book in books" :key="book.id" :book="book" />
  </div>
</template>
