# ReadFlow 系统架构

版本：v1.11（0.9.5 未发布：文本定位 P3 与应用内更新后）
状态：阶段 1、阶段 2（EPUB / PDF / TXT / Markdown）、开发计划阶段 3（进度 / 标注 / 备份恢复）、阶段 4（AI 阅读助手）、阶段 5 基础笔记、阶段 6 发布打包与 0.9.5 文本定位（P0/P1/P2/P3）、应用内更新（GitHub Releases）已按此实现；偏离继续记录 ADR。

## 1. 架构目标

1. 阅读体验优先：四种格式使用各自引擎，不为统一代码牺牲渲染质量。
2. 边界清晰：UI、应用服务、阅读引擎、数据访问、原生能力五层分离。
3. 离线可靠：阅读、进度、标注不依赖网络；写库有事务与恢复策略。
4. 安全默认：Key 只在 Rust 侧可见；AI 请求经 Rust 代发；上下文有预算。
5. 可演进：引擎统一接口，新增格式或替换引擎不改 UI 与数据层。

## 2. 系统上下文

```
┌───────────────────────────── Windows 桌面（Tauri 2）─────────────────────────────┐
│  WebView2 (Vue 3 + TS)                    Rust Core                                │
│  ┌───────────────┐  invoke/event  ┌────────────────────────────────────────────┐  │
│  │ Views/Components│ <───────────> │ commands: books / txt / ai / secrets        │  │
│  │ Pinia stores    │               │ plugin-sql (SQLite, migrations)             │  │
│  │ Services        │               │ plugin-store (settings json)                │  │
│  │ Reader Engines  │               │ plugin-dialog / fs (file picking)           │  │
│  │                 │               │ backup: snapshot / restore / safety         │  │
│  └───────────────┘               │ keyring → Windows Credential Manager        │  │
│         │                        │ reqwest → OpenAI 兼容 API (SSE)             │  │
│         └── EPUB/PDF/TXT/MD 文件（本地路径，只读）                              │  │
└──────────────────────────────────────────────────────────────────────────────────┘
```

**关键决策**：AI 网络请求放在 Rust（reqwest），不让前端 fetch 直连。原因：避免 CORS 限制、Key 不进入 JS 内存、可统一超时/重试/取消。前端只负责消息组装与渲染。

## 3. 分层与目录

```
src/
  components/        # 通用与业务 UI（无数据库调用）
  views/             # 路由级页面：书架、阅读器、设置、笔记
  modules/           # 领域模块：books、reader、annotations、notes、ai、settings
  engines/           # 阅读引擎：epub/ pdf/ text/ + ReaderEngine 接口
  stores/            # Pinia：仅共享状态（当前书、主题、AI 会话）
  composables/       # 组合式逻辑：useReader、useSelectionMenu、useAutosave
  services/          # 应用服务：导入、进度、标注、AI 编排、备份
  database/          # 仓储层（封装 plugin-sql 调用与 SQL）
  types/             # 领域类型与 IPC 契约
  utils/             # 纯函数工具
src-tauri/
  src/               # commands、ai transport、secrets、txt codec
  capabilities/      # 最小权限白名单
docs/
```

依赖方向：`views/components → modules/services → engines/database → types/utils`；反向依赖禁止。Pinia store 不直接执行 SQL，只调用 service。

### 3.1 阶段 1 实际落地

阶段 1 只实现书架与基础设施，`modules/`、`engines/` 尚未创建（阶段 2 起使用）：

```
src/
  components/         # 18 个书架/通用组件
  views/              # Library / Recent / Categories / Notes / Settings
  stores/             # library.ts（数据状态）、ui.ts（主题/抽屉/确认/Toast）
  services/           # importService / libraryService / metadata / settingsService
  database/           # db.ts + repositories/books.ts / reading.ts（全部 SQL 收敛于此）
  engines/            # reader.ts（接口） + epub.ts（epub.js 引擎）
  composables/        # useCover / useBookActions / useImportPicker
  types/              # 领域类型 + IPC 契约
src-tauri/src/        # lib.rs（命令注册）、books.rs（inspect/cover/read_file）、db.rs、error.rs
```

## 4. 核心接口

### 4.1 ReaderEngine（阶段 2 + PDF 子阶段实现版）

```ts
export interface ReaderTocItem {
  id: string;
  label: string;
  href: string;
  depth: number;
  page?: number; // PDF 起始页（1 基）；EPUB 不用
}

export interface ReaderEngine {
  readonly toc: ReaderTocItem[];
  display(target?: string): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  resize(width: number, height: number): void;
  applyStyle(style: ReaderStyle): void;
  setZoom?(scale: number): void; // PDF 专用
  fitWidth?(): number;           // PDF 专用
  onLocation(cb: (loc: ReaderLocation) => void): () => void;
  onKey(cb: (event: KeyboardEvent) => void): () => void;
  onSelection?(cb: (selection: ReaderSelection | null) => void): () => void; // 阶段 3
  onAnnotationClick?(cb: (id: string) => void): () => void;                 // 阶段 3
  onAnnotationHover?(cb: (hover: ReaderAnnotationHover | null) => void): () => void; // 阶段 3
  setAnnotations?(annotations: Annotation[]): void;                          // 阶段 3
  clearSelection?(): void;                                                  // 阶段 3
  destroy(): Promise<void>;
}
```

