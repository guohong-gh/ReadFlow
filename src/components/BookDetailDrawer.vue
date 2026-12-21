<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import {
  AlertTriangle,
  BookOpen,
  Copy,
  FolderOpen,
  MapPin,
  Star,
  Trash2,
  X,
} from 'lucide-vue-next';
import type { BookStatus } from '@/types';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import { useCover } from '@/composables/useCover';
import { useBookActions } from '@/composables/useBookActions';
import { FORMAT_LABEL, formatDate, formatFileSize } from '@/utils/format';
import { resolveBookLocation } from '@/utils/bookLocation';

const library = useLibraryStore();
const ui = useUiStore();
const actions = useBookActions();
const router = useRouter();

const book = computed(() => library.books.find((item) => item.id === ui.detailBookId) ?? null);
const cover = useCover(book);
/** 统一成单一用户概念“书籍存储位置”：有副本用副本，否则退回导入来源。 */
const location = computed(() =>
  book.value ? resolveBookLocation(book.value) : null,
);

const statusOptions: Array<{ value: BookStatus; label: string }> = [
  { value: 'unread', label: '未读' },
  { value: 'reading', label: '在读' },
  { value: 'finished', label: '已读完' },
];

watch(
  () => ui.detailBookId,
  (value) => {
    document.body.classList.toggle('drawer-open', Boolean(value));
  },
);

function close() {
  ui.closeDetail();
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && ui.detailBookId) close();
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  document.body.classList.remove('drawer-open');
});

async function changeStatus(event: Event) {
  if (!book.value) return;
  await library.setStatus(book.value, (event.target as HTMLSelectElement).value as BookStatus);
}

async function changeCategory(event: Event) {
  if (!book.value) return;
  const value = (event.target as HTMLSelectElement).value;
  await library.assignCategory(book.value, value || null);
}

async function toggleFavorite() {
  if (!book.value) return;
  await library.toggleFavorite(book.value);
}

async function copyPath() {
  const path = location.value?.path;
  if (!path) return;
  try {
    await navigator.clipboard.writeText(path);
    ui.toast('存储位置已复制', 'success');
  } catch {
    ui.toast('复制失败，请手动选择路径', 'error');
  }
}

async function reveal() {
  const path = location.value?.path;
  if (!path) return;
  try {
    await revealItemInDir(path);
  } catch {
    ui.toast('无法打开所在文件夹', 'error');
  }
}

function startReading() {
  const current = book.value;
  if (!current || current.missing) return;
  const id = current.id;
  close();
  void router.push(`/read/${id}`);
}
</script>

<template>
  <Teleport to="body">
    <Transition name="drawer">
      <div v-if="book" class="drawer-overlay" @mousedown.self="close">
        <aside class="detail-drawer" aria-label="书籍详情" @mousedown.stop>
          <header class="drawer-head">
            <h2>书籍详情</h2>
            <div class="drawer-head-actions">
              <button class="icon-btn" type="button" aria-label="关闭详情" @click="close">
                <X :size="18" />
              </button>
            </div>
          </header>

          <div class="drawer-body">
            <div v-if="book.missing" class="alert alert-warning">
              <AlertTriangle :size="16" />
              <div>
                <strong>文件缺失</strong>
                <p>{{ book.missingReason || '原始导入文件已被移动或删除' }}，阅读位置与标注仍保留。</p>
              </div>
              <button class="btn btn-ghost small" type="button" @click="actions.relocate(book)">
                <MapPin :size="14" /> 重新定位
              </button>
            </div>

            <div class="detail-hero">
              <div class="detail-cover">
                <img v-if="cover" :src="cover" :alt="book.title" />
                <div v-else class="cover-placeholder">
                  <span class="ph-format">{{ FORMAT_LABEL[book.format] }}</span>
                  <span class="ph-title">{{ book.title }}</span>
                  <span class="ph-author">{{ book.author || '未知作者' }}</span>
                </div>
              </div>
              <div class="detail-heading">
                <h2 class="detail-title">{{ book.title }}</h2>
                <p class="detail-author">{{ book.author || '未知作者' }}</p>
                <button class="btn btn-ghost small" type="button" @click="toggleFavorite">
                  <Star :size="14" :fill="book.favorite ? 'currentColor' : 'none'" />
                  {{ book.favorite ? '已收藏' : '收藏' }}
                </button>
                <button
                  class="btn btn-primary detail-read-btn"
                  type="button"
                  :disabled="book.missing"
                  @click="startReading"
                >
                  <BookOpen :size="15" />
                  {{ book.missing ? '文件缺失，无法阅读' : '开始阅读' }}
                </button>
              </div>
            </div>

            <section class="detail-section">
              <h3>归类</h3>
              <div class="field-row">
                <label class="field-label" for="detail-status">状态</label>
                <select id="detail-status" class="select" :value="book.status" @change="changeStatus">
                  <option v-for="option in statusOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </div>
              <div class="field-row">
                <label class="field-label" for="detail-category">分类</label>
                <select id="detail-category" class="select" :value="book.categoryId ?? ''" @change="changeCategory">
                  <option value="">无分类</option>
                  <option v-for="category in library.categories" :key="category.id" :value="category.id">
                    {{ category.name }}
                  </option>
                </select>
              </div>
            </section>

            <section v-if="location" class="detail-section">
              <h3>书籍存储位置</h3>
              <div class="storage-card">
                <div class="storage-current">
                  <div class="storage-current-head">
                    <span class="storage-current-label">当前使用</span>
                    <span class="storage-badge">{{ location.label }}</span>
                  </div>
                  <div class="storage-path">{{ location.path }}</div>
                  <p class="storage-caption">{{ location.caption }}</p>
                  <div class="storage-actions">
                    <button class="btn btn-ghost small" type="button" @click="reveal">
                      <FolderOpen :size="14" /> 打开文件夹
                    </button>
                    <button class="btn btn-ghost small" type="button" @click="copyPath">
                      <Copy :size="14" /> 复制路径
                    </button>
                  </div>
                </div>
                <details v-if="location.hasSourceDetail" class="storage-source">
                  <summary>导入来源</summary>
                  <p class="storage-source-note">保留原始文件的位置，仅供追溯和重新定位使用。</p>
                  <div class="storage-path small">{{ book.filePath }}</div>
                </details>
              </div>
              <div class="field-grid">
                <span>格式</span><span>{{ FORMAT_LABEL[book.format] }}</span>
                <span>文件大小</span><span>{{ formatFileSize(book.fileSize) }}</span>
                <span>添加时间</span><span>{{ formatDate(book.addedAt) }}</span>
                <span>最后阅读</span><span>{{ formatDate(book.lastOpenedAt) }}</span>
              </div>
            </section>

            <div class="detail-footer">
              <button class="btn btn-ghost" type="button" @click="actions.relocate(book)">
                <MapPin :size="15" /> 重新定位文件
              </button>
              <button class="btn btn-ghost" type="button" @click="actions.remove(book)">
                <Trash2 :size="15" /> 从书架移除
              </button>
              <button class="btn btn-danger-ghost" type="button" @click="actions.purge(book)">
                <Trash2 :size="15" /> 彻底删除…
              </button>
            </div>
          </div>
        </aside>
      </div>
    </Transition>
  </Teleport>
</template>
