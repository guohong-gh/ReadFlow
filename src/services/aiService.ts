import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { readSetting, writeSetting } from '@/services/settingsService';
import { inferProviderKind, providerOf, type AiProviderKind } from '@/services/aiProviders';
import { errorMessage } from '@/utils/error';
import type {
  AiErrorShape,
  AiProviderConfig,
  AiSettings,
  AiStreamDone,
} from '@/types';

const AI_SETTINGS_KEY = 'aiSettings';
const PROVIDER_ID = 'default';
const MIN_CONTEXT_BUDGET = 800;
const MAX_CONTEXT_BUDGET = 8000;
const MIN_EVIDENCE_BUDGET = 1000;
const MAX_EVIDENCE_BUDGET = 16000;

export const DEFAULT_AI_SETTINGS: AiSettings = {
  providerId: PROVIDER_ID,
  provider: 'deepseek',
  baseUrl: providerOf('deepseek').baseUrl,
  model: providerOf('deepseek').defaultModel,
  temperature: 0.3,
  maxOutputTokens: providerOf('deepseek').defaultMaxOutputTokens,
  contextBudget: 2000,
  evidenceBudget: 4000,
  fullBookQa: false,
  thinkingMode: 'auto',
};

export class AiRequestError extends Error {
  readonly code: string;
  readonly detail?: string;
  readonly retryable: boolean;

