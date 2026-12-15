/** Tauri 命令返回的错误对象通常是 `{ code, message, detail }`，不是 Error 实例。 */
export interface AppErrorShape {
  code?: string;
  message?: string;
  detail?: string;
  retryable?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/**
 * 从任意错误值中提取可读文案，避免把错误对象显示成 `[object Object]`。
 * 依次尝试 Error.message、对象 message / error / detail，最后回退到错误码。
 */
export function errorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (typeof error === 'string') return error.trim() || fallback;
  if (error instanceof Error) return error.message.trim() || fallback;
  if (!isRecord(error)) return fallback;

  for (const key of ['message', 'error', 'detail']) {
    const text = textOf(error[key]);
    if (text) return text;
  }

  const nested = error.error;
  if (isRecord(nested)) {
    const text = errorMessage(nested, '');
    if (text) return text;
  }

  const code = textOf(error.code);
  return code ? `操作失败（${code}）` : fallback;
}

/** 读取错误码；没有合法字符串错误码时返回空串。 */
export function errorCode(error: unknown): string {
  return isRecord(error) ? textOf(error.code) : '';
}