阶段 2 的接口以“页面实际用到的能力”为准：打开时 `openEpub()` / `openPdf()` 返回 engine 与 `render()` 两段式，先完成目录/渲染器初始化，再在组件挂载后渲染首屏。`ReaderLocation` 暴露 CFI、href、章节名、百分比、页码、`atStart/atEnd`；`Locator` 按 `v:1 + format` 持久化，EPUB 用 CFI，PDF 用页码。

开发计划阶段 3 扩展：选择结果 `ReaderSelection` 带 `locator`、`text`、`contextBefore/After`、`chapterTitle`、`rects`；`setAnnotations` 由 ReaderView 在渲染后与标注 CRUD 后调用；点击正文/overlay/SVG 时通过 `onAnnotationClick(id)` 回到 `ReaderView` 打开批注弹窗；悬停通过 `onAnnotationHover` 把 `{id,x,y}` 交给 ReaderView 显示浮层。旧引擎未实现这些方法时调用方使用可选链，不破坏 EPUB 最小回归。

### 4.2 各格式引擎

| 格式 | 引擎 | 定位主锚点 | 关键补充 |
|---|---|---|---|
| EPUB | epub.js（Rendition + CFI） | CFI | 章节 href + 文本摘要容错；`rendition.annotations` 做高亮 |
| PDF | PDF.js（canvas + TextLayer） | 页码 + 归一化矩形 | 缩放独立于位置；搜索遍历页面文本 |
| TXT | 自研文本引擎（整文件 + 章节切块） | 字符偏移 + 章节标题 | Rust 侧整文件编码探测/解码；前端按空行与章节标题切块 |
| MD | markdown-it + 自研文本引擎 | 标题序号 + 段内字符偏移 | `html:false`；标题渲染后按 DOM 序号建立目录锚点 |

阶段 2 EPUB 实现注记：

- `book.renderTo()` 使用 `flow:'paginated'`、`spread:'none'`、`manager:'default'`，当前只做单栏分页。
- 章节在沙箱 iframe 中渲染；为规避 WebView2 对 `about:srcdoc` 的 “Blocked script execution” 报错，改用 `method:'blobUrl'` + `allowScriptedContent:true`，并在每章 `<head>` 最前注入 `script-src 'none'` 的 CSP；实测书籍内联脚本探针不执行。
- iframe 内的键盘事件不会冒泡到宿主，通过 `rendition.hooks.content` 注册 `keydown` 并转发给 `ReaderView`。
- 进度百分比优先取位置表，位置表未就绪或返回 0 时按 `atEnd/atStart` 与章节位置回退；书末恢复不会显示 0%。
- `destroy()` 先移除监听、销毁 rendition，延迟 220ms 再销毁 book，规避 epub.js 异步 CSS 替换链报错。

PDF 子阶段实现注记：

- `src/engines/pdf.ts` 动态导入 `pdfjs-dist`；`cMapUrl`/`standardFontDataUrl` 指向 `public/pdfjs/`，由 `scripts/copy-pdf-assets.mjs` 在 dev/build 前同步，解决中文 PDF 缺字。
- 连续滚动用 `.pdf-page` 占位 + `IntersectionObserver` 懒渲染；canvas 按 `devicePixelRatio`（上限 2）绘制，文本层用 `TextLayer({ textContentSource: page.streamTextContent() })`。
- 缩放/销毁时提升 epoch 并 `RenderTask.cancel()`，旧任务完成后检查 epoch，不提交迟到结果；页面尺寸按原页面比例重建。
- 页码由滚动位置计算；上一页/下一页调用 `display('page:N')`；百分比按 `(page-1)/(total-1)`，末页 100%。
- Outline 递归解析 `dest` 为 1 基页码；PDF 主题只改变阅读壳，纸面固定白色。
- PDF locator 为 `{v:1, format:'pdf', page, chapterTitle, percent}`；缩放设置存 `pdfZoom`。

TXT / Markdown 子阶段实现注记：

- Rust 命令 `book_read_text(path)` 返回 `{text, encoding}`；`chardetng` 整文件探测编码，`encoding_rs` 解码；上限 32MB，解码出现替换字符时返回 `DECODE_ERROR`。
- `src/engines/text.ts` 为 TXT/MD 共享引擎：TXT 按空行与“第…章/序章/前言/后记/尾声/终章/楔子/引子”切块，Markdown 动态导入 markdown-it（`html:false`、`linkify:true`）。
- 目录锚点按 DOM 序号生成 `heading:md-h-N` / `heading:txt-h-N`；无章节 TXT 回退“正文”。
- 阅读位置使用 `{v:1, format:'txt'|'markdown', charOffset, chapterTitle, percent}`；恢复时按字符偏移定位到最接近的正文块，再按当前字号/行高重算滚动。
- 末章跳转引入动态 `.text-end-spacer`，使最后一章可对齐顶部；接近底部时吸附到 `scrollHeight - clientHeight`，并让“下一页”按滚动状态禁用。

开发计划阶段 3 标注实现注记：

