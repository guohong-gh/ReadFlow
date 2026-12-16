# 文本定位（Locate Text）：从别的平台复制一段话，跳回书里对应位置

状态：P0、P1、P2、P3 均已实现（0.9.5 未发布，验证见 CHANGELOG）；P2 含繁简/异体字映射、跨书定位与 AI 辅助关键词；P3 含定位结果复制/导出、扫描版 PDF 明确 OCR 提示、跨书检索单本进度与取消 · 目标版本 0.10.0（P0）· 依赖现有 locator 体系，不改阅读数据结构

## 1. 一句话

在阅读页粘贴一段在别处看到的原文，ReadFlow 在本书里找到它，跳到对应章节/页/段落并高亮。

## 2. 场景

1. 在微信读书/网页上看过一段，复制过来只想接着读，不想翻目录。
2. 只记得一句关键的句子（8~30 字），要在几百章里找。
3. 纸质书/课上看到"第 12 章第 3 节"，想直接跳（无原文可粘贴）。

三个场景共用一套入口，输入可以是长段落、短句、章节号或百分比。

## 3. 交互

阅读页工具栏新增「定位」按钮（`MapPin` 图标，与目录/标注同排），快捷键 `Ctrl/Cmd + F`（阻止 WebView 默认查找），`Esc` 关闭。

面板（右侧 aside，复用 `reader-toc-panel` 的位置与样式）：

```
┌ 定位到正文 ─────────────────┐
│ [ 粘贴在别处看到的原文…      ]│  ← 打开时若剪贴板像正文，自动填入并提示
│ 范围：○ 全书  ○ 本章        │
│ [ 定位 ]                     │
├─────────────────────────────┤
│ 第 3 章 · 42%  相似度 98%    │
│ …黄仁宇在《万历十五年》中把… │
│ 第 7 章 · 71%  相似度 74%    │
│ …万历十五年春，京察大计…     │
└─────────────────────────────┘
```

- 候选 3~5 条，显示章节名 + 全文百分比 + 上下文（命中前后各 24 字，命中部分加粗）+ 精确/近似标记。
- 点击或 `↑↓ + Enter` 跳转：关闭面板 → `engine.display(target)` → 命中处闪烁 3 次（约 1.2s）→ 顶部 toast「已定位到 第 3 章 · 42%」。
- 定位只移动阅读位置（会更新进度），不写标注、不改书。
- 无结果：显示「没找到完全一致的内容」，追加 3 条最相近段落并标注「可能出自 第 X 章」，明确提示可能是译本/OCR/改写差异。
- 输入解析：纯数字 `42` 或 `42%` 跳百分比，`第12章`/`ch.3`/`p.120` 跳章节或页，其余按文本匹配。这层解析在 P0 就做，成本低、覆盖场景 3。

## 4. 技术方案

### 4.1 引擎统一接口

`src/engines/reader.ts` 新增两个可选方法，由三种引擎各自实现，避免把格式差异漏到 UI：

```ts
export interface LocateHit {
  target: string;          // 可直接喂给 display()：CFI / offset:N / page:N
  chapterTitle: string | null;
  percent: number | null;
  excerpt: string;         // 命中前后上下文
  score: number;           // 0~1
  exact: boolean;
}

locateText?(query: string, options: { scope: 'book' | 'chapter'; limit?: number }): Promise<LocateHit[]>;
flash?(hit: LocateHit): void;   // 命中处闪烁；PDF 用 rect 覆盖层，EPUB 用临时的 rendition 标注，TXT 用块内高亮
```

`useReaderEngine` 透出 `locate`/`jump`，`ReaderView.vue` 只负责面板状态，不碰格式逻辑。

### 4.2 归一化 + 偏移映射（核心）

跨平台复制的文本几乎不会完全一致：全角/半角标点、弯直引号、多余换行、零宽字符、行尾连字符。直接 `indexOf` 命中率很低。

`src/services/textLocate.ts`（纯函数、可单测）：

