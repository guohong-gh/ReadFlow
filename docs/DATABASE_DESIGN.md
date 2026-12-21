# ReadFlow 数据库设计

版本：v1.7（开发计划阶段 6 发布准备后）
数据库：SQLite（实际路径 `%APPDATA%/com.readflow.app/readflow.db`，WAL 已验证）
迁移：`tauri-plugin-sql`（sqlx migrations），版本只增不改

## 1. 设计原则

1. 所有主键使用 UUID 文本。阶段 1 实际使用 UUID v4（前端 `crypto.randomUUID`）；如需时间有序可后续切换 v7，排序不依赖主键。
2. 时间统一 ISO-8601 UTC 字符串（`2026-12-14T00:24:05Z`）。
3. 阅读位置以 JSON 存储，`locator` 带 `v` 版本号，便于未来迁移。
4. 写操作追求原子：单表用单语句；多表操作按显式顺序执行并在失败时补偿。`tauri-plugin-sql` 未暴露事务 API，阶段 1 不依赖外键级联。
5. 删除书籍记录不等于删除原始文件；原文件路径只读，删除时只清理 `books` 目录内的副本。

### 1.1 阶段 1 落地注记

- 迁移 v1 `initial schema` 已真实执行；`INIT_SCHEMA` 的多语句整段建表可用（spike 中发现的执行权限问题已在正式工程按表拆分权限声明修复）。
- 实测库：9 张表 + `_sqlx_migrations`，`journal_mode=wal`，`foreign_keys=0`（每条连接默认关闭），因此删除完全按应用层显式顺序执行。
- 删除顺序：`ai_messages → ai_conversations → annotations → reading_progress → locate_history → notes(置空 book_id、保留 book_title) → books`；最后删除封面文件，原电子书文件不动。
- `cover_path` 存应用数据目录内绝对路径（`covers/{uuid}.png|jpg`），前端通过 `cover_read` 取 data URL，不把图片二进制放进数据库。
- 阶段 1 只有 `books`、`categories` 有业务数据；阶段 2/3 已使用 `reading_progress` 与 `annotations`，其余表待后续阶段。

## 2. 表结构

### 2.1 books

```sql
CREATE TABLE books (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  author        TEXT,
  format        TEXT NOT NULL CHECK (format IN ('epub','pdf','txt','markdown')),
  file_path     TEXT NOT NULL,
  storage_path  TEXT,
  file_size     INTEGER NOT NULL DEFAULT 0,
  file_mtime    INTEGER,
  content_hash  TEXT,
  cover_path    TEXT,
  category_id   TEXT REFERENCES categories(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'unread'
                CHECK (status IN ('unread','reading','finished')),
  favorite      INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
  missing       INTEGER NOT NULL DEFAULT 0 CHECK (missing IN (0,1)),
  last_opened_at TEXT,
  added_at      TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_books_last_opened ON books(last_opened_at DESC);
CREATE INDEX idx_books_category ON books(category_id);
CREATE UNIQUE INDEX idx_books_hash ON books(content_hash) WHERE content_hash IS NOT NULL;
CREATE UNIQUE INDEX idx_books_path ON books(file_path);
```

- `content_hash`：SHA-256（前 32 位十六进制足够去重时使用完整 64 位），软删除/重导入时用于判定重复。
- `file_path`：导入时的原始绝对路径，只读，用于重新定位与去重提示。
- `storage_path`：导入时复制到 `<安装目录>/books/{书名} [{短 ID}].{ext}` 的副本路径（迁移 v3 新增）。阅读、缺失检查、删除都优先走副本；为空表示仍按 `file_path` 读取（升级前的旧记录、或副本创建失败）。安装目录不可写时复制到 `<数据目录>/books`。
- 界面不直接暴露这两个字段：统一定义为“**书籍存储位置**”（`src/utils/bookLocation.ts`），当前使用 = `storage_path || file_path`，导入来源 `file_path` 仅折叠展示，供追溯与重新定位。底层双路径结构、复制、缺失检查、重定位与删除规则均不因此改变。
- 同一路径唯一；文件被移动后由“重新定位”更新路径并重建副本。
- `missing=1` 时仍保留记录，允许重定位；不自动删除。

### 2.2 categories

```sql
CREATE TABLE categories (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
```

### 2.3 reading_progress

```sql
CREATE TABLE reading_progress (
  book_id       TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  locator_json  TEXT NOT NULL,
  chapter_title TEXT,
  percent       REAL NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 1),
  updated_at    TEXT NOT NULL
);
```

