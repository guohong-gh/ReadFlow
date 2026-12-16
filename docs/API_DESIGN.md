# ReadFlow 接口设计（IPC / Service / AI）

版本：v1.8（开发计划阶段 6 发布准备后）
范围：前端 ↔ Rust 命令契约、前端服务层接口、AI Provider 协议。所有跨层类型集中在 `src/types/index.ts`，Rust 侧用 serde 对齐。

## 1. 约定

- 命令名：`snake_case`；前端调用参数使用 camelCase（Tauri 自动映射）。
- 返回值：成功 `T`，失败 `AppError`；错误不吞、不返回空对象。
- 大二进制：使用 Tauri 2 的 `tauri::ipc::Response` 原样返回字节（ArrayBuffer），避免 JSON 数组膨胀。
- 事件名：`ai://delta/<requestId>` 等，避免全局广播串流。

```ts
interface AppError {
  code: string;           // 实际为字符串，阶段 1 已用：FILE_MISSING / UNSUPPORTED_FORMAT /
                          // HASH_MISMATCH / IO_ERROR / PATH_ERROR / INVALID_ID /
                          // INVALID_DATA / FORBIDDEN / DUPLICATE_BOOK / DB_ERROR
  message: string;        // 面向用户的中文
  detail?: string;        // 技术细节，仅日志
}
```

阶段 1 的 Rust `AppError` 只有 `code/message/detail`，`retryable` 留到 AI 阶段；前端 `errors.ts` 负责把未知错误归一为 `{ code, message }`。

## 2. 书籍命令

### 2.1 阶段 1 实际实现

| 命令 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `book_inspect` | `path` | `InspectResult` | 扩展名 + 魔数校验、流式 SHA-256、mtime、TXT/MD 前 16KB 编码探测 |
| `book_read_file` | `path` | `ArrayBuffer` | 原始字节，`tauri::ipc::Response` 返回 |
| `cover_save` | `bookId`, `dataUrl` | `string` | 校验 data URL/大小，写 `covers/{uuid}.png|jpg`，返回绝对路径 |
| `cover_read` | `path` | `string` | 校验路径必须在 `covers` 目录内，返回 data URL |
| `cover_delete` | `path` | `void` | 仅删除 `covers` 内文件 |
| `book_copy` | `bookId`, `sourcePath`, `title` | `CopyInfo` | 把书复制到 `books` 目录（安装目录优先，不可写回退数据目录），返回 `path/dir/location/fellBack` |
| `book_copy_delete` | `path` | `void` | 仅删除 `books` 目录内文件，越界路径返回 `FORBIDDEN` |
| `book_dir_info` | — | `BooksDirInfo` | 返回副本目录、位置类型（install/appdata/custom）与安装目录 |

阶段 1 的前端服务直接完成：`book_relocate`（`libraryService.relocateBook`）、缺失检测（`checkMissing`）、删除记录（`removeBook`）。这些不是 Rust 命令，后续如需批量事务再下沉。

```ts
interface InspectResult {
  format: BookFormat;
  size: number;
  mtime: number;
  hash: string;
  textPrefix?: string;   // TXT/MD
  encoding?: string;     // TXT/MD
}
```

元数据（书名/作者/封面）不在 `book_inspect` 返回：EPUB/PDF 由前端引擎解析，避免 Rust 再引入解析依赖。`meta` 字段保留为后续可选扩展。

### 2.2 完整契约（后续阶段）

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `book_relocate` | `bookId`, `newPath`, `skipHash?` | `Book` | 阶段 1 由前端服务实现 |
| `book_check_files` | `bookIds` | `MissingReport[]` | 阶段 1 由前端服务实现 |
| `book_delete_record` | `bookId` | `void` | 阶段 1 由前端服务实现，不删原文件 |
| `backup_create` / `backup_restore` | — | — | 未采用该规划命令；0.6.0 用下述分步命令 |

## 3. 文本读取命令（0.5.0 实际实现）

| 命令 | 入参 | 返回 |
|---|---|---|
| `book_read_text` | `path` | `TextContent` |