```ts
// 输出归一化串 + 每个字符回指原文的索引，保证命中能换算回 charOffset / 节点偏移
function normalizeWithMap(raw: string): { text: string; map: number[] };
```

规则（按顺序）：

1. NFKC 归一（全角字母数字→半角），删零宽字符（U+200B–U+200D、U+FEFF）。
2. 所有空白（含换行、`\u3000`）→ 单个空格；`-\n` 形式的断词连字符直接删除。
3. 引号/破折号/省略号归一到 ASCII 等价物：`“”‘’` → `"`，`——`/`—` → `-`，`……` → `...`。
4. 可选：标点全部去除，仅保留文字与数字（用于"骨架匹配"，应对中英标点混用）。
5. 繁→简单字映射（P2 已实现：OpenCC `TSCharacters.txt` 筛选 3221 条，见第 6 节）。

命中后通过 `map[offset]` 还原原文位置，这是三个格式共用的一步。

### 4.3 匹配策略（由严到宽，最多三轮）

| 轮次 | 输入处理 | 判定 | 用途 |
|---|---|---|---|
| 1 精确 | 整段归一化后 `indexOf` | 完全命中 | 直接复制同一版本的书 |
| 2 分片 | 按句切分，取长度 ≥10 的片段逐个精确匹配，同章节相邻命中合并 | 片段命中数 / 片段总数 ≥ 0.5 | 有少量标点/空格差异 |
| 3 近似 | 候选段（命中点 ±300 字）与输入做最长公共子序列覆盖率 | ≥ 0.6 计为近似 | 译本差异、个别错字、OCR 噪声 |

召回上限：精确轮 200 条、分片轮 100 条，最终按 `score` 保留 5 条。字数 < 6 的输入直接走"全部命中列表"（最多 50 条），提示可加长片段。

### 4.4 三种格式的换算与跳转

**TXT / Markdown**（`text.ts`）

- 引擎已持有全文与块级 `data-offset` 映射，直接对 `normalizeWithMap(text)` 匹配，命中 → `offset:${map[offset]}`，`display()` 已有实现。
- `flash` 用现有 `charOffset` 高亮通道注入临时标注样式，1.2s 后移除。

**EPUB**（`epub.ts`）

- 取文本：`book.spine.each` 遍历，`book.load(item.href)` 拿 XHTML 字符串，`DOMParser` 抽 `textContent`（不挂到渲染 DOM，避免副作用），按 spine 顺序拼成全书文本并记录每段起点。
- 匹配：在拼接文本上跑 4.3，得到 (段内偏移)。
- 换算：`section.load()` 后遍历文本节点建 `offset → {node, offset}` 表，`document.createRange()` 选中命中区间，`section.cfiFromRange(range)` 得到 CFI → `display(cfi)`。若 CFI 生成失败，回退到 `href` + 段序号（跳到该段开头）。
- `flash`：`rendition.annotations.add('highlight', cfi, {}, cb, 'locate-flash', { fill: accent })`，1.2s 后 remove。

**PDF**（`pdf.ts`）

- 取文本：逐页 `page.getTextContent()`，把 `items` 的 `str` 按坐标（同页按 y 降序、x 升序）拼接，记录每个 item 的 `transform`（`a,b,c,d,e,f`）与 `width/height`。此步骤复用 `hasText()` 已验证的文本层判断。
- 匹配得到 (页号, item 区间) → 由 item 的 bbox 组合出命中矩形，按页宽高归一化成 locator 的 `rect/rects` 格式（与现有标注矩形一致）。
- 跳转：`display('page:N')`；`flash` 用现有 `setAnnotations` 的矩形覆盖通道画一次性高亮，不落库。
- 扫描版（无文本层）直接返回 `UNSUPPORTED_NO_TEXT_LAYER`，面板提示「该 PDF 没有文字层，暂不支持文本定位」。

### 4.5 缓存与性能