- 标注数据统一为 `Annotation`：`type` 为 `highlight|bookmark|note`，`locator` 为范围或点，颜色 5 种；TXT/Markdown 高亮用 `charOffset + charLength`，渲染为 `<mark class="reader-hl hl-{color}">`，批注追加 `is-note`；跨 inline 节点时按文本节点切分，保留原标签与正文。
- PDF 高亮不写入 PDF 文件：选区按 `PDF.js viewport.convertToViewportRectangle` 归一化到 0–1，overlay `.reader-pdf-hl` 绝对定位在页面容器内；缩放/重排后按新 viewport 重新计算。overlay `pointer-events:none` 不阻挡文本层划词，点击由 `handleAnnotationClick` 做矩形命中测试。
- EPUB 高亮用 `rendition.annotations.add('highlight', cfiRange, …)`；epub.js 的 SVG `<g>` 默认 `pointer-events:none`，宿主为其设置 `pointer-events:all`、cursor 与 class；`setAnnotations` 做差量更新，避免同 CFI 移除后立即重加导致高亮丢失。epub.js 的 `className` 参数只接受单个 class token，`is-note` 由宿主 `setAttribute` 追加。
- 悬停：文本直接命中 `mark[data-annotation-id]`；PDF 在 `.pdf-scroll` 的 `pointermove` 上用页码和 0–1 矩形做命中，overlay 仍保持 `pointer-events:none`；EPUB 在 `<g>` 上监听 `pointerenter/pointerleave`，并把 iframe 内坐标加上 `frameElement` 的宿主偏移。三者都通过 `onAnnotationHover` 回调 id 与 `{x,y}`，ReaderView 用 `pointer-events:none` 的 Teleport 浮层显示。
- 高亮视觉：文本/PDF 背景提高到 0.72–0.74，并用 `inset 0 -3px` 底部色带；暗色主题切换为 0.34–0.36 背景与更亮色带；EPUB 按 `ReaderStyle.background` 判断明暗，亮色 `fill-opacity` 0.68、暗色 0.44，批注 0.50/0.36，主题切换时重刷已有 SVG。
- ReaderView 统一持有 `annotations`、`selection`、`noteSource`；`createHighlight` / `toggleBookmark` / `saveNote` / `deleteAnnotation` 写库后立即 `setAnnotations`，避免只改数据库不重绘。
- 进度写入串行化：`persistReadingPosition` 走保存队列，5s 心跳定时 flush 最新 locator；`pagehide`、`visibilitychange(hidden)`、返回书架、组件卸载均触发立即保存。

### 4.3 文本定位（P0 ~ P3，0.9.5）

目标：把在别处看到的原文粘贴进阅读页，在本书内找到位置、跳过去并闪烁一下。全程本地计算，不写标注、不改书、不联网、不新增依赖。P0 不新增数据库迁移与 Rust 命令；P1 为定位历史新增迁移 v4（`locate_history`），为文本缓存落盘新增 `textcache_*` Rust 命令；P3 新增 `text_export_write` 用于把定位结果导出为本地 `.md/.txt`（设计稿第 6 节「无 Rust 新命令」只对 P0 成立：前端没有写文件能力）。设计稿见 [`FEATURE_TEXT_LOCATE.md`](FEATURE_TEXT_LOCATE.md)。

```
LocatePanel → useTextLocate.submit()
   → parseLocateInput(raw)  ── percent / chapter / page / text
   → engine.locateText(text, {scope, limit:5})
        → services/textLocate.searchIndex()  三轮匹配 + Top5
   → 面板列候选（章节 + 百分比 + 上下文 + 精确/近似）
   → 点击/↑↓+Enter → close → display(hit.target) → engine.flash?(hit) → toast
```