```ts
interface TextContent {
  text: string;
  encoding: string; // 例如 UTF-8、GBK
}
```

实现要点：`chardetng` 对整文件做编码探测，`encoding_rs` 解码；文件上限 32MB；解码出现替换字符时返回 `DECODE_ERROR`，避免把乱码当正文显示。章节切块、目录、滚动定位均在前端 `src/engines/text.ts` 完成。

### 3.1 后续大文件分块与搜索（未实现）

| 命令 | 入参 | 返回 |
|---|---|---|
| `txt_analyze` | `path` | `{ encoding, sizeBytes, totalChars, chunkSize }` |
| `txt_read` | `path`, `charStart`, `charLength` | `{ text, charStart, nextChar, atEnd }` |
| `txt_search` | `path`, `query`, `limit`, `fromChar?` | `{ hits: Array<{ charStart, snippet }> }` |

规划要点：维护“字符偏移 → 字节偏移”稀疏索引（每 64KB 一个检查点），避免全文件常驻内存；搜索结果限制条数与片段长度。

### 3.2 备份与恢复命令（0.6.0 实际实现）

| 命令 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `backup_stage_path` | — | `string` | 返回 `%APPDATA%/com.readflow.app/readflow-backup-stage.db`，供前端 `VACUUM INTO` |
| `backup_finalize` | `parentDir` | `BackupInfo` | 创建带日期目录；复制 staging DB、`settings.json`、`covers/`；写 `manifest.json` |
| `backup_validate` | `dir` | `BackupInfo` | 校验目录、manifest、SQLite 头；非法返回 `BACKUP_INVALID` |
| `backup_restore_prepare` | `dir` | `BackupInfo` | 复制为 `readflow.restore.db`、`restore-covers/`、`restore-settings.json`；写 `restore-pending.json` |
| `backup_take_restore_result` | — | `RestoreResult \| null` | 读取并删除 `restore-result.json` |
| `backup_has_pending_restore` | — | `boolean` | 检查 `restore-pending.json` |

```ts
interface BackupInfo {
  path: string;
  formatVersion: 1;
  appVersion: string;
  createdAt: string;      // ISO UTC
  bookCount: number;
  annotationCount: number;
  sizeBytes: number;
  coversIncluded: boolean;
  settingsIncluded: boolean;
}

interface RestoreResult {
  ok: boolean;
  message: string;
  restoredAt?: number;
  sourceDir?: string;
  safetyBackup?: string;
}
```

恢复在下次启动、SQLite 插件打开数据库前由 Rust `setup` 执行；先复制当前数据库到 `safety/readflow-before-restore-<timestamp>.db`（含 WAL/SHM）和设置安全副本，再替换。成功后 `restore-pending.json` 被删除，前端启动时调用 `backup_take_restore_result` 取结果并提示。

## 4. 凭据与 AI

| 命令 | 入参 | 返回 |
|---|---|---|
| `secret_has` | `providerId` | `boolean`（只查询是否存在，不返回明文） |
| `secret_hint` | `providerId` | `string \| null`（`••••` + Key 末 4 位；长度 ≤ 8 时返回“已保存（较短）”） |
| `secret_set` | `providerId`, `value` | `void`（空值返回 `AI_INVALID_KEY`，不会覆盖已有 Key） |
| `secret_delete` | `providerId` | `void` |
| `ai_test` | `{ config: AiProviderConfig }` | `{ ok, latencyMs, modelEcho? }` |
| `ai_stream` | `{ input: AiStreamInput }` | `requestId` |
| `ai_cancel` | `requestId` | `void` |

```ts
interface AiProviderConfig {
  providerId: string;      // 默认 default，只允许字母/数字/-/_
  baseUrl: string;         // http(s)，可含 /chat/completions
  model: string;
  temperature: number;     // 0–2
  maxOutputTokens: number; // 1–8192
  thinking?: 'enabled' | 'disabled'; // 可选；仅 DeepSeek 等支持该字段的服务商传入
}

interface AiStreamInput {
  requestId: string;
  config: AiProviderConfig;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}
```

