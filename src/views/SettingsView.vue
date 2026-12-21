<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getVersion } from '@tauri-apps/api/app';
import { open } from '@tauri-apps/plugin-dialog';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import {
  Archive,
  CheckCircle2,
  Download,
  ExternalLink,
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
  saveAiSettings,
  setAiKey,
  testAiConnection,
} from '@/services/aiService';
import { AI_PROVIDERS, CUSTOM_PROVIDER, inferProviderKind, providerOf } from '@/services/aiProviders';
import { errorMessage } from '@/utils/error';
import { COPY_LOCATION_LABEL, getBooksDirInfo, type BooksDirInfo } from '@/services/bookStorage';
import { listRemovedBooks } from '@/database/repositories/books';
import {
  listPendingPurges,
  purgeBookRecord,
  restoreBookToShelf,
  retryPendingPurges,
  type PendingPurge,
} from '@/services/libraryService';
import type { Book } from '@/types';
import {
  changeLibraryRoot,
  cleanupOldLibraryCopies,
  getLibraryInfo,
  repairLibraryPaths,
  resumeLibraryMigration,
  rollbackLibraryMigration,
  type LibraryInfo,
  type MigrationLog,
} from '@/services/libraryLocationService';
import {
  DEFAULT_UPDATE_REPO,
  checkForUpdate,
  downloadUpdate,
  excerptReleaseNotes,
  formatUpdateBytes,
  formatUpdateDate,
  launchUpdateInstaller,
  loadUpdateRepo,
  normalizeUpdateRepo,
  saveUpdateRepo,
  type DownloadedUpdate,
  type UpdateInfo,
  type UpdateProgress,
} from '@/services/updateService';
import type { AiProviderKind, AiSettings } from '@/types';

const library = useLibraryStore();
const ui = useUiStore();

const dataDir = ref('');
const booksDir = ref<BooksDirInfo | null>(null);
const libraryInfo = ref<LibraryInfo | null>(null);
const libraryBusy = ref(false);

const migration = computed<MigrationLog | null>(() => libraryInfo.value?.migration ?? null);
const migrationStateLabel = computed(() => {
  switch (migration.value?.state) {
    case 'running':
      return '迁移未完成';
    case 'completed_pending_cleanup':
      return `迁移已完成，旧副本保留至 ${new Date(migration.value.cleanupAfter).toLocaleDateString()}`;
    case 'completed_cleaned':
      return '迁移已完成，旧副本已清理';
    case 'rollback_required':
      return '迁移异常，需要回滚';
    case 'rolled_back':
      return '迁移已回滚';
    default:
      return '';
  }
});
const migrationCounts = computed(() => {
  const items = migration.value?.items ?? [];
  return {
    committed: items.filter((item) => item.state === 'committed').length,
    adopted: items.filter((item) => item.state === 'adopted').length,
    conflict: items.filter((item) => item.state === 'conflict').length,
    failed: items.filter((item) => item.state === 'failed').length,
    pending: items.filter((item) => item.state === 'pending' || item.state === 'verified').length,
  };
});

async function refreshLibraryInfo() {
  try {
    libraryInfo.value = await getLibraryInfo();
    dataDir.value = libraryInfo.value.dataRoot;
    booksDir.value = await getBooksDirInfo();
  } catch {
    /* 保留已有展示 */
  }
}

async function runLibraryAction(
  action: () => Promise<unknown>,
  successMessage: string | ((result: unknown) => string),
) {
  if (libraryBusy.value) return;
  libraryBusy.value = true;
  try {
    const result = await action();
    const message =
      typeof successMessage === 'function' ? successMessage(result) : successMessage;
    ui.toast(message, 'success');
    await library.refresh();
    await refreshLibraryInfo();
  } catch (err) {
    ui.toast(`操作失败：${errorMessage(err)}`, 'error');
    await refreshLibraryInfo();
  } finally {
    libraryBusy.value = false;
  }
}

