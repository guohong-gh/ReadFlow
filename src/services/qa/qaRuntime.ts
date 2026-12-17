/**
 * 全书问答应用侧运行时：把编排器需要的依赖接到真实环境。
 * - loadCorpus：ensureQaCorpus（索引缓存/整书抽取）
 * - complete：流式接口聚合成一次非流式补全（仅用于最多一次的查询改写）
 * - answer：流式回答，增量转发给 AI 面板
 * 取消时先置 signal.aborted，再取消当前 Tauri 流，编排器据此返回 cancelled。
 */
import type { AiSettings, Book, ReaderSelection } from '@/types';
import { startAiChat, type AiChatStream } from '../aiService.ts';
import { ensureQaCorpus } from './qaCorpus.ts';
import {
  runBookQuestion,
  type QaChatMessage,
  type QaResult,
  type QaStageEvent,
  type QaOrchestratorDeps,
} from './qaOrchestrator.ts';
import type { ChapterAnchor } from './retriever.ts';

export interface FullBookQaRequest {
  book: Book;
  settings: AiSettings;
  question: string;
  history: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  chapterTitle: string | null;
  anchor: ChapterAnchor | null;
  selection: ReaderSelection | null;
  onStage?: (stage: QaStageEvent) => void;
  onDelta: (delta: string) => void;
  onCorpusProgress?: (done: number, total: number) => void;
  onCorpusDetail?: (label: string) => void;
}

export interface FullBookQaHandle {
  promise: Promise<QaResult>;
  cancel: () => Promise<void>;
}

export function runFullBookQa(request: FullBookQaRequest): FullBookQaHandle {
  const signal = { aborted: false };
  let activeStream: AiChatStream | null = null;

  const cancel = async () => {
    signal.aborted = true;
    const stream = activeStream;
    activeStream = null;
    if (stream) {
      try {
        await stream.cancel();
      } catch {
        /* 取消失败不覆盖原始错误 */
      }
    }
  };

  const streamChat = async (messages: QaChatMessage[], onDelta: (delta: string) => void): Promise<string> => {
    let text = '';
    const stream = await startAiChat({
      settings: request.settings,
      messages,
      onDelta: (delta) => {
        text += delta;
        onDelta(delta);
      },
    });
    activeStream = stream;
    if (signal.aborted) {
      try {
        await stream.cancel();
      } catch {
        /* 已取消 */
      }
    }
    try {
      const done = await stream.done;
      if (done.finishReason === 'cancelled') signal.aborted = true;
      return text;
    } finally {
      if (activeStream === stream) activeStream = null;
    }
  };

  const deps: QaOrchestratorDeps = {
    loadCorpus: () =>
      ensureQaCorpus(request.book, {
        signal,
        onProgress: request.onCorpusProgress,
        onDetail: request.onCorpusDetail,
      }),
    complete: (messages) => streamChat(messages, () => undefined),
    answer: (messages, handlers) => streamChat(messages, handlers.onDelta),
  };

  const promise = runBookQuestion(
    {
      book: { title: request.book.title, author: request.book.author },
      question: request.question,
      history: request.history.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      chapterTitle: request.chapterTitle,
      anchor: request.anchor,
      selection: request.selection
        ? {
            text: request.selection.text,
            chapterTitle: request.selection.chapterTitle,
          }
        : null,
      signal,
      options: {
        evidenceBudget: request.settings.evidenceBudget,
        onStage: request.onStage,
      },
    },
    deps,
  );

  return { promise, cancel };
}