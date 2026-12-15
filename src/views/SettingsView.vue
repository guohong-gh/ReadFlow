<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getVersion } from '@tauri-apps/api/app';
import { appDataDir } from '@tauri-apps/api/path';
import { open } from '@tauri-apps/plugin-dialog';
import { openPath } from '@tauri-apps/plugin-opener';
import {
  Archive,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  Info,
  KeyRound,
  PlugZap,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-vue-next';
import { useLibraryStore } from '@/stores/library';
import { useUiStore, type Theme } from '@/stores/ui';
import {
  createBackup,
  formatBackupDate,
  formatBytes,
  hasPendingRestore,
  prepareRestore,
  takeRestoreResult,
  validateBackup,
  type BackupInfo,
} from '@/services/backupService';
import {
  DEFAULT_AI_SETTINGS,
  deleteAiKey,
  getAiKeyHint,
  hasAiKey,
  loadAiSettings,
  normalizeAiSettings,
  saveAiSettings,
  setAiKey,
  testAiConnection,
} from '@/services/aiService';
import { AI_PROVIDERS, CUSTOM_PROVIDER, inferProviderKind, providerOf } from '@/services/aiProviders';
import type { AiProviderKind, AiSettings } from '@/types';

const library = useLibraryStore();
const ui = useUiStore();

const dataDir = ref('');
const appVersion = ref('0.9.3');
const backupBusy = ref(false);
const restoreBusy = ref(false);
const restorePending = ref(false);
const lastBackup = ref<BackupInfo | null>(null);
const restoreSource = ref<BackupInfo | null>(null);

const aiConfig = ref<AiSettings>({ ...DEFAULT_AI_SETTINGS });
const aiProvider = ref<AiProviderKind>('deepseek');
const aiKeyStatus = ref<'unknown' | 'set' | 'missing'>('unknown');
const aiKeyHint = ref<string | null>(null);
const aiKeyInput = ref('');
const aiSaveBusy = ref(false);
const aiKeyBusy = ref(false);
const aiTestBusy = ref(false);
const aiTestResult = ref<{ ok: boolean; message: string } | null>(null);

const aiPreset = computed(() => providerOf(aiProvider.value));
const aiModelOptions = computed(() => {
  const options = aiPreset.value.models.map((item) => ({ ...item }));
  const current = aiConfig.value.model.trim();
  if (current && !options.some((item) => item.id === current)) {
    options.push({ id: current, label: `${current}（当前配置）` });
  }
  return options;
});

const themes: Array<{ key: Theme; label: string; desc: string }> = [
  { key: 'light', label: '明亮', desc: '浅灰白' },
  { key: 'dark', label: '暗色', desc: '深灰' },
  { key: 'warm', label: '暖色', desc: '纸感暖白' },
];

const dbPath = computed(() => (dataDir.value ? `${dataDir.value}\\readflow.db` : '读取中…'));
const coversPath = computed(() => (dataDir.value ? `${dataDir.value}\\covers` : '读取中…'));

onMounted(async () => {
  try {
    dataDir.value = await appDataDir();
  } catch {
    dataDir.value = '';
  }
  try {
    appVersion.value = await getVersion();
  } catch {
    /* 开发环境读取失败时保留兜底版本 */
  }
  try {
    restorePending.value = await hasPendingRestore();
    const result = await takeRestoreResult();
    if (result) {
      ui.toast(result.message, result.ok ? 'success' : 'error');
      if (result.ok) {
        await library.refresh();
        restorePending.value = false;
      }
    }
  } catch {
    /* 备份状态检查失败不影响设置页 */
  }
  try {
    aiConfig.value = await loadAiSettings();
    aiProvider.value = aiConfig.value.provider ?? inferProviderKind(aiConfig.value.baseUrl);
    aiKeyStatus.value = (await hasAiKey()) ? 'set' : 'missing';
    aiKeyHint.value = aiKeyStatus.value === 'set' ? await getAiKeyHint() : null;
  } catch {
    aiKeyStatus.value = 'missing';
    aiKeyHint.value = null;
  }
});

async function chooseDirectory(title: string): Promise<string | null> {
  const selected = await open({ directory: true, multiple: false, title });
  return typeof selected === 'string' ? selected : null;
}

async function exportBackup() {
  if (backupBusy.value) return;
  try {
    const parent = await chooseDirectory('选择备份保存位置');
    if (!parent) return;
    backupBusy.value = true;
    lastBackup.value = await createBackup(parent, {
      appVersion: appVersion.value,
      bookCount: library.stats.total,
    });
    ui.toast(`已导出备份：${lastBackup.value.bookCount} 本书、${lastBackup.value.annotationCount} 条标注`, 'success');
  } catch (err) {
    ui.toast(`导出备份失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    backupBusy.value = false;
  }
}

async function restoreBackup() {
  if (restoreBusy.value) return;
  try {
    const selected = await chooseDirectory('选择 ReadFlow 备份文件夹');
    if (!selected) return;
    restoreBusy.value = true;
    const info = await validateBackup(selected);
    restoreSource.value = info;
    const ok = await ui.askConfirm({
      title: '从备份恢复',
      message: `备份时间 ${formatBackupDate(info.createdAt)}，${info.bookCount} 本书、${info.annotationCount} 条标注。恢复会覆盖当前书架、进度与标注，并先为当前数据库保存安全副本。准备好后请完全退出并重新打开 ReadFlow。`,
      confirmText: '准备恢复',
      danger: true,
    });
    if (!ok) return;
    await prepareRestore(info.path);
    restorePending.value = true;
    ui.toast('恢复已准备，请完全退出并重新打开 ReadFlow', 'success');
  } catch (err) {
    ui.toast(`准备恢复失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    restoreBusy.value = false;
  }
}

async function revealBackupDir() {
  const path = lastBackup.value?.path ?? restoreSource.value?.path;
  if (!path) return;
  try {
    await openPath(path);
  } catch {
    ui.toast('无法打开备份目录', 'error');
  }
}

function validateAiConfig(): string | null {
  const baseUrl = aiConfig.value.baseUrl.trim();
  if (!/^https?:\/\//i.test(baseUrl)) return 'Base URL 需要以 http:// 或 https:// 开头';
  try {
    const parsed = new URL(baseUrl);
    if (!parsed.hostname) return 'Base URL 缺少主机名';
  } catch {
    return 'Base URL 格式不正确';
  }
  if (!aiConfig.value.model.trim()) return '请选择模型';
  if (aiConfig.value.contextBudget < 800 || aiConfig.value.contextBudget > 8000) {
    return '上下文预算需要在 800–8000 之间';
  }
  return null;
}

function applyProvider(next: AiProviderKind) {
  aiProvider.value = next;
  const preset = providerOf(next);
  aiConfig.value.provider = next;
  aiConfig.value.baseUrl = preset.baseUrl;
  if (preset.models.length) {
    const matched = preset.models.some((item) => item.id === aiConfig.value.model);
    if (!matched) aiConfig.value.model = preset.defaultModel;
    if (aiConfig.value.maxOutputTokens < preset.defaultMaxOutputTokens) {
      aiConfig.value.maxOutputTokens = preset.defaultMaxOutputTokens;
    }
  }
  aiTestResult.value = null;
}

async function refreshKeyState() {
  aiKeyStatus.value = (await hasAiKey()) ? 'set' : 'missing';
  aiKeyHint.value = aiKeyStatus.value === 'set' ? await getAiKeyHint() : null;
}

/** 一次保存：连接配置 + 新填的 Key，随后自动测试连接。 */
async function saveAiConfig() {
  const error = validateAiConfig();
  if (error) {
    ui.toast(error, 'error');
    return;
  }
  aiSaveBusy.value = true;
  try {
    const pendingKey = aiKeyInput.value.trim();
    const saved = await saveAiSettings({ ...aiConfig.value, provider: aiProvider.value });
    aiConfig.value = saved;
    if (pendingKey) {
      await setAiKey(pendingKey);
      aiKeyInput.value = '';
      await refreshKeyState();
    }
    ui.toast(pendingKey ? '配置与 API Key 已保存' : '配置已保存', 'success');
    await testAiProvider();
  } catch (err) {
    ui.toast(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    aiSaveBusy.value = false;
  }
}

async function removeAiKeyAction() {
  const ok = await ui.askConfirm({
    title: '删除 API Key',
    message: '删除后阅读助手将无法发起请求，需要重新填写 Key。',
    confirmText: '删除 Key',
    danger: true,
  });
  if (!ok) return;
  aiKeyBusy.value = true;
  try {
    await deleteAiKey();
    aiKeyStatus.value = 'missing';
    aiKeyHint.value = null;
    aiTestResult.value = null;
    ui.toast('API Key 已删除', 'success');
  } catch (err) {
    ui.toast(`删除 API Key 失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    aiKeyBusy.value = false;
  }
}

async function testAiProvider() {
  const error = validateAiConfig();
  if (error) {
    ui.toast(error, 'error');
    return;
  }
  aiTestBusy.value = true;
  aiTestResult.value = null;
  try {
    const result = await testAiConnection(aiConfig.value);
    aiTestResult.value = {
      ok: true,
      message: `连接成功 · ${result.latencyMs} ms${result.modelEcho ? ` · 模型 ${result.modelEcho}` : ''}`,
    };
    ui.toast('连接成功', 'success');
  } catch (err) {
    aiTestResult.value = {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
    ui.toast(`连接失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    aiTestBusy.value = false;
  }
}

async function revealDataDir() {
  if (!dataDir.value) return;
  try {
    await openPath(dataDir.value);
  } catch {
    ui.toast('无法打开数据目录', 'error');
  }
}
</script>

<template>
  <div class="view settings-view">
    <section class="settings-section">
      <div class="settings-head">
        <h2>外观</h2>
        <p>主题只影响界面；阅读纸张排版在阅读页的显示设置中调整。</p>
      </div>
      <div class="theme-options">
        <button
          v-for="theme in themes"
          :key="theme.key"
          class="theme-option"
          :class="{ active: ui.theme === theme.key }"
          type="button"
          @click="ui.setTheme(theme.key)"
        >
          <span class="theme-preview" :class="`preview-${theme.key}`"></span>
          <span class="theme-name">{{ theme.label }}</span>
          <span class="theme-desc">{{ theme.desc }}</span>
        </button>
      </div>
    </section>

    <section class="settings-section">
      <div class="settings-head">
        <h2>书架</h2>
      </div>
      <div class="settings-row">
        <div>
          <strong>展示方式</strong>
          <p>网格更适合浏览封面，列表更适合查看文件信息。</p>
        </div>
        <div class="segmented">
          <button
            class="segmented-btn text-btn"
            :class="{ active: library.viewMode === 'grid' }"
            type="button"
            @click="library.setViewMode('grid')"
          >
            网格
          </button>
          <button
            class="segmented-btn text-btn"
            :class="{ active: library.viewMode === 'list' }"
            type="button"
            @click="library.setViewMode('list')"
          >
            列表
          </button>
        </div>
      </div>
      <div class="settings-row">
        <div>
          <strong>文件完整性</strong>
          <p>已登记 {{ library.stats.total }} 本，{{ library.stats.missing }} 本文件缺失。</p>
        </div>
        <button class="btn btn-ghost" type="button" :disabled="library.loading" @click="library.refresh()">
          <RefreshCw :size="15" /> 重新检查
        </button>
      </div>
    </section>

    <section class="settings-section ai-settings">
      <div class="settings-head">
        <h2>阅读助手</h2>
        <p>连接 OpenAI 兼容服务。只有主动提问时，才会把选中文字与章节信息发送给服务商。</p>
      </div>

      <div class="ai-config-form">
        <div class="ai-field-grid">
          <label class="ai-field">
            <span>服务商</span>
            <select
              class="settings-input"
              :value="aiProvider"
              @change="applyProvider(($event.target as HTMLSelectElement).value as AiProviderKind)"
            >
              <option v-for="item in AI_PROVIDERS" :key="item.kind" :value="item.kind">{{ item.name }}</option>
              <option :value="CUSTOM_PROVIDER.kind">{{ CUSTOM_PROVIDER.name }}</option>
            </select>
            <small v-if="aiProvider === 'custom'">{{ aiPreset.hint }}</small>
          </label>
          <label class="ai-field">
            <span>模型</span>
            <select v-if="aiPreset.models.length" v-model="aiConfig.model" class="settings-input">
              <option v-for="item in aiModelOptions" :key="item.id" :value="item.id">{{ item.label }}</option>
            </select>
            <input
              v-else
              v-model.trim="aiConfig.model"
              class="settings-input"
              type="text"
              spellcheck="false"
              placeholder="gpt-4o-mini"
            />
            <small v-if="aiProvider === 'custom'">填写服务商文档中的模型名。</small>
          </label>
        </div>

        <label v-if="aiProvider === 'custom'" class="ai-field">
          <span>Base URL</span>
          <input
            v-model.trim="aiConfig.baseUrl"
            class="settings-input"
            type="url"
            spellcheck="false"
            placeholder="https://api.openai.com/v1"
          />
          <small>填到 /v1 即可。</small>
        </label>

        <div class="ai-field-grid">
          <label class="ai-field">
            <span>上下文预算（tokens）</span>
            <input
              v-model.number="aiConfig.contextBudget"
              class="settings-input"
              type="number"
              min="800"
              max="8000"
              step="200"
            />
            <small>随问题一并发送的书籍上下文上限。</small>
          </label>
          <label class="ai-field">
            <span>单次输出上限（tokens）</span>
            <input
              v-model.number="aiConfig.maxOutputTokens"
              class="settings-input"
              type="number"
              min="200"
              max="8192"
              step="100"
            />
            <small>单次回答的最长长度。</small>
          </label>
        </div>
        <details class="ai-advanced">
          <summary>高级：思考模式与温度</summary>
          <label class="ai-field">
            <span>思考模式</span>
            <select v-model="aiConfig.thinkingMode" class="settings-input" :disabled="aiProvider !== 'deepseek'">
              <option value="auto">自动（服务商默认，质量更好）</option>
              <option value="disabled">关闭（更快出字，少占输出预算）</option>
            </select>
            <small v-if="aiProvider === 'deepseek'">
              关闭后首字更快，适合翻译与短解释。
            </small>
            <small v-else>仅 DeepSeek 预设支持此开关。</small>
          </label>
          <label class="ai-field">
            <span>温度 <b>{{ aiConfig.temperature.toFixed(1) }}</b></span>
            <input
              v-model.number="aiConfig.temperature"
              class="ai-range"
              type="range"
              min="0"
              max="1.5"
              step="0.1"
            />
            <small>越低回答越稳定。</small>
          </label>
        </details>
      </div>

      <div class="ai-key-block">
        <div class="ai-key-head">
          <KeyRound :size="15" />
          <strong>API Key</strong>
          <span
            class="ai-key-status"
            :class="aiKeyStatus === 'set' ? 'is-set' : aiKeyStatus === 'missing' ? 'is-missing' : 'is-unknown'"
          >
            {{ aiKeyStatus === 'set' ? `已保存 ${aiKeyHint ?? ''}`.trim() : aiKeyStatus === 'missing' ? '未配置' : '检查中' }}
          </span>
        </div>
        <p>保存在 Windows 凭据管理器，不写入配置文件、数据库或日志。</p>
        <div class="ai-key-controls">
          <input
            v-model="aiKeyInput"
            class="settings-input"
            type="password"
            autocomplete="off"
            spellcheck="false"
            :placeholder="aiKeyStatus === 'set' ? '输入新 Key 可覆盖当前值' : 'sk-…'"
            @keyup.enter="saveAiConfig"
          />
          <button
            v-if="aiKeyStatus === 'set'"
            class="btn btn-ghost danger"
            type="button"
            :disabled="aiKeyBusy"
            @click="removeAiKeyAction"
          >
            <Trash2 :size="14" /> 删除
          </button>
        </div>
      </div>

      <div class="ai-actions">
        <button class="btn btn-primary" type="button" :disabled="aiSaveBusy" @click="saveAiConfig">
          {{ aiSaveBusy ? '保存中…' : '保存并测试' }}
        </button>
        <button
          class="btn btn-ghost"
          type="button"
          :disabled="aiTestBusy"
          @click="testAiProvider"
        >
          <PlugZap :size="15" />
          {{ aiTestBusy ? '正在连接…' : '仅测试连接' }}
        </button>
        <span v-if="aiTestResult" class="ai-test-result" :class="aiTestResult.ok ? 'is-ok' : 'is-bad'">
          <CheckCircle2 v-if="aiTestResult.ok" :size="14" />
          <XCircle v-else :size="14" />
          {{ aiTestResult.message }}
        </span>
      </div>
      <p class="settings-hint">测试连接会发送一次真实请求，计入服务商用量。</p>
    </section>

    <section class="settings-section">
      <div class="settings-head">
        <h2>数据</h2>
        <p>所有数据保存在本地，不上传云端。</p>
      </div>
      <div class="data-path">
        <div class="path-row">
          <HardDrive :size="16" />
          <div>
            <span class="path-label">数据目录</span>
            <span class="path-text">{{ dataDir || '读取中…' }}</span>
          </div>
          <button class="icon-btn" type="button" aria-label="打开数据目录" @click="revealDataDir">
            <FolderOpen :size="16" />
          </button>
        </div>
        <div class="path-row">
          <Info :size="16" />
          <div>
            <span class="path-label">数据库</span>
            <span class="path-text">{{ dbPath }}</span>
          </div>
        </div>
        <div class="path-row">
          <Info :size="16" />
          <div>
            <span class="path-label">封面缓存</span>
            <span class="path-text">{{ coversPath }}</span>
          </div>
        </div>
      </div>
      <p class="settings-hint">数据库、封面与设置都在此目录。</p>
    </section>

    <section class="settings-section">
      <div class="settings-head">
        <h2>备份与恢复</h2>
        <p>备份包含数据库、封面与设置，不含书籍原文件。</p>
      </div>
      <div class="settings-row">
        <div>
          <strong>导出备份</strong>
          <p>选择父目录后自动创建带日期的备份文件夹。</p>
        </div>
        <button class="btn btn-ghost" type="button" :disabled="backupBusy || restoreBusy" @click="exportBackup">
          <Archive :size="15" />
          {{ backupBusy ? '正在导出…' : '导出备份' }}
        </button>
      </div>
      <div class="settings-row">
        <div>
          <strong>从备份恢复</strong>
          <p>会覆盖当前书架、进度与标注，替换前保留安全副本。</p>
        </div>
        <button class="btn btn-ghost" type="button" :disabled="backupBusy || restoreBusy" @click="restoreBackup">
          <Upload :size="15" />
          {{ restoreBusy ? '正在检查…' : '选择备份' }}
        </button>
      </div>

      <div v-if="restorePending" class="backup-note is-warning">
        <ShieldCheck :size="16" />
        <div>
          <strong>恢复已准备，等待重启</strong>
          <p>请完全退出 ReadFlow 后重新打开，启动时会替换数据库并恢复封面。</p>
        </div>
      </div>

      <div v-if="lastBackup" class="backup-note">
        <Archive :size="16" />
        <div class="backup-note-body">
          <strong>最近导出的备份</strong>
          <p>{{ formatBackupDate(lastBackup.createdAt) }} · {{ lastBackup.bookCount }} 本书 · {{ lastBackup.annotationCount }} 条标注 · {{ formatBytes(lastBackup.sizeBytes) }}</p>
          <span class="backup-path">{{ lastBackup.path }}</span>
        </div>
        <button class="icon-btn" type="button" aria-label="打开备份目录" @click="revealBackupDir">
          <FolderOpen :size="16" />
        </button>
      </div>

      <div v-if="restoreSource && !restorePending" class="backup-note">
        <RotateCcw :size="16" />
        <div>
          <strong>已选择备份</strong>
          <p>{{ formatBackupDate(restoreSource.createdAt) }} · {{ restoreSource.bookCount }} 本书 · {{ restoreSource.annotationCount }} 条标注</p>
        </div>
      </div>
    </section>

    <section class="settings-section about">
      <div class="about-brand">
        <div class="brand-mark"><span>R</span></div>
        <div>
          <h2>ReadFlow</h2>
          <p>本地电子书阅读器 · v{{ appVersion }}</p>
        </div>
      </div>
      <p class="about-text">书籍原文件只读；阅读记录、标注与笔记保存在本机。</p>
    </section>
  </div>
</template>