async function changeLibraryLocation() {
  if (libraryBusy.value) return;
  if (libraryInfo.value?.lockedByOther) {
    ui.toast('另一个 ReadFlow 窗口正在使用当前书库，请先关闭它', 'error');
    return;
  }
  let picked: string | null;
  try {
    picked = await open({ directory: true, multiple: false, title: '选择书库位置' });
  } catch {
    picked = null;
  }
  if (!picked) return;
  const choice = window.prompt(
    '选择更改方式：输入 1 将现有书籍迁移到新位置（不删除旧副本，保留 7 天）；输入 2 仅更改以后导入的位置。',
    '1',
  );
  if (choice !== '1' && choice !== '2') return;
  if (
    choice === '1' &&
    !window.confirm('迁移会复制现有书籍到新位置并更新数据库路径，旧副本保留 7 天后可手动清理。继续吗？')
  ) {
    return;
  }
  await runLibraryAction(
    () => changeLibraryRoot(picked as string, choice === '1' ? 'migrate' : 'future'),
    (result) => {
      if (choice === '2') return '已更新书库位置，旧书仍保留在原位置可读';
      const summary = result as {
        state?: string;
        committed?: number;
        adopted?: number;
        conflicts?: number;
        failed?: number;
      };
      if (summary?.state === 'completed_pending_cleanup') {
        if (summary.conflicts) {
          return `迁移完成，但有 ${summary.conflicts} 本因目标同名冲突保留旧路径，请检查后手动处理；旧副本保留 7 天`;
        }
        return '书库迁移完成，旧副本保留 7 天';
      }
      return `迁移未完成：失败 ${summary?.failed ?? 0}，冲突 ${summary?.conflicts ?? 0}，可在设置页继续或回滚`;
    },
  );
}

async function handleResumeMigration() {
  await runLibraryAction(resumeLibraryMigration, '已继续迁移并校验完成');
}

async function handleRollbackMigration() {
  if (!window.confirm('回滚会把书籍路径恢复到迁移前的位置，并删除迁移生成的新副本。继续吗？')) return;
  await runLibraryAction(rollbackLibraryMigration, '已回滚到迁移前书库');
}

async function handleCleanupOldCopies() {
  if (!window.confirm('将永久删除迁移前的旧书籍副本，清理后无法通过 ReadFlow 回滚。继续吗？')) return;
  await runLibraryAction(cleanupOldLibraryCopies, '旧副本已清理');
}

async function handleRepairPaths() {
  await runLibraryAction(repairLibraryPaths, '已按当前书库位置修复书籍路径');
}

const removedBooks = ref<Book[]>([]);
const pendingPurges = ref<PendingPurge[]>([]);
const removedBusy = ref(false);

async function loadRemovedData() {
  try {
    removedBooks.value = await listRemovedBooks();
  } catch {
    removedBooks.value = [];
  }
  try {
    pendingPurges.value = await listPendingPurges();
  } catch {
    pendingPurges.value = [];
  }
}

async function handleRestoreRemoved(book: Book) {
  removedBusy.value = true;
  try {
    await restoreBookToShelf(book.id);
    ui.toast(`《${book.title}》已恢复到书架`, 'success');
    await loadRemovedData();
    await library.refresh();
  } catch (err) {
    ui.toast(`恢复失败：${errorMessage(err)}`, 'error');
  } finally {
    removedBusy.value = false;
  }
}

async function handlePurgeRemoved(book: Book) {
  const confirmed = await ui.askConfirm({
    title: `彻底删除《${book.title}》`,
    message:
      '将永久删除本地副本、封面缓存、阅读进度、标注/书签与 AI 对话；笔记会保留但无法再回到原文。原始导入文件不会被删除。彻底删除后无法撤销。',
    confirmText: '彻底删除',
    danger: true,
  });
  if (!confirmed) return;
  removedBusy.value = true;
  try {
    const pending = await purgeBookRecord(book);
    if (pending.lastError) {
      ui.toast(`记录已删除，但残留文件清理失败：${pending.lastError}`, 'error');
    } else {
      ui.toast(`已彻底删除《${book.title}》`, 'success');
    }
    await loadRemovedData();
    await library.refresh();
  } catch (err) {
    ui.toast(`彻底删除失败：${errorMessage(err)}`, 'error');
  } finally {
    removedBusy.value = false;
  }
}

