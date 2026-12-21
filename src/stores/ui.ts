import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { readSetting, writeSetting } from '@/services/settingsService';

export type Theme = 'light' | 'dark' | 'warm';
export type ToastType = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
  actionLabel?: string;
  action?: () => void | Promise<void>;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

interface ConfirmState extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

export const useUiStore = defineStore('ui', () => {
  const theme = ref<Theme>('light');
  const detailBookId = ref<string | null>(null);
  const toasts = ref<ToastItem[]>([]);
  const confirmState = ref<ConfirmState | null>(null);
  let toastSeq = 0;

  function applyTheme(value: Theme) {
    document.documentElement.dataset.theme = value;
  }

  async function initTheme() {
    theme.value = await readSetting<Theme>('theme', 'light');
    applyTheme(theme.value);
  }

  async function setTheme(value: Theme) {
    theme.value = value;
    applyTheme(value);
    await writeSetting('theme', value);
  }

  function toast(
    message: string,
    type: ToastType = 'info',
    options?: { actionLabel?: string; action?: () => void | Promise<void>; duration?: number },
  ) {
    const id = ++toastSeq;
    toasts.value.push({
      id,
      message,
      type,
      actionLabel: options?.actionLabel,
      action: options?.action,
    });
    const duration = options?.duration ?? (options?.action ? 5000 : type === 'error' ? 3600 : 2400);
    window.setTimeout(() => {
      toasts.value = toasts.value.filter((item) => item.id !== id);
    }, duration);
  }

  function dismissToast(id: number) {
    toasts.value = toasts.value.filter((item) => item.id !== id);
  }

  function openDetail(bookId: string) {
    detailBookId.value = bookId;
  }

  function closeDetail() {
    detailBookId.value = null;
  }

  function askConfirm(options: ConfirmOptions): Promise<boolean> {
    return new Promise((resolve) => {
      confirmState.value = { ...options, resolve };
    });
  }

  function resolveConfirm(value: boolean) {
    confirmState.value?.resolve(value);
    confirmState.value = null;
  }

  const hasConfirm = computed(() => confirmState.value !== null);

  return {
    theme,
    detailBookId,
    toasts,
    confirmState,
    hasConfirm,
    initTheme,
    setTheme,
    toast,
    dismissToast,
    openDetail,
    closeDetail,
    askConfirm,
    resolveConfirm,
  };
});
