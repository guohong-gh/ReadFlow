<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-vue-next';
import type { Note, NoteDraft } from '@/types';
import EmptyState from '@/components/EmptyState.vue';
import NoteEditorModal from '@/components/NoteEditorModal.vue';
import { createNote, deleteNote, listNotes, updateNote } from '@/database/repositories/notes';
import { noteExcerpt } from '@/services/markdownService';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';

const router = useRouter();
const library = useLibraryStore();
const ui = useUiStore();

const notes = ref<Note[]>([]);
const loading = ref(true);
const error = ref('');
const search = ref('');
const bookFilter = ref('');
const editorOpen = ref(false);
const editing = ref<Note | null>(null);
const saving = ref(false);

const unlinkedCount = computed(() => notes.value.filter((note) => !note.bookId).length);
const filtered = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  return notes.value.filter((note) => {
    if (bookFilter.value === '__none__' && note.bookId) return false;
    if (bookFilter.value && bookFilter.value !== '__none__' && note.bookId !== bookFilter.value) return false;
    if (!keyword) return true;
    return [note.title, note.contentMd, note.bookTitle, note.chapterTitle]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword));
  });
});

async function load() {
  loading.value = true;
  error.value = '';
  try {
    await library.init();
    notes.value = await listNotes();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function openCreate() {
  editing.value = null;
  editorOpen.value = true;
}

function openEdit(note: Note) {
  editing.value = note;
  editorOpen.value = true;
}

function closeEditor() {
  if (saving.value) return;
  editorOpen.value = false;
  editing.value = null;
}

async function save(draft: NoteDraft) {
  saving.value = true;
  try {
    if (editing.value) {
      await updateNote(editing.value.id, draft);
      ui.toast('笔记已更新', 'success');
    } else {
      await createNote(draft);
      ui.toast('笔记已保存', 'success');
    }
    editorOpen.value = false;
    editing.value = null;
    notes.value = await listNotes();
  } catch (err) {
    ui.toast(`笔记保存失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    saving.value = false;
  }
}

async function remove(note: Note) {
  const ok = await ui.askConfirm({
    title: '删除笔记',
    message: `删除「${note.title}」？笔记内容会从本地数据库移除，原文和标注不受影响。`,
    confirmText: '删除笔记',
    danger: true,
  });
  if (!ok) return;
  try {
    await deleteNote(note.id);
    notes.value = notes.value.filter((item) => item.id !== note.id);
    editorOpen.value = false;
    editing.value = null;
    ui.toast('笔记已删除');
  } catch (err) {
    ui.toast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

async function removeById(id: string) {
  const note = notes.value.find((item) => item.id === id);
  if (note) await remove(note);
}

function jump(note: Note) {
  if (!note.bookId) {
    ui.toast(note.bookTitle ? `《${note.bookTitle}》已从书架移除，笔记仍保留` : '这条笔记没有关联书籍');
    return;
  }
  if (!note.locator) {
    ui.toast('这条笔记没有记录原文位置，无法跳回');
    return;
  }
  void router.push({ name: 'reader', params: { bookId: note.bookId }, query: { note: note.id } });
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function clearSearch() {
  search.value = '';
}
</script>

<template>
  <div class="view notes-view">
    <div class="notes-toolbar">
      <div class="notes-search">
        <Search :size="15" />
        <input v-model="search" type="search" placeholder="搜索标题、正文、书名或章节" aria-label="搜索笔记" />
        <button v-if="search" class="icon-btn tiny" type="button" aria-label="清空搜索" @click="clearSearch">
          <X :size="13" />
        </button>
      </div>
      <select v-model="bookFilter" class="settings-input notes-book-filter" aria-label="按书筛选">
        <option value="">全部书籍</option>
        <option v-for="book in library.books" :key="book.id" :value="book.id">{{ book.title }}</option>
        <option v-if="unlinkedCount" value="__none__">未关联书籍（{{ unlinkedCount }}）</option>
      </select>
      <button class="btn btn-primary" type="button" @click="openCreate">
        <Plus :size="15" /> 新建笔记
      </button>
    </div>

    <div v-if="loading" class="notes-loading">
      <div v-for="i in 4" :key="i" class="note-skeleton">
        <div class="skeleton-line wide"></div>
        <div class="skeleton-line"></div>
        <div class="skeleton-line short"></div>
      </div>
    </div>

    <div v-else-if="error" class="state-panel">
      <AlertTriangle :size="36" class="state-icon danger" />
      <h3>笔记加载失败</h3>
      <p>{{ error }}</p>
      <button class="btn btn-primary" type="button" @click="load">重新加载</button>
    </div>

    <EmptyState
      v-else-if="!notes.length"
      title="还没有阅读笔记"
      description="阅读时选中文字保存摘录，也可以从阅读助手保存回答。笔记会关联书名与章节。"
      action-label="写第一条笔记"
      @action="openCreate"
    >
      <template #icon><NotebookPen :size="34" /></template>
    </EmptyState>

    <div v-else-if="!filtered.length" class="state-panel notes-filter-empty">
      <Search :size="34" class="state-icon" />
      <h3>没有匹配的笔记</h3>
      <p>换个关键词，或切回「全部书籍」。</p>
      <button class="btn btn-ghost" type="button" @click="search = ''; bookFilter = ''">清除筛选</button>
    </div>

    <div v-else class="notes-list">
      <article v-for="note in filtered" :key="note.id" class="note-card">
        <header class="note-card-head">
          <div class="note-card-title-wrap">
            <h3 class="note-card-title">{{ note.title }}</h3>
            <div class="note-card-meta">
              <span v-if="note.bookTitle" class="note-book-chip">
                <BookOpen :size="12" />
                {{ note.bookTitle }}
              </span>
              <span v-if="note.chapterTitle" class="note-chapter">{{ note.chapterTitle }}</span>
              <span v-if="!note.bookId && note.bookTitle" class="note-missing">书已移除</span>
            </div>
          </div>
          <div class="note-card-actions">
            <button
              class="icon-btn tiny"
              type="button"
              aria-label="跳回原文"
              title="跳回原文"
              :disabled="!note.bookId || !note.locator"
              @click="jump(note)"
            >
              <ArrowUpRight :size="15" />
            </button>
            <button class="icon-btn tiny" type="button" aria-label="编辑笔记" title="编辑" @click="openEdit(note)">
              <Pencil :size="15" />
            </button>
            <button class="icon-btn tiny danger" type="button" aria-label="删除笔记" title="删除" @click="remove(note)">
              <Trash2 :size="15" />
            </button>
          </div>
        </header>
        <p class="note-card-excerpt">{{ noteExcerpt(note.contentMd, 220) || '空白笔记' }}</p>
        <footer class="note-card-foot">
          <span>更新于 {{ formatDate(note.updatedAt) }}</span>
          <button v-if="note.bookId && note.locator" class="note-jump-link" type="button" @click="jump(note)">
            回到原文 <ArrowUpRight :size="12" />
          </button>
          <span v-else-if="note.locator" class="note-card-hint">原书已移除，位置不可用</span>
          <span v-else class="note-card-hint">未记录原文位置</span>
        </footer>
      </article>
    </div>

    <NoteEditorModal
      :open="editorOpen"
      :note="editing"
      :books="library.books"
      :saving="saving"
      @close="closeEditor"
      @save="save"
      @delete="removeById"
    />
  </div>
</template>