async function handleCleanupRemoved() {
  if (!removedBooks.value.length) return;
  const confirmed = await ui.askConfirm({
    title: `彻底删除 ${removedBooks.value.length} 本已移除的书籍`,
    message:
      '将永久删除这些书籍的本地副本、封面缓存、阅读进度、标注/书签与 AI 对话；笔记会保留但无法再回到原文。原始导入文件不会被删除。此操作无法撤销。',
    confirmText: '全部彻底删除',
    danger: true,
  });
  if (!confirmed) return;
  removedBusy.value = true;
  let failed = 0;
  let failedFiles = 0;
  for (const book of removedBooks.value) {
    try {
      const pending = await purgeBookRecord(book);
      if (pending.lastError) failedFiles += 1;
    } catch {
      failed += 1;
    }
  }
  ui.toast(
    `清理完成${failed ? `，${failed} 本失败` : ''}${failedFiles ? `，${failedFiles} 本有残留文件待清理` : ''}`,
    failed || failedFiles ? 'error' : 'success',
  );
  await loadRemovedData();
  await library.refresh();
  removedBusy.value = false;
}

async function handleRetryPending() {
  removedBusy.value = true;
  try {
    const cleared = await retryPendingPurges();
    ui.toast(cleared ? `已清理 ${cleared} 条残留文件` : '仍有残留文件无法删除，请查看原因', cleared ? 'success' : 'info');
    await loadRemovedData();
  } catch (err) {
    ui.toast(`重试清理失败：${errorMessage(err)}`, 'error');
  } finally {
    removedBusy.value = false;
  }
}
const appVersion = ref('0.9.4');
const backupBusy = ref(false);
const restoreBusy = ref(false);
const restorePending = ref(false);
const lastBackup = ref<BackupInfo | null>(null);
const restoreSource = ref<BackupInfo | null>(null);

const updateRepo = ref(DEFAULT_UPDATE_REPO);
// 设置页挂载时异步读取本地配置；若用户已开始编辑输入框，避免旧读取结果覆盖用户输入。
const updateRepoTouched = ref(false);
const updateChecking = ref(false);
const updateDownloading = ref(false);
const updateMessage = ref('');
const updateMessageTone = ref<'info' | 'ok' | 'bad'>('info');
const updateInfo = ref<UpdateInfo | null>(null);
const updateProgress = ref<UpdateProgress | null>(null);
const downloadedUpdate = ref<DownloadedUpdate | null>(null);
const updateBusy = computed(() => updateChecking.value || updateDownloading.value);
const updateProgressPercent = computed(() => {
  const progress = updateProgress.value;
  if (!progress || progress.total <= 0) return 0;
  return Math.min(100, Math.round((progress.downloaded / progress.total) * 100));
});

const aiConfig = ref<AiSettings>({ ...DEFAULT_AI_SETTINGS });
const aiProvider = ref<AiProviderKind>('deepseek');
const aiSavedFullBookQa = ref(false);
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

async function saveUpdateRepoOnChange() {
  if (!updateRepo.value.trim()) return;
  const normalized = normalizeUpdateRepo(updateRepo.value);
  if (!normalized) {
    updateMessageTone.value = 'bad';
    updateMessage.value = 'GitHub 仓库格式应为 owner/repo，例如 yourname/ReadFlow。';
    return;
  }
  try {
    updateRepo.value = await saveUpdateRepo(normalized);
    if (updateMessageTone.value === 'bad') updateMessage.value = '';
  } catch (err) {
    updateMessageTone.value = 'bad';
    updateMessage.value = errorMessage(err, '保存更新仓库失败');
  }
}

async function checkUpdateAction() {
  if (updateBusy.value) return;
  const rawRepo = updateRepo.value.trim();
  if (!rawRepo) {
    updateMessageTone.value = 'bad';
    updateMessage.value = '请先填写 GitHub 仓库（owner/repo），例如 yourname/ReadFlow。';
    return;
  }
  const normalized = normalizeUpdateRepo(rawRepo);
  if (!normalized) {
    updateMessageTone.value = 'bad';
    updateMessage.value = 'GitHub 仓库格式应为 owner/repo，例如 yourname/ReadFlow。';
    return;
  }
  updateRepo.value = normalized;
  try {
    await saveUpdateRepo(normalized);
  } catch {
    /* 设置保存失败不阻断本次检查 */
  }
  updateChecking.value = true;
  updateInfo.value = null;
  downloadedUpdate.value = null;
  updateProgress.value = null;
  updateMessageTone.value = 'info';
  updateMessage.value = '正在从 GitHub 检查最新版本…';
  try {
    const info = await checkForUpdate(normalized, appVersion.value);
    updateInfo.value = info;
    updateMessageTone.value = 'ok';
    updateMessage.value = info.hasUpdate
      ? `发现新版本 v${info.latestVersion}`
      : `已是最新版本 v${info.currentVersion}`;
  } catch (err) {
    updateMessageTone.value = 'bad';
    updateMessage.value = `检查更新失败：${errorMessage(err, '请检查网络或仓库配置')}`;
  } finally {
    updateChecking.value = false;
  }
}

