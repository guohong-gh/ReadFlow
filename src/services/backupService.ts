import { invoke } from '@tauri-apps/api/core';
import { getDb } from '@/database/db';

export interface BackupManifest {
  formatVersion: 1;
  appVersion: string;
  createdAt: string;
  bookCount: number;
  annotationCount: number;
}

export interface BackupInfo {
  path: string;
  formatVersion: number;
  appVersion: string | null;
  createdAt: string | null;
  bookCount: number;
  annotationCount: number;
  sizeBytes: number;
  coversIncluded: boolean;
  settingsIncluded: boolean;
}

export interface RestoreResult {
  ok: boolean;
  message: string;
  detail?: string | null;
  restoredAt?: number;
  sourceDir?: string | null;
  safetyBackup?: string | null;
}

function sqlPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/'/g, "''");
}

function backupFolderName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `ReadFlow 备份 ${day} ${time}`;
}

async function countAllAnnotations(): Promise<number> {
  const db = await getDb();
  const rows = await db.select<Array<{ count: number }>>(
    'SELECT COUNT(*) AS count FROM annotations',
  );
  return Number(rows[0]?.count ?? 0);
}

export async function createBackup(
  parentDir: string,
  options: { appVersion: string; bookCount: number },
): Promise<BackupInfo> {
  const stage = await invoke<string>('backup_stage_path');
  const db = await getDb();
  await db.execute(`VACUUM INTO '${sqlPath(stage)}'`);
  const annotationCount = await countAllAnnotations();
  const manifest: BackupManifest = {
    formatVersion: 1,
    appVersion: options.appVersion,
    createdAt: new Date().toISOString(),
    bookCount: options.bookCount,
    annotationCount,
  };
  const destination = `${parentDir.replace(/[\\/]+$/, '')}\\${backupFolderName()}`;
  const result = await invoke<string>('backup_finalize', {
    destDir: destination,
    manifest,
  });
  return validateBackup(result);
}

export function validateBackup(dir: string): Promise<BackupInfo> {
  return invoke<BackupInfo>('backup_validate', { dir });
}

export async function prepareRestore(dir: string): Promise<BackupInfo> {
  return invoke<BackupInfo>('backup_restore_prepare', { dir });
}

export async function takeRestoreResult(): Promise<RestoreResult | null> {
  return invoke<RestoreResult | null>('backup_take_restore_result');
}

export function hasPendingRestore(): Promise<boolean> {
  return invoke<boolean>('backup_has_pending_restore');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatBackupDate(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