- **归一化与映射**（`src/services/textLocate.ts`，纯函数、不依赖 Tauri）：按码点去掉零宽字符、`-\n` 断词连字符连同换行一起删、空白（含全角空格）折叠为单空格，再逐字符 NFKC；随后把弯引号/直角引号统一成 `"`、各种连字符与破折号统一成 `-`、`…` 与 `。` 统一成 `.`、`、` 统一成 `,`，并折叠连续的 `.`/`-`。过程中用紧凑 `Uint32Array` 记录「归一化码元 → 原文码元」映射，命中区间可反查原文偏移；另提供只保留字母数字并小写的「骨架」索引，用于标点差异兜底。
- **三轮匹配**：① 整段精确（含骨架精确，score 0.95）；② 按句分片（≥10 字），用「片段命中位置 − 片段在 query 中的偏移」反推整段起点并按容差聚合，簇内按去重片段数计比例，≥0.5 命中；③ 以命中点为种子取 ±300 字窗口做 LCS 近似，覆盖率 ≥0.6 命中。结果按分数降序、起点升序去重合并，取 Top5；无命中时返回 3 条覆盖率 0.25–0.6 的「最相近段落」，供面板提示译本或 OCR 差异。
- **三格式换算**：TXT/Markdown 在引擎内维护「块文本 + `\n`」的检索串与块区间表（与 `display('offset:N')` 使用的块级 `data-offset` 口径分开），命中换算成块起点得到 `offset:N`，闪烁用 `<mark class="reader-locate-flash">` 包住命中区间，1.2s 后拆掉并 `normalize()`；EPUB 用 `book.load(href)` 取原始 XHTML（不挂渲染 DOM、不触发 spine content hooks），逐章拼全书文本并记录每个文本节点的偏移，命中后 `createRange` → `section.cfiFromRange(range)` 得到 CFI，`display(cfi)` 跳转，闪烁用 `rendition.annotations` 临时加一条 highlight 再移除；CFI 生成失败时回退章节 href。PDF 逐页 `getTextContent()` 按坐标拼文本（复用 `hasText()` 判断），命中只给 `page:N`，P0 不做矩形高亮。
- **失败与边界**：PDF 无文本层抛 `{code:'UNSUPPORTED_NO_TEXT_LAYER'}`，面板显示「扫描版不支持定位」；百分比跳转由引擎的 `locatePercent` 各自换算（TXT 按总字符、EPUB 优先 `locations.cfiFromPercentage`、PDF 按页码），ReaderView 不感知格式差异；文本上限沿用 TXT/MD 32MB、PDF 512MB。面板打开与浏览候选不改动阅读进度，只有真正跳转才 `display()`。
- **P1 · 定位历史**：迁移 v4 新增 `locate_history`（`book_id/query/kind/target/chapter_title/percent/created_at` + `(book_id, created_at DESC)` 索引）。`src/database/repositories/locateHistory.ts` 每次跳转成功后写入（同 `book_id + query` 先去重），再裁剪为最近 5 条；删除书籍时 `db_ops::delete_book_record_tx` 显式清理该表。面板空闲态显示「最近定位」，点击一条等于把输入填回并重新提交；历史按书隔离。
- **P1 · 进度条**：`LocateOptions.onProgress?(done, total)` 由引擎在首次建索引时回报（PDF 逐页、EPUB 逐章），`useTextLocate` 按 80ms 节流写入 `progress`，面板渲染 `role="progressbar"` 的进度条与 `done / total` 文案，完成、取消或出错时清空。
- **P1 · 文本缓存落盘**：PDF 把已抽取的 `{page, text, items:[{start,end,rect}]}`（`rect` 为页面归一化 0~1 矩形，旋转/倒置文本为 `null`）落成 `textcache/<cacheKey>.json`；EPUB 把各章 `{href, text}` 落成同类 JSON，建全书文本时优先用缓存的纯文本（不再逐章解析 XHTML），命中候选后再按需 `book.load` 取节点表算 CFI。`cacheKey` 由 `useReaderEngine` 生成 `${format}-v1-${bookId}-${contentHash 前 12 位}`，经 `OpenPdfOptions/OpenEpubOptions.cacheKey` 传入；读到的缓存损坏或字段不合法按未命中重建，缓存不含新增章节时才回写，二次定位不重写文件。读写由 Rust `textcache_read/textcache_write/textcache_delete`（`src-tauri/src/textcache.rs`）完成：目录 `app_data_dir/textcache/`（与 `covers/` 同级），key 复用 `sanitize_id` 白名单（非空、≤64、`[A-Za-z0-9_-]`），单文件上限 64MB，写入先写 `.json.tmp` 再改名；所有失败在引擎侧静默忽略。
- **P1 · PDF 矩形闪烁**：`flash(hit)` 用命中区间裁剪页内文本 item 的矩形（按字符比例），合并同行相邻/重叠块，生成 `.reader-pdf-locate-flash` 绝对定位块挂到页面既有 `.pdf-highlight-layer`（`pointer-events:none`，与标注同层，不落库），约 1.2s 后移除；`destroy()` 时清理。
- **P1 · 剪贴板自动填入**：`textLocate.ts` 的纯函数 `looksLikeProse` 过滤链接、JSON/数组、HTML、短词与数字占比过高的文本；面板打开且输入框为空时调用 `navigator.clipboard.readText()`，判定像正文才填入并显示「已从剪贴板自动填入」提示，读取被拒绝或无权限时静默跳过。
- **P2 · 繁简/异体字映射**：`src/services/hanzi.ts` 内置从 OpenCC 官方 `TSCharacters.txt`（Apache-2.0）筛选的 3221 条单字「繁/异体 → 简」映射，`buildNormalized` 在 NFKC 与标点归一之后逐字符简化并保留 1:1 原文位置回指；不新增依赖、不联网。
- **P2 · 跨书定位流程**：面板范围新增「书库」（书库其他书，排除当前书；只接受原文匹配，输入章节/百分比/页码会提示切回全书/本章）。`useTextLocate.searchLibrary` 经 `crossBookLocate.searchLibraryLocate` 逐本处理：TXT/MD 调 `readBookText`；EPUB 调 `extractEpubBookText`（`book.load` 抽纯文本、不挂 DOM）；PDF 调 `extractPdfBookText`（复用 `assemblePageText` 与 textcache）；抽取结果按 `书 id + 内容哈希 + 文件大小` 做最多 6 本的内存 LRU，不写数据库；超限（TXT/MD >32MB、EPUB >256MB、PDF >512MB 或 PDF 256–512MB 超出 `book_read_file` 上限）逐本跳过并汇总提示。命中转成带 `bookId/bookTitle` 的 `CrossBookHit`；点击后 `ReaderView.openBookAt` 路由到 `/read/:id?locate=…&pct=…&ch=…`，`App.vue` 阅读页容器按 `bookId` 重挂载，目标 ReaderView 在 `engineReady` 时消费 query（清掉 query 后 `resumeFromQuery` 在本书全书范围重新匹配，按百分比/章节名选最接近候选并跳转闪烁）。
- **P2 · AI 辅助大意定位**：面板「只记得大意？用 AI 先想关键词」开关默认关闭且每次打开面板重置；勾选后 `locateAi.generateLocateKeywords` 复用现有 AI 设置与 SSE 流（temperature 0.2、输出上限 ≤256）把用户输入的大意描述（≤1000 字）转成关键词，**仅发送用户输入的大意，不发送书名、作者、书籍正文或阅读位置**；`parseLocateKeywords` 为纯函数，兼容 JSON 数组/换行/顿号逗号/编号引号并去重限 5 个；关键词随后按当前范围在本地逐词匹配（书库范围复用跨书检索）并合并去重，关闭面板或新搜索会取消请求并丢弃过期结果。
- **P3 · 结果导出**：`src/services/locateExport.ts` 把候选（书名/章节、百分比、上下文、精确/近似）、近似段落、跳过说明与 AI 关键词整理为 Markdown；「复制结果」调用 `navigator.clipboard.writeText`，「导出 .md」用系统保存对话框选路径后调 Rust `text_export_write(path, content)`（只允许 `.md/.markdown/.txt`、≤2MB，父目录不存在自动创建，错误码 `EXPORT_PATH_INVALID` / `UNSUPPORTED_EXPORT_FORMAT` / `EXPORT_TOO_LARGE`）。导出只写用户选定文件，不动书库与数据库。
- **P3 · 扫描 PDF 与进度/取消**：扫描版 PDF 无文字层时面板提示改为明确建议先 OCR；单本首次建索引与跨书检索都通过 `LocateOptions.onDetail` 显示当前读取页码/章节名（80ms 节流），PDF 每 8 页、EPUB 每 8 章用 `setTimeout(0)` 让出主线程（跨书另在书与书之间让出）。`LocateOptions.signal` / `searchLibraryLocate` 的 `signal` 由 `cancel()` 置 `aborted` 并清空 UI；单本 `buildBookText`、PDF 页循环与 `extractEpubBookText` / `extractPdfBookText` 逐章/逐页检查，取消即抛 `LOCATE_ABORTED` 并跳过写缓存；过期结果按 token 丢弃。

