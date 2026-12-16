import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { readSetting, writeSetting } from './settingsService.ts';

export const UPDATE_REPO_KEY = 'updateRepo';
/** 默认更新源仓库；设置页可覆盖为其他公开仓库或 fork。 */
export const DEFAULT_UPDATE_REPO = 'guohong-gh/ReadFlow';

export interface UpdateAsset {
  name: string;
  size: number;
  url: string;
  sha256: string | null;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string | null;
  releaseNotes: string;
  publishedAt: string | null;
  htmlUrl: string;
  asset: UpdateAsset | null;
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
}

export interface DownloadedUpdate {
  path: string;
  name: string;
  bytes: number;
  sha256: string;
  sha256Verified: boolean;
}

/** 校验 GitHub 仓库配置：支持 owner/repo 或完整 GitHub 仓库链接，返回规范化 owner/repo。 */
export function normalizeUpdateRepo(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let value = trimmed;
  const linkPrefix = /^https?:\/\/github\.com\//i;
  if (linkPrefix.test(value)) {
    value = value.replace(linkPrefix, '');
  }
  value = value.replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = value.split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  const validPart = (part: string) =>
    part.length > 0 &&
    part.length <= 100 &&
    part !== '.' &&
    part !== '..' &&
    /^[A-Za-z0-9._-]+$/.test(part);
  if (!validPart(owner) || !validPart(repo)) return null;
  return `${owner}/${repo}`;
}

/** 字节数转可读文本（用于安装包大小与下载进度）。 */
export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知大小';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 展示 GitHub Release 同步的 ISO 时间；无效时返回空字符串。 */
export function formatUpdateDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('zh-CN');
}

/** 截断过长的 Release Notes，避免设置页被大段文本撑开。 */
export function excerptReleaseNotes(notes: string, max = 500): string {
  const text = notes.trim();
  if (!text) return '该版本没有提供更新说明。';
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

export async function loadUpdateRepo(): Promise<string> {
  const raw = await readSetting<string>(UPDATE_REPO_KEY, '');
  const value = typeof raw === 'string' ? raw.trim() : '';
  return value || DEFAULT_UPDATE_REPO;
}

export async function saveUpdateRepo(raw: string): Promise<string> {
  const normalized = normalizeUpdateRepo(raw);
  if (!normalized) {
    throw { code: 'UPDATE_REPO_INVALID', message: 'GitHub 仓库格式应为 owner/repo' };
  }
  await writeSetting(UPDATE_REPO_KEY, normalized);
  return normalized;
}

export async function checkForUpdate(repo: string, currentVersion: string): Promise<UpdateInfo> {
  const normalized = normalizeUpdateRepo(repo);
  if (!normalized) {
    throw { code: 'UPDATE_REPO_INVALID', message: '请先填写 GitHub 仓库（owner/repo）' };
  }
  return invoke<UpdateInfo>('update_check', {
    repo: normalized,
    currentVersion,
  });
}

/** 下载安装包到应用数据目录 `updates/`，并回报下载进度。 */
export async function downloadUpdate(
  repo: string,
  asset: UpdateAsset,
  onProgress?: (progress: UpdateProgress) => void,
): Promise<DownloadedUpdate> {
  const normalized = normalizeUpdateRepo(repo);
  if (!normalized) {
    throw { code: 'UPDATE_REPO_INVALID', message: '请先填写 GitHub 仓库（owner/repo）' };
  }
  let unlisten: (() => void) | null = null;
  try {
    unlisten = await listen<UpdateProgress>('update://progress', (event) => {
      const payload = event.payload;
      if (payload && Number.isFinite(payload.downloaded)) {
        onProgress?.({
          downloaded: Math.max(0, payload.downloaded),
          total: payload.total > 0 ? payload.total : asset.size,
        });
      }
    });
    return await invoke<DownloadedUpdate>('update_download', {
      repo: normalized,
      url: asset.url,
      assetName: asset.name,
      expectedSha256: asset.sha256,
    });
  } finally {
    unlisten?.();
  }
}

export async function launchUpdateInstaller(path: string): Promise<void> {
  await invoke('update_open_installer', { path });
}