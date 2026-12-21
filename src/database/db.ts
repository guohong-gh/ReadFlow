import Database from '@tauri-apps/plugin-sql';
import { getAppPaths } from '@/services/appPaths';

let dbPromise: Promise<Database> | null = null;

export function getDb(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = getAppPaths()
      .then((info) => Database.load(info.dbUrl || 'sqlite:readflow.db'))
      .catch((err) => {
        dbPromise = null;
        throw err;
      });
  }
  return dbPromise;
}