### 4.4 备份与恢复

- 前端 `backupService.createBackup(parent)` 先 `VACUUM INTO` 到 staging DB，再由 Rust `backup_finalize` 复制 `readflow.db`、`settings.json`、`covers/`，写 `manifest.json`（formatVersion/appVersion/createdAt/bookCount/annotationCount/sizeBytes/coversIncluded/settingsIncluded/booksIncluded:false）。
- 恢复：选择备份后 Rust `backup_restore_prepare` 校验 manifest 与 SQLite 头，复制到 `readflow.restore.db`、`restore-covers/`、`restore-settings.json`，写 `restore-pending.json`。
- 下次启动在 `setup` 中、`tauri-plugin-sql` 打开数据库之前调用 `backup::apply_pending_restore`：先把当前库复制到 `safety/readflow-before-restore-<timestamp>.db`（含 `-wal/-shm`）与设置安全副本，再替换 DB、封面、设置；成功后写 `restore-result.json`，前端 `takeRestoreResult()` 读取并 toast 提示。失败保留当前库并写 `ok:false` 结果。
- 备份不包含书籍文件（原文件与 `books/` 副本）；`app_data_dir/textcache/`（文本定位缓存）同样不纳入备份，恢复或清理后按需重建。恢复后记录里的 `storage_path` 若指向不存在的副本，启动检查会回退原文件，原文件也缺失时按缺失标记处理。

### 4.5 数据访问

- `database/` 暴露仓储函数（books/progress/annotations/notes/ai），内部使用 `@tauri-apps/plugin-sql`。
- SQLite 文件位于应用数据目录 `readflow.db`；迁移由 `tauri-plugin-sql`（sqlx）管理，版本号递增、不可修改已发布迁移。
- 写操作使用事务；批量导入逐本提交，失败不污染其他记录。

### 4.6 AI 链路

```
SelectionMenu → AiPanel → aiContext.buildAiContext() → ai_stream(request)
   → Rust ai.rs: keyring 读取 provider:default → reqwest POST {baseUrl}/chat/completions (stream)
   → Event: ai://delta/{id} → 前端增量渲染
   → Event: ai://done|error/{id} → 落库 ai_messages（context_json 摘要）
取消：ai_cancel(id) → CancellationToken 中断读取 → ai://done finishReason=cancelled
```

Rust 侧：`src-tauri/src/ai.rs` 用 keyring（service = `com.readflow`, account = `provider:<id>`）读写 Key；`secret_has` 只返回是否存在，不向前端返回明文；AI 配置（baseUrl/model/temperature/maxOutputTokens/contextBudget）存 plugin-store 的 `aiSettings`，不含 Key。请求由 Rust 代发，前端只传消息体。

上下文预算：默认 2000 tokens（设置 800–8000），取 80% 有效预算；优先保留问题与指令，再依次裁剪前文、后文、所在段落、历史、选中文本。`context_json` 只保存书名、作者、章节、40 字引用、哈希、模式、状态与 finishReason/usage，不保存完整正文。

SSE 解析：逐行读取 `data:`，忽略注释与空行，`[DONE]` 结束；`finish_reason=length` 映射为“达到长度上限”；取消与错误分别发 `ai://done` / `ai://error`，前端按事件清理监听器。错误码：`AI_AUTH`、`AI_ENDPOINT`、`AI_RATE_LIMIT`、`AI_BAD_REQUEST`、`AI_PROVIDER_ERROR`、`AI_TIMEOUT`、`AI_NETWORK`、`AI_BAD_RESPONSE`、`AI_KEYRING_ERROR`。

### 4.7 状态管理

Pinia 只保存跨组件共享状态：

- `useLibraryStore`：书架筛选/视图模式（数据源仍来自 service）。
- `useReaderStore`：当前书、当前 locator、显示设置、纯净模式。
- `useAiStore` 规划中；当前 AI 会话与流式状态留在 `AiPanel` 组件内，避免与数据库双源。
- `useUiStore`：主题、面板展开、全局提示。

组件内部瞬时状态留在组件；不把数据库结果长期缓存在 store 中造成双源。

