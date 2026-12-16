import { invoke } from '@tauri-apps/api/core';

/**
 * 文本缓存键：格式+版本+书 id+内容哈希前缀，纯 ASCII，与 Rust 侧 sanitize_id 白名单一致。
 * 阅读页与跨书定位共用同一个键，保证缓存可互相复用。
 */
export function textCacheKey(
  format: string,
  id: string,
  contentHash: string | null | undefined,
): string {
  const safePart = (raw: string | null | undefined) => (raw ?? '').replace(/[^A-Za-z0-9_-]/g, '');
  return `${format}-v1-${safePart(id)}${contentHash ? `-${safePart(contentHash).slice(0, 12)}` : ''}`.slice(0, 64);
}

/**
 * 文本定位缓存读写：落在 app_data_dir/textcache/（与 covers/ 同级，不纳入备份）。
 * 缓存只是加速手段，任何失败都按「未命中/跳过写入」静默处理，不影响定位本身。
 */
export async function readTextCache(key: string): Promise<string | null> {
  try {
    const content = await invoke<string | null>('textcache_read', { key });
    return typeof content === 'string' && content ? content : null;
  } catch {
    return null;
  }
}

export async function writeTextCache(key: string, data: string): Promise<boolean> {
  try {
    await invoke('textcache_write', { key, data });
    return true;
  } catch {
    return false;
  }
}

export async function deleteTextCache(key: string): Promise<void> {
  try {
    await invoke('textcache_delete', { key });
  } catch {
    /* 忽略：缓存删除失败不影响阅读 */
  }
}