async function downloadAndInstallUpdateAction() {
  const info = updateInfo.value;
  const asset = info?.asset;
  if (!info || !asset || updateDownloading.value) return;
  const confirmed = await ui.askConfirm({
    title: '下载并更新 ReadFlow',
    message: `将下载 v${info.latestVersion} 安装包，下载完成后自动关闭 ReadFlow、静默安装更新并重新启动。安装包未做代码签名，Windows 可能提示“未知发布者”；如弹出管理员授权（UAC）请选择“是”。`,
    confirmText: '下载并更新',
  });
  if (!confirmed) return;
  updateDownloading.value = true;
  downloadedUpdate.value = null;
  updateProgress.value = { downloaded: 0, total: asset.size };
  updateMessageTone.value = 'info';
  updateMessage.value = `正在下载 ${asset.name}…`;
  try {
    const result = await downloadUpdate(updateRepo.value, asset, (progress) => {
      updateProgress.value = progress;
    });
    downloadedUpdate.value = result;
    updateMessageTone.value = 'ok';
    updateMessage.value = result.sha256Verified
      ? '更新包已下载并通过 SHA-256 校验，正在准备重启更新…'
      : '更新包已下载，正在准备重启更新…';
    ui.toast('下载完成，即将重启并更新', 'success');
  } catch (err) {
    updateProgress.value = null;
    updateMessageTone.value = 'bad';
    updateMessage.value = `下载更新失败：${errorMessage(err, '请稍后重试')}`;
    ui.toast('下载更新失败', 'error');
    return;
  } finally {
    updateDownloading.value = false;
  }
  await runUpdateInstaller(downloadedUpdate.value);
}

async function runUpdateInstaller(file: DownloadedUpdate | null) {
  if (!file) return;
  try {
    await launchUpdateInstaller(file.path);
    updateMessageTone.value = 'ok';
    updateMessage.value = '正在退出并安装更新，安装完成后将自动重新启动 ReadFlow…';
    ui.toast('正在重启并更新', 'success');
  } catch (err) {
    updateMessageTone.value = 'bad';
    updateMessage.value = `无法启动更新安装程序：${errorMessage(err, '请稍后重试或手动打开更新文件')}`;
    ui.toast('无法启动更新安装程序', 'error');
  }
}

async function installUpdateAction() {
  const file = downloadedUpdate.value;
  if (!file) return;
  const confirmed = await ui.askConfirm({
    title: '重启并更新 ReadFlow',
    message: `即将关闭 ReadFlow，自动安装 ${file.name} 并在安装完成后重新启动。安装包未做代码签名，Windows 可能提示“未知发布者”；如弹出管理员授权（UAC）请选择“是”。`,
    confirmText: '重启并更新',
  });
  if (!confirmed) return;
  await runUpdateInstaller(file);
}

async function openUpdateRelease() {
  const url = updateInfo.value?.htmlUrl;
  if (!url) return;
  try {
    await openUrl(url);
  } catch {
    ui.toast('无法打开发布页面', 'error');
  }
}

const themes: Array<{ key: Theme; label: string; desc: string }> = [
  { key: 'light', label: '明亮', desc: '浅灰白' },
  { key: 'dark', label: '暗色', desc: '深灰' },
  { key: 'warm', label: '暖色', desc: '纸感暖白' },
];

const dbPath = computed(() => (dataDir.value ? `${dataDir.value}\\readflow.db` : '读取中…'));
const coversPath = computed(() => (dataDir.value ? `${dataDir.value}\\covers` : '读取中…'));
const copyDirPath = computed(() => booksDir.value?.dir || '读取中…');
const copyDirLabel = computed(() =>
  booksDir.value ? COPY_LOCATION_LABEL[booksDir.value.location] : '',
);