### 4.8 笔记实现注记（0.8.0）

- 数据：`repositories/notes.ts` 封装 notes CRUD；`Note` 映射 `locator_json`、`book_id`、`book_title`、`chapter_title`，书籍删除后 `book_id=NULL` 但保留标题快照；`annotation_id` 外键 `ON DELETE SET NULL`。
- 页面：`NotesView` 只做列表/搜索/筛选/删除确认/跳转；`NoteEditorModal` 负责新建与编辑，`seed` 用于阅读器/AI 预填，`note` 用于编辑。有关联 locator 时书籍选择锁定，避免跳回失效。
- 跳转：笔记页跳 `/read/:bookId?note=<noteId>`；ReaderView 在 `reader-viewport.is-ready` 后读取笔记并校验 `note.bookId === book.id`，再按 `locatorTarget` 转成 PDF `page:N` / EPUB CFI / 文本 `offset:N`，调用 `engine.display(target)`；失败分别 toast“找不到/另一本书/没有原文位置”。
- 笔记 Markdown：`services/markdownService.ts` 动态加载 markdown-it（`html:false`）渲染预览；`noteExcerpt` 去标记后截取列表摘要，不把富文本缓存进数据库。
- AI 与标注来源：`AiContextSummary.locator` 使用 `compactLocator` 只保留 `v/format/chapterTitle/percent/anchor/href/page/charOffset`，避免 `context_json` 重存 PDF rects；标注面板与 AI 消息各自发 `save-note`，ReaderView 统一打开编辑器并在保存后刷新列表、关闭 AI 面板。
- 工具条：五色 | 批注 | 笔记 | AI 四入口 | 关闭，最大宽度 590px；笔记入口沿用 15px `NotebookPen` 图标，不新增浮层。

### 4.9 发布前加固注记（0.9.0 / 0.9.1）

- **扫描 PDF 识别**：`ReaderEngine.hasText?()` 为 PDF 专用可选方法；`PdfReader` 依次读取前 3 页 `getTextContent()`，任一项 `str.trim()` 非空即视为有文本层。ReaderView 打开完成后异步探测，按引擎实例比对避免迟到结果回填到下一本书；无文本时显示顶部 `reader-pdf-scan-note`，不提供 OCR 假入口。
- **损坏文件导入**：`metadata.ts` 的 `withTimeout` 只用于可预期的阻塞点：EPUB `book.ready` 6s、metadata 5s、封面 5s，PDF `getDocument` 12s、封面渲染 10s。`importService` 对 EPUB/PDF 元数据异常直接返回 `failed`，不再把无效文件写入书架；TXT/Markdown 元数据缺失仍回退文件名，因为其内容读取不依赖容器解析。
- **样本与性能**：`scripts/make-release-samples.py` 生成四格式各 5 个样本；阶段 6 E2E 以真实页槽、文本层、DOM 段落数、首屏耗时、备份清单、进程内存与残留 DOM 作为断言，不以“页面能打开”代替性能与释放检查。
- **打包**：Tauri `bundle.targets=["nsis"]`；NSIS 使用 Tauri 缓存的 NSIS 3.13 生成，绿色版为同一 release exe 加使用说明压缩。0.9.1 起 `bundle.windows.webviewInstallMode = embedBootstrapper`，安装包内置 WebView2 Evergreen 引导程序（安装包从 5.90MB 增至 7.79MB）；绿色版不含引导，仍依赖系统 Runtime。
- **CSP（0.9.1 落地）**：`app.security.csp` 以响应头下发，实际值为 `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; frame-src blob:; worker-src 'self' blob:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; form-action 'self'`。逐项理由：`script-src` 与 `style-src` 保留 `'unsafe-inline'` 以兼容 Vue 内联样式与 EPUB blob iframe 内 epub.js 注入；`img-src data: blob:` 供封面 data URL 与位图；`frame-src blob:` 供 EPUB iframe；`worker-src blob:` 供 pdf.js worker；`connect-src ipc: http://ipc.localhost` 供 IPC。`devCsp` 额外放开 `ws://localhost:1420 http://localhost:1420` 支持 Vite HMR。EPUB iframe 自身仍注入 `script-src 'none'`，书籍内脚本被拦截；生产版实测策略生效（注入外部脚本触发 `script-src-elem` 违规），开发态 `pnpm tauri dev` 亦零违规。
- **版本策略**：0.9.3 是发布候选；干净 Windows 10/11、真正缺少 WebView2 的机器与旧 WebView2 未验证，不能用“安装包已生成”代替兼容性结论。正式 1.0.0 需以干净环境验证结果作为准入门槛。

### 4.10 AI Provider 配置层（0.9.2）