| 数据 | 策略 |
|---|---|
| EPUB 全书纯文本 | 首次定位时构建（300 章约 0.5~1.5s，面板显示进度），内存缓存到会话结束 |
| PDF 每页文本 + item 坐标 | 首次定位构建（500 页 3~8s），结果写 `%APPDATA%\com.readflow.app\textcache\{bookId}-{hash}.json`，二次打开直接读 |
| TXT/MD | 引擎已持有全文，零额外成本 |

不引入 SQLite FTS5：单本书文本 1~10MB，`indexOf` + 映射表在 150ms 内完成；FTS5 的 trigram 索引会让库体积翻数倍，还要处理迁移与中文分词，收益低于成本。P2 跨书检索也未引入 FTS5：逐本抽取正文（EPUB/PDF 复用 textcache），内存 LRU 缓存最多 6 本并逐本匹配，不写数据库。

大文件防护：文本 > 32MB 的 TXT（已有上限）、PDF > 512MB 直接提示不支持定位；构建过程中可取消（`AbortController`）。

## 5. 分阶段

| 阶段 | 内容 | 工作量 |
|---|---|---|
| **P0** | 归一化+映射、三格式 `locateText`、PDF 页码级跳转、TXT/EPUB 精确高亮、面板+快捷键、章节/百分比/页码解析、无结果兜底 | 5 人日 |
| **P1** | PDF 精确矩形高亮、PDF/EPUB 文本缓存落盘 + 进度条、本章/全书范围切换、定位历史（最近 5 条，按书存）、剪贴板自动填入 | 3 人日 |
| **P2** | 繁简与异体字映射（OpenCC 词表）、跨书定位、AI 辅助「只记得大意」→ 关键词再本地匹配（需用户显式开启；实际仅用户输入的大意描述会发给已配置的 AI 服务，书籍正文不上传） | 4 人日+ |
| **P3** | 定位结果复制 Markdown / 导出 `.md`（Rust `text_export_write` 仅允许 md/txt、≤2MB）、扫描版 PDF 明确建议 OCR、跨书检索单本进度细化与显式取消（抽取循环支持中止且取消不写缓存）、单本首次建索引进度细节与取消 | 1 人日 |

进度：P0、P1、P2、P3 均已实现并随 0.9.5（未发布）验证。大样本实测（隔离 E2E）：100 页 PDF 首次定位约 0.6s（逐页进度 100，缓存 100 页含坐标），重开复用缓存约 0.33s 且不重写；约 6 万字单章 EPUB 约 0.27s 命中；P2 新增繁体查询命中简体原文、书库范围跨本命中 EPUB 并跳转自动定位、AI 默认关闭与无 Key 报错等回归；P3 新增跨书单本读取进度与取消、单本建索引取消不写缓存、候选复制 Markdown、扫描 PDF 提示含 OCR 等回归。500 页 PDF 与 300 章 EPUB 规模未实测。

明确不做：全书导入时预建索引（无必要）、向量检索（本地 10MB 级文本用不上）、在线比对（与本地优先冲突）。

## 6. 变更清单

- 新增 `src/services/textLocate.ts`（归一化、映射、分片、打分，纯函数）
- 新增 `src/composables/useTextLocate.ts`（面板状态、进度、跳转编排）
- 修改 `src/engines/reader.ts`（接口）、`epub.ts`、`text.ts`、`pdf.ts`（各约 80~150 行）
- 修改 `src/views/ReaderView.vue`（按钮、面板、快捷键）、`src/styles/reader.css`
- 无数据库迁移；P1 才加 `locate_history` 表（迁移 v4）
- 无 Rust 新命令（P0）：复用 `book_read_text` / `book_read_range`；缓存文件走现有 `app_data_dir`（新增 `textcache/`，与 `covers/` 同级，需在备份说明里注明不纳入备份）

P1 实际落地的偏差与补充（实现时确认）：

