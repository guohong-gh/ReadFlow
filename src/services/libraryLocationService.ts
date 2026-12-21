import { invoke } from '@tauri-apps/api/core';

export type MigrationState =
  | 'running'
  | 'completed_pending_cleanup'
  | 'completed_cleaned'
  | 'rollback_required'
  | 'rolled_back';

export interface MigrationItem {
  bookId: string;
  title: string;
  from: string;
  to: string;
  oldSha: string | null;
  newSha: string | null;
  state: string;
  lastError: string | null;
}

export interface MigrationLog {
  version: number;
  migrationId: string;
  state: MigrationState;
  sourceRoot: string;
  targetRoot: string;
  cleanupAfter: number;
  createdAt: number;
  updatedAt: number;
  snapshotPre: string | null;
  snapshotPost: string | null;
  preConfigBackup: string | null;
  r0Legacy: boolean;
  items: MigrationItem[];
}

export interface MigrationSummary {
  state: MigrationState;
  committed: number;
  adopted: number;
  conflicts: number;
  failed: number;
  pending: number;
  cleanupAfter: number;
  log: MigrationLog;
}

export interface LibraryInfo {
  dataRoot: string;
  installDir: string;
  configPath: string;
  libraryRoot: string;
  defaultRoot: string;
  isDefaultRoot: boolean;
  lockedByOther: boolean;
  migration: MigrationLog | null;
}

export function getLibraryInfo(): Promise<LibraryInfo> {
  return invoke<LibraryInfo>('library_info');
}

export function changeLibraryRoot(
  targetDir: string,
  mode: 'migrate' | 'future',
): Promise<MigrationSummary | { mode: string; root: string }> {
  return invoke('library_change_root', { targetDir, mode });
}

export function resumeLibraryMigration(): Promise<MigrationSummary> {
  return invoke('library_migration_resume');
}

export function rollbackLibraryMigration(): Promise<MigrationSummary> {
  return invoke('library_migration_rollback');
}

export function cleanupOldLibraryCopies(): Promise<MigrationSummary> {
  return invoke('library_migration_cleanup_old');
}

export function repairLibraryPaths(): Promise<number> {
  return invoke<number>('library_repair_paths');
}