- **分层**：`src/services/aiProviders.ts` 只描述“服务商是什么”（Base URL、候选模型、默认输出上限、界面提示）；`aiService.ts` 负责读写 `settings.json`、归一化旧配置、调用 keyring；Rust `ai.rs` 只认 `AiProviderConfig`（providerId/baseUrl/model/temperature/maxOutputTokens），不感知服务商品牌。加新服务商只需在 `AI_PROVIDERS` 增加一条预设。
- **配置形态**：`AiSettings` 增加可选 `provider?: 'deepseek' | 'custom'`。选择预设时 `baseUrl`/`model` 由前端填好，用户只选服务商、选模型、填 Key；`custom` 才渲染 Base URL 输入框。旧配置缺 `provider` 时按 `baseUrl` 推断，避免升级后配置被判为无效。
- **保存语义**：设置页只有一个主按钮「保存并测试」——先 `settings_set` 落盘配置，若有新 Key 再 `secret_set` 写入 Windows 凭据管理器，随后自动 `ai_test`。0.9.1 的两个独立按钮（保存 Key / 保存配置）已删除，这是“保存 Key 当时能用、重开连不上”的根因。
- **Key 可观测性**：`secret_hint` 从 keyring 读取后只返回 `••••` + 末 4 位，前端显示“已保存 ••••8c8c”；不返回明文，不写日志，不进入 `settings.json`。
- **DeepSeek 接口**：`baseUrl = https://api.deepseek.com`（`/v1` 只是兼容别名），模型 `deepseek-flash` / `deepseek-v4-pro`；`deepseek-chat`、`deepseek-reasoner` 已于 2026-07-24 下线。思考模式默认开启且忽略 `temperature`，思维链走 `delta.reasoning_content`，本项目只解析 `delta.content`，因此预设把输出上限默认设为 4096；0.9.3 起支持在「高级 → 思考模式」里关闭思考，前端只在 DeepSeek 预设下把 `thinking: disabled` 传给 Rust，Rust 原样写入请求体 `{"thinking":{"type":"disabled"}}`；自定义服务商不发送该字段。思维链 `delta.reasoning_content` 仍不展示（见 KNOWN_ISSUES KI-31）。

### 4.11 应用内更新（0.9.5 未发布）

- **入口与配置**：设置页新增「软件更新」区，默认更新源为 `guohong-gh/ReadFlow`（`DEFAULT_UPDATE_REPO`），用户可改填其他 GitHub 公开仓库 `owner/repo`（支持完整仓库链接），保存到 `settings.json` 的 `updateRepo`（`src/services/updateService.ts` 的 `normalizeUpdateRepo` 统一校验与规范化）；未保存过设置或清空时回退默认仓库。
- **检查**：`update_check(repo, current_version)`（`src-tauri/src/update.rs`）带 User-Agent 请求 `https://api.github.com/repos/{owner}/{repo}/releases/latest`；校验仓库格式、解析 release（tag/name/body/published_at/html_url/assets），按数值段比较版本并区分预发布；从资产中优先选 `*setup*.exe`/`*installer*.exe`，其次 `.exe`/`.msi`，若资产带 `sha256:<64hex>` digest 则一并返回。错误统一为 `{code,message}`（`UPDATE_REPO_INVALID`、`UPDATE_NOT_FOUND`、`UPDATE_RATE_LIMIT`、`UPDATE_NETWORK`、`UPDATE_HTTP`、`UPDATE_RESPONSE_INVALID` 等）。
- **下载**：`update_download(repo, url, asset_name, expected_sha256)` 只接受 `https://github.com/{repo}/releases/download/...` 链接（`reqwest` 重定向策略仅允许 `github.com` / `objects.githubusercontent.com` / `release-assets.githubusercontent.com`），文件名白名单字符且仅 `.exe/.msi`，写入 `app_data_dir/updates/<文件名>.download`，流式写盘同时发 `update://progress` 事件（前端显示已下载 / 总量与百分比），上限 512MB；若提供 `expected_sha256` 则流式计算 SHA-256，不匹配删除临时文件并报 `UPDATE_CHECKSUM_MISMATCH`，通过后改名为最终安装包；未提供 digest 时在 UI 明示「未提供校验值」。
- **启动安装**：下载完成后经 `ui.askConfirm` 确认，调用 `update_open_installer(path)`；该命令用 `canonicalize` 校验文件必须位于 `app_data_dir/updates/` 内且为 `.exe/.msi`，`.exe` 直接 `Command::spawn`，`.msi` 走 `msiexec /i`。不做静默后台更新、不自动重启，也不验证代码签名；NSIS 安装包未签名时 Windows 仍可能弹 SmartScreen。
- **安全与边界**：仅支持公开 GitHub 仓库（无 Token、无私有仓库访问）；检查与下载均需联网，失败不会影响阅读功能；`pnpm check` 与 Node/Rust 单测覆盖解析与校验，真实仓库发布链路需用户配置实际仓库后手工验证。

## 5. 关键流程

### 5.1 导入

1. `dialog.open` 选文件 → `book_inspect(path)`（Rust：格式嗅探、大小、哈希、编码探测）→ 引擎抽元数据（EPUB/PDF/MD 在前端解析，TXT 在 Rust）。
2. 哈希去重 → 事务写 `books` → 封面缓存落到 `covers` → 书复制到 `<安装目录>/books/书名 [短 ID].ext` 并把路径写入 `storage_path`（原文件不改动；安装目录不可写时回退数据目录）。
3. 失败回滚并提示具体原因；不留下半条记录。

### 5.2 打开与恢复

1. 校验文件存在 → 引擎 `open` → `mount`。
2. 读取 `reading_progress.locator` → `goTo`；失败则按 `fallbackText` 搜索，再失败回第一章并提示。
3. 监听滚动/翻页 → `useAutosave` 防抖 1s，5s 强制；`visibilitychange`、窗口关闭前 flush。

### 5.3 AI 提问

1. 选区（text + locator + chapterTitle + paragraphText + contextBefore/After）→ `buildAiContext`。
2. 组装 system prompt + 最近 8 条历史 + 当前书籍/章节/选中/段落/前后文 + 任务，按 80% 有效预算裁剪。
3. 调用 `ai_stream`；增量渲染；完成后写入 `ai_messages`（含 context 摘要、status 与 finishReason）。
4. 取消：`CancellationToken` 立即停止读取，保留已生成片段并写 `status=cancelled`。
5. 失败：错误显示可读消息与重试按钮；已生成片段仅在 UI 保留，不写半条助手消息。

