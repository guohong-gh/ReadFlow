<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { BookOpen, Download, Globe, LoaderCircle, Plus, Search, X } from 'lucide-vue-next';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import { errorCode, errorMessage } from '@/utils/error';
import SourceManagerModal from '@/components/SourceManagerModal.vue';
import {
  cancelDownload,
  cleanupDownload,
  downloadPercent,
  fetchRemoteCover,
  formatDownloadBytes,
  loadActiveSourceId,
  loadAllSources,
  saveActiveSourceId,
  searchDownloadSource,
  sourceModeLabel,
  startDownload,
  type DownloadProgress,
  type DownloadSearchItem,
  type DownloadSourceRule,
} from '@/services/downloadService';

interface DownloadTask {
  taskId: string;
  status: 'running' | 'importing' | 'done' | 'failed' | 'cancelled';
  stage: string;
  done: number;
  total: number;
  message: string | null;
  error: string;
}

const library = useLibraryStore();
const ui = useUiStore();

const sources = ref<DownloadSourceRule[]>([]);
const activeSourceId = ref('');
const managerOpen = ref(false);

const query = ref('');
const results = ref<DownloadSearchItem[]>([]);
const resultSourceId = ref('');
const page = ref(1);
const hasMore = ref(false);
const searching = ref(false);
const searched = ref(false);
const searchError = ref('');

const covers = reactive<Record<string, string>>({});
const tasks = reactive<Record<string, DownloadTask>>({});
const pendingCovers = new Set<string>();
let searchSeq = 0;

const currentSource = computed(
  () => sources.value.find((source) => source.id === activeSourceId.value) ?? sources.value[0] ?? null,
);

function itemKey(sourceId: string, item: DownloadSearchItem): string {
  return `${sourceId}|${item.id || item.title}`;
}

const viewItems = computed(() =>
  results.value.map((item) => {
    const key = itemKey(resultSourceId.value, item);
    return {
      key,
      item,
      cover: covers[key] ?? '',
      task: tasks[key] ?? null,
    };
  }),
);

function taskPercent(task: DownloadTask): number {
  return downloadPercent({
    taskId: task.taskId,
    stage: task.stage,
    done: task.done,
    total: task.total,
    message: task.message,
  });
}

function taskText(task: DownloadTask): string {
  if (task.status === 'running') {
    if (task.stage === 'chapters') {
      if (task.total <= 0) return task.message ?? '正在获取目录…';
      return task.done === 0 && task.message ? task.message : `下载章节 ${task.done}/${task.total}`;
    }
    const total = task.total > 0 ? ` / ${formatDownloadBytes(task.total)}` : '';
    return `下载中 ${taskPercent(task)}% · ${formatDownloadBytes(task.done)}${total}`;
  }
  if (task.status === 'importing') return '正在导入书架…';
  if (task.status === 'done') return '已加入书架';
  if (task.status === 'cancelled') return '已取消下载';
  return task.error || '下载失败';
}

function buttonLabel(task: DownloadTask | null): string {
  if (!task || task.status === 'cancelled') return '下载';
  if (task.status === 'failed') return '重试';
  return '再次下载';
}

async function loadCovers(items: DownloadSearchItem[], sourceId: string) {
  const jobs = items.filter((item) => item.cover && !pendingCovers.has(itemKey(sourceId, item)));
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const item = jobs[cursor++];
      if (!item || !item.cover) continue;
      const key = itemKey(sourceId, item);
      if (pendingCovers.has(key)) continue;
      const cover = item.cover;
      pendingCovers.add(key);
      const data = await fetchRemoteCover(cover);
      if (data) covers[key] = data;
    }
  };
  const workers = Math.min(3, jobs.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
}