一个书一条最新进度；不保留历史会话，`reading_sessions` 已在迁移 v2 移除。保存策略：500ms 防抖 + 5s 心跳强制 + `pagehide`/隐藏/返回/卸载 flush。

阶段 2 EPUB / PDF 与文本子阶段实现：均采用 500ms 防抖；返回书架、`beforeunload`、组件卸载时 flush。开发计划阶段 3 追加 5s 心跳与 `pagehide`/`visibilitychange` 立即冲刷，保存请求串行化，避免连续滚动时后写覆盖前写。写入为 `INSERT ... ON CONFLICT(book_id) DO UPDATE`，`percent` 在仓储层夹到 0–1。EPUB `locator_json` 示例：

```json
{
  "v": 1,
  "format": "epub",
  "anchor": "epubcfi(/6/6!/4/2/1:0)",
  "chapterTitle": "第三章 未来的想象",
  "percent": 1,
  "page": 1
}
```

PDF `locator_json` 示例：

```json
{
  "v": 1,
  "format": "pdf",
  "page": 8,
  "chapterTitle": "4.1 尾声",
  "percent": 1
}
```

PDF 解析要求 `page` 为有限正整数，读取时由 `openPdf()` 夹到实际页数。5s 强制保存已实现并验证；真实进程强杀/断电恢复仍未验证。

TXT / Markdown `locator_json` 示例：

```json
{
  "v": 1,
  "format": "txt",
  "charOffset": 2519,
  "chapterTitle": "第十章 结尾",
  "percent": 1
}
```

解析要求 `charOffset` 为非负有限数；恢复时定位到字符偏移最接近的正文块，再按当前字号/行高重算滚动位置。`chapterTitle` 为辅助显示，不参与主定位。

### 2.4 reading_sessions（已移除）

阶段 5 的 v1 schema 曾预留 `reading_sessions` 记录会话时长，但产品未使用。为避免修改已应用迁移的校验和，v1 保持原样；0.9.3 新增迁移 v2 删除旧库与新库中的该表：

```sql
DROP TABLE IF EXISTS reading_sessions;
```

### 2.5 annotations

```sql
CREATE TABLE annotations (
  id             TEXT PRIMARY KEY,
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('highlight','bookmark','note')),
  color          TEXT,
  locator_json   TEXT NOT NULL,
  quote_text     TEXT,
  context_before TEXT,
  context_after  TEXT,
  note_text      TEXT,
  chapter_title  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_annotations_book ON annotations(book_id, created_at DESC);
CREATE INDEX idx_annotations_type ON annotations(book_id, type);
```

- `locator_json` 对高亮/批注是范围（range）；书签是点位置。
- `quote_text` 冗余保存原文，定位失败时用于搜索回退。
- 删除书籍记录时级联删除标注（需在删除确认框中明确告知）。
- 0.6.0 实际使用：TXT/Markdown locator `{v:1,format:'txt'|'markdown',charOffset,charLength,chapterTitle,percent}`；PDF `{v:1,format:'pdf',page,rects:[{x,y,w,h}],chapterTitle,percent}`，矩形为 0–1 归一化；EPUB `{v:1,format:'epub',anchor:CFI Range,href,chapterTitle,percent}`。`color` 为 `yellow|green|blue|pink|purple`；`type='note'` 表示带批注的高亮，`bookmark` 的 `charLength` 为空/0。
- 未新增数据库迁移；现有 `annotations` 字段足够。标注 CRUD 由 `src/database/repositories/annotations.ts` 封装，删除书籍时仍按应用层显式顺序清理。

### 2.6 notes

```sql
CREATE TABLE notes (
  id            TEXT PRIMARY KEY,
  book_id       TEXT REFERENCES books(id) ON DELETE SET NULL,
  book_title    TEXT,
  title         TEXT NOT NULL,
  content_md    TEXT NOT NULL,
  annotation_id TEXT REFERENCES annotations(id) ON DELETE SET NULL,
  locator_json  TEXT,
  chapter_title TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_notes_book ON notes(book_id, updated_at DESC);
```

- 笔记是独立知识资产：删除书籍记录时**保留笔记**，`book_id` 置空、`book_title` 快照保留；跳回原文能力失效并明确提示。
- 0.8.0 实际实现：未改表结构；`repositories/notes.ts` 按 `updated_at DESC` 列出笔记；`locator_json` 复用 `Locator`（四格式），手工笔记可为 `NULL`；AI 来源只写入 compact locator（不含 PDF rects），标注来源保留 `annotation_id`，标注删除后由外键置空。搜索目前为前端标题/正文/书名/章节包含匹配，未建 FTS5。

