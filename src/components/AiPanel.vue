<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  AlertTriangle,
  History,
  Loader2,
  MessagesSquare,
  NotebookPen,
  Plus,
  RotateCcw,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-vue-next';
import MarkdownLite from '@/components/MarkdownLite.vue';
import type {
  AiAskRequest,
  AiChatMode,
  AiCitation,
  AiContextSummary,
  AiConversation,
  AiErrorShape,
  AiMessage,
  AiSettings,
  Book,
  NoteSeed,
  ReaderSelection,
} from '@/types';
import {
  AI_MODE_LABEL,
  buildAiContext,
  hashText,
  parseContext,
  serializeContext,
} from '@/services/aiContext';
import {
  aiErrorShape,
  hasAiKey,
  loadAiSettings,
  startAiChat,
  type AiChatStream,
} from '@/services/aiService';
import {
  runFullBookQa,
  type FullBookQaHandle,
} from '@/services/qa/qaRuntime';
import type { QaStageEvent } from '@/services/qa/qaOrchestrator';
import type { ChapterAnchor } from '@/services/qa/retriever';
import {
  appendMessage,
  createConversation,
  deleteBookConversations,
  deleteConversation,
  listConversations,
  listMessages,
} from '@/database/repositories/ai';
import { useUiStore } from '@/stores/ui';

const props = defineProps<{
  book: Book;
  selection: ReaderSelection | null;
  chapterTitle: string | null;
  anchor?: ChapterAnchor | null;
  request: AiAskRequest | null;
  open: boolean;
}>();

const emit = defineEmits<{ close: []; saveNote: [seed: NoteSeed]; jumpCitation: [citation: AiCitation] }>();

const ui = useUiStore();
const settings = ref<AiSettings | null>(null);
const keyReady = ref(false);
const hasKey = ref(false);
const conversations = ref<AiConversation[]>([]);
const conversation = ref<AiConversation | null>(null);
const messages = ref<AiMessage[]>([]);
const input = ref('');
const busy = ref(false);
const streaming = ref(false);
const stopping = ref(false);
const draft = ref('');
const error = ref<AiErrorShape | null>(null);
const errorDraft = ref('');
const historyOpen = ref(false);
const ready = ref(false);
const handledRequest = ref(0);
const inputEl = ref<HTMLTextAreaElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const qaStage = ref('');
let currentStream: AiChatStream | null = null;
let currentQa: FullBookQaHandle | null = null;
let scrollFrame = 0;
let lastRun: {
  mode: AiChatMode;
  question: string;
  selection: ReaderSelection | null;
  chapterTitle: string | null;
  history: AiMessage[];
} | null = null;

const quotePreview = computed(() => (props.selection?.text ?? '').replace(/\s+/g, ' ').trim());
const chapter = computed(() => props.chapterTitle ?? props.selection?.chapterTitle ?? '未知章节');
const canQuickAsk = computed(() => Boolean(quotePreview.value) && !busy.value);
const charCount = computed(() => input.value.length);
const errorDetail = computed(() => {
  const raw = error.value?.detail?.trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown }; message?: unknown };
    const message = parsed.error?.message ?? parsed.message;
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 240);
  } catch {
    /* 非 JSON 错误体直接按文本展示 */
  }
  return raw.length > 300 ? `${raw.slice(0, 299)}…` : raw;
});

function scrollToBottom() {
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight;
  });
}