- 缓存落盘需要新增 Rust 命令：前端没有写文件能力，新增 `textcache_read` / `textcache_write` / `textcache_delete`（`src-tauri/src/textcache.rs`），目录 `app_data_dir/textcache/`，key 复用 `sanitize_id` 白名单（≤64，`[A-Za-z0-9_-]`），单文件上限 64MB，写入先写临时文件再改名；所有失败在引擎侧静默忽略。
- P1 文本缓存 EPUB 也落盘（除内存缓存外），键为 `${format}-v1-${bookId}-${contentHash 前 12 位}`；EPUB 缓存只存分章纯文本，命中候选后再按需加载章节节点表生成 CFI，二次定位不重写缓存文件。
- PDF 闪烁矩形由页面内文本 item 归一化坐标换算并合并同行相邻块（与标注 `rect` 同口径），直接挂到 `.pdf-highlight-layer`，不写标注不落库；旋转/倒置文本 item 不做矩形（只跳页）。
- 本章/全书范围切换在 P0 已实现；`looksLikeProse`（剪贴板正文判定）作为纯函数放在 `src/services/textLocate.ts`，由 `scripts/check-text-locate.mjs` 断言覆盖。

P2 实际落地的偏差与补充（实现时确认）：

- **AI 辅助的隐私边界（与设计稿第 5 节「文本不出本机」不一致）**：现有 AI 服务（`src/services/aiService.ts`）是云端 DeepSeek 或自定义 OpenAI 兼容接口，AI 生成关键词必然要把用户输入的「大意描述」发到该服务，无法在纯本地完成。实际边界改为：**仅当用户在面板里显式勾选 AI 辅助时才发送其输入的大意描述（≤1000 字），不发送书名、作者、书籍正文或阅读位置；关键词返回后，所有匹配仍在本机完成**。AI 辅助默认关闭、每次打开面板都重置为关闭，面板内与 CHANGELOG/README 明示这一点。
- **繁简/异体字映射**：从 OpenCC 官方 `TSCharacters.txt`（Apache-2.0）筛选 3221 条「繁体/异体字 → 简体字」单字映射，内联到 `src/services/hanzi.ts`（无新增依赖、不联网）；在 `normalizeWithMap` 的 NFKC/标点归一之后按字符 1:1 简化，保留原文位置回指。按字映射不是完整词组转换，极少数一简对多繁或地区用词不在覆盖范围；`tsconfig.json` 为此开启 `allowImportingTsExtensions`（`textLocate.ts` 用相对路径导入 `./hanzi.ts`，便于 Node 回归脚本直接导入 TS）。
- **跨书定位**：范围新增「书库」，语义是**书库中的其他书（自动排除当前正在读的书）**；书库范围只接受原文匹配，输入章节/页码/百分比会明确提示切回「全书 / 本章」。TXT/MD 直接读文本；EPUB 用 `extractEpubBookText`（`book.load` 不挂 DOM）；PDF 用 `extractPdfBookText` 复用 `assemblePageText` 并共用 textcache 落盘；抽取结果在内存 LRU 缓存最多 6 本，不写数据库。命中后通过路由 `/read/:id?locate=…&pct=…&ch=…` 打开目标书，目标页在引擎就绪后按百分比/章节名选最接近候选并跳转闪烁（`App.vue` 阅读页容器按 `bookId` 重挂载）。上限：TXT/MD >32MB、EPUB >256MB、PDF >512MB 跳过并计入提示；PDF 256–512MB 因 `book_read_file` 上限 256MB，跨书暂不整书读取（书内定位仍支持 512MB），提示可改为书内定位。
- **AI 辅助**：新增 `src/services/locateAi.ts`，复用现有 AI 设置与 SSE 流（`deepseek-flash`/`deepseek-v4-pro` 或自定义服务），temperature 0.2、本轮输出上限压到 256；提示词要求输出 3~5 个 2~12 字关键词。`parseLocateKeywords` 为纯函数（兼容 JSON 数组、每行一个、顿号/逗号、编号与引号，去重并限 5 个），失败码为 `EMPTY_DESCRIPTION` / `DESCRIPTION_TOO_LONG`（>1000 字）/ `AI_KEY_MISSING` / `AI_NO_KEYWORDS` / `AI_CANCELLED`。关键词按当前范围（全书/本章/书库）在本地逐个匹配合并；取消或关闭面板会中止请求并丢弃旧结果。
- **验证**：`node scripts/check-text-locate.mjs` 38/38（新增繁简映射与回指、繁简互查命中、`parseLocateKeywords` 用例）；`scripts/e2e-phase9.mjs` 48/48（新增书库/AI 默认关闭、繁体查询命中、书库范围输入解析提示、跨书命中显示书名并跳转自动定位、AI 提示与无 Key 报错、P3 进度取消与复制结果）。P2 仍不加依赖、不改 books 副本逻辑、不改版本号。