async function runSearch(reset: boolean) {
  const source = currentSource.value;
  if (!source || searching.value) return;
  const keyword = query.value.trim();
  if (!keyword) {
    ui.toast('请输入书名或作者', 'info');
    return;
  }
  const nextPage = reset ? 1 : page.value + 1;
  const seq = ++searchSeq;
  searching.value = true;
  searchError.value = '';
  try {
    const res = await searchDownloadSource(source, keyword, nextPage);
    if (seq !== searchSeq) return;
    page.value = nextPage;
    hasMore.value = res.hasMore;
    resultSourceId.value = source.id;
    results.value = reset ? res.items : [...results.value, ...res.items];
    searched.value = true;
    void loadCovers(res.items, source.id);
  } catch (err) {
    if (seq !== searchSeq) return;
    searchError.value = errorMessage(err, '搜索失败，请稍后重试');
    if (reset) {
      results.value = [];
      hasMore.value = false;
      searched.value = true;
    }
  } finally {
    if (seq === searchSeq) searching.value = false;
  }
}

async function downloadItem(item: DownloadSearchItem) {
  const source = currentSource.value;
  if (!source || !item.downloadable) return;
  const key = itemKey(source.id, item);
  const existing = tasks[key];
  if (existing && (existing.status === 'running' || existing.status === 'importing')) return;
  const taskId = `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  tasks[key] = {
    taskId,
    status: 'running',
    stage: 'downloading',
    done: 0,
    total: 0,
    message: '准备下载…',
    error: '',
  };
  const applyProgress = (progress: DownloadProgress) => {
    const task = tasks[key];
    if (!task || task.taskId !== taskId || task.status !== 'running') return;
    task.stage = progress.stage;
    task.done = progress.done;
    task.total = progress.total;
    task.message = progress.message;
  };
  try {
    const outcome = await startDownload(taskId, source, item, applyProgress);
    const task = tasks[key];
    if (!task || task.taskId !== taskId) return;
    task.status = 'importing';
    task.message = null;
    const summary = await library.importFiles([outcome.path]);
    await cleanupDownload(outcome.path);
    const first = summary.items[0];
    if (first?.status === 'failed') {
      task.status = 'failed';
      task.error = first.message ?? '导入失败';
      ui.toast(`《${outcome.title}》导入失败：${task.error}`, 'error');
      return;
    }
    task.status = 'done';
    if (first?.status === 'duplicate') {
      ui.toast(`《${outcome.title}》已在书架中`, 'info');
    }
  } catch (err) {
    const task = tasks[key];
    if (!task || task.taskId !== taskId) return;
    if (errorCode(err) === 'DOWNLOAD_CANCELLED') {
      task.status = 'cancelled';
      ui.toast('已取消下载', 'info');
      return;
    }
    task.status = 'failed';
    task.error = errorMessage(err, '下载失败，请稍后重试');
    ui.toast(`下载失败：${task.error}`, 'error');
  }
}

async function cancelTask(item: DownloadSearchItem) {
  const key = itemKey(resultSourceId.value, item);
  const task = tasks[key];
  if (!task || task.status !== 'running') return;
  try {
    await cancelDownload(task.taskId);
  } catch (err) {
    ui.toast(errorMessage(err, '取消失败'), 'error');
  }
}

function onSourceChange() {
  void saveActiveSourceId(activeSourceId.value);
  searchSeq += 1;
  results.value = [];
  searched.value = false;
  searchError.value = '';
  hasMore.value = false;
  searching.value = false;
}

async function onSourcesChanged() {
  sources.value = await loadAllSources();
  if (!sources.value.some((source) => source.id === activeSourceId.value)) {
    activeSourceId.value = sources.value[0]?.id ?? '';
    onSourceChange();
  }
}

onMounted(async () => {
  try {
    sources.value = await loadAllSources();
    const saved = await loadActiveSourceId();
    activeSourceId.value = sources.value.some((source) => source.id === saved)
      ? saved
      : (sources.value[0]?.id ?? '');
  } catch (err) {
    searchError.value = `加载书源失败：${errorMessage(err)}`;
  }
});
</script>

<template>
  <div class="view download-view">
    <div class="download-toolbar">
      <div class="download-source-row">
        <label class="download-source-pick">
          <Globe :size="15" />
          <select
            v-model="activeSourceId"
            class="input download-source-select"
            aria-label="下载源"
            @change="onSourceChange"
          >
            <option v-for="source in sources" :key="source.id" :value="source.id">
              {{ source.name }}{{ source.builtin ? '（内置）' : '' }}
            </option>
          </select>
        </label>
        <span v-if="currentSource" class="source-tag">{{ sourceModeLabel(currentSource.mode) }}</span>
        <button class="btn btn-ghost small" type="button" @click="managerOpen = true">
          <Plus :size="14" /> 书源管理
        </button>
      </div>
      <p v-if="currentSource?.description" class="download-source-desc">{{ currentSource.description }}</p>

      <form class="download-search" @submit.prevent="runSearch(true)">
        <div class="download-search-box">
          <Search :size="16" />
          <input
            v-model="query"
            type="search"
            :placeholder="`在「${currentSource?.name ?? ''}」中搜索书名或作者`"
            aria-label="搜索书籍"
          />
        </div>
        <button class="btn btn-primary" type="submit" :disabled="searching || !currentSource">
          <LoaderCircle v-if="searching" :size="15" class="spinning" />
          <Search v-else :size="15" />
          {{ searching ? '搜索中…' : '搜索' }}
        </button>
      </form>
    </div>

    <div v-if="searchError" class="alert alert-warning download-alert">
      <span>{{ searchError }}</span>
    </div>

    <div v-if="!searched && !searching" class="state-panel compact download-empty">
      <BookOpen :size="34" class="state-icon" />
      <h3>输入书名，直接搜索并下载</h3>
      <p>
        内置古腾堡公版书源；也可以在「书源管理」里填入 JSON 书源规则，接入任意支持搜索的接口。
        下载完成后会自动导入书架，支持 EPUB、PDF、TXT、Markdown 与章节型书源拼装的 TXT。
      </p>
    </div>

    <div v-else-if="searched && !results.length && !searching" class="state-panel compact download-empty">
      <Search :size="30" class="state-icon" />
      <h3>没有找到相关书籍</h3>
      <p>换个关键词试试；古腾堡计划以英文公版书为主，中文书请切换或添加其他书源。</p>
    </div>

    <template v-else>
      <div class="download-result-head">
        <span>共 {{ results.length }} 条结果</span>
        <span class="download-result-source">来源：{{ currentSource?.name }}</span>
      </div>

      <ul class="download-results">
        <li v-for="entry in viewItems" :key="entry.key" class="download-item">
          <div class="download-cover">
            <img v-if="entry.cover" :src="entry.cover" alt="" loading="lazy" />
            <BookOpen v-else :size="22" />
          </div>
          <div class="download-info">
            <strong class="download-title">{{ entry.item.title }}</strong>
            <span class="download-author">{{ entry.item.author || '佚名' }}</span>
            <span class="download-meta">
              {{ (entry.item.ext || 'epub').toUpperCase() }} · {{ sourceModeLabel(currentSource?.mode ?? 'file') }}
            </span>
            <div v-if="entry.task" class="download-task" :class="`is-${entry.task.status}`">
              <div v-if="entry.task.status === 'running' || entry.task.status === 'importing'" class="download-bar">
                <span :style="{ width: `${entry.task.status === 'importing' ? 100 : taskPercent(entry.task)}%` }"></span>
              </div>
              <span class="download-task-text">{{ taskText(entry.task) }}</span>
            </div>
          </div>
          <div class="download-actions">
            <button
              v-if="entry.task && entry.task.status === 'running'"
              class="btn btn-ghost small"
              type="button"
              @click="cancelTask(entry.item)"
            >
              <X :size="14" /> 取消
            </button>
            <span v-else-if="entry.task && entry.task.status === 'importing'" class="download-status">正在导入…</span>
            <template v-else>
              <button
                class="btn btn-primary small"
                type="button"
                :disabled="!entry.item.downloadable"
                @click="downloadItem(entry.item)"
              >
                <Download :size="14" /> {{ buttonLabel(entry.task) }}
              </button>
              <span v-if="!entry.item.downloadable" class="download-unavailable">该书源未返回可用下载地址</span>
            </template>
          </div>
        </li>
      </ul>

      <div v-if="hasMore" class="download-more">
        <button class="btn btn-ghost" type="button" :disabled="searching" @click="runSearch(false)">
          {{ searching ? '加载中…' : '加载更多' }}
        </button>
      </div>
    </template>

    <SourceManagerModal
      :open="managerOpen"
      :sources="sources"
      @close="managerOpen = false"
      @changed="onSourcesChanged"
    />
  </div>
</template>