### 2.7 ai_conversations / ai_messages

```sql
CREATE TABLE ai_conversations (
  id         TEXT PRIMARY KEY,
  book_id    TEXT REFERENCES books(id) ON DELETE CASCADE,
  title      TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE ai_messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('system','user','assistant')),
  content         TEXT NOT NULL,
  context_json    TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (conversation_id, seq)
);
CREATE INDEX idx_messages_conv ON ai_messages(conversation_id, seq);
```

- `context_json` 只存上下文摘要：`bookTitle`、`author`、`chapterTitle`、`quote`（选中文本前 40 字）、`quoteHash`、`mode`、`status`（ok/cancelled）、`finishReason`、`usage`；不重复存整段正文，控制库体积。
- Provider 归属与模型不新增字段：当前单 Provider（`default`），配置存 `settings.json`；后续多 Provider 如需审计再迁移加列。取消/错误状态通过 `context_json` 记录，不改 schema。
- 用户可在 AI 面板历史中删除单条会话或清空本书；只删除 `ai_messages` 与 `ai_conversations`，不影响标注与笔记。
- 删除书籍时应用层先删 `ai_messages`，再删 `ai_conversations`（外键关闭，不依赖级联）。

### 2.7.1 locate_history（迁移 v4，0.9.5 文本定位 P1）

```sql
CREATE TABLE locate_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  query         TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','chapter','percent','page')),
  target        TEXT NOT NULL,
  chapter_title TEXT,
  percent       REAL,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_locate_history_book ON locate_history(book_id, created_at DESC);
```

- 用途：按书保存最近 5 条定位输入（跳转成功后写入；同 `book_id + query` 先去重，再插入并裁剪到 5 条），面板空闲态展示，点一条等于填回输入并重新定位。
- `kind` 对应 `parseLocateInput` 的四种意图；`target` 是 `display()` 可直接消费的位置串（`offset:N` / CFI / `page:N` / 章节 href），仅作展示与排查用，未命中候选时不写入。
- 删除书籍时 `db_ops::delete_book_record_tx` 在删 `books` 前显式删除本表记录（外键关闭，不依赖级联）。
- 不建 FTS5；P2 跨书定位同样不入库，逐本抽取正文后做最多 6 本的内存 LRU 缓存并本地匹配；文本定位的全文索引只做内存缓存与文件缓存（`app_data_dir/textcache/`），不入库。

### 2.8 设置

非敏感配置使用 `@tauri-apps/plugin-store` 的 `settings.json`：

```json
{
  "theme": "light|dark|warm",
  "reading": { "fontFamily": "serif|sans|custom", "fontSize": 18, "lineHeight": 1.8, "paragraphSpacing": 1.0, "pageMode": "paginated|scroll" },
  "aiSettings": { "providerId": "default", "baseUrl": "https://api.openai.com/v1", "model": "gpt-4o-mini", "temperature": 0.3, "maxOutputTokens": 1200, "contextBudget": 2000 },
  "window": { "sidebarCollapsed": false, "aiPanelWidth": 380 }
}
```

API Key 不入 JSON，存 Windows Credential Manager：service `com.readflow`, account `provider:<id>`。

## 3. 阅读位置 Locator v1

统一外壳：

```ts
interface LocatorBase {
  v: 1;
  format: 'epub' | 'pdf' | 'txt' | 'markdown';
  chapterTitle?: string;
  percent?: number;      // 0–1，辅助显示
  fallbackText?: string; // 定位失败时的搜索锚点（≤ 80 字）
}
```

| 格式 | 字段 | 示例 |
|---|---|---|
| EPUB | `anchor`(CFI), `href` | `{"v":1,"format":"epub","anchor":"epubcfi(/6/4!/4/2/1:0)","href":"chapter2.xhtml","percent":0.34}` |
| PDF | `page`(1 基), `rects`(归一化) | `{"v":1,"format":"pdf","page":12,"rects":[{"x":0.1,"y":0.22,"w":0.8,"h":0.03}],"percent":0.34}` |
| TXT | `charOffset`, `charLength` | `{"v":1,"format":"txt","charOffset":2519,"charLength":18,"chapterTitle":"第十章 结尾","percent":1}` |
| MD | `charOffset`, `charLength` | `{"v":1,"format":"markdown","charOffset":1243,"charLength":24,"chapterTitle":"第八章 结尾","percent":1}` |

