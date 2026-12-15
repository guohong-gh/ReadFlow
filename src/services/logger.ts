import { invoke } from '@tauri-apps/api/core';
import type { App } from 'vue';
import { errorMessage } from '@/utils/error';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

function send(level: LogLevel, target: string, message: string, context?: Record<string, unknown>) {
  if (!message) return;
  void invoke('log_event', {
    level,
    target,
    message: message.slice(0, 2000),
    context,
  }).catch(() => {
    /* 日志写入失败不能影响主流程。 */
  });
}

export function logError(target: string, message: string, context?: Record<string, unknown>) {
  send('error', target, message, context);
}

export function installErrorLogging(app: App) {
  window.addEventListener('error', (event) => {
    const stack = event.error instanceof Error ? event.error.stack?.slice(0, 2000) : undefined;
    send('error', 'window', event.message || '未捕获异常', {
      filename: event.filename,
      line: event.lineno,
      column: event.colno,
      stack,
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    send('error', 'promise', errorMessage(event.reason));
  });
  app.config.errorHandler = (err, _instance, info) => {
    send('error', 'vue', errorMessage(err), { info });
    console.error(err);
  };
}