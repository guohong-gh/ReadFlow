import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { readSetting, writeSetting } from './settingsService.ts';

export const DOWNLOAD_SOURCES_KEY = 'downloadSources';
export const ACTIVE_SOURCE_KEY = 'downloadSourceId';
export const DEFAULT_DOWNLOAD_SOURCE_ID = 'builtin:gutenberg';

export type DownloadSourceMode = 'file' | 'chapters';
export const ALLOWED_DOWNLOAD_EXTS = ['epub', 'pdf', 'txt', 'md'] as const;

export interface DownloadSourceFields {
  title: string;
  author?: string;
  cover?: string;
  id?: string;
  ext?: string;
  downloadUrl?: string;
}

/** 书源规则：内置源只有 id/name/builtin/mode；自定义源由 JSON 规则驱动。 */
export interface DownloadSourceRule {
  id: string;
  name: string;
  description?: string;
  builtin?: string;
  mode: DownloadSourceMode;
  headers?: Record<string, string>;
  search?: {
    url: string;
    items?: string;
    fields?: DownloadSourceFields;
    hasMore?: string;
  };
  download?: {
    url?: string;
    ext?: string;
  };
  chapters?: {
    url: string;
    items?: string;
    fields: { id: string; title: string };
  };
  content?: {
    url: string;
    text: string;
    html?: boolean;
  };
}

export interface DownloadSearchItem {
  id: string;
  title: string;
  author: string | null;
  cover: string | null;
  ext: string | null;
  downloadUrl: string | null;
  downloadable: boolean;
}

export interface DownloadSearchResult {
  page: number;
  hasMore: boolean;
  items: DownloadSearchItem[];
}

export type DownloadStage = 'downloading' | 'chapters' | 'done';

export interface DownloadProgress {
  taskId: string;
  stage: DownloadStage | string;
  done: number;
  total: number;
  message: string | null;
}

export interface DownloadOutcome {
  path: string;
  title: string;
  ext: string;
  bytes: number;
}

/** 内置公开书源：后端原生实现，无需网络配置。 */
export const BUILTIN_SOURCES: DownloadSourceRule[] = [
  {
    id: 'builtin:gutenberg',
    name: '古腾堡计划',
    description: 'Project Gutenberg 公版电子书（以英文为主），免注册，直接下载 EPUB（失败时回退 TXT）。',
    builtin: 'gutenberg',
    mode: 'file',
  },
];

export const FILE_SOURCE_TEMPLATE = JSON.stringify(
  {
    name: '示例：JSON 文件源',
    mode: 'file',
    search: {
      url: 'https://example.com/api/search?q={query}&page={page}',
      items: 'data.list',
      fields: {
        id: 'id',
        title: 'title',
        author: 'author',
        cover: 'cover',
        ext: 'format',
        downloadUrl: 'downloadUrl',
      },
      hasMore: 'data.hasMore',
    },
    download: { url: '{downloadUrl}' },
  },
  null,
  2,
);

