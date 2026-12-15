import type { AiProviderKind } from '@/types';

export type { AiProviderKind };

export interface AiModelOption {
  id: string;
  label: string;
}

export interface AiProviderPreset {
  kind: AiProviderKind;
  name: string;
  baseUrl: string;
  models: AiModelOption[];
  defaultModel: string;
  defaultMaxOutputTokens: number;
  hint: string;
}

/**
 * 目前只内置 DeepSeek。新增服务商时在 AI_PROVIDERS 里加一项，
 * 设置页的「服务商 / 模型」下拉会自动出现对应选项。
 */
export const AI_PROVIDERS: AiProviderPreset[] = [
  {
    kind: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    models: [
      { id: 'deepseek-flash', label: 'deepseek-flash（V4.1 Flash，日常阅读）' },
      { id: 'deepseek-v4-pro', label: 'deepseek-v4-pro（V4 Pro，更重推理）' },
    ],
    defaultModel: 'deepseek-flash',
    defaultMaxOutputTokens: 4096,
    hint: '官方接口，地址已预设。',
  },
];

export const CUSTOM_PROVIDER: AiProviderPreset = {
  kind: 'custom',
  name: '自定义（OpenAI 兼容）',
  baseUrl: 'https://api.openai.com/v1',
  models: [],
  defaultModel: '',
  defaultMaxOutputTokens: 1200,
  hint: '兼容 /chat/completions 的服务。',
};

export function providerOf(kind: AiProviderKind): AiProviderPreset {
  return AI_PROVIDERS.find((item) => item.kind === kind) ?? CUSTOM_PROVIDER;
}

/** 由已保存的 baseUrl 推断服务商，旧配置（OpenAI 默认值）会落到「自定义」。 */
export function inferProviderKind(baseUrl: string): AiProviderKind {
  const normalized = baseUrl.trim().replace(/\/+$/, '').toLowerCase();
  const matched = AI_PROVIDERS.find((item) => {
    const target = item.baseUrl.replace(/\/+$/, '').toLowerCase();
    return normalized === target || normalized === `${target}/v1`;
  });
  return matched?.kind ?? 'custom';
}