P3 实际落地的补充（实现时确认）：

- **定位结果导出**：新增纯函数 `src/services/locateExport.ts`（`formatExportTime` / `sanitizeExportTitle` / `buildExportFileName` / `formatLocateExport`）把当前候选、近似段落、跳过说明、AI 关键词与范围整理为 Markdown；面板结果区提供「复制结果」与「导出 .md」。复制走浏览器 `navigator.clipboard.writeText`；导出走 `@tauri-apps/plugin-dialog` 的系统保存对话框，再调用新增 Rust 命令 `text_export_write(path, content)`（`src-tauri/src/text_export.rs`，只允许 `.md/.markdown/.txt`、≤2MB、空路径报 `EXPORT_PATH_INVALID`、非法后缀报 `UNSUPPORTED_EXPORT_FORMAT`、超限报 `EXPORT_TOO_LARGE`，父目录不存在会创建）。不写数据库、不改书。
- **扫描版 PDF 提示**：`searchBook` 捕获 `UNSUPPORTED_NO_TEXT_LAYER` 后文案改为「该 PDF 没有文字层（扫描版），暂不支持文本定位。可先用外部 OCR 工具生成带文字层的 PDF 后再试。」；跨书跳过原因同步为「扫描版 PDF 没有文字层，需先 OCR 后再检索」。
- **跨书进度与取消**：`searchLibraryLocate` 新增 `onDetail(label)` 回报当前正在读取的书名与 `done / total`（EPUB 按章、PDF 按页），`useTextLocate` 以 80ms 节流写入 `progressDetail` 并显示在进度条下方；每本书之间 `yieldToMain()` 让出主线程。取消按钮调用 `cancel()` 置 `signal.aborted`、清空进度并提示「已取消本次定位。」，过期结果按 token 丢弃；`extractEpubBookText` / `extractPdfBookText` 新增 `signal` 选项，逐章/逐页检查 `aborted` 并抛出 `LOCATE_ABORTED`，中止时**不写文本缓存**。面板每次打开重置范围为「全书」、AI 辅助关闭。
- **单本建索引进度与取消**：`LocateOptions` 新增 `onDetail` / `signal`；PDF 逐页、EPUB 逐章在主线程索引时显示当前读取页码/章节名，并每 8 页/8 章 `setTimeout(0)` 让出主线程，保证取消与进度重绘可响应。`useTextLocate` 的 `cancel()` 同时中止单本与跨书 `signal`；`buildBookText` 与 PDF 页循环逐段检查 `aborted`，取消后抛 `LOCATE_ABORTED`、不落盘缓存，下次定位重新构建（已解析的页/章仍留在引擎内存缓存中复用）。
- **验证**：新增 `scripts/check-locate-export.mjs` 5/5；`scripts/e2e-phase9.mjs` 49/49（新增跨书单本读取进度与取消、单本首次建索引取消不写缓存、扫描 PDF 提示含 OCR、候选复制 Markdown）。P3 仍不加依赖、不新增数据库迁移、不改 books 副本逻辑、不改版本号。