  constructor(shape: AiErrorShape) {
    super(shape.message || 'AI 请求失败');
    this.name = 'AiRequestError';
    this.code = shape.code || 'AI_ERROR';
    this.detail = shape.detail;
    this.retryable = shape.retryable ?? true;
  }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

export function normalizeAiSettings(input: Partial<AiSettings> | null | undefined): AiSettings {
  const baseUrl =
    typeof input?.baseUrl === 'string' && input.baseUrl.trim() ? input.baseUrl.trim() : DEFAULT_AI_SETTINGS.baseUrl;
  const provider: AiProviderKind =
    input?.provider === 'deepseek' || input?.provider === 'custom' ? input.provider : inferProviderKind(baseUrl);
  return {
    providerId: PROVIDER_ID,
    provider,
    baseUrl,
    model: typeof input?.model === 'string' && input.model.trim() ? input.model.trim() : DEFAULT_AI_SETTINGS.model,
    temperature: clampNumber(input?.temperature, 0, 2, DEFAULT_AI_SETTINGS.temperature),
    maxOutputTokens: Math.round(
      clampNumber(input?.maxOutputTokens, 1, 8192, DEFAULT_AI_SETTINGS.maxOutputTokens),
    ),
    contextBudget: Math.round(
      clampNumber(input?.contextBudget, MIN_CONTEXT_BUDGET, MAX_CONTEXT_BUDGET, DEFAULT_AI_SETTINGS.contextBudget),
    ),
    evidenceBudget: Math.round(
      clampNumber(
        input?.evidenceBudget,
        MIN_EVIDENCE_BUDGET,
        MAX_EVIDENCE_BUDGET,
        DEFAULT_AI_SETTINGS.evidenceBudget ?? 4000,
      ),
    ),
    fullBookQa: input?.fullBookQa === true,
    thinkingMode: input?.thinkingMode === 'disabled' ? 'disabled' : 'auto',
  };
}

export async function loadAiSettings(): Promise<AiSettings> {
  return normalizeAiSettings(await readSetting<Partial<AiSettings> | null>(AI_SETTINGS_KEY, null));
}

export async function saveAiSettings(settings: AiSettings): Promise<AiSettings> {
  const normalized = normalizeAiSettings(settings);
  await writeSetting(AI_SETTINGS_KEY, normalized);
  return normalized;
}

export function providerConfig(settings: AiSettings): AiProviderConfig {
  const disableThinking = settings.provider === 'deepseek' && settings.thinkingMode === 'disabled';
  return {
    providerId: settings.providerId,
    baseUrl: settings.baseUrl,
    model: settings.model,
    temperature: settings.temperature,
    maxOutputTokens: settings.maxOutputTokens,
    ...(disableThinking ? { thinking: 'disabled' as const } : {}),
  };
}

export function aiErrorShape(error: unknown): AiErrorShape {
  if (error instanceof AiRequestError) {
    return { code: error.code, message: error.message, detail: error.detail, retryable: error.retryable };
  }
  if (error && typeof error === 'object') {
    const shape = error as Partial<AiErrorShape>;
    if (typeof shape.code === 'string' && typeof shape.message === 'string') {
      return {
        code: shape.code,
        message: shape.message,
        detail: shape.detail,
        retryable: shape.retryable ?? true,
      };
    }
  }
  return {
    code: 'AI_ERROR',
    message: errorMessage(error, 'AI 请求失败'),
    retryable: true,
  };
}

export function hasAiKey(providerId = PROVIDER_ID): Promise<boolean> {
  return invoke<boolean>('secret_has', { providerId });
}

/** 返回掩码后的 Key 提示（如 ••••abcd）；未保存时为 null。 */
export function getAiKeyHint(providerId = PROVIDER_ID): Promise<string | null> {
  return invoke<string | null>('secret_hint', { providerId });
}

export function setAiKey(value: string, providerId = PROVIDER_ID): Promise<void> {
  return invoke('secret_set', { providerId, value });
}

export function deleteAiKey(providerId = PROVIDER_ID): Promise<void> {
  return invoke('secret_delete', { providerId });
}

export async function testAiConnection(settings: AiSettings): Promise<{ ok: boolean; latencyMs: number; modelEcho: string | null }> {
  return invoke('ai_test', { input: { config: providerConfig(settings) } });
}

export interface AiChatStream {
  requestId: string;
  done: Promise<AiStreamDone>;
  cancel: () => Promise<void>;
}

export interface StartAiChatInput {
  settings: AiSettings;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  onDelta: (delta: string) => void;
}

interface DeltaEvent {
  delta: string;
}

export async function startAiChat(input: StartAiChatInput): Promise<AiChatStream> {
  const requestId = crypto.randomUUID();
  let unlisteners: UnlistenFn[] = [];
  let settled = false;
  let resolveDone: (value: AiStreamDone) => void = () => undefined;
  let rejectDone: (reason?: unknown) => void = () => undefined;
  const done = new Promise<AiStreamDone>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const cleanup = () => {
    for (const unlisten of unlisteners) {
      try {
        unlisten();
      } catch {
        /* 监听已释放 */
      }
    }
    unlisteners = [];
  };

  const fail = (error: unknown) => {
    if (settled) return;
    settled = true;
    cleanup();
    rejectDone(new AiRequestError(aiErrorShape(error)));
  };

  try {
    unlisteners = await Promise.all([
      listen<DeltaEvent>(`ai://delta/${requestId}`, (event) => {
        if (!settled && typeof event.payload?.delta === 'string') input.onDelta(event.payload.delta);
      }),
      listen<AiStreamDone>(`ai://done/${requestId}`, (event) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveDone({
          finishReason: event.payload?.finishReason ?? 'stop',
          usage: event.payload?.usage ?? null,
        });
      }),
      listen<AiErrorShape>(`ai://error/${requestId}`, (event) => {
        fail(event.payload);
      }),
    ]);
    await invoke('ai_stream', {
      input: {
        requestId,
        config: providerConfig(input.settings),
        messages: input.messages,
      },
    });
  } catch (error) {
    fail(error);
    throw error instanceof AiRequestError ? error : new AiRequestError(aiErrorShape(error));
  }

  return {
    requestId,
    done,
    cancel: async () => {
      if (settled) return;
      try {
        await invoke('ai_cancel', { requestId });
      } catch {
        /* 取消失败不覆盖原始错误 */
      }
    },
  };
}
