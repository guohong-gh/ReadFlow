<script setup lang="ts">
import { Bookmark, MessageSquareText, NotebookPen, StickyNote, Trash2, X } from 'lucide-vue-next';
import type { Annotation } from '@/types';

const props = defineProps<{ annotations: Annotation[] }>();
const emit = defineEmits<{
  close: [];
  jump: [annotation: Annotation];
  edit: [annotation: Annotation];
  delete: [annotation: Annotation];
  saveNote: [annotation: Annotation];
}>();

function colorClass(annotation: Annotation): string {
  if (annotation.type === 'bookmark') return 'is-bookmark';
  return annotation.color ? `is-${annotation.color}` : 'is-yellow';
}

function typeLabel(annotation: Annotation): string {
  if (annotation.type === 'bookmark') return '书签';
  if (annotation.type === 'note') return '批注';
  return '高亮';
}

function dateLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function jump(annotation: Annotation) {
  emit('jump', annotation);
}
</script>

<template>
  <aside class="reader-toc-panel reader-notes-panel" aria-label="标注">
    <header class="reader-panel-head">
      <h2>标注 <span class="reader-panel-count">{{ props.annotations.length }}</span></h2>
      <button class="reader-icon-btn small" type="button" aria-label="关闭标注" @click="emit('close')">
        <X :size="17" />
      </button>
    </header>
    <div class="reader-notes-list">
      <article
        v-for="annotation in props.annotations"
        :key="annotation.id"
        class="reader-annotation"
      >
        <button class="reader-annotation-main" type="button" @click="jump(annotation)">
          <span class="reader-annotation-mark" :class="colorClass(annotation)">
            <Bookmark v-if="annotation.type === 'bookmark'" :size="13" />
            <MessageSquareText v-else-if="annotation.type === 'note'" :size="13" />
            <span v-else class="reader-annotation-dot"></span>
          </span>
          <span class="reader-annotation-body">
            <span v-if="annotation.quoteText" class="reader-annotation-quote">{{ annotation.quoteText }}</span>
            <span v-else class="reader-annotation-title">
              {{ annotation.type === 'bookmark' ? '书签' : '批注' }} · {{ annotation.chapterTitle || '当前位置' }}
            </span>
            <span v-if="annotation.noteText" class="reader-annotation-note">{{ annotation.noteText }}</span>
            <span class="reader-annotation-meta">
              {{ typeLabel(annotation) }}
              <template v-if="annotation.chapterTitle"> · {{ annotation.chapterTitle }}</template>
              <template v-if="dateLabel(annotation.createdAt)"> · {{ dateLabel(annotation.createdAt) }}</template>
            </span>
          </span>
        </button>
        <div class="reader-annotation-actions">
          <button
            v-if="annotation.type !== 'bookmark'"
            class="reader-icon-btn small"
            type="button"
            aria-label="存为笔记"
            title="存为笔记"
            @click="emit('saveNote', annotation)"
          >
            <NotebookPen :size="15" />
          </button>
          <button
            class="reader-icon-btn small"
            type="button"
            aria-label="编辑批注"
            title="编辑批注"
            @click="emit('edit', annotation)"
          >
            <StickyNote :size="15" />
          </button>
          <button
            class="reader-icon-btn small"
            type="button"
            aria-label="删除标注"
            title="删除标注"
            @click="emit('delete', annotation)"
          >
            <Trash2 :size="15" />
          </button>
        </div>
      </article>
      <p v-if="!props.annotations.length" class="reader-panel-empty">
        还没有标注。选中正文后可高亮，或点击顶栏书签保存当前位置。
      </p>
    </div>
  </aside>
</template>