事件：

```ts
'ai://delta/<id>'  → { delta: string }
'ai://done/<id>'   → { finishReason: 'stop' | 'length' | 'cancelled'; usage?: { promptTokens?, completionTokens?, totalTokens? } }
'ai://error/<id>'  → { code, message, detail?, retryable }
```

Rust 行为：从 keyring `service=com.readflow`、`account=provider:<id>` 读取 Key；`baseUrl` 不以 `/chat/completions` 结尾时自动拼接；`Authorization: Bearer`；reqwest + rustls，连接超时 10s、总超时 180s；按行解析 SSE `data:`，忽略注释与空行，`[DONE]` 结束；取消通过 `CancellationToken` 中断读取并发 `ai://done`（`finishReason=cancelled`），不返回错误。`thinking` 存在时以 `{"thinking":{"type":"enabled|disabled"}}` 原样加入请求体，仅接受这两个值，否则返回 `AI_INVALID_THINKING`；缺省则完全不发送该字段，兼容不支持它的 OpenAI 兼容服务。错误码映射：401/403 → `AI_AUTH`，404 → `AI_ENDPOINT`，429 → `AI_RATE_LIMIT`，400 → `AI_BAD_REQUEST`，5xx → `AI_PROVIDER_ERROR`，超时 → `AI_TIMEOUT`，连接/流中断 → `AI_NETWORK`，非法 JSON/SSE → `AI_BAD_RESPONSE`，keyring → `AI_KEYRING_ERROR`。

**连通性测试**：发送最短 non-stream 请求（`max_tokens: 1`），超时 15s；只返回状态、延迟与模型名，不回显 Key。无 Key 的本地兼容服务也允许测试，真实 Provider 会返回 401。

**服务商预设（0.9.2 起，前端 `src/services/aiProviders.ts`）**：`AiSettings` 增加可选字段 `provider?: 'deepseek' | 'custom'`。选择预设时由前端填好 `baseUrl` 与候选 `model`，用户只需选服务商、选模型、填 Key；只有 `custom` 才展示 Base URL 输入。当前预设只有 DeepSeek：`baseUrl https://api.deepseek.com`、模型 `deepseek-flash`（DeepSeek-V4.1-Flash-1017）/ `deepseek-v4-pro`（V4-Pro-0813）、默认 `maxOutputTokens 4096`。`deepseek-chat`、`deepseek-reasoner` 已于 2026-07-24 下线，不再作为选项。旧配置缺 `provider` 时按 `baseUrl` 推断，推断不出来则视为 `custom`，不影响读写。

## 5. AI 上下文构建（前端 service）

```ts
interface AiContextRequest {
  book: Book;
  selection: ReaderSelection | null;
  chapterTitle: string | null;
  mode: 'ask' | 'explain' | 'translate' | 'summary';
  question: string;
  history: AiMessage[];
  settings: AiSettings;
}

interface BuiltContext {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  contextSummary: AiContextSummary;
  prompt: string;
  estimatedTokens: number;
}
```

规则：

1. 预算默认 2000 tokens（可配置 800–8000），有效预算为 80%；CJK 按 1 字≈1 token，拉丁按 4 字符≈1 token 估算。
2. 裁剪顺序：前文 → 后文 → 所在段落（保留至少 160 字）→ 历史（从最早移除）→ 选中文本（保留至少 200 字）；问题与模式指令永不裁剪。
3. system prompt 固定为“只依据给出上下文、不编造、引用用「」、简洁准确”；书籍/章节/选中/段落/前后文放入最后一条 user 消息。
4. 解释先概括再分点；翻译要求保留语气与术语、不添加解释；总结要求 3–5 条要点。
5. `context_json` 只保存 `{ bookTitle, author, chapterTitle, quote(40 字), quoteHash, mode, status, finishReason, usage }`，不保存完整正文。

## 6. 服务层接口（前端）

