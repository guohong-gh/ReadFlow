import { invoke } from '@tauri-apps/api/core';

export interface AppPathsInfo {
  dataRoot: string;
  dbPath: string;
  dbUrl: string;
  settingsPath: string;
  installDir: string;
}

let infoPromise: Promise<AppPathsInfo> | null = null;

export function getAppPaths(): Promise<AppPathsInfo> {
  if (!infoPromise) {
    infoPromise = invoke<AppPathsInfo>('app_paths_info').catch((err) => {
      infoPromise = null;
      throw err;
    });
  }
  return infoPromise;
}