export const CHAPTER_SOURCE_TEMPLATE = JSON.stringify(
  {
    name: '示例：JSON 章节源',
    mode: 'chapters',
    headers: {},
    search: {
      url: 'https://example.com/api/search?q={query}&page={page}',
      items: 'data.list',
      fields: { id: 'bookId', title: 'bookName', author: 'author', cover: 'cover' },
    },
    chapters: {
      url: 'https://example.com/api/book/{id}/chapters',
      items: 'data.chapters',
      fields: { id: 'chapterId', title: 'title' },
    },
    content: {
      url: 'https://example.com/api/chapter/{chapterId}',
      text: 'data.content',
      html: false,
    },
  },
  null,
  2,
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function isHttpUrlTemplate(value: string): boolean {
  return /^https?:\/\/\S+/i.test(value);
}

function normalizeFields(raw: unknown, withDownloadUrl: boolean): DownloadSourceFields | string {
  if (!isRecord(raw)) return '缺少 search.fields 字段映射';
  const title = optionalText(raw.title);
  if (!title) return '缺少 search.fields.title（书名提取路径）';
  const fields: DownloadSourceFields = { title };
  const author = optionalText(raw.author);
  const cover = optionalText(raw.cover);
  const id = optionalText(raw.id);
  const ext = optionalText(raw.ext);
  if (author) fields.author = author;
  if (cover) fields.cover = cover;
  if (id) fields.id = id;
  // fields.ext 是「文件格式字段」的取值路径（例如 API 返回 format: "epub"），
  // 真正的格式校验在下载时按内容决定。
  if (ext) fields.ext = ext;
  if (withDownloadUrl) {
    const downloadUrl = optionalText(raw.downloadUrl);
    if (downloadUrl) fields.downloadUrl = downloadUrl;
  }
  return fields;
}

export type CustomSourceValidation =
  | { ok: true; source: DownloadSourceRule }
  | { ok: false; error: string };

/** 校验并规范化用户填入的书源 JSON（纯函数，便于回归测试）。 */
export function validateCustomSource(input: unknown): CustomSourceValidation {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return { ok: false, error: '不是有效的 JSON，请检查括号与逗号' };
    }
  }
  if (!isRecord(raw)) return { ok: false, error: '书源必须是一个 JSON 对象' };

  const name = optionalText(raw.name);
  if (!name) return { ok: false, error: '请填写书源名称 name' };
  if (name.length > 40) return { ok: false, error: '书源名称不能超过 40 个字' };

  const mode = raw.mode === 'file' || raw.mode === 'chapters' ? raw.mode : null;
  if (!mode) return { ok: false, error: 'mode 只能是 file（直接下载文件）或 chapters（逐章抓取）' };

  const source: DownloadSourceRule = {
    id: '',
    name,
    mode,
  };
  const description = optionalText(raw.description);
  if (description) source.description = description.slice(0, 200);

  if (isRecord(raw.headers)) {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw.headers)) {
      const headerName = key.trim();
      const headerValue = typeof value === 'string' ? value.trim() : '';
      if (headerName && headerValue) headers[headerName] = headerValue;
    }
    if (Object.keys(headers).length) source.headers = headers;
  }

  if (!isRecord(raw.search)) return { ok: false, error: '缺少 search 搜索规则' };
  const searchUrl = optionalText(raw.search.url);
  if (!searchUrl) return { ok: false, error: '缺少 search.url（搜索地址模板）' };
  if (!isHttpUrlTemplate(searchUrl)) {
    return { ok: false, error: 'search.url 必须以 http:// 或 https:// 开头' };
  }
  const fields = normalizeFields(raw.search.fields, mode === 'file');
  if (typeof fields === 'string') return { ok: false, error: fields };
  source.search = { url: searchUrl, fields };
  const items = optionalText(raw.search.items);
  if (items) source.search.items = items;
  const hasMore = optionalText(raw.search.hasMore);
  if (hasMore) source.search.hasMore = hasMore;

  if (mode === 'file') {
    const downloadUrl = isRecord(raw.download) ? optionalText(raw.download.url) : undefined;
    const ext = isRecord(raw.download) ? optionalText(raw.download.ext)?.toLowerCase() : undefined;
    if (downloadUrl && !isHttpUrlTemplate(downloadUrl) && !downloadUrl.startsWith('{')) {
      return { ok: false, error: 'download.url 必须以 http:// 或 https:// 开头，或使用 {downloadUrl} 模板' };
    }
    if (ext && !(ALLOWED_DOWNLOAD_EXTS as readonly string[]).includes(ext)) {
      return { ok: false, error: 'download.ext 只能是 epub / pdf / txt / md' };
    }
    if (downloadUrl || ext) {
      source.download = {};
      if (downloadUrl) source.download.url = downloadUrl;
      if (ext) source.download.ext = ext;
    } else if (!fields.downloadUrl) {
      return {
        ok: false,
        error: '文件型书源需要 download.url（下载地址模板）或 search.fields.downloadUrl 之一',
      };
    }
    return { ok: true, source };
  }

  if (!isRecord(raw.chapters)) return { ok: false, error: '章节型书源缺少 chapters 目录规则' };
  const chaptersUrl = optionalText(raw.chapters.url);
  if (!chaptersUrl) return { ok: false, error: '缺少 chapters.url（目录地址模板）' };
  if (!isHttpUrlTemplate(chaptersUrl)) {
    return { ok: false, error: 'chapters.url 必须以 http:// 或 https:// 开头' };
  }
  if (!isRecord(raw.chapters.fields)) return { ok: false, error: '缺少 chapters.fields 字段映射' };
  const chapterId = optionalText(raw.chapters.fields.id);
  const chapterTitle = optionalText(raw.chapters.fields.title);
  if (!chapterId || !chapterTitle) {
    return { ok: false, error: 'chapters.fields 需要同时填写 id 与 title' };
  }
  source.chapters = { url: chaptersUrl, fields: { id: chapterId, title: chapterTitle } };
  const chapterItems = optionalText(raw.chapters.items);
  if (chapterItems) source.chapters.items = chapterItems;

  if (!isRecord(raw.content)) return { ok: false, error: '章节型书源缺少 content 正文规则' };
  const contentUrl = optionalText(raw.content.url);
  if (!contentUrl) return { ok: false, error: '缺少 content.url（正文地址模板）' };
  if (!isHttpUrlTemplate(contentUrl)) {
    return { ok: false, error: 'content.url 必须以 http:// 或 https:// 开头' };
  }
  const contentText = optionalText(raw.content.text);
  if (!contentText) return { ok: false, error: '缺少 content.text（正文提取路径）' };
  source.content = { url: contentUrl, text: contentText, html: raw.content.html === true };
  return { ok: true, source };
}