## 6. 可靠性设计

- **进度**：内存快照 + 定时落盘 + 退出钩子；数据库 WAL 模式；写入失败重试一次并提示。
- **标注**：创建后立即返回本地 id（乐观更新），落库失败标记待重试。
- **备份**：`VACUUM INTO` 生成一致性快照，附 settings.json；恢复前自动备份当前库。
- **文件丢失**：只用 mtime + size + hash 中的两项判定，避免误报；重定位时允许用户跳过哈希校验。
- **崩溃**：启动时清理 `pending` 状态；迁移失败不删库，保留原文件并提示路径。

## 7. 安全

- Tauri capability 最小化：仅 main 窗口；fs 仅访问用户选择路径与应用数据目录。
- 禁止远程 URL 加载；CSP 在阶段 1 收紧（`default-src 'self'`，AI 由 Rust 请求，无需 connect-src 外域）。
- Key 不进入任何持久化数据；当前未实现持久化文件日志，错误信息在界面脱敏；导出备份不含 Key。
- 删除原始文件需二次确认，默认不提供该操作入口（仅在“管理文件”中单独暴露）。

## 8. 关键技术决策（ADR 摘要）

| 决策 | 备选 | 理由 |
|---|---|---|
| Tauri 2 + Vue 3 | Electron | 体积小、内存低、Windows 原生 WebView2；符合技术栈约束 |
| 引擎分格式实现 | 统一渲染器 | 阅读体验优先，PDF/EPUB 语义差异大 |
| epub.js | 自研 EPUB 解析 | CFI/分页/标注生态成熟；风险在于 iframe 交互，已验证目录与 CFI |
| PDF.js 6 | pdf-lib 渲染 | 文本层、搜索、目录齐全；需处理 worker 与版本升级 |
| SQLite + sqlx 迁移 | 自研文件存储 | 事务、查询、备份成熟；迁移可追踪 |
| AI 走 Rust reqwest | 前端 fetch | Key 隔离、无 CORS、取消可控 |
| Keyring v4 | 明文配置/加密文件 | 系统级凭据保护，符合安全要求 |
| Pinia 轻量使用 | 全局状态仓 | 避免双数据源 |
| 导入时复制到安装目录 `books/`，原文件只读 | 只登记原路径（0.9.3 及以前） | 0.9.4 起改为自带副本：原文件移动/删除后仍可阅读；去重仍靠 SHA-256，缺失靠 stat 副本兜底原文件，重定位会重建副本。副本目录按安装目录 → 数据目录 → `READFLOW_BOOKS_DIR` 解析（ADR-04） |
| 封面落盘 + IPC data URL | asset:// 协议直读 | 避免扩大 fs 权限、避免 IPC 传大对象；封面限制在 `app_data_dir/covers`，读取前校验路径（ADR-02） |
| 删除按显式顺序执行 | 依赖外键级联 | plugin-sql 无事务 API；笔记保留为独立资产，`notes.book_id` 置空、保留书名快照（ADR-03） |
| 导入先存封面再单行插入 | 先插记录再补封面 | 失败可清理封面，不留“有记录无封面”中间态；书籍表本身单语句原子（ADR-04） |
| EPUB iframe 用 blobUrl + 沙箱 + CSP | 直接用 `about:srcdoc` | WebView2 对 srcdoc 沙箱会报 blocked script；blobUrl 可消除报错，`allowScriptedContent:true` 保证宿主注入可运行，`script-src 'none'` 阻止书籍脚本（ADR-05） |
| PDF 自带 CMap/标准字体资源 | 依赖系统字体或 CDN | 离线可用、中文 PDF 不缺字；代价是 `public/pdfjs/` 约 1.9MB，构建前由脚本同步（ADR-06） |

## 9. 待验证与已知风险

阶段 1 已验证：SQLite 多语句迁移、hash 去重、缺失/重定位、封面读写、删除记录不删原文件、三主题与三分辨率布局、跨进程持久化、生产资源内嵌启动。

- epub.js 的 iframe 选择、CFI Range 高亮与重开恢复已在本项目样书验证；已增加无封面、单章、1200 段长章节与极简元数据样本；复杂竖排/固定版式与重叠标注未验证。
- PDF 文本层选择与归一化矩形 overlay 已实现并验证；已增加 100 页、双栏、扫描版样本；跨页选择只取第一页、密码保护与超大 PDF 内存占用未验证。
- TXT 超大文件（>100MB）分块与编码识别的性能未压测；4MB TXT 与 GB18030 已通过。
- Rust SSE 解析与取消在弱网/长响应下的行为已用模拟 Provider 验证；真实 Provider 弱网待复验。
- Windows 10 老版本 WebView2 的兼容性未验证；0.9.3 只在 Windows 11 build 26300 实机安装/启动/卸载，且没有一台真正缺失 WebView2 的机器可验证内置引导程序路径。
- CSP 已下发并在生产版验证（含 EPUB 标注 12/12），但尚无独立 XSS 渗透测试；`script-src` 保留 `'unsafe-inline'` 是已知的强度折衷。
- 原生文件选择对话框与真实 OS 拖拽尚未自动化（阶段 1 由 dev hook 验证导入管线，按钮/拖拽事件代码存在）。