范围（高亮）：EPUB `anchor` 存 CFI Range；PDF `rects: Rect[]`；TXT/MD `charOffset + charLength`。书签为同格式的点 locator，`charLength` 不填。

**稳定性规则**：锚点与排版无关；字号/窗口变化只影响渲染，不改写 locator；PDF 缩放单独记录，用于恢复视觉比例但不作为位置基准。

## 4. 迁移策略

1. 迁移文件在 Rust 侧以 `Migration { version, description, sql, kind }` 声明，版本号从 1 递增。
2. 已发布迁移禁止修改；修正用新版本 + 数据转换 SQL。
3. 启动时自动执行；失败则停止进入主界面，展示迁移错误与数据库路径，不删除数据库（当前无持久化文件日志，见 `KNOWN_ISSUES.md` KI-09）。
4. 大版本升级前自动 `VACUUM INTO` 备份到 `%APPDATA%/ReadFlow/backups/pre-migration-<version>.db`，保留最近 3 份。
5. 索引变更同样走迁移；避免在 UI 线程执行大批量 UPDATE（启动后分片执行）。

## 5. 备份与恢复（0.6.0 实际实现）

- 备份：`VACUUM INTO` 到 staging，再复制 `readflow.db`、`settings.json`、`covers/`，写 `manifest.json`（formatVersion/appVersion/createdAt/bookCount/annotationCount/sizeBytes/coversIncluded/settingsIncluded/booksIncluded:false）。
- 恢复：校验 manifest 与 SQLite 头 → 复制为 `readflow.restore.db` + `restore-covers/` + `restore-settings.json`，写 `restore-pending.json`；应用下次启动、SQLite 打开前，先复制当前库到 `safety/readflow-before-restore-<timestamp>.db`（含 WAL/SHM）与设置安全副本，再替换 DB、封面与设置。失败保留当前库并写 `restore-result.json`。
- 不备份书籍文件：原文件与 `books/` 副本都不进备份包（备份只保证阅读数据与封面）。恢复后 `storage_path` 指向缺失副本时，启动检查会回退 `file_path`。备份包不含 API Key。
- 文本定位缓存 `app_data_dir/textcache/`（PDF 页文本 + item 坐标、EPUB 分章纯文本）也不纳入备份，缺失或损坏时下次定位自动重建。
- 备份不包含 schema 版本字段之外的完整性校验和；当前通过 SQLite 文件头与 manifest 校验，未做 `PRAGMA integrity_check`。

## 6. 数据完整性检查（启动时轻量执行）

1. `PRAGMA integrity_check` 仅在异常退出标记存在时执行（启动 < 200ms 目标）。
2. 清理超过 30 天的空 `ai_conversations`。
3. 重算 `missing` 标记（最多每 24 小时一次，避免频繁 IO）。
4. 孤立 `notes.book_id` 置空并保留 `book_title` 快照。

## 7. 容量估算

- 单书元数据 + 进度 < 1KB；标注平均 300B；AI 消息平均 1KB。
- 1000 本书、1 万条标注、5 万条消息约 60MB，SQLite 完全胜任。
- 封面缓存单独目录，按 book id 命名，限制单张 ≤ 500KB。

## 8. 0.9.x 发布准备注记

- 0.9.0 与 0.9.1 均未新增表、字段或索引，不需要迁移；`notes` 仍为 0.8.0 结构。0.9.1 只改打包配置（WebView2 内置引导）与 CSP，不触碰数据层。
- 0.9.2 与 0.9.3 同样不触碰数据库：AI 服务商、模型与思考模式只存在 `settings.json` 的 `aiSettings`（新增可选 `provider` / `thinkingMode` 字段），API Key 只在 Windows 凭据管理器；无迁移、无新表。
- 0.9.5 新增迁移 v4 `locate_history`（见 2.7.1）；`db_ops::tests` 在内存库中同步执行 `LOCATE_HISTORY_SCHEMA` 并断言删书会清空该表。其余 0.9.x 改动（books 副本 `storage_path` 为 v3）不变更本表结构。
- 备份格式仍为 `formatVersion=1`；阶段 6 E2E 以 17 本书（5 基线 + 12 临时样本）创建并校验备份，确认 `bookCount` 与 `readflow.db` 一致。
- 所有临时样本、标注与笔记在验收后清理；生产检查会删除测试 Key 并恢复默认 AI 配置。
- 数据库损坏恢复仍沿用 `safety/readflow-before-restore-*.db` 安全副本；阶段 3 的恢复流程在 0.9.0 全量回归中重新执行并通过，0.9.1 生产回归 26/26 覆盖备份入口。