/** 把保存的自定义书源列表（可能被手工改坏）过滤成合法书源。 */
export function parseStoredSources(raw: unknown): DownloadSourceRule[] {
  if (!Array.isArray(raw)) return [];
  const sources: DownloadSourceRule[] = [];
  for (const entry of raw) {
    const checked = validateCustomSource(entry);
    if (!checked.ok) continue;
    const id = isRecord(entry) ? optionalText(entry.id) : undefined;
    sources.push({ ...checked.source, id: id ?? `custom-${sources.length + 1}` });
  }
  return sources;
}

export function sourceModeLabel(mode: DownloadSourceMode): string {
  return mode === 'chapters' ? '章节抓取' : '文件下载';
}

export function formatDownloadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 计算下载进度百分比：章节模式按章节数，文件模式按字节数；未知总量返回 0。 */
export function downloadPercent(progress: DownloadProgress | null): number {
  if (!progress || progress.total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((progress.done / progress.total) * 100)));
}

export async function loadCustomSources(): Promise<DownloadSourceRule[]> {
  const raw = await readSetting<unknown>(DOWNLOAD_SOURCES_KEY, []);
  return parseStoredSources(raw);
}

export async function saveCustomSources(sources: DownloadSourceRule[]): Promise<void> {
  await writeSetting(DOWNLOAD_SOURCES_KEY, sources);
}

export async function loadAllSources(): Promise<DownloadSourceRule[]> {
  const custom = await loadCustomSources();
  return [...BUILTIN_SOURCES, ...custom];
}

export async function loadActiveSourceId(): Promise<string> {
  return readSetting<string>(ACTIVE_SOURCE_KEY, DEFAULT_DOWNLOAD_SOURCE_ID);
}

export async function saveActiveSourceId(id: string): Promise<void> {
  await writeSetting(ACTIVE_SOURCE_KEY, id);
}

export async function searchDownloadSource(
  source: DownloadSourceRule,
  query: string,
  page = 1,
): Promise<DownloadSearchResult> {
  return invoke<DownloadSearchResult>('download_search', { source, query, page });
}

/** 启动下载任务；进度通过 `download://progress` 事件回调。 */
export async function startDownload(
  taskId: string,
  source: DownloadSourceRule,
  item: DownloadSearchItem,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<DownloadOutcome> {
  let unlisten: (() => void) | null = null;
  try {
    unlisten = await listen<DownloadProgress>('download://progress', (event) => {
      const payload = event.payload;
      if (payload && payload.taskId === taskId) onProgress?.(payload);
    });
    return await invoke<DownloadOutcome>('download_start', { taskId, source, book: item });
  } finally {
    unlisten?.();
  }
}

export async function cancelDownload(taskId: string): Promise<void> {
  await invoke('download_cancel', { taskId });
}

export async function cleanupDownload(path: string): Promise<void> {
  try {
    await invoke('download_cleanup', { path });
  } catch {
    /* 清理失败不影响已入库的书籍 */
  }
}

export async function fetchRemoteCover(url: string): Promise<string | null> {
  try {
    return await invoke<string | null>('download_fetch_cover', { url });
  } catch {
    return null;
  }
}