```ts
interface BookService {
  importFiles(paths: string[]): Promise<ImportOutcome[]>;
  list(filter: LibraryFilter): Promise<Book[]>;
  removeRecord(id: string, deleteCopy: boolean): Promise<void>;
  relocate(id: string, newPath: string): Promise<Book>;
}

interface ReaderService {
  open(book: Book): Promise<void>;
  close(): Promise<void>;
  goTo(target: Locator | TocItem): Promise<void>;
  search(q: string): AsyncIterable<SearchHit>;
}

interface ProgressService {
  load(bookId: string): Promise<ReadingProgress | null>;
  save(bookId: string, locator: Locator, percent: number): Promise<void>;
  flush(): Promise<void>;   // 关闭/失焦时强制落盘
}

interface AnnotationService {
  create(input: AnnotationInput): Promise<Annotation>;
  update(id: string, patch: Partial<AnnotationInput>): Promise<Annotation>;
  remove(id: string): Promise<void>;
  listByBook(bookId: string): Promise<Annotation[]>;
  jumpTo(ann: Annotation): Promise<void>;
}

interface AiService {
  buildContext(input: ContextInput): BuiltContext;
  chat(req: AiChatRequest): AsyncIterable<AiEvent>;
  cancel(requestId: string): Promise<void>;
  saveAnswer(conversationId: string, content: string): Promise<void>;
}
```

阶段 2 EPUB 与 PDF 子阶段实际实现（前端内部接口，无新增 Rust 命令）：

```ts
// services/readingService.ts
markBookOpened(book: Book): Promise<Book>;
loadReadingProgress(bookId: string): Promise<ReadingProgress | null>;
persistReadingPosition(bookId: string, locator: Locator, chapterTitle: string | null, percent: number): Promise<void>;

// services/bookFiles.ts
readBookBytes(path: string): Promise<ArrayBuffer>;  // 封装 book_read_file

// engines/reader.ts + engines/epub.ts + engines/pdf.ts
openEpub(options: OpenEpubOptions): Promise<{ engine: ReaderEngine; render: () => Promise<void> }>;
openPdf(options: OpenPdfOptions): Promise<{ engine: ReaderEngine; render: () => Promise<void> }>;
```

PDF 相关类型与设置：

```ts
interface OpenPdfOptions {
  data: ArrayBuffer;
  container: HTMLElement;
  initialLocator: Locator | null; // format:'pdf' 时按 page 恢复
  initialZoom: number;            // 0.6–2.5
}

interface ReaderTocItem {
  id: string;
  label: string;
  href: string;   // PDF 为 page:N
  depth: number;
  page?: number;  // PDF 1 基起始页
}
```

- `ReaderEngine` 新增可选 `setZoom(scale)`、`fitWidth(): number`，仅 PDF 实现；EPUB 不实现，调用方通过可选链。
- PDF 进度：`{v:1, format:'pdf', page, chapterTitle, percent}`；仓储解析要求 page 为正整数。
- 缩放设置键：`pdfZoom`（0.6–2.5）；EPUB 字号/行高仍为 `readerFontSize` / `readerLineHeight`。
- PDF.js 资源：`cMapUrl=/pdfjs/cmaps/`、`standardFontDataUrl=/pdfjs/standard_fonts/`，由 `scripts/copy-pdf-assets.mjs` 同步。

### 6.1 标注与选择（0.6.0 实际实现）

```ts
// services/annotationService.ts
interface AnnotationDraft {
  type: AnnotationType;
  color?: HighlightColor;
  locator: Locator;
  quoteText: string;
  contextBefore?: string | null;
  contextAfter?: string | null;
  noteText?: string;
  chapterTitle?: string;
}

loadAnnotations(bookId: string): Promise<Annotation[]>;
addAnnotation(bookId: string, draft: AnnotationDraft): Promise<Annotation>;
editAnnotationNote(id: string, noteText: string, type?: AnnotationType): Promise<Annotation>;
editAnnotationColor(id: string, color: HighlightColor): Promise<Annotation>;
removeAnnotation(id: string): Promise<void>;

// engines/reader.ts 可选扩展
onSelection?(cb: (selection: ReaderSelection | null) => void): () => void;
onAnnotationClick?(cb: (id: string) => void): () => void;
onAnnotationHover?(cb: (hover: ReaderAnnotationHover | null) => void): () => void;
setAnnotations?(annotations: Annotation[]): void;
clearSelection?(): void;
```