## 7. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 译本/改写导致文本不同 | 找不到 | 近似轮 + 明确提示"可能是不同译本"；给出最相近段落 |
| 扫描版 PDF 无文字层 | PDF 定位失效 | 启动前用 `hasText()` 判断并提前提示，不假装成功 |
| 繁简差异 | 命中率下降 | 已接入 OpenCC 单字繁→简映射（3221 条）；按字映射覆盖不到的词组差异由近似轮与无结果提示兜底 |
| EPUB Range→CFI 偶发不稳 | 跳转偏几段 | 失败回退到章节 href；CFI 只用于精确定位 |
| 大 PDF 首次构建慢 | 感觉卡住 | Worker 构建 + 进度条 + 可取消；结果落盘复用 |
| 短句命中过多 | 用户选择困难 | 按章节聚合、显示上下文；提示"多粘贴几个字" |
| 跨书检索大 PDF/超限书 | 耗时或无法读取 | 逐本跳过并列出原因；超 32MB TXT / 256MB EPUB / 512MB PDF 明确提示；PDF 256–512MB 提示改书内定位；内存缓存最多 6 本 |
| 版权/隐私 | — | 全书/本章与跨书匹配全程本地、不联网、不上传；AI 辅助默认关闭、每次开面板重置，仅在显式勾选后把用户输入的大意描述（不含书名/正文/位置）发给已配置的 AI 服务生成关键词，匹配仍在本地 |
| AI 输出格式不稳定/无 Key | 无法辅助 | 确定性解析多格式关键词并限 5 个；无 Key/无关键词/取消分别给出明确错误码与文案，面板不崩溃 |

## 8. 验收标准

1. 复制同一本书 150 字段落（含全角标点与换行）→ 1.5s 内出候选，点击后落在同一段落 ±1 段，命中处闪烁。
2. 把标点全部换成英文半角后重复第 1 条 → 仍能命中（分片轮）。
3. 只输入 8 字高频短语 → 返回 ≤50 条候选，按章节顺序，点击可跳。
4. EPUB 300 章样本：定位到第 3 章某句，`display(cfi)` 后 `onLocation` 报回的章节名与候选一致。
5. PDF 500 页文本层样本：定位到第 217 页某句，落点页码一致；扫描版 PDF 返回明确不支持提示。
6. 输入「第12章」「42%」「p.120」→ 分别跳到对应章节/百分比/页。
7. 输入本书不存在的内容 → 显示未找到 + 3 条近似段落，无异常抛出。
8. `Ctrl+F` 打开面板、`Esc` 关闭；不触发 WebView 原生查找；面板打开时不改动阅读进度。
9. 内存增量：5MB TXT / 500 页 PDF 定位过程 < 100MB，重复定位命中缓存、二次耗时下降 50%+。
10. `pnpm check` 通过；匹配算法有 Node 断言脚本覆盖（归一化映射、分片、打分、无结果）。
11. **P2**：简体书里粘贴繁体/异体字原文仍能精确命中；面板提供「书库」范围，输入 `42%` 等会提示只支持原文匹配；在书库范围命中其他书时显示书名，点击后打开目标书并自动定位闪烁；AI 辅助默认关闭、勾选后提示仅发送大意描述，无 Key 时给出明确错误不崩溃。
12. **P2**：`node scripts/check-text-locate.mjs` 覆盖繁简映射回指与 `parseLocateKeywords`；`pnpm test:e2e e2e-phase9.mjs` 46/46 通过。
13. **P3**：书库范围跨书检索时进度条下方显示当前书名与读取进度，取消后立即提示「已取消本次定位。」且不再继续抽取/写缓存；单本首次建索引（PDF/EPUB）同样显示当前页/章细节并可取消，取消后提示且不写缓存；扫描版 PDF 提示明确提到 OCR；候选结果可「复制结果」得到 Markdown，并可「导出 .md」（真实保存对话框与 `text_export_write` 由 Rust 单测 + 前端按钮 E2E 覆盖）；`node scripts/check-locate-export.mjs` 5/5，`pnpm test:e2e e2e-phase9.mjs` 49/49 通过。