<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { Eye, Link2, NotebookPen, PenLine, Save, Trash2 } from 'lucide-vue-next';
import type { Book, Note, NoteDraft, NoteSeed } from '@/types';
import BaseModal from '@/components/BaseModal.vue';
import { renderNoteMarkdown } from '@/services/markdownService';

const props = withDefaults(
  defineProps<{
    open: boolean;
    note?: Note | null;
    seed?: NoteSeed | null;
    books?: Book[];
    saving?: boolean;
  }>(),
  { note: null, seed: null, books: () => [], saving: false },
);

const emit = defineEmits<{
  close: [];
  save: [draft: NoteDraft];
  delete: [id: string];
}>();

const title = ref('');
const contentMd = ref('');
const bookId = ref<string | null>(null);
const bookTitle = ref<string | null>(null);
const chapterTitle = ref('');
const tab = ref<'edit' | 'preview'>('edit');
const previewHtml = ref('');
const previewBusy = ref(false);
const error = ref('');
const textareaEl = ref<HTMLTextAreaElement | null>(null);

const source = computed(() => props.note ?? null);
const linked = computed(() => Boolean(bookId.value && (props.note?.locator || props.seed?.locator)));
const linkedLabel = computed(() => {
  const book = bookTitle.value || '已移除的书';
  return chapterTitle.value ? `《${book}》 · ${chapterTitle.value}` : `《${book}》`;
});
const heading = computed(() => (source.value ? '编辑笔记' : '新建笔记'));
const canSave = computed(() => Boolean(title.value.trim() && contentMd.value.trim()) && !props.saving);

function resetForm() {
  const seed = props.seed ?? null;
  const note = props.note ?? null;
  title.value = note?.title ?? seed?.title ?? '';
  contentMd.value = note?.contentMd ?? seed?.contentMd ?? '';
  bookId.value = note?.bookId ?? seed?.bookId ?? null;
  bookTitle.value = note?.bookTitle ?? seed?.bookTitle ?? null;
  chapterTitle.value = note?.chapterTitle ?? seed?.chapterTitle ?? '';
  tab.value = 'edit';
  previewHtml.value = '';
  error.value = '';
  if (!note && !bookId.value && props.books.length === 1) {
    bookId.value = props.books[0].id;
    bookTitle.value = props.books[0].title;
  }
}

watch(
  () => [props.open, props.note?.id, props.seed],
  async ([open]) => {
    if (!open) return;
    resetForm();
    await nextTick();
    if (tab.value === 'edit') textareaEl.value?.focus();
  },
  { immediate: true },
);

function selectBook(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  bookId.value = value || null;
  const selected = props.books.find((book) => book.id === value);
  bookTitle.value = selected?.title ?? null;
  if (!value) {
    chapterTitle.value = '';
  }
}

async function showPreview() {
  tab.value = 'preview';
  previewBusy.value = true;
  try {
    previewHtml.value = await renderNoteMarkdown(contentMd.value);
  } catch {
    previewHtml.value = '<p>预览生成失败，请切换到编辑重试。</p>';
  } finally {
    previewBusy.value = false;
  }
}

function showEdit() {
  tab.value = 'edit';
  void nextTick(() => textareaEl.value?.focus());
}

function submit() {
  error.value = '';
  const nextTitle = title.value.trim();
  const nextContent = contentMd.value;
  if (!nextTitle) {
    error.value = '请填写笔记标题';
    return;
  }
  if (!nextContent.trim()) {
    error.value = '笔记内容不能为空';
    return;
  }
  emit('save', {
    bookId: bookId.value,
    bookTitle: bookTitle.value,
    title: nextTitle,
    contentMd: nextContent,
    annotationId: props.note?.annotationId ?? props.seed?.annotationId ?? null,
    locator: props.note?.locator ?? props.seed?.locator ?? null,
    chapterTitle: chapterTitle.value.trim() || null,
  });
}

function handleTextareaKey(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (canSave.value) submit();
  }
}
</script>

<template>
  <BaseModal :open="open" :title="heading" width="760px" @close="emit('close')">
    <div class="note-editor">
      <div v-if="linked" class="note-link-banner">
        <Link2 :size="15" />
        <div>
          <strong>已关联原文</strong>
          <p>{{ linkedLabel }} · 保存后可跳回这段文字</p>
        </div>
      </div>

      <div class="note-editor-row">
        <label class="note-field">
          <span>标题</span>
          <input v-model="title" maxlength="120" class="settings-input" placeholder="这条笔记讲什么？" />
        </label>
        <label class="note-field">
          <span>关联书籍</span>
          <select
            class="settings-input"
            :value="bookId ?? ''"
            :disabled="Boolean(source?.locator || seed?.locator)"
            @change="selectBook"
          >
            <option value="">不关联书籍</option>
            <option v-for="book in books" :key="book.id" :value="book.id">{{ book.title }}</option>
          </select>
        </label>
      </div>

      <div class="note-editor-row is-single">
        <label class="note-field">
          <span>章节 / 位置</span>
          <input v-model="chapterTitle" maxlength="160" class="settings-input" placeholder="可选，例如：第三章 未来的想象" />
        </label>
      </div>

      <div class="note-editor-tabs">
        <button class="note-tab" :class="{ active: tab === 'edit' }" type="button" @click="showEdit">
          <PenLine :size="14" /> 编辑
        </button>
        <button class="note-tab" :class="{ active: tab === 'preview' }" type="button" @click="showPreview">
          <Eye :size="14" /> 预览
        </button>
        <span class="note-tab-spacer"></span>
        <span class="note-count">{{ contentMd.length }} 字 · Ctrl+S 保存</span>
      </div>

      <textarea
        v-if="tab === 'edit'"
        ref="textareaEl"
        v-model="contentMd"
        class="note-textarea"
        spellcheck="false"
        placeholder="用 Markdown 记录理解、疑问或摘录。支持标题、列表、引用、代码块。"
        @keydown="handleTextareaKey"
      ></textarea>
      <div v-else class="note-preview-wrap">
        <div v-if="previewBusy" class="note-preview-empty">正在生成预览…</div>
        <div v-else class="note-preview markdown-content" v-html="previewHtml"></div>
      </div>

      <p v-if="error" class="note-editor-error">{{ error }}</p>
    </div>

    <template #footer>
      <button
        v-if="source"
        class="btn btn-ghost danger"
        type="button"
        :disabled="saving"
        @click="emit('delete', source.id)"
      >
        <Trash2 :size="14" /> 删除
      </button>
      <span class="modal-foot-spacer"></span>
      <button class="btn btn-ghost" type="button" :disabled="saving" @click="emit('close')">取消</button>
      <button class="btn btn-primary" type="button" :disabled="!canSave" @click="submit">
        <NotebookPen v-if="!saving" :size="15" />
        <Save v-else :size="15" class="spinning" />
        {{ saving ? '保存中…' : source ? '保存修改' : '保存笔记' }}
      </button>
    </template>
  </BaseModal>
</template>
