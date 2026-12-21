export type BookFormat = 'epub' | 'pdf' | 'txt' | 'markdown';
export type BookStatus = 'unread' | 'reading' | 'finished';

export interface Book {
  id: string;
  title: string;
  author: string | null;
  format: BookFormat;
  filePath: string;
  /** 导入时复制到书库的本地副本；为空表示仍按原文件读取 */
  storagePath: string | null;
  /** 相对当前书库根的路径（便携移动/迁移后用于修复 storagePath） */
  storageRelpath?: string | null;
  /** 从书架移除的时间；存在时不在书架/搜索/统计中出现 */
  removedAt?: string | null;
  /** 缺失原因说明（仅运行时派生，不落库） */
  missingReason?: string | null;
  fileSize: number;
  fileMtime: number;
  contentHash: string | null;
  coverPath: string | null;
  categoryId: string | null;
  status: BookStatus;
  favorite: boolean;
  missing: boolean;
  lastOpenedAt: string | null;
  addedAt: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface InspectResult {
  format: BookFormat;
  size: number;
  mtime: number;
  hash: string;
  textPrefix?: string;
  encoding?: string;
}

export interface FileStat {
  exists: boolean;
  size: number;
  mtime: number;
}

export type ImportStatus = 'imported' | 'duplicate' | 'removed-duplicate' | 'failed';

export interface ImportOutcome {
  path: string;
  status: ImportStatus;
  bookId?: string;
  title?: string;
  message?: string;
  warning?: string;
}

export interface ImportSummary {
  imported: number;
  duplicates: number;
  removedDuplicates?: number;
  failed: number;
  items: ImportOutcome[];
}

export interface AppErrorShape {
  code: string;
  message: string;
  detail?: string;
}

export interface Locator {
  v: 1;
  format: BookFormat;
  chapterTitle?: string;
  percent?: number;
  anchor?: string;
  href?: string;
  page?: number;
  charOffset?: number;
  /** TXT/Markdown 选区长度（字符数）；书签与进度不填。 */
  charLength?: number;
  /** PDF 选区归一化矩形，相对于页面宽高。 */
  rect?: { x: number; y: number; w: number; h: number };
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
  fallbackText?: string;
}

export type AnnotationType = 'highlight' | 'bookmark' | 'note';
export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

export interface Annotation {
  id: string;
  bookId: string;
  type: AnnotationType;
  color: HighlightColor | null;
  locator: Locator;
  quoteText: string | null;
  contextBefore: string | null;
  contextAfter: string | null;
  noteText: string | null;
  chapterTitle: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Note {
  id: string;
  bookId: string | null;
  bookTitle: string | null;
  title: string;
  contentMd: string;
  annotationId: string | null;
  locator: Locator | null;
  chapterTitle: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NoteDraft {
  bookId?: string | null;
  bookTitle?: string | null;
  title: string;
  contentMd: string;
  annotationId?: string | null;
  locator?: Locator | null;
  chapterTitle?: string | null;
}

/** 从阅读器/AI 面板带入笔记编辑器的初始内容，不直接落库。 */
export interface NoteSeed {
  bookId?: string | null;
  bookTitle?: string | null;
  title?: string;
  contentMd?: string;
  annotationId?: string | null;
  locator?: Locator | null;
  chapterTitle?: string | null;
}

export interface SelectionRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 阅读引擎向外抛出的当前选区；rect 为相对宿主窗口的坐标。 */
export interface ReaderSelection {
  text: string;
  locator: Locator;
  chapterTitle: string | null;
  /** 选区所在段落的完整文本，供 AI 上下文使用。 */
  paragraphText?: string | null;
  contextBefore?: string | null;
  contextAfter?: string | null;
  rect: SelectionRect | null;
}

/** 鼠标悬停已有标注时，引擎把标注 id 与宿主窗口坐标抛给 ReaderView。 */
export interface ReaderAnnotationHover {
  id: string;
  x: number;
  y: number;
}

export interface ReadingProgress {
  bookId: string;
  locator: Locator;
  chapterTitle: string | null;
  percent: number;
  updatedAt: string;
}

export interface ReaderTocItem {
  id: string;
  label: string;
  href: string;
  depth: number;
  /** PDF 目录项对应的起始页（1 基）；EPUB/TXT/MD 无此字段。 */
  page?: number;
}

export interface ReaderLocation {
  cfi: string;
  href: string;
  chapterTitle: string | null;
  percent: number;
  page: number | null;
  totalPages: number | null;
  atStart: boolean;
  atEnd: boolean;
  /** TXT/MD 在渲染块中的字符偏移（用于恢复进度）。 */
  charOffset?: number;
}

export interface ReaderStyle {
  background: string;
  foreground: string;
  muted: string;
  accent: string;
  fontSize: number;
  lineHeight: number;
}

export type AiChatMode = 'ask' | 'explain' | 'translate' | 'summary';
export type AiMessageRole = 'system' | 'user' | 'assistant';

export interface AiProviderConfig {
  providerId: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxOutputTokens: number;
  /** DeepSeek 思考模式；缺省表示不发送该参数（服务商默认行为）。 */
  thinking?: 'enabled' | 'disabled';
}

export type AiProviderKind = 'deepseek' | 'custom';

export interface AiSettings extends AiProviderConfig {
  contextBudget: number;
  /** 章节上下文/证据片段预算（tokens）；开启全书问答时作为证据预算，默认 4000。 */
  evidenceBudget?: number;
  /** 全书问答开关：默认关闭；关闭时保持原有“选中文字 + 章节上下文”行为。 */
  fullBookQa?: boolean;
  /** 服务商类型；缺省时按 baseUrl 推断，兼容 0.9.1 之前的配置。 */
  provider?: AiProviderKind;
  /** 结果偏好：auto 保留服务商默认，disabled 主动关闭思考。 */
  thinkingMode?: 'auto' | 'disabled';
}

export interface AiConversation {
  id: string;
  bookId: string | null;
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessage {
  id: string;
  conversationId: string;
  seq: number;
  role: AiMessageRole;
  content: string;
  contextJson: string | null;
  createdAt: string;
}

export interface AiCitation {
  ref: number;
  chunkId?: string;
  chapterTitle: string | null;
  page: number | null;
  href: string | null;
  quote: string;
  rawStart?: number;
  rawEnd?: number;
  source?: string;
}

export interface AiRetrievalSummary {
  mode: 'full-book';
  rounds: Array<{
    round: number;
    scope: 'chapter' | 'book' | 'rewrite';
    hitCount: number;
    sufficient: boolean;
    coverage: number;
  }>;
  llmCalls: number;
  status: 'answered' | 'not_found' | 'cancelled';
}

export interface AiContextSummary {
  bookTitle: string;
  author: string | null;
  chapterTitle: string | null;
  quote: string;
  quoteHash: string;
  mode: AiChatMode;
  /** 本轮提问对应的原文位置；无选区时为 null。用于把 AI 回答存为可跳回的笔记。 */
  locator?: Locator | null;
  /** 全书问答引用（最多 6 条，quote ≤120 字）；旧消息没有该字段。 */
  citations?: AiCitation[];
  /** 全书问答检索摘要；旧消息没有该字段。 */
  retrieval?: AiRetrievalSummary;
  status?: 'ok' | 'cancelled' | 'error';
  finishReason?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export interface AiStreamDone {
  finishReason: 'stop' | 'length' | 'cancelled';
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  } | null;
}

export interface AiErrorShape {
  code: string;
  message: string;
  detail?: string;
  retryable?: boolean;
}

export interface AiAskRequest {
  id: number;
  mode: AiChatMode;
  selection: ReaderSelection | null;
  chapterTitle: string | null;
}
