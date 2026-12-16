/**
 * AI 辅助定位（P2）：把用户「只记得的大意」交给已配置的 AI 服务生成检索关键词，
 * 再回到本地用 textLocate 匹配。默认关闭，必须由用户在定位面板显式开启。
 *
 * 隐私边界：只发送用户输入的简短大意描述，不发送书籍正文、书名、作者或阅读位置；
 * 书籍内容的匹配全部在本机完成。
 */
import {
  aiErrorShape,
  hasAiKey,
  loadAiSettings,
  startAiChat,
} from '@/services/aiService';
import { parseLocateKeywords } from '@/services/textLocate';

export interface LocateKeywordInput {
  /** 用户描述的大意 */
  description: string;
  /** 流式增量回调，可用于显示「正在生成关键词…」 */
  onDelta?: (delta: string) => void;
  /** 拿到可取消句柄后回调，面板关闭时调用它中止请求 */
  onStream?: (cancel: () => Promise<void>) => void;
  maxKeywords?: number;
}

const SYSTEM_PROMPT = [
  '你是阅读定位助手。用户只记得一本书里某段内容的大意，请从中提炼 3~5 个最可能在原文中连续出现的检索关键词或短语。',
  '要求：每个关键词 2~12 个字；尽量用原文常见的书面写法；不要解释、不要编号以外的多余文字；每行输出一个关键词。',
].join('');

/** 调用 AI 把模糊描述转成关键词；错误统一为 { code, message, ... }。 */
export async function generateLocateKeywords(input: LocateKeywordInput): Promise<string[]> {
  const description = input.description.trim();
  if (!description) {
    throw { code: 'EMPTY_DESCRIPTION', message: '请先写下你记得的大意，再点「定位」。' };
  }
  if (description.length > 1000) {
    throw { code: 'DESCRIPTION_TOO_LONG', message: '大意描述请控制在 1000 字以内，只保留你记得的关键情节或说法。' };
  }
  try {
    if (!(await hasAiKey())) {
      throw {
        code: 'AI_KEY_MISSING',
        message: '尚未配置 AI 密钥。请先到设置页填写 DeepSeek 或自定义服务的 Key 并测试连接。',
      };
    }
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err) throw err;
    throw aiErrorShape(err);
  }
  let raw = '';
  try {
    const settings = await loadAiSettings();
    const stream = await startAiChat({
      settings: {
        ...settings,
        // 关键词输出很短，单独压低本轮上限，不改用户已保存的设置。
        maxOutputTokens: Math.min(Math.max(64, settings.maxOutputTokens), 256),
        temperature: 0.2,
      },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: description },
      ],
      onDelta: (delta) => {
        raw += delta;
        input.onDelta?.(delta);
      },
    });
    input.onStream?.(stream.cancel);
    const done = await stream.done;
    if (done.finishReason === 'cancelled') {
      throw { code: 'AI_CANCELLED', message: '已取消 AI 关键词生成。' };
    }
  } catch (err) {
    throw aiErrorShape(err);
  }
  const keywords = parseLocateKeywords(raw, input.maxKeywords ?? 5);
  if (!keywords.length) {
    throw {
      code: 'AI_NO_KEYWORDS',
      message: 'AI 没有返回可用的关键词。可以把你记得的情节、人物或句子写得更具体一点再试。',
    };
  }
  return keywords;
}