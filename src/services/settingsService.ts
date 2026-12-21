import { load, type Store } from '@tauri-apps/plugin-store';
import { getAppPaths } from '@/services/appPaths';

let storePromise: Promise<Store> | null = null;

export function getSettingsStore(): Promise<Store> {
  if (!storePromise) {
    storePromise = getAppPaths()
      .then((info) => load(info.settingsPath || 'settings.json', { autoSave: true }))
      .catch((err) => {
        storePromise = null;
        throw err;
      });
  }
  return storePromise;
}

export async function readSetting<T>(key: string, fallback: T): Promise<T> {
  try {
    const store = await getSettingsStore();
    const value = await store.get<T>(key);
    return value === null || value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

export async function writeSetting<T>(key: string, value: T): Promise<void> {
  const store = await getSettingsStore();
  await store.set(key, value);
  await store.save();
}
