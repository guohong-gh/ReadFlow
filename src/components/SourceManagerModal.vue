<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { FileText, ListTree, Pencil, Save, Trash2 } from 'lucide-vue-next';
import BaseModal from '@/components/BaseModal.vue';
import { useUiStore } from '@/stores/ui';
import {
  BUILTIN_SOURCES,
  CHAPTER_SOURCE_TEMPLATE,
  FILE_SOURCE_TEMPLATE,
  saveCustomSources,
  sourceModeLabel,
  validateCustomSource,
  type DownloadSourceRule,
} from '@/services/downloadService';

const props = defineProps<{
  open: boolean;
  sources: DownloadSourceRule[];
}>();
const emit = defineEmits<{ close: []; changed: [] }>();

const ui = useUiStore();

const jsonText = ref('');
const formError = ref('');
const editingId = ref<string | null>(null);
const saving = ref(false);

const customSources = computed(() => props.sources.filter((source) => !source.builtin));
const editingName = computed(
  () => customSources.value.find((source) => source.id === editingId.value)?.name ?? '',
);

watch(
  () => props.open,
  (open) => {
    if (open) resetForm();
  },
);

function resetForm() {
  jsonText.value = '';
  formError.value = '';
  editingId.value = null;
}

function fillTemplate(mode: 'file' | 'chapters') {
  jsonText.value = mode === 'file' ? FILE_SOURCE_TEMPLATE : CHAPTER_SOURCE_TEMPLATE;
  formError.value = '';
}

function editSource(source: DownloadSourceRule) {
  const rest: Record<string, unknown> = { ...source };
  delete rest.id;
  jsonText.value = JSON.stringify(rest, null, 2);
  editingId.value = source.id;
  formError.value = '';
}

async function removeSource(source: DownloadSourceRule) {
  const confirmed = await ui.askConfirm({
    title: '删除书源',
    message: `删除「${source.name}」后，将无法再用它搜索和下载书籍。已下载的书不受影响。`,
    confirmText: '删除',
    danger: true,
  });
  if (!confirmed) return;
  const next = customSources.value.filter((item) => item.id !== source.id);
  await persist(next);
  if (editingId.value === source.id) resetForm();
  ui.toast('书源已删除', 'success');
}

async function persist(list: DownloadSourceRule[]) {
  await saveCustomSources(list);
  emit('changed');
}

async function saveSource() {
  const checked = validateCustomSource(jsonText.value);
  if (!checked.ok) {
    formError.value = checked.error;
    return;
  }
  const duplicate = customSources.value.some(
    (item) => item.name === checked.source.name && item.id !== editingId.value,
  );
  if (duplicate) {
    formError.value = `已存在同名书源「${checked.source.name}」`;
    return;
  }
  saving.value = true;
  try {
    const id = editingId.value ?? `custom-${crypto.randomUUID()}`;
    const next = editingId.value
      ? customSources.value.map((item) => (item.id === editingId.value ? { ...checked.source, id } : item))
      : [...customSources.value, { ...checked.source, id }];
    await persist(next);
    ui.toast(editingId.value ? '书源已更新' : '书源已添加', 'success');
    resetForm();
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '保存书源失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <BaseModal :open="open" title="书源管理" width="640px" @close="emit('close')">
    <div class="source-manager">
      <section class="source-block">
        <h4>内置书源</h4>
        <ul class="source-list">
          <li v-for="source in BUILTIN_SOURCES" :key="source.id" class="source-row">
            <div class="source-row-main">
              <strong>{{ source.name }}</strong>
              <span class="source-tag">内置 · {{ sourceModeLabel(source.mode) }}</span>
              <p>{{ source.description }}</p>
            </div>
          </li>
        </ul>
      </section>

      <section class="source-block">
        <h4>自定义书源（{{ customSources.length }}）</h4>
        <ul v-if="customSources.length" class="source-list">
          <li v-for="source in customSources" :key="source.id" class="source-row">
            <div class="source-row-main">
              <strong>{{ source.name }}</strong>
              <span class="source-tag">{{ sourceModeLabel(source.mode) }}</span>
              <p v-if="source.description">{{ source.description }}</p>
              <p v-else class="source-row-dim">搜索 {{ source.search?.url }}</p>
            </div>
            <button class="icon-btn tiny" type="button" aria-label="编辑书源" @click="editSource(source)">
              <Pencil :size="13" />
            </button>
            <button class="icon-btn tiny" type="button" aria-label="删除书源" @click="removeSource(source)">
              <Trash2 :size="13" />
            </button>
          </li>
        </ul>
        <p v-else class="source-empty">还没有自定义书源。可以基于模板填入任意 JSON 接口书源。</p>
      </section>

      <section class="source-block">
        <h4>{{ editingId ? `编辑书源：${editingName}` : '添加自定义书源' }}</h4>
        <div class="source-template-row">
          <button class="btn btn-ghost small" type="button" @click="fillTemplate('file')">
            <FileText :size="14" /> 填入文件源模板
          </button>
          <button class="btn btn-ghost small" type="button" @click="fillTemplate('chapters')">
            <ListTree :size="14" /> 填入章节源模板
          </button>
          <button v-if="editingId" class="btn btn-ghost small" type="button" @click="resetForm">
            取消编辑
          </button>
        </div>
        <textarea
          v-model="jsonText"
          class="source-json mono"
          rows="12"
          spellcheck="false"
          placeholder="粘贴书源 JSON 规则，或点击上方模板查看示例"
          aria-label="书源 JSON"
        ></textarea>
        <p class="source-hint">
          字段路径用点号与下标：<code>data.list</code>、<code>authors[0].name</code>、
          <code>formats["text/plain; charset=utf-8"]</code>。URL 模板可用
          <code>{query}</code>（已编码）、<code>{page}</code>、<code>{id}</code>、
          <code>{chapterId}</code> 等变量。书源保存在本地 settings.json，请仅配置你有权访问的接口。
        </p>
        <p v-if="formError" class="source-error">{{ formError }}</p>
        <div class="source-actions">
          <button class="btn btn-primary small" type="button" :disabled="saving || !jsonText.trim()" @click="saveSource">
            <Save :size="14" /> {{ editingId ? '保存修改' : '保存书源' }}
          </button>
          <button class="btn btn-ghost small" type="button" @click="emit('close')">关闭</button>
        </div>
      </section>
    </div>
    <template #footer>
      <button class="btn btn-ghost" type="button" @click="emit('close')">完成</button>
    </template>
  </BaseModal>
</template>