function formatTime(value: string): string {
  try {
    const date = new Date(value);
    return date.toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function messageQuote(message: AiMessage): string | null {
  const summary = parseContext(message.contextJson);
  return summary?.quote ? summary.quote : null;
}

function messageStatus(message: AiMessage): string | null {
  const summary = parseContext(message.contextJson);
  if (summary?.status === 'cancelled') return '已停止';
  if (summary?.finishReason === 'length') return '达到长度上限';
  return null;
}

function messageCitations(message: AiMessage): AiCitation[] {
  const summary = parseContext(message.contextJson);
  return Array.isArray(summary?.citations) ? summary.citations : [];
}

function citationLabel(citation: AiCitation): string {
  const title = citation.chapterTitle?.trim() || '';
  const pageLabel = typeof citation.page === 'number' ? `第 ${citation.page} 页` : '';
  if (title && pageLabel && title !== pageLabel) return `${title} · ${pageLabel}`;
  if (title) return title;
  if (pageLabel) return pageLabel;
  return '原文';
}

function buildQaUserSummary(inputRun: {
  question: string;
  selection: ReaderSelection | null;
  chapterTitle: string | null;
}): AiContextSummary {
  const quote = (inputRun.selection?.text ?? '').replace(/\s+/g, ' ').trim();
  return {
    bookTitle: props.book.title,
    author: props.book.author,
    chapterTitle: inputRun.chapterTitle ?? props.chapterTitle ?? null,
    quote: quote.slice(0, 40),
    quoteHash: hashText(inputRun.selection?.text ?? inputRun.question),
    mode: 'ask',
    locator: inputRun.selection?.locator ?? null,
  };
}

function saveMessageAsNote(message: AiMessage) {
  const index = messages.value.findIndex((item) => item.id === message.id);
  const previous = index > 0 ? messages.value[index - 1] : null;
  const question = previous?.role === 'user' ? previous.content : '';
  const summary = parseContext(message.contextJson);
  const chapterName = summary?.chapterTitle || chapter.value;
  const quote = summary?.quote ?? '';
  const title = `阅读助手 · ${chapterName || props.book.title}`.slice(0, 120);
  const parts: string[] = [];
  if (quote) parts.push(`> 「${quote}」`);
  if (question) parts.push(`**问题**\n${question}`);
  parts.push(`**回答**\n${message.content}`);
  const citations = Array.isArray(summary?.citations) ? summary.citations : [];
  if (citations.length) {
    const lines = citations.map(
      (citation) => `- [${citation.ref}] ${citationLabel(citation)}：「${citation.quote}」`,
    );
    parts.push(`**引用原文**\n${lines.join('\n')}`);
  }
  emit('saveNote', {
    bookId: props.book.id,
    bookTitle: props.book.title,
    chapterTitle: chapterName || null,
    title,
    contentMd: parts.join('\n\n'),
    locator: summary?.locator ?? null,
  });
}

function titleFor(mode: AiChatMode, question: string): string {
  const quote = quotePreview.value;
  if (mode !== 'ask') {
    return `${AI_MODE_LABEL[mode]}${quote ? `：${quote.slice(0, 16)}` : ''}`;
  }
  return question.trim().slice(0, 24) || '新的对话';
}

async function refreshConversations() {
  conversations.value = await listConversations(props.book.id);
}

async function loadLatest() {
  await refreshConversations();
  const latest = conversations.value[0];
  if (latest) {
    conversation.value = latest;
    messages.value = await listMessages(latest.id);
    scrollToBottom();
  } else {
    conversation.value = null;
    messages.value = [];
  }
}

async function loadPanel() {
  try {
    settings.value = await loadAiSettings();
  } catch {
    settings.value = null;
  }
  try {
    hasKey.value = await hasAiKey();
  } catch {
    hasKey.value = false;
  }
  keyReady.value = true;
  await loadLatest();
  ready.value = true;
  await nextTick();
  focusInput();
  if (props.request && props.request.id !== handledRequest.value) {
    handledRequest.value = props.request.id;
    if (props.request.mode === 'ask') {
      focusInput();
    } else {
      await runMode(props.request.mode);
    }
  }
}

function focusInput() {
  void nextTick(() => inputEl.value?.focus());
}

function startNewConversation() {
  if (busy.value) return;
  historyOpen.value = false;
  conversation.value = null;
  messages.value = [];
  draft.value = '';
  error.value = null;
  errorDraft.value = '';
  lastRun = null;
  focusInput();
}

async function openConversation(item: AiConversation) {
  if (busy.value) return;
  historyOpen.value = false;
  conversation.value = item;
  messages.value = await listMessages(item.id);
  error.value = null;
  errorDraft.value = '';
  lastRun = null;
  scrollToBottom();
}

async function removeConversation(item: AiConversation) {
  const ok = await ui.askConfirm({
    title: '删除这段对话',
    message: `删除「${item.title ?? '新的对话'}」后无法恢复。`,
    confirmText: '删除',
    danger: true,
  });
  if (!ok) return;
  await deleteConversation(item.id);
  if (conversation.value?.id === item.id) startNewConversation();
  await refreshConversations();
}

async function clearAllConversations() {
  if (busy.value) return;
  const ok = await ui.askConfirm({
    title: '清空本书对话',
    message: '会删除这本书的全部阅读助手对话，无法恢复；书籍与标注不受影响。',
    confirmText: '清空',
    danger: true,
  });
  if (!ok) return;
  await deleteBookConversations(props.book.id);
  historyOpen.value = false;
  startNewConversation();
  await refreshConversations();
}

async function ensureConversation(mode: AiChatMode, question: string): Promise<AiConversation> {
  if (conversation.value) return conversation.value;
  const created = await createConversation(props.book.id, titleFor(mode, question));
  conversation.value = created;
  conversations.value = [created, ...conversations.value.filter((item) => item.id !== created.id)];
  return created;
}

async function executeRun(inputRun: {
  mode: AiChatMode;
  question: string;
  selection: ReaderSelection | null;
  chapterTitle: string | null;
  history: AiMessage[];
  appendUser: boolean;
}) {
  if (busy.value) return;
  if (!inputRun.question.trim() && inputRun.mode === 'ask') return;
  if (!settings.value) {
    error.value = { code: 'AI_NOT_CONFIGURED', message: '请先在设置页配置模型服务', retryable: false };
    return;
  }
  error.value = null;
  errorDraft.value = '';
  const activeSettings = settings.value;
  const useFullBookQa = inputRun.mode === 'ask' && activeSettings.fullBookQa === true;
  const context = useFullBookQa
    ? null
    : buildAiContext({
        book: props.book,
        selection: inputRun.selection,
        chapterTitle: inputRun.chapterTitle,
        mode: inputRun.mode,
        question: inputRun.question,
        history: inputRun.history,
        settings: activeSettings,
      });
  const userSummary = context ? context.contextSummary : buildQaUserSummary(inputRun);
  let activeConversation: AiConversation;
  try {
    activeConversation = await ensureConversation(inputRun.mode, inputRun.question);
  } catch (err) {
    error.value = aiErrorShape(err);
    return;
  }
  if (inputRun.appendUser) {
    const display =
      inputRun.mode === 'ask'
        ? inputRun.question.trim()
        : `${AI_MODE_LABEL[inputRun.mode]}选中的文字`;
    try {
      const userMessage = await appendMessage({
        conversationId: activeConversation.id,
        role: 'user',
        content: display,
        contextJson: serializeContext(userSummary),
      });
      messages.value.push(userMessage);
      input.value = '';
      if (inputEl.value) inputEl.value.style.height = 'auto';
      scrollToBottom();
    } catch (err) {
      error.value = aiErrorShape(err);
      return;
    }
  }
  lastRun = {
    mode: inputRun.mode,
    question: inputRun.question,
    selection: inputRun.selection,
    chapterTitle: inputRun.chapterTitle,
    history: inputRun.history,
  };
  busy.value = true;
  streaming.value = true;
  stopping.value = false;
  draft.value = '';
  qaStage.value = '';
  await nextTick();
  scrollToBottom();

  if (useFullBookQa) {
    const handle = runFullBookQa({
      book: props.book,
      settings: activeSettings,
      question: inputRun.question,
      history: inputRun.history.map((message) => ({ role: message.role, content: message.content })),
      chapterTitle: inputRun.chapterTitle,
      anchor: props.anchor ?? null,
      selection: inputRun.selection,
      onStage: (stage: QaStageEvent) => {
        if (stage.type === 'retrieving') {
          qaStage.value =
            stage.scope === 'chapter'
              ? '正在本章检索…'
              : stage.scope === 'book'
                ? '正在全书检索…'
                : '正在扩大检索…';
        } else if (stage.type === 'rewriting') {
          qaStage.value = '正在改写查询并扩大检索…';
        } else if (stage.type === 'prompting') {
          qaStage.value = '正在整理证据…';
        } else {
          qaStage.value = '';
        }
      },
      onCorpusProgress: (done, total) => {
        qaStage.value = total > 0 ? `正在建立全书索引 ${done}/${total}` : '正在建立全书索引…';
      },
      onCorpusDetail: (label) => {
        qaStage.value = label;
      },
      onDelta: (delta) => {
        qaStage.value = '';
        draft.value += delta;
        scrollToBottom();
      },
    });
    currentQa = handle;
    try {
      const result = await handle.promise;
      const cancelled = result.status === 'cancelled';
      const content = cancelled
        ? draft.value.trim() || '（已停止）'
        : result.answer || draft.value.trim() || '（没有返回内容）';
      const summary: AiContextSummary = {
        ...userSummary,
        citations: result.citations,
        retrieval: {
          mode: 'full-book',
          rounds: result.rounds.map((round) => ({
            round: round.round,
            scope: round.scope,
            hitCount: round.hitCount,
            sufficient: round.sufficient,
            coverage: round.coverage,
          })),
          llmCalls: result.llmCalls,
          status: result.status,
        },
        status: cancelled ? 'cancelled' : 'ok',
        finishReason: cancelled ? 'cancelled' : 'stop',
      };
      const assistantMessage = await appendMessage({
        conversationId: activeConversation.id,
        role: 'assistant',
        content,
        contextJson: serializeContext(summary),
      });
      messages.value.push(assistantMessage);
      draft.value = '';
      scrollToBottom();
    } catch (err) {
      error.value = aiErrorShape(err);
      errorDraft.value = draft.value;
    } finally {
      busy.value = false;
      streaming.value = false;
      stopping.value = false;
      qaStage.value = '';
      currentQa = null;
    }
    return;
  }

  try {
    const stream = await startAiChat({
      settings: activeSettings,
      messages: context!.messages,
      onDelta: (delta) => {
        draft.value += delta;
        scrollToBottom();
      },
    });
    currentStream = stream;
    let done;
    try {
      done = await stream.done;
    } catch (err) {
      error.value = aiErrorShape(err);
      errorDraft.value = draft.value;
      return;
    }
    const cancelled = done.finishReason === 'cancelled';
    const content = draft.value.trim() || (cancelled ? '（已停止）' : '（没有返回内容）');
    const summary = {
      ...userSummary,
      status: cancelled ? ('cancelled' as const) : ('ok' as const),
      finishReason: done.finishReason,
    };
    const assistantMessage = await appendMessage({
      conversationId: activeConversation.id,
      role: 'assistant',
      content,
      contextJson: serializeContext(summary, { usage: done.usage ?? undefined }),
    });
    messages.value.push(assistantMessage);
    draft.value = '';
    scrollToBottom();
  } catch (err) {
    error.value = aiErrorShape(err);
    errorDraft.value = draft.value;
  } finally {
    busy.value = false;
    streaming.value = false;
    stopping.value = false;
    currentStream = null;
  }
}

async function send() {
  const question = input.value.trim();
  if (!question || busy.value) return;
  await executeRun({
    mode: 'ask',
    question,
    selection: props.selection,
    chapterTitle: props.chapterTitle,
    history: [...messages.value],
    appendUser: true,
  });
}

async function runMode(mode: AiChatMode) {
  if (mode === 'ask') {
    focusInput();
    return;
  }
  if (busy.value) return;
  await executeRun({
    mode,
    question: '',
    selection: props.selection,
    chapterTitle: props.chapterTitle,
    history: [...messages.value],
    appendUser: true,
  });
}

async function retry() {
  if (!lastRun || busy.value) return;
  await executeRun({
    ...lastRun,
    history: lastRun.history,
    appendUser: false,
  });
}

async function stop() {
  if (stopping.value) return;
  if (currentQa) {
    stopping.value = true;
    await currentQa.cancel();
    return;
  }
  if (!currentStream) return;
  stopping.value = true;
  await currentStream.cancel();
}

async function prepareClose(): Promise<boolean> {
  if (!busy.value) return true;
  if (currentQa) {
    stopping.value = true;
    await currentQa.cancel();
    try {
      await currentQa.promise;
    } catch {
      /* 取消失败时由错误状态收尾 */
    }
  }
  if (currentStream) {
    stopping.value = true;
    await currentStream.cancel();
    try {
      await currentStream.done;
    } catch {
      /* 取消失败时由错误状态收尾 */
    }
  }
  busy.value = false;
  streaming.value = false;
  stopping.value = false;
  qaStage.value = '';
  return true;
}

async function requestClose() {
  const canClose = await prepareClose();
  if (canClose) emit('close');
}

function handleInput(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  void send();
}

function resizeInput() {
  const el = inputEl.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(120, Math.max(38, el.scrollHeight))}px`;
}

watch(
  () => props.request?.id ?? 0,
  async (id) => {
    if (!ready.value || !id || id === handledRequest.value) return;
    handledRequest.value = id;
    const request = props.request;
    if (!request) return;
    if (request.mode === 'ask') {
      focusInput();
      return;
    }
    await runMode(request.mode);
  },
);

onMounted(() => {
  void loadPanel();
});

onBeforeUnmount(() => {
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  if (currentQa) void currentQa.cancel();
  if (currentStream) void currentStream.cancel();
});

defineExpose({ prepareClose });
</script>

<template>
  <aside class="reader-ai-panel" aria-label="阅读助手">
    <header class="reader-panel-head reader-ai-head">
      <div>
        <h2>
          <MessagesSquare :size="15" />
          阅读助手
        </h2>
        <p class="reader-ai-sub">{{ book.title }} · {{ chapter }}</p>
      </div>
      <div class="reader-ai-head-actions">
        <button class="reader-icon-btn small" type="button" aria-label="历史对话" :title="'历史对话'" @click="historyOpen = !historyOpen">
          <History :size="16" />
        </button>
        <button class="reader-icon-btn small" type="button" aria-label="新建会话" title="新建会话" @click="startNewConversation">
          <Plus :size="16" />
        </button>
        <button class="reader-icon-btn small" type="button" aria-label="关闭阅读助手" @click="requestClose">
          <X :size="16" />
        </button>
      </div>
    </header>

    <div v-if="historyOpen" class="reader-ai-history">
      <div class="reader-ai-history-head">
        <strong>本书对话</strong>
        <button v-if="conversations.length" class="reader-ai-link danger" type="button" @click="clearAllConversations">清空</button>
      </div>
      <div v-if="conversations.length" class="reader-ai-history-list">
        <div
          v-for="item in conversations"
          :key="item.id"
          class="reader-ai-history-row"
          :class="{ active: conversation?.id === item.id }"
        >
          <button class="reader-ai-history-open" type="button" @click="openConversation(item)">
            <strong>{{ item.title || '新的对话' }}</strong>
            <span>{{ formatTime(item.updatedAt) }}</span>
          </button>
          <button class="reader-icon-btn small" type="button" aria-label="删除对话" @click="removeConversation(item)">
            <Trash2 :size="14" />
          </button>
        </div>
      </div>
      <p v-else class="reader-ai-history-empty">还没有对话。选中正文后解释，或直接提问。</p>
    </div>

    <div ref="listEl" class="reader-ai-messages">
      <div v-if="!messages.length && !busy && !error" class="reader-ai-empty">
        <p v-if="quotePreview" class="reader-ai-empty-kicker">当前选中</p>
        <p v-if="quotePreview" class="reader-ai-empty-quote">「{{ quotePreview }}」</p>
        <p v-else class="reader-ai-empty-hint">
          {{
            settings?.fullBookQa
              ? '全书问答已开启：直接提问，AI 会在整本书中检索原文并标注引用。'
              : '选中正文后可解释、翻译或总结，也可以直接提问。'
          }}
        </p>
        <div class="reader-ai-quick">
          <button type="button" :disabled="!canQuickAsk" @click="runMode('explain')">解释</button>
          <button type="button" :disabled="!canQuickAsk" @click="runMode('translate')">翻译</button>
          <button type="button" :disabled="!canQuickAsk" @click="runMode('summary')">总结</button>
        </div>
      </div>

      <template v-for="message in messages" :key="message.id">
        <div v-if="message.role === 'user'" class="reader-ai-msg user">
          <p class="reader-ai-msg-text">{{ message.content }}</p>
          <div v-if="messageQuote(message)" class="reader-ai-msg-quote">「{{ messageQuote(message) }}」</div>
        </div>
        <div v-else class="reader-ai-msg assistant">
          <MarkdownLite :text="message.content" class="reader-ai-msg-body" />
          <div v-if="messageCitations(message).length" class="reader-ai-citations">
            <button
              v-for="citation in messageCitations(message)"
              :key="citation.ref"
              class="reader-ai-citation"
              type="button"
              :title="citation.quote"
              @click="emit('jumpCitation', citation)"
            >
              <strong>[{{ citation.ref }}]</strong>
              <span>{{ citationLabel(citation) }}</span>
            </button>
          </div>
          <span v-if="messageStatus(message)" class="reader-ai-msg-status">{{ messageStatus(message) }}</span>
          <button class="reader-ai-note-btn" type="button" @click="saveMessageAsNote(message)">
            <NotebookPen :size="12" />
            存为笔记
          </button>
        </div>
      </template>

      <div v-if="streaming" class="reader-ai-msg assistant is-streaming">
        <span v-if="qaStage && !draft" class="reader-ai-stage">
          <Loader2 :size="13" class="spinning" />
          {{ qaStage }}
        </span>
        <p class="reader-ai-msg-text">{{ draft }}<span v-if="!stopping" class="reader-ai-cursor"></span></p>
      </div>

      <div v-if="error" class="reader-ai-error">
        <AlertTriangle :size="15" />
        <div>
          <strong>{{ error.message }}</strong>
          <p v-if="errorDetail && errorDetail !== error.message">{{ errorDetail }}</p>
          <button v-if="lastRun" class="reader-ai-retry" type="button" @click="retry">
            <RotateCcw :size="13" />
            重试
          </button>
        </div>
      </div>
      <div v-if="error && errorDraft" class="reader-ai-error-draft">{{ errorDraft }}</div>
    </div>

    <footer class="reader-ai-composer">
      <div v-if="quotePreview" class="reader-ai-context-chip">
        <span>引用</span>
        <p>「{{ quotePreview }}」</p>
      </div>
      <div class="reader-ai-input-row">
        <textarea
          ref="inputEl"
          v-model="input"
          class="reader-ai-input"
          rows="1"
          maxlength="1200"
          placeholder="输入问题或继续追问…"
          @input="resizeInput"
          @keydown="handleInput"
        ></textarea>
        <button v-if="streaming" class="reader-ai-send stop" type="button" aria-label="停止生成" @click="stop">
          <Loader2 v-if="stopping" :size="15" class="spinning" />
          <Square v-else :size="14" />
        </button>
        <button v-else class="reader-ai-send" type="button" aria-label="发送" :disabled="!input.trim() || busy" @click="send">
          <Send :size="15" />
        </button>
      </div>
      <div class="reader-ai-composer-meta">
        <span>Enter 发送 · Shift+Enter 换行</span>
        <span v-if="settings?.fullBookQa" class="reader-ai-mode-badge">全书问答</span>
        <span v-if="keyReady && !hasKey" class="reader-ai-key-hint">未保存 Key</span>
        <span v-else>{{ charCount }} / 1200</span>
      </div>
      <div v-if="keyReady && !hasKey" class="reader-ai-key-hint-line">
        尚未配置 API Key，请先在设置页填写。
      </div>
    </footer>
  </aside>
</template>