onMounted(async () => {
  try {
    libraryInfo.value = await getLibraryInfo();
    dataDir.value = libraryInfo.value.dataRoot;
  } catch {
    dataDir.value = '';
  }
  try {
    booksDir.value = await getBooksDirInfo();
  } catch {
    booksDir.value = null;
  }
  try {
    void loadRemovedData();
  } catch {
    /* 忽略 */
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
    const savedRepo = await loadUpdateRepo();
    if (!updateRepoTouched.value) updateRepo.value = savedRepo;
  } catch {
    /* 更新源读取失败不阻塞设置页 */
  }
  try {
    aiConfig.value = await loadAiSettings();
    aiSavedFullBookQa.value = aiConfig.value.fullBookQa === true;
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
    ui.toast(`导出备份失败：${errorMessage(err)}`, 'error');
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
    ui.toast(`准备恢复失败：${errorMessage(err)}`, 'error');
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
  const evidenceBudget = Number(aiConfig.value.evidenceBudget);
  if (!Number.isFinite(evidenceBudget) || evidenceBudget < 1000 || evidenceBudget > 16000) {
    return '证据预算需要在 1000–16000 之间';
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
  if (aiConfig.value.fullBookQa && !aiSavedFullBookQa.value) {
    const ok = await ui.askConfirm({
      title: '开启全书问答',
      message:
        '开启后，直接提问会在本机检索整本书，并把命中的原文片段发送给所配置的 AI 服务作为回答依据；需要扩大检索时，还会额外发送你的问题、已命中章节标题与未覆盖词（不含正文段落）。关闭时保持原有行为：只发送选中文字与章节上下文。',
      confirmText: '开启',
    });
    if (!ok) return;
  }
  aiSaveBusy.value = true;
  try {
    const pendingKey = aiKeyInput.value.trim();
    const saved = await saveAiSettings({ ...aiConfig.value, provider: aiProvider.value });
    aiConfig.value = saved;
    aiSavedFullBookQa.value = saved.fullBookQa === true;
    if (pendingKey) {
      await setAiKey(pendingKey);
      aiKeyInput.value = '';
      await refreshKeyState();
    }
    ui.toast(pendingKey ? '配置与 API Key 已保存' : '配置已保存', 'success');
    await testAiProvider();
  } catch (err) {
    ui.toast(`保存失败：${errorMessage(err)}`, 'error');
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
    ui.toast(`删除 API Key 失败：${errorMessage(err)}`, 'error');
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
      message: errorMessage(err),
    };
    ui.toast(`连接失败：${errorMessage(err)}`, 'error');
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

async function revealCopyDir() {
  if (!booksDir.value?.dir) return;
  try {
    await openPath(booksDir.value.dir);
  } catch {
    ui.toast('无法打开书籍副本目录', 'error');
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
        <p>
          连接 OpenAI 兼容服务。只有主动提问时才会发送内容：解释/翻译/总结发送选中文字与章节上下文；开启「全书问答」后，提问会发送问题与检索命中的原文片段，需要扩大检索时还会额外发送已命中章节标题与未覆盖词（不含正文）。
        </p>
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
          <label class="ai-field">
            <span>证据预算（tokens）</span>
            <input
              v-model.number="aiConfig.evidenceBudget"
              class="settings-input"
              type="number"
              min="1000"
              max="16000"
              step="500"
            />
            <small>全书问答时，最多把多少检索证据发给模型。</small>
          </label>
        </div>
        <label class="ai-toggle">
          <input v-model="aiConfig.fullBookQa" type="checkbox" />
          <span>
            <strong>全书问答（检索整本书作为依据）</strong>
            <small>
              默认关闭。开启后，直接提问会在本机检索整本书，回答用 [n] 标注原文引用并可点击跳回原位置；需要扩大检索时，问题、已命中章节标题与未覆盖词会额外发送给 AI 服务。
            </small>
          </span>
        </label>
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
        <div class="path-row">
          <HardDrive :size="16" />
          <div>
            <span class="path-label">书籍副本目录</span>
            <span class="path-text">{{ copyDirPath }}</span>
            <span v-if="copyDirLabel" class="path-note">位于{{ copyDirLabel }}</span>
          </div>
          <button class="icon-btn" type="button" aria-label="打开书籍副本目录" @click="revealCopyDir">
            <FolderOpen :size="16" />
          </button>
        </div>
      </div>
      <p class="settings-hint">
        数据库、封面与设置都在数据目录。导入书籍时会复制一份到当前书库目录，原文件移动或删除后仍可阅读。
      </p>
      <div v-if="libraryInfo" class="settings-row">
        <div>
          <strong>书库位置</strong>
          <p class="path-text">{{ libraryInfo.libraryRoot }}</p>
          <p v-if="libraryInfo.isDefaultRoot" class="settings-hint">当前为默认位置</p>
          <p v-if="libraryInfo.lockedByOther" class="settings-hint">
            另一个 ReadFlow 窗口正在使用当前书库，请先关闭它再更改位置。
          </p>
          <p v-if="migration" class="settings-hint">
            {{ migrationStateLabel }}（已提交 {{ migrationCounts.committed }}，沿用 {{ migrationCounts.adopted }}，
            冲突 {{ migrationCounts.conflict }}，失败 {{ migrationCounts.failed }}，待处理 {{ migrationCounts.pending }}）
          </p>
        </div>
        <div class="settings-actions">
          <button
            class="btn btn-ghost"
            type="button"
            :disabled="libraryBusy || libraryInfo.lockedByOther"
            @click="changeLibraryLocation"
          >
            {{ libraryBusy ? '处理中…' : '更改书库位置' }}
          </button>
          <button
            v-if="migration?.state === 'running'"
            class="btn btn-ghost"
            type="button"
            :disabled="libraryBusy"
            @click="handleResumeMigration"
          >
            继续迁移
          </button>
          <button
            v-if="
              migration &&
              ['running', 'completed_pending_cleanup', 'rollback_required'].includes(migration.state)
            "
            class="btn btn-ghost"
            type="button"
            :disabled="libraryBusy"
            @click="handleRollbackMigration"
          >
            回滚迁移
          </button>
          <button
            v-if="migration?.state === 'completed_pending_cleanup'"
            class="btn btn-ghost"
            type="button"
            :disabled="libraryBusy"
            @click="handleCleanupOldCopies"
          >
            清理旧副本
          </button>
          <button
            class="btn btn-ghost"
            type="button"
            :disabled="libraryBusy || libraryInfo.lockedByOther"
            @click="handleRepairPaths"
          >
            修复书籍路径
          </button>
        </div>
      </div>
    </section>

    <section class="settings-section">
      <div class="settings-head">
        <h2>已移除的书籍</h2>
        <p>从书架移除不会删除阅读成果；这里可恢复或彻底删除。彻底删除后笔记仍可查阅，但原书关联失效。</p>
      </div>
      <div v-if="pendingPurges.length" class="settings-row">
        <div>
          <strong>待清理残留文件（{{ pendingPurges.length }}）</strong>
          <p v-for="item in pendingPurges" :key="item.id" class="path-text">
            {{ item.copyPath || item.coverPath || item.bookId }}
            <template v-if="item.lastError"> — {{ item.lastError }}</template>
          </p>
        </div>
        <div class="settings-actions">
          <button class="btn btn-ghost" type="button" :disabled="removedBusy" @click="handleRetryPending">
            重试清理
          </button>
        </div>
      </div>
      <p v-if="!removedBooks.length" class="settings-hint">暂无已移除的书籍。阅读成果会保留在书库中。</p>
      <div v-for="book in removedBooks" :key="book.id" class="settings-row">
        <div>
          <strong>{{ book.title }}</strong>
          <p>
            {{ book.author || '未知作者' }} · 占用 {{ formatBytes(book.fileSize) }} · 移除于
            {{ book.removedAt ? new Date(book.removedAt).toLocaleString() : '未知时间' }}
          </p>
        </div>
        <div class="settings-actions">
          <button
            class="btn btn-ghost"
            type="button"
            :disabled="removedBusy"
            @click="handleRestoreRemoved(book)"
          >
            恢复到书架
          </button>
          <button
            class="btn btn-danger-ghost"
            type="button"
            :disabled="removedBusy"
            @click="handlePurgeRemoved(book)"
          >
            彻底删除…
          </button>
        </div>
      </div>
      <div v-if="removedBooks.length" class="settings-row">
        <div>
          <strong>清理全部已移除的书籍</strong>
          <p>逐本彻底删除；单个失败不影响其他书籍。</p>
        </div>
        <button
          class="btn btn-danger-ghost"
          type="button"
          :disabled="removedBusy"
          @click="handleCleanupRemoved"
        >
          全部彻底删除…
        </button>
      </div>
    </section>

    <section class="settings-section">
      <div class="settings-head">
        <h2>备份与恢复</h2>
        <p>备份包含数据库、封面与设置，不含书籍文件（含副本）。</p>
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

    <section class="settings-section">
      <div class="settings-head">
        <h2>软件更新</h2>
        <p>从 GitHub Releases 检查版本并下载 Windows 安装包；仅支持公开仓库，需联网访问 GitHub。</p>
      </div>
      <label class="update-field">
        <span>更新源仓库（owner/repo）</span>
        <input
          v-model.trim="updateRepo"
          class="settings-input"
          type="text"
          spellcheck="false"
          placeholder="guohong-gh/ReadFlow"
          :disabled="updateBusy"
          @input="updateRepoTouched = true"
          @change="saveUpdateRepoOnChange"
        />
        <small>默认 guohong-gh/ReadFlow；也可粘贴 https://github.com/owner/repo 或改为自己的 fork，保存在本地 settings.json。</small>
      </label>
      <div class="settings-row">
        <div>
          <strong>当前版本 v{{ appVersion }}</strong>
          <p>
            检查最新正式 Release；若提供支持 Windows 的 .exe / .msi 安装包，可下载后直接启动安装。
          </p>
        </div>
        <button
          class="btn btn-ghost"
          type="button"
          :disabled="updateBusy"
          @click="checkUpdateAction"
        >
          <RefreshCw :size="15" />
          {{ updateChecking ? '正在检查…' : '检查更新' }}
        </button>
      </div>

      <p v-if="updateMessage" class="update-status" :class="`is-${updateMessageTone}`">
        {{ updateMessage }}
      </p>

      <div v-if="updateDownloading && updateProgress" class="update-progress">
        <div class="update-progress-track">
          <div class="update-progress-bar" :style="{ width: `${updateProgressPercent}%` }"></div>
        </div>
        <span>
          {{ formatUpdateBytes(updateProgress.downloaded) }} /
          {{ formatUpdateBytes(updateProgress.total) }}（{{ updateProgressPercent }}%）
        </span>
      </div>

      <div v-if="updateInfo?.hasUpdate" class="update-note">
        <div class="update-note-head">
          <div>
            <strong>
              {{ updateInfo.releaseName || `ReadFlow v${updateInfo.latestVersion}` }}
            </strong>
            <p class="update-meta">
              最新版本 v{{ updateInfo.latestVersion }}
              <template v-if="formatUpdateDate(updateInfo.publishedAt)">
                · {{ formatUpdateDate(updateInfo.publishedAt) }}
              </template>
            </p>
          </div>
          <button
            v-if="updateInfo.htmlUrl"
            class="btn btn-ghost"
            type="button"
            @click="openUpdateRelease"
          >
            <ExternalLink :size="14" /> 打开发布页
          </button>
        </div>
        <pre class="update-notes">{{ excerptReleaseNotes(updateInfo.releaseNotes) }}</pre>
        <div v-if="updateInfo.asset" class="update-asset">
          <div>
            <strong>{{ updateInfo.asset.name }}</strong>
            <p>
              {{ formatUpdateBytes(updateInfo.asset.size) }} ·
              {{ updateInfo.asset.sha256 ? '提供 SHA-256 校验' : '未提供 SHA-256 校验值' }}
            </p>
          </div>
          <button
            v-if="!downloadedUpdate"
            class="btn btn-primary"
            type="button"
            :disabled="updateDownloading"
            @click="downloadAndInstallUpdateAction"
          >
            <Download :size="15" />
            {{ updateDownloading ? '正在下载…' : '下载并更新' }}
          </button>
        </div>
        <p v-else class="update-asset-missing">
          该 Release 没有可用的 Windows 安装包（.exe / .msi），请到发布页手动下载。
        </p>
        <div v-if="downloadedUpdate" class="update-downloaded">
          <div>
            <strong>更新包已就绪</strong>
            <p>
              {{ downloadedUpdate.name }} · {{ formatUpdateBytes(downloadedUpdate.bytes) }} ·
              {{ downloadedUpdate.sha256Verified ? 'SHA-256 校验通过' : '未提供 SHA-256 校验' }}
            </p>
            <span class="update-path">点击右侧按钮后会自动关闭软件、静默安装并重新启动</span>
          </div>
          <button class="btn btn-primary" type="button" @click="installUpdateAction">
            重启并更新
          </button>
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