`AnnotationType = 'highlight' | 'bookmark' | 'note'`；`HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple'`。选择结果带 `locator`、`text`、`contextBefore/After`、`chapterTitle`、`rects`；TXT/MD 的 `locator` 是 `{format, charOffset, charLength}`，PDF 是 `{format, page, rects}`，EPUB 是 `{format, anchor, href}`。`ReaderView` 在 `loadReader` 与每次 CRUD 后调用 `setAnnotations`；点击高亮通过 `onAnnotationClick(id)` 回到批注弹窗；悬停通过 `onAnnotationHover({id,x,y})` 交给宿主浮层，EPUB 的坐标已换算到宿主窗口。`ReaderService.search()` 仍为规划接口，当前未实现。

### 6.2 笔记（0.8.0 实际实现）

```ts
// services/markdownService.ts
renderNoteMarkdown(markdown: string): Promise<string>; // markdown-it, html:false
noteExcerpt(markdown: string, limit?: number): string;

// database/repositories/notes.ts
listNotes(): Promise<Note[]>;
listNotesByBook(bookId: string): Promise<Note[]>;
getNote(id: string): Promise<Note | null>;
countNotes(): Promise<number>;
createNote(input: NoteDraft): Promise<Note>;
updateNote(id: string, input: NoteDraft): Promise<Note | null>;
deleteNote(id: string): Promise<void>;
```

`NoteDraft = { bookId, bookTitle, title, contentMd, annotationId?, locator?, chapterTitle? }`；`Note` 与数据库行一一映射，`locator` 解析为 `Locator | null`。`AiContextSummary` 新增可选 `locator`，由 `compactLocator` 生成，不含 PDF 的 `rect/rects`。Dev-only hook 暴露 `notes/note/createNote/updateNote/deleteNote/clearNotes`，生产版不存在。

### 6.3 导入错误语义（0.9.0 起，0.9.1 沿用）

- `importPaths(paths)` 始终返回 `ImportSummary`，不因单个文件失败抛异常；`items[].status` 为 `imported | duplicate | failed`，失败项带 `message`。
- EPUB/PDF 的容器解析失败（ EPUB `book.ready` 超时、PDF `getDocument` 失败 ）返回 `failed`，消息形如“文件损坏或无法读取：EPUB 文件损坏或读取超时”，不会写入书籍记录。
- 文件不存在/不是文件返回 `failed`，消息“文件不存在或不是文件”；不存在路径不会触发元数据解析。
- TXT/Markdown 元数据缺失不影响内容读取，仍可导入并带 `warning`；封面保存失败只附加 warning，不阻断书籍记录写入。
- `ReaderEngine.hasText?()` 不是 IPC，而是 PDF 引擎的进程内能力，仅用于扫描版提示；不改变已有阅读页接口。

## 7. 版本与兼容

- `Locator.v` 与 `InspectResult` 等结构带显式版本；读取旧版本时在 service 层迁移。
- 命令参数新增使用可选字段，删除/重命名走新命令（旧命令保留一个版本周期）。
- 数据库迁移与 IPC 版本解耦：先迁移数据，再启新 UI。

## 8. 日志

**0.9.1 现状：未实现持久化文件日志。** 应用只通过终端/开发工具输出运行信息，未写 `%APPDATA%/ReadFlow/logs`；因此不能把“日志路径”作为用户可用的诊断入口。该缺口已记录在 `docs/KNOWN_ISSUES.md`。

设计目标（后续版本）：结构化日志写入 `%APPDATA%/ReadFlow/logs/readflow-YYYYMMDD.log`，保留 7 天；字段为时间、级别、模块、事件、错误码、耗时。**禁止**记录书籍正文、选中文本、完整请求体与 Key；AI 请求只记录 provider、模型、token 估算、耗时、状态。实现前不得在文档或界面承诺已有日志文件。
